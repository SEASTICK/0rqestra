import fs from "node:fs";
import path from "node:path";
import { findBinary, killTree, spawnTool, type ToolBinary } from "../providers/process";
import { toolEnvironment } from "../providers/tool-env";

// Your own GitHub repositories, through GitHub's official command line tool `gh` (cli.github.com), which
// the user signs in to once (`gh auth login`, in the browser). 0rqestra never sees a password or a token:
// it never asks `gh` for one (no `gh auth token`) and does not store anything. `gh` also sets up git to
// use that sign-in, so the later push in Computer access works with it.
//
// What the window can ask for is narrow: the status, the list of repositories, and cloning one
// repository ("owner/name", checked) into a folder the user chose in the system's folder picker.

export interface RepoInfo {
  fullName: string;
  description: string;
  private: boolean;
  pushedAt: string | null;
  fork: boolean;
  archived: boolean;
}

export interface GithubStatus {
  installed: boolean;
  version: string | null;
  signedIn: boolean;
  account: string | null;
  problem: string | null;
  // What the user can run in a terminal themselves.
  commands: { install: string; signIn: string };
}

export type GhRun = (args: string[], options?: { cwd?: string; timeoutMs?: number; maxChars?: number }) => Promise<{ code: number | null; stdout: string; stderr: string; error: string | null }>;

export const NEW_REPO = /^[A-Za-z0-9_.-]{1,100}$/;
export const REPO_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\/[A-Za-z0-9_.-]{1,100}$/;
const MAX_REPOS = 500;
export const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

// "owner/name" from two checked parts, or an error the person can act on.
export function checkedRepo(owner: unknown, name: unknown): string {
  if (typeof owner !== "string" || !OWNER.test(owner)) throw new Error("Choose the account or organization.");
  if (typeof name !== "string" || !NEW_REPO.test(name) || /^\.+$/.test(name) || name.endsWith(".git")) throw new Error("A repository name uses letters, digits, - _ and . (at most 100).");
  return `${owner}/${name}`;
}

// gh's own environment: the app's, without what belongs to Electron and 0rqestra. A GH_TOKEN the user
// set themselves stays, since that is how they chose to sign in to gh.
export function ghEnv(source: NodeJS.ProcessEnv = toolEnvironment.env()): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(source)) if (v !== undefined && !/^(ELECTRON_|ORQESTRA_)/.test(k) && k !== "NODE_OPTIONS") env[k] = v;
  env.GH_PROMPT_DISABLED = "1";
  env.GH_NO_UPDATE_NOTIFIER = "1";
  env.NO_COLOR = "1";
  env.GIT_TERMINAL_PROMPT = "0";
  return env;
}

export function findGh(env: NodeJS.ProcessEnv = toolEnvironment.env(), platform: NodeJS.Platform = process.platform): ToolBinary | null {
  const found = findBinary("gh", env, platform);
  if (found) return found;
  // WinGet and the installer from cli.github.com put it here.
  if (platform === "win32") {
    for (const base of [env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, "Programs")]) {
      if (!base) continue;
      const file = path.join(base, "GitHub CLI", "gh.exe");
      if (fs.existsSync(file)) return { path: file, viaCmd: false, source: "native" };
    }
  }
  return null;
}

// Is this folder inside a folder that OneDrive (or a similar service) keeps in sync? A repository there is slow:
// node_modules and .git hold thousands of small files that all get uploaded.
export function isSyncedFolder(folder: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): boolean {
  const norm = (p: string) => path.resolve(p).toLowerCase();
  const target = norm(folder);
  if (platform === "win32") {
    for (const key of ["OneDrive", "OneDriveConsumer", "OneDriveCommercial"]) {
      const root = env[key];
      if (root && (target === norm(root) || target.startsWith(`${norm(root)}${path.sep}`))) return true;
    }
  }
  return /[\\/](onedrive|dropbox|google drive|icloud drive|box)([^\\/]*)([\\/]|$)/i.test(folder) || (platform === "darwin" && /[\\/]library[\\/]mobile documents[\\/]/i.test(folder));
}

export function installCommand(platform: NodeJS.Platform): string {
  return platform === "win32" ? "winget install --id GitHub.cli" : platform === "darwin" ? "brew install gh" : "See https://github.com/cli/cli#installation";
}

// What `gh api user/repos --jq` prints: one JSON object per line.
export function parseRepos(output: string): RepoInfo[] {
  const out: RepoInfo[] = [];
  for (const line of output.split("\n")) {
    const text = line.trim();
    if (!text.startsWith("{")) continue;
    try {
      const r = JSON.parse(text) as Record<string, unknown>;
      if (typeof r.full_name !== "string" || !REPO_NAME.test(r.full_name)) continue;
      out.push({
        fullName: r.full_name,
        description: typeof r.description === "string" ? r.description.slice(0, 200) : "",
        private: r.private === true,
        pushedAt: typeof r.pushed_at === "string" ? r.pushed_at : null,
        fork: r.fork === true,
        archived: r.archived === true,
      });
    } catch {
      /* not a repository line */
    }
  }
  return out.slice(0, MAX_REPOS);
}

export function parseAccount(output: string): string | null {
  const m = /Logged in to github\.com (?:account|as) (\S+)/i.exec(output);
  return m ? m[1]!.replace(/[^A-Za-z0-9_-]/g, "") || null : null;
}

export function realGhRun(find: () => ToolBinary | null = () => findGh(), env: () => NodeJS.ProcessEnv = () => ghEnv()): GhRun {
  return (args, options = {}) => new Promise((resolve) => {
    const bin = find();
    if (!bin) return resolve({ code: null, stdout: "", stderr: "", error: "gh is not installed" });
    let child;
    try {
      child = spawnTool({ bin, args, cwd: options.cwd, env: env() });
    } catch (error) {
      return resolve({ code: null, stdout: "", stderr: "", error: error instanceof Error ? error.message : String(error) });
    }
    const cap = options.maxChars ?? 4_000_000;
    let stdout = "";
    let stderr = "";
    let error: string | null = null;
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (d: string) => { if (stdout.length < cap) stdout += d; });
    child.stderr?.on("data", (d: string) => (stderr = (stderr + d).slice(-4000)));
    child.stdin?.end();
    const timer = setTimeout(() => { error = `timed out after ${Math.round((options.timeoutMs ?? 60_000) / 1000)} seconds`; killTree(child); }, options.timeoutMs ?? 60_000);
    child.on("error", (e) => (error = e.message));
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, stdout, stderr, error }); });
  });
}

// The release workflows in a checkout: .github/workflows files that can be started by hand
// (workflow_dispatch) and whose name says release or publish. Read from the files, no network.
// approves: the workflow takes approved_by_starter, so starting it from the app counts as the approval.
export interface ReleaseWorkflow { file: string; name: string; approves?: boolean }
export function releaseWorkflows(folder: string): ReleaseWorkflow[] {
  const dir = path.join(folder, ".github", "workflows");
  let files: string[];
  try {
    files = fs.readdirSync(dir).filter((f) => /^[A-Za-z0-9._-]+\.ya?ml$/.test(f));
  } catch {
    return [];
  }
  const out: ReleaseWorkflow[] = [];
  for (const file of files.slice(0, 50)) {
    let text: string;
    try {
      text = fs.readFileSync(path.join(dir, file), "utf8").slice(0, 200_000);
    } catch {
      continue;
    }
    if (!/^\s*workflow_dispatch\s*:/m.test(text)) continue;
    const name = /^name:\s*["']?(.+?)["']?\s*$/m.exec(text)?.[1]?.trim() || file;
    if (/release|publish/i.test(`${name} ${file}`)) out.push({ file, name: name.slice(0, 80), ...(/^\s*approved_by_starter\s*:/m.test(text) ? { approves: true } : {}) });
  }
  return out;
}

// The branch a checkout is on, from .git/HEAD (null when detached or not a plain checkout).
export function currentBranch(folder: string): string | null {
  try {
    const head = fs.readFileSync(path.join(folder, ".git", "HEAD"), "utf8").trim();
    const m = /^ref: refs\/heads\/([A-Za-z0-9._/-]{1,200})$/.exec(head);
    return m ? m[1]! : null;
  } catch {
    return null;
  }
}

export class GithubClient {
  private cache: { at: number; repos: RepoInfo[] } | null = null;

  constructor(private readonly run: GhRun = realGhRun(), private readonly platform: NodeJS.Platform = process.platform, private readonly now: () => number = Date.now) {}

  async status(): Promise<GithubStatus> {
    const commands = { install: installCommand(this.platform), signIn: "gh auth login" };
    const version = await this.run(["--version"], { timeoutMs: 15_000 });
    if (version.error || version.code !== 0) {
      const missing = !version.error || /not installed|ENOENT/i.test(version.error);
      return { installed: !missing, version: null, signedIn: false, account: null, commands, problem: missing ? "GitHub CLI (gh) is not installed." : `gh did not start (${version.error ?? `exit ${version.code}`}).` };
    }
    const v = /gh version (\S+)/.exec(version.stdout)?.[1] ?? null;
    const auth = await this.run(["auth", "status", "--hostname", "github.com"], { timeoutMs: 20_000 });
    const text = `${auth.stdout}\n${auth.stderr}`;
    const signedIn = auth.code === 0;
    return { installed: true, version: v, signedIn, account: signedIn ? parseAccount(text) : null, commands, problem: signedIn ? null : "Not signed in to GitHub." };
  }

  // Every repository the account can see (own, shared with it, and its organisations'), newest push first.
  async repos(refresh = false): Promise<RepoInfo[]> {
    if (!refresh && this.cache && this.now() - this.cache.at < 120_000) return this.cache.repos;
    const r = await this.run([
      "api", "--paginate", "user/repos?per_page=100&sort=pushed&affiliation=owner,collaborator,organization_member",
      "--jq", ".[] | {full_name, description, private, pushed_at, fork, archived}",
    ], { timeoutMs: 90_000 });
    const repos = parseRepos(r.stdout);
    if (r.code !== 0 && !repos.length) {
      const why = `${r.stderr} ${r.error ?? ""}`;
      throw new Error(/auth|login|401|token/i.test(why) ? "Not signed in to GitHub. Sign in, then try again." : `GitHub did not answer: ${why.trim().slice(0, 200) || `exit ${r.code}`}`);
    }
    this.cache = { at: this.now(), repos };
    return repos;
  }

  forget(): void {
    this.cache = null;
  }

  // Clones "owner/name" into <parent>/<name>. A folder that already holds a clone of the same repository is
  // used as it is; any other existing folder is refused.
  // Starts a release workflow on GitHub from the checkout's current branch (the user's click), and returns
  // the run's page when GitHub lists it.
  async runRelease(folder: string, file: unknown): Promise<{ name: string; branch: string; url: string | null }> {
    const wf = releaseWorkflows(folder).find((w) => w.file === file);
    if (!wf) throw new Error("That release workflow is not in this project.");
    const branch = currentBranch(folder);
    if (!branch) throw new Error("The folder is not on a branch, so there is nothing to publish from.");
    // The person confirmed in the app: that is the approval too. It is always offered, because the workflow
    // GitHub runs is the one on the branch there, not this checkout's copy (which may be older); a workflow
    // that does not take the input refuses it, and then it is started without.
    let r = await this.run(["workflow", "run", wf.file, "--ref", branch, "-f", "approved_by_starter=true"], { cwd: folder, timeoutMs: 60_000 });
    if (r.code !== 0 && /unexpected input|approved_by_starter|422/i.test(`${r.stderr} ${r.error ?? ""}`)) {
      r = await this.run(["workflow", "run", wf.file, "--ref", branch], { cwd: folder, timeoutMs: 60_000 });
    }
    if (r.code !== 0) {
      const why = `${r.stderr} ${r.error ?? ""}`.trim();
      throw new Error(/not logged|auth login|authentication/i.test(why) ? "GitHub CLI is not signed in. Sign in with gh auth login first." : /not installed/i.test(why) ? "GitHub CLI (gh) is not installed." : `GitHub did not start the release: ${why.slice(0, 300) || `exit ${r.code}`}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 3000));
    const list = await this.run(["run", "list", "--workflow", wf.file, "--branch", branch, "--limit", "1", "--json", "url", "--jq", ".[0].url"], { cwd: folder, timeoutMs: 30_000 });
    const url = list.code === 0 && /^https:\/\/github\.com\/[^\s]+$/.test(list.stdout.trim()) ? list.stdout.trim() : null;
    return { name: wf.name, branch, url };
  }

  // A new repository on the signed-in account, always private, with a README so it has a first commit for the team's
  // work branches. Only on the person's click in the app (the card in the chat); agents cannot reach this.
  async createRepo(name: unknown, description: unknown): Promise<{ fullName: string; url: string }> {
    if (typeof name !== "string" || !NEW_REPO.test(name) || /^\.+$/.test(name)) throw new Error("A repository name uses letters, digits, - _ and . (at most 100).");
    const desc = typeof description === "string" ? description.replace(/[\r\n\0]+/g, " ").trim().slice(0, 300) : "";
    const r = await this.run(["repo", "create", name, "--private", "--add-readme", ...(desc ? ["--description", desc] : [])], { timeoutMs: 90_000 });
    const m = /https:\/\/github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9_.-]+)/.exec(r.stdout);
    if (r.code !== 0 || !m) {
      const why = `${r.stderr} ${r.error ?? ""}`.trim();
      throw new Error(/already exists/i.test(why) ? `You already have a repository called ${name}. Choose another name.` : /not logged|auth login|authentication/i.test(why) ? "GitHub CLI is not signed in. Sign in, then try again." : `GitHub did not create the repository: ${why.slice(0, 300) || `exit ${r.code}`}`);
    }
    this.forget();
    return { fullName: `${m[1]}/${m[2]}`, url: m[0] };
  }

  // New project wizard: the signed-in account and its organisations, for "create a repository under …".
  async owners(): Promise<{ login: string; kind: "user" | "org" }[]> {
    const me = await this.run(["api", "user", "--jq", ".login"], { timeoutMs: 30_000 });
    const login = me.stdout.trim();
    if (me.code !== 0 || !OWNER.test(login)) {
      const why = `${me.stderr} ${me.error ?? ""}`;
      throw new Error(/auth|login|401|token/i.test(why) ? "Not signed in to GitHub. Sign in, then try again." : `GitHub did not answer: ${why.trim().slice(0, 200) || `exit ${me.code}`}`);
    }
    const orgs = await this.run(["api", "--paginate", "user/orgs?per_page=100", "--jq", ".[].login"], { timeoutMs: 60_000 });
    const names = orgs.code === 0 ? orgs.stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => OWNER.test(l)) : [];
    return [{ login, kind: "user" as const }, ...[...new Set(names)].filter((n) => n !== login).slice(0, 200).map((n) => ({ login: n, kind: "org" as const }))];
  }

  // Is owner/name free on GitHub? (404 from the API: free; found: taken.)
  async nameFree(owner: unknown, name: unknown): Promise<boolean> {
    const full = checkedRepo(owner, name);
    const r = await this.run(["api", `repos/${full}`, "--jq", ".full_name"], { timeoutMs: 30_000 });
    if (r.code === 0) return false;
    if (/404|Not Found/i.test(`${r.stderr} ${r.stdout}`)) return true;
    const why = `${r.stderr} ${r.error ?? ""}`.trim();
    throw new Error(/auth|login|401|token/i.test(why) ? "Not signed in to GitHub. Sign in, then try again." : `GitHub did not answer: ${why.slice(0, 200) || `exit ${r.code}`}`);
  }

  // An empty repository under the account or one of its organisations, private or public as the person chose
  // (there is no default). Only after the wizard's summary showed exactly this and the person pressed Create.
  async createEmpty(owner: unknown, name: unknown, visibility: unknown, description: unknown): Promise<{ fullName: string; url: string }> {
    const full = checkedRepo(owner, name);
    if (visibility !== "private" && visibility !== "public") throw new Error("Choose Private or Public.");
    const desc = typeof description === "string" ? description.replace(/[\r\n\0]+/g, " ").trim().slice(0, 300) : "";
    const r = await this.run(["repo", "create", full, visibility === "private" ? "--private" : "--public", ...(desc ? ["--description", desc] : [])], { timeoutMs: 90_000 });
    const m = /https:\/\/github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9_.-]+)/.exec(r.stdout);
    if (r.code !== 0 || !m) {
      const why = `${r.stderr} ${r.error ?? ""}`.trim();
      throw new Error(/already exists/i.test(why) ? `${full} already exists. Choose another name.` : /not logged|auth login|authentication/i.test(why) ? "GitHub CLI is not signed in. Sign in, then try again." : `GitHub did not create the repository: ${why.slice(0, 300) || `exit ${r.code}`}`);
    }
    this.forget();
    return { fullName: `${m[1]}/${m[2]}`, url: m[0] };
  }

  async clone(fullName: unknown, parent: string): Promise<{ path: string; reused: boolean }> {
    if (typeof fullName !== "string" || !REPO_NAME.test(fullName)) throw new Error("Choose a repository from the list.");
    if (typeof parent !== "string" || !path.isAbsolute(parent) || !fs.existsSync(parent) || !fs.statSync(parent).isDirectory()) throw new Error("Choose a folder to put the repository in.");
    const name = fullName.split("/")[1]!;
    if (name === "." || name === "..") throw new Error("Choose a repository from the list.");
    const dest = path.join(parent, name);
    if (fs.existsSync(dest)) {
      if (!fs.statSync(dest).isDirectory()) throw new Error(`${dest} is a file, not a folder.`);
      if (fs.readdirSync(dest).length === 0) {
        /* an empty folder: clone into it */
      } else {
        const origin = await this.run(["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"], { cwd: dest, timeoutMs: 30_000 });
        if (origin.code === 0 && origin.stdout.trim().toLowerCase() === fullName.toLowerCase()) return { path: dest, reused: true };
        throw new Error(`The folder ${dest} already exists and is not a clone of ${fullName}. Choose another folder.`);
      }
    }
    const r = await this.run(["repo", "clone", fullName, dest], { timeoutMs: 15 * 60_000 });
    if (r.code !== 0) {
      fs.rmSync(dest, { recursive: true, force: true });
      const why = `${r.stderr} ${r.error ?? ""}`.trim();
      throw new Error(/git.*(not found|not recognized|ENOENT)|command not found/i.test(why) ? "git is not installed on this computer, so the repository could not be cloned." : `Cloning failed: ${why.slice(0, 300) || `exit ${r.code}`}`);
    }
    return { path: dest, reused: false };
  }
}
