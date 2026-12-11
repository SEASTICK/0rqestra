import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { realGitRun } from "./broker.js";
import { GithubClient, checkedRepo, ghEnv, realGhRun } from "./github.js";
import { detectCheckout, firstCommitAndPush, initRepo, shownRemote } from "./repo-setup.js";

// The New project wizard's repository step, without the network: a fake gh stands in for GitHub's CLI and a bare
// repository for GitHub itself. Nothing here creates or deletes anything on GitHub.
const fake = path.join(__dirname, "fake-gh.mjs");
const who = { GIT_AUTHOR_NAME: "P", GIT_AUTHOR_EMAIL: "p@example.com", GIT_COMMITTER_NAME: "P", GIT_COMMITTER_EMAIL: "p@example.com" };
let dir: string;
beforeEach(() => { dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "orq-wizard-"))); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

const ghFor = (mode: string) => {
  const run = realGhRun(() => ({ path: process.execPath, viaCmd: false }), () => ({ ...ghEnv(process.env), FAKE_GH: mode, FAKE_LOG: path.join(dir, "gh.log") }));
  return (args: string[], o?: { cwd?: string; timeoutMs?: number }) => run([fake, ...args], o);
};
const calls = () => (fs.existsSync(path.join(dir, "gh.log")) ? fs.readFileSync(path.join(dir, "gh.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l).args as string[]) : []);
const git = realGitRun(() => ({ ...ghEnv(process.env), ...who }));
const sh = (args: string[], cwd: string) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...who } });

describe("creating a GitHub repository from the wizard", () => {
  it("lists the account and its organisations", async () => {
    expect(await new GithubClient(ghFor("signed-in"), "linux").owners()).toEqual([{ login: "philip-s", kind: "user" }, { login: "school-org", kind: "org" }, { login: "SEASTICK", kind: "org" }]);
    await expect(new GithubClient(ghFor("signed-out"), "linux").owners()).rejects.toThrow(/Not signed in/);
  });

  it("checks that the name is free before Create", async () => {
    const client = new GithubClient(ghFor("signed-in"), "linux");
    expect(await client.nameFree("philip-s", "padel-booking")).toBe(true);
    expect(await client.nameFree("SEASTICK", "0rqestra")).toBe(false);
    await expect(client.nameFree("philip-s", "../x")).rejects.toThrow(/letters, digits/);
    expect(() => checkedRepo("bad owner", "x")).toThrow(/account or organization/);
  });

  it("needs Private or Public to be chosen, and creates it under the chosen owner with that visibility", async () => {
    const client = new GithubClient(ghFor("signed-in"), "linux");
    await expect(client.createEmpty("school-org", "lab-2", undefined, "")).rejects.toThrow(/Choose Private or Public/);
    await expect(client.createEmpty("school-org", "lab-2", "", "")).rejects.toThrow(/Choose Private or Public/);
    expect(calls()).toEqual([]);
    expect(await client.createEmpty("school-org", "lab-2", "public", "Lab work")).toEqual({ fullName: "school-org/lab-2", url: "https://github.com/school-org/lab-2" });
    expect(await client.createEmpty("philip-s", "secret-app", "private", "")).toEqual({ fullName: "philip-s/secret-app", url: "https://github.com/philip-s/secret-app" });
    expect(calls()).toEqual([["repo", "create", "school-org/lab-2", "--public", "--description", "Lab work"], ["repo", "create", "philip-s/secret-app", "--private"]]);
  });

  it("says plainly when the name was taken in the meantime", async () => {
    await expect(new GithubClient(ghFor("fail-create"), "linux").createEmpty("philip-s", "padel", "private", "")).rejects.toThrow(/philip-s\/padel already exists/);
  });

  it("connects the folder and pushes what is in it as the first commit", async () => {
    const folder = path.join(dir, "padel");
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, "index.html"), "<h1>Padel</h1>");
    const bare = path.join(dir, "github.git");
    execFileSync("git", ["init", "-q", "--bare", bare]);
    const { branch } = await firstCommitAndPush(git, folder, bare, "philip-s");
    expect(sh(["log", "--format=%s", branch], bare).trim()).toBe("First commit");
    expect(sh(["show", `${branch}:index.html`], bare)).toContain("Padel");
    expect(sh(["remote", "get-url", "origin"], folder).trim()).toBe(bare);
    // An empty folder still gets a first commit, so the repository has a branch.
    const empty = path.join(dir, "empty");
    const bare2 = path.join(dir, "github2.git");
    execFileSync("git", ["init", "-q", "--bare", bare2]);
    const pushed = await firstCommitAndPush(git, empty, bare2, "philip-s");
    expect(sh(["log", "--oneline", pushed.branch], bare2).trim().split("\n")).toHaveLength(1);
  });

  it("says which step failed when the push is refused", async () => {
    const folder = path.join(dir, "padel");
    fs.mkdirSync(folder);
    await expect(firstCommitAndPush(git, folder, path.join(dir, "missing.git"), "philip-s")).rejects.toThrow(/push failed|refused the push/);
    // What succeeded is kept: the folder has its history and first commit.
    expect(sh(["log", "--format=%s"], folder).trim()).toBe("First commit");
  });
});

describe("existing repositories and local git", () => {
  it("detects a folder that is already a checkout, and its GitHub remote", async () => {
    const folder = path.join(dir, "checkout");
    fs.mkdirSync(folder);
    expect(await detectCheckout(git, folder)).toEqual({ isRepo: false, remote: null, fullName: null });
    sh(["init", "-q"], folder);
    expect(await detectCheckout(git, folder)).toEqual({ isRepo: true, remote: null, fullName: null });
    sh(["remote", "add", "origin", "https://someone:secret@github.com/SEASTICK/0rqestra.git"], folder);
    expect(await detectCheckout(git, folder)).toEqual({ isRepo: true, remote: "https://github.com/SEASTICK/0rqestra.git", fullName: "seastick/0rqestra" });
    expect(shownRemote("https://x-access-token:abc@github.com/a/b.git")).toBe("https://github.com/a/b.git");
  });

  it("Local git only runs git init and nothing on GitHub", async () => {
    const folder = path.join(dir, "local");
    expect(await initRepo(git, folder)).toEqual({ created: true });
    expect(fs.existsSync(path.join(folder, ".git"))).toBe(true);
    expect(await initRepo(git, folder)).toEqual({ created: false });
    expect(sh(["remote"], folder).trim()).toBe("");
    expect(calls()).toEqual([]);
  });
});
