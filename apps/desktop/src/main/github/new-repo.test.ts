import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AutonomyStore, GithubBroker, realGitRun, repoOfRemote } from "./broker.js";
import { GithubClient, ghEnv, realGhRun } from "./github.js";
import { GithubPublisher, linkedRepo, type GithubEvent } from "./publish.js";

// "Build a booking platform and create a GitHub repo for me", without the network: the person's click creates a
// private repository (fake gh), the app clones and links it, and the team's finished run is published there.
const fake = path.join(__dirname, "fake-gh.mjs");
const who = { GIT_AUTHOR_NAME: "P", GIT_AUTHOR_EMAIL: "p@example.com", GIT_COMMITTER_NAME: "P", GIT_COMMITTER_EMAIL: "p@example.com" };
let dir: string;
beforeEach(() => { dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "orq-newrepo-"))); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

const ghFor = (mode: string) => {
  const run = realGhRun(() => ({ path: process.execPath, viaCmd: false }), () => ({ ...ghEnv(process.env), FAKE_GH: mode, FAKE_LOG: path.join(dir, "gh.log") }));
  return (args: string[], o?: { cwd?: string; timeoutMs?: number }) => run([fake, ...args], o);
};

describe("a new private repository from the chat", () => {
  it("creates it private, clones it, links it, and the run's work reaches it as a pull request after the person's yes", async () => {
    const client = new GithubClient(ghFor("signed-in"), "linux");
    const created = await client.createRepo("bokningsplattform", "Bygg en bokningsplattform");
    expect(created).toEqual({ fullName: "philip-s/bokningsplattform", url: "https://github.com/philip-s/bokningsplattform" });
    const calls = fs.readFileSync(path.join(dir, "gh.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l).args as string[]);
    expect(calls[0]).toEqual(["repo", "create", "bokningsplattform", "--private", "--add-readme", "--description", "Bygg en bokningsplattform"]);
    const parent = path.join(dir, "repos");
    fs.mkdirSync(parent);
    const cloned = await client.clone(created.fullName, parent);
    // GitHub stands in as a bare repository the clone pushes to.
    const bare = path.join(dir, "github.git");
    execFileSync("git", ["init", "-q", "--bare", bare]);
    execFileSync("git", ["-C", cloned.path, "remote", "set-url", "--push", "origin", bare]);
    // Linked as the project's repository (what github:create-repo records).
    const link = linkedRepo({ primary: "app", locations: [{ id: "app", kind: "app" }, { id: "g", kind: "github", owner: "philip-s", name: "bokningsplattform", path: cloned.path, linked: true }] })!;
    expect(link).toEqual({ owner: "philip-s", name: "bokningsplattform", path: cloned.path });
    const runDir = path.join(dir, "run");
    fs.mkdirSync(path.join(runDir, "src"), { recursive: true });
    fs.writeFileSync(path.join(runDir, "src", "booking.py"), "def book(court, hour):\n    return {'court': court, 'hour': hour}\n");
    const broker = new GithubBroker({ git: realGitRun(() => ({ ...ghEnv(process.env), ...who })), gh: ghFor("signed-in"), autonomy: new AutonomyStore(null), worktrees: path.join(dir, "trees"), remoteRepo: (u) => (u.trim() === bare ? "philip-s/bokningsplattform" : repoOfRemote(u)), transports: ["https", "ssh", "file"] });
    const publisher = new GithubPublisher(broker, () => link, () => runDir);
    const events: GithubEvent[] = [];
    await publisher.afterRun("p1", "run-9", "Bokningsplattform", { status: "done", files: [{ path: "src/booking.py" }] }, (e) => events.push(e));
    expect(events.map((e) => e.state)).toEqual(["committed", "ask"]);
    await publisher.approve("run-9", (e) => events.push(e));
    expect(events.at(-1)).toMatchObject({ state: "pr", url: "https://github.com/philip-s/bokningsplattform/pull/7" });
    expect(execFileSync("git", ["-C", bare, "show", "orqestra/run-9/bokningsplattform:src/booking.py"], { encoding: "utf8" })).toContain("def book");
    // The person's clone is untouched: still on its first commit, nothing staged.
    expect(execFileSync("git", ["-C", cloned.path, "status", "--porcelain"], { encoding: "utf8" })).toBe("");
  });
  it("refuses bad names before asking GitHub, and says plainly when the name is taken", async () => {
    const client = new GithubClient(ghFor("fail-create"), "linux");
    await expect(client.createRepo("../x", "")).rejects.toThrow(/letters, digits/);
    await expect(client.createRepo("bokning", "")).rejects.toThrow(/already have a repository called bokning/);
  });
  it("links only the project's own repository, never just any one it can read", () => {
    expect(linkedRepo({ primary: "app", locations: [{ id: "app", kind: "app" }, { id: "r", kind: "github", owner: "a", name: "b", path: "/x" }] })).toBeNull();
    expect(linkedRepo({ primary: "r", locations: [{ id: "r", kind: "github", owner: "a", name: "b", path: "/x" }] })).toEqual({ owner: "a", name: "b", path: "/x" });
  });
});
