import { readableFile } from "../pdf/pdf-text";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { safeRelativePath } from "./plan";

// The project's folder, where agents' files are written. Only the main process writes here, only
// paths that passed safeRelativePath, and never through a symbolic link.

export const MAX_FILE_BYTES = 400_000;

export function projectWorkspace(base: string, projectId: string): string {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(projectId)) throw new Error("Invalid project id.");
  const dir = path.join(base, "projects", projectId, "workspace");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function inside(root: string, rel: string): string {
  const safe = safeRelativePath(rel);
  if (!safe) throw new Error(`Refused file path: ${rel}`);
  const full = path.resolve(root, ...safe.split("/"));
  const rootResolved = path.resolve(root);
  if (full !== rootResolved && !full.startsWith(rootResolved + path.sep)) throw new Error(`Refused file path: ${rel}`);
  // No part of the path may already be a symbolic link.
  let current = rootResolved;
  for (const part of safe.split("/")) {
    current = path.join(current, part);
    try {
      if (fs.lstatSync(current).isSymbolicLink()) throw new Error(`Refused file path (link): ${rel}`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      break;
    }
  }
  return full;
}

export function writeFiles(root: string, files: { path: string; content: string }[]): { path: string; bytes: number }[] {
  const prepared = files.map((f) => {
    const bytes = Buffer.byteLength(f.content, "utf8");
    if (bytes > MAX_FILE_BYTES) throw new Error(`${f.path} is larger than ${MAX_FILE_BYTES} bytes.`);
    return { full: inside(root, f.path), path: f.path, content: f.content, bytes };
  });
  const realRoot = fs.realpathSync(path.resolve(root));
  for (const f of prepared) {
    fs.mkdirSync(path.dirname(f.full), { recursive: true });
    // The folder actually written to must resolve inside the workspace, so neither a symbolic link
    // nor a Windows junction (created at any time, even after the check above) can redirect it.
    const realDir = fs.realpathSync(path.dirname(f.full));
    if (realDir !== realRoot && !realDir.startsWith(realRoot + path.sep)) throw new Error(`Refused file path (outside the project folder): ${f.path}`);
    if (fs.existsSync(f.full) && fs.lstatSync(f.full).isSymbolicLink()) throw new Error(`Refused file path (link): ${f.path}`);
    const temp = `${f.full}.orqestra-tmp`;
    fs.writeFileSync(temp, f.content, "utf8");
    fs.renameSync(temp, f.full);
  }
  return prepared.map((f) => ({ path: f.path, bytes: f.bytes }));
}

// The version (SHA-256 of the bytes) of each path as it is now, or null where there is no file. Used to
// check, right before publishing an agent's answer, that nobody changed a file since the agent saw it.
export function fileVersion(bytes: Buffer): string {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

export function fileVersions(root: string, paths: string[]): Map<string, string | null> {
  const out = new Map<string, string | null>();
  for (const rel of paths) {
    let version: string | null;
    try {
      version = fileVersion(fs.readFileSync(inside(root, rel)));
    } catch {
      version = null;
    }
    out.set(rel.toLowerCase(), version);
  }
  return out;
}

export function readFiles(root: string, paths: string[], maxChars: number): { path: string; content: string }[] {
  const out: { path: string; content: string }[] = [];
  let used = 0;
  for (const rel of paths) {
    try {
      // A PDF is given as its text (main/pdf), so every agent can read course material.
      const content = readableFile(fs.readFileSync(inside(root, rel)), rel);
      const room = Math.max(0, maxChars - used);
      if (room === 0) break;
      out.push({ path: rel, content: content.length > room ? `${content.slice(0, room)}\n[... cut to fit ...]` : content });
      used += Math.min(content.length, room);
    } catch {
      // A file a dependency did not deliver is simply not included.
    }
  }
  return out;
}

// The files in the project folder, as plain relative paths (links are skipped).
// options.skip leaves out folders by name (the resource index skips node_modules, .git, build output);
// options.depth is how many folder levels deep to go (6 by default).
// Installed packages and git's own folder are never the project's files: skipped always (with the project's checks on,
// step 1, the workspace has a node_modules folder whose thousands of files would fill the list before the project's own).
const ALWAYS_SKIP = new Set(["node_modules", ".git"]);

export function listFiles(root: string, max = 200, options: { skip?: ReadonlySet<string>; depth?: number } = {}): string[] {
  const out: string[] = [];
  const maxDepth = options.depth ?? 6;
  const walk = (dir: string, prefix: string, depth: number) => {
    if (depth > maxDepth || out.length >= max) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      // graphify-out: the code graph and its cache (graph.ts), tool output rather than project files.
      if (out.length >= max || e.isSymbolicLink() || e.name.endsWith(".orqestra-tmp") || (e.name === "graphify-out" && e.isDirectory())) continue;
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) { if (!options.skip?.has(e.name) && !ALWAYS_SKIP.has(e.name)) walk(path.join(dir, e.name), rel, depth + 1); }
      else if (e.isFile() && safeRelativePath(rel)) out.push(rel);
    }
  };
  walk(root, "", 0);
  return out;
}
