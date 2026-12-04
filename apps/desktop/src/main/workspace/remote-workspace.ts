import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { builtinExclusion, skipDir } from "./sync-policy";

// The desktop side of remote and managed workspaces (Universal Workspace phase 3).
//
// RemoteWorkspaceClient talks to a workspace server (apps/live-server/src/workspace) over HTTPS with
// this member's own ticket, which Supabase issues for one project and one server (the server never
// sees the member's Supabase session). Idempotent requests are retried on network errors and 503.
//
// RemoteMirror keeps this computer's copy of the workspace in a folder of the app's own data, which the
// project's Manager and agents work in like a checkout. Pull brings in what changed on the server and
// Push sends what changed here; both compare with the version last seen (base), so a change made on
// both sides is never overwritten: it is reported as a conflict and the local file stays as it is.
// Phase 4 adds the ordered change feed and operations with ids (SyncBackend, used by workspace-sync.ts,
// which keeps the copy in step automatically); pull and push here remain for the first copy.

export interface RemoteFile { path: string; size: number; sha256: string; updatedAt: string; updatedBy: string | null }
export interface WorkspaceInfo { projectId: string; quotaBytes: number; usedBytes: number; files: number; role?: "owner" | "member" | "viewer" }

export class RemoteWorkspaceError extends Error {
  constructor(readonly code: "unauthorized" | "forbidden" | "conflict" | "quota" | "unavailable" | "not_found" | "bad_request" | "insecure", message: string, readonly current: string | null = null) {
    super(message);
  }
}

// What a mirror needs from where the workspace lives: an owner-run workspace server
// (RemoteWorkspaceClient) or this Supabase project's Storage (ManagedWorkspaceClient).
export interface WorkspaceBackend {
  list(): Promise<RemoteFile[]>;
  get(rel: string, sha256: string): Promise<Buffer>;
  put(rel: string, data: Buffer, base: string | null): Promise<string>;
  remove(rel: string, base: string): Promise<void>;
  // Housekeeping after changes (managed: removing old versions). Never fails the sync.
  afterChanges?(): Promise<void>;
}

// Phase 4: one change in the workspace's ordered log (its seq is the workspace version it leads to).
export interface SyncChange { seq: number; opId: string | null; kind: "put" | "delete" | "rename"; path: string; from: string | null; sha256: string | null; base: string | null; size: number | null; actor: string | null }
// last: the highest seq in the page, file change or not (work entries share the log in managed workspaces).
export interface ChangesPage { head: number; oldest: number; resync: boolean; events: SyncChange[]; last: number }

// What automatic sync needs on top of WorkspaceBackend: the change feed after a version, downloads that
// say which version they are, and changes under the client's operation id (a retry returns what the first
// attempt did, so nothing is applied twice). A refused change throws RemoteWorkspaceError "conflict" with
// the server's current version.
export interface SyncBackend extends WorkspaceBackend {
  readonly kind: "managed" | "remote";
  changes(since: number, limit?: number): Promise<ChangesPage>;
  getVersion(rel: string, sha256: string): Promise<{ data: Buffer; sha256: string | null }>;
  putOp(rel: string, data: Buffer, base: string | null, opId: string): Promise<{ sha256: string; seq: number | null }>;
  removeOp(rel: string, base: string, opId: string): Promise<{ seq: number | null }>;
  renameOp(from: string, to: string, base: string, opId: string): Promise<{ seq: number | null }>;
  // Phase 6: an earlier version by its hash, for history and restore. Throws "not_found" when it is no
  // longer kept (the retention passed).
  storedVersion(rel: string, sha256: string): Promise<Buffer>;
}

const KINDS: Record<string, SyncChange["kind"]> = { put: "put", delete: "delete", rename: "rename", "file.put": "put", "file.delete": "delete", "file.rename": "rename" };
const SHA = /^[0-9a-f]{64}$/;
const str = (v: unknown) => (typeof v === "string" ? v : null);

// Reads a change page from either backend's JSON (the workspace server's journal or workspace_changes),
// keeping only well-formed file changes.
export function parseChanges(raw: unknown): ChangesPage {
  const r = (raw ?? {}) as Record<string, unknown>;
  const events: SyncChange[] = [];
  let last = 0;
  for (const e of Array.isArray(r.events) ? (r.events as Record<string, unknown>[]) : []) {
    const kind = KINDS[String(e.kind)];
    const seq = Number(e.seq);
    if (Number.isSafeInteger(seq)) last = Math.max(last, seq);
    const p = str(e.path);
    if (!kind || !Number.isSafeInteger(seq) || !p) continue;
    const sha = str(e.sha256);
    const base = str(e.base);
    events.push({
      seq, kind, path: p, opId: str(e.opId) ?? str(e.op_id), from: str(e.from), sha256: sha && SHA.test(sha) ? sha : null, base: base && SHA.test(base) ? base : null,
      size: Number.isFinite(Number(e.size)) && e.size !== null ? Number(e.size) : null, actor: str(e.by) ?? str(e.actor),
    });
  }
  events.sort((a, b) => a.seq - b.seq);
  return { head: Number(r.head) || 0, oldest: Number(r.oldest) || 1, resync: r.resync === true, events, last };
}

export type TicketSource = (refresh: boolean) => Promise<{ ticket: string; endpoint: string }>;
type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body?: Uint8Array | string; signal?: AbortSignal }) => Promise<{ status: number; arrayBuffer(): Promise<ArrayBuffer>; text(): Promise<string>; headers?: { get(name: string): string | null } }>;

export function checkEndpoint(raw: string): string {
  const e = raw.replace(/\/+$/, "");
  if (/^https:\/\/[A-Za-z0-9.-]+(:\d{1,5})?$/.test(e) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/.test(e)) return e;
  throw new RemoteWorkspaceError("insecure", "A workspace server must use https://.");
}

const sha = (data: Buffer) => crypto.createHash("sha256").update(data).digest("hex");
const encodePath = (rel: string) => rel.split("/").map(encodeURIComponent).join("%2F");

export class RemoteWorkspaceClient implements SyncBackend {
  readonly kind = "remote" as const;
  private readonly fetch: Fetch;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly projectId: string, private readonly ticket: TicketSource, opts: { fetch?: Fetch; sleep?: (ms: number) => Promise<void>; attempts?: number } = {}) {
    this.fetch = opts.fetch ?? ((url, init) => fetch(url, init as RequestInit) as unknown as ReturnType<Fetch>);
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.attempts = opts.attempts ?? 4;
  }

  private readonly attempts: number;

  private async request(method: string, sub: string, body?: Buffer | string, headers: Record<string, string> = {}, idempotent = method === "GET"): Promise<{ status: number; data: Buffer; json: Record<string, unknown>; etag: string | null; version: number | null }> {
    let refreshed = false;
    for (let i = 0; ; i++) {
      const t = await this.ticket(refreshed);
      const base = checkEndpoint(t.endpoint);
      let r;
      try {
        r = await this.fetch(`${base}/v1/workspaces/${this.projectId}${sub}`, {
          method,
          headers: { Authorization: `Workspace ${t.ticket}`, ...headers },
          ...(body !== undefined ? { body: typeof body === "string" ? body : new Uint8Array(body) } : {}),
          signal: AbortSignal.timeout(120_000),
        });
      } catch {
        if (idempotent && i < this.attempts - 1) {
          await this.sleep(Math.min(8_000, 500 * 2 ** i));
          continue;
        }
        throw new RemoteWorkspaceError("unavailable", "The workspace server could not be reached. Check your connection and try again.");
      }
      const data = Buffer.from(await r.arrayBuffer());
      let json: Record<string, unknown> = {};
      try {
        json = JSON.parse(data.toString("utf8")) as Record<string, unknown>;
      } catch {
        /* a file */
      }
      // A ticket may have expired: one fresh ticket, then the answer stands.
      if (r.status === 401 && !refreshed) {
        refreshed = true;
        continue;
      }
      if ((r.status === 503 || r.status === 502) && idempotent && i < this.attempts - 1) {
        await this.sleep(Math.min(8_000, 500 * 2 ** i));
        continue;
      }
      const etag = r.headers?.get("etag") ?? null;
      const v = Number(r.headers?.get("x-workspace-version") ?? NaN);
      if (r.status < 400) return { status: r.status, data, json, etag: etag ? etag.replace(/"/g, "") : null, version: Number.isSafeInteger(v) ? v : null };
      const message = typeof json.message === "string" ? json.message : `The workspace server answered ${r.status}.`;
      const code = r.status === 401 ? "unauthorized" : r.status === 403 ? "forbidden" : r.status === 409 ? "conflict" : r.status === 507 || r.status === 413 ? "quota" : r.status === 404 ? "not_found" : r.status >= 500 ? "unavailable" : "bad_request";
      throw new RemoteWorkspaceError(code, message, typeof json.current === "string" ? json.current : null);
    }
  }

  // Owner: makes the project's storage on the server (idempotent; safe to retry).
  async provision(quotaBytes: number): Promise<WorkspaceInfo & { created: boolean }> {
    const r = await this.request("POST", "/provision", JSON.stringify({ quotaBytes }), { "Content-Type": "application/json" }, true);
    return r.json as unknown as WorkspaceInfo & { created: boolean };
  }

  async info(): Promise<WorkspaceInfo> {
    return (await this.request("GET", "")).json as unknown as WorkspaceInfo;
  }

  async list(): Promise<RemoteFile[]> {
    const files = (await this.request("GET", "/files")).json.files;
    return Array.isArray(files) ? (files as RemoteFile[]) : [];
  }

  async get(rel: string, _sha256?: string): Promise<Buffer> {
    void _sha256;
    return (await this.request("GET", `/files/${encodePath(rel)}`)).data;
  }

  // Writes a file if the server still has the version this computer last saw (null: a new file).
  // Retrying is safe: a write whose answer was lost shows as a conflict whose current version is ours.
  async put(rel: string, data: Buffer, base: string | null): Promise<string> {
    const mine = sha(data);
    try {
      await this.request("PUT", `/files/${encodePath(rel)}`, data, base ? { "If-Match": `"${base}"` } : { "If-None-Match": "*" }, true);
    } catch (error) {
      if (error instanceof RemoteWorkspaceError && error.code === "conflict" && error.current === mine) return mine;
      throw error;
    }
    return mine;
  }

  async remove(rel: string, base: string): Promise<void> {
    try {
      await this.request("DELETE", `/files/${encodePath(rel)}`, undefined, { "If-Match": `"${base}"` }, true);
    } catch (error) {
      if (error instanceof RemoteWorkspaceError && error.code === "not_found") return;
      throw error;
    }
  }

  // ---- phase 4 ----

  async changes(since: number, limit = 500): Promise<ChangesPage> {
    return parseChanges((await this.request("GET", `/events?since=${Math.max(0, Math.floor(since))}&limit=${limit}`)).json);
  }

  // The file as the server has it now, with the version the server says it is (its ETag).
  async getVersion(rel: string, _sha256: string): Promise<{ data: Buffer; sha256: string | null }> {
    void _sha256;
    const r = await this.request("GET", `/files/${encodePath(rel)}`);
    return { data: r.data, sha256: r.etag && SHA.test(r.etag) ? r.etag : null };
  }

  async storedVersion(_rel: string, hash: string): Promise<Buffer> {
    void _rel;
    if (!SHA.test(hash)) throw new RemoteWorkspaceError("bad_request", "Unknown version.");
    const data = (await this.request("GET", `/versions/${hash}`)).data;
    if (sha(data) !== hash) throw new RemoteWorkspaceError("unavailable", "That version arrived damaged; try again.");
    return data;
  }

  async putOp(rel: string, data: Buffer, base: string | null, opId: string): Promise<{ sha256: string; seq: number | null }> {
    const mine = sha(data);
    try {
      const r = await this.request("PUT", `/files/${encodePath(rel)}`, data, { ...(base ? { "If-Match": `"${base}"` } : { "If-None-Match": "*" }), "X-Op-Id": opId }, true);
      return { sha256: mine, seq: Number.isSafeInteger(r.json.seq) ? (r.json.seq as number) : null };
    } catch (error) {
      if (error instanceof RemoteWorkspaceError && error.code === "conflict" && error.current === mine) return { sha256: mine, seq: null };
      throw error;
    }
  }

  async removeOp(rel: string, base: string, opId: string): Promise<{ seq: number | null }> {
    try {
      return { seq: (await this.request("DELETE", `/files/${encodePath(rel)}`, undefined, { "If-Match": `"${base}"`, "X-Op-Id": opId }, true)).version };
    } catch (error) {
      if (error instanceof RemoteWorkspaceError && error.code === "not_found") return { seq: null };
      throw error;
    }
  }

  async renameOp(from: string, to: string, base: string, opId: string): Promise<{ seq: number | null }> {
    const r = await this.request("POST", "/rename", JSON.stringify({ from, to, base, opId }), { "Content-Type": "application/json" }, true);
    return { seq: Number.isSafeInteger(r.json.seq) ? (r.json.seq as number) : null };
  }
}

// full: set when uploading stopped because the workspace has no room left (the reason, for the person).
export interface SyncReport { downloaded: string[]; uploaded: string[]; removed: string[]; conflicts: { path: string; reason: string }[]; unchanged: number; full?: string | null; renamed?: { from: string; to: string }[]; version?: number | null }

const SKIP_DIRS = new Set([".git", "node_modules", ".orqestra-tmp"]);
const MAX_LOCAL_FILE = 25 * 1024 * 1024;

// The local copy of a workspace: <dir>/files is what agents see; <dir>/state.json the version of each
// file last agreed with the server.
export class RemoteMirror {
  readonly filesDir: string;
  private readonly stateFile: string;

  constructor(readonly dir: string, private readonly client: WorkspaceBackend) {
    this.filesDir = path.join(dir, "files");
    this.stateFile = path.join(dir, "state.json");
  }

  private state(): Record<string, string> {
    try {
      const v = JSON.parse(fs.readFileSync(this.stateFile, "utf8")) as { base?: Record<string, string> };
      return v.base && typeof v.base === "object" ? v.base : {};
    } catch {
      return {};
    }
  }

  private save(base: Record<string, string>): void {
    fs.mkdirSync(this.dir, { recursive: true });
    // Automatic sync (workspace-sync.ts) keeps more in the same file: keep it, but its version (cursor)
    // no longer describes this copy after a whole-file pull or push, so it compares everything next time.
    let kept: Record<string, unknown> = {};
    try {
      kept = JSON.parse(fs.readFileSync(this.stateFile, "utf8")) as Record<string, unknown>;
    } catch {
      /* first save */
    }
    const tmp = `${this.stateFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ ...kept, version: kept.version ?? 1, base, cursor: null }, null, 1));
    fs.renameSync(tmp, this.stateFile);
  }

  private full(rel: string): string {
    const parts = rel.split("/");
    if (parts.some((p) => !p || p === "." || p === ".." || /[\\:]/.test(p))) throw new Error(`Refused path from the server: ${rel}`);
    const full = path.join(this.filesDir, ...parts);
    if (!path.resolve(full).startsWith(path.resolve(this.filesDir) + path.sep)) throw new Error(`Refused path from the server: ${rel}`);
    return full;
  }

  private localSha(rel: string): string | null {
    try {
      const full = this.full(rel);
      if (fs.lstatSync(full).isSymbolicLink()) return null;
      return sha(fs.readFileSync(full));
    } catch {
      return null;
    }
  }

  // Every regular file under files/ (links and build folders left out).
  localFiles(): string[] {
    const out: string[] = [];
    const walk = (dir: string, prefix: string) => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (e.isSymbolicLink() || e.name.endsWith(".orqestra-tmp")) continue;
        const rel = prefix ? `${prefix}/${e.name}` : e.name;
        if (e.isDirectory()) {
          if (!SKIP_DIRS.has(e.name)) walk(path.join(dir, e.name), rel);
        } else if (e.isFile()) out.push(rel);
      }
    };
    walk(this.filesDir, "");
    return out.sort();
  }

  // Brings in the server's changes. A file changed here and there stays as it is here (conflict).
  async pull(): Promise<SyncReport> {
    fs.mkdirSync(this.filesDir, { recursive: true });
    const base = this.state();
    const remote = await this.client.list();
    const report: SyncReport = { downloaded: [], uploaded: [], removed: [], conflicts: [], unchanged: 0 };
    const seen = new Set<string>();
    for (const f of remote) {
      seen.add(f.path);
      const local = this.localSha(f.path);
      if (local === f.sha256) {
        base[f.path] = f.sha256;
        report.unchanged++;
        continue;
      }
      const known = base[f.path] ?? null;
      const changedHere = local !== null && local !== known;
      if (changedHere) {
        report.conflicts.push({ path: f.path, reason: "Changed here and on the server. Your copy was kept." });
        continue;
      }
      const data = await this.client.get(f.path, f.sha256);
      if (sha(data) !== f.sha256) {
        report.conflicts.push({ path: f.path, reason: "It changed on the server while it was read. Pull again." });
        continue;
      }
      const full = this.full(f.path);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      const tmp = `${full}.${process.pid}.orqestra-tmp`;
      fs.writeFileSync(tmp, data);
      fs.renameSync(tmp, full);
      base[f.path] = f.sha256;
      report.downloaded.push(f.path);
    }
    // Removed on the server: removed here too, unless it changed here.
    for (const rel of Object.keys(base)) {
      if (seen.has(rel)) continue;
      const local = this.localSha(rel);
      if (local === null || local === base[rel]) {
        if (local !== null) fs.rmSync(this.full(rel), { force: true });
        delete base[rel];
        if (local !== null) report.removed.push(rel);
      } else report.conflicts.push({ path: rel, reason: "Removed on the server but changed here. Your copy was kept." });
    }
    this.save(base);
    return report;
  }

  // Sends this computer's changes. A file the server changed meanwhile is not overwritten (conflict).
  async push(): Promise<SyncReport> {
    fs.mkdirSync(this.filesDir, { recursive: true });
    const base = this.state();
    const report: SyncReport = { downloaded: [], uploaded: [], removed: [], conflicts: [], unchanged: 0 };
    const local = this.localFiles();
    for (const rel of local) {
      const full = this.full(rel);
      if (fs.statSync(full).size > MAX_LOCAL_FILE) {
        report.conflicts.push({ path: rel, reason: "Larger than 25 MB; not uploaded." });
        continue;
      }
      const data = fs.readFileSync(full);
      const mine = sha(data);
      if (base[rel] === mine) {
        report.unchanged++;
        continue;
      }
      try {
        base[rel] = await this.client.put(rel, data, base[rel] ?? null);
        report.uploaded.push(rel);
      } catch (error) {
        if (error instanceof RemoteWorkspaceError && error.code === "conflict") report.conflicts.push({ path: rel, reason: "Someone changed it on the server first. Pull, compare, then upload again." });
        else if (error instanceof RemoteWorkspaceError && error.code === "quota") {
          // No room left: what was uploaded stays uploaded; the rest waits (nothing is lost here).
          report.full = error.message;
          break;
        } else {
          this.save(base);
          throw error;
        }
      }
    }
    const present = new Set(local);
    for (const rel of Object.keys(base)) {
      if (present.has(rel) || report.full) continue;
      try {
        await this.client.remove(rel, base[rel]!);
        delete base[rel];
        report.removed.push(rel);
      } catch (error) {
        if (error instanceof RemoteWorkspaceError && error.code === "conflict") report.conflicts.push({ path: rel, reason: "Removed here but changed on the server. Pull to get it back." });
        else {
          this.save(base);
          throw error;
        }
      }
    }
    this.save(base);
    try {
      await this.client.afterChanges?.();
    } catch {
      /* housekeeping is tried again after the next upload */
    }
    return report;
  }

  // Copies a folder's files into an empty mirror (the owner's existing project, when the workspace is
  // made). Links, build folders and very large files are left out; nothing is copied over a file.
  seedFrom(source: string): number {
    if (this.localFiles().length) return 0;
    let n = 0;
    const walk = (dir: string, prefix: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.isSymbolicLink()) continue;
        const rel = prefix ? `${prefix}/${e.name}` : e.name;
        if (e.isDirectory()) {
          if (!SKIP_DIRS.has(e.name) && !skipDir(e.name)) walk(path.join(dir, e.name), rel);
        } else if (e.isFile() && !builtinExclusion(rel) && fs.statSync(path.join(dir, e.name)).size <= MAX_LOCAL_FILE) {
          const target = this.full(rel);
          if (fs.existsSync(target)) continue;
          fs.mkdirSync(path.dirname(target), { recursive: true });
          fs.copyFileSync(path.join(dir, e.name), target);
          n++;
        }
      }
    };
    fs.mkdirSync(this.filesDir, { recursive: true });
    walk(source, "");
    return n;
  }
}
