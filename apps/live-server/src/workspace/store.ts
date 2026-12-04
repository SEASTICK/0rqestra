import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isUuid } from "../protocol.js";
import { builtinExclusion } from "./sync-policy.js";

// Persistent, project-isolated file storage for remote and managed workspaces. Each shared project
// has its own folder, <root>/<project id>/, named only from the project's UUID; nothing else in a
// request decides where a file goes. A project's index (index.json) lists its files with size and
// SHA-256; every write checks the project's quota and the version the writer last saw (so one member
// never silently overwrites another's change), and lands atomically (temporary file, then rename).
// Links are never followed or created. Writes in one project are serialized.
//
// Phase 4 (automatic sync): every change is also appended to the project's journal, an ordered list of
// compact events (put, delete, rename) numbered by a per-project sequence, which is the workspace's
// version. Clients ask for the events after the last one they applied (changes) and replay them; a
// client further back than the journal reaches is told to resync (compare the whole list). Each change
// may carry the client's operation id: a retried operation (its answer was lost) returns what the first
// one did instead of failing or being applied twice. Paths the built-in rules refuse (credentials,
// dependencies, caches) are never stored.

export const MAX_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_FILES = 20_000;
const MAX_PATH = 400;

export const MAX_JOURNAL = 2_000;

export interface FileEntry { path: string; size: number; sha256: string; updatedAt: string; updatedBy: string | null }
export interface ProjectInfo { projectId: string; quotaBytes: number; usedBytes: number; files: number; createdAt: string; updatedAt: string; version: number }
// One change in the journal. put: path now has sha256 (base: the version it replaced, null for a new
// file). delete: path (which had base) is gone. rename: from (which had sha256) is now path.
export interface JournalEvent { seq: number; opId: string | null; kind: "put" | "delete" | "rename"; path: string; from: string | null; sha256: string | null; base: string | null; size: number | null; by: string | null; at: string }
export interface Changes { head: number; oldest: number; resync: boolean; events: JournalEvent[] }
interface Index { version: 1; projectId: string; quotaBytes: number; createdAt: string; updatedAt: string; files: Record<string, FileEntry>; seq?: number; journal?: JournalEvent[];
  // Phase 6: versions replaced or removed, kept by content for VERSION_RETENTION_MS (at most quotaBytes in
  // all), so members can see a file's history and restore an earlier version or a whole earlier state.
  versions?: Record<string, { size: number; at: string }> }

export class StoreError extends Error {
  constructor(readonly code: "not_found" | "bad_path" | "conflict" | "quota" | "too_large" | "too_many" | "no_workspace", message: string) {
    super(message);
  }
}

// A relative POSIX path inside a project, or null. No "..", ".", empty parts, backslashes, drive
// letters, colons (Windows streams), control characters or the store's own names.
export function cleanPath(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw || raw.length > MAX_PATH) return null;
  if ([...raw].some((c) => c.charCodeAt(0) < 32 || c === "\\" || c === ":" || c === "\u007f")) return null;
  const parts = raw.split("/");
  if (parts.length > 30 || parts.some((p) => !p || p === "." || p === ".." || p.length > 200 || p.endsWith(" ") || p.endsWith("."))) return null;
  if (parts[0]!.toLowerCase() === ".orqestra") return null;
  const rel = parts.join("/");
  return builtinExclusion(rel) ? null : rel;
}

const OP_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isOpId = (v: unknown): v is string => typeof v === "string" && OP_ID.test(v);

const sha = (data: Buffer) => crypto.createHash("sha256").update(data).digest("hex");
const SHA = /^[0-9a-f]{64}$/;
export const VERSION_RETENTION_MS = 30 * 24 * 3600_000;

export class WorkspaceStore {
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(readonly root: string, private readonly now: () => number = Date.now) {}

  private dir(projectId: string): string {
    if (!isUuid(projectId)) throw new StoreError("no_workspace", "Unknown project.");
    return path.join(this.root, projectId.toLowerCase());
  }

  private filesDir(projectId: string): string {
    return path.join(this.dir(projectId), "files");
  }

  private versionsDir(projectId: string): string {
    return path.join(this.dir(projectId), "versions");
  }

  // Keeps the content a change replaces (by its hash), then drops kept versions past the retention or
  // beyond the project's quota (oldest first). Current files are never touched here.
  private keepVersion(index: Index, projectId: string, rel: string, entry: FileEntry): void {
    const versions = (index.versions ??= {});
    const dir = this.versionsDir(projectId);
    const file = path.join(dir, entry.sha256);
    try {
      if (!versions[entry.sha256] || !fs.existsSync(file)) {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        if (fs.lstatSync(dir).isSymbolicLink()) throw new StoreError("bad_path", "Refused: a link.");
        const tmp = `${file}.${crypto.randomUUID()}.tmp`;
        fs.copyFileSync(this.target(projectId, rel), tmp);
        fs.renameSync(tmp, file);
      }
      versions[entry.sha256] = { size: entry.size, at: new Date(this.now()).toISOString() };
    } catch (error) {
      if (error instanceof StoreError) throw error;
      /* the history misses this version; the change itself goes ahead */
    }
    const current = new Set(Object.values(index.files).map((f) => f.sha256));
    const kept = Object.entries(versions).sort((a, b) => a[1].at.localeCompare(b[1].at));
    let total = kept.reduce((n, [, v]) => n + v.size, 0);
    for (const [hash, v] of kept) {
      if (this.now() - Date.parse(v.at) <= VERSION_RETENTION_MS && total <= index.quotaBytes) break;
      delete versions[hash];
      total -= v.size;
      if (!current.has(hash)) fs.rmSync(path.join(dir, hash), { force: true });
    }
  }

  // A version by its content hash: the current file that has it, or a kept earlier version.
  readVersion(projectId: string, hash: unknown): Buffer {
    if (typeof hash !== "string" || !SHA.test(hash)) throw new StoreError("bad_path", "Refused version.");
    const index = this.readIndex(projectId);
    if (!index) throw new StoreError("no_workspace", "This project has no workspace on this server yet.");
    const current = Object.values(index.files).find((f) => f.sha256 === hash);
    const candidates = [...(current ? [this.target(projectId, current.path)] : []), ...(index.versions?.[hash] ? [path.join(this.versionsDir(projectId), hash)] : [])];
    for (const file of candidates) {
      try {
        if (fs.lstatSync(file).isSymbolicLink()) continue;
        const data = fs.readFileSync(file);
        if (sha(data) === hash) return data;
      } catch {
        /* try the next */
      }
    }
    throw new StoreError("not_found", "That version is no longer kept.");
  }

  private indexFile(projectId: string): string {
    return path.join(this.dir(projectId), "index.json");
  }

  private readIndex(projectId: string): Index | null {
    try {
      const v = JSON.parse(fs.readFileSync(this.indexFile(projectId), "utf8")) as Index;
      return v && v.version === 1 && v.projectId === projectId.toLowerCase() ? v : null;
    } catch {
      return null;
    }
  }

  private writeIndex(index: Index): void {
    const file = this.indexFile(index.projectId);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(index), { mode: 0o600 });
    fs.renameSync(tmp, file);
  }

  // One change at a time per project.
  private serial<T>(projectId: string, fn: () => T): Promise<T> {
    const key = projectId.toLowerCase();
    const before = this.locks.get(key) ?? Promise.resolve();
    const next = before.catch(() => undefined).then(fn);
    this.locks.set(key, next);
    void next.finally(() => {
      if (this.locks.get(key) === next) this.locks.delete(key);
    }).catch(() => undefined);
    return next;
  }

  private info(index: Index): ProjectInfo {
    const files = Object.values(index.files);
    return { projectId: index.projectId, quotaBytes: index.quotaBytes, usedBytes: files.reduce((n, f) => n + f.size, 0), files: files.length, createdAt: index.createdAt, updatedAt: index.updatedAt, version: index.seq ?? 0 };
  }

  // Appends one change to the journal (the caller writes the index afterwards).
  private record(index: Index, e: Omit<JournalEvent, "seq" | "at">, at: string): JournalEvent {
    const seq = (index.seq ?? 0) + 1;
    index.seq = seq;
    const event: JournalEvent = { seq, at, ...e };
    const journal = index.journal ?? [];
    journal.push(event);
    if (journal.length > MAX_JOURNAL) journal.splice(0, journal.length - MAX_JOURNAL);
    index.journal = journal;
    return event;
  }

  // A change this operation id already made (the client retries after losing the answer).
  private done(index: Index, opId: string | null | undefined): JournalEvent | null {
    if (!opId) return null;
    return (index.journal ?? []).find((e) => e.opId === opId) ?? null;
  }

  // The events after since, in order. resync: the client is further back than the journal reaches (or
  // ahead of it, after a restore), so it must compare the whole file list instead.
  changes(projectId: string, since: number, limit = 500): Changes {
    const index = this.readIndex(projectId);
    if (!index) throw new StoreError("no_workspace", "This project has no workspace on this server yet.");
    const head = index.seq ?? 0;
    const journal = index.journal ?? [];
    const oldest = journal[0]?.seq ?? head + 1;
    if (since > head || (since < head && since + 1 < oldest)) return { head, oldest, resync: true, events: [] };
    return { head, oldest, resync: false, events: journal.filter((e) => e.seq > since).slice(0, Math.max(1, Math.min(limit, 1000))) };
  }

  // Idempotent: makes the project's storage the first time; afterwards only the quota can change.
  ensureProject(projectId: string, quotaBytes: number): Promise<{ created: boolean; info: ProjectInfo }> {
    return this.serial(projectId, () => {
      const existing = this.readIndex(projectId);
      if (existing) {
        if (existing.quotaBytes !== quotaBytes) {
          existing.quotaBytes = quotaBytes;
          existing.updatedAt = new Date(this.now()).toISOString();
          this.writeIndex(existing);
        }
        return { created: false, info: this.info(existing) };
      }
      fs.mkdirSync(this.filesDir(projectId), { recursive: true, mode: 0o700 });
      const at = new Date(this.now()).toISOString();
      const index: Index = { version: 1, projectId: projectId.toLowerCase(), quotaBytes, createdAt: at, updatedAt: at, files: {} };
      this.writeIndex(index);
      return { created: true, info: this.info(index) };
    });
  }

  project(projectId: string): ProjectInfo {
    const index = this.readIndex(projectId);
    if (!index) throw new StoreError("no_workspace", "This project has no workspace on this server yet.");
    return this.info(index);
  }

  list(projectId: string): FileEntry[] {
    const index = this.readIndex(projectId);
    if (!index) throw new StoreError("no_workspace", "This project has no workspace on this server yet.");
    return Object.values(index.files).sort((a, b) => a.path.localeCompare(b.path));
  }

  // The real file for a path, checked so that no part of it is a link and it stays inside the project.
  private target(projectId: string, rel: string): string {
    const base = this.filesDir(projectId);
    const full = path.join(base, ...rel.split("/"));
    let current = base;
    for (const part of rel.split("/")) {
      current = path.join(current, part);
      try {
        if (fs.lstatSync(current).isSymbolicLink()) throw new StoreError("bad_path", "Refused: a link.");
      } catch (error) {
        if (error instanceof StoreError) throw error;
        break;
      }
    }
    if (!path.resolve(full).startsWith(path.resolve(base) + path.sep)) throw new StoreError("bad_path", "Refused path.");
    return full;
  }

  read(projectId: string, raw: unknown): { data: Buffer; entry: FileEntry } {
    const rel = cleanPath(raw);
    if (!rel) throw new StoreError("bad_path", "Refused path.");
    const index = this.readIndex(projectId);
    if (!index) throw new StoreError("no_workspace", "This project has no workspace on this server yet.");
    const entry = index.files[rel];
    if (!entry) throw new StoreError("not_found", "No such file.");
    const data = fs.readFileSync(this.target(projectId, rel));
    return { data, entry };
  }

  // ifMatch: the SHA-256 the writer last saw, or null for "only if the file does not exist yet".
  write(projectId: string, raw: unknown, data: Buffer, ifMatch: string | null, by: string | null, opId: string | null = null): Promise<FileEntry & { seq: number }> {
    const rel = cleanPath(raw);
    if (!rel) return Promise.reject(new StoreError("bad_path", "Refused path (outside the workspace, or a kind of file that is never synchronized: credentials, dependencies or caches)."));
    if (data.length > MAX_FILE_BYTES) return Promise.reject(new StoreError("too_large", `A file may be at most ${MAX_FILE_BYTES} bytes.`));
    return this.serial(projectId, () => {
      const index = this.readIndex(projectId);
      if (!index) throw new StoreError("no_workspace", "This project has no workspace on this server yet.");
      const again = this.done(index, opId);
      if (again && again.kind === "put" && again.path === rel && again.sha256 === sha(data)) {
        const f = index.files[rel];
        return { path: rel, size: again.size ?? data.length, sha256: again.sha256, updatedAt: f?.updatedAt ?? again.at, updatedBy: again.by, seq: again.seq };
      }
      const current = index.files[rel];
      if ((ifMatch === null && current) || (ifMatch !== null && current?.sha256 !== ifMatch)) {
        throw new StoreError("conflict", current ? `${rel} was changed by someone else.` : `${rel} no longer exists.`);
      }
      // A folder and a file cannot share a name.
      if (Object.keys(index.files).some((p) => p.startsWith(`${rel}/`)) || rel.split("/").slice(0, -1).some((_, i, a) => index.files[a.slice(0, i + 1).join("/")])) {
        throw new StoreError("bad_path", `${rel} clashes with a folder or file of the same name.`);
      }
      if (!current && Object.keys(index.files).length >= MAX_FILES) throw new StoreError("too_many", `A workspace may hold at most ${MAX_FILES} files.`);
      const used = this.info(index).usedBytes - (current?.size ?? 0) + data.length;
      if (used > index.quotaBytes) throw new StoreError("quota", `The workspace is full (${index.quotaBytes} bytes). Remove files or ask the owner for more space.`);
      if (current && current.sha256 !== sha(data)) this.keepVersion(index, projectId, rel, current);
      const full = this.target(projectId, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true, mode: 0o700 });
      const realDir = fs.realpathSync(path.dirname(full));
      if (!realDir.startsWith(fs.realpathSync(this.filesDir(projectId)))) throw new StoreError("bad_path", "Refused path.");
      const tmp = `${full}.${crypto.randomUUID()}.tmp`;
      fs.writeFileSync(tmp, data, { mode: 0o600 });
      fs.renameSync(tmp, full);
      const at = new Date(this.now()).toISOString();
      const entry: FileEntry = { path: rel, size: data.length, sha256: sha(data), updatedAt: at, updatedBy: by };
      index.files[rel] = entry;
      index.updatedAt = at;
      const event = this.record(index, { opId, kind: "put", path: rel, from: null, sha256: entry.sha256, base: current?.sha256 ?? null, size: entry.size, by }, at);
      this.writeIndex(index);
      return { ...entry, seq: event.seq };
    });
  }

  remove(projectId: string, raw: unknown, ifMatch: string, by: string | null, opId: string | null = null): Promise<{ seq: number }> {
    const rel = cleanPath(raw);
    if (!rel) return Promise.reject(new StoreError("bad_path", "Refused path."));
    return this.serial(projectId, () => {
      const index = this.readIndex(projectId);
      if (!index) throw new StoreError("no_workspace", "This project has no workspace on this server yet.");
      const again = this.done(index, opId);
      if (again && again.kind === "delete" && again.path === rel) return { seq: again.seq };
      const current = index.files[rel];
      if (!current) throw new StoreError("not_found", "No such file.");
      if (current.sha256 !== ifMatch) throw new StoreError("conflict", `${rel} was changed by someone else.`);
      this.keepVersion(index, projectId, rel, current);
      fs.rmSync(this.target(projectId, rel), { force: true });
      delete index.files[rel];
      const at = new Date(this.now()).toISOString();
      index.updatedAt = at;
      const event = this.record(index, { opId, kind: "delete", path: rel, from: null, sha256: null, base: current.sha256, size: null, by }, at);
      this.writeIndex(index);
      return { seq: event.seq };
    });
  }

  // Moves a file if it still has the version the client saw (ifMatch) and nothing is at the new path.
  rename(projectId: string, rawFrom: unknown, rawTo: unknown, ifMatch: string, by: string | null, opId: string | null = null): Promise<FileEntry & { seq: number }> {
    const from = cleanPath(rawFrom);
    const to = cleanPath(rawTo);
    if (!from || !to || from === to) return Promise.reject(new StoreError("bad_path", "Refused path."));
    return this.serial(projectId, () => {
      const index = this.readIndex(projectId);
      if (!index) throw new StoreError("no_workspace", "This project has no workspace on this server yet.");
      const again = this.done(index, opId);
      if (again && again.kind === "rename" && again.path === to && again.from === from) {
        const f = index.files[to];
        return { path: to, size: again.size ?? 0, sha256: again.sha256!, updatedAt: f?.updatedAt ?? again.at, updatedBy: again.by, seq: again.seq };
      }
      const current = index.files[from];
      if (!current) throw new StoreError("conflict", `${from} no longer exists.`);
      if (current.sha256 !== ifMatch) throw new StoreError("conflict", `${from} was changed by someone else.`);
      if (index.files[to]) throw new StoreError("conflict", `${to} already exists.`);
      if (Object.keys(index.files).some((p) => p !== from && p.startsWith(`${to}/`)) || to.split("/").slice(0, -1).some((_, i, a) => index.files[a.slice(0, i + 1).join("/")])) {
        throw new StoreError("bad_path", `${to} clashes with a folder or file of the same name.`);
      }
      const src = this.target(projectId, from);
      const dst = this.target(projectId, to);
      fs.mkdirSync(path.dirname(dst), { recursive: true, mode: 0o700 });
      if (!fs.realpathSync(path.dirname(dst)).startsWith(fs.realpathSync(this.filesDir(projectId)))) throw new StoreError("bad_path", "Refused path.");
      fs.renameSync(src, dst);
      const at = new Date(this.now()).toISOString();
      const entry: FileEntry = { path: to, size: current.size, sha256: current.sha256, updatedAt: at, updatedBy: by };
      delete index.files[from];
      index.files[to] = entry;
      index.updatedAt = at;
      const event = this.record(index, { opId, kind: "rename", path: to, from, sha256: current.sha256, base: current.sha256, size: current.size, by }, at);
      this.writeIndex(index);
      return { ...entry, seq: event.seq };
    });
  }
}
