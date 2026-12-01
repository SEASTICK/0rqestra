import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseGitHubRemote } from "../teams/repo-identity";

// Folders on this computer for the in-app folder menus, so choosing a folder rarely needs the
// system's folder dialog. The main process looks in the usual places (repos, source/repos,
// Documents/GitHub, code, projects, Desktop, Documents, also under OneDrive) and in folders the app
// already knows, and lists git checkouts and plain folders. The window gets an id per folder and
// sends only the id back: it never sends a path.

export interface FolderChoice {
  id: string;
  name: string;
  path: string;
  // "owner/name" when the folder is a git checkout with a GitHub remote.
  repo: string | null;
  git: boolean;
  // Already used by a project or chosen earlier.
  known: boolean;
}

const SKIP = new Set(["node_modules", "dist", "build", "out", "target", "__pycache__", "venv", "coverage", "AppData", "Library", "Applications", "Program Files", "Program Files (x86)", "Windows", "$RECYCLE.BIN"]);
const MAX_PER_ROOT = 150;
const MAX_TOTAL = 400;

// The usual places for code and documents, relative to the home folder. Missing ones are skipped.
const ROOTS = [
  "repos", "Repos", "source/repos", "Documents/GitHub", "GitHub", "git", "code", "Code", "projects", "Projects", "dev", "Developer", "src", "workspace",
  "Desktop", "Documents", "Skrivbord", "Dokument",
  "OneDrive/Desktop", "OneDrive/Documents", "OneDrive/Skrivbord", "OneDrive/Dokument",
];

const isDir = (p: string): boolean => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};

const children = (dir: string): string[] => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.isSymbolicLink() && !e.name.startsWith(".") && !e.name.startsWith("$") && !SKIP.has(e.name))
      .slice(0, MAX_PER_ROOT)
      .map((e) => path.join(dir, e.name));
  } catch {
    return [];
  }
};

// The GitHub repository of a checkout, from .git/config (origin first). Null for anything else.
export function repoOf(folder: string): string | null {
  let text: string;
  try {
    text = fs.readFileSync(path.join(folder, ".git", "config"), "utf8");
  } catch {
    return null;
  }
  const remotes: { name: string; url: string }[] = [];
  let current: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    const section = /^\s*\[remote "([^"]+)"\]/.exec(line);
    if (section) { current = section[1] ?? null; continue; }
    if (/^\s*\[/.test(line)) { current = null; continue; }
    const url = /^\s*url\s*=\s*(.+?)\s*$/.exec(line);
    if (current && url?.[1]) remotes.push({ name: current, url: url[1] });
  }
  remotes.sort((a, b) => Number(b.name === "origin") - Number(a.name === "origin"));
  for (const r of remotes) {
    const parsed = parseGitHubRemote(r.url);
    if (parsed.ok) return `${parsed.identity.owner}/${parsed.identity.name}`;
  }
  return null;
}

const mtime = (p: string): number => {
  try {
    return fs.statSync(p).mtimeMs;
  } catch {
    return 0;
  }
};

export class FolderChoices {
  private readonly ids = new Map<string, string>();
  private readonly paths = new Map<string, string>();
  private readonly chosen = new Set<string>();

  constructor(private readonly opts: { home: string; known: () => string[] }) {}

  private idFor(p: string): string {
    const existing = this.paths.get(p);
    if (existing) return existing;
    const id = crypto.randomUUID();
    this.paths.set(p, id);
    this.ids.set(id, p);
    return id;
  }

  private choice(p: string, known: boolean): FolderChoice {
    const git = fs.existsSync(path.join(p, ".git"));
    return { id: this.idFor(p), name: path.basename(p) || p, path: p, repo: git ? repoOf(p) : null, git, known };
  }

  // The usual places themselves (for "where cloned repositories go").
  roots(): FolderChoice[] {
    return ROOTS.map((r) => path.join(this.opts.home, r)).filter(isDir).map((p) => this.choice(p, false));
  }

  // Folders and checkouts: known ones first, then git checkouts, then the rest, newest first.
  list(): FolderChoice[] {
    const seen = new Set<string>();
    const out: { c: FolderChoice; t: number }[] = [];
    const add = (p: string, known: boolean) => {
      const key = process.platform === "win32" ? p.toLowerCase() : p;
      if (seen.has(key) || out.length >= MAX_TOTAL || !isDir(p)) return;
      seen.add(key);
      out.push({ c: this.choice(p, known), t: mtime(p) });
    };
    for (const p of [...this.opts.known(), ...this.chosen]) add(path.resolve(p), true);
    for (const root of ROOTS.map((r) => path.join(this.opts.home, r)).filter(isDir)) {
      for (const child of children(root)) {
        add(child, false);
        // One level deeper only for checkouts (e.g. Documents/Skola/KU2-repo).
        if (!fs.existsSync(path.join(child, ".git"))) for (const grand of children(child).slice(0, 40)) if (fs.existsSync(path.join(grand, ".git"))) add(grand, false);
      }
    }
    return out
      .sort((a, b) => Number(b.c.known) - Number(a.c.known) || Number(b.c.git) - Number(a.c.git) || b.t - a.t)
      .map((x) => x.c);
  }

  // Starting points for browsing inside the app: the home folder, its usual folders and, on Windows,
  // the drives.
  places(): FolderChoice[] {
    const home = this.opts.home;
    const list = [home, ...["Desktop", "Skrivbord", "Documents", "Dokument", "Downloads", "Hämtade filer", "OneDrive"].map((n) => path.join(home, n))];
    if (process.platform === "win32") for (const letter of "CDEFGHIJ") list.push(`${letter}:\\`);
    else list.push("/");
    return list.filter(isDir).map((p) => this.choice(p, false));
  }

  // The folders inside a folder from this list, for browsing level by level. Hidden and build
  // folders are left out.
  childrenOf(id: unknown): { folder: FolderChoice; parent: FolderChoice | null; children: FolderChoice[] } {
    const dir = this.resolve(id);
    const parentPath = path.dirname(dir);
    const kids = (() => {
      try {
        return fs.readdirSync(dir, { withFileTypes: true })
          .filter((e) => e.isDirectory() && !e.isSymbolicLink() && !e.name.startsWith(".") && !e.name.startsWith("$") && !SKIP.has(e.name))
          .map((e) => path.join(dir, e.name))
          .sort((a, b) => path.basename(a).localeCompare(path.basename(b)))
          .slice(0, 300);
      } catch {
        return [];
      }
    })();
    return { folder: this.choice(dir, false), parent: parentPath !== dir ? this.choice(parentPath, false) : null, children: kids.map((p) => this.choice(p, false)) };
  }

  // A folder chosen another way (kept first in the list from then on), so it can be chosen by id too.
  register(p: string): FolderChoice {
    const resolved = path.resolve(p);
    this.chosen.add(resolved);
    return this.choice(resolved, true);
  }

  // The path behind an id from list(), roots() or register(). Throws for anything else.
  resolve(id: unknown): string {
    const p = typeof id === "string" ? this.ids.get(id) : undefined;
    if (!p || !isDir(p)) throw new Error("That folder is no longer there. Choose it again.");
    return p;
  }
}
