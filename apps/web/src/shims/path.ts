// node:path for the browser: POSIX rules (the web app's virtual file system uses forward slashes).
const normalizeParts = (path: string, absolute: boolean): string => {
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (parts.length && parts[parts.length - 1] !== "..") parts.pop();
      else if (!absolute) parts.push("..");
    } else parts.push(part);
  }
  return parts.join("/");
};

export const sep = "/";
export const delimiter = ":";
export function isAbsolute(p: string): boolean {
  return p.startsWith("/");
}
export function normalize(p: string): string {
  if (!p) return ".";
  const absolute = isAbsolute(p);
  const body = normalizeParts(p, absolute);
  const out = (absolute ? "/" : "") + body;
  return (out || (absolute ? "/" : ".")) + (p.endsWith("/") && body ? "/" : "");
}
export function join(...parts: string[]): string {
  const joined = parts.filter((p) => p !== "").join("/");
  return joined ? normalize(joined) : ".";
}
export function resolve(...parts: string[]): string {
  let out = "";
  for (let i = parts.length - 1; i >= 0 && !isAbsolute(out); i--) {
    const p = parts[i];
    if (p) out = out ? `${p}/${out}` : p;
  }
  if (!isAbsolute(out)) out = `/${out}`;
  return "/" + normalizeParts(out, true);
}
export function dirname(p: string): string {
  const trimmed = p.replace(/\/+$/, "");
  const i = trimmed.lastIndexOf("/");
  if (i < 0) return ".";
  return i === 0 ? "/" : trimmed.slice(0, i);
}
export function basename(p: string, ext?: string): string {
  const base = p.replace(/\/+$/, "").split("/").pop() ?? "";
  return ext && base.endsWith(ext) && base !== ext ? base.slice(0, -ext.length) : base;
}
export function extname(p: string): string {
  const base = basename(p);
  const i = base.lastIndexOf(".");
  return i <= 0 ? "" : base.slice(i);
}
export function relative(from: string, to: string): string {
  const a = resolve(from).split("/").filter(Boolean);
  const b = resolve(to).split("/").filter(Boolean);
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return [...a.slice(i).map(() => ".."), ...b.slice(i)].join("/");
}
export function parse(p: string): { root: string; dir: string; base: string; ext: string; name: string } {
  const base = basename(p);
  const ext = extname(p);
  return { root: isAbsolute(p) ? "/" : "", dir: dirname(p), base, ext, name: ext ? base.slice(0, -ext.length) : base };
}
export function format(o: { dir?: string; root?: string; base?: string; name?: string; ext?: string }): string {
  const base = o.base ?? `${o.name ?? ""}${o.ext ?? ""}`;
  const dir = o.dir ?? o.root ?? "";
  return dir ? (dir.endsWith("/") ? dir + base : `${dir}/${base}`) : base;
}
export function toNamespacedPath(p: string): string {
  return p;
}
const path = { sep, delimiter, isAbsolute, normalize, join, resolve, dirname, basename, extname, relative, parse, format, toNamespacedPath } as Record<string, unknown>;
path.posix = path;
path.win32 = path;
export const posix = path;
export const win32 = path;
export default path;
