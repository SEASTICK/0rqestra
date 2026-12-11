// A small file system for the browser. The desktop app's main-process code keeps its state in files
// (settings, chat library, routing outcomes). On the web those files live in this virtual file system,
// kept in the browser's localStorage under one key per file, so they survive a reload on the same
// browser. Nothing here reaches the visitor's real disk.

const PREFIX = "orqestra.vfs:";
const DIR_MARK = "\u0000dir";

type Entry = { kind: "file"; data: Uint8Array; mtime: number } | { kind: "dir"; mtime: number };

const entries = new Map<string, Entry>();

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromBase64(text: string): Uint8Array {
  const s = atob(text);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

// Load what earlier visits saved.
(() => {
  const store = storage();
  if (!store) return;
  for (let i = 0; i < store.length; i++) {
    const key = store.key(i);
    if (!key?.startsWith(PREFIX)) continue;
    const p = key.slice(PREFIX.length);
    const value = store.getItem(key) ?? "";
    try {
      entries.set(p, value === DIR_MARK ? { kind: "dir", mtime: Date.now() } : { kind: "file", data: fromBase64(value), mtime: Date.now() });
    } catch {
      /* a damaged entry is skipped */
    }
  }
  entries.set("/", { kind: "dir", mtime: Date.now() });
})();

function persist(p: string, entry: Entry | null): void {
  const store = storage();
  if (!store) return;
  try {
    if (!entry) store.removeItem(PREFIX + p);
    else store.setItem(PREFIX + p, entry.kind === "dir" ? DIR_MARK : toBase64(entry.data));
  } catch {
    /* storage full: kept for this visit only */
  }
}

export function normalize(input: string): string {
  const parts: string[] = [];
  for (const part of String(input).replace(/\\/g, "/").split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return "/" + parts.join("/");
}

function parentOf(p: string): string {
  const i = p.lastIndexOf("/");
  return i <= 0 ? "/" : p.slice(0, i);
}

export class FsError extends Error {
  constructor(public code: string, syscall: string, public path: string) {
    super(`${code}: ${syscall} '${path}'`);
  }
}

export function get(p: string): Entry | undefined {
  return entries.get(normalize(p));
}

export function ensureDir(p: string): void {
  const n = normalize(p);
  if (n === "/") return;
  const existing = entries.get(n);
  if (existing?.kind === "dir") return;
  if (existing) throw new FsError("EEXIST", "mkdir", n);
  ensureDir(parentOf(n));
  const entry: Entry = { kind: "dir", mtime: Date.now() };
  entries.set(n, entry);
  persist(n, entry);
}

export function writeFile(p: string, data: Uint8Array): void {
  const n = normalize(p);
  const parent = entries.get(parentOf(n));
  if (parent?.kind !== "dir") throw new FsError("ENOENT", "open", n);
  if (entries.get(n)?.kind === "dir") throw new FsError("EISDIR", "open", n);
  const entry: Entry = { kind: "file", data, mtime: Date.now() };
  entries.set(n, entry);
  persist(n, entry);
}

export function readFile(p: string): Uint8Array {
  const n = normalize(p);
  const entry = entries.get(n);
  if (!entry) throw new FsError("ENOENT", "open", n);
  if (entry.kind === "dir") throw new FsError("EISDIR", "read", n);
  return entry.data;
}

export function list(p: string): { name: string; dir: boolean }[] {
  const n = normalize(p);
  const entry = entries.get(n);
  if (!entry) throw new FsError("ENOENT", "scandir", n);
  if (entry.kind !== "dir") throw new FsError("ENOTDIR", "scandir", n);
  const base = n === "/" ? "/" : n + "/";
  const out: { name: string; dir: boolean }[] = [];
  for (const [key, value] of entries) {
    if (key === n || !key.startsWith(base)) continue;
    const rest = key.slice(base.length);
    if (!rest.includes("/")) out.push({ name: rest, dir: value.kind === "dir" });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export function remove(p: string, recursive: boolean): void {
  const n = normalize(p);
  const entry = entries.get(n);
  if (!entry) throw new FsError("ENOENT", "rm", n);
  if (entry.kind === "dir") {
    const children = [...entries.keys()].filter((k) => k.startsWith(n + "/"));
    if (children.length && !recursive) throw new FsError("ENOTEMPTY", "rmdir", n);
    for (const k of children) {
      entries.delete(k);
      persist(k, null);
    }
  }
  entries.delete(n);
  persist(n, null);
}

export function rename(from: string, to: string): void {
  const a = normalize(from);
  const b = normalize(to);
  const entry = entries.get(a);
  if (!entry) throw new FsError("ENOENT", "rename", a);
  if (entries.get(parentOf(b))?.kind !== "dir") throw new FsError("ENOENT", "rename", b);
  const moves = [...entries.entries()].filter(([k]) => k === a || k.startsWith(a + "/"));
  for (const [k] of moves) {
    entries.delete(k);
    persist(k, null);
  }
  for (const [k, v] of moves) {
    const target = b + k.slice(a.length);
    entries.set(target, v);
    persist(target, v);
  }
}
