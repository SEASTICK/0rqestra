import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AutonomyStore, GithubBroker, realGitRun, repoOfRemote } from "./broker.js";
import { ghEnv, realGhRun } from "./github.js";
import { GithubPublisher, type GithubEvent } from "./publish.js";

// The publisher after a finished run, against a real git repository and the fake gh (nothing reaches GitHub).
const fake = path.join(__dirname, "fake-gh.mjs");
const who = { GIT_AUTHOR_NAME: "P", GIT_AUTHOR_EMAIL: "p@example.com", GIT_COMMITTER_NAME: "P", GIT_COMMITTER_EMAIL: "p@example.com" };
let dir: string;
let checkout: string;
let bare: string;
let run: string;
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...who } }).trim();

beforeEach(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "orq-publish-")));
  bare = path.join(dir, "remote.git");
  checkout = path.join(dir, "padel");
  run = path.join(dir, "run");
  execFileSync("git", ["init", "-q", "--bare", bare]);
  fs.mkdirSync(checkout);
  git(checkout, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(checkout, "README.md"), "# Padel\n");
  git(checkout, "add", ".");
  git(checkout, "commit", "-q", "-m", "start");
  git(checkout, "remote", "add", "origin", "https://github.com/acme/padel.git");
  git(checkout, "remote", "set-url", "--push", "origin", bare);
  fs.mkdirSync(run, { recursive: true });
  fs.writeFileSync(path.join(run, "main.py"), "print('padel')\n");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

const publisher = (level: 0 | 1 | 2, linked = true) => {
  const autonomy = new AutonomyStore(null);
  if (level !== 1) autonomy.set("p1", level, "acme/padel", true);
  const gh = realGhRun(() => ({ path: process.execPath, viaCmd: false }), () => ({ ...ghEnv(process.env), FAKE_GH: "signed-in" }));
  const broker = new GithubBroker({ git: realGitRun(() => ({ ...ghEnv(process.env), ...who })), gh: (args, o) => gh([fake, ...args], o), autonomy, worktrees: path.join(dir, "trees"), remoteRepo: (u) => (u.trim() === bare ? "acme/padel" : repoOfRemote(u)), transports: ["https", "ssh", "file"] });
  return new GithubPublisher(broker, () => (linked ? { owner: "acme", name: "padel", path: checkout } : null), () => run);
};
const done = { status: "done" as const, files: [{ path: "main.py" }] };

describe("publishing a finished run", () => {
  it("at level 1 commits, asks once, and opens the pull request on the person's yes", async () => {
    const p = publisher(1);
    const events: GithubEvent[] = [];
    await p.afterRun("p1", "run-1", "Padel API", done, (e) => events.push(e));
    expect(events.map((e) => e.state)).toEqual(["committed", "ask"]);
    expect(git(bare, "branch", "--list")).toBe("");
    // A yes sent for another project does not reach this run.
    expect(await p.approve("run-1", () => undefined, "p2")).toBe(false);
    expect(git(bare, "branch", "--list")).toBe("");
    expect(await p.approve("run-1", (e) => events.push(e), "p1")).toBe(true);
    expect(events.at(-1)).toMatchObject({ state: "pr", repo: "acme/padel", url: "https://github.com/acme/padel/pull/7" });
    expect(git(bare, "branch", "--list")).toContain("orqestra/run-1/padel-api");
    // A second yes does nothing.
    expect(await p.approve("run-1", () => undefined)).toBe(false);
  });
  it("at level 2 pushes and opens the pull request without asking", async () => {
    const events: GithubEvent[] = [];
    await publisher(2).afterRun("p1", "run-2", "Padel API", done, (e) => events.push(e));
    expect(events.map((e) => e.state)).toEqual(["committed", "pr"]);
  });
  it("does nothing for a failed run, an unlinked project, or level 0", async () => {
    const events: GithubEvent[] = [];
    await publisher(2).afterRun("p1", "r", "x", { status: "failed", files: [{ path: "main.py" }] }, (e) => events.push(e));
    await publisher(2, false).afterRun("p1", "r", "x", done, (e) => events.push(e));
    await publisher(0).afterRun("p1", "r", "x", done, (e) => events.push(e));
    expect(events).toEqual([]);
    expect(git(checkout, "branch", "--list")).toBe("* main");
  });
  it("reports a refused commit honestly", async () => {
    fs.writeFileSync(path.join(run, "keys.py"), `K = "sk-ant-${"b".repeat(40)}"\n`);
    const events: GithubEvent[] = [];
    await publisher(2).afterRun("p1", "r", "x", { status: "done", files: [{ path: "keys.py" }] }, (e) => events.push(e));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ state: "refused", detail: expect.stringMatching(/keys\.py/) });
    expect(JSON.stringify(events)).not.toContain("bbbbbbbbbb");
  });
});
