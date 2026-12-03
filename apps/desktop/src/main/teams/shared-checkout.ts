import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { readCheckout, type GitRunner as ReadRunner } from "./git-checkout";
import { remoteMatching } from "./repo-identity";

// The local copy of a shared project's repository, managed by 0rqestra: cloned on first open into
// the folder for repositories (no picker), reused afterwards once it is confirmed to be a clone of
// the same repository, and brought up to date with origin/<branch> only when that cannot overwrite
// anything. Nothing here resets, force-pushes or discards work. Git uses the user's own sign-in
// (their credential helper); prompts are switched off, so a missing sign-in fails with a message.

export interface GitOutput { code: number | null; out: string; missingGit?: boolean }
export type GitSpawner = (cwd: string, args: string[], options?: { timeoutMs?: number; onData?: (text: string) => void }) => Promise<GitOutput>;

// ORQESTRA_GIT_URL_BASE (tests and local trials only): fetches and clones of https://github.com/...
// go to <base>... instead, without changing the remote URL stored in the checkout.
export function gitSpawner(env: () => NodeJS.ProcessEnv, urlBase: string | null = null): GitSpawner {
  return (cwd, args, options = {}) =>
    new Promise((resolve) => {
      const rewrite = urlBase ? ["-c", `url.${urlBase}.insteadOf=https://github.com/`] : [];
      let out = "";
      let child;
      try {
        child = spawn("git", [...rewrite, ...args], {
          cwd,
          env: { ...env(), GIT_TERMINAL_PROMPT: "0", GIT_EDITOR: "true", GIT_PAGER: "cat", GIT_MERGE_AUTOEDIT: "no", LC_ALL: "C" },
          windowsHide: true,
          shell: false,
        });
      } catch (error) {
        resolve({ code: null, out: (error as Error).message, missingGit: /ENOENT/.test((error as Error).message) });
        return;
      }
      let missingGit = false;
      const add = (b: Buffer) => {
        const text = b.toString("utf8");
        if (out.length < 64_000) out += text;
        options.onData?.(text);
      };
      child.stdout?.on("data", add);
      child.stderr?.on("data", add);
      const timer = setTimeout(() => {
        out += "\nStopped: git took too long.";
        child.kill("SIGKILL");
      }, options.timeoutMs ?? 60_000);
      child.on("error", (error) => {
        missingGit = /ENOENT/.test(error.message);
        out += `\n${error.message}`;
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve({ code, out: out.length > 16_000 ? out.slice(-16_000) : out, missingGit });
      });
    });
}

export interface SharedRepo {
  owner: string;
  name: string;
  key: string;
  url: string;
  branch: string;
}

export interface CloneProgress { phase: "checking" | "cloning" | "reusing" | "updating"; percent: number | null; message: string }

// What went wrong, in words the user can act on.
export function gitProblem(out: string, repo: { owner: string; name: string }, missingGit = false): string {
  const label = `github.com/${repo.owner}/${repo.name}`;
  if (missingGit || /ENOENT|is not recognized|command not found/i.test(out)) return "Git was not found on this computer. Install Git (git-scm.com), then press Retry.";
  if (/repository .* not found|repository not found|not found\b.*\brepository|\b404\b/i.test(out)) {
    return `${label} was not found with your GitHub sign-in. Either it was deleted or renamed, or your GitHub account has no access to it. Ask the project owner to add your GitHub account as a collaborator, then press Retry.`;
  }
  if (/could not read username|authentication failed|terminal prompts disabled|permission denied|\b403\b|\b401\b|access denied|invalid credentials/i.test(out)) {
    return `Git could not sign in to GitHub for ${label}. Sign in to GitHub on this computer (for example with gh auth login, or push once in a terminal), make sure your account has access, then press Retry.`;
  }
  if (/could not resolve host|unable to access|failed to connect|connection timed out|network is unreachable/i.test(out)) {
    return `GitHub could not be reached. Check your internet connection, then press Retry.`;
  }
  if (/took too long/i.test(out)) return `Cloning ${label} took too long and was stopped. Press Retry to continue.`;
  if (/no space left/i.test(out)) return "The disk is full. Free some space, then press Retry.";
  const last = out.trim().split(/\r?\n/).filter(Boolean).slice(-2).join(" ").slice(0, 300);
  return `Git could not clone ${label}${last ? `: ${last}` : "."} Press Retry to try again.`;
}

// "Receiving objects:  42% (..." → 42. Clone progress lines from git --progress.
export function progressOf(text: string): { percent: number; stage: string } | null {
  const all = [...text.matchAll(/(Receiving objects|Resolving deltas|Updating files|Counting objects|Compressing objects):\s+(\d{1,3})%/g)];
  const m = all[all.length - 1];
  if (!m) return null;
  const stage = m[1]!;
  const raw = Math.min(100, Number(m[2]));
  // Receiving is most of the time; resolving and checking out follow.
  const percent = stage === "Receiving objects" ? Math.round(raw * 0.8) : stage === "Resolving deltas" ? 80 + Math.round(raw * 0.15) : stage === "Updating files" ? 95 + Math.round(raw * 0.05) : Math.round(raw * 0.05);
  return { percent, stage };
}

// The same folder, also when one path uses Windows short names (C:\Users\MINDAT~1) or a link.
function sameDir(a: string, b: string): boolean {
  const real = (p: string) => {
    try {
      return fs.realpathSync.native(path.resolve(p));
    } catch {
      return path.resolve(p);
    }
  };
  const [x, y] = [real(a), real(b)];
  return process.platform === "linux" ? x === y : x.toLowerCase() === y.toLowerCase();
}

function isEmptyDir(dir: string): boolean {
  try {
    return fs.readdirSync(dir).length === 0;
  } catch {
    return false;
  }
}

// The folders this project may use, in order: <parent>/<name>, then <parent>/<name>-<id8>. The second
// is used only when the first holds something else, so the same project always lands in the same place.
export function candidateFolders(parent: string, repo: SharedRepo, sharedProjectId: string): string[] {
  return [path.join(parent, repo.name), path.join(parent, `${repo.name}-${sharedProjectId.slice(0, 8)}`)];
}

export type PrepareResult = { ok: true; path: string; reused: boolean } | { ok: false; problem: string };

// Finds or makes this computer's copy of the repository. A folder that is already a clone of the same
// repository is used as it is (never re-cloned or reset). A folder holding anything else is left alone.
export async function prepareCheckout(input: {
  parent: string;
  repo: SharedRepo;
  sharedProjectId: string;
  read: ReadRunner;
  git: GitSpawner;
  // Folders this account already uses for other shared projects: never reused or cloned into.
  skip?: string[];
  onProgress: (p: CloneProgress) => void;
}): Promise<PrepareResult> {
  const { parent, repo, read, git, onProgress } = input;
  onProgress({ phase: "checking", percent: null, message: "Looking for a copy on this computer…" });
  try {
    fs.mkdirSync(parent, { recursive: true });
  } catch (error) {
    return { ok: false, problem: `0rqestra could not make the folder for repositories (${parent}): ${(error as Error).message}` };
  }
  let target: string | null = null;
  const skip = new Set((input.skip ?? []).map((p) => path.resolve(p).toLowerCase()));
  for (const dir of candidateFolders(parent, repo, input.sharedProjectId)) {
    if (skip.has(path.resolve(dir).toLowerCase())) continue;
    if (!fs.existsSync(dir) || isEmptyDir(dir)) {
      target ??= dir;
      continue;
    }
    const facts = await readCheckout(dir, read);
    if (facts.ok && sameDir(facts.facts.root, dir) && remoteMatching(facts.facts.remotes, repo.key)) {
      onProgress({ phase: "reusing", percent: 100, message: `Using the copy already in ${dir}.` });
      return { ok: true, path: path.resolve(dir), reused: true };
    }
  }
  if (!target) return { ok: false, problem: `${candidateFolders(parent, repo, input.sharedProjectId).join(" and ")} already hold other files. Move them, then press Retry.` };

  const created = !fs.existsSync(target);
  onProgress({ phase: "cloning", percent: 0, message: `Cloning ${repo.owner}/${repo.name}…` });
  let last = -1;
  const r = await git(parent, ["clone", "--progress", "--origin", "origin", repo.url, target], {
    timeoutMs: 30 * 60_000,
    onData: (text) => {
      const p = progressOf(text);
      if (p && p.percent !== last) {
        last = p.percent;
        onProgress({ phase: "cloning", percent: p.percent, message: `Cloning ${repo.owner}/${repo.name}: ${p.stage.toLowerCase()}…` });
      }
    },
  });
  if (r.code !== 0) {
    // Only what this clone made is removed; a folder that was there before stays.
    try {
      if (created) fs.rmSync(target, { recursive: true, force: true });
      else for (const entry of fs.readdirSync(target)) fs.rmSync(path.join(target, entry), { recursive: true, force: true });
    } catch {
      /* left for the next try, which reuses or refuses it */
    }
    return { ok: false, problem: gitProblem(r.out, repo, r.missingGit) };
  }
  // The project's branch, when the repository has it and the clone did not start on it.
  const current = (await git(target, ["branch", "--show-current"])).out.trim();
  if (current !== repo.branch) {
    const has = await git(target, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${repo.branch}`]);
    if (has.code === 0) await git(target, ["checkout", repo.branch]);
  }
  onProgress({ phase: "cloning", percent: 100, message: "Cloned." });
  return { ok: true, path: path.resolve(target), reused: false };
}

export type SyncStatus = "up_to_date" | "updated" | "ahead" | "local_changes" | "conflict" | "other_branch" | "failed";
export interface SyncResult {
  status: SyncStatus;
  message: string;
  // Files both sides changed (conflict) or local edits in the way (local_changes).
  files: string[];
  behind: number;
  ahead: number;
}

const files = (out: string) => out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).slice(0, 50);

// Brings the checkout up to date with origin/<branch> when nothing can be overwritten:
// - fetch, then compare;
// - a conflict with commits on GitHub is found first (git merge-tree, which touches nothing) and only
//   reported: both sides' commits stay where they are;
// - otherwise a fast-forward, or a merge commit when both have new commits. git itself refuses to
//   merge over uncommitted local edits; that is reported too, and the edits stay.
export async function updateFromOrigin(git: GitSpawner, folder: string, branch: string, repo: { owner: string; name: string }): Promise<SyncResult> {
  const result = (status: SyncStatus, message: string, extra: Partial<SyncResult> = {}): SyncResult => ({ status, message, files: [], behind: 0, ahead: 0, ...extra });
  const current = (await git(folder, ["branch", "--show-current"])).out.trim();
  const fetch = await git(folder, ["fetch", "--quiet", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`], { timeoutMs: 5 * 60_000 });
  if (fetch.code !== 0) {
    if (/couldn't find remote ref/i.test(fetch.out)) return result("up_to_date", `GitHub has no ${branch} branch yet. The first push creates it.`);
    return result("failed", gitProblem(fetch.out, repo, fetch.missingGit).replace(/clone/g, "update").replace("Press Retry to try again.", "Try again later."));
  }
  if (current !== branch) return result("other_branch", `You are on ${current || "a detached HEAD"}, not ${branch}, so 0rqestra did not update it. Switch to ${branch} to work with the others.`);
  const counts = await git(folder, ["rev-list", "--left-right", "--count", `HEAD...origin/${branch}`]);
  const [ahead, behind] = counts.code === 0 ? counts.out.trim().split(/\s+/).map(Number) as [number, number] : [0, 0];
  if (!behind) return ahead ? result("ahead", `Up to date with origin/${branch}. You have ${ahead} commit${ahead === 1 ? "" : "s"} to push.`, { ahead }) : result("up_to_date", `Up to date with origin/${branch}.`);

  if (ahead) {
    const test = await git(folder, ["merge-tree", "--write-tree", "--name-only", "--no-messages", "HEAD", `origin/${branch}`]);
    if (test.code === 1) {
      const conflicted = files(test.out).slice(1);
      return result("conflict", `You and someone else changed the same file${conflicted.length === 1 ? "" : "s"} on ${branch}. Nothing was changed: your commits stay here and theirs stay on origin/${branch}. Merge them yourself (git merge origin/${branch}) and choose what to keep.`, { files: conflicted, ahead, behind });
    }
    if (test.code !== 0) {
      // An older git without merge-tree --write-tree: merge only into a clean folder, where an abort is safe.
      const status = await git(folder, ["status", "--porcelain"]);
      if (files(status.out).length) return result("local_changes", `origin/${branch} has ${behind} new commit${behind === 1 ? "" : "s"}, but you have uncommitted changes. Commit them, then update.`, { files: files(status.out).map((l) => l.slice(3)), ahead, behind });
    }
  }
  const merge = await git(folder, ahead ? ["merge", "--no-edit", `origin/${branch}`] : ["merge", "--ff-only", `origin/${branch}`], { timeoutMs: 5 * 60_000 });
  if (merge.code === 0) return result("updated", `Updated from origin/${branch}: ${behind} new commit${behind === 1 ? "" : "s"}.`, { ahead, behind: 0 });
  const blocked = /would be overwritten|untracked working tree files would be/i.test(merge.out);
  if (blocked) {
    const list = [...merge.out.matchAll(/^\s+(\S.*)$/gm)].map((m) => m[1]!.trim()).filter((f) => !/^(Please|Aborting|error)/.test(f));
    return result("local_changes", `origin/${branch} has ${behind} new commit${behind === 1 ? "" : "s"} that change files you are editing. Your edits were kept and nothing was updated. Commit or move them, then update.`, { files: list.slice(0, 50), ahead, behind });
  }
  if (/CONFLICT/.test(merge.out)) {
    // Only reached on an older git with a clean folder: undo the half-done merge, which loses nothing.
    await git(folder, ["merge", "--abort"]);
    const conflicted = [...merge.out.matchAll(/CONFLICT \([^)]*\): .*? in (.+)$/gm)].map((m) => m[1]!.trim());
    return result("conflict", `You and someone else changed the same file${conflicted.length === 1 ? "" : "s"} on ${branch}. Nothing was changed: your commits stay here and theirs stay on origin/${branch}.`, { files: conflicted, ahead, behind });
  }
  return result("failed", `Updating from origin/${branch} did not work: ${merge.out.trim().split(/\r?\n/).slice(-2).join(" ").slice(0, 300)}`, { ahead, behind });
}
