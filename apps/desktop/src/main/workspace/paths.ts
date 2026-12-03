import os from "node:os";
import path from "node:path";

// Local paths for workspace locations, on Windows and macOS (and Linux). A path is always kept with
// the platform it was recorded on: a registry copied from a Windows computer to a Mac never makes the
// app open "C:\Users\..." there. Comparisons follow the platform's usual file system: case-insensitive
// on Windows and macOS (NTFS and APFS by default), case-sensitive on Linux.

export type PathPlatform = "win32" | "darwin" | "linux";

export function currentPlatform(): PathPlatform {
  return process.platform === "win32" ? "win32" : process.platform === "darwin" ? "darwin" : "linux";
}

const api = (platform: PathPlatform) => (platform === "win32" ? path.win32 : path.posix);

// An absolute, normalized path for this platform, or null when the input cannot be one. "~" is the
// home folder; on Windows both separators are accepted and UNC paths (\\server\share\dir) are kept.
// A bare drive or file-system root is refused: a project is never a whole drive.
export function normalizeLocalPath(raw: unknown, platform: PathPlatform = currentPlatform(), home: string = os.homedir()): string | null {
  if (typeof raw !== "string") return null;
  let p = raw.trim();
  if (!p || p.length > 1024 || [...p].some((c) => c.charCodeAt(0) < 32)) return null;
  const lib = api(platform);
  if (p === "~" || p.startsWith("~/") || (platform === "win32" && p.startsWith("~\\"))) p = lib.join(home, p.slice(1));
  if (platform === "win32") p = p.replace(/\//g, "\\");
  if (!lib.isAbsolute(p)) return null;
  // A Windows path that is only rooted ("\dir") has no drive: refused, it depends on the current drive.
  if (platform === "win32" && !/^[A-Za-z]:\\/.test(p) && !p.startsWith("\\\\")) return null;
  let normalized = lib.normalize(p);
  const root = lib.parse(normalized).root;
  if (normalized.length > root.length) normalized = normalized.replace(/[\\/]+$/, "");
  if (normalized === root || normalized === root.replace(/[\\/]+$/, "")) return null;
  // UNC: \\server\share is the share's root, also refused (at least one folder inside it).
  if (platform === "win32" && normalized.startsWith("\\\\") && normalized.split("\\").filter(Boolean).length < 3) return null;
  return normalized;
}

export function caseInsensitive(platform: PathPlatform): boolean {
  return platform !== "linux";
}

export function samePath(a: string, b: string, platform: PathPlatform = currentPlatform()): boolean {
  const na = normalizeLocalPath(a, platform);
  const nb = normalizeLocalPath(b, platform);
  if (!na || !nb) return false;
  return caseInsensitive(platform) ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}

// Whether `child` is `root` itself or inside it.
export function isInside(root: string, child: string, platform: PathPlatform = currentPlatform()): boolean {
  const r = normalizeLocalPath(root, platform);
  const c = normalizeLocalPath(child, platform);
  if (!r || !c) return false;
  const sep = platform === "win32" ? "\\" : "/";
  const [rr, cc] = caseInsensitive(platform) ? [r.toLowerCase(), c.toLowerCase()] : [r, c];
  return cc === rr || cc.startsWith(rr + sep);
}

// A short name for a folder, for labels ("0rqestra" for C:\...\GitHub\0rqestra).
export function folderLabel(p: string, platform: PathPlatform = currentPlatform()): string {
  return api(platform).basename(p) || p;
}
