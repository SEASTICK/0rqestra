// node:fs for the browser, on top of the virtual file system in vfs.ts. Only what the desktop's
// main-process code calls on the web path is real; the rest throws a clear error.
import { Buffer } from "buffer";
import * as vfs from "./vfs";

type Data = string | Uint8Array | ArrayBufferView;
type Encoding = BufferEncoding | { encoding?: BufferEncoding | null; flag?: string; mode?: number; recursive?: boolean; withFileTypes?: boolean; force?: boolean } | null | undefined;

const enc = (o: Encoding): BufferEncoding | null => (typeof o === "string" ? o : (o?.encoding ?? null));
const bytes = (data: Data): Uint8Array => (typeof data === "string" ? Buffer.from(data, "utf8") : new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice());

export class Stats {
  constructor(private readonly dir: boolean, public size: number, public mtimeMs: number) {}
  mode = 0o600;
  get mtime(): Date { return new Date(this.mtimeMs); }
  get ctime(): Date { return new Date(this.mtimeMs); }
  get birthtime(): Date { return new Date(this.mtimeMs); }
  isFile(): boolean { return !this.dir; }
  isDirectory(): boolean { return this.dir; }
  isSymbolicLink(): boolean { return false; }
}

export class Dirent {
  constructor(public name: string, private readonly dir: boolean, public parentPath = "") {}
  get path(): string { return this.parentPath; }
  isFile(): boolean { return !this.dir; }
  isDirectory(): boolean { return this.dir; }
  isSymbolicLink(): boolean { return false; }
}

const unsupported = (name: string) => (): never => {
  throw new Error(`${name} is not available in the web app (desktop only).`);
};

export function existsSync(p: string): boolean {
  return vfs.get(p) !== undefined;
}

export function readFileSync(p: string | number, options?: Encoding): string | Buffer {
  const data = Buffer.from(vfs.readFile(String(p)));
  const e = enc(options);
  return e ? data.toString(e) : data;
}

export function writeFileSync(p: string | number, data: Data, options?: Encoding): void {
  if (typeof options === "object" && options?.flag?.includes("x") && vfs.get(String(p))) throw new vfs.FsError("EEXIST", "open", String(p));
  if (typeof options === "object" && options?.flag?.includes("a")) return appendFileSync(String(p), data);
  vfs.writeFile(String(p), bytes(data));
}

export function appendFileSync(p: string, data: Data): void {
  const before = vfs.get(p)?.kind === "file" ? vfs.readFile(p) : new Uint8Array();
  const add = bytes(data);
  const out = new Uint8Array(before.length + add.length);
  out.set(before);
  out.set(add, before.length);
  vfs.writeFile(p, out);
}

export function mkdirSync(p: string, options?: { recursive?: boolean; mode?: number } | number): string | undefined {
  const recursive = typeof options === "object" && options?.recursive === true;
  const n = vfs.normalize(p);
  if (vfs.get(n)) {
    if (recursive && vfs.get(n)?.kind === "dir") return undefined;
    throw new vfs.FsError("EEXIST", "mkdir", n);
  }
  if (!recursive && vfs.get(n.slice(0, n.lastIndexOf("/")) || "/")?.kind !== "dir") throw new vfs.FsError("ENOENT", "mkdir", n);
  vfs.ensureDir(n);
  return recursive ? n : undefined;
}

let tempCounter = 0;
export function mkdtempSync(prefix: string): string {
  const p = `${prefix}${Date.now().toString(36)}${(tempCounter++).toString(36)}`;
  vfs.ensureDir(p);
  return vfs.normalize(p);
}

export function readdirSync(p: string, options?: Encoding): (string | Dirent)[] {
  const items = vfs.list(p);
  const withTypes = typeof options === "object" && options?.withFileTypes === true;
  return withTypes ? items.map((i) => new Dirent(i.name, i.dir, vfs.normalize(p))) : items.map((i) => i.name);
}

export function statSync(p: string, options?: { throwIfNoEntry?: boolean }): Stats | undefined {
  const entry = vfs.get(p);
  if (!entry) {
    if (options?.throwIfNoEntry === false) return undefined;
    throw new vfs.FsError("ENOENT", "stat", p);
  }
  return new Stats(entry.kind === "dir", entry.kind === "file" ? entry.data.length : 0, entry.mtime);
}
export const lstatSync = statSync;
export function fstatSync(): Stats {
  return new Stats(false, 0, Date.now());
}

export function rmSync(p: string, options?: { recursive?: boolean; force?: boolean }): void {
  if (!vfs.get(p)) {
    if (options?.force) return;
    throw new vfs.FsError("ENOENT", "rm", p);
  }
  vfs.remove(p, options?.recursive === true);
}
export function unlinkSync(p: string): void {
  vfs.remove(p, false);
}
export function rmdirSync(p: string, options?: { recursive?: boolean }): void {
  vfs.remove(p, options?.recursive === true);
}
export function renameSync(from: string, to: string): void {
  vfs.rename(from, to);
}
export function copyFileSync(from: string, to: string): void {
  vfs.writeFile(to, vfs.readFile(from).slice());
}
export function cpSync(from: string, to: string): void {
  const entry = vfs.get(from);
  if (entry?.kind === "file") return copyFileSync(from, to);
  vfs.ensureDir(to);
  for (const item of vfs.list(from)) cpSync(`${from}/${item.name}`, `${to}/${item.name}`);
}

export function realpathSync(p: string): string {
  const n = vfs.normalize(p);
  if (!vfs.get(n)) throw new vfs.FsError("ENOENT", "realpath", n);
  return n;
}
realpathSync.native = realpathSync;

export function chmodSync(): void {}
export function utimesSync(): void {}
export function fsyncSync(): void {}
export function closeSync(): void {}

export const symlinkSync = unsupported("Symbolic links");
export const linkSync = unsupported("Hard links");
export const openSync = unsupported("fs.openSync");
export const readSync = unsupported("fs.readSync");
export const writeSync = unsupported("fs.writeSync");
export const createWriteStream = unsupported("fs.createWriteStream");
export const createReadStream = unsupported("fs.createReadStream");
export function watch(): { close(): void; on(): unknown } {
  const watcher = { close() {}, on: () => watcher };
  return watcher;
}
export const FSWatcher = class {};
export const BigIntStats = Stats;
export const constants = { O_RDONLY: 0, O_WRONLY: 1, O_RDWR: 2, O_CREAT: 64, O_EXCL: 128, O_TRUNC: 512, O_APPEND: 1024, O_NOFOLLOW: 0, F_OK: 0, R_OK: 4, W_OK: 2, X_OK: 1, COPYFILE_EXCL: 1 };
export function accessSync(p: string): void {
  if (!vfs.get(p)) throw new vfs.FsError("ENOENT", "access", p);
}

const later = <A extends unknown[], R>(fn: (...args: A) => R) => (...args: A): Promise<R> => {
  try {
    return Promise.resolve(fn(...args));
  } catch (error) {
    return Promise.reject(error);
  }
};

export const promises = {
  readFile: later(readFileSync),
  writeFile: later(writeFileSync),
  appendFile: later(appendFileSync),
  mkdir: later(mkdirSync),
  mkdtemp: later(mkdtempSync),
  readdir: later(readdirSync),
  stat: later(statSync),
  lstat: later(lstatSync),
  rm: later(rmSync),
  unlink: later(unlinkSync),
  rename: later(renameSync),
  copyFile: later(copyFileSync),
  cp: later(cpSync),
  realpath: later(realpathSync),
  access: later(accessSync),
  chmod: later(chmodSync),
  utimes: later(utimesSync),
  open: later(unsupported("fs.promises.open")),
};

type Callback<R> = (error: Error | null, result?: R) => void;
const callbackStyle = <A extends unknown[], R>(fn: (...args: A) => R) => (...args: [...A, Callback<R>]): void => {
  const cb = args.pop() as Callback<R>;
  queueMicrotask(() => {
    try {
      cb(null, fn(...(args as unknown as A)));
    } catch (error) {
      cb(error as Error);
    }
  });
};
export const readFile = callbackStyle(readFileSync);
export const writeFile = callbackStyle(writeFileSync);
export const mkdir = callbackStyle(mkdirSync);
export const mkdtemp = callbackStyle(mkdtempSync);
export const readdir = callbackStyle(readdirSync);
export const rm = callbackStyle(rmSync);
export const rename = callbackStyle(renameSync);
export const stat = callbackStyle(statSync);

const fs = {
  existsSync, readFileSync, writeFileSync, appendFileSync, mkdirSync, mkdtempSync, readdirSync, statSync, lstatSync, fstatSync,
  rmSync, unlinkSync, rmdirSync, renameSync, copyFileSync, cpSync, realpathSync, chmodSync, utimesSync, fsyncSync, closeSync,
  symlinkSync, linkSync, openSync, readSync, writeSync, createWriteStream, createReadStream, watch, FSWatcher, Stats, BigIntStats,
  Dirent, constants, accessSync, promises, readFile, writeFile, mkdir, mkdtemp, readdir, rm, rename, stat,
};
export default fs;
