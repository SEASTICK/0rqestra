import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { gitRunner } from "./git-checkout";
import { LinkStore, SessionStore, type SecretBox } from "./local-store";
import { JoinStore, needsGithub } from "./project-join";
import { TeamsService } from "./teams-service";
import { FakeSupabase } from "./fake-supabase.fixture";
import { gitSpawner, type GitSpawner } from "./shared-checkout";

// Automatic project joining (Accept & Join Project) for two people on two computers, against the
// stand-in for Supabase, with real Git repositories standing in for GitHub.

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orq-join-"));
// Background updates from origin (started by opening) may still hold a file for a moment on Windows.
afterAll(async () => {
  await new Promise((r) => setTimeout(r, 500));
  try {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch {
    /* left in the system's temp folder */
  }
});

const SERVER = "https://test.supabase.co";
const config = () => ({ ok: true as const, config: { url: SERVER, publishableKey: "sb_publishable_test", source: "test" } });
const box: SecretBox = {
  available: () => true,
  encrypt: (text) => Buffer.from(`enc:${Buffer.from(text).toString("base64")}`),
  decrypt: (data) => Buffer.from(data.toString().replace(/^enc:/, ""), "base64").toString(),
};
const gitEnv = { ...process.env, GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.test", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.test" };
const text = (file: string) => fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");

function computer(name: string, server: FakeSupabase, extra: Partial<ConstructorParameters<typeof TeamsService>[0]> = {}) {
  const dir = path.join(tmp, `userdata-${name}-${crypto.randomUUID()}`);
  const make = () => new TeamsService({
    config,
    fetch: server.fetch,
    sessions: new SessionStore(path.join(dir, "session.bin"), box),
    links: new LinkStore(path.join(dir, "links.json")),
    joins: new JoinStore(path.join(dir, "joins.json")),
    git: gitRunner(() => process.env),
    emit: () => undefined,
    now: () => server.now,
    caseInsensitivePaths: process.platform !== "linux",
    ...extra,
  });
  return { dir, service: make(), restart: make };
}

const userOf = (email: string) => `${email.split("@")[0]!.toLowerCase().replace(/[^a-z0-9_]/g, "_")}_user`.slice(0, 24);
async function signIn(service: TeamsService, email: string) {
  await service.sendCode(email, { mode: "register", username: userOf(email) });
  return service.verifyCode("123 456");
}

async function until<T>(fn: () => T | null | undefined | false, ms = 15_000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - start > ms) throw new Error("Timed out waiting.");
    await new Promise((r) => setTimeout(r, 25));
  }
}

// A bare repository standing in for github.com/seastick/<name>, with one commit, and the URL base that
// sends https://github.com/ there.
function fakeGithub(name: string) {
  const remotes = path.join(tmp, `remotes-${crypto.randomUUID()}`) + path.sep;
  const bare = path.join(remotes, "seastick", `${name}.git`);
  fs.mkdirSync(bare, { recursive: true });
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare]);
  const work = path.join(tmp, `${name}-owner-${crypto.randomUUID()}`);
  fs.mkdirSync(work, { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main", work]);
  execFileSync("git", ["-C", work, "remote", "add", "origin", `https://github.com/seastick/${name}.git`]);
  fs.writeFileSync(path.join(work, "README.md"), "hello\n");
  execFileSync("git", ["-C", work, "add", "README.md"], { env: gitEnv });
  execFileSync("git", ["-C", work, "commit", "-q", "-m", "first"], { env: gitEnv });
  execFileSync("git", ["-C", work, "push", "-q", bare, "main"], { env: gitEnv });
  return { remotes, bare, work, spawn: gitSpawner(() => gitEnv, remotes.split(path.sep).join("/")) };
}

// Ann and Bob are friends; Ann shares a project (with her checkout, or without a repository) and
// invites Bob. Returns Bob's pending invitation.
async function invited(server: FakeSupabase, a: ReturnType<typeof computer>, b: ReturnType<typeof computer>, project: { name: string; checkout?: string }) {
  await signIn(a.service, "ann@example.test");
  await signIn(b.service, "bob@example.test");
  const bobId = server.users.get("bob@example.test")!;
  await a.service.sendFriendRequest("bob_user");
  await b.service.refreshSocial();
  await b.service.respondFriend(b.service.view().friends[0]!.requestId, true);
  await a.service.refreshSocial();
  const selection = project.checkout ? await a.service.inspectFolder(project.checkout) : null;
  await a.service.startProjectTogether({ friendUserId: bobId, localProjectId: "local-a", name: project.name, ...(selection ? { selectionId: selection.id, remote: "origin" } : {}) });
  await b.service.refreshSocial();
  const invite = b.service.view().projectInvites.find((i) => i.direction === "incoming")!;
  expect(invite).toBeTruthy();
  return invite;
}

describe("Accept & Join Project", () => {
  it("joins a GitHub project end to end: membership, workspace, clone, Computer access, then open", async () => {
    const server = new FakeSupabase();
    const gh = fakeGithub("joined");
    const reposB = path.join(tmp, `repos-${crypto.randomUUID()}`);
    const granted: [string, string][] = [];
    const a = computer("ja", server);
    const b = computer("jb", server, { reposFolder: () => reposB, spawnGit: gh.spawn, grantCheckout: (id, f) => granted.push([id, f]) });
    const invite = await invited(server, a, b, { name: "Joined", checkout: gh.work });
    const tree = { nodes: [{ id: "manager", name: "Manager", role: "Manager" }], edges: [] };
    const projectId = invite.projectId;
    await a.service.saveTree(projectId, tree, 0);

    const { join, view } = await b.service.joinProject(invite.id);
    expect(join).toMatchObject({ state: "joined", step: "open", sharedProjectId: projectId, localProjectId: `shared-${projectId}`, role: "member", workspace: { kind: "github", path: path.join(reposB, "joined"), reused: false } });
    expect(join.message).toMatch(/You joined Joined\. It works in a new copy/);
    expect(text(path.join(reposB, "joined", "README.md"))).toBe("hello\n");
    // Membership is real on the server, the invitation is answered, the checkout is linked and granted.
    expect(server.members.some((m) => m.team_id === invite.teamId && m.user_id === server.users.get("bob@example.test"))).toBe(true);
    expect(view.projectInvites.filter((i) => i.direction === "incoming")).toEqual([]);
    expect(view.teams[0]!.projects[0]!.link).toMatchObject({ localProjectId: `shared-${projectId}`, state: "linked" });
    expect(granted).toEqual([[`shared-${projectId}`, path.join(reposB, "joined")]]);
    // The window gets the owner's tree for reference, and the join until it opened the project.
    expect(view.trees[projectId]).toBeTruthy();
    expect(view.joins.map((j) => j.state)).toEqual(["joined"]);
    expect(b.service.finishJoin(invite.id).joins).toEqual([]);
  });

  it("reuses a valid copy already on this computer and never touches its local changes", async () => {
    const server = new FakeSupabase();
    const gh = fakeGithub("kept");
    const reposB = path.join(tmp, `repos-${crypto.randomUUID()}`);
    // Bob already cloned it and has uncommitted work in it.
    execFileSync("git", ["clone", "-q", gh.bare, path.join(reposB, "kept")]);
    execFileSync("git", ["-C", path.join(reposB, "kept"), "remote", "set-url", "origin", "https://github.com/seastick/kept.git"]);
    fs.writeFileSync(path.join(reposB, "kept", "README.md"), "my unsaved edit\n");
    fs.writeFileSync(path.join(reposB, "kept", "notes.txt"), "mine\n");
    const a = computer("ka", server);
    const b = computer("kb", server, { reposFolder: () => reposB, spawnGit: gh.spawn });
    const invite = await invited(server, a, b, { name: "Kept", checkout: gh.work });
    const { join } = await b.service.joinProject(invite.id);
    expect(join).toMatchObject({ state: "joined", workspace: { kind: "github", path: path.join(reposB, "kept"), reused: true } });
    // Let the background update from origin finish: it must leave local work alone.
    await b.service.syncSharedProject(invite.projectId).catch(() => undefined);
    expect(text(path.join(reposB, "kept", "README.md"))).toBe("my unsaved edit\n");
    expect(text(path.join(reposB, "kept", "notes.txt"))).toBe("mine\n");
    expect(fs.readdirSync(reposB)).toEqual(["kept"]);
  });

  it("joins a project without a repository: no folder, no clone, works in Orqestra", async () => {
    const server = new FakeSupabase();
    const reposB = path.join(tmp, `repos-${crypto.randomUUID()}`);
    const a = computer("fa", server);
    const b = computer("fb", server, { reposFolder: () => reposB, spawnGit: gitSpawner(() => gitEnv) });
    const invite = await invited(server, a, b, { name: "Report" });
    const { join, view } = await b.service.joinProject(invite.id);
    expect(join).toMatchObject({ state: "joined", localProjectId: `shared-${invite.projectId}`, workspace: { kind: "files", path: null, reused: false } });
    expect(join.message).toMatch(/It works in Orqestra\./);
    expect(fs.existsSync(reposB)).toBe(false);
    expect(view.teams[0]!.projects[0]!.link).toMatchObject({ localProjectId: `shared-${invite.projectId}` });
  });

  it("waits for a GitHub sign-in without making anything, then resumes by itself", async () => {
    const server = new FakeSupabase();
    const gh = fakeGithub("private");
    const reposB = path.join(tmp, `repos-${crypto.randomUUID()}`);
    let signedIn = false;
    // Until "signed in", cloning fails the way git does without credentials.
    const spawn: GitSpawner = (cwd, args, options) => (!signedIn && args.includes("clone")
      ? Promise.resolve({ code: 128, out: "fatal: could not read Username for 'https://github.com': terminal prompts disabled" })
      : gh.spawn(cwd, args, options));
    const granted: string[] = [];
    const a = computer("ga", server);
    const b = computer("gb", server, { reposFolder: () => reposB, spawnGit: spawn, grantCheckout: (id) => granted.push(id) });
    const invite = await invited(server, a, b, { name: "Private", checkout: gh.work });
    const { join, view } = await b.service.joinProject(invite.id);
    expect(join).toMatchObject({ state: "needs_github", step: "provision", retryable: true, localProjectId: null });
    expect(join.message).toMatch(/Sign in to GitHub/);
    expect(needsGithub(join.message)).toBe(true);
    expect(b.service.waitingForGithub()).toBe(true);
    // Nothing for the project on this computer: no folder, no link, no access.
    expect(fs.existsSync(path.join(reposB, "private"))).toBe(false);
    expect(view.teams[0]!.projects[0]!.link).toBeNull();
    expect(granted).toEqual([]);
    // After a restart it is still waiting.
    const again = b.restart();
    await again.refresh();
    expect(again.view().joins.map((j) => j.state)).toEqual(["needs_github"]);
    signedIn = true;
    again.resumeJoins("github");
    const done = await until(() => again.view().joins.find((j) => j.state === "joined"));
    expect(done).toMatchObject({ localProjectId: `shared-${invite.projectId}`, workspace: { kind: "github", reused: false } });
    expect(text(path.join(reposB, "private", "README.md"))).toBe("hello\n");
  });

  it("waits for the Orqestra sign-in and resumes after it, also after a restart", async () => {
    const server = new FakeSupabase();
    const a = computer("sa", server);
    const b = computer("sb", server, { reposFolder: () => path.join(tmp, `repos-${crypto.randomUUID()}`), spawnGit: gitSpawner(() => gitEnv) });
    const invite = await invited(server, a, b, { name: "Later" });
    await b.service.signOut();
    // A join kept from before (the person pressed Accept & Join Project, then the session ended).
    new JoinStore(path.join(b.dir, "joins.json")).put({
      inviteId: invite.id, sharedProjectId: null, projectName: "Later", state: "needs_sign_in", step: "membership", message: "", retryable: true,
      role: null, localProjectId: null, workspace: null, userId: null, startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    });
    const restarted = b.restart();
    expect(restarted.view()).toMatchObject({ status: "signed_out", joins: [{ state: "needs_sign_in", projectName: "Later" }] });
    expect(server.members.some((m) => m.team_id === invite.teamId && m.user_id === server.users.get("bob@example.test"))).toBe(false);
    await restarted.sendCode("bob@example.test", { mode: "sign_in" });
    await restarted.verifyCode("123 456");
    const done = await until(() => restarted.view().joins.find((j) => j.state === "joined"));
    expect(done).toMatchObject({ localProjectId: `shared-${invite.projectId}`, role: "member", workspace: { kind: "files" } });
  });

  it("stops with a clear message when the invitation was withdrawn, and creates nothing", async () => {
    const server = new FakeSupabase();
    const a = computer("ra", server);
    const b = computer("rb", server);
    const invite = await invited(server, a, b, { name: "Gone" });
    await a.service.revokeProjectInvite(invite.id);
    const { join, view } = await b.service.joinProject(invite.id);
    expect(join).toMatchObject({ state: "failed", retryable: false, localProjectId: null });
    expect(join.message).toMatch(/cancelled that project invitation/);
    expect(view.teams).toEqual([]);
    expect(b.service.finishJoin(invite.id).joins).toEqual([]);
  });

  it("joins once when Accept & Join Project is pressed twice", async () => {
    const server = new FakeSupabase();
    const a = computer("da", server);
    const b = computer("db", server);
    const invite = await invited(server, a, b, { name: "Twice" });
    const [x, y] = await Promise.all([b.service.joinProject(invite.id), b.service.joinProject(invite.id)]);
    expect([x.join.state, y.join.state]).toEqual(["joined", "joined"]);
    const bob = server.users.get("bob@example.test");
    expect(server.members.filter((m) => m.team_id === invite.teamId && m.user_id === bob)).toHaveLength(1);
  });
});

// The path of a project made as "Orqestra Cloud": no GitHub, the files come with the invitation. Automatic sync is off here, so the test syncs itself.
describe("Accept & Join a Cloud project", () => {
  it("gives the invited person the files and later changes without a folder or repository", async () => {
    const server = new FakeSupabase();
    const mirrors = (who: string) => ({ workspaceDir: (id: string) => path.join(tmp, `mirror-${who}-${id}`), autoSync: false });
    const a = computer("ca", server, mirrors("a"));
    const b = computer("cb", server, mirrors("b"));
    await signIn(a.service, "ann@example.test");
    await signIn(b.service, "bob@example.test");
    const bobId = server.users.get("bob@example.test")!;
    await a.service.sendFriendRequest("bob_user");
    await b.service.refreshSocial();
    await b.service.respondFriend(b.service.view().friends[0]!.requestId, true);
    await a.service.refreshSocial();

    const config = { version: 1, type: "game-lobby", platforms: ["web"], hosting: "cloud" };
    const made = await a.service.createWorkspaceProject({ localProjectId: "local-a", name: "Cloud game", kind: "managed", config });
    const mine = a.service.workspaceFor("local-a")!.path;
    fs.writeFileSync(path.join(mine, "index.html"), "<h1>one</h1>\n");
    await a.service.pushWorkspace(made.sharedProjectId);
    await a.service.startProjectTogether({ friendUserId: bobId, sharedProjectId: made.sharedProjectId });
    await b.service.refreshSocial();
    const invite = b.service.view().projectInvites.find((i) => i.direction === "incoming")!;

    const { join } = await b.service.joinProject(invite.id);
    expect(join).toMatchObject({ state: "joined", sharedProjectId: made.sharedProjectId, role: "member", workspace: { kind: "managed", reused: false } });
    // What the project is comes with it: the same type and platforms on both computers.
    expect(b.service.view().teams[0]!.projects[0]!.config).toEqual(config);
    const theirs = join.workspace!.path!;
    expect(theirs).not.toBe(mine);
    expect(text(path.join(theirs, "index.html"))).toBe("<h1>one</h1>\n");

    fs.writeFileSync(path.join(mine, "index.html"), "<h1>two</h1>\n");
    await a.service.pushWorkspace(made.sharedProjectId);
    await b.service.syncWorkspace(made.sharedProjectId);
    expect(text(path.join(theirs, "index.html"))).toBe("<h1>two</h1>\n");
  });
});
