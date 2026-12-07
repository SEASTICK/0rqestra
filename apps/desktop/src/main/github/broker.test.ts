import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AutonomyStore, GithubBroker, realGitRun, refusedPath, repoOfRemote, secretsInDiff, workBranch, type BrokerLogEntry } from "./broker.js";
import { ghEnv, realGhRun } from "./github.js";

// The broker against a real git repository on disk and the fake gh (no network, nothing on GitHub). The checkout's
// origin names github.com/acme/padel; pushes go to a bare repository next to it (pushurl), as GitHub would take them.
const fake = path.join(__dirname, "fake-gh.mjs");
let dir: string;
let checkout: string;
let bare: string;
let run: string;
let log: BrokerLogEntry[];
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "P", GIT_AUTHOR_EMAIL: "p@example.com", GIT_COMMITTER_NAME: "P", GIT_COMMITTER_EMAIL: "p@example.com" } }).trim();
const env = () => ({ ...ghEnv(process.env), GIT_AUTHOR_NAME: "P", GIT_AUTHOR_EMAIL: "p@example.com", GIT_COMMITTER_NAME: "P", GIT_COMMITTER_EMAIL: "p@example.com" });

beforeEach(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "orq-broker-")));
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
  fs.mkdirSync(path.join(run, "app"), { recursive: true });
  fs.writeFileSync(path.join(run, "app", "main.py"), "print('padel')\n");
  fs.writeFileSync(path.join(run, "README.md"), "# Padel booking\n");
  log = [];
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

const link = () => ({ owner: "acme", name: "padel", path: checkout });
const broker = (level: 0 | 1 | 2 = 1, mode = "signed-in") => {
  const autonomy = new AutonomyStore(null);
  if (level !== 1) autonomy.set("p1", level, "acme/padel", true);
  const gh = realGhRun(() => ({ path: process.execPath, viaCmd: false }), () => ({ ...ghEnv(process.env), FAKE_GH: mode }));
  return new GithubBroker({ git: realGitRun(env), gh: (args, o) => gh([fake, ...args], o), autonomy, worktrees: path.join(dir, "trees"), log: (e) => void log.push(e) });
};

describe("level 1 (the default): commit on a work branch, ask before publishing", () => {
  it("commits in its own worktree, leaves the person's checkout alone, and asks before push and pull request", async () => {
    fs.writeFileSync(path.join(checkout, "notes.txt"), "my own unsaved work\n");
    const b = broker();
    expect(await b.branch("p1", "run-1", link(), "Padel booking API")).toMatchObject({ ok: true, branch: "orqestra/run-1/padel-booking-api" });
    const c = await b.commit("run-1", run, ["app/main.py", "README.md"], "Padel booking API");
    expect(c).toMatchObject({ ok: true, branch: "orqestra/run-1/padel-booking-api" });
    // The person's checkout: still on main, their file untouched and uncommitted.
    expect(git(checkout, "branch", "--show-current")).toBe("main");
    expect(git(checkout, "status", "--porcelain")).toBe("?? notes.txt");
    expect(git(checkout, "show", "orqestra/run-1/padel-booking-api:app/main.py")).toBe("print('padel')");
    expect(await b.push("run-1")).toEqual({ ok: false, needsApproval: "Push orqestra/run-1/padel-booking-api to acme/padel and open a pull request?" });
    expect(git(bare, "branch", "--list")).toBe("");
    // The person says yes once for the run.
    b.approve("run-1");
    expect(await b.push("run-1")).toMatchObject({ ok: true });
    expect(git(bare, "branch", "--list")).toContain("orqestra/run-1/padel-booking-api");
    expect(await b.openPr("run-1", "Padel booking API", "Built by the team.")).toMatchObject({ ok: true, url: "https://github.com/acme/padel/pull/7" });
    expect(log.map((e) => `${e.action}:${e.decision}`)).toEqual(["branch:done", "commit:done", "push:needs_approval", "push:done", "open_pr:done"]);
    await b.finish("run-1");
    expect(git(checkout, "worktree", "list").split("\n")).toHaveLength(1);
  });
});

describe("level 2: only for the repository the person approved", () => {
  it("pushes and opens the pull request without asking", async () => {
    const b = broker(2);
    await b.branch("p1", "run-2", link(), "web");
    await b.commit("run-2", run, ["app/main.py"], "Web");
    expect(await b.push("run-2")).toMatchObject({ ok: true });
    expect(await b.openPr("run-2", "Web", "x")).toMatchObject({ ok: true });
  });
  it("is level 1 for any other repository, and cannot be set without approval", () => {
    const a = new AutonomyStore(null);
    expect(a.get("p1").level).toBe(1);
    expect(() => a.set("p1", 2, "acme/padel", false)).toThrow(/approval/);
    a.set("p1", 2, "acme/padel", true);
    expect(a.effective("p1", "acme/padel")).toBe(2);
    expect(a.effective("p1", "acme/other")).toBe(1);
  });
  it("keeps the setting on this computer", () => {
    const file = path.join(dir, "autonomy.json");
    new AutonomyStore(file).set("p1", 2, "Acme/Padel", true);
    expect(new AutonomyStore(file).effective("p1", "acme/padel")).toBe(2);
  });
});

describe("the rules", () => {
  it("level 0 writes nothing", async () => {
    expect(await broker(0).branch("p1", "r", link(), "x")).toMatchObject({ ok: false, refused: expect.stringMatching(/off/) });
  });
  it("acts only on the linked repository", async () => {
    git(checkout, "remote", "set-url", "origin", "https://github.com/someone/else.git");
    expect(await broker().branch("p1", "r", link(), "x")).toMatchObject({ ok: false, refused: expect.stringMatching(/origin is not acme\/padel/) });
  });
  it("refuses a secret in the files and names the file, never the value", async () => {
    const key = `sk-ant-${"a".repeat(40)}`;
    fs.writeFileSync(path.join(run, "app", "config.py"), `API_KEY = "${key}"\n`);
    const b = broker();
    await b.branch("p1", "r", link(), "x");
    const r = await b.commit("r", run, ["app/config.py"], "config");
    expect(r).toMatchObject({ ok: false, refused: expect.stringMatching(/app\/config\.py contains what looks like an Anthropic or OpenAI key/) });
    expect(JSON.stringify(r)).not.toContain(key);
    expect(JSON.stringify(log)).not.toContain(key);
  });
  it("never commits workflows, credentials files, paths outside the run, or too much", async () => {
    const b = broker();
    await b.branch("p1", "r", link(), "x");
    for (const p of [".github/workflows/x.yml", ".env", "../secret", "app/../../x"]) {
      expect(await b.commit("r", run, [p], "m")).toMatchObject({ ok: false });
    }
    expect(await b.commit("r", run, Array.from({ length: 201 }, (_, i) => `f${i}.txt`), "m")).toMatchObject({ ok: false, refused: expect.stringMatching(/200/) });
  });
  it("names the repository from its remote and makes safe branch names", () => {
    expect(repoOfRemote("git@github.com:Acme/padel.git")).toBe("acme/padel");
    expect(repoOfRemote("https://github.com/acme/padel")).toBe("acme/padel");
    expect(repoOfRemote("https://evil.example/acme/padel.git")).toBeNull();
    expect(workBranch("run-1", "Bokning: API & webb!")).toBe("orqestra/run-1/bokning-api-webb");
    expect(workBranch("../x", "y")).toBeNull();
    expect(refusedPath("src/app.js")).toBeNull();
  });
  it("finds common key formats in what a commit adds", () => {
    const diff = "+++ b/a.txt\n+ghp_" + "A".repeat(36) + "\n+++ b/k.pem\n+-----BEGIN OPENSSH PRIVATE KEY-----\n-AKIAABCDEFGHIJKLMNOP\n";
    expect(secretsInDiff(diff)).toEqual([{ file: "a.txt", kind: "a GitHub token" }, { file: "k.pem", kind: "a private key" }]);
  });
  it("reports a pull request GitHub refused", async () => {
    const b = broker(2, "fail-pr");
    await b.branch("p1", "r", link(), "x");
    await b.commit("r", run, ["README.md"], "m");
    await b.push("r");
    expect(await b.openPr("r", "t", "b")).toMatchObject({ ok: false, refused: expect.stringMatching(/No commits/) });
  });
});
