import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

// Where a person's project files live, and the checkpoints of a run in progress. The prototype keeps both in folders
// on the worker (LocalProjectFiles); in production the project is the person's managed workspace in Supabase Storage
// (apps/desktop/src/main/workspace/managed-workspace.ts) and checkpoints are a private bucket (docs/molnkorning.md).
//
// Never copied: symbolic links (a command could point one anywhere on the worker), and anything that is not a plain
// file or folder. Never published to the project: installed dependencies and build caches, which can be made again.

export interface ProjectFiles {
  // Fills an empty folder with the project's files, and remembers them as the run's base.
  pull(userId: string, projectId: string, into: string, runId: string): Promise<void>;
  // Keeps the run's folder as it is now, so another worker can go on from here (incremental after the first time).
  // Each attempt has checkpoints of its own: a worker that lost the run can never change the one the next attempt
  // resumes from.
  checkpoint(runId: string, attempt: number, from: string): Promise<void>;
  // Puts an attempt's last checkpoint into an empty folder; false when there is none.
  restore(runId: string, attempt: number, into: string): Promise<boolean>;
  dropCheckpoint(runId: string): Promise<void>;
  // Saves the run's work to the project: what the run changed, added or deleted since its base. A file the person
  // changed in the meantime is kept, and the run's version is saved next to it (conflicts).
  publish(userId: string, projectId: string, from: string, runId: string): Promise<Published>;
}

export interface Published {
  written: string[];
  deleted: string[];
  // The person's file was kept; the run's version is at `<file>.from-cloud`.
  conflicts: string[];
}

const hashOf = (file: string): string | null => {
  try {
    return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  } catch {
    return null;
  }
};

// Rebuilt by installing or building; kept out of checkpoints and projects.
export const NOT_KEPT = new Set(["node_modules", ".venv", "venv", "__pycache__", ".cache", ".turbo", ".next", ".nuxt", "target", ".pytest_cache", ".mypy_cache"]);
// Also kept out of the project (but in checkpoints, so a resumed run keeps its git history).
export const NOT_PUBLISHED = new Set([...NOT_KEPT, ".git"]);

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

// Plain files under `root`, relative with "/", skipping the given folder names and every link.
export function plainFiles(root: string, skip: Set<string>): Map<string, { size: number; mtimeMs: number }> {
  const out = new Map<string, { size: number; mtimeMs: number }>();
  const walk = (dir: string, rel: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (skip.has(e.name)) continue;
      const p = path.join(dir, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      const st = fs.lstatSync(p);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) walk(p, r);
      else if (st.isFile()) out.set(r, { size: st.size, mtimeMs: st.mtimeMs });
    }
  };
  walk(root, "");
  return out;
}

function copyFile(from: string, to: string): void {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  // Never through a link that appeared at the destination.
  if (fs.existsSync(to) && fs.lstatSync(to).isSymbolicLink()) fs.unlinkSync(to);
  fs.copyFileSync(from, to);
}


export class LocalProjectFiles implements ProjectFiles {
  // What each run's last checkpoint held (size and time), so the next one copies only what changed.
  private readonly seen = new Map<string, Map<string, { size: number; mtimeMs: number }>>();

  constructor(private readonly root: string, private readonly maxBytes = 2_000_000_000) {}

  private project(userId: string, projectId: string): string {
    if (!SAFE_ID.test(userId.replace(/-/g, "_")) || !SAFE_ID.test(projectId)) throw new Error("Invalid project.");
    return path.join(this.root, "users", userId, "projects", projectId);
  }

  private runDir(runId: string): string {
    if (!SAFE_ID.test(runId)) throw new Error("Invalid run.");
    return path.join(this.root, "runs", runId);
  }

  private draft(runId: string, attempt: number): string {
    if (!Number.isInteger(attempt) || attempt < 1 || attempt > 100) throw new Error("Invalid attempt.");
    return path.join(this.runDir(runId), `attempt-${attempt}`);
  }

  private basePath(runId: string): string {
    return path.join(this.runDir(runId), "base.json");
  }

  async pull(userId: string, projectId: string, into: string, runId: string): Promise<void> {
    const src = this.project(userId, projectId);
    const base: Record<string, string> = {};
    for (const [rel] of plainFiles(src, new Set())) {
      copyFile(path.join(src, rel), path.join(into, rel));
      if (!NOT_PUBLISHED.has(rel.split("/")[0]!)) base[rel] = hashOf(path.join(src, rel)) ?? "";
    }
    fs.mkdirSync(this.runDir(runId), { recursive: true });
    fs.writeFileSync(this.basePath(runId), JSON.stringify(base));
  }

  async checkpoint(runId: string, attempt: number, from: string): Promise<void> {
    const dst = this.draft(runId, attempt);
    const key = `${runId}/${attempt}`;
    const now = plainFiles(from, NOT_KEPT);
    const before = this.seen.get(key) ?? plainFiles(dst, new Set());
    let bytes = 0;
    for (const [rel, f] of now) {
      bytes += f.size;
      if (bytes > this.maxBytes) throw new Error("The run's files are larger than a checkpoint may be.");
      const old = before.get(rel);
      if (!old || old.size !== f.size || old.mtimeMs !== f.mtimeMs) copyFile(path.join(from, rel), path.join(dst, rel));
    }
    for (const rel of before.keys()) if (!now.has(rel)) fs.rmSync(path.join(dst, rel), { force: true });
    this.seen.set(key, now);
  }

  async restore(runId: string, attempt: number, into: string): Promise<boolean> {
    const src = this.draft(runId, attempt);
    if (!fs.existsSync(src)) return false;
    for (const [rel] of plainFiles(src, new Set())) copyFile(path.join(src, rel), path.join(into, rel));
    return true;
  }

  async dropCheckpoint(runId: string): Promise<void> {
    fs.rmSync(this.runDir(runId), { recursive: true, force: true });
    for (const k of this.seen.keys()) if (k.startsWith(`${runId}/`)) this.seen.delete(k);
  }

  async publish(userId: string, projectId: string, from: string, runId: string): Promise<Published> {
    const dst = this.project(userId, projectId);
    fs.mkdirSync(dst, { recursive: true });
    let base: Record<string, string> = {};
    try {
      base = JSON.parse(fs.readFileSync(this.basePath(runId), "utf8")) as Record<string, string>;
    } catch {
      // No base (an empty project): everything the run has is new.
    }
    const now = plainFiles(from, NOT_PUBLISHED);
    const out: Published = { written: [], deleted: [], conflicts: [] };
    for (const rel of now.keys()) {
      const mine = hashOf(path.join(from, rel));
      const was = base[rel] ?? null;
      if (mine === was) continue;
      const theirs = hashOf(path.join(dst, rel));
      if (theirs === mine) continue;
      if (theirs !== was) {
        copyFile(path.join(from, rel), path.join(dst, `${rel}.from-cloud`));
        out.conflicts.push(rel);
        continue;
      }
      copyFile(path.join(from, rel), path.join(dst, rel));
      out.written.push(rel);
    }
    for (const [rel, was] of Object.entries(base)) {
      if (now.has(rel)) continue;
      const target = path.join(dst, rel);
      const theirs = hashOf(target);
      if (theirs === null) continue;
      if (theirs !== was) {
        out.conflicts.push(rel);
        continue;
      }
      fs.rmSync(target, { force: true });
      out.deleted.push(rel);
    }
    out.written.sort();
    out.deleted.sort();
    out.conflicts.sort();
    return out;
  }
}
