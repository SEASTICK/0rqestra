// The Hosting Controller: keeps a project running after the run that made it has ended, and changes what runs without
// breaking what is running. Plain program code, no AI calls, with docker, the clock and the health probe passed in, so
// every path (a good deploy, a failed build, a project that never answers, a rollback) is tested without a server.
//
// A deploy copies the project's files to a version folder, installs and builds them in a throwaway container, starts the
// new version next to the old one, waits until it answers, and only then stops the old one. If anything fails the old
// version keeps running and the failed one is removed, so the last working version is never lost.

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import type { Docker } from "../docker";
import { folderBytes, openToContainer } from "../run-box";
import { isHostingPlan, type HostingPlan } from "./detect";
import { DEFAULT_RESTART, nextRestart, type RestartPolicy } from "./restart-policy";
import { boxId, type Builder, type BuildResult } from "./builder";
import { secretNameOk, buildArgs, buildName, clampLimits, containerName, networkArgs, networkName, PROJECT_ID, serveArgs, type BoxInput, type HostLimits } from "./host-box";
import { publishStatic } from "./publish";

export type HostState = "not_deployed" | "queued" | "building" | "starting" | "running" | "updating" | "stopped" | "failed";

export interface HostEvent {
  at: number;
  project: string;
  type: "deploy_started" | "deploy_ok" | "deploy_failed" | "stopped" | "started" | "rolled_back" | "refused" | "crashed" | "restarting" | "restarted" | "gave_up" | "purged";
  version: number | null;
  detail: string;
}

// Something the caller did wrong or asked too much of; nothing was changed.
export class HostingError extends Error {}

export interface Live {
  version: number;
  kind: "container" | "files";
  // The container's address on its project network (the reverse proxy reaches it there); null for a page of files.
  address: string | null;
  port: number;
  // The folder to serve when kind is "files".
  root: string | null;
  since: number;
}

// What a running project takes right now, against what it may take. A figure that could not be read is left out, never shown as zero.
export interface Usage {
  cpuPercent?: number;
  memoryMb?: number;
  memoryLimitMb: number;
  diskMb: number;
  diskLimitMb: number;
}

// One line of `docker stats --format "{{.CPUPerc}};{{.MemUsage}}"`, as "0.07%;12.3MiB / 512MiB".
export function parseStats(line: string): { cpuPercent?: number; memoryMb?: number } {
  const [cpu = "", memory = ""] = line.trim().split(";");
  const c = /^([0-9]+(?:\.[0-9]+)?)%$/.exec(cpu);
  const m = /^([0-9]+(?:\.[0-9]+)?)\s*(B|KiB|MiB|GiB)\s*\//.exec(memory);
  const unit = { B: 1 / 1024 / 1024, KiB: 1 / 1024, MiB: 1, GiB: 1024 };
  return { ...(c ? { cpuPercent: Math.round(Number(c[1])) } : {}), ...(m ? { memoryMb: Math.round(Number(m[1]) * unit[m[2] as keyof typeof unit]) } : {}) };
}

export interface HostStatus {
  project: string;
  state: HostState;
  current: Live | null;
  lastError: string | null;
  versions: number[];
  buildLog: string[];
  // Stopped for being idle: it starts again by itself when someone opens it (wake).
  asleep?: boolean;
  // Which attempt the build log is of, and whether that build worked (null: no build has been made).
  build?: { attempt: number; ok: boolean } | null;
}

interface Version {
  version: number;
  dir: string;
  plan: HostingPlan;
  limits: HostLimits;
}

interface Entry {
  state: HostState;
  versions: Version[];
  current: Live | null;
  // The version to start again after a stop.
  lastGood: number | null;
  lastError: string | null;
  buildLog: string[];
  // Which attempt (its version number) the build log is of, and whether it worked.
  lastBuild?: { attempt: number; ok: boolean } | null;
  next: number;
  // When the project's container stopped on its own, newest last; and when it is due to start again.
  crashes: number[];
  restartAt: number | null;
  // The last lines of the container that stopped, kept because the container is removed.
  crashLog: string[];
  // The last time anyone opened the project (touch), or when it was started.
  lastUsed: number;
  // Stopped for being idle, not by anyone: a visit starts it again.
  asleep?: boolean;
}

export interface HostingOptions {
  docker: Docker;
  // Where version folders are kept: <root>/<project>/v<N>.
  root: string;
  // The user the containers run as (never root).
  user?: string;
  runtime?: string;
  image?: string;
  now?: () => number;
  // True when the project answers at this URL. Default: any HTTP answer below 500.
  probe?: (url: string) => Promise<boolean>;
  sleep?: (ms: number) => Promise<void>;
  healthAttempts?: number;
  healthEveryMs?: number;
  // A docker network that reaches the package mirror for install and build; without it those steps have no network.
  buildNetwork?: string;
  buildTimeoutMs?: number;
  // Where install and build run when they need packages: a box with a firewall and the package mirror (builder.ts). Without it they run in
  // a throwaway container with no network at all, which is enough for a project with nothing to install.
  builder?: Builder;
  // Projects that may run at once, and versions kept for rollback.
  maxProjects?: number;
  // This worker's id: it labels what it makes, and cleans up only what carries its own label (Dev and Commercial may share one machine).
  worker?: string;
  // The project's own secrets (name to value), asked for when a version starts. Held in memory only: never written to the state file, a folder or a log.
  secretsFor?: (project: string) => Promise<Record<string, string> | null>;
  keepVersions?: number;
  // When and how often a project that stops on its own is started again (restart-policy.ts).
  restart?: RestartPolicy;
  // Stop a project nobody has used for this long (ms). Off when not set. The next visit starts it again (wake).
  idleStopMs?: number;
  onEvent?: (e: HostEvent) => void;
}

const BUSY: HostState[] = ["queued", "building", "starting", "running", "updating"];
const LOG_LINES = 200;
const DELETED = "The project was deleted.";

// The last `n` lines of some output, without control characters (a project's own log is text from outside).
const tail = (n: number, ...parts: string[]): string[] =>
  // eslint-disable-next-line no-control-regex
  parts.join("\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").split("\n").filter(Boolean).slice(-n);

function probeHttp(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: 2_000 }, (res) => {
      res.resume();
      resolve((res.statusCode ?? 500) < 500);
    });
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(false));
  });
}

export class HostingController {
  private readonly entries = new Map<string, Entry>();
  // The projects' secrets as last given to a container, by project: in memory only.
  private readonly secrets = new Map<string, Record<string, string>>();

  // Anything a project printed or an error repeated, with the project's secret values taken out. A value shorter than four characters is
  // not hidden (it would be everywhere); the database refuses nothing so short that matters, and names are always safe to show.
  private redact(project: string, text: string): string {
    const values = Object.values(this.secrets.get(project) ?? {}).filter((v) => v.length >= 4).sort((a, b) => b.length - a.length);
    let out = text;
    for (const v of values) out = out.split(v).join("***");
    return out;
  }
  private redactAll(project: string, lines: string[]): string[] {
    return lines.map((l) => this.redact(project, l));
  }
  private readonly busy = new Set<string>();
  // Wakes under way: every visitor who comes meanwhile waits for the same one.
  private readonly waking = new Map<string, Promise<boolean>>();
  // Projects being removed for good: nothing new starts for them, and what is under way stops at its next step.
  private readonly leaving = new Set<string>();
  private readonly user: string;

  constructor(private readonly o: HostingOptions) {
    // The worker may run as root; the containers never do.
    const uid = typeof process.getuid === "function" ? process.getuid() : 1000;
    this.user = o.user ?? (uid === 0 ? "1000:1000" : `${uid}:${process.getgid?.() ?? uid}`);
  }

  status(project: string): HostStatus {
    const e = this.entries.get(project);
    return { project, state: e?.state ?? "not_deployed", current: e?.current ?? null, lastError: e?.lastError == null ? null : this.redact(project, e.lastError), versions: (e?.versions ?? []).map((v) => v.version), buildLog: this.redactAll(project, e?.buildLog ?? []), build: e?.lastBuild ?? null, ...(e?.asleep ? { asleep: true } : {}) };
  }

  async deploy(project: string, source: string, plan: HostingPlan, asked?: Partial<HostLimits>): Promise<HostStatus> {
    this.assertProject(project);
    this.assertStays(project);
    if (this.busy.has(project)) this.refuse(project, "A deploy is already running for this project.");
    if (plan.framework === "unknown" || (!plan.start && plan.staticDir === null)) this.refuse(project, "Nothing here says how to run it. Set the start command first.");
    const limits = clampLimits(asked);
    if (!this.hasRoom(project)) this.refuse(project, `Only ${this.max} projects can run at once. Stop one first.`);
    if (folderBytes(source, limits.diskMb * 1024 * 1024 + 1) > limits.diskMb * 1024 * 1024) this.refuse(project, `The project is over its ${limits.diskMb} MB limit.`);
    this.busy.add(project);
    try {
      return await this.runDeploy(project, source, plan, limits);
    } finally {
      this.busy.delete(project);
    }
  }

  // Back to the version before the current one (or the newest older one that is still kept).
  async rollback(project: string): Promise<HostStatus> {
    this.assertProject(project);
    this.assertStays(project);
    const e = this.entry(project);
    if (this.busy.has(project)) this.refuse(project, "A deploy is already running for this project.");
    const from = e.current?.version ?? e.lastGood ?? Number.POSITIVE_INFINITY;
    const target = [...e.versions].reverse().find((v) => v.version < from && fs.existsSync(v.dir));
    if (!target) this.refuse(project, "There is no earlier version to go back to.");
    this.busy.add(project);
    try {
      const was = e.current;
      this.phase(e, "starting");
      const r = await this.launch(project, e, target!);
      if (!r.ok) return this.failed(project, e, null, r.error, []);
      await this.retire(project, was);
      e.current = r.live;
      e.lastGood = target!.version;
      e.lastError = null;
      e.state = "running";
      this.emit(project, "rolled_back", target!.version, `Back to version ${target!.version}.`);
      return this.status(project);
    } finally {
      this.busy.delete(project);
    }
  }

  async stop(project: string): Promise<HostStatus> {
    this.assertProject(project);
    const e = this.entry(project);
    if (this.busy.has(project)) this.refuse(project, "A deploy is running for this project; wait for it.");
    await this.retire(project, e.current);
    if (e.current) e.lastGood = e.current.version;
    e.current = null;
    e.asleep = false;
    e.state = "stopped";
    this.emit(project, "stopped", e.lastGood, "Stopped.");
    return this.status(project);
  }

  // A visit to a project that was paused for being idle: start it. True when it runs. Anything else (stopped by a person, never deployed,
  // no room on the machine) is left as it is.
  wake(project: string): Promise<boolean> {
    let under = this.waking.get(project);
    if (!under) {
      const e = this.entries.get(project);
      if (!e?.asleep || this.busy.has(project) || this.leaving.has(project)) return Promise.resolve(e?.state === "running");
      under = this.start(project)
        .then((s) => s.state === "running")
        .catch((error: unknown) => {
          if (error instanceof HostingError) return false;
          throw error;
        })
        .finally(() => this.waking.delete(project));
      this.waking.set(project, under);
    }
    return under;
  }

  // The project's use of the machine now; null when it has no container running.
  async usage(project: string): Promise<Usage | null> {
    const e = this.entries.get(project);
    const c = e?.current;
    const v = c?.kind === "container" ? e!.versions.find((x) => x.version === c.version) : undefined;
    if (!e || !c || !v || e.state !== "running") return null;
    const r = await this.o.docker.run(["stats", "--no-stream", "--format", "{{.CPUPerc}};{{.MemUsage}}", containerName(project, c.version)]);
    const limit = v.limits.diskMb * 1024 * 1024;
    return { ...(r.code === 0 ? parseStats(r.stdout) : {}), memoryLimitMb: v.limits.memoryMb, diskMb: Math.ceil((fs.existsSync(v.dir) ? folderBytes(v.dir, limit * 2) : 0) / 1024 / 1024), diskLimitMb: v.limits.diskMb };
  }

  // Starts the last version that ran, after a stop.
  async start(project: string): Promise<HostStatus> {
    this.assertProject(project);
    this.assertStays(project);
    const e = this.entry(project);
    if (e.current) return this.status(project);
    const v = e.versions.find((x) => x.version === e.lastGood);
    if (!v || !fs.existsSync(v.dir)) this.refuse(project, "There is nothing to start. Deploy first.");
    if (!this.hasRoom(project)) this.refuse(project, `Only ${this.max} projects can run at once. Stop one first.`);
    this.busy.add(project);
    try {
      e.state = "starting";
      const r = await this.launch(project, e, v!);
      if (!r.ok) return this.failed(project, e, null, r.error, []);
      e.current = r.live;
      e.lastError = null;
      e.state = "running";
      e.asleep = false;
      e.lastUsed = this.now();
      this.emit(project, "started", v!.version, "Started.");
      return this.status(project);
    } finally {
      this.busy.delete(project);
    }
  }

  // Takes a project off this machine for good: its containers (a build or a start under way included), its networks, every version's files, and what
  // is held about it in memory. It only ever touches what carries this project's name and this worker's label, never the shared images, and it
  // throws when anything is left, so the caller asks again: running it twice, or after a worker died half-way, is the same as running it once.
  async purge(project: string): Promise<{ containers: number; networks: number; bytes: number }> {
    this.assertProject(project);
    const sleep = this.o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const folder = path.join(this.o.root, project);
    const freed = { containers: 0, networks: 0, bytes: fs.existsSync(folder) ? folderBytes(folder, Number.MAX_SAFE_INTEGER) : 0 };
    this.leaving.add(project);
    try {
      freed.containers += await this.removeContainers(project);
      // A build or a start ends by itself now that its container is gone; one that was just being made is caught by looking again.
      for (let i = 0; this.busy.has(project); i++) {
        if (i >= 120) throw new HostingError("The project is still stopping.");
        await sleep(500);
        freed.containers += await this.removeContainers(project);
      }
      freed.containers += await this.removeContainers(project);
      freed.networks = await this.removeNetworks(project);
      fs.rmSync(folder, { recursive: true, force: true });
      const left = [...(await this.ownContainers(project)), ...(await this.ownNetworks(project)), ...(fs.existsSync(folder) ? ["its files"] : [])];
      if (left.length) throw new HostingError(`Still here: ${left.join(", ")}.`);
      this.entries.delete(project);
      this.secrets.delete(project);
      this.emit(project, "purged", null, `Removed ${freed.containers} container(s), ${freed.networks} network(s) and ${Math.round(freed.bytes / 1_048_576)} MB.`);
      return freed;
    } finally {
      this.leaving.delete(project);
    }
  }

  // The names of what docker has for a project: what runs it and builds it (labelled with the project), and the box its packages are installed in
  // (builder.ts, labelled with the worker and named after the project and version). An answer docker could not give is an error, never "nothing".
  private async named(args: string[], own: RegExp): Promise<string[]> {
    const r = await this.o.docker.run(args);
    if (r.code !== 0) throw new HostingError("Docker did not answer.");
    return r.stdout.split("\n").map((n) => n.trim()).filter((n) => own.test(n));
  }
  private async ownContainers(project: string): Promise<string[]> {
    const mine = this.o.worker ? ["--filter", `label=dev.orqestra.worker=${this.o.worker}`] : [];
    const boxes = this.o.worker ? await this.named(["ps", "-a", "--filter", `label=dev.orqestra.owner=${this.o.worker}`, "--format", "{{.Names}}"], new RegExp(`^orq-run-${boxId(project)}-v\\d+$`)) : [];
    return [...(await this.named(["ps", "-a", "--filter", `label=dev.orqestra.project=${project}`, ...mine, "--format", "{{.Names}}"], new RegExp(`^orq-(host|build)-${project}-v\\d+$`))), ...boxes];
  }
  private async ownNetworks(project: string): Promise<string[]> {
    const mine = this.o.worker ? ["--filter", `label=dev.orqestra.worker=${this.o.worker}`] : [];
    const boxes = this.o.worker ? await this.named(["network", "ls", "--filter", `label=dev.orqestra.owner=${this.o.worker}`, "--format", "{{.Name}}"], new RegExp(`^orq-net-${boxId(project)}-v\\d+$`)) : [];
    return [...(await this.named(["network", "ls", "--filter", `label=dev.orqestra.project=${project}`, ...mine, "--format", "{{.Name}}"], new RegExp(`^${networkName(project)}$`))), ...boxes];
  }
  private async removeContainers(project: string): Promise<number> {
    let n = 0;
    for (const name of await this.ownContainers(project)) if ((await this.o.docker.run(["rm", "-f", name])).code === 0) n++;
    return n;
  }
  private async removeNetworks(project: string): Promise<number> {
    let n = 0;
    for (const name of await this.ownNetworks(project)) if ((await this.o.docker.run(["network", "rm", name])).code === 0) n++;
    return n;
  }

  // What must survive a restart of the worker: which versions exist, which one runs, and where. The files are on disk already.
  snapshot(): unknown {
    return { v: 1, entries: [...this.entries].map(([project, e]) => ({ project, versions: e.versions, current: e.current, lastGood: e.lastGood, lastError: e.lastError, next: e.next, ...(e.asleep ? { asleep: true } : {}) })) };
  }

  // Takes a snapshot back after a restart. Anything that does not look exactly like what snapshot() writes, or whose files are
  // gone, is left out; a project with a running version is "running" again and tick() looks at its container. Returns how many.
  restore(raw: unknown): number {
    const root = path.resolve(this.o.root);
    const r = raw as { v?: unknown; entries?: unknown } | null;
    if (!r || r.v !== 1 || !Array.isArray(r.entries) || r.entries.length > 500) return 0;
    let n = 0;
    for (const item of r.entries) {
      const i = item as Record<string, unknown> | null;
      if (!i || typeof i.project !== "string" || !PROJECT_ID.test(i.project) || !Array.isArray(i.versions) || this.entries.has(i.project)) continue;
      const versions: Version[] = [];
      for (const raw of i.versions.slice(0, 20)) {
        const v = raw as Record<string, unknown> | null;
        const dir = v && typeof v.dir === "string" ? path.resolve(v.dir) : "";
        if (!v || !Number.isInteger(v.version) || (v.version as number) < 1 || !dir.startsWith(root + path.sep) || !isHostingPlan(v.plan) || !fs.existsSync(dir)) continue;
        versions.push({ version: v.version as number, dir, plan: v.plan, limits: clampLimits((v.limits ?? {}) as Partial<HostLimits>) });
      }
      const c = i.current as Record<string, unknown> | null;
      let live: Live | null = c && versions.some((v) => v.version === c.version) && (c.kind === "container" || c.kind === "files") && typeof c.port === "number"
        ? { version: c.version as number, kind: c.kind, address: typeof c.address === "string" && /^[0-9.]{7,15}$/.test(c.address) ? c.address : null, port: c.port, root: typeof c.root === "string" ? c.root : null, since: this.now() }
        : null;
      // A saved folder to serve is never taken as it was: it is made again, so what an earlier worker served whole is not served again.
      if (live?.kind === "files") {
        const running = versions.find((v) => v.version === live!.version)!;
        const published = publishStatic(running.dir, running.plan.staticDir ?? ".");
        live = published.ok ? { ...live, root: published.root } : null;
      }
      const next = Math.max(Number.isInteger(i.next) ? (i.next as number) : 1, ...versions.map((v) => v.version + 1));
      this.entries.set(i.project, { state: live ? "running" : versions.length ? "stopped" : "not_deployed", versions, current: live, lastGood: live?.version ?? (Number.isInteger(i.lastGood) ? (i.lastGood as number) : null), lastError: null, buildLog: [], next, crashes: [], restartAt: null, crashLog: [], lastUsed: this.now(), asleep: !live && i.asleep === true });
      n++;
    }
    return n;
  }

  // Someone opened the project (the gateway calls this), so it is not idle.
  touch(project: string): void {
    const e = this.entries.get(project);
    if (e) e.lastUsed = this.now();
  }

  // Removes containers this controller does not know: left behind by an earlier worker that was killed, or by a failed deploy.
  async cleanup(): Promise<number> {
    const known = new Set<string>();
    for (const [project, e] of this.entries) if (e.current?.kind === "container") known.add(containerName(project, e.current.version));
    const r = await this.o.docker.run(["ps", "-a", "--filter", "label=dev.orqestra.host=1", ...(this.o.worker ? ["--filter", `label=dev.orqestra.worker=${this.o.worker}`] : []), "--format", "{{.Names}}"]);
    if (r.code !== 0) return 0;
    let removed = 0;
    for (const name of r.stdout.split("\n").map((n) => n.trim()).filter((n) => /^orq-host-[A-Za-z0-9_-]+-v\d+$/.test(n) && !known.has(n))) {
      if ((await this.o.docker.run(["rm", "-f", name])).code === 0) removed++;
    }
    return removed;
  }

  // The project's own output (what it prints), newest last. From the container while it exists; after it stopped on its
  // own, the last lines saved when that was noticed.
  async logs(project: string, lines = 200): Promise<string[]> {
    this.assertProject(project);
    const e = this.entries.get(project);
    const n = Math.min(Math.max(1, Math.floor(Number.isFinite(lines) ? lines : 200)), 1_000);
    const v = e?.current ?? (e?.lastGood != null ? { version: e.lastGood, kind: "container" as const } : null);
    if (!e || !v || v.kind !== "container") return this.redactAll(project, e?.crashLog.slice(-n) ?? []);
    const r = await this.o.docker.run(["logs", "--tail", String(n), containerName(project, v.version)]);
    return this.redactAll(project, r.code === 0 ? tail(n, r.stdout, r.stderr) : e.crashLog.slice(-n));
  }

  // One look at every running project: has one stopped on its own? Then start it again after the policy's wait, or give up
  // when it keeps stopping. Run it every few seconds (supervise); the clock is passed in, so tests need no waiting.
  async tick(): Promise<void> {
    for (const [project, e] of [...this.entries]) {
      if (this.busy.has(project) || this.leaving.has(project)) continue;
      if (e.restartAt !== null) {
        if (this.now() >= e.restartAt) await this.restartNow(project, e);
        continue;
      }
      const c = e.current;
      if (!c || c.kind !== "container" || e.state !== "running") continue;
      if (this.o.idleStopMs && this.now() - e.lastUsed > this.o.idleStopMs) {
        await this.stop(project);
        e.asleep = true;
        continue;
      }
      const name = containerName(project, c.version);
      const s = await this.o.docker.run(["inspect", name, "--format", "{{.State.Running}} {{.State.ExitCode}}"]);
      if (s.code === 0 && s.stdout.trim().startsWith("true")) continue;
      const exit = s.code === 0 ? s.stdout.trim().split(" ")[1] ?? "?" : "gone";
      const log = await this.o.docker.run(["logs", "--tail", "20", name]);
      e.crashLog = tail(20, log.stdout, log.stderr);
      await this.crashed(project, e, `It stopped on its own (exit ${exit}).`);
    }
  }

  // Runs tick() every `everyMs` until the returned function is called. A tick that is still running is not started twice.
  supervise(everyMs = 5_000): () => void {
    let running = false;
    const timer = setInterval(() => {
      if (running) return;
      running = true;
      void this.tick().finally(() => {
        running = false;
      });
    }, everyMs);
    timer.unref();
    return () => clearInterval(timer);
  }

  private async crashed(project: string, e: Entry, why: string): Promise<void> {
    const c = e.current!;
    e.crashes.push(this.now());
    this.emit(project, "crashed", c.version, why);
    const d = nextRestart(e.crashes, this.now(), this.o.restart ?? DEFAULT_RESTART);
    if (d.restart) {
      e.state = "starting";
      e.restartAt = this.now() + d.delayMs;
      e.lastError = `${why} Starting it again in ${Math.ceil(d.delayMs / 1_000)} s.`;
      this.emit(project, "restarting", c.version, e.lastError);
      return;
    }
    await this.retire(project, c);
    e.lastGood = c.version;
    e.current = null;
    e.restartAt = null;
    e.state = "failed";
    e.lastError = d.reason;
    this.emit(project, "gave_up", c.version, d.reason);
  }

  private async restartNow(project: string, e: Entry): Promise<void> {
    const c = e.current!;
    const v = e.versions.find((x) => x.version === c.version);
    this.busy.add(project);
    try {
      e.restartAt = null;
      if (!v) return void (await this.crashed(project, e, "The files of the running version are gone."));
      const r = await this.launch(project, e, v);
      if (!r.ok) return void (await this.crashed(project, e, r.error));
      e.current = r.live;
      e.state = "running";
      e.lastError = null;
      this.emit(project, "restarted", v.version, "Started again.");
    } finally {
      this.busy.delete(project);
    }
  }

  private get max(): number {
    return this.o.maxProjects ?? 3;
  }

  private now(): number {
    return (this.o.now ?? Date.now)();
  }

  private assertProject(project: string): void {
    if (!PROJECT_ID.test(project)) throw new HostingError("Invalid project id.");
  }

  private assertStays(project: string): void {
    if (this.leaving.has(project)) this.refuse(project, DELETED);
  }

  private entry(project: string): Entry {
    let e = this.entries.get(project);
    if (!e) {
      e = { state: "not_deployed", versions: [], current: null, lastGood: null, lastError: null, buildLog: [], next: 1, crashes: [], restartAt: null, crashLog: [], lastUsed: 0 };
      this.entries.set(project, e);
    }
    return e;
  }

  private hasRoom(project: string): boolean {
    let running = 0;
    for (const [name, e] of this.entries) if (name !== project && BUSY.includes(e.state)) running++;
    return running < this.max;
  }

  private refuse(project: string, detail: string): never {
    this.emit(project, "refused", null, detail);
    throw new HostingError(detail);
  }

  private emit(project: string, type: HostEvent["type"], version: number | null, detail: string): void {
    this.o.onEvent?.({ at: this.now(), project, type, version, detail: this.redact(project, detail) });
  }

  // The state while something new starts: "updating" when an older version is still serving.
  private phase(e: Entry, plain: HostState): void {
    e.state = e.current ? "updating" : plain;
  }

  private box(project: string, v: Version): BoxInput {
    return { project, version: v.version, folder: v.dir, limits: v.limits, user: this.user, runtime: this.o.runtime, image: this.o.image, worker: this.o.worker, env: [...(this.secrets.get(project) ? Object.keys(this.secrets.get(project)!) : [])] };
  }

  private async runDeploy(project: string, source: string, plan: HostingPlan, limits: HostLimits): Promise<HostStatus> {
    const e = this.entry(project);
    this.phase(e, "queued");
    const version = e.next++;
    const dir = path.join(this.o.root, project, `v${version}`);
    this.emit(project, "deploy_started", version, `Deploying version ${version}.`);
    const v: Version = { version, dir, plan, limits };
    const log: string[] = [];
    try {
      fs.mkdirSync(path.dirname(dir), { recursive: true });
      fs.cpSync(source, dir, { recursive: true, filter: (s) => !["node_modules", ".git"].includes(path.basename(s)) });
      // A worker that runs as root hands the files to the container's user for the build, never root itself.
      if (process.getuid?.() === 0) openToContainer(dir);
      if (this.leaving.has(project)) throw new HostingError(DELETED);
      this.phase(e, "building");
      const steps = [plan.install, plan.build].filter((x): x is string[] => x !== null);
      if (steps.length) {
        const built = await this.build(project, v, steps);
        log.push(...built.log);
        if (!built.ok) return this.failed(project, e, v, built.error ?? "The build failed.", log);
      }
      if (this.leaving.has(project)) throw new HostingError(DELETED);
      this.phase(e, "starting");
      const r = await this.launch(project, e, v);
      if (!r.ok) return this.failed(project, e, v, r.error, log);
      const was = e.current;
      e.versions.push(v);
      e.current = r.live;
      e.lastGood = version;
      e.lastError = null;
      e.buildLog = log;
      e.lastBuild = { attempt: version, ok: true };
      e.state = "running";
      e.asleep = false;
      e.lastUsed = this.now();
      await this.retire(project, was);
      this.prune(e);
      this.emit(project, "deploy_ok", version, `Version ${version} is running.`);
      return this.status(project);
    } catch (err) {
      // Whatever went wrong, the project is never left half-way in a state.
      return this.failed(project, e, v, err instanceof Error ? err.message : String(err), log);
    }
  }

  // Install and build, in the builder when there is one, else step by step in a throwaway container with no network.
  private async build(project: string, v: Version, steps: string[][]): Promise<BuildResult> {
    const timeoutMs = this.o.buildTimeoutMs ?? 10 * 60_000;
    if (this.o.builder) return this.o.builder({ project, version: v.version, dir: v.dir, steps, limits: v.limits, timeoutMs });
    const log: string[] = [];
    for (const step of steps) {
      const r = await this.o.docker.run(buildArgs(this.box(project, v), step, this.o.buildNetwork), { timeoutMs });
      log.push(`$ ${step.join(" ")}`, ...tail(LOG_LINES, r.stdout, r.stderr));
      if (r.code !== 0) {
        await this.o.docker.run(["rm", "-f", buildName(project, v.version)]);
        return { ok: false, error: `${step.join(" ")} failed (exit ${r.code ?? "none"}).`, log };
      }
    }
    return { ok: true, error: null, log };
  }

  // Starts a version and waits until it answers. On failure nothing of it is left behind.
  private async launch(project: string, e: Entry, v: Version): Promise<{ ok: true; live: Live } | { ok: false; error: string }> {
    const { docker } = this.o;
    const since = this.now();
    e.lastUsed = since;
    if (!v.plan.start) {
      // Never the version's own folder: only what is approved to be shown (publish.ts).
      const published = publishStatic(v.dir, v.plan.staticDir ?? ".");
      if (!published.ok) return published;
      return { ok: true, live: { version: v.version, kind: "files", address: null, port: v.plan.port, root: published.root, since } };
    }
    if ((await docker.run(["network", "inspect", networkName(project)])).code !== 0) {
      const net = await docker.run(networkArgs(project, this.o.worker));
      if (net.code !== 0) return { ok: false, error: `Could not create the project's network: ${net.stderr.trim()}` };
    }
    const name = containerName(project, v.version);
    await docker.run(["rm", "-f", name]);
    // The values come from the database now, so a changed or removed secret is what the next start gets, and they stay in this process.
    let own: Record<string, string>;
    try {
      // Only plain names the database would also have accepted ever reach a container.
      own = Object.fromEntries(Object.entries((await this.o.secretsFor?.(project)) ?? {}).filter(([k]) => secretNameOk(k)));
    } catch {
      return { ok: false, error: "The project's secrets could not be read, so it was not started. Try again." };
    }
    this.secrets.set(project, own);
    if (this.leaving.has(project)) return { ok: false, error: DELETED };
    const run = await docker.run(serveArgs(this.box(project, v), v.plan), { timeoutMs: 120_000, ...(Object.keys(own).length ? { env: own } : {}) });
    if (run.code !== 0) return { ok: false, error: `Could not start the project: ${run.stderr.trim()}` };
    const ip = (await docker.run(["inspect", name, "--format", `{{(index .NetworkSettings.Networks "${networkName(project)}").IPAddress}}`])).stdout.trim();
    const fail = async (error: string) => {
      await docker.run(["rm", "-f", name]);
      return { ok: false as const, error };
    };
    if (!ip) return fail("The project has no address on its network.");
    const probe = this.o.probe ?? probeHttp;
    const sleep = this.o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    for (let i = 0; i < (this.o.healthAttempts ?? 30); i++) {
      if (this.leaving.has(project)) return fail(DELETED);
      if (await probe(`http://${ip}:${v.plan.port}/`)) return { ok: true, live: { version: v.version, kind: "container", address: ip, port: v.plan.port, root: null, since } };
      await sleep(this.o.healthEveryMs ?? 1_000);
    }
    return fail(`The project did not answer on port ${v.plan.port}. Does it listen on the PORT it is given?`);
  }

  private async retire(project: string, live: Live | null): Promise<void> {
    if (live?.kind === "container") await this.o.docker.run(["rm", "-f", containerName(project, live.version)]);
  }

  // A failed deploy leaves the version that was serving as it was; with nothing serving, the project is failed.
  private failed(project: string, e: Entry, v: Version | null, error: string, log: string[]): HostStatus {
    if (v) fs.rmSync(v.dir, { recursive: true, force: true });
    e.lastError = error;
    e.buildLog = log;
    if (v) e.lastBuild = { attempt: v.version, ok: false };
    e.state = e.current ? "running" : "failed";
    this.emit(project, "deploy_failed", v?.version ?? null, error);
    return this.status(project);
  }

  // Keeps the newest few versions (and the one running); the rest are removed from disk.
  private prune(e: Entry): void {
    const keep = this.o.keepVersions ?? 3;
    const newest = e.versions.slice(-keep).map((v) => v.version);
    e.versions = e.versions.filter((v) => {
      const stay = newest.includes(v.version) || v.version === e.current?.version;
      if (!stay) fs.rmSync(v.dir, { recursive: true, force: true });
      return stay;
    });
  }
}
