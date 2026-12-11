import fs from "node:fs";
import path from "node:path";
import { repoOfRemote, type GitRun } from "./broker";

// The repository step of the New project wizard, in the project's folder: is it already a git checkout (and
// of which GitHub repository), start version history there (git init), and the first commit and push to a
// repository just created. Fixed git commands only; GitHub access stays with gh (gh sets git up to use its
// sign-in), and nothing here reads or stores a token.

export interface CheckoutInfo { isRepo: boolean; remote: string | null; fullName: string | null }

const why = (r: { stderr: string; error: string | null; code: number | null }) => `${r.stderr} ${r.error ?? ""}`.trim().slice(0, 300) || `exit ${r.code}`;

// The remote as it can be shown: an https address without a user or password in it.
export function shownRemote(url: string): string {
  return url.trim().replace(/^(https?:\/\/)[^@/\s]+@/i, "$1");
}

export async function detectCheckout(git: GitRun, folder: string): Promise<CheckoutInfo> {
  if (!fs.existsSync(path.join(folder, ".git"))) return { isRepo: false, remote: null, fullName: null };
  const r = await git(["remote", "get-url", "origin"], { cwd: folder, timeoutMs: 15_000 });
  const remote = r.code === 0 && r.stdout.trim() ? shownRemote(r.stdout) : null;
  return { isRepo: true, remote, fullName: remote ? repoOfRemote(remote) : null };
}

// "Local git only": version history in the folder, nothing on GitHub. A folder that already is a checkout is left as it is.
export async function initRepo(git: GitRun, folder: string): Promise<{ created: boolean }> {
  fs.mkdirSync(folder, { recursive: true });
  if (fs.existsSync(path.join(folder, ".git"))) return { created: false };
  const r = await git(["init", "-b", "main"], { cwd: folder, timeoutMs: 30_000 });
  if (r.code !== 0) {
    // git before 2.28 has no -b.
    const again = await git(["init"], { cwd: folder, timeoutMs: 30_000 });
    if (again.code !== 0) throw new Error(/not found|ENOENT|not recognized/i.test(why(again)) ? "git is not installed on this computer." : `git init failed: ${why(again)}`);
  }
  return { created: true };
}

// Connects the folder to the new repository and pushes what is in it as the first commit. `login` is the GitHub
// account, used for the commit's author only when git has no name and email set up on this computer.
export async function firstCommitAndPush(git: GitRun, folder: string, remoteUrl: string, login: string | null): Promise<{ branch: string }> {
  await initRepo(git, folder);
  const has = await git(["remote", "get-url", "origin"], { cwd: folder, timeoutMs: 15_000 });
  const set = await git(has.code === 0 ? ["remote", "set-url", "origin", remoteUrl] : ["remote", "add", "origin", remoteUrl], { cwd: folder, timeoutMs: 15_000 });
  if (set.code !== 0) throw new Error(`The repository could not be connected: ${why(set)}`);
  const add = await git(["add", "-A"], { cwd: folder, timeoutMs: 120_000 });
  if (add.code !== 0) throw new Error(`The files could not be added: ${why(add)}`);
  const head = await git(["rev-parse", "--verify", "HEAD"], { cwd: folder, timeoutMs: 15_000 });
  const staged = await git(["diff", "--cached", "--quiet"], { cwd: folder, timeoutMs: 60_000 });
  if (head.code !== 0 || staged.code !== 0) {
    const commit = ["commit", "-q", "--allow-empty", "-m", "First commit"];
    let c = await git(commit, { cwd: folder, timeoutMs: 120_000 });
    if (c.code !== 0 && /tell me who you are|user\.email|user\.name|empty ident/i.test(why(c)) && login) {
      c = await git(["-c", `user.name=${login}`, "-c", `user.email=${login}@users.noreply.github.com`, ...commit], { cwd: folder, timeoutMs: 120_000 });
    }
    if (c.code !== 0) throw new Error(`The first commit failed: ${why(c)}`);
  }
  const b = await git(["rev-parse", "--abbrev-ref", "HEAD"], { cwd: folder, timeoutMs: 15_000 });
  const branch = b.code === 0 && /^[A-Za-z0-9._/-]{1,200}$/.test(b.stdout.trim()) ? b.stdout.trim() : "main";
  const push = await git(["push", "-u", "origin", branch], { cwd: folder, timeoutMs: 15 * 60_000 });
  if (push.code !== 0) throw new Error(/could not read Username|Authentication failed|403|denied/i.test(why(push)) ? "GitHub refused the push. Sign in to GitHub CLI again (it sets up git too), then press Retry." : `The push failed: ${why(push)}`);
  return { branch };
}
