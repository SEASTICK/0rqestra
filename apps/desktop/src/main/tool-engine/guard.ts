import fs from "node:fs";
import path from "node:path";

// The project folder an agent works in, and nothing outside it. Every file tool goes through here:
// - a path is always relative to the folder; `..`, another drive or an absolute path outside it is refused;
// - a symbolic link that leads out of the folder is refused, and nothing is ever written through a link;
// - secrets (.env files, keys, credentials) are never read or written, and .git is changed only through the git tool.
// The folder itself is resolved once, to its real path, and may not be a link.

export const SKIP_DIRS = new Set([".git", "node_modules", "dist", "build", "out", ".next", ".nuxt", "target", "__pycache__", ".venv", "venv", "coverage", ".turbo", ".cache", "release"]);

const SECRET_NAME = /^(\.env(\..+)?|.*\.(pem|key|p12|pfx|keystore|jks)|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|\.npmrc|\.pypirc|\.netrc|\.git-credentials|credentials(\.json)?|secrets?\.(json|ya?ml|toml)|service-account.*\.json)$/i;
const SAFE_ENV = /^\.env\.(example|sample|template|defaults)$/i;
const SECRET_DIR = new Set([".ssh", ".aws", ".gnupg", ".azure", ".kube", ".docker"]);

export function isSecretPath(rel: string): boolean {
  const parts = rel.split("/");
  const name = parts[parts.length - 1] ?? "";
  if (parts.some((p) => SECRET_DIR.has(p.toLowerCase()))) return true;
  return SECRET_NAME.test(name) && !SAFE_ENV.test(name);
}

// An absolute path with its nearest existing parent replaced by that parent's real path.
function realParent(full: string): string {
  let dir = full;
  const rest: string[] = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(dir), ...rest.reverse());
    } catch {
      const up = path.dirname(dir);
      if (up === dir) return full;
      rest.push(path.basename(dir));
      dir = up;
    }
  }
}

export class GuardError extends Error {}

export class WorkspaceGuard {
  readonly root: string;

  constructor(folder: string) {
    let st: fs.Stats;
    try {
      st = fs.lstatSync(folder);
    } catch {
      throw new GuardError("The project folder does not exist.");
    }
    if (st.isSymbolicLink()) throw new GuardError("The project folder may not be a link.");
    if (!st.isDirectory()) throw new GuardError("The project folder is not a folder.");
    this.root = fs.realpathSync.native(folder);
  }

  // The path relative to the folder, with forward slashes; "" is the folder itself.
  relative(input: unknown): string {
    if (typeof input !== "string" || input.length > 500 || input.includes("\0")) throw new GuardError("A path must be a short text.");
    const raw = input.trim().replace(/\\/g, "/");
    const absolute = path.isAbsolute(raw) || /^[A-Za-z]:\//.test(raw);
    let full = absolute ? path.resolve(raw) : path.resolve(this.root, raw || ".");
    const outside = (r: string) => r === ".." || r.startsWith(`..${path.sep}`) || path.isAbsolute(r);
    // Another spelling of the folder (macOS /var for /private/var, a Windows short name like RUNNER~1): compare the
    // real path of the nearest existing parent instead. Links inside the folder are checked afterwards as usual.
    if (absolute && outside(path.relative(this.root, full))) full = realParent(full);
    const rel = path.relative(this.root, full);
    if (rel === "") return "";
    if (outside(rel)) throw new GuardError(`${input} is outside the project folder.`);
    return rel.split(path.sep).join("/");
  }

  // The full path for reading. Links are followed only while they stay inside the folder.
  forRead(input: unknown): { rel: string; full: string } {
    const rel = this.relative(input);
    if (isSecretPath(rel)) throw new GuardError(`${rel} may hold secrets, so agents do not read it.`);
    const full = rel ? path.join(this.root, ...rel.split("/")) : this.root;
    let real: string;
    try {
      real = fs.realpathSync.native(full);
    } catch {
      return { rel, full };
    }
    const back = path.relative(this.root, real);
    if (back.startsWith("..") || path.isAbsolute(back)) throw new GuardError(`${rel} leads outside the project folder.`);
    if (isSecretPath(back.split(path.sep).join("/"))) throw new GuardError(`${rel} may hold secrets, so agents do not read it.`);
    return { rel, full };
  }

  // The full path for writing: never through a link, never a secret, never inside .git.
  forWrite(input: unknown): { rel: string; full: string } {
    const rel = this.relative(input);
    if (!rel) throw new GuardError("Name a file, not the folder itself.");
    if (isSecretPath(rel)) throw new GuardError(`${rel} may hold secrets, so agents do not write it. Ask the person to do it.`);
    if (rel.split("/")[0] === ".git") throw new GuardError("Use the git tool for .git.");
    let current = this.root;
    for (const part of rel.split("/")) {
      current = path.join(current, part);
      let st: fs.Stats;
      try {
        st = fs.lstatSync(current);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") break;
        throw error;
      }
      if (st.isSymbolicLink()) throw new GuardError(`${rel} goes through a link, so it is not written.`);
    }
    return { rel, full: path.join(this.root, ...rel.split("/")) };
  }
}
