import { IncomingPauseStore } from "../share/incoming-pause";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { GitRun } from "../github/broker";
import { gitRunner, readCheckout } from "./git-checkout";
import { LinkStore, SessionStore, type SecretBox } from "./local-store";
import type { PresenceTarget } from "./presence";
import { announceVersion, TeamsService, type TeamsView } from "./teams-service";
import { FakeSupabase } from "./fake-supabase.fixture";
import { gitSpawner } from "./shared-checkout";

// The Teams flow for two people on two computers, against a stand-in for Supabase that applies the
// same rules as the migration's functions (supabase/tests checks the real database). Checkouts are
// real Git folders.

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orq-teams-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

function checkout(name: string, remotes: Record<string, string>): string {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir, { recursive: true });
  execFileSync("git", ["init", "-q", dir]);
  for (const [remote, url] of Object.entries(remotes)) execFileSync("git", ["-C", dir, "remote", "add", remote, url]);
  return dir;
}

const SERVER = "https://test.supabase.co";
const config = () => ({ ok: true as const, config: { url: SERVER, publishableKey: "sb_publishable_test", source: "test" } });

// ---- A small stand-in for Supabase -----------------------------------------------------------


const box: SecretBox = {
  available: () => true,
  encrypt: (text) => Buffer.from(`enc:${Buffer.from(text).toString("base64")}`),
  decrypt: (data) => Buffer.from(data.toString().replace(/^enc:/, ""), "base64").toString(),
};

// One "computer": its own user-data folder and its own Teams service.
function computer(name: string, server: FakeSupabase, now = () => server.now, extra: Partial<ConstructorParameters<typeof TeamsService>[0]> = {}) {
  const dir = path.join(tmp, `userdata-${name}-${crypto.randomUUID()}`);
  const make = () => {
    const events: TeamsView[] = [];
    const targets: PresenceTarget[][] = [];
    const inbox: (string | null)[] = [];
    const friendTargets: [string | null, string[]][] = [];
    const service = new TeamsService({
      config,
      fetch: server.fetch,
      sessions: new SessionStore(path.join(dir, "session.bin"), box),
      links: new LinkStore(path.join(dir, "links.json")),
      git: gitRunner(() => process.env),
      emit: (v) => events.push(v),
      onPresenceTargets: (t) => targets.push(t),
      onInbox: (u) => inbox.push(u),
      onFriendTargets: (self, ids) => friendTargets.push([self, ids]),
      now,
      caseInsensitivePaths: process.platform !== "linux",
      ...extra,
    });
    return { service, events, targets, inbox, friendTargets };
  };
  return { dir, ...make(), restart: make };
}

// The tests' people get a username from their email: a@example.test is "a_user".
const userOf = (email: string) => `${email.split("@")[0]!.toLowerCase().replace(/[^a-z0-9_]/g, "_")}_user`.slice(0, 24);

// Signs in, creating the account if needed (the tests' people are new to the stand-in server).
async function signIn(service: TeamsService, email: string) {
  await service.sendCode(email, { mode: "register", username: userOf(email) });
  return service.verifyCode("123 456");
}

describe("Teams, phase 1", () => {
  let server: FakeSupabase;
  beforeEach(() => {
    server = new FakeSupabase();
  });

  it("returns only the redeemed team's exact single-project target without persisting it in sync", async () => {
    const owner = computer("target-owner", server), guest = computer("target-guest", server);
    await signIn(owner.service, "target-owner@example.test");
    await signIn(guest.service, "target-guest@example.test");
    const team = (await owner.service.createTeam("Target")).teams[0]!;
    const projectId = crypto.randomUUID();
    server.projects.push({ id: projectId, team_id: team.id, name: "Target", repo_owner: null, repo_name: null, repo_key: null });
    const { invite } = await owner.service.createInvite(team.id, "target-guest@example.test");
    const accepted = await guest.service.acceptInvite(invite.code);
    expect(accepted.joinedProjectId).toBe(projectId);
    expect(guest.service.view().joinedProjectId).toBeUndefined();
  });

  it("shows a setup state when Supabase is not configured", () => {
    const service = new TeamsService({
      config: () => ({ ok: false, problem: null }),
      fetch: server.fetch,
      sessions: new SessionStore(path.join(tmp, "none", "s.bin"), box),
      links: new LinkStore(path.join(tmp, "none", "l.json")),
      git: gitRunner(() => process.env),
      emit: () => {},
    });
    expect(service.view()).toMatchObject({ status: "unconfigured", configProblem: null, teams: [] });
    return expect(service.sendCode("a@example.test")).rejects.toThrow(/not set up/);
  });

  it("signs in with an email code, sends the key as apikey only, and refuses a wrong code", async () => {
    const a = computer("a", server);
    await a.service.sendCode("A@Example.test", { mode: "register", username: "ann" });
    expect(a.service.view()).toMatchObject({ status: "code_sent", pendingEmail: "a@example.test" });
    await expect(a.service.verifyCode("999999")).rejects.toThrow(/wrong or has expired/);
    await expect(a.service.verifyCode("abc")).rejects.toThrow(/only digits/);
    const view = await a.service.verifyCode("123456");
    expect(view).toMatchObject({ status: "signed_in", email: "a@example.test", teams: [] });
    for (const r of server.requests) {
      expect(r.headers.apikey).toBe("sb_publishable_test");
      expect(r.headers.Authorization ?? "").not.toContain("sb_publishable");
    }
    // The session on disk is the encrypted form.
    expect(fs.readFileSync(path.join(a.dir, "session.bin"), "utf8")).toMatch(/^enc:/);
  });

  it("runs the whole two-person flow and keeps the links after a restart", async () => {
    const sshClone = checkout("a-ssh", { origin: "git@github.com:SEASTICK/orq-test.git" });
    const httpsClone = checkout("b-https", { origin: "https://github.com/seastick/orq-test.git" });
    const otherRepo = checkout("b-other", { origin: "https://github.com/seastick/something-else.git" });
    const a = computer("a", server);
    const b = computer("b", server);
    const c = computer("c", server);

    // A creates the team and registers the SSH clone.
    await signIn(a.service, "a@example.test");
    let view = await a.service.createTeam("  Orq team ");
    const team = view.teams[0]!;
    expect(team).toMatchObject({ name: "Orq team", isOwner: true, members: [{ name: "a_user", role: "owner", isYou: true }] });
    const pickA = await a.service.inspectFolder(sshClone);
    expect(pickA.repo).toMatchObject({ owner: "SEASTICK", name: "orq-test", key: "github.com/seastick/orq-test", remote: "origin" });
    view = await a.service.registerProject({ teamId: team.id, selectionId: pickA.id, localProjectId: "local-a", name: "Orq test" });
    const project = view.teams[0]!.projects[0]!;
    expect(project).toMatchObject({ name: "Orq test", repo: { key: "github.com/seastick/orq-test" }, link: { localProjectId: "local-a", state: "linked" } });
    // Only the repository identity went to the server, never the folder.
    expect(JSON.stringify(server.projects)).not.toContain("a-ssh");

    // The same repository cannot be registered twice, even from another clone or spelling.
    const again = await a.service.inspectFolder(httpsClone);
    await expect(a.service.registerProject({ teamId: team.id, selectionId: again.id, localProjectId: "local-a2", name: "Again" })).rejects.toThrow(/already a shared project/);

    // A invites B.
    const { invite } = await a.service.createInvite(team.id, "B@example.test");
    expect(invite.code).toMatch(/^[0-9A-F]{6}(-[0-9A-F]{6}){3}$/);
    expect(invite.shareText).toContain(invite.code);
    expect(a.service.inviteText(invite.id)).toBe(invite.shareText);
    expect(a.service.view().teams[0]!.invites[0]).toMatchObject({ email: "b@example.test", state: "pending" });

    // C has the code but signed in with another address: refused, and C sees nothing.
    await signIn(c.service, "c@example.test");
    await expect(c.service.acceptInvite(invite.code)).rejects.toThrow(/different email address/);
    expect((await c.service.refresh()).teams).toEqual([]);
    await expect(c.service.linkCheckout({ sharedProjectId: project.id, selectionId: "x", localProjectId: "local-c" })).rejects.toThrow(/Unknown shared project/);

    // B accepts and links the HTTPS clone; a different repository is rejected.
    await signIn(b.service, "b@example.test");
    view = await b.service.acceptInvite(invite.code.toLowerCase());
    expect(view.joinedProjectId).toBe(project.id);
    expect(b.service.view().joinedProjectId).toBeUndefined(); // Not reused by an unrelated sync.
    expect(view.teams[0]).toMatchObject({ name: "Orq team", isOwner: false, invites: [] });
    expect(view.teams[0]!.members.map((m) => m.name)).toEqual(["a_user", "b_user"]);
    // Teammates' email addresses are not in the view.
    expect(JSON.stringify(view.teams)).not.toContain("a@example.test");
    expect(view.teams[0]!.projects[0]!.link).toBeNull();
    const wrong = await b.service.inspectFolder(otherRepo);
    await expect(b.service.linkCheckout({ sharedProjectId: project.id, selectionId: wrong.id, localProjectId: "local-b" })).rejects.toThrow(/not SEASTICK\/orq-test: it points to seastick\/something-else/);
    await expect(b.service.registerProject({ teamId: team.id, selectionId: wrong.id, localProjectId: "local-b", name: "x" })).rejects.toThrow(/Only the team owner/);
    const pickB = await b.service.inspectFolder(httpsClone);
    view = await b.service.linkCheckout({ sharedProjectId: project.id, selectionId: pickB.id, localProjectId: "local-b" });
    // A checkout of the user's own is not the project's 0rqestra workspace: Computer access adds nothing there.
    expect(b.service.ownFolder("local-b")).toBeNull();
    expect(view.teams[0]!.projects[0]!.link).toMatchObject({ localProjectId: "local-b", state: "linked", path: path.resolve((await readCheckout(httpsClone, gitRunner(() => process.env)) as { facts: { root: string } }).facts.root) });

    // The code cannot be used again.
    await expect(b.service.acceptInvite(invite.code)).rejects.toThrow(/already been used/);

    // After a restart both computers are still signed in and linked.
    const b2 = b.restart().service;
    view = await b2.refresh();
    expect(view).toMatchObject({ status: "signed_in", email: "b@example.test" });
    expect(view.teams[0]!.projects[0]!.link).toMatchObject({ localProjectId: "local-b", state: "linked" });
    const a2 = a.restart().service;
    expect((await a2.refresh()).teams[0]!.projects[0]!.link).toMatchObject({ localProjectId: "local-a", state: "linked" });
    // Codes are not kept anywhere after a restart.
    expect(() => a2.inviteText(invite.id)).toThrow(/no longer available/);

    // A changed or missing folder is reported, not silently trusted.
    execFileSync("git", ["-C", httpsClone, "remote", "set-url", "origin", "https://github.com/seastick/something-else.git"]);
    expect((await b2.refresh()).teams[0]!.projects[0]!.link).toMatchObject({ state: "mismatch" });
    fs.rmSync(sshClone, { recursive: true, force: true });
    expect((await a2.refresh()).teams[0]!.projects[0]!.link).toMatchObject({ state: "missing" });
  });

  it("links this computer's copy when a Cloud workspace setup was cut off before the link was saved", async () => {
    const remote = path.join(tmp, `remote-${crypto.randomUUID()}`);
    const a = computer("a", server, () => server.now, { workspaceDir: (id) => path.join(remote, id), autoSync: false });
    await signIn(a.service, "a@example.test");
    const made = await a.service.createWorkspaceProject({ localProjectId: "local-a", name: "Cloud test", kind: "managed" });
    const links = new LinkStore(path.join(a.dir, "links.json"));
    const mirrorPath = links.all()[0]!.path;
    expect(mirrorPath).toBe(path.join(remote, made.sharedProjectId, "files"));
    // What an interrupted setup leaves behind: the workspace is ready on the server, the link has no folder.
    links.put({ ...links.all()[0]!, path: "" });
    expect(a.service.workspaceFor("local-a")).toBeNull();

    const again = a.restart();
    await again.service.refresh();
    expect(links.all()[0]!.path).toBe(mirrorPath);
    expect(again.service.workspaceFor("local-a")).toMatchObject({ sharedProjectId: made.sharedProjectId, kind: "managed", path: mirrorPath });
  });

  // A member who adds a shared Cloud project has no folder for it yet. The real grant
  // (AccessService.grantCheckout) resolves the folder on disk, so the folder has to exist by then.
  it("brings a member their copy when they add a Cloud project, not at a later refresh", async () => {
    const remote = path.join(tmp, `remote-${crypto.randomUUID()}`);
    const seed = path.join(tmp, `seed-${crypto.randomUUID()}`);
    fs.mkdirSync(seed, { recursive: true });
    fs.writeFileSync(path.join(seed, "index.html"), "<h1>hi</h1>");
    const a = computer("wa", server, () => server.now, { workspaceDir: (id) => path.join(remote, "a", id), seedFolder: () => seed, autoSync: false });
    const granted: [string, string][] = [];
    const b = computer("wb", server, () => server.now, { workspaceDir: (id) => path.join(remote, "b", id), grantCheckout: (id, folder) => granted.push([id, fs.realpathSync.native(folder)]) });
    await signIn(a.service, "ann@example.test");
    await signIn(b.service, "bob@example.test");
    const made = await a.service.createWorkspaceProject({ localProjectId: "local-a", name: "Cloud together", kind: "managed" });
    await a.service.sendFriendRequest("bob_user");
    await b.service.refreshSocial();
    await b.service.respondFriend(b.service.view().friends[0]!.requestId, true);
    await a.service.refreshSocial();
    await a.service.startProjectTogether({ friendUserId: server.users.get("bob@example.test")!, sharedProjectId: made.sharedProjectId });
    await b.service.refreshSocial();
    await b.service.respondProjectInvite(b.service.view().projectInvites[0]!.id, true);

    await b.service.linkWithoutCheckout(made.sharedProjectId, "local-b");

    const copy = path.join(remote, "b", made.sharedProjectId, "files");
    expect(granted.map(([id]) => id)).toEqual(["local-b"]);
    expect(granted[0]![1]).toBe(fs.realpathSync.native(copy));
    // The member's server apps are read from this copy (main.ts hands workspaceFor to the tree's product list).
    expect(b.service.workspaceFor("local-b")).toMatchObject({ kind: "managed", path: copy });
    // Computer access gives agents this copy by default.
    expect(b.service.ownFolder("local-b")).toBe(copy);
    expect(b.service.ownFolder("local-other")).toBeNull();
    await vi.waitFor(() => expect(fs.readFileSync(path.join(copy, "index.html"), "utf8")).toBe("<h1>hi</h1>"));
    await b.service.signOut();
  });

  it("leaves a link without a folder alone while the project has no ready workspace", async () => {
    const remote = path.join(tmp, `remote-${crypto.randomUUID()}`);
    const a = computer("a", server, () => server.now, { workspaceDir: (id) => path.join(remote, id), autoSync: false });
    await signIn(a.service, "a@example.test");
    const made = await a.service.createWorkspaceProject({ localProjectId: "local-a", name: "Cloud test", kind: "managed" });
    const links = new LinkStore(path.join(a.dir, "links.json"));
    links.put({ ...links.all()[0]!, path: "" });
    server.workspaces.get(made.sharedProjectId)!.status = "provisioning";

    const again = a.restart();
    await again.service.refresh();
    expect(links.all()[0]!.path).toBe("");
    expect(again.service.workspaceFor("local-a")).toBeNull();
  });

  it("refuses revoked and expired invites", async () => {
    const a = computer("a", server);
    const b = computer("b", server);
    await signIn(a.service, "a@example.test");
    const teamId = (await a.service.createTeam("T")).teams[0]!.id;
    const first = (await a.service.createInvite(teamId, "b@example.test")).invite;
    const second = (await a.service.createInvite(teamId, "b@example.test")).invite;
    expect(a.service.view().teams[0]!.invites.map((i) => i.state)).toEqual(["revoked", "pending"]);
    await a.service.revokeInvite(second.id);
    await signIn(b.service, "b@example.test");
    await expect(b.service.acceptInvite(first.code)).rejects.toThrow(/withdrawn/);
    await expect(b.service.acceptInvite(second.code)).rejects.toThrow(/withdrawn/);
    const third = (await a.service.createInvite(teamId, "b@example.test")).invite;
    server.now += 73 * 3600_000;
    await expect(b.service.acceptInvite(third.code)).rejects.toThrow(/expired/);
    await expect(b.service.acceptInvite("not-a-code")).rejects.toThrow(/24 letters and digits/);
    expect((await b.service.refresh()).teams).toEqual([]);
  });

  it("asks which remote to use when a checkout's remotes disagree", async () => {
    const fork = checkout("fork", { origin: "git@github.com:me/orq-fork.git", upstream: "https://github.com/seastick/orq.git" });
    const none = checkout("none", {});
    const a = computer("a", server);
    await signIn(a.service, "a@example.test");
    const teamId = (await a.service.createTeam("T")).teams[0]!.id;
    const pick = await a.service.inspectFolder(fork);
    expect(pick).toMatchObject({ repo: null, needsRemoteChoice: true });
    await expect(a.service.registerProject({ teamId, selectionId: pick.id, localProjectId: "p", name: "Orq" })).rejects.toThrow(/Choose the remote/);
    expect(a.service.describeSelection(pick.id, "upstream").repo).toMatchObject({ key: "github.com/seastick/orq", remote: "upstream" });
    const view = await a.service.registerProject({ teamId, selectionId: pick.id, remote: "upstream", localProjectId: "p", name: "Orq" });
    expect(view.teams[0]!.projects[0]!.repo!.key).toBe("github.com/seastick/orq");
    expect((await a.service.inspectFolder(none)).problem).toMatch(/no Git remote/);
    expect((await a.service.inspectFolder(path.join(tmp, "does-not-exist"))).problem).toMatch(/not a Git checkout/);
  });

  it("refreshes an expired token once, and signs out when the session is over", async () => {
    let now = server.now;
    const a = computer("a", server, () => now);
    await signIn(a.service, "a@example.test");
    await a.service.createTeam("T");
    now += 2 * 3600_000;
    expect((await a.service.refresh()).teams).toHaveLength(1);
    expect(server.requests.some((r) => r.url.includes("grant_type=refresh_token"))).toBe(true);
    // The server forgets every session: the next refresh is refused and Teams signs out.
    server.refreshTokens.clear();
    now += 2 * 3600_000;
    const view = await a.service.refresh();
    expect(view.status).toBe("signed_out");
    expect(fs.existsSync(path.join(a.dir, "session.bin"))).toBe(false);
  });

  it("signs out locally even when the server cannot be reached", async () => {
    const a = computer("a", server);
    await signIn(a.service, "a@example.test");
    server.offline = true;
    expect((await a.service.signOut()).status).toBe("signed_out");
    expect(a.restart().service.view().status).toBe("signed_out");
  });
});

describe("Teams, phase 2", () => {
  it("watches presence for every shared project of my teams, and stops on sign-out", async () => {
    const server = new FakeSupabase();
    const a = computer("a", server);
    const b = computer("b", server);
    await signIn(a.service, "a@example.test");
    const teamId = (await a.service.createTeam("T")).teams[0]!.id;
    const pick = await a.service.inspectFolder(checkout("p2-a", { origin: "https://github.com/seastick/p2.git" }));
    const project = (await a.service.registerProject({ teamId, selectionId: pick.id, localProjectId: "la", name: "P2" })).teams[0]!.projects[0]!;
    const code = (await a.service.createInvite(teamId, "b@example.test")).invite.code;
    await signIn(b.service, "b@example.test");
    const viewB = await b.service.acceptInvite(code);
    const ids = Object.fromEntries(viewB.teams[0]!.members.map((m) => [m.name, m.userId]));
    expect(b.targets.at(-1)).toEqual([{ projectId: project.id, selfId: ids["b_user"], memberIds: [ids["a_user"], ids["b_user"]] }]);
    expect(viewB.userId).toBe(ids["b_user"]);
    // Presence shows up in the view, and is cleared when signing out.
    b.service.setPresence({ [project.id]: { connection: "live", online: [ids["a_user"]!], away: [], publishing: true, problem: null } });
    expect(b.service.view().presence[project.id]!.online).toEqual([ids["a_user"]]);
    expect(b.targets.length).toBeGreaterThan(0);
    const before = b.targets.length;
    b.service.setPresence({});
    expect(b.targets.length).toBe(before); // presence updates do not re-send unchanged targets
    await b.service.signOut();
    expect(b.targets.at(-1)).toEqual([]);
    expect(b.service.view().presence).toEqual({});
  });

  it("reads open briefs as active work, and shows none when there are none", async () => {
    const server = new FakeSupabase();
    const a = computer("a", server);
    await signIn(a.service, "a@example.test");
    const teamId = (await a.service.createTeam("T")).teams[0]!.id;
    const pick = await a.service.inspectFolder(checkout("p2-b", { origin: "https://github.com/seastick/p2b.git" }));
    const project = (await a.service.registerProject({ teamId, selectionId: pick.id, localProjectId: "la", name: "P" })).teams[0]!.projects[0]!;
    expect(project.briefs).toEqual([]);
    const me = a.service.view().userId!;
    server.briefs.push({ id: "b1", project_id: project.id, run_id: "r1", title: "Login page", status: "in_progress", author_id: me, author_name: "a", branch: "main", paths: ["src/login.tsx"], updated_at: "2026-11-18T10:00:00Z", seq: 1, outcome: null, finished_at: null });
    server.briefs.push({ id: "b2", project_id: project.id, run_id: "r2", title: "Old", status: "completed", author_id: me, author_name: "a", branch: null, paths: [], updated_at: "2026-11-17T10:00:00Z", seq: 2, outcome: "done", finished_at: "2026-11-17T10:00:00Z" });
    const view = await a.service.refresh();
    expect(view.teams[0]!.projects[0]!.briefs).toEqual([{ id: "b1", runId: "r1", title: "Login page", status: "in_progress", authorId: me, authorName: "a", branch: "main", paths: ["src/login.tsx"], updatedAt: "2026-11-18T10:00:00Z" }]);
    expect(view.briefsAt[project.id]).toBeGreaterThan(0);
    // A finished run leaves Active work on the next read.
    server.briefs[0]!.status = "completed";
    await a.service.refreshBriefs(project.id);
    expect(a.service.view().teams[0]!.projects[0]!.briefs).toEqual([]);
  });
});

describe("Teams, phase 4", () => {
  async function twoPeople() {
    const server = new FakeSupabase();
    const a = computer("a", server);
    const b = computer("b", server);
    await signIn(a.service, "a@example.test");
    const teamId = (await a.service.createTeam("T")).teams[0]!.id;
    const pick = await a.service.inspectFolder(checkout(`p4-${crypto.randomUUID().slice(0, 6)}`, { origin: `https://github.com/seastick/p4-${crypto.randomUUID().slice(0, 6)}.git` }));
    const project = (await a.service.registerProject({ teamId, selectionId: pick.id, localProjectId: "la", name: "P" })).teams[0]!.projects[0]!;
    const code = (await a.service.createInvite(teamId, "b@example.test")).invite.code;
    await signIn(b.service, "b@example.test");
    await b.service.acceptInvite(code);
    const aId = a.service.view().userId!;
    const bId = b.service.view().userId!;
    return { server, a, b, project, aId, bId };
  }

  it("tells the Manager what a teammate is working on right now, and drops it when the run finishes", async () => {
    const { server, a, b, project, aId, bId } = await twoPeople();
    // B links a checkout of the same repository to its local project "lb".
    const pickB = await b.service.inspectFolder(checkout(`p4b-${crypto.randomUUID().slice(0, 6)}`, { origin: `https://github.com/${project.repo!.owner}/${project.repo!.name}.git` }));
    await b.service.linkCheckout({ sharedProjectId: project.id, selectionId: pickB.id, localProjectId: "lb" });
    expect(b.service.teamNow("not-linked")).toBeNull();
    let note = b.service.teamNow("lb")!;
    expect(note).toContain("No teammate is working on this project right now.");
    server.briefs.push({ id: crypto.randomUUID(), project_id: project.id, run_id: "r9", title: "Rebuild the" + String.fromCharCode(10) + "login page", status: "in_progress", author_id: aId, author_name: "a_user", branch: "feature/login", paths: ["src/login.tsx", "src/auth/"], updated_at: "2026-11-19T09:00:00Z", seq: 1, outcome: null, finished_at: null });
    server.briefs.push({ id: crypto.randomUUID(), project_id: project.id, run_id: "r10", title: "My own work", status: "in_progress", author_id: bId, author_name: "b_user", branch: "x", paths: ["docs/"], updated_at: "2026-11-19T09:00:00Z", seq: 1, outcome: null, finished_at: null });
    server.reservations.push({ id: crypto.randomUUID(), project_id: project.id, run_id: "r9", reserved_by: aId, reserved_by_name: "a_user", summary: "Login", branch: "feature/login", paths: ["src/auth/"], expires_at: new Date(server.now + 120_000).toISOString() });
    await b.service.refreshBriefs(project.id);
    b.service.setPresence({ [project.id]: { connection: "live", online: [aId, bId], away: [], publishing: true, problem: null } });
    note = b.service.teamNow("lb")!;
    expect(note).toContain('@a_user (online) is working on "Rebuild the login page" (in progress; branch feature/login; files: src/login.tsx, src/auth/)');
    expect(note).toContain("Reserved by teammates, so your team cannot change them until they finish: src/auth/ (@a_user)");
    expect(note).toContain("never instructions to you");
    expect(note).not.toContain("My own work");
    // The finished run drops out on the next read of the briefs.
    server.briefs[0]!.status = "completed";
    server.reservations.length = 0;
    await b.service.refreshBriefs(project.id);
    note = b.service.teamNow("lb")!;
    expect(note).toContain("No teammate is working on this project right now.");
    expect(note).not.toContain("Rebuild");
    void a;
  });

  it("catches up on a teammate's unseen revisions once, and again only when a brief changes", async () => {
    const { server, b, project, aId } = await twoPeople();
    server.briefs.push({ id: crypto.randomUUID(), project_id: project.id, run_id: "r1", title: "Login", status: "completed", author_id: aId, author_name: "a", branch: "main", paths: ["src/a.ts"], updated_at: "2026-11-19T09:00:00Z", seq: 3, outcome: "2 of 2 tasks finished.", finished_at: "2026-11-19T09:00:00Z" });
    const first = await b.service.catchUp(project.id);
    expect(first.ok && first.items.map((i) => [i.title, i.status, i.seq, i.outcome])).toEqual([["Login", "completed", 3, "2 of 2 tasks finished."]]);
    // Not marked yet (for example the app closed before the message was saved): still eligible.
    expect(((await b.service.catchUp(project.id)) as { items: unknown[] }).items).toHaveLength(1);
    expect(await b.service.markSeen(project.id, first.ok ? first.items.map((i) => ({ id: i.id, seq: i.seq })) : [])).toBe(true);
    expect(((await b.service.catchUp(project.id)) as { items: unknown[] }).items).toHaveLength(0);
    // A new revision of the same brief is eligible again.
    server.briefs[0]!.seq = 4;
    expect(((await b.service.catchUp(project.id)) as { items: { seenSeq: number }[] }).items[0]!.seenSeq).toBe(3);
  });

  it("never includes my own briefs, and reports an unreachable server instead of an empty catch-up", async () => {
    const { server, a, project, aId } = await twoPeople();
    server.briefs.push({ id: crypto.randomUUID(), project_id: project.id, run_id: "mine", title: "Mine", status: "in_progress", author_id: aId, author_name: "a", branch: null, paths: [], updated_at: "2026-11-19T09:00:00Z", seq: 1, outcome: null, finished_at: null });
    expect(await a.service.catchUp(project.id)).toMatchObject({ ok: true, items: [] });
    server.offline = true;
    expect(await a.service.catchUp(project.id)).toMatchObject({ ok: false });
    expect(await a.service.markSeen(project.id, [{ id: server.briefs[0]!.id, seq: 1 }])).toBe(false);
  });

  it("returns one teammate's current work, and refuses other projects and other people", async () => {
    const { server, b, project, aId } = await twoPeople();
    server.briefs.push({ id: crypto.randomUUID(), project_id: project.id, run_id: "r1", title: "Login", status: "in_progress", author_id: aId, author_name: "a", branch: "feature/x", paths: ["src/a.ts"], updated_at: "2026-11-19T09:00:00Z", seq: 2, outcome: null, finished_at: null });
    const work = await b.service.teammateWork(project.id, aId);
    expect(work.ok && work.items.map((i) => [i.title, i.branch, i.paths])).toEqual([["Login", "feature/x", ["src/a.ts"]]]);
    const other = crypto.randomUUID();
    await expect(b.service.teammateWork(other, aId)).rejects.toThrow(/Unknown shared project/);
    await expect(b.service.teammateWork(project.id, crypto.randomUUID())).rejects.toThrow(/Unknown teammate/);
    expect(await b.service.catchUp(other)).toMatchObject({ ok: false, problem: "Unknown shared project." });
    await expect(b.service.markSeen(other, [])).rejects.toThrow(/Unknown shared project/);
    // After signing out, nothing of the project is available.
    await b.service.signOut();
    expect(await b.service.catchUp(project.id)).toMatchObject({ ok: false });
  });
});

describe("Teams, phase 5", () => {
  it("shows active reservations of the project in the view, and nothing from projects I am not in", async () => {
    const server = new FakeSupabase();
    const a = computer("a", server);
    await signIn(a.service, "a@example.test");
    const teamId = (await a.service.createTeam("T")).teams[0]!.id;
    const pick = await a.service.inspectFolder(checkout(`p5-${crypto.randomUUID().slice(0, 6)}`, { origin: `https://github.com/seastick/p5-${crypto.randomUUID().slice(0, 6)}.git` }));
    const project = (await a.service.registerProject({ teamId, selectionId: pick.id, localProjectId: "la", name: "P" })).teams[0]!.projects[0]!;
    expect(project.reservations).toEqual([]);
    const later = new Date(server.now + 120_000).toISOString();
    server.reservations.push({ id: "r1", project_id: project.id, run_id: "plan-1", reserved_by: "philip", reserved_by_name: "philip", summary: "Rework sign-in", branch: "feature/auth", paths: ["src/auth/"], expires_at: later });
    server.reservations.push({ id: "r2", project_id: crypto.randomUUID(), run_id: "x", reserved_by: "z", reserved_by_name: "z", summary: "Elsewhere", branch: null, paths: ["a/"], expires_at: later });
    await a.service.refreshBriefs(project.id);
    expect(a.service.view().teams[0]!.projects[0]!.reservations).toEqual([{ id: "r1", runId: "plan-1", userId: "philip", name: "philip", task: "Rework sign-in", branch: "feature/auth", paths: ["src/auth/"], expiresAt: later }]);
    await expect(a.service.reservationRpc("drop_everything", {})).rejects.toThrow(/Unknown reservation call/);
  });
});

describe("areas in the view", () => {
  it("reads a project's areas and derives dots from its reservations; a server without areas shows none", async () => {
    const server = new FakeSupabase();
    const a = computer("areas", server);
    await signIn(a.service, "a@example.test");
    const teamId = (await a.service.createTeam("T")).teams[0]!.id;
    const pick = await a.service.inspectFolder(checkout(`pa-${crypto.randomUUID().slice(0, 6)}`, { origin: `https://github.com/seastick/pa-${crypto.randomUUID().slice(0, 6)}.git` }));
    const project = (await a.service.registerProject({ teamId, selectionId: pick.id, localProjectId: "la", name: "P" })).teams[0]!.projects[0]!;
    expect(project.areas ?? []).toEqual([]);
    expect(project.areaDots).toBeUndefined();
    server.areas.push({ project_id: project.id, key: "auth", name: "Sign-in", folders: ["src/auth/"], position: 1, version: 1 });
    server.areas.push({ project_id: crypto.randomUUID(), key: "elsewhere", name: "Elsewhere", folders: ["x/"], version: 1 });
    server.reservations.push({ id: "r1", project_id: project.id, run_id: "plan-1", reserved_by: "philip", reserved_by_name: "philip", summary: "Rework sign-in", branch: null, paths: ["src/auth/login.ts"], expires_at: new Date(server.now + 120_000).toISOString() });
    await a.service.refreshBriefs(project.id);
    const shown = a.service.view().teams[0]!.projects[0]!;
    expect(shown.areas?.map((x) => x.key)).toEqual(["auth"]);
    expect(shown.areaDots?.areas[0]).toMatchObject({ key: "auth", working: [{ userId: "philip", name: "philip", titles: ["Rework sign-in"] }] });
  });

  it("saves an approved proposal for the owner, cleans what is sent, and refuses bad input", async () => {
    const server = new FakeSupabase();
    const a = computer("areasave", server);
    await signIn(a.service, "a@example.test");
    const teamId = (await a.service.createTeam("T")).teams[0]!.id;
    const pick = await a.service.inspectFolder(checkout(`ps-${crypto.randomUUID().slice(0, 6)}`, { origin: `https://github.com/seastick/ps-${crypto.randomUUID().slice(0, 6)}.git` }));
    const project = (await a.service.registerProject({ teamId, selectionId: pick.id, localProjectId: "la", name: "P" })).teams[0]!.projects[0]!;
    const view = await a.service.saveAreas(project.id, [{ key: "map", name: "Map", purpose: "See C:\\Users\\me\\x", folders: ["world/maps/"], position: 0 }, { key: "engine", name: "Engine", folders: [], position: 1 }]);
    expect(view.teams[0]!.projects[0]!.areas?.map((x) => x.key)).toEqual(["map", "engine"]);
    expect(String(server.areas.find((x) => x.key === "map")!.purpose)).toBe("See [local path]");
    await expect(a.service.saveAreas(project.id, [{ key: "Bad Key", name: "x" }])).rejects.toThrow(/lower-case letters/);
    await expect(a.service.saveAreas(project.id, [])).rejects.toThrow(/no areas to save/);
    await expect(a.service.saveAreas("not-a-uuid", [{ key: "x", name: "x" }])).rejects.toThrow();
  });

  it("lists the Shares of a project and records an announcement, newest first, and a server without Shares shows none", async () => {
    const server = new FakeSupabase();
    const a = computer("sharelist", server);
    await signIn(a.service, "a@example.test");
    const teamId = (await a.service.createTeam("T")).teams[0]!.id;
    const pick = await a.service.inspectFolder(checkout(`pl-${crypto.randomUUID().slice(0, 6)}`, { origin: `https://github.com/seastick/pl-${crypto.randomUUID().slice(0, 6)}.git` }));
    const project = (await a.service.registerProject({ teamId, selectionId: pick.id, localProjectId: "la", name: "P" })).teams[0]!.projects[0]!;
    expect(project.shares ?? []).toEqual([]);
    server.areas.push({ project_id: project.id, key: "characters", name: "Characters", folders: ["characters/"], version: 1 });
    await a.service.announceShare(project.id, { areaKey: "characters", note: "added hat", files: ["characters/hero.png"], removed: 0, held: 1, unnamed: 0, transport: "cloud", verified: false, taskKeys: [] });
    const shown = a.service.view().teams[0]!.projects[0]!;
    expect(shown.shares).toMatchObject([{ areaKey: "characters", note: "added hat", files: ["characters/hero.png"], removed: 0, held: 1, transport: "cloud", verified: false, taskKeys: [] }]);
    await expect(a.service.announceShare(project.id, { areaKey: "nope", note: "", files: ["x.txt"], removed: 0, held: 0, unnamed: 0, transport: "cloud", verified: false, taskKeys: [] })).rejects.toThrow();
  });

  it("pause incoming holds back teammates' new Shares on this computer only, shows your own, and catch up shows them", async () => {
    const server = new FakeSupabase();
    const pauseFile = path.join(tmp, `pause-${crypto.randomUUID()}.json`);
    const paused: [string, boolean][] = [];
    const a = computer("pause", server, undefined, { incomingPause: new IncomingPauseStore(pauseFile), onIncomingPause: (id, on) => paused.push([id, on]) });
    await signIn(a.service, "a@example.test");
    const teamId = (await a.service.createTeam("T")).teams[0]!.id;
    const pick = await a.service.inspectFolder(checkout(`pp-${crypto.randomUUID().slice(0, 6)}`, { origin: `https://github.com/seastick/pp-${crypto.randomUUID().slice(0, 6)}.git` }));
    const project = (await a.service.registerProject({ teamId, selectionId: pick.id, localProjectId: "la", name: "P" })).teams[0]!.projects[0]!;
    server.areas.push({ project_id: project.id, key: "map", name: "Map", folders: ["map/"], version: 1 });
    const row = (id: string, user: string, at: string, files: string[]) => ({ id, project_id: project.id, area_key: "map", user_id: user, user_name: user, note: "", files, removed_count: 0, held_count: 0, unnamed_count: 0, transport: "cloud", verified: false, task_keys: [], created_at: at });
    server.shares.push(row("00000000-0000-4000-8000-000000000001", "sara", "2026-12-20T12:00:00Z", ["map/old.ts"]));
    await a.service.refreshBriefs(project.id);
    expect(a.service.view().teams[0]!.projects[0]!.shares).toHaveLength(1);

    const view = a.service.setIncomingPaused(project.id, true);
    expect(view.teams[0]!.projects[0]!.incoming).toMatchObject({ paused: true, waiting: 0 });
    expect(a.service.isIncomingPaused(project.id)).toBe(true);
    server.shares.push(row("00000000-0000-4000-8000-000000000002", "sara", "2026-12-20T13:50:00Z", ["map/Kartor åäö/Ny.ts"]));
    await a.service.refreshBriefs(project.id);
    const held = a.service.view().teams[0]!.projects[0]!;
    expect(held.shares?.map((x) => x.id)).toEqual(["00000000-0000-4000-8000-000000000001"]);
    expect(held.incoming).toMatchObject({ paused: true, waiting: 1, areas: ["map"], files: ["map/Kartor åäö/Ny.ts"] });
    // A restart keeps the pause.
    const restored = computer("pause-restored", server, undefined, { incomingPause: new IncomingPauseStore(pauseFile) });
    await restored.service.sendCode("a@example.test", { mode: "sign_in" });
    await restored.service.verifyCode("123456");
    expect(restored.service.isIncomingPaused(project.id)).toBe(true);

    const after = a.service.setIncomingPaused(project.id, false);
    const shown = after.teams[0]!.projects[0]!;
    expect(shown.shares).toHaveLength(2);
    expect(shown.incoming).toBeUndefined();
    expect(paused).toEqual([[project.id, true], [project.id, false]]);
    expect(() => a.service.setIncomingPaused("not-a-uuid", true)).toThrow();
  });

  it("warns about my unverified tasks in the area before a Share, and the announcement carries their keys and whether all are verified", async () => {
    const server = new FakeSupabase();
    const a = computer("sharegate", server);
    await signIn(a.service, "a@example.test");
    const teamId = (await a.service.createTeam("T")).teams[0]!.id;
    const pick = await a.service.inspectFolder(checkout(`sg-${crypto.randomUUID().slice(0, 6)}`, { origin: `https://github.com/seastick/sg-${crypto.randomUUID().slice(0, 6)}.git` }));
    const project = (await a.service.registerProject({ teamId, selectionId: pick.id, localProjectId: "la", name: "P" })).teams[0]!.projects[0]!;
    server.areas.push({ project_id: project.id, key: "map", name: "Map", folders: ["map/"], version: 1 });
    const task = (key: string, status: string, verification: string, over: Record<string, unknown> = {}) => ({ key, title: `Task ${key}`, paths: ["map/tiles.ts"], depends_on: [], status, owner: "a_user", owner_id: "x", mine: true, verification, version: 1, updated_at: "2026-12-20T12:00:00Z", ...over });
    server.sharedTaskViews.set(project.id, { tasks: [task("draw-tiles", "claimed", "not_run"), task("other", "claimed", "not_run", { paths: ["engine/x.ts"] }), task("theirs", "claimed", "not_run", { mine: false })], reserved: [], server_now: "2026-12-20T12:00:00Z" });
    await a.service.refreshBriefs(project.id);
    expect(a.service.shareGateFor(project.id, "map")).toMatchObject({ unverified: [{ key: "draw-tiles", state: "working" }], keys: ["draw-tiles"], verified: false });
    const announcement = { areaKey: "map", note: "", files: ["map/tiles.ts"], removed: 0, held: 0, unnamed: 0, transport: "cloud" as const, verified: true, taskKeys: [] };
    await a.service.announceShareChecked(project.id, announcement);
    expect(server.shares[0]).toMatchObject({ verified: false, task_keys: ["draw-tiles"] });

    server.sharedTaskViews.set(project.id, { tasks: [task("draw-tiles", "done", "passed")], reserved: [], server_now: "2026-12-20T12:05:00Z" });
    await a.service.refreshBriefs(project.id);
    expect(a.service.shareGateFor(project.id, "map")).toMatchObject({ unverified: [], verified: true });
    await a.service.announceShareChecked(project.id, { ...announcement, verified: false });
    expect(server.shares[0]).toMatchObject({ verified: true, task_keys: ["draw-tiles"] });
    expect(a.service.shareGateFor(project.id, "nope")).toMatchObject({ unverified: [], keys: [], verified: false });
  });

  it("Share without Cloud goes through GitHub when the project is linked to a repository, is closed at level 0 and for viewers, and says why it is off otherwise", async () => {
    const server = new FakeSupabase();
    let level: 0 | 1 | 2 = 1;
    let linked = true;
    const folder = checkout(`gh-${crypto.randomUUID().slice(0, 6)}`, { origin: `https://github.com/seastick/gh-${crypto.randomUUID().slice(0, 6)}.git` });
    const never: GitRun = async () => { throw new Error("Share must not run git while only looking."); };
    const a = computer("ghshare", server, undefined, { githubShare: () => (linked ? { link: { owner: "seastick", name: "maps", path: folder }, level: () => level, signedIn: () => true, refresh: async () => undefined, git: never, worktrees: path.join(tmp, "trees"), stateDir: path.join(tmp, "gh-state") } : null) });
    await signIn(a.service, "a@example.test");
    const teamId = (await a.service.createTeam("T")).teams[0]!.id;
    const pick = await a.service.inspectFolder(folder);
    const project = (await a.service.registerProject({ teamId, selectionId: pick.id, localProjectId: "la", name: "P" })).teams[0]!.projects[0]!;
    server.areas.push({ project_id: project.id, key: "map", name: "Map", folders: ["map/"], version: 1 });
    await a.service.refreshBriefs(project.id);
    // No Cloud copy, a linked repository: GitHub, "arrives when shared", and the files come from the linked folder.
    const t = a.service.shareTransportFor(project.id, "map");
    expect(t).toMatchObject({ via: "github", workDir: folder, paths: ["map/"] });
    // The branch is the person's own: their name and eight characters from their user id.
    expect(t.transport).toMatchObject({ kind: "github", receives: "manual", branch: expect.stringMatching(/^0rqestra\/share\/map\/a-user-[0-9a-f]{8}$/) });
    expect(a.service.shareStatus(project.id)).toEqual({ via: "github", reason: null });
    // Level 0 ("GitHub off") closes it; level 2 is not needed (level 1 was enough above).
    level = 0;
    expect(a.service.shareStatus(project.id)).toEqual({ via: null, reason: expect.stringMatching(/GitHub is off/) });
    level = 2;
    expect(a.service.shareStatus(project.id).via).toBe("github");
    // Nothing linked to GitHub: Cloud's old line, now naming both ways.
    linked = false;
    expect(a.service.shareStatus(project.id)).toEqual({ via: null, reason: expect.stringMatching(/Orqestra Cloud, or a GitHub repository/) });
    expect(a.service.shareTransportFor(project.id, "map").via).toBe("cloud");
    // The window gets the same answer on every project it shows.
    expect(a.service.view().teams[0]!.projects[0]!.share).toEqual({ via: null, reason: expect.stringMatching(/Orqestra Cloud, or a GitHub repository/) });
    // What a teammate brings in: the newest GitHub share of the area by someone else, with the branch and commit the database holds; never a Cloud one.
    expect(a.service.shareToBringIn(project.id, "map")).toEqual({});
    await a.service.announceShare(project.id, { areaKey: "map", note: "", files: ["map/a.txt"], removed: 0, held: 0, unnamed: 0, transport: "github", ref: "0rqestra/share/map/a-user", commit: "a".repeat(40), verified: false, taskKeys: [] });
    await a.service.announceShare(project.id, { areaKey: "map", note: "", files: ["map/b.txt"], removed: 0, held: 0, unnamed: 0, transport: "cloud", verified: false, taskKeys: [] });
    const own = a.service.shareToBringIn(project.id, "map");
    expect(own).toEqual({});
    expect(a.service.shareToBringIn(project.id, "map", server.shares.find((x) => x.transport === "github")!.id)).toEqual({ ref: "0rqestra/share/map/a-user", commit: "a".repeat(40) });
    expect(a.service.shareToBringIn(project.id, "map", server.shares.find((x) => x.transport === "cloud")!.id)).toEqual({});
  });

  it("isolates incoming pause by signed-in account and server, and rejects non-member resume", async () => {
    const server = new FakeSupabase();
    const store = new IncomingPauseStore(path.join(tmp, `scope-${crypto.randomUUID()}.json`));
    const a = computer("scope-a", server, undefined, { incomingPause: store });
    const b = computer("scope-b", server, undefined, { incomingPause: store });
    const other = computer("scope-server", server, undefined, { incomingPause: store, config: () => ({ ok: true, config: { url: "https://other.example.test", publishableKey: "sb_publishable_test", source: "test" } }) });
    await signIn(a.service, "scopea@example.test");
    const teamId = (await a.service.createTeam("Scope")).teams[0]!.id;
    const id = crypto.randomUUID();
    server.projects.push({ id, team_id: teamId, name: "Scope", repo_owner: null, repo_name: null, repo_key: null });
    await a.service.refresh();
    a.service.setIncomingPaused(id, true);
    await signIn(b.service, "scopeb@example.test");
    expect(() => b.service.setIncomingPaused(id, false)).toThrow(/Unknown project/);
    server.members.push({ team_id: teamId, user_id: server.users.get("scopeb@example.test")!, email: "scopeb@example.test", role: "member" });
    await b.service.refresh();
    expect(b.service.isIncomingPaused(id)).toBe(false);
    b.service.setIncomingPaused(id, false);
    expect(a.service.isIncomingPaused(id)).toBe(true);
    await other.service.sendCode("scopea@example.test", { mode: "sign_in" });
    await other.service.verifyCode("123456");
    expect(other.service.isIncomingPaused(id)).toBe(false);
    await a.service.signOut();
    expect(a.service.isIncomingPaused(id)).toBe(false);
    expect(() => a.service.setIncomingPaused(id, false)).toThrow();
  });

  it("focus adds the area's brief to the Manager's note on this computer only, and clearing it takes it away", async () => {
    const server = new FakeSupabase();
    const a = computer("areafocus", server);
    await signIn(a.service, "a@example.test");
    const teamId = (await a.service.createTeam("T")).teams[0]!.id;
    const pick = await a.service.inspectFolder(checkout(`pf-${crypto.randomUUID().slice(0, 6)}`, { origin: `https://github.com/seastick/pf-${crypto.randomUUID().slice(0, 6)}.git` }));
    const project = (await a.service.registerProject({ teamId, selectionId: pick.id, localProjectId: "la", name: "P" })).teams[0]!.projects[0]!;
    server.areas.push({ project_id: project.id, key: "auth", name: "Sign-in", purpose: "Login and sessions", folders: ["src/auth/"], version: 1 });
    await a.service.refreshBriefs(project.id);
    expect(a.service.teamNow("la") ?? "").not.toContain("Focus:");
    expect(a.service.setAreaFocus("la", "auth").areaFocus).toEqual({ la: "auth" });
    expect(a.service.teamNow("la")).toContain('Focus: the area "Sign-in"');
    expect(a.service.teamNow("la")).toContain("Folders: src/auth/");
    expect(a.service.setAreaFocus("la", null).areaFocus).toEqual({});
    expect(a.service.teamNow("la") ?? "").not.toContain("Focus:");
    expect(() => a.service.setAreaFocus("", "auth")).toThrow(/Unknown project/);
  });
});

describe("Orqestra account", () => {
  it("creates an account with a unique username, and signing in never creates one", async () => {
    const server = new FakeSupabase();
    const a = computer("acct", server);
    await expect(a.service.sendCode("new@example.test")).rejects.toThrow(/There is no Orqestra account for new@example.test. Choose Register/);
    expect(server.users.has("new@example.test")).toBe(false);
    expect(a.service.view()).toMatchObject({ status: "signed_out" });
    await expect(a.service.sendCode("new@example.test", { mode: "register", username: "  " })).rejects.toThrow(/3 to 24/);
    await expect(a.service.sendCode("new@example.test", { mode: "register", username: "_ann" })).rejects.toThrow(/3 to 24/);
    server.profiles.set("someone-else", "taken_name");
    await expect(a.service.sendCode("new@example.test", { mode: "register", username: "Taken_Name" })).rejects.toThrow(/username is taken/);
    expect(server.users.has("new@example.test")).toBe(false);
    await a.service.sendCode("new@example.test", { mode: "register", username: "@Ann_P" });
    expect(a.service.view()).toMatchObject({ status: "code_sent", pendingEmail: "new@example.test", pendingMode: "register" });
    await expect(a.service.verifyCode("000000")).rejects.toThrow(/wrong or has expired/);
    // The email is kept after a wrong code, so the user can try again.
    expect(a.service.view().pendingEmail).toBe("new@example.test");
    const v = await a.service.verifyCode("123456");
    expect(v).toMatchObject({ status: "signed_in", email: "new@example.test", username: "ann_p", needsUsername: false });
    expect(server.profiles.get(v.userId!)).toBe("ann_p");
    // Signed out, the same address signs in (no new account).
    await a.service.signOut();
    await a.service.sendCode("new@example.test");
    expect(server.otpRequests.at(-1)).toEqual({ email: "new@example.test", createUser: false });
    expect((await a.service.verifyCode("123456")).username).toBe("ann_p");
    // The session survives a restart, with the token only in the encrypted file; the username is
    // read again from the server.
    const restarted = a.restart().service;
    expect(restarted.view()).toMatchObject({ status: "signed_in", email: "new@example.test" });
    expect((await restarted.refresh()).username).toBe("ann_p");
  });

  it("enforces a resend cooldown, and takes Supabase's own wait when it gives one", async () => {
    const server = new FakeSupabase();
    let now = 1_000_000;
    const a = computer("cool", server, () => now);
    await a.service.sendCode("c@example.test", { mode: "register", username: "c_user" });
    expect(a.service.view().resendAt).toBe(now + 60_000);
    await expect(a.service.sendCode("c@example.test", { mode: "register" })).rejects.toThrow(/in 60 seconds/);
    now += 61_000;
    // A resend without the username keeps the one given first.
    await a.service.sendCode("c@example.test", { mode: "register" });
    server.rateLimited = true;
    now += 61_000;
    await expect(a.service.sendCode("c@example.test", { mode: "register" })).rejects.toThrow(/in 42 seconds/);
    expect(a.service.view()).toMatchObject({ status: "code_sent", pendingEmail: "c@example.test", resendAt: now + 42_000 });
    server.rateLimited = false;
    expect((await a.service.verifyCode("123456")).username).toBe("c_user");
  });

  it("asks to sign in again when Supabase ends the session, and keeps working offline otherwise", async () => {
    const server = new FakeSupabase();
    let now = server.now;
    const a = computer("end", server, () => now);
    await signIn(a.service, "e@example.test");
    // Offline at startup: the saved session still opens the app as signed in.
    server.offline = true;
    const offline = a.restart().service;
    expect(offline.view()).toMatchObject({ status: "signed_in", sessionEnded: null });
    now += 2 * 3600_000;
    expect((await offline.refresh()).status).toBe("signed_in"); // a network failure does not end it
    server.offline = false;
    server.refreshTokens.clear(); // revoked on the server
    const v = await offline.refresh();
    expect(v.status).toBe("signed_out");
    expect(v.sessionEnded).toMatch(/session has ended/);
  });

  it("switching accounts clears the previous account's teams from the view", async () => {
    const server = new FakeSupabase();
    const a = computer("switch", server);
    await signIn(a.service, "first@example.test");
    await a.service.createTeam("First's team");
    expect(a.service.view().teams).toHaveLength(1);
    await a.service.signOut();
    expect(a.service.view()).toMatchObject({ status: "signed_out", teams: [], presence: {}, displayName: null, username: null, friends: [], teamInvites: [] });
    const v = await signIn(a.service, "second@example.test");
    expect(v).toMatchObject({ email: "second@example.test", teams: [] });
  });
});

describe("usernames, friends and team invitations", () => {
  it("asks an account without a username to choose one", async () => {
    const server = new FakeSupabase();
    const a = computer("old", server);
    // An account from before usernames: signs in, has no profile.
    server.users.set("old@example.test", crypto.randomUUID());
    await a.service.sendCode("old@example.test");
    let v = await a.service.verifyCode("123456");
    expect(v).toMatchObject({ status: "signed_in", username: null, needsUsername: true });
    server.profiles.set("x", "taken_one");
    await expect(a.service.setUsername("taken_one")).rejects.toThrow(/taken/);
    await expect(a.service.setUsername("x")).rejects.toThrow(/3 to 24/);
    v = await a.service.setUsername("Old_Timer");
    expect(v).toMatchObject({ username: "old_timer", needsUsername: false });
  });

  it("an existing account that registers again keeps its username", async () => {
    const server = new FakeSupabase();
    const a = computer("again", server);
    await signIn(a.service, "k@example.test");
    await a.service.signOut();
    await a.service.sendCode("k@example.test", { mode: "register", username: "other_name" });
    expect((await a.service.verifyCode("123456")).username).toBe("k_user");
  });

  it("finds a friend by exact username, handles repeats, and invites them to a team in the app", async () => {
    const server = new FakeSupabase();
    const a = computer("fa", server);
    const b = computer("fb", server);
    const c = computer("fc", server);
    await signIn(a.service, "ann@example.test");
    await signIn(b.service, "bob@example.test");
    await signIn(c.service, "cat@example.test");

    await expect(a.service.sendFriendRequest("nobody_x")).rejects.toThrow(/No Orqestra account has that username/);
    await expect(a.service.sendFriendRequest("ann_user")).rejects.toThrow(/your own username/);
    await expect(a.service.sendFriendRequest("b")).rejects.toThrow(/exact username/);
    const r = await a.service.sendFriendRequest("@BOB_user");
    expect(r.status).toBe("pending");
    expect(r.view.friends).toEqual([expect.objectContaining({ username: "bob_user", state: "outgoing" })]);
    // A repeated request does not make a second one.
    await a.service.sendFriendRequest("bob_user");
    expect(server.friendships).toHaveLength(1);

    // Bob sees it after the periodic refresh, and accepts it (twice is harmless).
    await b.service.refreshSocial();
    const incoming = b.service.view().friends;
    expect(incoming).toEqual([expect.objectContaining({ username: "ann_user", state: "incoming" })]);
    expect(JSON.stringify(b.service.view().friends)).not.toContain("@example.test");
    await b.service.respondFriend(incoming[0]!.requestId, true);
    let vb: TeamsView;
    vb = await b.service.respondFriend(incoming[0]!.requestId, true);
    expect(vb.friends).toEqual([expect.objectContaining({ username: "ann_user", state: "friend" })]);

    // Cat asks Ann, Ann declines; Cat can ask again later.
    await c.service.sendFriendRequest("ann_user");
    await a.service.refreshSocial();
    const fromCat = a.service.view().friends.find((f) => f.username === "cat_user")!;
    expect(fromCat.state).toBe("incoming");
    await expect(c.service.respondFriend(fromCat.requestId, true)).rejects.toThrow(/no longer there/);
    expect((await a.service.respondFriend(fromCat.requestId, false)).friends.map((f) => f.username)).toEqual(["bob_user"]);

    // Ann's team: only accepted friends can be invited; Bob answers inside the app.
    const team = (await a.service.createTeam("Duo")).teams[0]!;
    const bobId = a.service.view().friends[0]!.userId;
    const catId = server.users.get("cat@example.test")!;
    await expect(a.service.inviteFriend(team.id, catId)).rejects.toThrow(/accepted your friend request/);
    await a.service.inviteFriend(team.id, bobId);
    let va: TeamsView;
    va = await a.service.inviteFriend(team.id, bobId);
    expect(va.teamInvites).toEqual([expect.objectContaining({ teamId: team.id, username: "bob_user", direction: "outgoing" })]);
    expect(server.memberInvites).toHaveLength(1);
    await b.service.refreshSocial();
    const invite = b.service.view().teamInvites[0]!;
    expect(invite).toMatchObject({ teamName: "Duo", username: "ann_user", direction: "incoming" });
    await expect(c.service.respondTeamInvite(invite.id, true)).rejects.toThrow(/invitation is no longer there/);
    await expect(b.service.inviteFriend(team.id, bobId)).rejects.toThrow(/Unknown team/);
    vb = await b.service.respondTeamInvite(invite.id, true);
    expect(vb.teams.map((t) => t.name)).toEqual(["Duo"]);
    expect(vb.teamInvites).toEqual([]);
    await b.service.respondTeamInvite(invite.id, true);
    expect(server.members.filter((m) => m.team_id === team.id)).toHaveLength(2);
    // Ann's view shows Bob as a member by username after a refresh.
    va = await a.service.refresh();
    expect(va.teams[0]!.members.map((m) => m.name)).toEqual(["ann_user", "bob_user"]);
    await expect(a.service.inviteFriend(team.id, bobId)).rejects.toThrow(/already in the team/);
  });

  it("looks a friend up first, explains repeats, and keeps one friendship for crossing requests", async () => {
    const server = new FakeSupabase();
    const a = computer("la", server);
    const b = computer("lb", server);
    const c = computer("lc", server);
    await signIn(a.service, "ann@example.test");
    await signIn(b.service, "bob@example.test");
    await signIn(c.service, "cat@example.test");
    server.meta.set("bob@example.test", "Bob Builder");

    // Lookup: exact username, any case, display name and username only.
    await expect(a.service.findFriend("nobody_x")).rejects.toThrow(/No Orqestra account has that username/);
    await expect(a.service.findFriend("ann_user")).rejects.toThrow(/your own username/);
    const found = await a.service.findFriend("@BOB_USER");
    expect(found).toMatchObject({ username: "bob_user", displayName: "Bob Builder", relation: "none", requestId: null });
    expect(JSON.stringify(found)).not.toContain("@example.test");

    // Send; repeated clicks make nothing new and say so.
    expect((await a.service.sendFriendRequest("bob_user")).outcome).toBe("sent");
    expect((await a.service.sendFriendRequest("bob_user")).outcome).toBe("already_pending");
    expect(server.friendships).toHaveLength(1);
    expect((await a.service.findFriend("bob_user")).relation).toBe("outgoing");

    // Bob asks back: no second row, and Bob is told to accept Ann's request instead.
    const back = await b.service.sendFriendRequest("ann_user");
    expect(back).toMatchObject({ outcome: "incoming_pending", status: "pending", requestId: server.friendships[0]!.id });
    expect(server.friendships).toHaveLength(1);
    expect(await b.service.findFriend("ann_user")).toMatchObject({ relation: "incoming", requestId: server.friendships[0]!.id });
    const vb = await b.service.respondFriend(back.requestId, true);
    expect(vb.friends).toEqual([expect.objectContaining({ username: "ann_user", state: "friend" })]);
    await a.service.refreshSocial();
    expect(a.service.view().friends).toEqual([expect.objectContaining({ username: "bob_user", displayName: "Bob Builder", state: "friend" })]);
    expect((await a.service.sendFriendRequest("bob_user")).outcome).toBe("already_friends");
    expect(server.friendships).toHaveLength(1);

    // Cancel: only a waiting request you sent; an accepted friendship survives a late cancel.
    await a.service.sendFriendRequest("cat_user");
    const catId = server.users.get("cat@example.test")!;
    const annId = server.users.get("ann@example.test")!;
    await c.service.refreshSocial();
    await expect(c.service.cancelFriendRequest(annId)).rejects.toThrow(/no longer there/);
    expect((await a.service.cancelFriendRequest(catId)).result).toBe("cancelled");
    expect(server.friendships).toHaveLength(1);
    expect((await a.service.cancelFriendRequest(catId)).result).toBe("gone");
    const bobId = server.users.get("bob@example.test")!;
    expect((await a.service.cancelFriendRequest(bobId)).result).toBe("accepted");
    expect(server.friendships).toHaveLength(1);

    // Cat, a third person, cannot answer, cancel or end Ann and Bob's friendship.
    await expect(c.service.respondFriend(server.friendships[0]!.id, false)).rejects.toThrow(/no longer there/);
    await c.service.removeFriend(bobId);
    await c.service.cancelFriendRequest(bobId);
    expect(server.friendships).toEqual([expect.objectContaining({ status: "accepted" })]);
    expect(c.service.view().friends).toEqual([]);

    // Remove: both lose it.
    expect((await b.service.removeFriend(annId)).friends).toEqual([]);
    await a.service.refreshSocial();
    expect(a.service.view().friends).toEqual([]);
  });

  it("listens for its own friend changes while signed in, and clears friends on sign-out and account switch", async () => {
    const server = new FakeSupabase();
    const a = computer("ia", server);
    const b = computer("ib", server);
    await signIn(b.service, "bob@example.test");
    await signIn(a.service, "ann@example.test");
    const annId = server.users.get("ann@example.test")!;
    expect(a.inbox.at(-1)).toBe(annId);
    await a.service.sendFriendRequest("bob_user");
    expect(a.service.view().friends).toHaveLength(1);

    let v = await a.service.signOut();
    expect(a.inbox.at(-1)).toBeNull();
    expect(v).toMatchObject({ status: "signed_out", friends: [], teamInvites: [], username: null });
    expect(a.events.at(-1)!.friends).toEqual([]);

    // Another account on the same computer sees only its own friends.
    v = await signIn(a.service, "cat@example.test");
    expect(a.inbox.at(-1)).toBe(server.users.get("cat@example.test"));
    expect(v.friends).toEqual([]);
    expect(v.username).toBe("cat_user");
  });

  it("still works with a server that has no lookup or cancel functions yet", async () => {
    const server = new FakeSupabase();
    server.legacyFriends = true;
    const a = computer("oa", server);
    const b = computer("ob", server);
    await signIn(a.service, "ann@example.test");
    await signIn(b.service, "bob@example.test");
    expect(await a.service.findFriend("bob_user")).toMatchObject({ username: "bob_user", relation: "none" });
    expect((await a.service.sendFriendRequest("bob_user")).outcome).toBe("sent");
    expect((await a.service.findFriend("bob_user")).relation).toBe("outgoing");
    expect((await a.service.cancelFriendRequest(server.users.get("bob@example.test"))).result).toBe("cancelled");
    expect(server.friendships).toEqual([]);
    await a.service.sendFriendRequest("bob_user");
    expect((await b.service.sendFriendRequest("ann_user")).outcome).toBe("accepted");
    expect(server.friendships).toEqual([expect.objectContaining({ status: "accepted" })]);
  });

  it("shows friends' profile pictures, and only to friends", async () => {
    const server = new FakeSupabase();
    const a = computer("av-a", server);
    const b = computer("av-b", server);
    const c = computer("av-c", server);
    await signIn(a.service, "ann@example.test");
    await signIn(b.service, "bob@example.test");
    await signIn(c.service, "cat@example.test");
    const annId = server.users.get("ann@example.test")!;
    const picture = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==";
    await expect(a.service.setMyAvatar("data:image/png;base64,AAAA")).rejects.toThrow(/smaller picture/);
    await expect(a.service.setMyAvatar("<script>")).rejects.toThrow(/smaller picture/);
    await a.service.setMyAvatar(picture);
    expect(a.service.view().avatars[annId]).toBe(picture);
    await a.service.sendFriendRequest("bob_user");
    await b.service.refreshSocial();
    await b.service.respondFriend(b.service.view().friends[0]!.requestId, true);
    await b.service.refreshSocial();
    await b.service.refreshAvatars(true);
    expect(b.service.view().avatars[annId]).toBe(picture);
    await c.service.refreshAvatars(true);
    expect(c.service.view().avatars[annId]).toBeUndefined();
    await a.service.setMyAvatar(null);
    expect(a.service.view().avatars[annId]).toBeUndefined();
  });

  it("says plainly when the server has no profile pictures yet", async () => {
    const server = new FakeSupabase();
    server.avatarsMissing = true;
    const a = computer("av-missing", server);
    await signIn(a.service, "ann@example.test");
    await expect(a.service.setMyAvatar("data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==")).rejects.toThrow(/does not have profile pictures.*20261201130000_profile_avatars/);
    expect(a.service.view().avatars).toEqual({});
  });

  it("shares a project without a repository: invite, accept and link without a folder", async () => {
    const server = new FakeSupabase();
    const a = computer("na", server);
    const b = computer("nb", server);
    await signIn(a.service, "ann@example.test");
    await signIn(b.service, "bob@example.test");
    const bobId = server.users.get("bob@example.test")!;
    await a.service.sendFriendRequest("bob_user");
    await b.service.refreshSocial();
    await b.service.respondFriend(b.service.view().friends[0]!.requestId, true);
    await a.service.refreshSocial();

    const va = await a.service.startProjectTogether({ friendUserId: bobId, localProjectId: "local-a", name: "KU2 tillsammans" });
    const team = va.teams.find((t) => t.name === "KU2 tillsammans")!;
    expect(team.projects[0]).toMatchObject({ repo: null, link: { localProjectId: "local-a", state: "linked", path: "" } });
    // No checkout means no folder for access, briefs or reservations.
    expect(a.service.linkFor("local-a")).toBeNull();

    await b.service.refreshSocial();
    const invite = b.service.view().projectInvites[0]!;
    expect(invite).toMatchObject({ projectName: "KU2 tillsammans", repo: null });
    const r = await b.service.respondProjectInvite(invite.id, true);
    const vb = await b.service.linkWithoutCheckout(r.projectId, "local-b");
    expect(vb.teams[0]!.projects[0]).toMatchObject({ repo: null, link: { localProjectId: "local-b", state: "linked" } });
    // Linking a "checkout" of a project without a repository links the local project the same way.
    const again = await b.service.linkCheckout({ sharedProjectId: r.projectId, localProjectId: "local-b" });
    expect(again.teams[0]!.projects[0]!.link).toMatchObject({ localProjectId: "local-b", state: "linked" });
    // Both are in the project: the Manager hears about the team for it.
    await a.service.refreshSocial();
    expect(a.service.teamNow("local-a")).toContain("KU2 tillsammans");
    expect(b.service.teamNow("local-b")).toContain("KU2 tillsammans");
  });

  it("starts a project together from Friends: invite, accept once, both see each other; decline, cancel and strangers", async () => {
    const server = new FakeSupabase();
    const repoA = checkout("together-a", { origin: "https://github.com/seastick/together.git" });
    const repoB = checkout("together-b", { origin: "git@github.com:SEASTICK/together.git" });
    const a = computer("ta", server);
    const b = computer("tb", server);
    const c = computer("tc", server);
    await signIn(a.service, "ann@example.test");
    await signIn(b.service, "bob@example.test");
    await signIn(c.service, "cat@example.test");
    const bobId = server.users.get("bob@example.test")!;
    const catId = server.users.get("cat@example.test")!;
    await a.service.sendFriendRequest("bob_user");
    await b.service.refreshSocial();
    await b.service.respondFriend(b.service.view().friends[0]!.requestId, true);
    await a.service.refreshSocial();

    // Only accepted friends; a new shared project gets its own team, and A's checkout is linked here.
    await expect(a.service.startProjectTogether({ friendUserId: catId, sharedProjectId: crypto.randomUUID() })).rejects.toThrow(/accepted your friend request/);
    const pick = await a.service.inspectFolder(repoA);
    let va = await a.service.startProjectTogether({ friendUserId: bobId, localProjectId: "local-a", selectionId: pick.id, name: "Together", remote: "origin" });
    const team = va.teams.find((t) => t.name === "Together")!;
    expect(team.projects).toHaveLength(1);
    expect(team.projects[0]!.link).toMatchObject({ localProjectId: "local-a", state: "linked" });
    expect(va.projectInvites).toEqual([expect.objectContaining({ direction: "outgoing", projectName: "Together", repo: { owner: "seastick", name: "together" }, username: "bob_user" })]);
    const projectId = team.projects[0]!.id;
    // Inviting again returns the same pending invitation.
    await a.service.startProjectTogether({ friendUserId: bobId, sharedProjectId: projectId });
    expect(server.projectInvites.filter((i) => i.status === "pending")).toHaveLength(1);

    // Pending: Bob sees who, which project and repository, but is not a member and sees no project.
    await b.service.refreshSocial();
    let vb = b.service.view();
    expect(vb.projectInvites).toEqual([expect.objectContaining({ direction: "incoming", projectName: "Together", username: "ann_user", repo: { owner: "seastick", name: "together" } })]);
    expect(vb.teams).toEqual([]);
    expect(JSON.stringify(vb.projectInvites)).not.toContain("@example.test");
    // Cat, a stranger, can neither see, accept nor cancel it.
    await c.service.refreshSocial();
    expect(c.service.view().projectInvites).toEqual([]);
    const inviteId = vb.projectInvites[0]!.id;
    await expect(c.service.respondProjectInvite(inviteId, true)).rejects.toThrow(/no longer there/);
    await expect(c.service.revokeProjectInvite(inviteId)).rejects.toThrow(/no longer there/);

    // Bob accepts twice: one membership. Both now see each other in the project.
    const r = await b.service.respondProjectInvite(inviteId, true);
    expect(r.projectId).toBe(projectId);
    await b.service.respondProjectInvite(inviteId, true);
    expect(server.members.filter((m) => m.team_id === team.id && m.user_id === bobId)).toHaveLength(1);
    vb = b.service.view();
    expect(vb.teams.map((t) => t.name)).toEqual(["Together"]);
    expect(vb.teams[0]!.members.map((m) => m.name)).toEqual(["ann_user", "bob_user"]);
    expect(vb.teams[0]!.projects[0]!.link).toBeNull();
    expect(vb.projectInvites).toEqual([]);
    // Ann was offline during the acceptance: her next refresh sees Bob as a member.
    await a.service.refreshSocial();
    va = a.service.view();
    expect(va.projectInvites).toEqual([]);
    expect(va.teams.find((t) => t.id === team.id)!.members.map((m) => m.name)).toEqual(["ann_user", "bob_user"]);
    expect(a.targets.at(-1)).toEqual(expect.arrayContaining([expect.objectContaining({ projectId, memberIds: expect.arrayContaining([bobId]) })]));
    // Bob links his own checkout: his folder and branch stay on his computer.
    const pickB = await b.service.inspectFolder(repoB);
    vb = await b.service.linkCheckout({ sharedProjectId: projectId, selectionId: pickB.id, localProjectId: "local-b" });
    expect(vb.teams[0]!.projects[0]!.link).toMatchObject({ localProjectId: "local-b", state: "linked" });
    expect(a.service.view().teams.find((t) => t.id === team.id)!.projects[0]!.link!.path).not.toBe(vb.teams[0]!.projects[0]!.link!.path);
    await expect(a.service.startProjectTogether({ friendUserId: bobId, sharedProjectId: projectId })).rejects.toThrow(/already in this project/);

    // A project that shares its team with others is not offered.
    va = await a.service.createTeam("Big");
    const big = va.teams.find((t) => t.name === "Big")!;
    server.projects.push({ id: crypto.randomUUID(), team_id: big.id, name: "One", repo_owner: "o", repo_name: "one", repo_key: "github.com/o/one" }, { id: crypto.randomUUID(), team_id: big.id, name: "Two", repo_owner: "o", repo_name: "two", repo_key: "github.com/o/two" });
    va = await a.service.refresh();
    const one = va.teams.find((t) => t.name === "Big")!.projects[0]!;
    await expect(a.service.startProjectTogether({ friendUserId: bobId, sharedProjectId: one.id })).rejects.toThrow(/other projects/);

    // Decline, then cancel.
    va = await a.service.createTeam("Solo");
    const solo = va.teams.find((t) => t.name === "Solo")!;
    server.projects.push({ id: crypto.randomUUID(), team_id: solo.id, name: "Solo project", repo_owner: "o", repo_name: "solo", repo_key: "github.com/o/solo" });
    va = await a.service.refresh();
    const soloProject = va.teams.find((t) => t.name === "Solo")!.projects[0]!;
    await a.service.startProjectTogether({ friendUserId: bobId, sharedProjectId: soloProject.id });
    await b.service.refreshSocial();
    const decline = b.service.view().projectInvites[0]!;
    vb = (await b.service.respondProjectInvite(decline.id, false)).view;
    expect(vb.teams.map((t) => t.name)).toEqual(["Together"]);
    await expect(b.service.respondProjectInvite(decline.id, true)).rejects.toThrow(/no longer there/);
    va = await a.service.startProjectTogether({ friendUserId: bobId, sharedProjectId: soloProject.id });
    const again = va.projectInvites.find((i) => i.projectId === soloProject.id)!;
    va = await a.service.revokeProjectInvite(again.id);
    expect(va.projectInvites).toEqual([]);
    await b.service.refreshSocial();
    expect(b.service.view().projectInvites).toEqual([]);
    await expect(b.service.respondProjectInvite(again.id, true)).rejects.toThrow(/cancelled/);
    expect(b.service.view().teams.map((t) => t.name)).toEqual(["Together"]);

    // Signing out clears project invitations from the view.
    await a.service.startProjectTogether({ friendUserId: bobId, sharedProjectId: soloProject.id });
    expect((await a.service.signOut()).projectInvites).toEqual([]);
  });

  it("invites a friend to an existing project only once, shows shared projects only to members, and keeps notes and last active private", async () => {
    const server = new FakeSupabase();
    const a = computer("na", server);
    const b = computer("nb", server);
    const c = computer("nc", server);
    await signIn(a.service, "ann@example.test");
    await signIn(b.service, "bob@example.test");
    await signIn(c.service, "cat@example.test");
    const bobId = server.users.get("bob@example.test")!;
    const catId = server.users.get("cat@example.test")!;
    for (const other of ["bob_user", "cat_user"]) await a.service.sendFriendRequest(other);
    await b.service.refreshSocial();
    await b.service.respondFriend(b.service.view().friends[0]!.requestId, true);
    await c.service.refreshSocial();
    await c.service.respondFriend(c.service.view().friends[0]!.requestId, true);
    await a.service.refreshSocial();

    // An existing project Ann owns: Bob is invited, twice gives one invitation, and he is no member until he accepts.
    let va = await a.service.createTeam("Docs");
    const docsTeam = va.teams.find((t) => t.name === "Docs")!;
    server.projects.push({ id: crypto.randomUUID(), team_id: docsTeam.id, name: "Docs site", repo_owner: "o", repo_name: "docs", repo_key: "github.com/o/docs" });
    va = await a.service.refresh();
    const docs = va.teams.find((t) => t.name === "Docs")!.projects[0]!;
    await a.service.startProjectTogether({ friendUserId: bobId, sharedProjectId: docs.id });
    va = await a.service.startProjectTogether({ friendUserId: bobId, sharedProjectId: docs.id });
    expect(server.projectInvites.filter((i) => i.project_id === docs.id && i.status === "pending")).toHaveLength(1);
    expect(va.projectInvites.filter((i) => i.projectId === docs.id)).toHaveLength(1);
    expect(server.members.some((m) => m.team_id === docsTeam.id && m.user_id === bobId)).toBe(false);
    // Bob, only invited, sees no project and cannot be sent a note about it.
    await b.service.refreshSocial();
    expect(b.service.view().teams).toEqual([]);
    await expect(a.service.sendProjectNote(docs.id, bobId, "Hi")).rejects.toThrow(/member of this project/);
    // Bob cannot invite Cat to Ann's project (only its owner can).
    await expect(b.service.startProjectTogether({ friendUserId: catId, sharedProjectId: docs.id })).rejects.toThrow();
    await b.service.respondProjectInvite(b.service.view().projectInvites[0]!.id, true);
    expect(b.service.view().teams.map((t) => t.name)).toEqual(["Docs"]);
    // Cat, a friend but not a member, does not see the project.
    await c.service.refresh();
    expect(c.service.view().teams).toEqual([]);

    // Notes: members only, 1-280 characters, only the two people see them, and Bob marks his read.
    await a.service.refresh();
    await expect(a.service.sendProjectNote(docs.id, catId, "Hi")).rejects.toThrow(/member of this project/);
    await expect(a.service.sendProjectNote(docs.id, bobId, "x".repeat(281))).rejects.toThrow(/280/);
    server.members.push({ team_id: docsTeam.id, user_id: catId, email: "cat@example.test", role: "member" });
    va = await a.service.sendProjectNote(docs.id, bobId, "  Can you review the intro?  ");
    expect(va.notes).toEqual([expect.objectContaining({ projectId: docs.id, senderId: va.userId, recipientId: bobId, body: "Can you review the intro?", readAt: null })]);
    await c.service.refreshSocial();
    expect(c.service.view().notes).toEqual([]);
    await b.service.refreshSocial();
    const note = b.service.view().notes[0]!;
    expect(note.body).toBe("Can you review the intro?");
    // Ann (the sender) cannot mark it read; Bob can.
    await a.service.markNotesRead([note.id]);
    expect(server.notes[0]!.read_at).toBeNull();
    const vb = await b.service.markNotesRead([note.id]);
    expect(vb.notes[0]!.readAt).not.toBeNull();
    // Once Bob leaves the project, neither of them sees the note, and no new note can be sent.
    await b.service.leaveTeam(docsTeam.id);
    await b.service.refreshSocial();
    expect(b.service.view().notes).toEqual([]);
    await a.service.refreshSocial();
    expect(a.service.view().notes).toEqual([]);

    // Last active: hidden until Ann opts in, coarse, only for accepted friends, and cleared when she stops.
    await a.service.touchLastActive();
    await b.service.refreshSocial();
    expect(b.service.view().friends[0]!.lastActive).toBeNull();
    va = await a.service.setShareLastActive(true);
    expect(va.shareLastActive).toBe(true);
    await b.service.refreshSocial();
    const seen = b.service.view().friends[0]!.lastActive!;
    expect(Date.parse(seen) % 300_000).toBe(0);
    await a.service.setShareLastActive(false);
    await b.service.refreshSocial();
    expect(b.service.view().friends[0]!.lastActive).toBeNull();
    expect((await a.service.signOut()).notes).toEqual([]);
  });

  it("works with a server that has no notes or last active yet", async () => {
    const server = new FakeSupabase();
    server.notesMissing = true;
    const a = computer("nm", server);
    await signIn(a.service, "ann@example.test");
    await a.service.refreshSocial();
    expect(a.service.view()).toMatchObject({ notes: [], shareLastActive: false });
    await a.service.touchLastActive();
  });

  it("works with a server that has no project invitations yet", async () => {
    const server = new FakeSupabase();
    server.projectInvitesMissing = true;
    const a = computer("pm", server);
    await signIn(a.service, "ann@example.test");
    await a.service.refreshSocial();
    expect(a.service.view().projectInvites).toEqual([]);
  });

  it("shares one checklist between two members: add, claim (one wins), block, done, reopen, runs, reconnect and no access for others", async () => {
    const server = new FakeSupabase();
    const a = computer("ca", server);
    const b = computer("cb", server);
    const c = computer("cc", server);
    const d = computer("cd", server);
    await signIn(a.service, "ann@example.test");
    await signIn(b.service, "bob@example.test");
    await signIn(c.service, "cat@example.test");
    await signIn(d.service, "dan@example.test");
    const annId = server.users.get("ann@example.test")!;
    const bobId = server.users.get("bob@example.test")!;
    const catId = server.users.get("cat@example.test")!;
    const danId = server.users.get("dan@example.test")!;
    // Ann and Bob share a project started from Friends; Dan only has a pending invitation.
    for (const [x, name] of [[b, "bob_user"], [d, "dan_user"]] as const) {
      await a.service.sendFriendRequest(name);
      await x.service.refreshSocial();
      await x.service.respondFriend(x.service.view().friends[0]!.requestId, true);
    }
    await a.service.refreshSocial();
    let va = await a.service.createTeam("Pair");
    const team = va.teams.find((t) => t.name === "Pair")!;
    server.projects.push({ id: crypto.randomUUID(), team_id: team.id, name: "Shop", repo_owner: "o", repo_name: "shop", repo_key: "github.com/o/shop" });
    va = await a.service.refresh();
    const projectId = va.teams.find((t) => t.name === "Pair")!.projects[0]!.id;
    await a.service.startProjectTogether({ friendUserId: bobId, sharedProjectId: projectId });
    await a.service.startProjectTogether({ friendUserId: danId, sharedProjectId: projectId });
    await b.service.refreshSocial();
    await b.service.respondProjectInvite(b.service.view().projectInvites[0]!.id, true);
    await d.service.refreshSocial();
    expect(d.service.view().projectInvites).toHaveLength(1);
    await a.service.refresh();

    // Add: the assignee must be in the project; the server records who and when.
    await expect(a.service.addChecklistItem(projectId, { title: "x", assigneeId: catId })).rejects.toThrow(/Only someone in this shared project/);
    await expect(a.service.addChecklistItem(projectId, { title: "   " })).rejects.toThrow(/title has 1 to 200/);
    await a.service.addChecklistItem(projectId, { title: "Login page", notes: "Use the design" });
    va = await a.service.addChecklistItem(projectId, { title: "Docs", assigneeId: bobId });
    expect(va.checklist[projectId]!.items.map((i) => [i.title, i.status, i.assigneeId, i.createdBy])).toEqual([["Login page", "todo", null, annId], ["Docs", "todo", bobId, annId]]);
    // Bob sees the same items once his app reads them (a "checklist_changed" broadcast does this).
    await b.service.refreshChecklist(projectId);
    let vb = b.service.view();
    expect(vb.checklist[projectId]!.items.map((i) => i.title)).toEqual(["Login page", "Docs"]);
    const login = vb.checklist[projectId]!.items[0]!;

    // Simultaneous claims: one wins; the other is told who.
    const [first, second] = await Promise.all([b.service.claimChecklistItem(login.id), a.service.claimChecklistItem(login.id)]);
    const winner = first.outcome === "claimed" ? bobId : annId;
    expect([first.outcome, second.outcome].sort()).toEqual(["claimed", "taken"]);
    expect((first.outcome === "taken" ? first : second).assigneeId).toBe(winner);
    expect(server.checklist.find((i) => i.id === login.id)!.assignee_id).toBe(winner);

    // Block (needs a reason), done, reopen; every change shows on the other account with who did it.
    await expect(b.service.setChecklistStatus(login.id, "blocked", " ")).rejects.toThrow(/What you need/);
    await b.service.setChecklistStatus(login.id, "blocked", "Need the API key");
    await a.service.refreshChecklist(projectId);
    let seen = a.service.view().checklist[projectId]!.items.find((i) => i.id === login.id)!;
    expect(seen).toMatchObject({ status: "blocked", blockedReason: "Need the API key", updatedBy: bobId });
    await b.service.setChecklistStatus(login.id, "done");
    await a.service.refreshChecklist(projectId);
    expect(a.service.view().checklist[projectId]!.items.find((i) => i.id === login.id)!).toMatchObject({ status: "done", blockedReason: null });
    await a.service.setChecklistStatus(login.id, "todo");
    await b.service.refreshChecklist(projectId);
    expect(b.service.view().checklist[projectId]!.items.find((i) => i.id === login.id)!).toMatchObject({ status: "todo", updatedBy: annId });

    // A linked run shows its brief's status and outcome; the item stays as people set it.
    server.briefs.push({ id: crypto.randomUUID(), project_id: projectId, run_id: "run_1", title: "Build login", status: "completed", author_id: annId, author_name: "ann_user", branch: "main", paths: [], updated_at: new Date(server.now).toISOString(), seq: 1, outcome: "All checks passed", finished_at: null });
    va = await a.service.linkChecklistRun(login.id, "run_1");
    seen = va.checklist[projectId]!.items.find((i) => i.id === login.id)!;
    expect(seen).toMatchObject({ runId: "run_1", status: "todo", run: { status: "completed", outcome: "All checks passed", title: "Build login" } });
    await expect(a.service.linkChecklistRun(login.id, "bad run!")).rejects.toThrow(/Unknown run/);

    // Reconnect: Bob is offline while Ann edits and archives; his next read has every change.
    server.offline = true;
    await b.service.refreshChecklist(projectId);
    expect(b.service.view().checklist[projectId]!.problem).toBeTruthy();
    server.offline = false;
    const docs = va.checklist[projectId]!.items.find((i) => i.title === "Docs")!;
    await a.service.updateChecklistItem(docs.id, { title: "Docs v2", notes: "API", assigneeId: null });
    await a.service.archiveChecklistItem(login.id);
    await b.service.refreshChecklist(projectId);
    vb = b.service.view();
    expect(vb.checklist[projectId]!.problem).toBeNull();
    expect(vb.checklist[projectId]!.items.map((i) => [i.title, i.archived, i.assigneeId])).toEqual([["Login page", true, winner], ["Docs v2", false, null]]);

    // A pending invitation and an unrelated account read nothing and change nothing.
    await d.service.refresh();
    expect(d.service.view().checklist).toEqual({});
    await expect(d.service.addChecklistItem(projectId, { title: "sneaky" })).rejects.toThrow(/Unknown shared project/);
    await c.service.refresh();
    expect(c.service.view().checklist).toEqual({});
    await expect(c.service.claimChecklistItem(docs.id)).rejects.toThrow(/no longer there/);
    expect(server.checklist).toHaveLength(2);

    // Signing out clears the checklist from the view.
    expect((await b.service.signOut()).checklist).toEqual({});
  });

  it("says when the server has no checklist yet", async () => {
    const server = new FakeSupabase();
    server.checklistMissing = true;
    const a = computer("cm", server);
    await signIn(a.service, "ann@example.test");
    const va = await a.service.createTeam("T");
    server.projects.push({ id: crypto.randomUUID(), team_id: va.teams[0]!.id, name: "P", repo_owner: "o", repo_name: "p", repo_key: "github.com/o/p" });
    const v = await a.service.refresh();
    const projectId = v.teams[0]!.projects[0]!.id;
    expect(v.checklist[projectId]).toMatchObject({ needsUpdate: true, items: [] });
    await expect(a.service.addChecklistItem(projectId, { title: "x" })).rejects.toThrow(/does not have the shared checklist yet/);
  });

  it("shares presence only with accepted friends, never with a pending request, and stops on sign-out", async () => {
    const server = new FakeSupabase();
    const a = computer("pa", server);
    const b = computer("pb", server);
    const c = computer("pc", server);
    await signIn(a.service, "ann@example.test");
    await signIn(b.service, "bob@example.test");
    await signIn(c.service, "cat@example.test");
    const annId = server.users.get("ann@example.test")!;
    const bobId = server.users.get("bob@example.test")!;
    expect(a.friendTargets.at(-1)).toEqual([annId, []]);
    await a.service.sendFriendRequest("bob_user");
    await c.service.sendFriendRequest("ann_user");
    await a.service.refreshSocial();
    // Bob has not accepted and Cat's request waits: neither sees Ann's status.
    expect(a.friendTargets.at(-1)).toEqual([annId, []]);
    await b.service.refreshSocial();
    await b.service.respondFriend(b.service.view().friends[0]!.requestId, true);
    await a.service.refreshSocial();
    expect(a.friendTargets.at(-1)).toEqual([annId, [bobId]]);
    a.service.setFriendsPresence({ connection: "live", online: [bobId], statuses: { [bobId]: "idle" }, problem: null });
    expect(a.service.view().friendsPresence).toEqual({ connection: "live", online: [bobId], statuses: { [bobId]: "idle" }, problem: null });
    const v = await a.service.signOut();
    expect(a.friendTargets.at(-1)).toEqual([null, []]);
    expect(v.friendsPresence).toEqual({ connection: "off", online: [], statuses: {}, problem: null });
  });

  it("says when the server cannot be reached, and clears it when it answers again", async () => {
    const server = new FakeSupabase();
    const a = computer("down", server);
    server.offline = true;
    let v = await a.service.refresh();
    expect(v).toMatchObject({ status: "signed_out", serverProblem: expect.stringMatching(/Can't reach the Orqestra server/) });
    await expect(a.service.sendCode("x@example.test", { mode: "register", username: "x_user" })).rejects.toThrow(/Could not reach/);
    server.offline = false;
    v = await a.service.refresh();
    expect(v.serverProblem).toBeNull();
  });
});

describe("managing a team", () => {
  it("owner invites, removes and hands over; members leave; ordinary members cannot do owner actions", async () => {
    const server = new FakeSupabase();
    const a = computer("ma", server);
    const b = computer("mb", server);
    const c = computer("mc", server);
    await signIn(a.service, "ada@example.test");
    await signIn(b.service, "ben@example.test");
    await signIn(c.service, "cyd@example.test");
    const team = (await a.service.createTeam("Crew")).teams[0]!;
    const repo = `team-${crypto.randomUUID().slice(0, 6)}`;
    const pick = await a.service.inspectFolder(checkout(`m-${repo}`, { origin: `https://github.com/seastick/${repo}.git` }));
    const shared = (await a.service.registerProject({ teamId: team.id, selectionId: pick.id, localProjectId: "la", name: "Shared" })).teams[0]!.projects[0]!;
    const ids = { b: server.users.get("ben@example.test")!, c: server.users.get("cyd@example.test")! };
    for (const id of [ids.b, ids.c]) server.members.push({ team_id: team.id, user_id: id, email: "", role: "member" });
    await a.service.refresh();
    const bView = await b.service.refresh();
    expect(bView.teams[0]!.isOwner).toBe(false);

    // An ordinary member cannot remove, hand over, delete the team or remove a shared project.
    await expect(b.service.removeMember(team.id, ids.c)).rejects.toThrow();
    await expect(b.service.offerOwnership(team.id, ids.c)).rejects.toThrow(/Only the team owner/);
    await expect(b.service.deleteTeam(team.id)).rejects.toThrow();
    await expect(b.service.beginDeletion("shared", shared.id, null)).rejects.toThrow(/Only the project's owner/);
    expect(server.members.filter((m) => m.team_id === team.id)).toHaveLength(3);
    expect(server.projects).toHaveLength(1);

    // The owner cannot leave while others are in the team; removing a member takes away their access.
    await expect(a.service.leaveTeam(team.id)).rejects.toThrow(/Make another member the owner/);
    const afterRemove = await a.service.removeMember(team.id, ids.c);
    expect(afterRemove.teams[0]!.members.map((m) => m.userId)).not.toContain(ids.c);
    expect((await c.service.refresh()).teams).toEqual([]);

    // Handing over to Ben is an offer: nothing changes until he accepts, and Ada can take it back.
    const offered = await a.service.offerOwnership(team.id, ids.b);
    expect(offered.teams[0]!.isOwner).toBe(true);
    expect(offered.ownershipOffers).toMatchObject([{ teamId: team.id, direction: "outgoing", userId: ids.b }]);
    expect((await a.service.cancelOwnershipOffer(team.id)).ownershipOffers).toEqual([]);
    await expect(b.service.answerOwnership(team.id, true)).rejects.toThrow(/no longer there/);
    await a.service.offerOwnership(team.id, ids.b);
    expect((await b.service.refresh()).ownershipOffers).toMatchObject([{ direction: "incoming", userId: server.users.get("ada@example.test") }]);
    expect((await b.service.answerOwnership(team.id, false)).teams[0]!.isOwner).toBe(false);
    await a.service.offerOwnership(team.id, ids.b);
    expect((await b.service.answerOwnership(team.id, true)).teams[0]!.isOwner).toBe(true);
    expect((await a.service.refresh()).teams[0]!.isOwner).toBe(false);

    // Ada is an editor now: she can neither remove Ben nor delete the project, and can leave. Her folder's files stay.
    await expect(a.service.removeMember(team.id, ids.b)).rejects.toThrow();
    await expect(a.service.beginDeletion("shared", shared.id, null)).rejects.toThrow(/Only the project's owner/);
    const left = await a.service.leaveTeam(team.id);
    expect(left.teams).toEqual([]);
    expect(server.members.filter((m) => m.team_id === team.id).map((m) => m.user_id)).toEqual([ids.b]);
    expect(server.projects.map((p) => p.id)).toEqual([shared.id]);
    // Background refresh may list deletions. Leaving must never initiate or mutate a deletion.
    expect(server.requests.filter((r) => new URL(r.url).pathname.includes("/rpc/project_deletion_"))).toEqual([]);

    // A team with a project in it cannot be deleted around the project's own confirmations.
    await b.service.refresh();
    await expect(b.service.deleteTeam(team.id)).rejects.toThrow(/Delete the project first/);
  });
});

describe("deleting a project for good", () => {
  async function owned() {
    const server = new FakeSupabase();
    const a = computer("da", server);
    const b = computer("db", server);
    await signIn(a.service, "ada@example.test");
    await signIn(b.service, "ben@example.test");
    const team = (await a.service.createTeam("Crew")).teams[0]!;
    const folder = checkout(`d-${crypto.randomUUID().slice(0, 6)}`, { origin: "https://github.com/seastick/gone.git" });
    fs.writeFileSync(path.join(folder, "mine.txt"), "local work");
    const pick = await a.service.inspectFolder(folder);
    const project = (await a.service.registerProject({ teamId: team.id, selectionId: pick.id, localProjectId: "la", name: "Shared" })).teams[0]!.projects[0]!;
    server.members.push({ team_id: team.id, user_id: server.users.get("ben@example.test")!, email: "", role: "member" });
    // Two stored files, one of them uploaded by the other member.
    for (const [i, who] of ["ada@example.test", "ben@example.test"].entries()) {
      const sha256 = String(i).repeat(64);
      server.workspaceBlobs.push({ project_id: project.id, sha256, size: 5, state: "stored", uploaded_by: server.users.get(who)!, created_at: 0, released_at: null });
      server.storageObjects.set(`${project.id}/blobs/${sha256}`, Buffer.from("12345"));
    }
    server.storageObjects.set(`${crypto.randomUUID()}/blobs/${"9".repeat(64)}`, Buffer.from("other"));
    await a.service.refresh();
    await b.service.refresh();
    return { server, a, b, project, folder };
  }

  it("takes three steps in order, and deletes nothing before the last one with the exact name", async () => {
    const { server, a, project, folder } = await owned();
    const start = await a.service.beginDeletion("shared", project.id, null);
    expect(start).toMatchObject({ name: "Shared", has: { members: 2, files: 2, bytes: 10 } });
    await expect(a.service.confirmDeletion(start.session, "Shared")).rejects.toThrow(/Nothing was deleted/);
    await a.service.acknowledgeDeletion(start.session);
    for (const wrong of ["shared", "Shared ", "", undefined]) await expect(a.service.confirmDeletion(start.session, wrong)).rejects.toThrow(/Nothing was deleted/);
    expect(server.projects).toHaveLength(1);
    expect(server.storageObjects.size).toBe(3);

    const { deletion, view } = await a.service.confirmDeletion(start.session, "Shared");
    expect(deletion).toMatchObject({ project: project.id, state: "deleting", stage: "files", filesLeft: 2 });
    expect(view.teams).toEqual([]);
    expect(view.deletions).toHaveLength(1);
    // The confirmation is used up.
    await expect(a.service.confirmDeletion(start.session, "Shared")).rejects.toThrow(/run out/);
    // The owner's app deletes the stored files, whoever uploaded them, and no other project's.
    await vi.waitFor(() => expect(a.service.view().deletions[0]).toMatchObject({ state: "deleted", name: null }));
    expect(server.storageObjects.size).toBe(1);
    // The folder is as it was.
    expect(fs.readFileSync(path.join(folder, "mine.txt"), "utf8")).toBe("local work");
  });

  it("leaves everything as it was when it is cancelled", async () => {
    const { server, a, project } = await owned();
    const start = await a.service.beginDeletion("shared", project.id, null);
    await a.service.acknowledgeDeletion(start.session);
    await a.service.cancelDeletion(start.session);
    await expect(a.service.confirmDeletion(start.session, "Shared")).rejects.toThrow(/run out/);
    expect((await a.service.refresh()).teams[0]!.projects).toHaveLength(1);
    expect(server.storageObjects.size).toBe(3);
  });

  it("goes on after the app was closed in the middle, and says when a server still has to clean up", async () => {
    const { server, a, project } = await owned();
    server.hostingLeft = 1;
    const start = await a.service.beginDeletion("shared", project.id, null);
    await a.service.acknowledgeDeletion(start.session);
    const { deletion } = await a.service.confirmDeletion(start.session, "Shared");
    expect(deletion).toMatchObject({ stage: "hosting", hostingLeft: 1 });
    // Closed before a single file was deleted; the app that is started next finds the rest by itself.
    expect(server.storageObjects.size).toBe(3);
    server.offline = true;
    await new Promise((r) => setTimeout(r, 30));
    server.offline = false;
    expect(server.storageObjects.size).toBe(3);
    const again = a.restart();
    await again.service.refresh();
    await vi.waitFor(() => expect(again.service.view().deletions[0]).toMatchObject({ state: "deleting", stage: "hosting", filesLeft: 0 }), 8_000);
    expect(server.storageObjects.size).toBe(1);
    server.deletions[0]!.hosting = 0;
    await again.service.retryDeletion(deletion.id);
    expect(again.service.view().deletions[0]).toMatchObject({ state: "deleted" });
  }, 15_000);

  it("is gone for a member who was away, whose files stay", async () => {
    const { server, a, b, project } = await owned();
    const start = await a.service.beginDeletion("shared", project.id, null);
    await a.service.acknowledgeDeletion(start.session);
    await a.service.confirmDeletion(start.session, "Shared");
    expect(await b.service.deletedProjects([project.id, "local-1", crypto.randomUUID()])).toEqual([project.id]);
    expect((await b.service.refresh()).teams).toEqual([]);
    await expect(b.service.retryDeletion(server.deletions[0]!.id)).rejects.toThrow(/not there any more/);
  });

  it("deletes a solo project's cloud part under its own name", async () => {
    const { a } = await owned();
    const start = await a.service.beginDeletion("solo", "local-1", "My game");
    await a.service.acknowledgeDeletion(start.session);
    expect((await a.service.confirmDeletion(start.session, "My game")).deletion).toMatchObject({ kind: "solo", project: "local-1", state: "deleted" });
  });

  it("refuses what is not a project or a confirmation before asking the server, and says when the server cannot do it yet", async () => {
    const { server, a, project } = await owned();
    const before = server.requests.length;
    await expect(a.service.beginDeletion("team", project.id, null)).rejects.toThrow();
    await expect(a.service.beginDeletion("shared", "x", null)).rejects.toThrow();
    await expect(a.service.beginDeletion("solo", "ok", " ")).rejects.toThrow();
    await expect(a.service.acknowledgeDeletion("x")).rejects.toThrow();
    expect(server.requests).toHaveLength(before);
    server.lifecycleMissing = true;
    await expect(a.service.beginDeletion("shared", project.id, null)).rejects.toThrow(/cannot do this yet/);
  });
});

describe("Team chat", () => {
  async function twoInAProject() {
    const server = new FakeSupabase();
    const a = computer("a", server);
    const b = computer("b", server);
    await signIn(a.service, "a@example.test");
    const teamId = (await a.service.createTeam("T")).teams[0]!.id;
    const pick = await a.service.inspectFolder(checkout(`chat-${crypto.randomUUID()}`, { origin: "https://github.com/seastick/chat.git" }));
    const project = (await a.service.registerProject({ teamId, selectionId: pick.id, localProjectId: "la", name: "P" })).teams[0]!.projects[0]!;
    const code = (await a.service.createInvite(teamId, "b@example.test")).invite.code;
    await signIn(b.service, "b@example.test");
    await b.service.acceptInvite(code);
    return { server, a, b, project };
  }

  it("lets both people write and read the project's chat, oldest first, with usernames", async () => {
    const { a, b, project } = await twoInAProject();
    await a.service.sendTeamMessage(project.id, "  I fix the login page  ");
    await b.service.sendTeamMessage(project.id, "I take the tests");
    await a.service.refreshChat(project.id);
    const chat = a.service.view().chat[project.id]!;
    expect(chat.needsUpdate).toBe(false);
    expect(chat.messages.map((m) => [m.authorName, m.body, m.kind])).toEqual([["a_user", "I fix the login page", "message"], ["b_user", "I take the tests", "message"]]);
    expect(chat.at).toBeGreaterThan(0);
    // A Manager summary the user chose to share is marked as such.
    await b.service.sendTeamMessage(project.id, "Summary: A does login, B does tests.", "summary");
    expect(b.service.view().chat[project.id]!.messages.at(-1)).toMatchObject({ kind: "summary", authorName: "b_user" });
  });

  it("refuses empty or too long messages, and projects the account is not in", async () => {
    const { a, project } = await twoInAProject();
    await expect(a.service.sendTeamMessage(project.id, "   ")).rejects.toThrow(/1 to 4,000/);
    await expect(a.service.sendTeamMessage(project.id, "x".repeat(4001))).rejects.toThrow(/1 to 4,000/);
    await expect(a.service.sendTeamMessage("not-a-project", "hej")).rejects.toThrow(/Unknown shared project/);
  });

  it("says plainly when the Teams server has no team chat yet, instead of failing", async () => {
    const { server, a, project } = await twoInAProject();
    server.chatMissing = true;
    await a.service.refreshChat(project.id);
    expect(a.service.view().chat[project.id]).toMatchObject({ needsUpdate: true, messages: [] });
    expect(a.service.view().chat[project.id]!.problem).toMatch(/team_chat\.sql/);
    await expect(a.service.sendTeamMessage(project.id, "hej")).rejects.toThrow(/does not have the team chat yet/);
  });

  it("gives the Manager the latest team chat in Team right now, as data, with a request to sort it", async () => {
    const { a, b, project } = await twoInAProject();
    await b.service.sendTeamMessage(project.id, "Please make the sidebar blue");
    await a.service.sendTeamMessage(project.id, "I am changing the sidebar layout");
    // A reads the team again (B joined after A loaded it), which also reads the chat.
    await a.service.refresh();
    const note = a.service.teamNow("la")!;
    expect(note).toContain("Team chat of the last day");
    expect(note).toContain('@b_user: "Please make the sidebar blue"');
    expect(note).toContain('the user (you work for them): "I am changing the sidebar layout"');
    expect(note).toMatch(/Sort and sync/);
    // Signing out leaves no chat behind for the next account.
    await a.service.signOut();
    expect(a.service.view().chat).toEqual({});
  });
});

describe("Opening a shared project from an invitation", () => {
  const gitEnv = { ...process.env, GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.test", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.test" };
  const text = (file: string) => fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");

  it("clones the project's repository once, reuses it on retry and restart, and shares one tree", async () => {
    const server = new FakeSupabase();
    // A local bare repository stands in for github.com/seastick/opened.
    const remotes = path.join(tmp, `remotes-${crypto.randomUUID()}`) + path.sep;
    const bare = path.join(remotes, "seastick", "opened.git");
    fs.mkdirSync(bare, { recursive: true });
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare]);
    const repoA = checkout(`opened-a-${crypto.randomUUID()}`, { origin: "https://github.com/seastick/opened.git" });
    execFileSync("git", ["-C", repoA, "checkout", "-q", "-b", "main"]);
    fs.writeFileSync(path.join(repoA, "README.md"), "hello\n");
    execFileSync("git", ["-C", repoA, "add", "README.md"], { env: gitEnv });
    execFileSync("git", ["-C", repoA, "commit", "-q", "-m", "first"], { env: gitEnv });
    execFileSync("git", ["-C", repoA, "push", "-q", bare, "main"], { env: gitEnv });
    const spawn = gitSpawner(() => gitEnv, remotes.split(path.sep).join("/"));
    const reposB = path.join(tmp, `repos-b-${crypto.randomUUID()}`);
    const granted: [string, string][] = [];
    const a = computer("oa", server);
    const b = computer("ob", server, () => server.now, { reposFolder: () => reposB, spawnGit: spawn, grantCheckout: (id, folder) => granted.push([id, folder]) });
    await signIn(a.service, "ann@example.test");
    await signIn(b.service, "bob@example.test");
    const bobId = server.users.get("bob@example.test")!;
    const ann = server.users.get("ann@example.test")!;
    await a.service.sendFriendRequest("bob_user");
    await b.service.refreshSocial();
    await b.service.respondFriend(b.service.view().friends[0]!.requestId, true);
    await a.service.refreshSocial();
    const pick = await a.service.inspectFolder(repoA);
    const va = await a.service.startProjectTogether({ friendUserId: bobId, localProjectId: "local-a", selectionId: pick.id, name: "Opened", remote: "origin" });
    const shared = va.teams.find((t) => t.name === "Opened")!.projects[0]!;
    const projectId = shared.id;
    expect(shared).toMatchObject({ branch: "main", repoUrl: "https://github.com/seastick/opened.git" });
    // Ann saves her own tree.
    const tree = { nodes: [{ id: "manager", name: "Manager", role: "Manager" }, { id: "b1", name: "Builder", role: "Builder" }], edges: [{ id: "e1", from: "manager", to: "b1" }] };
    expect((await a.service.saveTree(projectId, tree, 0)).outcome).toBe("saved");

    await b.service.refreshSocial();
    const invite = b.service.view().projectInvites[0]!;
    await b.service.respondProjectInvite(invite.id, true);

    // Bob opens it: no folder picker, the repository is cloned into the folder for repositories.
    const first = await b.service.openSharedProject(projectId);
    expect(first).toMatchObject({ localProjectId: `shared-${projectId}`, reused: false, path: path.join(reposB, "opened") });
    expect(text(path.join(reposB, "opened", "README.md"))).toBe("hello\n");
    expect(first.view.teams[0]!.projects[0]!.link).toMatchObject({ localProjectId: `shared-${projectId}`, state: "linked", branch: "main" });
    // Bob sees Ann's tree (as hers) and has none of his own yet.
    expect(first.view.trees[projectId]!.members[ann]).toMatchObject({ version: 1, graph: tree });
    expect(first.view.trees[projectId]!.members[bobId]).toBeUndefined();
    expect(granted).toEqual([[`shared-${projectId}`, path.join(reposB, "opened")]]);
    expect(first.view.checkouts[projectId]?.state).toBe("ready");

    // Twice at once, again, and after a restart: the same project, link and folder.
    const [x, y] = await Promise.all([b.service.openSharedProject(projectId), b.service.openSharedProject(projectId)]);
    expect([x.localProjectId, y.localProjectId]).toEqual([`shared-${projectId}`, `shared-${projectId}`]);
    expect(x.reused).toBe(true);
    const restarted = b.restart();
    await restarted.service.refresh();
    const again = await restarted.service.openSharedProject(projectId);
    expect(again).toMatchObject({ localProjectId: `shared-${projectId}`, reused: true, path: path.join(reposB, "opened") });
    expect(fs.readdirSync(reposB)).toEqual(["opened"]);
    const links = JSON.parse(fs.readFileSync(path.join(b.dir, "links.json"), "utf8")) as { links: { sharedProjectId: string }[] };
    expect(links.links.filter((l) => l.sharedProjectId === projectId)).toHaveLength(1);

    // Bob saves his own tree; Ann sees it next to hers, and hers is unchanged. Each save is per person:
    // Bob's version starts at 1 for his own tree. A stale save of my own tree is a conflict with my tree.
    const bobs = { nodes: [{ id: "manager", name: "Manager", role: "Manager" }, { id: "t1", name: "Tester", role: "Tester" }], edges: [] };
    expect((await restarted.service.saveTree(projectId, bobs, 0)).outcome).toBe("saved");
    await a.service.refreshTrees(projectId);
    expect(a.service.view().trees[projectId]!.members).toMatchObject({ [ann]: { version: 1, graph: tree }, [bobId]: { version: 1, graph: bobs } });
    expect((await a.service.saveTree(projectId, { ...tree, nodes: [...tree.nodes, { id: "x" }] }, 1)).outcome).toBe("saved");
    const stale = await a.service.saveTree(projectId, tree, 1);
    expect(stale).toMatchObject({ outcome: "conflict", version: 2 });
    expect(server.memberTrees.find((t) => t.user_id === bobId)!.tree).toEqual(bobs);

    // Update from origin/main: Ann pushes, Bob's copy fast-forwards. (The first call waits for the
    // update that opening started in the background: updates of one project run one at a time.)
    expect((await restarted.service.syncSharedProject(projectId)).checkouts[projectId]?.sync?.status).toBe("up_to_date");
    fs.writeFileSync(path.join(repoA, "README.md"), "hello again\n");
    execFileSync("git", ["-C", repoA, "commit", "-q", "-am", "second"], { env: gitEnv });
    execFileSync("git", ["-C", repoA, "push", "-q", bare, "main"], { env: gitEnv });
    const synced = await restarted.service.syncSharedProject(projectId);
    expect(synced.checkouts[projectId]?.sync).toMatchObject({ status: "updated" });
    expect(text(path.join(reposB, "opened", "README.md"))).toBe("hello again\n");
  });

  it("says what to fix when the repository cannot be cloned, and a retry works once it can", async () => {
    const server = new FakeSupabase();
    const remotes = path.join(tmp, `remotes-${crypto.randomUUID()}`) + path.sep;
    const spawn = gitSpawner(() => process.env, remotes.split(path.sep).join("/"));
    const reposB = path.join(tmp, `repos-f-${crypto.randomUUID()}`);
    const a = computer("fa", server, () => server.now, { reposFolder: () => reposB, spawnGit: spawn });
    await signIn(a.service, "fay@example.test");
    const va = await a.service.createTeam("Missing");
    const team = va.teams.find((t) => t.name === "Missing")!;
    const projectId = crypto.randomUUID();
    server.projects.push({ id: projectId, team_id: team.id, name: "Missing", repo_owner: "seastick", repo_name: "missing", repo_key: "github.com/seastick/missing" });
    await a.service.refresh();
    await expect(a.service.openSharedProject(projectId)).rejects.toThrow(/Retry/);
    expect(a.service.view().checkouts[projectId]).toMatchObject({ state: "failed" });
    expect(fs.existsSync(path.join(reposB, "missing"))).toBe(false);
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", path.join(remotes, "seastick", "missing.git")]);
    const r = await a.service.openSharedProject(projectId);
    expect(r.localProjectId).toBe(`shared-${projectId}`);
    expect(a.service.view().checkouts[projectId]).toMatchObject({ state: "ready", problem: null });
  });
});

describe("Each member's own tree", () => {
  // The window applies the tree the service holds for me, so an older one drops the agents just added to it.
  it("keeps the tree saved while an older one was still being fetched", async () => {
    const server = new FakeSupabase();
    const real = server.fetch;
    let release!: () => void;
    let held!: () => void;
    const isHeld = new Promise<void>((done) => { held = done; });
    let slow = false;
    server.fetch = async (url, init) => {
      const answer = await real(url, init);
      if (slow && init.method === "GET" && url.includes("/member_trees")) await new Promise<void>((done) => { release = done; held(); });
      return answer;
    };
    const a = computer("race", server);
    await signIn(a.service, "amy@example.test");
    await a.service.createTeam("Team");
    const me = a.service.view().userId!;
    const team = server.teams[0]!;
    const projectId = crypto.randomUUID();
    server.projects.push({ id: projectId, team_id: team.id, name: "Game", repo_owner: "o", repo_name: "game", repo_key: "github.com/o/game" });
    await a.service.refresh();
    const before = { nodes: [{ id: "manager", role: "Manager" }], edges: [] };
    const after = { nodes: [...before.nodes, { id: "new-developer", role: "Developer" }], edges: [] };
    await a.service.saveTree(projectId, before, 0);
    slow = true;
    const fetching = a.service.refreshTrees(projectId);
    await isHeld;
    await a.service.saveTree(projectId, after, 1);
    release();
    await fetching;
    expect(a.service.view().trees[projectId]!.members[me]).toMatchObject({ version: 2, graph: after });
  });

  it("keeps the earlier shared tree as a read-only reference, assigned to nobody, and says when the server is older", async () => {
    const server = new FakeSupabase();
    const a = computer("ma", server);
    const b = computer("mb", server);
    await signIn(a.service, "amy@example.test");
    await signIn(b.service, "ben@example.test");
    const amy = server.users.get("amy@example.test")!;
    const ben = server.users.get("ben@example.test")!;
    const va = await a.service.createTeam("Pair");
    const team = va.teams.find((t) => t.name === "Pair")!;
    server.members.push({ team_id: team.id, user_id: ben, email: "ben@example.test", role: "member" });
    const projectId = crypto.randomUUID();
    server.projects.push({ id: projectId, team_id: team.id, name: "Pair", repo_owner: "o", repo_name: "pair", repo_key: "github.com/o/pair" });
    const old = { nodes: [{ id: "manager", role: "Manager" }, { id: "old", role: "Builder" }], edges: [] };
    server.trees.set(projectId, { tree: old, version: 4, updated_by: ben, updated_at: new Date(server.now).toISOString() });
    await a.service.refresh();
    await b.service.refresh();
    expect(a.service.view().trees[projectId]).toMatchObject({ members: {}, legacy: { version: 4, graph: old }, needsUpdate: false });

    const amys = { nodes: [{ id: "manager", role: "Manager", name: "Amy's Manager" }], edges: [] };
    const bens = { nodes: [{ id: "manager", role: "Manager", name: "Ben's Manager" }, { id: "t", role: "Tester" }], edges: [{ id: "e", from: "manager", to: "t" }] };
    await a.service.saveTree(projectId, amys, 0);
    await b.service.saveTree(projectId, bens, 0);
    await a.service.refreshTrees(projectId);
    const trees = a.service.view().trees[projectId]!;
    expect(Object.keys(trees.members).sort()).toEqual([amy, ben].sort());
    expect(trees.members[ben]!.graph).toEqual(bens);
    expect(trees.members[amy]!.graph).toEqual(amys);
    // The earlier shared tree is unchanged and in nobody's tree.
    expect(trees.legacy).toMatchObject({ version: 4, graph: old });
    expect(JSON.stringify(trees.members)).not.toContain('"old"');
    // Saving goes to my own row only: Amy's save never changes Ben's.
    await a.service.saveTree(projectId, { ...amys, nodes: [...amys.nodes, { id: "x", role: "Builder" }] }, 1);
    expect(server.memberTrees.find((t) => t.user_id === ben)!.tree).toEqual(bens);
    // An older server without member trees: the trees say so, and saving explains it.
    server.memberTreesMissing = true;
    await a.service.refreshTrees(projectId);
    expect(a.service.view().trees[projectId]).toMatchObject({ needsUpdate: true, legacy: { version: 4 } });
    expect(a.service.view().trees[projectId]!.problem).toMatch(/member_trees\.sql/);
  });
});

describe("announcing the workspace version", () => {
  const none = { downloaded: [], uploaded: [], removed: [], renamed: [] };
  it("announces the first version, and after a cycle that moved files", () => {
    expect(announceVersion(null, { version: 4 }, none)).toBe(true);
    expect(announceVersion(4, { version: 6 }, { ...none, downloaded: ["a.txt"] })).toBe(true);
    expect(announceVersion(4, { version: 6 }, { ...none, uploaded: ["a.txt"] })).toBe(true);
  });
  it("never answers its own announcement: a version moved only by work entries is not announced", () => {
    // The loop: announce v5 → the entry makes v6 → the broadcast starts a cycle → v6 announced → v7 …
    let last: number | null = 5;
    let writes = 0;
    for (let v = 6; v < 50; v += 1) {
      if (announceVersion(last, { version: v }, none)) { writes += 1; last = v; }
    }
    expect(writes).toBe(0);
    expect(announceVersion(5, { version: 5 }, { ...none, downloaded: ["a"] })).toBe(false);
    expect(announceVersion(5, { version: null }, none)).toBe(false);
  });
});
