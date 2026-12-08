import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { builtinExclusion } from "../workspace/sync-policy";
import { ghEnv, type GhRun } from "./github";

// The GitHub broker (docs/github-agents-plan.md). Agents never hold a GitHub credential and never run git or gh
// themselves: the app does their git work here, with the person's own git and gh sign-in, after checking each step
// against the project's autonomy level and the rules below. Every step is typed (no shell strings) and logged.
//
// Levels (Philip, 7 December 2026: level 1 by default in both apps; level 2 only for a repository the person approved):
//   0 Off            nothing is written to the repository.
//   1 Ask first      the work is committed on a work branch; pushing it and opening a pull request wait for the person.
//   2 Pull requests  the work is committed, pushed to its work branch and a pull request is opened; the person merges.
// Not in the broker at all: merge, release, deleting branches, force push, history rewrites, settings, secrets,
// collaborators, approving anything. Those stay with a person on github.com.
//
// The work happens in a separate git worktree (a second checkout of the same repository, in the app's folder), so the
// person's own checkout, its branch and any change they have not committed are never touched.

export type AutonomyLevel = 0 | 1 | 2;
export const DEFAULT_LEVEL: AutonomyLevel = 1;
export const MAX_FILES = 200;
export const MAX_BYTES = 5 * 1024 * 1024;

export interface RepoLink { owner: string; name: string; path: string }

export type GitRun = (args: string[], options?: { cwd?: string; timeoutMs?: number }) => Promise<{ code: number | null; stdout: string; stderr: string; error: string | null; truncated?: boolean }>;

export interface BrokerLogEntry {
  at: number;
  projectId: string;
  runId: string;
  action: "branch" | "commit" | "push" | "open_pr" | "read_checks";
  decision: "done" | "refused" | "needs_approval";
  detail: string;
  branch?: string;
  commit?: string;
  url?: string;
}

export type BrokerResult =
  | { ok: true; detail: string; branch?: string; commit?: string; url?: string }
  | { ok: false; refused: string }
  | { ok: false; needsApproval: string };

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const NAME = /^[A-Za-z0-9_.-]{1,100}$/;
const RUN_ID = /^[A-Za-z0-9_-]{1,80}$/;

// "https://github.com/o/n(.git)", "git@github.com:o/n(.git)", "ssh://git@github.com/o/n(.git)" → "o/n" (lower case).
export function repoOfRemote(url: string): string | null {
  const m = /^(?:https:\/\/(?:[^@/\s]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(url.trim());
  return m ? `${m[1]}/${m[2]}`.toLowerCase() : null;
}

export function workBranch(runId: string, slug: string): string | null {
  if (!RUN_ID.test(runId)) return null;
  const s = slug.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "work";
  return `orqestra/${runId}/${s}`;
}

export const isWorkBranch = (branch: string, runId: string) => branch.startsWith(`orqestra/${runId}/`) && /^[A-Za-z0-9/_.-]{1,160}$/.test(branch) && !branch.includes("..");

// Known secret formats in the lines a commit adds. The name of the file is reported, never the value.
const SECRET_PATTERNS: [string, RegExp][] = [
  ["a private key", /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY( BLOCK)?-----/],
  ["a GitHub token", /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b|\bgithub_pat_[A-Za-z0-9_]{40,}\b/],
  ["an AWS access key", /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
  ["an Anthropic or OpenAI key", /\bsk-(?:ant-)?[A-Za-z0-9_-]{20,}\b/],
  ["a Google API key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["a Slack token", /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/],
  ["a Stripe key", /\b(?:sk|rk)_live_[A-Za-z0-9]{20,}\b/],
  ["a Supabase service key or JWT", /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\b/],
];

// What a staged diff (git diff --cached -U0) adds that looks like a secret: [file, kind] pairs.
export function secretsInDiff(diff: string): { file: string; kind: string }[] {
  const hits: { file: string; kind: string }[] = [];
  let file = "";
  for (const line of diff.split("\n")) {
    const f = /^\+\+\+ b\/(.+)$/.exec(line);
    if (f) { file = f[1]!; continue; }
    if (!line.startsWith("+") || line.startsWith("+++")) continue;
    for (const [kind, re] of SECRET_PATTERNS) {
      if (re.test(line) && !hits.some((h) => h.file === file && h.kind === kind)) hits.push({ file, kind });
    }
  }
  return hits;
}

// Every secret in a file's whole content, read as bytes: UTF-8/Latin-1 text and binary files alike, and UTF-16 text
// (a key saved by a Windows editor). Compressed files cannot be read this way, so refusedPath turns them away.
export function secretsInContent(file: string, data: Buffer): { file: string; kind: string }[] {
  const views = [data.toString("latin1")];
  if (data.length > 1 && data.subarray(0, 4096).filter((b) => b === 0).length > 8) views.push(data.toString("utf16le"), data.subarray(1).toString("utf16le"));
  const hits: { file: string; kind: string }[] = [];
  for (const [kind, re] of SECRET_PATTERNS) if (views.some((v) => re.test(v))) hits.push({ file, kind });
  return hits;
}

const ARCHIVE = /\.(zip|gz|tgz|bz2|xz|zst|7z|rar|tar|jar|war|apk|whl|nupkg|docx|xlsx|pptx|odt)$/i;

// A file an agent may never commit: credentials by name (.env, keys), workflows (they run with the repository's
// secrets), and anything outside a plain relative path.
export function refusedPath(rel: string): string | null {
  const p = rel.replace(/\\/g, "/");
  if (!p || p.startsWith("/") || /^[A-Za-z]:/.test(p) || p.split("/").some((s) => s === ".." || s === "." || s === "") || p.includes("\0")) return `${rel} is not a plain path inside the project.`;
  if (/^\.git(\/|$)/.test(p) || p.split("/").includes(".git")) return `${rel} is inside .git.`;
  if (/^\.github\/workflows\//i.test(p)) return `${rel} is a GitHub workflow; workflows run with the repository's secrets, so only a person changes them.`;
  if (builtinExclusion(p) === "secret") return `${rel} looks like a credentials file, so it is never committed.`;
  if (ARCHIVE.test(p)) return `${rel} is a compressed file; its contents cannot be checked for secrets, so it is not committed.`;
  return null;
}

export function realGitRun(env: () => NodeJS.ProcessEnv = () => ghEnv()): GitRun {
  return (args, options = {}) => new Promise((resolve) => {
    let child;
    try {
      child = spawn("git", args, { cwd: options.cwd, env: env(), stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    } catch (error) {
      return resolve({ code: null, stdout: "", stderr: "", error: (error as Error).message });
    }
    let stdout = "";
    let stderr = "";
    let error: string | null = null;
    let truncated = false;
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d: string) => { if (stdout.length < 8_000_000) stdout += d; else truncated = true; });
    child.stderr.on("data", (d: string) => (stderr = (stderr + d).slice(-4000)));
    const timer = setTimeout(() => { error = "timed out"; child.kill("SIGKILL"); }, options.timeoutMs ?? 120_000);
    child.on("error", (e) => (error = e.message));
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, stdout, stderr, error, truncated }); });
  });
}

// The level per project, and which repository the person approved for level 2. Kept on this computer.
export interface AutonomySetting { level: AutonomyLevel; approvedRepo: string | null }
export class AutonomyStore {
  private data: Record<string, AutonomySetting> = {};
  constructor(private readonly file: string | null) {
    if (!file) return;
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, AutonomySetting>;
      for (const [k, v] of Object.entries(raw)) {
        if (!RUN_ID.test(k) || !v || typeof v !== "object") continue;
        const level = v.level === 0 || v.level === 2 ? v.level : 1;
        const approvedRepo = typeof v.approvedRepo === "string" && /^[a-z0-9-]+\/[a-z0-9_.-]+$/.test(v.approvedRepo) ? v.approvedRepo : null;
        this.data[k] = { level, approvedRepo };
      }
    } catch { /* none yet */ }
  }

  get(projectId: string): AutonomySetting {
    return this.data[projectId] ?? { level: DEFAULT_LEVEL, approvedRepo: null };
  }

  // Level 2 needs the person's approval of this very repository (the confirm in Settings → GitHub).
  set(projectId: string, level: unknown, repo: string | null, approved: boolean): AutonomySetting {
    if (!RUN_ID.test(projectId)) throw new Error("Invalid project id.");
    if (level !== 0 && level !== 1 && level !== 2) throw new Error("Choose level 0, 1 or 2.");
    const key = repo ? repo.toLowerCase() : null;
    if (level === 2 && (!key || !approved)) throw new Error("Level 2 needs your approval of the linked repository.");
    this.data[projectId] = { level, approvedRepo: level === 2 ? key : null };
    this.save();
    return this.data[projectId]!;
  }

  // The level that applies to a repository: 2 only for the approved one, else at most 1.
  effective(projectId: string, repo: string): AutonomyLevel {
    const s = this.get(projectId);
    if (s.level === 2) return s.approvedRepo === repo.toLowerCase() ? 2 : 1;
    return s.level;
  }

  private save(): void {
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }
}

export interface BrokerOptions {
  git: GitRun;
  gh: GhRun;
  autonomy: AutonomyStore;
  // Where the work trees live (the app's folder, never the person's checkout).
  worktrees: string;
  log?: (entry: BrokerLogEntry) => void;
  // "owner/name" for a remote URL. Tests map their local bare repository; the app uses repoOfRemote.
  remoteRepo?: (url: string) => string | null;
  // The git transports a push may use (protocol.allow). The app: https and ssh. Tests add file.
  transports?: string[];
}

interface RunState { projectId: string; link: RepoLink; branch: string; tree: string; approved: boolean; pushed: boolean; pr: string | null }

// No hooks run for the broker's commits and pushes: an agent could have written one into the repository.
const EMPTY_HOOKS = process.platform === "win32" ? "NUL" : "/dev/null";

const secretRefusal = (hits: { file: string; kind: string }[]) => `Not committed: ${hits.map((h) => `${h.file} contains what looks like ${h.kind}`).join("; ")}. Remove it and keep secrets out of the repository.`;

// A link (or a file) anywhere between the work tree and the destination, or the destination itself being a link:
// writing there could land outside the repository. Checked before the folders are made and again right before the copy.
export function linkInTheWay(tree: string, rel: string): string | null {
  const parts = rel.replace(/\\/g, "/").split("/");
  let at = tree;
  let existing = tree;
  for (let i = 0; i < parts.length; i++) {
    at = path.join(at, parts[i]!);
    let st: fs.Stats;
    try { st = fs.lstatSync(at); } catch { break; }
    existing = at;
    if (st.isSymbolicLink()) return `${parts.slice(0, i + 1).join("/")} is a link in the repository; nothing is written through it.`;
    if (i < parts.length - 1 && !st.isDirectory()) return `${parts.slice(0, i + 1).join("/")} is a file, not a folder.`;
    if (i === parts.length - 1 && !st.isFile()) return `${rel} is not a plain file in the repository.`;
  }
  const real = fs.realpathSync(existing);
  if (real !== tree && !real.startsWith(tree + path.sep)) return `${rel} would land outside the repository.`;
  return null;
}

export class GithubBroker {
  private runs = new Map<string, RunState>();
  constructor(private readonly o: BrokerOptions) {}

  private note(state: { projectId: string; runId: string }, action: BrokerLogEntry["action"], result: BrokerResult): BrokerResult {
    const entry: BrokerLogEntry = { at: Date.now(), projectId: state.projectId, runId: state.runId, action, decision: result.ok ? "done" : "refused" in result ? "refused" : "needs_approval", detail: result.ok ? result.detail : "refused" in result ? result.refused : result.needsApproval, ...(result.ok && result.branch ? { branch: result.branch } : {}), ...(result.ok && result.commit ? { commit: result.commit } : {}), ...(result.ok && result.url ? { url: result.url } : {}) };
    try { this.o.log?.(entry); } catch { /* the log never stops the work */ }
    return result;
  }

  // The linked repository, checked against where origin fetches from AND every address it pushes to, as git resolves
  // them (pushurl, url.*.insteadOf and pushInsteadOf included). Run again right before each push.
  private async checkLink(link: RepoLink, cwd = link.path): Promise<string | null> {
    if (!OWNER.test(link.owner) || !NAME.test(link.name)) return "The linked repository's name is not valid.";
    if (!path.isAbsolute(link.path) || !fs.existsSync(link.path)) return "The linked repository is not cloned on this computer.";
    if (fs.lstatSync(link.path).isSymbolicLink()) return "The linked folder is a link; the broker does not follow it.";
    const want = `${link.owner}/${link.name}`.toLowerCase();
    const of = this.o.remoteRepo ?? repoOfRemote;
    const fetch = await this.o.git(["remote", "get-url", "--all", "origin"], { cwd, timeoutMs: 15_000 });
    const push = await this.o.git(["remote", "get-url", "--push", "--all", "origin"], { cwd, timeoutMs: 15_000 });
    const urls = (r: { code: number | null; stdout: string }) => (r.code === 0 ? r.stdout.split("\n").map((u) => u.trim()).filter(Boolean) : []);
    const fetchUrls = urls(fetch);
    const pushUrls = urls(push);
    if (!fetchUrls.length || fetchUrls.some((u) => of(u) !== want)) return `The folder's origin is not ${link.owner}/${link.name}, so nothing is written there.`;
    if (!pushUrls.length || pushUrls.some((u) => of(u) !== want)) return `The folder pushes somewhere other than ${link.owner}/${link.name}, so nothing is pushed.`;
    return null;
  }

  // Starts the run's work branch in its own worktree, from the checkout's current commit.
  async branch(projectId: string, runId: string, link: RepoLink, slug: string): Promise<BrokerResult> {
    const ctx = { projectId, runId };
    const level = this.o.autonomy.effective(projectId, `${link.owner}/${link.name}`);
    if (level === 0) return this.note(ctx, "branch", { ok: false, refused: "GitHub is off for this project (level 0)." });
    const problem = await this.checkLink(link);
    if (problem) return this.note(ctx, "branch", { ok: false, refused: problem });
    const branch = workBranch(runId, slug);
    if (!branch) return this.note(ctx, "branch", { ok: false, refused: "The run id is not valid for a branch name." });
    const existing = this.runs.get(runId);
    if (existing) return { ok: true, detail: `Work branch ${existing.branch}`, branch: existing.branch };
    const tree = path.join(this.o.worktrees, `${runId}-${crypto.randomBytes(3).toString("hex")}`);
    fs.mkdirSync(this.o.worktrees, { recursive: true });
    const r = await this.o.git(["worktree", "add", "-b", branch, tree, "HEAD"], { cwd: link.path, timeoutMs: 120_000 });
    if (r.code !== 0) return this.note(ctx, "branch", { ok: false, refused: `git could not make the work branch: ${(r.stderr || r.error || "").trim().slice(0, 300)}` });
    this.runs.set(runId, { projectId, link, branch, tree, approved: false, pushed: false, pr: null });
    return this.note(ctx, "branch", { ok: true, detail: `Work branch ${branch}`, branch });
  }

  // Copies the given files (relative paths, read from `from`) into the work tree and commits exactly them.
  async commit(runId: string, from: string, paths: string[], message: string): Promise<BrokerResult> {
    const s = this.runs.get(runId);
    if (!s) return { ok: false, refused: "The run has no work branch." };
    const ctx = { projectId: s.projectId, runId };
    const files = [...new Set(paths.map((p) => p.replace(/\\/g, "/")))];
    if (!files.length) return this.note(ctx, "commit", { ok: false, refused: "There are no files to commit." });
    if (files.length > MAX_FILES) return this.note(ctx, "commit", { ok: false, refused: `${files.length} files is more than the ${MAX_FILES} a commit may hold.` });
    let bytes = 0;
    for (const rel of files) {
      const why = refusedPath(rel);
      if (why) return this.note(ctx, "commit", { ok: false, refused: why });
      const src = path.join(from, rel);
      const real = fs.existsSync(src) ? fs.realpathSync(src) : null;
      if (!real || !fs.lstatSync(src).isFile() || !real.startsWith(fs.realpathSync(from) + path.sep)) return this.note(ctx, "commit", { ok: false, refused: `${rel} is not a file in the run's folder.` });
      bytes += fs.statSync(src).size;
    }
    if (bytes > MAX_BYTES) return this.note(ctx, "commit", { ok: false, refused: `The files are ${(bytes / 1024 / 1024).toFixed(1)} MB, more than the 5 MB a commit may hold.` });
    // The secret scan reads the files themselves (every byte, binary included), before anything reaches the tree.
    const found: { file: string; kind: string }[] = [];
    for (const rel of files) {
      let data: Buffer;
      try { data = fs.readFileSync(path.join(from, rel)); } catch { return this.note(ctx, "commit", { ok: false, refused: `${rel} could not be read for the secret check, so nothing was committed.` }); }
      found.push(...secretsInContent(rel, data));
    }
    if (found.length) return this.note(ctx, "commit", { ok: false, refused: secretRefusal(found) });
    const tree = fs.realpathSync(s.tree);
    for (const rel of files) {
      const why = linkInTheWay(tree, rel);
      if (why) return this.note(ctx, "commit", { ok: false, refused: why });
    }
    for (const rel of files) {
      const dest = path.join(tree, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const why = linkInTheWay(tree, rel);
      if (why) return this.note(ctx, "commit", { ok: false, refused: why });
      fs.copyFileSync(path.join(from, rel), dest);
    }
    const unstage = () => this.o.git(["reset", "-q", "--", ...files], { cwd: s.tree });
    const add = await this.o.git(["add", "--", ...files], { cwd: s.tree });
    if (add.code !== 0) return this.note(ctx, "commit", { ok: false, refused: `git could not stage the files: ${(add.stderr || add.error || "").trim().slice(0, 300)}` });
    // Second scan: what git staged, as text (--text includes binary files). A failed or cut-off scan stops the commit.
    const diff = await this.o.git(["diff", "--cached", "--text", "-U0", "--no-color", "--no-ext-diff", "--no-textconv", "--", ...files], { cwd: s.tree, timeoutMs: 120_000 });
    if (diff.code !== 0 || diff.error || diff.truncated) {
      await unstage();
      return this.note(ctx, "commit", { ok: false, refused: "The secret check could not read everything that would be committed, so nothing was committed." });
    }
    const secrets = secretsInDiff(diff.stdout);
    if (secrets.length) {
      await unstage();
      return this.note(ctx, "commit", { ok: false, refused: secretRefusal(secrets) });
    }
    const staged = await this.o.git(["diff", "--cached", "--name-only", "-z"], { cwd: s.tree });
    if (staged.code !== 0) { await unstage(); return this.note(ctx, "commit", { ok: false, refused: "git could not list what is staged, so nothing was committed." }); }
    const stagedFiles = staged.stdout.split("\0").filter(Boolean);
    if (stagedFiles.some((f) => !files.includes(f))) { await unstage(); return this.note(ctx, "commit", { ok: false, refused: "Something other than the run's files was staged, so nothing was committed." }); }
    if (!stagedFiles.length) return this.note(ctx, "commit", { ok: true, detail: "Nothing changed; no commit was needed.", branch: s.branch });
    const msg = message.replace(/[\0\r]/g, "").trim().slice(0, 2000) || "Work by the Orqestra team";
    const c = await this.o.git(["-c", "core.hooksPath=" + EMPTY_HOOKS, "commit", "-q", "--no-verify", "-m", msg, "--", ...files], { cwd: s.tree });
    if (c.code !== 0) return this.note(ctx, "commit", { ok: false, refused: `git did not commit: ${(c.stderr || c.error || "").trim().slice(0, 300)}` });
    const head = await this.o.git(["rev-parse", "HEAD"], { cwd: s.tree });
    return this.note(ctx, "commit", { ok: true, detail: `Committed ${files.length} file${files.length === 1 ? "" : "s"} on ${s.branch}`, branch: s.branch, commit: head.stdout.trim().slice(0, 40) });
  }

  // The person's approval at level 1, once per run (the card in the chat).
  approve(runId: string): boolean {
    const s = this.runs.get(runId);
    if (!s) return false;
    s.approved = true;
    return true;
  }

  private allowedToPublish(s: RunState): BrokerResult | null {
    const level = this.o.autonomy.effective(s.projectId, `${s.link.owner}/${s.link.name}`);
    if (level === 0) return { ok: false, refused: "GitHub is off for this project (level 0)." };
    if (level === 1 && !s.approved) return { ok: false, needsApproval: `Push ${s.branch} to ${s.link.owner}/${s.link.name} and open a pull request?` };
    return null;
  }

  async push(runId: string): Promise<BrokerResult> {
    const s = this.runs.get(runId);
    if (!s) return { ok: false, refused: "The run has no work branch." };
    const ctx = { projectId: s.projectId, runId };
    const gate = this.allowedToPublish(s);
    if (gate) return this.note(ctx, "push", gate);
    if (!isWorkBranch(s.branch, runId)) return this.note(ctx, "push", { ok: false, refused: "Only the run's own work branch is pushed." });
    // The destination is checked again now: the folder's settings may have changed since the branch was made.
    const problem = await this.checkLink(s.link, s.tree);
    if (problem) return this.note(ctx, "push", { ok: false, refused: problem });
    const allow = (this.o.transports ?? ["https", "ssh"]).flatMap((t) => ["-c", `protocol.${t}.allow=always`]);
    const r = await this.o.git(["-c", "protocol.allow=never", ...allow, "-c", "core.hooksPath=" + EMPTY_HOOKS, "push", "--no-verify", "--porcelain", "origin", `refs/heads/${s.branch}:refs/heads/${s.branch}`], { cwd: s.tree, timeoutMs: 300_000 });
    if (r.code !== 0) return this.note(ctx, "push", { ok: false, refused: `GitHub did not take the push: ${(r.stderr || r.error || "").trim().slice(0, 300)}` });
    s.pushed = true;
    return this.note(ctx, "push", { ok: true, detail: `Pushed ${s.branch}`, branch: s.branch });
  }

  async openPr(runId: string, title: string, body: string): Promise<BrokerResult> {
    const s = this.runs.get(runId);
    if (!s) return { ok: false, refused: "The run has no work branch." };
    const ctx = { projectId: s.projectId, runId };
    const gate = this.allowedToPublish(s);
    if (gate) return this.note(ctx, "open_pr", gate);
    if (!s.pushed) return this.note(ctx, "open_pr", { ok: false, refused: "The work branch is not pushed yet." });
    if (s.pr) return { ok: true, detail: "The pull request is open.", url: s.pr, branch: s.branch };
    const repo = `${s.link.owner}/${s.link.name}`;
    const base = await this.o.gh(["repo", "view", repo, "--json", "defaultBranchRef", "--jq", ".defaultBranchRef.name"], { timeoutMs: 30_000 });
    const target = base.stdout.trim();
    if (base.code !== 0 || !/^[A-Za-z0-9._/-]{1,200}$/.test(target)) return this.note(ctx, "open_pr", { ok: false, refused: "GitHub did not say which branch is the default, so no pull request was opened." });
    const file = path.join(os.tmpdir(), `orq-pr-${crypto.randomBytes(6).toString("hex")}.md`);
    fs.writeFileSync(file, body.slice(0, 60_000));
    try {
      const r = await this.o.gh(["pr", "create", "--repo", repo, "--head", s.branch, "--base", target, "--title", title.replace(/[\r\n]+/g, " ").slice(0, 200) || "Work by the Orqestra team", "--body-file", file], { timeoutMs: 60_000 });
      const url = /https:\/\/github\.com\/[^\s]+\/pull\/\d+/.exec(r.stdout)?.[0] ?? null;
      if (r.code !== 0 || !url) return this.note(ctx, "open_pr", { ok: false, refused: `GitHub did not open the pull request: ${(r.stderr || r.error || "").trim().slice(0, 300)}` });
      s.pr = url;
      return this.note(ctx, "open_pr", { ok: true, detail: `Opened a pull request into ${target}`, url, branch: s.branch });
    } finally {
      fs.rmSync(file, { force: true });
    }
  }

  // Removes the run's worktree (the branch and its commits stay in the repository).
  async finish(runId: string): Promise<void> {
    const s = this.runs.get(runId);
    if (!s) return;
    this.runs.delete(runId);
    await this.o.git(["worktree", "remove", "--force", s.tree], { cwd: s.link.path });
  }

  state(runId: string): { projectId: string; branch: string; approved: boolean; pushed: boolean; pr: string | null } | null {
    const s = this.runs.get(runId);
    return s ? { projectId: s.projectId, branch: s.branch, approved: s.approved, pushed: s.pushed, pr: s.pr } : null;
  }
}
