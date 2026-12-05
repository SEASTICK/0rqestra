import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { RemoteWorkspaceError, type SyncBackend, type SyncChange } from "./remote-workspace";
import { scanWorkspace, syncablePath } from "./sync-policy";

// Automatic, incremental synchronization of a shared project's files (Universal Workspace phase 4).
//
// This computer's copy lives in <dir>/files (what the Manager and agents work in); <dir>/state.json keeps,
// written atomically after every step:
//   base      the version (SHA-256) of each file last agreed with the workspace
//   cursor    the workspace version (the seq of the last change applied from the ordered log)
//   pending   operations being sent, each with its operation id, written BEFORE it is sent, so after a
//             crash or a lost answer the same operation is sent again under the same id and the server
//             returns what the first attempt did (never applied twice)
//   conflicts changes made here and there to the same file; both versions are kept (ours in files/,
//             theirs in <dir>/conflicts/<id>) until a person chooses, and the file is not sent meanwhile
//   sent      ids of our recent operations, so their echo in the log is recognised as ours
//
// One cycle (sync()):
//   1. pull: the changes after cursor, in order; each is replayed idempotently (it carries the hash it
//      leads to, so a duplicate or replayed change does nothing). No cursor yet, or the log no longer
//      reaches back that far (resync): the whole file list is compared instead (initial sync).
//   2. push: the files under files/ (the built-in exclusions and the project's ignore files left out) are
//      compared with base: new, changed, removed and renamed files become operations, sent with the
//      version they started from, so a teammate's newer change is never overwritten.
// Downloads land in a temporary file, are checked against their hash, and replace the file in one rename;
// an interrupted transfer leaves the file as it was and is retried. Paths that would leave the workspace
// or that the built-in rules refuse (credentials, dependencies, caches) are never written, whoever sends
// them. Everything is plain rules: deterministic, no model calls.

// stale_edit (phase 5): a save made here after a teammate's newer version arrived, which drops their
// change (an editor that still had the old file open). Kept aside like any conflict, never sent over it.
export type ConflictKind = "both_changed" | "deleted_here" | "deleted_there" | "stale_edit";
export interface SyncConflict {
  id: string;
  path: string;
  kind: ConflictKind;
  // Our version (null: removed here) and theirs (null: removed there).
  localSha: string | null;
  remoteSha: string | null;
  // The file in <dir>/conflicts holding their version (null when they removed it).
  theirCopy: string | null;
  by: string | null;
  at: number;
}

export interface PendingOp { opId: string; kind: "put" | "delete" | "rename"; path: string; from: string | null; base: string | null; sha256: string | null }

interface State {
  version: 2;
  cursor: number | null;
  base: Record<string, string>;
  pending: PendingOp[];
  conflicts: SyncConflict[];
  sent: string[];
  hashes: Record<string, [number, number, string]>;
  // Files a teammate's version replaced while they were unchanged here: the version before (from) and
  // theirs (to), both kept in <dir>/previous, so the next local save can be checked against them.
  pulled: Record<string, { from: string; to: string; at: number }>;
}

// How long a teammate's update is checked against later saves (text), and for files that are not text
// (any save then keeps both, since they cannot be compared line by line).
const STALE_WINDOW_MS = 24 * 3600_000;
const STALE_BINARY_MS = 10 * 60_000;

const isBinary = (b: Buffer) => b.subarray(0, 8000).includes(0);

// Whether a local save c, made after the teammate's version b replaced a (unchanged here), drops their
// change: it misses lines they added or brings back lines they removed (for a change that did both, it
// must do both). Lines are compared as multisets, ignoring blank lines and trailing spaces. A line they
// added that was edited here (a new line here contains it, or shares most of its start and end) counts as
// kept, not dropped: editing a teammate's new line is ordinary work. Deterministic.
export function staleEdit(a: Buffer, b: Buffer, c: Buffer): boolean {
  if (c.equals(b)) return false;
  if (isBinary(a) || isBinary(b) || isBinary(c)) return true;
  const count = (x: Buffer) => {
    const m = new Map<string, number>();
    for (const line of x.toString("utf8").split(/\r?\n/)) {
      const l = line.trimEnd();
      if (l.trim()) m.set(l, (m.get(l) ?? 0) + 1);
    }
    return m;
  };
  const A = count(a), B = count(b), C = count(c);
  const added = [...B].filter(([l, n]) => n > (A.get(l) ?? 0)).map(([l]) => l);
  const removed = [...A].filter(([l, n]) => n > (B.get(l) ?? 0)).map(([l]) => l);
  if (!added.length && !removed.length) return false;
  // Lines written here that are in neither version: candidates for an edit of one of their new lines.
  const fresh = [...C.keys()].filter((l) => !A.has(l) && !B.has(l));
  const edited = (l: string) => fresh.some((m) => {
    if (m.includes(l) || l.includes(m)) return true;
    let p = 0;
    while (p < l.length && p < m.length && l[p] === m[p]) p++;
    let s = 0;
    while (s < l.length - p && s < m.length - p && l[l.length - 1 - s] === m[m.length - 1 - s]) s++;
    return p + s >= 0.6 * Math.max(l.length, m.length);
  });
  const missing = added.some((l) => (C.get(l) ?? 0) < (B.get(l) ?? 0) && !edited(l));
  const revived = removed.some((l) => (C.get(l) ?? 0) > (B.get(l) ?? 0));
  if (added.length && removed.length) return missing && revived;
  return added.length ? missing : revived;
}

export interface CycleReport {
  downloaded: string[];
  uploaded: string[];
  removed: string[];
  renamed: { from: string; to: string }[];
  conflicts: SyncConflict[];
  refused: string[];
  resynced: boolean;
  // Phase 6: the workspace was reset (its version went back, e.g. an owner's server restored or replaced):
  // nothing was removed here, and this copy's files were sent again so the work is not lost.
  recovered?: string[];
  version: number | null;
  // Set when sending stopped because the workspace has no room left (what was sent stays sent; the rest
  // waits here, nothing is lost).
  full?: string | null;
  // Files left for a later cycle because they were still being written (the controller checks again
  // shortly, so an edit goes out about a second after the last keystroke rather than at the next poll).
  settling?: number;
  // Phase 8: files the shared project refused because another person holds a reservation on them
  // ("path_reserved", decided by the server). They stay as they are on this computer and are offered again
  // in a later cycle; nothing is lost and nothing else waits for them.
  reserved?: string[];
}

export type SyncPhase = "idle" | "syncing" | "offline" | "host_unavailable" | "denied" | "error";
export interface SyncStatus {
  phase: SyncPhase;
  version: number | null;
  pending: number;
  conflicts: SyncConflict[];
  lastSyncAt: number | null;
  message: string | null;
  readOnly: boolean;
  // How many files this copy holds in step with the workspace.
  files: number;
}

export class TransferError extends Error {}

const sha = (data: Buffer) => crypto.createHash("sha256").update(data).digest("hex");
const MAX_FILE = 25 * 1024 * 1024;
const MAX_SENT = 500;
const MAX_BACKUPS = 5;

// One entry of a file's shared history (from the workspace's change log).
export interface HistoryEntry { version: number; kind: "put" | "delete" | "rename"; path: string; from: string | null; sha256: string | null; base: string | null; by: string | null }

// A copy of this computer's workspace files, made before anything replaces many of them at once (a
// restore, a full compare that removes files) or when a person asks. Kept in <dir>/backups, the newest 5.
export interface BackupInfo { id: string; at: number; reason: string; version: number | null; files: number }

export interface WorkspaceSyncOptions {
  dir: string;
  backend: SyncBackend;
  // Viewers only receive.
  canWrite?: boolean | undefined;
  // Files changed less than this long ago are left for the next cycle (they may still be written).
  settleMs?: number;
  now?: () => number;
  newId?: () => string;
}

export class WorkspaceSync {
  readonly filesDir: string;
  private readonly stateFile: string;
  private readonly conflictsDir: string;
  private readonly previousDir: string;
  private readonly now: () => number;
  private readonly newId: () => string;
  private status: SyncStatus;

  constructor(private readonly o: WorkspaceSyncOptions) {
    this.filesDir = path.join(o.dir, "files");
    this.stateFile = path.join(o.dir, "state.json");
    this.conflictsDir = path.join(o.dir, "conflicts");
    this.previousDir = path.join(o.dir, "previous");
    this.now = o.now ?? Date.now;
    this.newId = o.newId ?? (() => crypto.randomUUID());
    const s = this.load();
    this.status = { phase: "idle", version: s.cursor, pending: s.pending.length, conflicts: s.conflicts, lastSyncAt: null, message: null, readOnly: o.canWrite === false, files: Object.keys(s.base).length };
  }

  current(): SyncStatus {
    return { ...this.status, conflicts: [...this.status.conflicts] };
  }

  // ---- state ----

  private load(): State {
    try {
      const v = JSON.parse(fs.readFileSync(this.stateFile, "utf8")) as Partial<State> & { base?: Record<string, string> };
      return {
        version: 2,
        cursor: Number.isSafeInteger(v.cursor) ? (v.cursor as number) : null,
        base: v.base && typeof v.base === "object" ? v.base : {},
        pending: Array.isArray(v.pending) ? v.pending : [],
        conflicts: Array.isArray(v.conflicts) ? v.conflicts : [],
        sent: Array.isArray(v.sent) ? v.sent.slice(-MAX_SENT) : [],
        hashes: v.hashes && typeof v.hashes === "object" ? v.hashes : {},
        pulled: v.pulled && typeof v.pulled === "object" ? v.pulled : {},
      };
    } catch {
      return { version: 2, cursor: null, base: {}, pending: [], conflicts: [], sent: [], hashes: {}, pulled: {} };
    }
  }

  private save(s: State): void {
    fs.mkdirSync(this.o.dir, { recursive: true });
    const tmp = `${this.stateFile}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(s));
    fs.renameSync(tmp, this.stateFile);
    this.status.version = s.cursor;
    this.status.pending = s.pending.length;
    this.status.conflicts = s.conflicts;
    this.status.files = Object.keys(s.base).length;
  }

  // ---- local files ----

  private full(rel: string): string {
    const safe = syncablePath(rel);
    if (!safe) throw new Error(`Refused path: ${rel}`);
    const full = path.join(this.filesDir, ...safe.split("/"));
    if (!path.resolve(full).startsWith(path.resolve(this.filesDir) + path.sep)) throw new Error(`Refused path: ${rel}`);
    // No folder on the way may be a link (it could lead out of the workspace).
    let cur = this.filesDir;
    for (const part of safe.split("/").slice(0, -1)) {
      cur = path.join(cur, part);
      try {
        if (fs.lstatSync(cur).isSymbolicLink()) throw new Error(`Refused path through a link: ${rel}`);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") break;
        throw error;
      }
    }
    return full;
  }

  // The local file's hash, or null when it does not exist (or is not a regular file).
  private localSha(rel: string, s?: State): string | null {
    let full: string;
    try {
      full = this.full(rel);
    } catch {
      return null;
    }
    let st: fs.Stats;
    try {
      st = fs.lstatSync(full);
    } catch {
      return null;
    }
    if (!st.isFile()) return null;
    const cached = s?.hashes[rel];
    if (cached && cached[0] === st.size && cached[1] === st.mtimeMs) return cached[2];
    try {
      const h = sha(fs.readFileSync(full));
      if (s) s.hashes[rel] = [st.size, st.mtimeMs, h];
      return h;
    } catch {
      return null;
    }
  }

  // Writes a file atomically: a temporary file next to it, then one rename.
  private writeLocal(rel: string, data: Buffer, s: State): void {
    const full = this.full(rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    // The folder actually written to must resolve inside the workspace, so neither a symbolic link nor a
    // Windows junction (made at any time, even after the check in full()) can lead the write elsewhere.
    const realDir = fs.realpathSync.native(path.dirname(full));
    const realRoot = fs.realpathSync.native(this.filesDir);
    if (realDir !== realRoot && !realDir.startsWith(realRoot + path.sep)) throw new Error(`Refused path (outside the workspace): ${rel}`);
    if (fs.existsSync(full) && fs.lstatSync(full).isSymbolicLink()) throw new Error(`Refused path (a link): ${rel}`);
    const tmp = `${full}.${crypto.randomBytes(4).toString("hex")}.orqestra-tmp`;
    fs.writeFileSync(tmp, data);
    try {
      fs.renameSync(tmp, full);
    } catch (error) {
      fs.rmSync(tmp, { force: true });
      throw new TransferError(`${rel} is in use and could not be replaced yet: ${(error as Error).message}`);
    }
    delete s.hashes[rel];
  }

  private removeLocal(rel: string, s: State): void {
    const full = this.full(rel);
    fs.rmSync(full, { force: true });
    delete s.hashes[rel];
    // Empty folders left behind go too (never the workspace folder itself).
    let dir = path.dirname(full);
    while (path.resolve(dir).startsWith(path.resolve(this.filesDir) + path.sep)) {
      try {
        fs.rmdirSync(dir);
      } catch {
        break;
      }
      dir = path.dirname(dir);
    }
  }

  // Temporary files of a download that was interrupted (the app quit or crashed during it).
  private cleanupTemp(): void {
    const walk = (dir: string) => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (e.isSymbolicLink()) continue;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full);
        else if (e.name.endsWith(".orqestra-tmp")) fs.rmSync(full, { force: true });
      }
    };
    walk(this.filesDir);
  }

  // Downloads a version and checks it. "superseded": the server has a newer version already (a later
  // change in the log brings it). A broken or cut-off transfer throws TransferError (tried again later).
  private async download(rel: string, want: string, size: number | null): Promise<Buffer | "superseded"> {
    let got: { data: Buffer; sha256: string | null };
    try {
      got = await this.o.backend.getVersion(rel, want);
    } catch (error) {
      if (error instanceof RemoteWorkspaceError && error.code === "not_found") return "superseded";
      throw error;
    }
    const actual = sha(got.data);
    if (actual === want) return got.data;
    if (got.sha256 && got.sha256 !== want && (size === null || got.data.length === size || got.sha256 === actual)) return "superseded";
    throw new TransferError(`The download of ${rel} was cut off or damaged (${got.data.length} bytes); it will be tried again.`);
  }

  private keepPrevious(hash: string, data: Buffer): void {
    fs.mkdirSync(this.previousDir, { recursive: true });
    const file = path.join(this.previousDir, `${hash}.bin`);
    if (fs.existsSync(file)) return;
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, file);
  }

  private readPrevious(hash: string): Buffer | null {
    try {
      const data = fs.readFileSync(path.join(this.previousDir, `${hash}.bin`));
      return sha(data) === hash ? data : null;
    } catch {
      return null;
    }
  }

  // Forgets teammate updates that no longer need checking, and their kept versions.
  private prunePulled(s: State): void {
    for (const [rel, p] of Object.entries(s.pulled)) {
      if (s.base[rel] !== p.to || this.now() - p.at > STALE_WINDOW_MS) delete s.pulled[rel];
    }
    const keep = new Set(Object.values(s.pulled).flatMap((p) => [`${p.from}.bin`, `${p.to}.bin`]));
    let names: string[];
    try {
      names = fs.readdirSync(this.previousDir);
    } catch {
      return;
    }
    for (const n of names) if (!keep.has(n)) fs.rmSync(path.join(this.previousDir, n), { force: true });
  }

  private saveTheirs(id: string, data: Buffer): string {
    fs.mkdirSync(this.conflictsDir, { recursive: true });
    const name = `${id}.bin`;
    const tmp = path.join(this.conflictsDir, `${name}.tmp`);
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, path.join(this.conflictsDir, name));
    return name;
  }

  private dropTheirs(c: SyncConflict): void {
    if (c.theirCopy) fs.rmSync(path.join(this.conflictsDir, c.theirCopy), { force: true });
  }

  private async conflict(s: State, rel: string, kind: ConflictKind, local: string | null, remote: string | null, by: string | null, size: number | null, report: CycleReport): Promise<void> {
    const existing = s.conflicts.find((c) => c.path === rel);
    let theirs: Buffer | "superseded" | null = null;
    if (remote) theirs = await this.download(rel, remote, size);
    if (theirs === "superseded") return; // a later change of the log will record the newer version
    const id = existing?.id ?? this.newId();
    if (existing) this.dropTheirs(existing);
    const c: SyncConflict = { id, path: rel, kind, localSha: local, remoteSha: remote, theirCopy: theirs ? this.saveTheirs(id, theirs) : null, by, at: this.now() };
    s.conflicts = [...s.conflicts.filter((x) => x.path !== rel), c];
    report.conflicts.push(c);
  }

  // ---- pull ----

  private async applyPut(s: State, e: { path: string; sha256: string; size: number | null; actor: string | null }, report: CycleReport): Promise<void> {
    const rel = e.path;
    const local = this.localSha(rel, s);
    const open = s.conflicts.find((c) => c.path === rel);
    if (local === e.sha256) {
      s.base[rel] = e.sha256;
      if (open) {
        this.dropTheirs(open);
        s.conflicts = s.conflicts.filter((c) => c !== open);
      }
      return;
    }
    if (open) {
      // Still undecided: keep their newest version next to ours.
      await this.conflict(s, rel, local === null ? "deleted_here" : "both_changed", local, e.sha256, e.actor, e.size, report);
      return;
    }
    const known = s.base[rel] ?? null;
    if (local === known) {
      const data = await this.download(rel, e.sha256, e.size);
      if (data === "superseded") return;
      // Changed here while it was downloading: keep both.
      if (this.localSha(rel, s) !== local) {
        await this.conflict(s, rel, "both_changed", this.localSha(rel, s), e.sha256, e.actor, e.size, report);
        return;
      }
      // The version it replaces and theirs are kept for a while, so a save from an editor that still had
      // the old version open is recognised (see plan) instead of silently undoing their change.
      if (local !== null) {
        try {
          this.keepPrevious(local, fs.readFileSync(this.full(rel)));
          this.keepPrevious(e.sha256, data);
          s.pulled[rel] = { from: local, to: e.sha256, at: this.now() };
        } catch {
          delete s.pulled[rel];
        }
      }
      this.writeLocal(rel, data, s);
      s.base[rel] = e.sha256;
      report.downloaded.push(rel);
      return;
    }
    await this.conflict(s, rel, local === null ? "deleted_here" : "both_changed", local, e.sha256, e.actor, e.size, report);
  }

  private async applyDelete(s: State, rel: string, before: string | null, by: string | null, report: CycleReport): Promise<void> {
    const local = this.localSha(rel, s);
    const open = s.conflicts.find((c) => c.path === rel);
    if (open) {
      if (local === null) {
        // Removed on both sides: nothing left to decide.
        this.dropTheirs(open);
        s.conflicts = s.conflicts.filter((c) => c !== open);
        delete s.base[rel];
      } else await this.conflict(s, rel, "deleted_there", local, null, by, null, report);
      return;
    }
    if (local === null) {
      delete s.base[rel];
      return;
    }
    if (local === s.base[rel] || (before !== null && local === before)) {
      this.removeLocal(rel, s);
      delete s.base[rel];
      report.removed.push(rel);
      return;
    }
    await this.conflict(s, rel, "deleted_there", local, null, by, null, report);
  }

  private async applyChange(s: State, e: SyncChange, report: CycleReport): Promise<void> {
    const rel = syncablePath(e.path);
    const from = e.from ? syncablePath(e.from) : null;
    if (!rel || (e.kind === "rename" && !from)) {
      report.refused.push(e.path);
      return;
    }
    // Our own operation coming back: the workspace now has what we sent. base follows it; the file here is
    // left alone (it may have changed again since, and is then sent on the next push).
    if (e.opId && s.sent.includes(e.opId)) {
      if (e.kind === "put" && e.sha256) s.base[rel] = e.sha256;
      else if (e.kind === "delete") delete s.base[rel];
      else if (e.kind === "rename" && from && e.sha256) {
        delete s.base[from];
        s.base[rel] = e.sha256;
      }
      return;
    }
    if (e.kind === "put" && e.sha256) return this.applyPut(s, { path: rel, sha256: e.sha256, size: e.size, actor: e.actor }, report);
    if (e.kind === "delete") return this.applyDelete(s, rel, e.base, e.actor, report);
    if (e.kind === "rename" && from && e.sha256) {
      const atFrom = this.localSha(from, s);
      const atTo = this.localSha(rel, s);
      const fromUnchanged = atFrom === e.sha256 && (s.base[from] ?? null) === e.sha256;
      if (fromUnchanged && atTo === null && !s.conflicts.some((c) => c.path === from || c.path === rel)) {
        // Moved without changes on either side: one local rename, nothing to download.
        const target = this.full(rel);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.renameSync(this.full(from), target);
        delete s.hashes[from];
        delete s.base[from];
        s.base[rel] = e.sha256;
        this.removeLocal(from, s); // empty folders
        report.renamed.push({ from, to: rel });
        return;
      }
      // Anything else: the new path gets the content, then the old path is removed (each with its checks).
      await this.applyPut(s, { path: rel, sha256: e.sha256, size: e.size, actor: e.actor }, report);
      await this.applyDelete(s, from, e.sha256, e.actor, report);
    }
  }

  // Compares the whole file list (the first time, or when the log no longer reaches back far enough).
  private async reconcile(s: State, report: CycleReport): Promise<void> {
    const head = (await this.o.backend.changes(0, 1)).head;
    const remote = await this.o.backend.list();
    // The workspace's version went back: it was reset or replaced (an owner's server reinstalled, a
    // restore from an old disk). What it lacks is not a teammate's deletion: nothing is removed here, and
    // this copy's files are sent again (as new files), so no work is lost.
    const reset = s.cursor !== null && head < s.cursor;
    const remotePaths = new Set(remote.map((f) => syncablePath(f.path)).filter((p): p is string => !!p));
    const goes = Object.keys(s.base).filter((rel) => !remotePaths.has(rel) && this.localSha(rel, s) !== null);
    if (goes.length) this.backup(reset ? "Before recovering from a workspace reset" : "Before removing files a full compare found removed", s);
    const seen = new Set<string>();
    for (const f of remote) {
      const rel = syncablePath(f.path);
      if (!rel) {
        report.refused.push(f.path);
        continue;
      }
      seen.add(rel);
      await this.applyPut(s, { path: rel, sha256: f.sha256, size: f.size, actor: f.updatedBy }, report);
    }
    for (const rel of Object.keys(s.base)) {
      if (seen.has(rel)) continue;
      if (reset) {
        // Forget the old base: the next push sends the file as new.
        delete s.base[rel];
        if (this.localSha(rel, s) !== null) (report.recovered ??= []).push(rel);
      } else await this.applyDelete(s, rel, null, null, report);
    }
    s.cursor = head;
    report.resynced = true;
    this.save(s);
  }

  private async pull(s: State, report: CycleReport): Promise<void> {
    if (s.cursor === null) return this.reconcile(s, report);
    for (let pages = 0; pages < 100; pages++) {
      const page = await this.o.backend.changes(s.cursor ?? 0);
      if (page.resync) return this.reconcile(s, report);
      const from: number = s.cursor ?? 0;
      const fresh = page.events.filter((e) => e.seq > from);
      for (const e of fresh) {
        await this.applyChange(s, e, report);
        s.cursor = e.seq;
        this.save(s);
      }
      // Entries that are not file changes (or none at all while the head is ahead) move the cursor too.
      const reached: number = page.last > from ? page.last : page.head;
      if ((s.cursor ?? 0) < reached) {
        s.cursor = reached;
        this.save(s);
      }
      if (page.last <= from || (s.cursor ?? 0) >= page.head) return;
    }
  }

  // ---- push ----

  private settling = 0;

  // A local change to a file a teammate's version recently replaced: if it drops their change (an editor
  // saved the old version over it), it is not sent. Both versions are kept and shown as a conflict, so a
  // person decides. Returns true when the change was held back.
  private staleSave(s: State, rel: string, localSha: string, report: CycleReport): boolean {
    const p = s.pulled[rel];
    if (!p || s.base[rel] !== p.to) return false;
    const before = this.readPrevious(p.from);
    const theirs = this.readPrevious(p.to);
    let mine: Buffer;
    try {
      mine = fs.readFileSync(this.full(rel));
    } catch {
      return false;
    }
    if (!before || !theirs || sha(mine) !== localSha) return false;
    const binary = isBinary(before) || isBinary(theirs) || isBinary(mine);
    if ((binary && this.now() - p.at > STALE_BINARY_MS) || !staleEdit(before, theirs, mine)) {
      // A save that keeps their change is an ordinary edit: sent as usual, and no longer checked.
      delete s.pulled[rel];
      return false;
    }
    const id = this.newId();
    const c: SyncConflict = { id, path: rel, kind: "stale_edit", localSha, remoteSha: p.to, theirCopy: this.saveTheirs(id, theirs), by: null, at: this.now() };
    s.conflicts = [...s.conflicts.filter((x) => x.path !== rel), c];
    delete s.pulled[rel];
    report.conflicts.push(c);
    return true;
  }

  private plan(s: State, settle: number, report: CycleReport): PendingOp[] {
    const conflicted = new Set(s.conflicts.map((c) => c.path));
    const all = scanWorkspace(this.filesDir).files;
    const tooLarge = new Set(all.filter((f) => f.size > MAX_FILE).map((f) => f.rel));
    const scan = all.filter((f) => !conflicted.has(f.rel) && f.size <= MAX_FILE);
    const local = new Map<string, string>();
    const unsettled = new Set<string>();
    for (const f of scan) {
      if (settle > 0 && this.now() - f.mtimeMs < settle) {
        unsettled.add(f.rel);
        continue;
      }
      const h = this.localSha(f.rel, s);
      if (h) local.set(f.rel, h);
    }
    this.settling = unsettled.size;
    const changed = [...local].filter(([rel, h]) => s.base[rel] !== h).map(([rel]) => rel).sort().filter((rel) => !this.staleSave(s, rel, local.get(rel)!, report));
    const removed = Object.keys(s.base).filter((rel) => !local.has(rel) && !unsettled.has(rel) && !conflicted.has(rel) && !tooLarge.has(rel) && this.localSha(rel) === null).sort();
    const ops: Omit<PendingOp, "opId">[] = [];
    // A removed file whose exact content appeared under a new name is a rename (first match, sorted).
    const added = new Set(changed.filter((rel) => s.base[rel] === undefined));
    const renamedFrom = new Set<string>();
    for (const from of removed) {
      const h = s.base[from]!;
      const to = [...added].find((rel) => local.get(rel) === h);
      if (!to) continue;
      added.delete(to);
      renamedFrom.add(from);
      ops.push({ kind: "rename", path: to, from, base: h, sha256: h });
    }
    const renamedTo = new Set(ops.map((o) => o.path));
    for (const rel of changed) if (!renamedTo.has(rel)) ops.push({ kind: "put", path: rel, from: null, base: s.base[rel] ?? null, sha256: local.get(rel)! });
    for (const rel of removed) if (!renamedFrom.has(rel)) ops.push({ kind: "delete", path: rel, from: null, base: s.base[rel]!, sha256: null });
    // The same operation as one already being sent keeps its id (so a retry is recognised).
    const same = (a: Omit<PendingOp, "opId">, b: PendingOp) => a.kind === b.kind && a.path === b.path && a.from === b.from && a.base === b.base && a.sha256 === b.sha256;
    return ops.map((op) => ({ ...op, opId: s.pending.find((p) => same(op, p))?.opId ?? this.newId() }));
  }

  // Our change became the next version right after ours: we are at that version (a gap means teammates'
  // changes came in between; the next pull brings them, and recognises ours by its id).
  private advance(s: State, seq: number | null): void {
    if (seq !== null && s.cursor !== null && seq === s.cursor + 1) s.cursor = seq;
  }

  private remember(s: State, opId: string): void {
    s.sent = [...s.sent.filter((x) => x !== opId), opId].slice(-MAX_SENT);
  }

  private async push(s: State, report: CycleReport, settle: number): Promise<{ conflicted: boolean }> {
    this.prunePulled(s);
    const ops = this.plan(s, settle, report);
    if (this.settling) report.settling = this.settling;
    // Written before anything is sent: a crash or a lost answer resends the same ids.
    s.pending = ops;
    for (const op of ops) this.remember(s, op.opId);
    this.save(s);
    let conflicted = false;
    for (const op of ops) {
      try {
        if (op.kind === "put") {
          const full = this.full(op.path);
          const data = fs.readFileSync(full);
          if (sha(data) !== op.sha256) continue; // changed again meanwhile: next cycle
          this.advance(s, (await this.o.backend.putOp(op.path, data, op.base, op.opId)).seq);
          s.base[op.path] = op.sha256!;
          report.uploaded.push(op.path);
        } else if (op.kind === "delete") {
          this.advance(s, (await this.o.backend.removeOp(op.path, op.base!, op.opId)).seq);
          delete s.base[op.path];
          report.removed.push(op.path);
        } else {
          this.advance(s, (await this.o.backend.renameOp(op.from!, op.path, op.base!, op.opId)).seq);
          delete s.base[op.from!];
          s.base[op.path] = op.sha256!;
          report.renamed.push({ from: op.from!, to: op.path });
        }
        s.pending = s.pending.filter((p) => p.opId !== op.opId);
        this.save(s);
      } catch (error) {
        if (error instanceof RemoteWorkspaceError && error.code === "conflict") {
          // Someone changed it first: the next pull brings their change and keeps both if needed.
          s.pending = s.pending.filter((p) => p.opId !== op.opId);
          this.save(s);
          conflicted = true;
          continue;
        }
        // Phase 8: a teammate holds a reservation on this path. The server is the authority on who may write it:
        // keep the change here (not pending, so it is planned again next cycle) and go on with the other files.
        if (/path_reserved/.test(String((error as Error)?.message ?? ""))) {
          s.pending = s.pending.filter((p) => p.opId !== op.opId);
          this.save(s);
          report.reserved = [...(report.reserved ?? []), op.kind === "rename" ? op.from! : op.path];
          continue;
        }
        if (error instanceof RemoteWorkspaceError && error.code === "quota") {
          report.full = error.message;
          break;
        }
        throw error;
      }
    }
    if (report.uploaded.length || report.removed.length || report.renamed.length) {
      try {
        await this.o.backend.afterChanges?.();
      } catch {
        /* housekeeping is tried again after the next upload */
      }
    }
    return { conflicted };
  }

  // ---- one cycle ----

  // settleMs: 0 for a cycle a person asked for (everything is sent now); automatic cycles leave files
  // written in the last second for the next one.
  async sync(opts: { push?: boolean; settleMs?: number } = {}): Promise<CycleReport> {
    const settle = opts.settleMs ?? this.o.settleMs ?? 1000;
    const report: CycleReport = { downloaded: [], uploaded: [], removed: [], renamed: [], conflicts: [], refused: [], resynced: false, version: null };
    fs.mkdirSync(this.filesDir, { recursive: true });
    this.cleanupTemp();
    const s = this.load();
    this.status.phase = "syncing";
    try {
      await this.pull(s, report);
      if (opts.push !== false && this.o.canWrite !== false) {
        const { conflicted } = await this.push(s, report, settle);
        // A change refused because the workspace moved on: bring that change in now (both kept if needed),
        // then send what is still ours.
        if (conflicted) {
          await this.pull(s, report);
          await this.push(s, report, settle);
        }
      }
      report.version = s.cursor;
      this.status = { ...this.status, phase: "idle", lastSyncAt: this.now(), message: report.full ?? null };
      this.save(s);
      return report;
    } catch (error) {
      this.save(s);
      this.status.phase = classify(error, this.o.backend.kind);
      this.status.message = messageFor(this.status.phase, error);
      throw error;
    }
  }

  // ---- history, restore and backups (phase 6) ----

  private get backupsDir(): string {
    return path.join(this.o.dir, "backups");
  }

  // The shared history of one file (or of every file), newest first, from the workspace's change log
  // (the log reaches back about 5000 changes or 30 days on 0rqestra Cloud, 2000 changes on a server).
  async history(rel?: string): Promise<{ entries: HistoryEntry[]; oldest: number; head: number }> {
    const want = rel ? syncablePath(rel) : null;
    if (rel && !want) throw new Error(`Refused path: ${rel}`);
    const entries: HistoryEntry[] = [];
    let since = 0;
    let head = 0;
    let oldest = 1;
    for (let pages = 0; pages < 20; pages++) {
      const page = await this.o.backend.changes(since, 1000);
      head = page.head;
      oldest = page.oldest;
      if (page.resync && since === 0) {
        since = Math.max(0, page.oldest - 1);
        continue;
      }
      for (const e of page.events) {
        if (!want || e.path === want || e.from === want) entries.push({ version: e.seq, kind: e.kind, path: e.path, from: e.from, sha256: e.sha256, base: e.base, by: e.actor });
      }
      const next = Math.max(page.last, ...page.events.map((e) => e.seq));
      if (next <= since || next >= page.head) break;
      since = next;
    }
    return { entries: entries.sort((a, b) => b.version - a.version), oldest, head };
  }

  // Copies this computer's workspace files into a new backup (the newest MAX_BACKUPS are kept).
  backup(reason: string, s: State = this.load()): BackupInfo {
    const id = `${new Date(this.now()).toISOString().replace(/[:.]/g, "-")}-${crypto.randomBytes(3).toString("hex")}`;
    const dir = path.join(this.backupsDir, id);
    const files = scanWorkspace(this.filesDir).files;
    for (const f of files) {
      const to = path.join(dir, "files", ...f.rel.split("/"));
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(this.full(f.rel), to);
    }
    const info: BackupInfo = { id, at: this.now(), reason: reason.slice(0, 160), version: s.cursor, files: files.length };
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "backup.json"), JSON.stringify(info));
    for (const old of this.backups().slice(MAX_BACKUPS)) fs.rmSync(path.join(this.backupsDir, old.id), { recursive: true, force: true });
    return info;
  }

  backups(): BackupInfo[] {
    let names: string[];
    try {
      names = fs.readdirSync(this.backupsDir);
    } catch {
      return [];
    }
    const out: BackupInfo[] = [];
    for (const n of names) {
      if (!/^[0-9TZ-]+-[0-9a-f]{6}$/.test(n)) continue;
      try {
        const v = JSON.parse(fs.readFileSync(path.join(this.backupsDir, n, "backup.json"), "utf8")) as BackupInfo;
        if (v.id === n) out.push(v);
      } catch {
        /* an unfinished backup */
      }
    }
    return out.sort((a, b) => b.at - a.at);
  }

  // Puts this computer's copy back as it was in a backup. The current files are backed up first; the
  // next sync sends the differences like any local change (a teammate's newer work is never overwritten:
  // it becomes a conflict to decide).
  restoreBackup(id: string): { restored: number; removed: number } {
    const b = this.backups().find((x) => x.id === id);
    if (!b) throw new Error("That backup no longer exists.");
    const s = this.load();
    this.backup(`Before restoring the backup from ${new Date(b.at).toISOString()}`, s);
    const src = path.join(this.backupsDir, id, "files");
    const wanted = new Set(scanWorkspace(src).files.map((f) => f.rel));
    let restored = 0;
    let removed = 0;
    for (const rel of wanted) {
      const safe = syncablePath(rel);
      if (!safe) continue;
      const data = fs.readFileSync(path.join(src, ...safe.split("/")));
      if (this.localSha(safe, s) !== sha(data)) {
        this.writeLocal(safe, data, s);
        restored++;
      }
    }
    for (const f of scanWorkspace(this.filesDir).files) {
      if (!wanted.has(f.rel)) {
        this.removeLocal(f.rel, s);
        removed++;
      }
    }
    this.save(s);
    return { restored, removed };
  }

  // Brings back one file as it was at an earlier version (sha256 null: as removed). Written here; the next
  // sync sends it as a new change on top of the current version.
  async restoreFile(rel: string, version: string | null): Promise<void> {
    const safe = syncablePath(rel);
    if (!safe) throw new Error(`Refused path: ${rel}`);
    const s = this.load();
    if (version === null) {
      if (this.localSha(safe, s) !== null) this.removeLocal(safe, s);
    } else {
      const data = await this.o.backend.storedVersion(safe, version);
      if (sha(data) !== version) throw new TransferError(`The earlier version of ${safe} arrived damaged; try again.`);
      this.writeLocal(safe, data, s);
    }
    s.conflicts = s.conflicts.filter((c) => c.path !== safe);
    this.save(s);
  }

  // Brings the whole workspace back to how it was at an earlier version: every change after it is undone,
  // newest first, using the versions each change replaced. This copy is brought up to date and backed up
  // first; the next sync sends the result as ordinary changes. Refused when the log no longer reaches back.
  async restoreVersion(version: number): Promise<{ changed: string[]; missing: string[] }> {
    await this.sync({ push: false });
    const s = this.load();
    const page0 = await this.o.backend.changes(Math.max(0, version), 1);
    if (!Number.isSafeInteger(version) || version < 0 || version > page0.head) throw new Error("There is no such version.");
    if (page0.resync || version + 1 < page0.oldest) throw new Error(`The workspace's history no longer reaches back to version ${version}.`);
    const target = new Map<string, string | null>();
    const events: SyncChange[] = [];
    let since = version;
    for (let pages = 0; pages < 50; pages++) {
      const page = await this.o.backend.changes(since, 1000);
      events.push(...page.events.filter((e) => e.seq > since));
      const next = Math.max(page.last, ...page.events.map((e) => e.seq));
      if (next <= since || next >= page.head) break;
      since = next;
    }
    for (const e of events.sort((a, b) => b.seq - a.seq)) {
      if (e.kind === "rename") {
        target.set(e.path, null);
        if (e.from) target.set(e.from, e.sha256);
      } else target.set(e.path, e.base);
    }
    this.backup(`Before restoring the workspace to version ${version}`, s);
    const changed: string[] = [];
    const missing: string[] = [];
    for (const [rel, want] of [...target].sort((a, b) => a[0].localeCompare(b[0]))) {
      const safe = syncablePath(rel);
      if (!safe) continue;
      const have = this.localSha(safe, s);
      if (have === want) continue;
      if (want === null) {
        this.removeLocal(safe, s);
        changed.push(safe);
        continue;
      }
      try {
        const data = await this.o.backend.storedVersion(safe, want);
        if (sha(data) !== want) throw new Error("damaged");
        this.writeLocal(safe, data, s);
        changed.push(safe);
      } catch {
        missing.push(safe);
      }
    }
    this.save(s);
    return { changed, missing };
  }

  // ---- conflicts ----

  // mine: our version is sent over theirs. theirs: their version replaces ours. both: ours stays, theirs
  // is added next to it as "<name> (teammate's copy).<ext>"; both are then sent.
  resolve(conflictId: string, choice: "mine" | "theirs" | "both"): SyncConflict {
    const s = this.load();
    const c = s.conflicts.find((x) => x.id === conflictId);
    if (!c) throw new Error("That conflict was already resolved.");
    const theirs = c.theirCopy ? fs.readFileSync(path.join(this.conflictsDir, c.theirCopy)) : null;
    if (choice === "theirs") {
      if (theirs) this.writeLocal(c.path, theirs, s);
      else if (this.localSha(c.path) !== null) this.removeLocal(c.path, s);
    } else if (choice === "both" && theirs) {
      const ext = path.posix.extname(c.path);
      let copy = `${c.path.slice(0, c.path.length - ext.length)} (teammate's copy)${ext}`;
      for (let n = 2; this.localSha(copy) !== null || s.base[copy]; n++) copy = `${c.path.slice(0, c.path.length - ext.length)} (teammate's copy ${n})${ext}`;
      this.writeLocal(copy, theirs, s);
    }
    // base becomes their version: "theirs" now matches it, "mine"/"both" are sent on top of it.
    if (c.remoteSha) s.base[c.path] = c.remoteSha;
    else delete s.base[c.path];
    this.dropTheirs(c);
    s.conflicts = s.conflicts.filter((x) => x !== c);
    this.save(s);
    return c;
  }
}

export function classify(error: unknown, kind: "managed" | "remote"): SyncPhase {
  const unavailable: SyncPhase = kind === "remote" ? "host_unavailable" : "offline";
  if (error instanceof RemoteWorkspaceError) {
    if (error.code === "unauthorized" || error.code === "forbidden") return "denied";
    if (error.code === "unavailable") return unavailable;
    return "error";
  }
  if (error instanceof TransferError) return unavailable;
  const cause = (error as { cause?: unknown })?.cause as { status?: unknown; code?: unknown; message?: unknown } | undefined;
  const status = Number(cause?.status);
  const code = `${String(cause?.code ?? "")} ${String(cause?.message ?? "")} ${String((error as Error)?.message ?? "")}`;
  if (status === 401 || status === 403 || /42501|not_workspace_writer|workspace_access_revoked|not_project_member|access has ended/.test(code)) return "denied";
  if (!cause || status === 0 || status >= 500 || /offline|fetch failed|ECONN|ETIMEDOUT|ENOTFOUND|network|could not be reached/i.test(code)) return unavailable;
  return "error";
}

function messageFor(phase: SyncPhase, error: unknown): string {
  switch (phase) {
    case "host_unavailable":
      return "The owner's workspace server can't be reached right now. Your changes stay on this computer and are sent when it is back.";
    case "offline":
      return "Offline: your changes stay on this computer and are sent when the connection is back.";
    case "denied":
      return "Your access to this workspace has ended. Your copy on this computer is kept.";
    default:
      return error instanceof Error ? error.message : String(error);
  }
}

// ---- scheduling ------------------------------------------------------------------------------------

export interface ControllerOptions {
  // Watch files/ for changes (fs.watch, recursive).
  watch?: boolean;
  // Check the workspace this often even without a signal (Realtime may be down).
  pollMs?: number;
  debounceMs?: number;
  onStatus?: (status: SyncStatus, report: CycleReport | null) => void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
  // How soon to look again at files that were still being written (default 1.2 s).
  settleRetryMs?: number;
}

// Runs one cycle at a time: after a local file change (debounced), after a "workspace_changed" signal,
// and every pollMs; while the workspace cannot be reached it retries with growing pauses (5 s → 60 s).
export class WorkspaceSyncController {
  private running: Promise<void> | null = null;
  private again = false;
  private timer: unknown = null;
  private poll: unknown = null;
  private watcher: fs.FSWatcher | null = null;
  private failures = 0;
  private stopped = false;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (t: unknown) => void;

  constructor(readonly sync: WorkspaceSync, private readonly o: ControllerOptions = {}) {
    this.setTimer = o.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = o.clearTimer ?? ((t) => clearTimeout(t as NodeJS.Timeout));
  }

  start(): void {
    if (this.o.watch !== false) {
      try {
        fs.mkdirSync(this.sync.filesDir, { recursive: true });
        this.watcher = fs.watch(this.sync.filesDir, { recursive: true }, (_e, name) => {
          if (name && /\.orqestra-tmp$/.test(String(name))) return;
          this.trigger();
        });
        this.watcher.on("error", () => undefined);
      } catch {
        /* no file watching here: the regular check still runs */
      }
    }
    this.schedulePoll(this.o.pollMs ?? 30_000);
    this.trigger(0);
  }

  stop(): void {
    this.stopped = true;
    this.watcher?.close();
    this.watcher = null;
    if (this.timer) this.clearTimer(this.timer);
    if (this.poll) this.clearTimer(this.poll);
  }

  private schedulePoll(ms: number): void {
    if (this.poll) this.clearTimer(this.poll);
    this.poll = this.setTimer(() => {
      this.poll = null;
      this.trigger(0);
      if (!this.stopped) this.schedulePoll(this.failures ? Math.min(60_000, 5_000 * 2 ** (this.failures - 1)) : this.o.pollMs ?? 30_000);
    }, ms);
  }

  trigger(delay = this.o.debounceMs ?? 400): void {
    if (this.stopped) return;
    if (this.timer) this.clearTimer(this.timer);
    this.timer = this.setTimer(() => {
      this.timer = null;
      void this.run();
    }, delay);
  }

  // One cycle now (or right after the one running). Resolves when it is done.
  run(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      do {
        this.again = false;
        let report: CycleReport | null = null;
        try {
          report = await this.sync.sync();
          if (this.failures) {
            this.failures = 0;
            this.schedulePoll(this.o.pollMs ?? 30_000);
          }
        } catch {
          this.failures++;
          if (!this.stopped) this.schedulePoll(Math.min(60_000, 5_000 * 2 ** (this.failures - 1)));
        }
        this.o.onStatus?.(this.sync.current(), report);
        if (report?.settling && !this.again) this.trigger(this.o.settleRetryMs ?? 1_200);
      } while (this.again && !this.stopped);
    })().finally(() => {
      this.running = null;
    });
    return this.running;
  }
}
