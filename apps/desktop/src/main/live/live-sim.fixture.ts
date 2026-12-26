import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ChangesPage, SyncBackend, SyncChange } from "../workspace/remote-workspace";
import { WorkspaceSync } from "../workspace/workspace-sync";
import { liveExclusion } from "./live-filter";
import { LiveService, type LiveContext } from "./live-service";
import { pathsOverlap } from "../teams/reservations";
import type { LiveCalls } from "./live-notes";
import type { GitRunner } from "../access/git";

// Two computers on one shared project, against an in-memory server that follows the same rules as the
// workspace functions and the live-view migration proposal (supabase/proposed/…_live_view.sql): the ordered
// change log, versions checked on every change, a project mode, live notes with their rules, shared tasks and
// reservations. Every announcement ("workspace_changed", "live_changed") is counted the way Realtime counts
// messages: one sent, one delivered to each of the two listeners.

const sha = (d: Buffer | string) => crypto.createHash("sha256").update(d).digest("hex");

export class Clock { t = 1_800_000_000_000; now = () => this.t; }

export interface Note { id: string; project_id: string; author_id: string; author_name: string; kind: string; path: string | null; line: number | null; sha: string | null; body: string; edit_text: string | null; status: string; blocked_paths: string[]; reason: string | null; task_key: string | null; version: number; evaluations: number; created_at: string; updated_at: string; decided_by: string | null }

export class SimServer {
  files = new Map<string, { sha256: string; data: Buffer; by: string; at: string }>();
  log: SyncChange[] = [];
  seq = 0;
  mode: "off" | "watch" | "collaborate" = "off";
  notes: Note[] = [];
  tasks: { key: string; title: string; paths: string[] }[] = [];
  reservations: { paths: string[]; reserved_by_name: string; summary: string }[] = [];
  claimedTasks: { paths: string[]; claimed_by_name: string; title: string }[] = [];
  builders = new Set<string>();
  // Counters.
  sent = { workspace_changed: 0, live_changed: 0 };
  contentDownloads = 0;
  listeners: ((event: "workspace_changed" | "live_changed", from: string) => void)[] = [];
  private liveAt = Number.NEGATIVE_INFINITY;
  private n = 0;

  constructor(readonly clock: Clock) {}

  // Realtime messages: each send is 1 sent + 1 delivered to each of the 2 listeners.
  get messages(): number { return (this.sent.workspace_changed + this.sent.live_changed) * 3; }
  get writes(): number { return this.log.length + this.notes.length + this.tasks.length; }

  private announce(event: "workspace_changed" | "live_changed", from: string): void {
    if (event === "live_changed") {
      if (this.clock.t - this.liveAt < 5000) return;
      this.liveAt = this.clock.t;
    }
    this.sent[event]++;
    for (const l of this.listeners) l(event, from);
  }

  backend(user: string): SyncBackend {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const ws = this;
    const never = async () => { throw new Error("not used"); };
    return {
      kind: "managed",
      list: async () => [...ws.files].map(([p, f]) => ({ path: p, size: f.data.length, sha256: f.sha256, updatedAt: f.at, updatedBy: f.by })),
      get: never, put: never, remove: never,
      changes: async (since: number): Promise<ChangesPage> => {
        if (since > ws.seq) return { head: ws.seq, oldest: 1, resync: true, events: [], last: 0 };
        const events = ws.log.filter((e) => e.seq > since);
        return { head: ws.seq, oldest: 1, resync: false, events, last: events.reduce((m, e) => Math.max(m, e.seq), 0) };
      },
      getVersion: async (rel: string) => {
        ws.contentDownloads++;
        const f = ws.files.get(rel);
        if (!f) throw Object.assign(new Error("gone"), { code: "not_found" });
        return { data: f.data, sha256: f.sha256 };
      },
      storedVersion: async (_rel: string, hash: string) => {
        for (const e of ws.log) if (e.sha256 === hash && ws.versions.has(hash)) return ws.versions.get(hash)!;
        throw new Error("not stored");
      },
      putOp: async (rel: string, data: Buffer, base: string | null, opId: string) => {
        if (liveExclusion(rel) && /(\.env|\.pem|\.git\/)/.test(rel)) throw new Error("refused path");
        const cur = ws.files.get(rel);
        const prior = ws.log.find((e) => e.opId === opId);
        if (prior) return { sha256: sha(data), seq: prior.seq };
        if ((base === null && cur) || (base !== null && cur?.sha256 !== base)) throw Object.assign(new Error("conflict"), { code: "conflict" });
        ws.files.set(rel, { sha256: sha(data), data: Buffer.from(data), by: user, at: new Date(ws.clock.t).toISOString() });
        ws.versions.set(sha(data), Buffer.from(data));
        const seq = ++ws.seq;
        ws.log.push({ opId, kind: "put", path: rel, from: null, sha256: sha(data), base: cur?.sha256 ?? null, size: data.length, actor: user, seq, at: new Date(ws.clock.t).toISOString() });
        ws.announce("workspace_changed", user);
        return { sha256: sha(data), seq };
      },
      removeOp: async (rel: string, _base: string, opId: string) => {
        ws.files.delete(rel);
        const seq = ++ws.seq;
        ws.log.push({ opId, kind: "delete", path: rel, from: null, sha256: null, base: null, size: null, actor: user, seq, at: new Date(ws.clock.t).toISOString() });
        ws.announce("workspace_changed", user);
        return { seq };
      },
      renameOp: never,
    } as unknown as SyncBackend;
  }
  versions = new Map<string, Buffer>();

  calls(user: string): LiveCalls {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const s = this;
    const err = (m: string) => new Error(m);
    return {
      async rpc<T>(fn: string, a: Record<string, unknown>): Promise<T> {
        const builder = s.builders.has(user);
        if (fn === "set_live_mode") {
          if (!builder) throw err("not_live_builder");
          s.mode = a.p_mode as typeof s.mode;
          s.announce("live_changed", user);
          return { ok: true, mode: s.mode } as T;
        }
        if (fn === "add_live_note") {
          const kind = String(a.p_kind);
          if (s.mode === "off" && kind !== "comment") throw err("live_view_off");
          if (s.notes.filter((n) => n.author_id === user && s.clock.t - Date.parse(n.created_at) < 60_000).length >= 30) throw err("live_rate_limited");
          const status = kind === "comment" || s.mode === "watch" ? "noted" : "waiting";
          const note: Note = { id: crypto.randomUUID(), project_id: "p", author_id: user, author_name: user, kind, path: (a.p_path as string) ?? null, line: (a.p_line as number) ?? null, sha: (a.p_sha as string) ?? null, body: String(a.p_body), edit_text: (a.p_edit_text as string) ?? null, status, blocked_paths: [], reason: null, task_key: null, version: 1, evaluations: 0, created_at: new Date(s.clock.t).toISOString(), updated_at: new Date(s.clock.t).toISOString(), decided_by: null };
          s.notes.push(note);
          s.announce("live_changed", user);
          return { ok: true, id: note.id, status } as T;
        }
        if (fn === "decide_live_note") {
          if (!builder) throw err("not_live_builder");
          const n = s.notes.find((x) => x.id === a.p_note_id);
          if (!n) throw err("unknown_live_note");
          if (n.version !== a.p_version) return { ok: false, current: n.version, status: n.status } as T;
          const to = String(a.p_status);
          if (n.status === "merged" || n.status === "rejected" || (to === "waiting" && n.status !== "noted") || (to === "blocked" && n.status === "blocked" && (a.p_reason ?? "") === (n.reason ?? ""))) return { ok: true, unchanged: true, status: n.status, version: n.version } as T;
          if (to === "merged") {
            const held = [...s.reservations.map((r) => r.paths), ...s.claimedTasks.map((r) => r.paths)].flat();
            const hit = held.find((p) => n.path && pathsOverlap(n.path, p));
            if (hit) return { ok: false, blocked_by: hit, status: n.status, version: n.version } as T;
          }
          Object.assign(n, { status: to, reason: (a.p_reason as string) ?? null, blocked_paths: (a.p_paths as string[]) ?? [], task_key: (a.p_task_key as string) ?? null, version: n.version + 1, evaluations: Math.min(n.evaluations + 1, 5), decided_by: user, updated_at: new Date(s.clock.t).toISOString() });
          s.announce("live_changed", user);
          return { ok: true, status: to, version: n.version } as T;
        }
        if (fn === "publish_shared_tasks") {
          for (const t of a.p_tasks as { key: string; title: string; paths: string[] }[]) if (!s.tasks.some((x) => x.key === t.key)) s.tasks.push({ key: t.key, title: t.title, paths: t.paths });
          return [] as T;
        }
        throw err(`rpc ${fn} not simulated`);
      },
      async select<T>(table: string, query: string): Promise<T[]> {
        if (table === "shared_projects") return [{ live_mode: s.mode }] as T[];
        if (table === "live_notes") {
          const id = /[?&]id=eq\.([0-9a-f-]+)/.exec(query)?.[1];
          const rows = (id ? s.notes.filter((n) => n.id === id) : [...s.notes].sort((x, y) => (x.created_at < y.created_at ? 1 : -1))).map((n) => (/select=edit_text/.test(query) ? { edit_text: n.edit_text } : { ...n, edit_text: undefined }));
          return rows as T[];
        }
        if (table === "task_reservations") return s.reservations as T[];
        if (table === "shared_tasks") return s.claimedTasks as T[];
        if (table === "task_registry") return [] as T[];
        throw err(`select ${table} not simulated`);
      },
    };
  }
}

export interface Computer {
  name: string;
  isBuilder: boolean;
  workDir: string | null;
  sync: WorkspaceSync | null;
  service: LiveService;
  write: (rel: string, text: string) => void;
  read: (rel: string) => string | null;
  syncCycle: () => Promise<void>;
  mirrorHas: (rel: string) => boolean;
}

export const tmpRoot = (): string => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "orq-live-")));

export function computer(root: string, server: SimServer, name: string, o: { builder: boolean; paused?: (id: string) => boolean; git?: GitRunner; modeEveryMs?: number; builderName?: string; syncState?: LiveContext["syncState"] }): Computer {
  const dir = path.join(root, `${name}-data`);
  const workDir = o.builder ? path.join(root, `${name}-work`) : null;
  if (workDir) fs.mkdirSync(workDir, { recursive: true });
  const backend = server.backend(name);
  const sync = o.builder ? new WorkspaceSync({ dir, backend, settleMs: 0 }) : null;
  const mirrorFiles = path.join(dir, "files");
  if (server.builders && o.builder) server.builders.add(name);
  const ctx: LiveContext = {
    sharedProjectId: "p", userId: name, userName: name, builderName: o.builderName ?? "a", isBuilder: o.builder, backend, calls: server.calls(name), dir, mirrorFiles, workDir,
    nameOf: (u) => u, workLines: () => [],
    // As the teams service does it: what the computer's own sync engine says, and nothing for a computer that has none.
    ...(o.syncState ? { syncState: o.syncState } : sync ? { syncState: () => { const st = sync.current(); return { phase: st.phase, pending: st.pending, conflicts: st.conflicts.length, readOnly: st.readOnly, lastSyncAt: st.lastSyncAt, files: st.files }; } } : {}),
  };
  const service = new LiveService({ ...(o.paused ? { paused: o.paused } : {}), context: () => ctx, git: o.git ?? (async () => ({ code: 1, out: "no git" })), now: server.clock.now, signalDebounceMs: 0, modeEveryMs: o.modeEveryMs ?? 0, bridgeDebounceMs: 3600_000 });
  server.listeners.push((event, from) => { void from;
    service.signal("p", event === "workspace_changed" ? "files" : "live"); });
  return {
    name, isBuilder: o.builder, workDir, sync, service,
    write: (rel, text) => { const f = path.join(workDir!, ...rel.split("/")); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); },
    read: (rel) => { try { return fs.readFileSync(path.join(workDir!, ...rel.split("/")), "utf8"); } catch { return null; } },
    // The builder's chain: the bridge copies the working folder into the mirror, the unchanged engine sends it.
    syncCycle: async () => { service.bridgeNow("p"); await sync!.sync({ settleMs: 0 }); },
    mirrorHas: (rel) => fs.existsSync(path.join(mirrorFiles, ...rel.split("/"))),
  };
}

export const settle = (ms = 30) => new Promise<void>((r) => setTimeout(r, ms));
