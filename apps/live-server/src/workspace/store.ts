import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isUuid } from "../protocol.js";

// Persistent, project-isolated file storage for remote and managed workspaces. Each shared project
// has its own folder, <root>/<project id>/, named only from the project's UUID; nothing else in a
// request decides where a file goes. A project's index (index.json) lists its files with size and
// SHA-256; every write checks the project's quota and the version the writer last saw (so one member
// never silently overwrites another's change), and lands atomically (temporary file, then rename).
// Links are never followed or created. Writes in one project are serialized.

export const MAX_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_FILES = 20_000;
const MAX_PATH = 400;

export interface FileEntry { path: string; size: number; sha256: string; updatedAt: string; updatedBy: string | null }
export interface ProjectInfo { projectId: string; quotaBytes: number; usedBytes: number; files: number; createdAt: string; updatedAt: string }
interface Index { version: 1; projectId: string; quotaBytes: number; createdAt: string; updatedAt: string; files: Record<string, FileEntry> }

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
  return parts.join("/");
}

const sha = (data: Buffer) => crypto.createHash("sha256").update(data).digest("hex");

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
    return { projectId: index.projectId, quotaBytes: index.quotaBytes, usedBytes: files.reduce((n, f) => n + f.size, 0), files: files.length, createdAt: index.createdAt, updatedAt: index.updatedAt };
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
  write(projectId: string, raw: unknown, data: Buffer, ifMatch: string | null, by: string | null): Promise<FileEntry> {
    const rel = cleanPath(raw);
    if (!rel) return Promise.reject(new StoreError("bad_path", "Refused path."));
    if (data.length > MAX_FILE_BYTES) return Promise.reject(new StoreError("too_large", `A file may be at most ${MAX_FILE_BYTES} bytes.`));
    return this.serial(projectId, () => {
      const index = this.readIndex(projectId);
      if (!index) throw new StoreError("no_workspace", "This project has no workspace on this server yet.");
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
      this.writeIndex(index);
      return entry;
    });
  }

  remove(projectId: string, raw: unknown, ifMatch: string, by: string | null): Promise<void> {
    const rel = cleanPath(raw);
    if (!rel) return Promise.reject(new StoreError("bad_path", "Refused path."));
    void by;
    return this.serial(projectId, () => {
      const index = this.readIndex(projectId);
      if (!index) throw new StoreError("no_workspace", "This project has no workspace on this server yet.");
      const current = index.files[rel];
      if (!current) throw new StoreError("not_found", "No such file.");
      if (current.sha256 !== ifMatch) throw new StoreError("conflict", `${rel} was changed by someone else.`);
      fs.rmSync(this.target(projectId, rel), { force: true });
      delete index.files[rel];
      index.updatedAt = new Date(this.now()).toISOString();
      this.writeIndex(index);
    });
  }
}
