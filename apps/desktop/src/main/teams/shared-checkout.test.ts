import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { gitRunner as readRunner } from "./git-checkout";
import { candidateFolders, gitProblem, gitSpawner, prepareCheckout, progressOf, updateFromOrigin, type SharedRepo } from "./shared-checkout";
import { gitRunner as accessRunner, gitPush } from "../access/git";

// Real git against a local bare repository that stands in for github.com (ORQESTRA_GIT_URL_BASE).
let dir: string;
let base: string;
const repo: SharedRepo = { owner: "test-owner", name: "shared-repo", key: "github.com/test-owner/shared-repo", url: "https://github.com/test-owner/shared-repo.git", branch: "main" };
const id = "1234abcd-0000-4000-8000-000000000001";
const env = () => ({ ...process.env, GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.test", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.test" });
const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env: env(), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
let git: ReturnType<typeof gitSpawner>;
const read = readRunner(() => process.env);
const noop = () => undefined;
// Line endings as git on this computer writes them (core.autocrlf).
const text = (file: string) => fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");

function commit(cwd: string, file: string, text: string, message = `edit ${file}`) {
  fs.writeFileSync(path.join(cwd, file), text);
  sh(cwd, "add", file);
  sh(cwd, "commit", "-q", "-m", message);
}

// A second person's clone that pushes to the bare repository.
function other(): string {
  const o = path.join(dir, "other");
  if (!fs.existsSync(o)) {
    sh(dir, "clone", "-q", path.join(base, "test-owner", "shared-repo.git"), o);
    sh(o, "checkout", "-q", "main");
  }
  return o;
}

beforeEach(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "orq-shared-")));
  base = path.join(dir, "remotes") + path.sep;
  const bare = path.join(base, "test-owner", "shared-repo.git");
  fs.mkdirSync(bare, { recursive: true });
  sh(bare, "init", "-q", "--bare", "-b", "main");
  const seed = path.join(dir, "seed");
  sh(dir, "init", "-q", "-b", "main", seed);
  commit(seed, "a.txt", "one\n");
  commit(seed, "b.txt", "one\n");
  sh(seed, "remote", "add", "origin", bare);
  sh(seed, "push", "-q", "origin", "main");
  git = gitSpawner(env, base.replace(/\\/g, "/"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 }));

describe("prepareCheckout", () => {
  it("clones into the folder for repositories, keeps the GitHub remote and is on the project's branch", async () => {
    const parent = path.join(dir, "repos");
    const progress: string[] = [];
    const r = await prepareCheckout({ parent, repo, sharedProjectId: id, read, git, onProgress: (p) => progress.push(p.phase) });
    expect(r).toEqual({ ok: true, path: path.join(parent, "shared-repo"), reused: false });
    expect(sh(path.join(parent, "shared-repo"), "config", "--get", "remote.origin.url")).toBe(repo.url);
    expect(sh(path.join(parent, "shared-repo"), "branch", "--show-current")).toBe("main");
    expect(progress[0]).toBe("checking");
    expect(progress).toContain("cloning");
  });

  it("reuses the same copy on a retry or restart, and never clones twice", async () => {
    const parent = path.join(dir, "repos");
    await prepareCheckout({ parent, repo, sharedProjectId: id, read, git, onProgress: noop });
    fs.writeFileSync(path.join(parent, "shared-repo", "local.txt"), "my work");
    const again = await prepareCheckout({ parent, repo, sharedProjectId: id, read, git, onProgress: noop });
    expect(again).toEqual({ ok: true, path: path.join(parent, "shared-repo"), reused: true });
    expect(fs.readFileSync(path.join(parent, "shared-repo", "local.txt"), "utf8")).toBe("my work");
    expect(fs.readdirSync(parent)).toEqual(["shared-repo"]);
  });

  it("leaves a folder of the same name that holds something else alone, and uses <name>-<id8>", async () => {
    const parent = path.join(dir, "repos");
    fs.mkdirSync(path.join(parent, "shared-repo"), { recursive: true });
    fs.writeFileSync(path.join(parent, "shared-repo", "notes.txt"), "keep");
    const r = await prepareCheckout({ parent, repo, sharedProjectId: id, read, git, onProgress: noop });
    expect(r).toEqual({ ok: true, path: candidateFolders(parent, repo, id)[1], reused: false });
    expect(fs.readFileSync(path.join(parent, "shared-repo", "notes.txt"), "utf8")).toBe("keep");
  });

  it("skips folders used by other shared projects", async () => {
    const parent = path.join(dir, "repos");
    await prepareCheckout({ parent, repo, sharedProjectId: id, read, git, onProgress: noop });
    const r = await prepareCheckout({ parent, repo, sharedProjectId: id, read, git, skip: [path.join(parent, "shared-repo")], onProgress: noop });
    expect(r).toEqual({ ok: true, path: candidateFolders(parent, repo, id)[1], reused: false });
  });

  it("fails with a message and leaves nothing behind when the repository is missing", async () => {
    const parent = path.join(dir, "repos");
    const missing = { ...repo, name: "gone", key: "github.com/test-owner/gone", url: "https://github.com/test-owner/gone.git" };
    const r = await prepareCheckout({ parent, repo: missing, sharedProjectId: id, read, git, onProgress: noop });
    expect(r.ok).toBe(false);
    expect(fs.existsSync(path.join(parent, "gone"))).toBe(false);
  });
});

describe("gitProblem and progressOf", () => {
  it("says what to fix", () => {
    expect(gitProblem("remote: Repository not found.\nfatal: repository 'https://github.com/a/b.git/' not found", { owner: "a", name: "b" })).toMatch(/no access to it\. Ask the project owner/);
    expect(gitProblem("fatal: could not read Username for 'https://github.com': terminal prompts disabled", { owner: "a", name: "b" })).toMatch(/Sign in to GitHub/);
    expect(gitProblem("", { owner: "a", name: "b" }, true)).toMatch(/Install Git/);
    expect(gitProblem("fatal: unable to access 'https://github.com/a/b.git/': Could not resolve host: github.com", { owner: "a", name: "b" })).toMatch(/internet/);
  });
  it("reads clone progress", () => {
    expect(progressOf("Receiving objects:  50% (5/10)")).toEqual({ percent: 40, stage: "Receiving objects" });
    expect(progressOf("Resolving deltas: 100% (3/3), done.")).toEqual({ percent: 95, stage: "Resolving deltas" });
    expect(progressOf("Cloning into 'x'...")).toBeNull();
  });
});

describe("updateFromOrigin", () => {
  async function mine(): Promise<string> {
    const parent = path.join(dir, "repos");
    const r = await prepareCheckout({ parent, repo, sharedProjectId: id, read, git, onProgress: noop });
    if (!r.ok) throw new Error(r.problem);
    return r.path;
  }

  it("fast-forwards when only GitHub has new commits", async () => {
    const me = await mine();
    commit(other(), "a.txt", "two\n");
    sh(other(), "push", "-q", "origin", "main");
    const r = await updateFromOrigin(git, me, "main", repo);
    expect(r.status).toBe("updated");
    expect(text(path.join(me, "a.txt"))).toBe("two\n");
  });

  it("is up to date, or reports commits to push", async () => {
    const me = await mine();
    expect((await updateFromOrigin(git, me, "main", repo)).status).toBe("up_to_date");
    commit(me, "c.txt", "mine\n");
    expect(await updateFromOrigin(git, me, "main", repo)).toMatchObject({ status: "ahead", ahead: 1 });
  });

  it("merges when both changed different files, keeping both", async () => {
    const me = await mine();
    commit(me, "b.txt", "mine\n");
    commit(other(), "a.txt", "theirs\n");
    sh(other(), "push", "-q", "origin", "main");
    const r = await updateFromOrigin(git, me, "main", repo);
    expect(r.status).toBe("updated");
    expect(text(path.join(me, "a.txt"))).toBe("theirs\n");
    expect(text(path.join(me, "b.txt"))).toBe("mine\n");
  });

  it("reports a conflict on the same file and changes nothing", async () => {
    const me = await mine();
    commit(me, "a.txt", "mine\n");
    const head = sh(me, "rev-parse", "HEAD");
    commit(other(), "a.txt", "theirs\n");
    sh(other(), "push", "-q", "origin", "main");
    const r = await updateFromOrigin(git, me, "main", repo);
    expect(r.status).toBe("conflict");
    expect(r.files).toEqual(["a.txt"]);
    expect(sh(me, "rev-parse", "HEAD")).toBe(head);
    expect(text(path.join(me, "a.txt"))).toBe("mine\n");
    expect(sh(me, "status", "--porcelain")).toBe("");
    // Their commit is still there to merge by hand.
    expect(sh(me, "show", "origin/main:a.txt")).toBe("theirs");
  });

  it("keeps uncommitted edits that GitHub's commits would overwrite", async () => {
    const me = await mine();
    fs.writeFileSync(path.join(me, "a.txt"), "editing\n");
    commit(other(), "a.txt", "theirs\n");
    sh(other(), "push", "-q", "origin", "main");
    const r = await updateFromOrigin(git, me, "main", repo);
    expect(r.status).toBe("local_changes");
    expect(r.files).toContain("a.txt");
    expect(text(path.join(me, "a.txt"))).toBe("editing\n");
  });

  it("does not touch another branch", async () => {
    const me = await mine();
    sh(me, "checkout", "-q", "-b", "feature");
    expect((await updateFromOrigin(git, me, "main", repo)).status).toBe("other_branch");
  });
});

describe("a rejected push", () => {
  it("is explained and nothing is forced", async () => {
    const parent = path.join(dir, "plain");
    sh(dir, "clone", "-q", path.join(base, "test-owner", "shared-repo.git"), parent);
    commit(parent, "a.txt", "mine\n");
    commit(other(), "a.txt", "theirs\n");
    sh(other(), "push", "-q", "origin", "main");
    const run = accessRunner(path.join(dir, "no-hooks"));
    await expect(gitPush(run, parent)).rejects.toThrow(/someone else pushed first.*Nothing was lost/s);
    expect(sh(parent, "log", "-1", "--format=%s")).toBe("edit a.txt");
    expect(sh(other(), "ls-remote", "origin", "main").split(/\s/)[0]).toBe(sh(other(), "rev-parse", "HEAD"));
  });
});
