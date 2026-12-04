import fs from "node:fs";
import path from "node:path";

// Which files of a shared workspace are synchronized (Universal Workspace phase 4).
//
// Two layers, checked in this order:
//   1. Built-in rules that no ignore file can undo: credentials (.env files, private keys, credential
//      files and folders), dependencies (node_modules, virtual environments …), caches and build output
//      of tools, editor temporary files, and the app's own folders. These are refused when sending AND
//      when receiving, so a teammate's app (or a tampered server) can never place a .env or a key here.
//      The workspace server (apps/live-server/src/workspace/sync-policy.ts) and the database
//      (private.is_syncable_path, migration …_workspace_sync.sql) refuse the same paths.
//   2. The project's own ignore files: .gitignore and .orqestraignore in any folder, with the usual
//      gitignore syntax (globs, **, a leading / to anchor, a trailing / for folders, ! to re-include).
//      They decide what this computer sends; a path ignored here that arrives from a teammate is still
//      written (it is their project too), unless layer 1 refuses it.
//
// Everything is plain rules on names: deterministic, no model calls.

const DEP_DIRS = ["node_modules", "bower_components", "jspm_packages", ".pnpm-store", ".venv", "venv", "__pypackages__", "pods"];
const CACHE_DIRS = [".cache", ".parcel-cache", ".turbo", ".next", ".nuxt", ".svelte-kit", ".angular", ".gradle", ".pytest_cache", ".mypy_cache", ".ruff_cache", ".tox", "__pycache__", ".terraform", "graphify-out"];
const SECRET_DIRS = [".ssh", ".aws", ".gnupg", ".azure", ".kube", ".docker"];
const APP_DIRS = [".git", ".orqestra", ".orqestra-sync", ".hg", ".svn"];

const SECRET_FILES: RegExp[] = [
  /^\.env$/,
  /^\.env\.(?!(example|sample|template|dist)$).+$/,
  /\.(pem|key|p12|pfx|p8|ppk|jks|keystore|kdbx|tfstate)$/,
  /\.tfstate\.[^/]+$/,
  /^id_(rsa|dsa|ecdsa|ed25519)(?!.*\.pub$).*$/,
  /^(\.npmrc|\.pypirc|\.netrc|_netrc|\.git-credentials|credentials|credentials\.json|\.secrets|secrets\.(json|ya?ml|toml))$/,
];
const JUNK_FILES: RegExp[] = [/\.pyc$/, /^\.ds_store$/, /^thumbs\.db$/, /^desktop\.ini$/, /^\.eslintcache$/, /\.sw[pox]$/, /^\.#/, /^~\$/, /\.(crdownload|part)$/, /\.orqestra-tmp$/, /~$/];

export type Exclusion = "secret" | "dependency" | "cache" | "app" | "junk";

// Why a path is never synchronized, or null when it may be. rel: a relative POSIX path.
export function builtinExclusion(rel: string): Exclusion | null {
  const parts = rel.toLowerCase().split("/");
  const dirs = parts.slice(0, -1);
  const name = parts[parts.length - 1] ?? "";
  for (const d of dirs) {
    if (APP_DIRS.includes(d)) return "app";
    if (SECRET_DIRS.includes(d)) return "secret";
    if (DEP_DIRS.includes(d)) return "dependency";
    if (CACHE_DIRS.includes(d)) return "cache";
  }
  if (SECRET_FILES.some((r) => r.test(name))) return "secret";
  if (JUNK_FILES.some((r) => r.test(name))) return "junk";
  return null;
}

// Whether a folder is skipped entirely when scanning (no file below it can be synchronized).
export function skipDir(name: string): boolean {
  const d = name.toLowerCase();
  return APP_DIRS.includes(d) || SECRET_DIRS.includes(d) || DEP_DIRS.includes(d) || CACHE_DIRS.includes(d);
}

// A relative POSIX path that stays inside the workspace: no "..", ".", empty parts, backslashes, drive
// letters, colons (Windows streams), control characters, or names Windows cannot hold.
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
export function safeRelPath(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw || raw.length > 400) return null;
  if ([...raw].some((c) => c.charCodeAt(0) < 32 || c === "\\" || c === ":" || c === "\u007f")) return null;
  const parts = raw.split("/");
  if (parts.length > 30 || parts.some((p) => !p || p === "." || p === ".." || p.length > 200 || p.endsWith(" ") || p.endsWith(".") || RESERVED.test(p))) return null;
  return parts.join("/");
}

// A path this computer may write or send: inside the workspace and not refused by the built-in rules.
export function syncablePath(raw: unknown): string | null {
  const rel = safeRelPath(raw);
  return rel && !builtinExclusion(rel) ? rel : null;
}

// ---- ignore files ----------------------------------------------------------------------------------

interface Rule { negate: boolean; dirOnly: boolean; re: RegExp }

function globToRegex(glob: string): string {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*") {
      if (glob[i + 1] === "*") {
        // "**/" any folders (also none), "/**" everything below, "**" alone anything.
        if (glob[i + 2] === "/") {
          out += "(?:.*/)?";
          i += 2;
        } else {
          out += ".*";
          i += 1;
        }
      } else out += "[^/]*";
    } else if (c === "?") out += "[^/]";
    else if (c === "[") {
      const end = glob.indexOf("]", i + 1);
      if (end > i) {
        const body = glob.slice(i + 1, end).replace(/^!/, "^").replace(/\\/g, "\\\\");
        out += `[${body}]`;
        i = end;
      } else out += "\\[";
    } else if (c === "\\" && i + 1 < glob.length) {
      out += glob[i + 1]!.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
      i++;
    } else out += c.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  }
  return out;
}

// Parses one ignore file's text. base: the folder it is in, relative to the workspace ("" at the top).
export function parseIgnore(text: string, base: string): Rule[] {
  const rules: Rule[] = [];
  for (let raw of text.split(/\r?\n/)) {
    raw = raw.replace(/(?<!\\)\s+$/, "");
    if (!raw || raw.startsWith("#")) continue;
    let negate = false;
    if (raw.startsWith("!")) {
      negate = true;
      raw = raw.slice(1);
    } else if (raw.startsWith("\\!") || raw.startsWith("\\#")) raw = raw.slice(1);
    let dirOnly = false;
    if (raw.endsWith("/")) {
      dirOnly = true;
      raw = raw.replace(/\/+$/, "");
    }
    if (!raw) continue;
    const anchored = raw.includes("/");
    raw = raw.replace(/^\//, "");
    const prefix = base ? `${base.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}/` : "";
    const body = globToRegex(raw);
    const re = new RegExp(anchored ? `^${prefix}${body}$` : `^${prefix}(?:.*/)?${body}$`, process.platform === "win32" || process.platform === "darwin" ? "i" : "");
    rules.push({ negate, dirOnly, re });
  }
  return rules;
}

function ignored(rules: Rule[], rel: string, isDir: boolean): boolean | null {
  let result: boolean | null = null;
  for (const r of rules) {
    if (r.dirOnly && !isDir) continue;
    if (r.re.test(rel)) result = !r.negate;
  }
  return result;
}

export interface ScannedFile { rel: string; size: number; mtimeMs: number }

const IGNORE_FILES = [".gitignore", ".orqestraignore"];

// Every file of a workspace folder that this computer sends: regular files only (links are never
// followed), outside the built-in exclusions and the project's ignore files.
export function scanWorkspace(root: string): { files: ScannedFile[]; skipped: { rel: string; reason: Exclusion | "ignored" | "link" }[] } {
  const files: ScannedFile[] = [];
  const skipped: { rel: string; reason: Exclusion | "ignored" | "link" }[] = [];
  const walk = (dir: string, prefix: string, inherited: Rule[]) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    let rules = inherited;
    for (const name of IGNORE_FILES) {
      if (!entries.some((e) => e.isFile() && e.name === name)) continue;
      try {
        rules = [...rules, ...parseIgnore(fs.readFileSync(path.join(dir, name), "utf8"), prefix)];
      } catch {
        /* unreadable ignore file: nothing extra is ignored */
      }
    }
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isSymbolicLink()) {
        skipped.push({ rel, reason: "link" });
        continue;
      }
      if (e.isDirectory()) {
        if (skipDir(e.name)) continue;
        if (ignored(rules, rel, true)) continue;
        walk(path.join(dir, e.name), rel, rules);
      } else if (e.isFile()) {
        if (!safeRelPath(rel)) continue;
        const why = builtinExclusion(rel);
        if (why) {
          if (why === "secret") skipped.push({ rel, reason: why });
          continue;
        }
        if (ignored(rules, rel, false)) {
          skipped.push({ rel, reason: "ignored" });
          continue;
        }
        try {
          const st = fs.statSync(path.join(dir, e.name));
          files.push({ rel, size: st.size, mtimeMs: st.mtimeMs });
        } catch {
          /* removed while scanning */
        }
      }
    }
  };
  walk(root, "", []);
  return { files, skipped };
}
