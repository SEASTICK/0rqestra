// The hosting worker's loop: takes the requests people made in the app (deploy, stop, start, restart, rollback) one at a time, runs
// them on the Hosting Controller, and tells the database what the project is now, so the app can show it. It also keeps what must
// survive a restart of the worker (which versions exist and which one runs), and watches the projects (crashes, idle).
//
// Files come from the project's own storage through `HostingSource`, never from the request. Nothing in a request is run: it names an
// action and a project, and what to start is read from the project's files by plain code (detect.ts) or set by hand and checked.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { supabaseHeaders, type SupabaseAuth } from "../queue";
import { HostingController, HostingError, type HostStatus, type Usage } from "./controller";
import type { AccessDecision } from "./gateway";
import { detectHosting } from "./detect";
import { PROJECT_ID, secretNameOk, type HostLimits } from "./host-box";
import { workspaceVersionOf, type WorkspaceOpen } from "./workspace-source";

export const ACTIONS = ["deploy", "stop", "start", "restart", "rollback"] as const;
export type HostingAction = (typeof ACTIONS)[number];

export interface HostingRequest {
  id: string;
  ownerId: string;
  projectId: string;
  action: HostingAction;
  manual: unknown;
  limits: unknown;
  // The shared project this hosting belongs to, and who asked: the files of a shared project are read from its workspace, as that person.
  sharedProject?: string | undefined;
  requestedBy?: string | undefined;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// A claimed row, checked before the worker acts on it.
export function parseHostingRequest(raw: unknown): HostingRequest | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string" || !UUID.test(r.id) || typeof r.owner_id !== "string" || !UUID.test(r.owner_id)) return null;
  if (typeof r.project_id !== "string" || !PROJECT_ID.test(r.project_id) || !ACTIONS.includes(r.action as HostingAction)) return null;
  const shared = typeof r.shared_project_id === "string" && UUID.test(r.shared_project_id) ? r.shared_project_id : undefined;
  const by = typeof r.requested_by === "string" && UUID.test(r.requested_by) ? r.requested_by : undefined;
  return { id: r.id, ownerId: r.owner_id, projectId: r.project_id, action: r.action as HostingAction, manual: r.manual ?? undefined, limits: r.limits ?? {}, sharedProject: shared, requestedBy: by };
}

// A deleted project whose containers and files this worker still has (hosting_purge_claim).
export interface HostingPurge {
  id: string;
  ownerId: string;
  projectId: string;
}

export interface HostingBackend {
  // Deleted projects to take off this machine, one at a time, and the answer when one is gone (or why not). Absent on a backend that has none.
  claimPurge?(worker: string, leaseSeconds: number): Promise<HostingPurge | null>;
  finishPurge?(purge: string, worker: string, ok: boolean, error: string | null): Promise<boolean>;
  // The project's secrets (name to value) for a project this worker has served; absent on a backend that has none.
  secrets?(worker: string, owner: string, project: string): Promise<Record<string, string>>;
  // Saves one log of a project (hosting_log_put): a build attempt's lines, or the running application's last lines. Absent on a backend that keeps none.
  putLog?(worker: string, owner: string, project: string, kind: "build" | "runtime", attempt: number, ok: boolean | null, lines: string[]): Promise<void>;
  claim(worker: string, leaseSeconds: number): Promise<HostingRequest | null>;
  // Queues a deploy for each hosted project whose files changed and are still (hosting_auto_deploy); absent on a backend that cannot.
  autoDeploy?(worker: string): Promise<void>;
  finish(request: string, worker: string, status: "done" | "failed", message: string): Promise<boolean>;
  report(owner: string, project: string, status: Record<string, unknown>, url: string | null): Promise<void>;
}

// The database functions of 20261221110000_hosting_requests.sql, called with the worker's own sign-in.
export class SupabaseHostingBackend implements HostingBackend {
  constructor(private readonly o: SupabaseAuth) {}

  private async rpc(fn: string, args: Record<string, unknown>): Promise<unknown> {
    const res = await (this.o.fetch ?? fetch)(`${this.o.url.replace(/\/+$/, "")}/rest/v1/rpc/${fn}`, {
      method: "POST",
      headers: { ...supabaseHeaders(this.o), "content-type": "application/json" },
      body: JSON.stringify(args),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${fn} failed (${res.status}): ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  }
  async claim(worker: string, leaseSeconds: number) {
    return parseHostingRequest(await this.rpc("hosting_claim", { p_worker: worker, p_lease_seconds: leaseSeconds }));
  }
  // A database that does not have the function yet (its migration not applied) is left alone, and not asked again for ten minutes.
  private noAutoUntil = 0;
  async autoDeploy(worker: string): Promise<void> {
    if (Date.now() < this.noAutoUntil) return;
    try {
      await this.rpc("hosting_auto_deploy", { p_worker: worker });
    } catch (e) {
      if (!(e instanceof Error) || !/failed \(404\)/.test(e.message)) throw e;
      this.noAutoUntil = Date.now() + 600_000;
    }
  }
  // The secret values of a project this worker has served (hosting_secrets_for_project): names and values as strings, anything else dropped.
  async secrets(worker: string, owner: string, project: string): Promise<Record<string, string>> {
    const r = (await this.rpc("hosting_secrets_for_project", { p_worker: worker, p_owner: owner, p_project: project })) as { runtime?: unknown } | null;
    const out: Record<string, string> = {};
    if (r?.runtime && typeof r.runtime === "object") for (const [k, v] of Object.entries(r.runtime as Record<string, unknown>)) if (secretNameOk(k) && typeof v === "string" && v.length > 0 && v.length <= 8192) out[k] = v;
    return out;
  }
  async putLog(worker: string, owner: string, project: string, kind: "build" | "runtime", attempt: number, ok: boolean | null, lines: string[]): Promise<void> {
    await this.rpc("hosting_log_put", { p_worker: worker, p_owner: owner, p_project: project, p_kind: kind, p_attempt: attempt, p_ok: ok, p_lines: lines.slice(-200).map((l) => l.slice(0, 400)) });
  }
  // A ticket for the project's workspace server, for a deploy this worker holds (hosting_workspace_ticket).
  async workspaceTicket(request: string, worker: string): Promise<{ ticket: string; endpoint: string; project: string }> {
    const r = (await this.rpc("hosting_workspace_ticket", { p_request: request, p_worker: worker })) as Record<string, unknown> | null;
    if (!r || typeof r.ticket !== "string" || typeof r.endpoint !== "string" || typeof r.project !== "string") throw new Error("hosting_workspace_ticket answered nothing usable");
    return { ticket: r.ticket, endpoint: r.endpoint, project: r.project };
  }
  // Either kind of workspace, for a deploy this worker holds (hosting_workspace_open): a ticket for a workspace server, or the file list of a Cloud workspace with its version.
  async workspaceOpen(request: string, worker: string): Promise<WorkspaceOpen> {
    const r = (await this.rpc("hosting_workspace_open", { p_request: request, p_worker: worker })) as Record<string, unknown> | null;
    if (!r || typeof r.project !== "string") throw new Error("hosting_workspace_open answered nothing usable");
    if (r.kind === "managed") {
      if (!Array.isArray(r.files) || typeof r.head !== "number") throw new Error("hosting_workspace_open answered nothing usable");
      return { kind: "managed", project: r.project, head: r.head, files: r.files as { path: string; sha256: string; size: number }[] };
    }
    if (typeof r.ticket !== "string" || typeof r.endpoint !== "string") throw new Error("hosting_workspace_open answered nothing usable");
    return { kind: "remote", ticket: r.ticket, endpoint: r.endpoint, project: r.project };
  }
  async finish(request: string, worker: string, status: "done" | "failed", message: string) {
    return (await this.rpc("hosting_finish", { p_request: request, p_worker: worker, p_status: status, p_message: message })) === true;
  }
  async claimPurge(worker: string, leaseSeconds: number): Promise<HostingPurge | null> {
    const r = (await this.rpc("hosting_purge_claim", { p_worker: worker, p_lease_seconds: leaseSeconds })) as Record<string, unknown> | null;
    if (!r || typeof r.id !== "string" || !UUID.test(r.id) || typeof r.owner_id !== "string" || !UUID.test(r.owner_id) || typeof r.project_id !== "string" || !PROJECT_ID.test(r.project_id)) return null;
    return { id: r.id, ownerId: r.owner_id, projectId: r.project_id };
  }
  async finishPurge(purge: string, worker: string, ok: boolean, error: string | null): Promise<boolean> {
    return (await this.rpc("hosting_purge_finish", { p_purge: purge, p_worker: worker, p_ok: ok, p_error: error })) === true;
  }
  async report(owner: string, project: string, status: Record<string, unknown>, url: string | null) {
    await this.rpc("hosting_report", { p_owner: owner, p_project: project, p_status: status, p_url: url });
  }

  // May this person, or whoever holds this link, open the project? (hosting_check). Anything that is not a clear answer is a no.
  async check(q: { owner: string; project: string; user: string | null; linkHash: Buffer | null }): Promise<AccessDecision> {
    const r = (await this.rpc("hosting_check", { p_owner: q.owner, p_project: q.project, p_user: q.user, p_token_hash: q.linkHash ? `\\x${q.linkHash.toString("hex")}` : null })) as Record<string, unknown> | null;
    return { allow: r?.allow === true, epoch: typeof r?.epoch === "number" ? r.epoch : 0, reason: typeof r?.reason === "string" ? r.reason.slice(0, 40) : "unknown" };
  }
}

// Where the project's files come from: the person's own project, as the worker may read it (project-files.ts in production).
export interface HostingSource {
  // May answer a line about what was copied (for the request's message).
  pull(owner: string, project: string, into: string, request?: HostingRequest): Promise<string | void>;
}

export interface HostingServiceOptions {
  controller: HostingController;
  backend: HostingBackend;
  source: HostingSource;
  worker: string;
  // Where a project is reached (routing.ts urlFor), or null when it has no address.
  urlOf: (key: string) => string | null;
  // A folder for temporary copies of a project's files, and the file the service keeps its state in (outside the version folders).
  workdir: string;
  stateFile?: string;
  leaseSeconds?: number;
  onError?: (what: string, error: unknown) => void;
}

const MAX_FILES = 5_000;
const SKIP = new Set(["node_modules", ".git"]);

// The project's file list (relative, without dependencies), its package.json and its orqestra.json, read without running anything.
export function readProject(dir: string): { files: string[]; packageJson: unknown; manual: unknown } {
  const files: string[] = [];
  const walk = (rel: string, depth: number): void => {
    if (files.length >= MAX_FILES || depth > 8) return;
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      if (SKIP.has(e.name) || e.isSymbolicLink()) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(r, depth + 1);
      else if (e.isFile() && files.length < MAX_FILES) files.push(r);
    }
  };
  walk("", 0);
  const json = (name: string, max: number): unknown => {
    try {
      const f = path.join(dir, name);
      return fs.statSync(f).size <= max ? JSON.parse(fs.readFileSync(f, "utf8")) : undefined;
    } catch {
      return undefined;
    }
  };
  return { files, packageJson: json("package.json", 200_000) ?? null, manual: json("orqestra.json", 20_000) };
}

// The app's own folder, when the config names one ("root"): a project can hold several apps, and only the one that was asked for is then planned, built and put on
// the server. `config` is what the request says, else the project's orqestra.json. null: the app is the whole project.
function ownFolder(dir: string, config: unknown): { dir: string; rest: unknown } | null {
  if (!config || typeof config !== "object" || !("root" in config)) return null;
  const { root, ...rest } = config as Record<string, unknown>;
  const inProject = typeof root === "string" && /^[^/\\\p{Cc}]+(?:\/[^/\\\p{Cc}]+)*$/u.test(root) && !root.split("/").some((p) => p === "." || p === "..");
  const at = inProject ? path.join(dir, root) : null;
  if (!at || !fs.lstatSync(at, { throwIfNoEntry: false })?.isDirectory()) throw new HostingError("The app's folder is not among the project's files.");
  return { dir: at, rest: Object.keys(rest).length ? rest : undefined };
}

const limitsOf = (raw: unknown): Partial<HostLimits> => {
  const out: Partial<HostLimits> = {};
  if (raw && typeof raw === "object") for (const k of ["cpus", "memoryMb", "pids", "tmpMb", "diskMb"] as const) if (typeof (raw as Record<string, unknown>)[k] === "number") out[k] = (raw as Record<string, number>)[k]!;
  return out;
};

export class HostingService {
  private readonly keys = new Map<string, { owner: string; project: string }>();
  private readonly reported = new Map<string, string>();
  // What each running project takes, looked at no more often than every half minute (each look is a write to the database when it moved).
  private readonly used = new Map<string, { at: number; usage: Usage | null }>();
  // What of each project's logs was last saved, and when, so a log is saved when it changed and a running application's no more often than every ten seconds.
  // Which workspace version each deployed version of a project was built from (the newest few), so the app can say whether the running version
  // is built from the files the members see now. Kept in the saved state, because it is what a restarted worker must still be able to say.
  private readonly built = new Map<string, Map<number, number>>();
  private readonly logged = new Map<string, { build: string; runtime: string; runtimeAt: number }>();
  // The request being done now, and the deleted projects being removed: a deploy that is still copying files when its project is deleted never starts.
  private active: { key: string; done: Promise<unknown> } | null = null;
  private readonly purging = new Set<string>();

  constructor(private readonly o: HostingServiceOptions) {}

  // One name per owner and project, valid for the controller, and never the same for two owners or two projects: the hash is of both, because the
  // readable part is cut short (the hosted parts of one shared project begin alike). A project this worker already knows keeps the name it has.
  keyOf(owner: string, project: string): string {
    const known = this.knownKey(owner, project);
    if (known) return known;
    const key = `${project.slice(0, 40)}_${createHash("sha256").update(`${owner}/${project}`).digest("hex").slice(0, 12)}`;
    this.keys.set(key, { owner, project });
    return key;
  }

  // The name of a project this worker already knows, or null (nothing is made up for one that someone only asks about).
  knownKey(owner: string, project: string): string | null {
    for (const [k, w] of this.keys) if (w.owner === owner && w.project === project) return k;
    return null;
  }

  // Every project this worker knows (for the route table).
  statuses(): HostStatus[] {
    return [...this.keys.keys()].map((k) => this.o.controller.status(k));
  }

  ownerOf(key: string): string | null {
    return this.keys.get(key)?.owner ?? null;
  }

  // The project's own id, as the database knows it, for one of this worker's names.
  projectOf(key: string): string | null {
    return this.keys.get(key)?.project ?? null;
  }

  // The secrets of a project, for the controller when it starts a version. None for a project this worker does not know, or a backend without them.
  async secretsFor(key: string): Promise<Record<string, string> | null> {
    const k = this.keys.get(key);
    if (!k || !this.o.backend.secrets) return null;
    return this.o.backend.secrets(this.o.worker, k.owner, k.project);
  }

  // Takes one request, if there is one, and does it. True when there was one.
  async runOnce(): Promise<boolean> {
    const req = await this.o.backend.claim(this.o.worker, this.o.leaseSeconds ?? 1_800);
    if (!req) return false;
    const key = this.keyOf(req.ownerId, req.projectId);
    const done = this.run(req, key);
    this.active = { key, done };
    try {
      await done;
    } finally {
      this.active = null;
    }
    return true;
  }

  private async run(req: HostingRequest, key: string): Promise<void> {
    let ok = false;
    let message: string;
    try {
      message = await this.handle(req, key);
      ok = true;
    } catch (e) {
      if (e instanceof HostingError) message = e.message;
      else {
        this.o.onError?.(`request ${req.id}`, e);
        message = "Something went wrong on the hosting worker. Try again.";
      }
    }
    this.save();
    await this.report(key, true);
    await this.logs(key, true);
    await this.o.backend.finish(req.id, this.o.worker, ok ? "done" : "failed", message);
  }

  // Takes one deleted project off this machine, if there is one. True when there was one. It runs beside the request loop, so a long build (of the deleted
  // project or another) never holds it up. Only what the database says was deleted is removed; this worker decides nothing.
  async purgeOnce(): Promise<boolean> {
    const { backend, worker, controller } = this.o;
    if (!backend.claimPurge || !backend.finishPurge) return false;
    const p = await backend.claimPurge(worker, 600);
    if (!p) return false;
    const key = this.keyOf(p.ownerId, p.projectId);
    let error: string | null = null;
    this.purging.add(key);
    try {
      await controller.purge(key);
      const now = this.active;
      if (now?.key === key) {
        await now.done.catch(() => undefined);
        await controller.purge(key);
      }
      for (const m of [this.keys, this.reported, this.built, this.logged, this.used]) m.delete(key);
      this.save();
    } catch (e) {
      error = e instanceof HostingError ? e.message : "Something went wrong on the hosting worker.";
      this.o.onError?.(`purge ${key}`, e);
    } finally {
      this.purging.delete(key);
    }
    await backend.finishPurge(p.id, worker, error === null, error);
    return true;
  }

  private async handle(req: HostingRequest, key: string): Promise<string> {
    const c = this.o.controller;
    switch (req.action) {
      case "deploy": {
        const dir = fs.mkdtempSync(path.join(this.o.workdir, "src-"));
        try {
          const copied = await this.o.source.pull(req.ownerId, req.projectId, dir, req);
          if (this.purging.has(key)) throw new HostingError("The project was deleted.");
          const top = readProject(dir);
          const own = ownFolder(dir, req.manual ?? top.manual);
          const p = own ? readProject(own.dir) : top;
          // What was set by hand in the request wins over the project's own orqestra.json, which wins over the guess.
          const plan = detectHosting({ packageJson: p.packageJson, files: p.files, manual: (own ? own.rest : req.manual) ?? p.manual });
          const s = await c.deploy(key, own?.dir ?? dir, plan, limitsOf(req.limits));
          if (s.lastError) throw new HostingError(s.lastError);
          const head = workspaceVersionOf(copied);
          if (head !== null && s.current) this.remember(key, s.current.version, head);
          return `Version ${s.current?.version ?? "?"} is running.${copied ? ` ${copied}` : ""}`;
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      }
      case "stop":
        await c.stop(key);
        return "Stopped.";
      case "start":
        await c.start(key);
        return "Started.";
      case "restart":
        if (c.status(key).state === "running") await c.stop(key);
        await c.start(key);
        return "Restarted.";
      case "rollback": {
        const s = await c.rollback(key);
        if (s.lastError) throw new HostingError(s.lastError);
        return `Back to version ${s.current?.version ?? "?"}.`;
      }
    }
  }

  // What the app may see of a project: its state, version, last error and log. Never an address inside the machine.
  private view(s: HostStatus): { status: Record<string, unknown>; url: string | null } {
    // A paused project is told as running: it can be opened, and opening it starts it.
    const live = s.asleep || (s.current && (s.state === "running" || s.state === "updating"));
    return {
      status: {
        state: s.asleep ? "running" : s.state, ...(s.asleep ? { asleep: true } : {}), version: s.current?.version ?? null, versions: s.versions, lastError: s.lastError, log: s.buildLog.slice(-100), kind: s.current?.kind ?? null,
        // The workspace version the running version was built from (null: it was not built from a shared workspace, or this is not known).
        workspaceVersion: s.current ? this.built.get(s.project)?.get(s.current.version) ?? null : null,
        ...(this.used.get(s.project)?.usage ? { usage: this.used.get(s.project)!.usage } : {}),
      },
      url: live ? this.o.urlOf(s.project) : null,
    };
  }

  private remember(key: string, version: number, head: number): void {
    const m = this.built.get(key) ?? new Map<number, number>();
    m.set(version, head);
    for (const old of [...m.keys()].sort((a, b) => a - b).slice(0, -10)) m.delete(old);
    this.built.set(key, m);
  }

  private async report(key: string, force = false): Promise<void> {
    const who = this.keys.get(key);
    if (!who) return;
    const now = this.o.controller.status(key);
    const seen = this.used.get(key);
    if (now.state !== "running") this.used.delete(key);
    else if (!seen || force || Date.now() - seen.at >= 30_000) this.used.set(key, { at: Date.now(), usage: await this.o.controller.usage(key).catch(() => null) });
    const { status, url } = this.view(now);
    const text = JSON.stringify([status, url]);
    if (!force && this.reported.get(key) === text) return;
    this.reported.set(key, text);
    await this.o.backend.report(who.owner, who.project, status, url);
  }

  // Tells the database about every project whose state changed since it was last told (a crash, a restart, an idle stop).
  async sync(): Promise<void> {
    for (const key of [...this.keys.keys()]) {
      try {
        await this.report(key);
      } catch (e) {
        this.o.onError?.(`report ${key}`, e);
      }
      await this.logs(key);
    }
  }

  // Saves a project's build log (once per attempt and result) and the last lines of what it prints now (when they changed, at most every ten seconds). The
  // controller has already taken the project's secrets out of both. A failure here is told to nobody but the log: it never fails a deploy.
  private async logs(key: string, force = false): Promise<void> {
    const who = this.keys.get(key);
    if (!who || !this.o.backend.putLog) return;
    const seen = this.logged.get(key) ?? { build: "", runtime: "", runtimeAt: 0 };
    this.logged.set(key, seen);
    const s = this.o.controller.status(key);
    try {
      if (s.build) {
        const sig = `${s.build.attempt}:${s.build.ok}:${s.buildLog.join("\n")}`;
        if (sig !== seen.build) {
          await this.o.backend.putLog(this.o.worker, who.owner, who.project, "build", s.build.attempt, s.build.ok, s.buildLog);
          seen.build = sig;
        }
      }
      const hasRuntime = s.current?.kind === "container" || s.state === "failed" || s.state === "stopped";
      if (hasRuntime && (force || Date.now() - seen.runtimeAt >= 10_000)) {
        seen.runtimeAt = Date.now();
        const lines = await this.o.controller.logs(key, 200);
        const sig = lines.join("\n");
        if (sig !== seen.runtime && lines.length) {
          await this.o.backend.putLog(this.o.worker, who.owner, who.project, "runtime", 0, null, lines);
          seen.runtime = sig;
        }
      }
    } catch (e) {
      this.o.onError?.(`logs ${key}`, e);
    }
  }

  private save(): void {
    if (!this.o.stateFile) return;
    const text = JSON.stringify({ v: 1, keys: [...this.keys].map(([key, w]) => [key, w.owner, w.project]), controller: this.o.controller.snapshot(), built: [...this.built].map(([k, m]) => [k, [...m]]) });
    const tmp = `${this.o.stateFile}.tmp`;
    fs.writeFileSync(tmp, text, { mode: 0o600 });
    fs.renameSync(tmp, this.o.stateFile);
  }

  // After a restart: takes the saved state back, then removes only the hosting containers nobody remembers.
  async resume(): Promise<{ restored: number; removed: number }> {
    let restored = 0;
    if (this.o.stateFile && fs.existsSync(this.o.stateFile)) {
      try {
        const data = JSON.parse(fs.readFileSync(this.o.stateFile, "utf8")) as { v?: unknown; keys?: unknown; controller?: unknown };
        if (data.v === 1 && Array.isArray(data.keys)) {
          for (const k of data.keys.slice(0, 1_000)) {
            if (Array.isArray(k) && typeof k[0] === "string" && PROJECT_ID.test(k[0]) && typeof k[1] === "string" && UUID.test(k[1]) && typeof k[2] === "string" && PROJECT_ID.test(k[2])) this.keys.set(k[0], { owner: k[1], project: k[2] });
          }
          restored = this.o.controller.restore(data.controller);
          const built = (data as { built?: unknown }).built;
          if (Array.isArray(built)) {
            for (const b of built.slice(0, 1_000)) {
              if (!Array.isArray(b) || typeof b[0] !== "string" || !PROJECT_ID.test(b[0]) || !Array.isArray(b[1])) continue;
              for (const pair of b[1].slice(0, 20)) if (Array.isArray(pair) && Number.isSafeInteger(pair[0]) && Number.isSafeInteger(pair[1]) && pair[0] >= 0 && pair[1] >= 0) this.remember(b[0], pair[0], pair[1]);
            }
          }
        }
      } catch (e) {
        this.o.onError?.("state file", e);
      }
    }
    return { restored, removed: await this.o.controller.cleanup() };
  }

  // The loop: requests as they come, then a look at every project. Stops when the returned function is called.
  start(everyMs = 3_000): () => void {
    fs.mkdirSync(this.o.workdir, { recursive: true });
    const stopWatch = this.o.controller.supervise();
    let running = false;
    const t = setInterval(() => {
      if (running) return;
      running = true;
      void (async () => {
        try {
          while (await this.runOnce());
          await this.sync();
          await this.o.backend.autoDeploy?.(this.o.worker);
          this.save();
        } catch (e) {
          this.o.onError?.("loop", e);
        } finally {
          running = false;
        }
      })();
    }, everyMs);
    t.unref();
    // Deleted projects, asked for less often than requests: nobody waits for them, and every question is traffic. After an error it waits longer.
    let cleaning = false;
    let notBefore = 0;
    const p = setInterval(() => {
      if (cleaning || Date.now() < notBefore) return;
      cleaning = true;
      void (async () => {
        try {
          while (await this.purgeOnce());
        } catch (e) {
          notBefore = Date.now() + 60_000;
          this.o.onError?.("purge loop", e);
        } finally {
          cleaning = false;
        }
      })();
    }, everyMs * 5);
    p.unref();
    return () => {
      clearInterval(t);
      clearInterval(p);
      stopWatch();
    };
  }
}
