// Universal Workspace phase 3, end to end: two people's desktop Teams services (and an outsider)
// against the stand-in Supabase, with
//   - managed workspaces (0rqestra Cloud) in the stand-in's Storage, and
//   - an owner-run workspace server over HTTP.
// Covers setup (and retry for the owner's server), joining with two accounts without an address or
// folder, working on the same files, persistence after reconnecting and restarting, quota warnings and the
// automatic cleanup of old versions, cross-project denial, and revoking access.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { FakeSupabase } from "../../../desktop/src/main/teams/fake-supabase.fixture.ts";
import { gitRunner } from "../../../desktop/src/main/teams/git-checkout.ts";
import { LinkStore, SessionStore } from "../../../desktop/src/main/teams/local-store.ts";
import { JoinStore } from "../../../desktop/src/main/teams/project-join.ts";
import { TeamsService } from "../../../desktop/src/main/teams/teams-service.ts";
import { RemoteWorkspaceClient } from "../../../desktop/src/main/workspace/remote-workspace.ts";
import { LocalStorage, ProvisionError } from "./provision.ts";
import { createWorkspaceServer } from "./server.ts";
import { WorkspaceStore } from "./store.ts";
import { supabaseTickets } from "./tickets.ts";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orq-wsjoin-"));
afterAll(() => {
  try {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    /* left in the temp folder */
  }
});
const SB = "https://test.supabase.co";
const box = { available: () => true, encrypt: (t) => Buffer.from(t), decrypt: (d) => d.toString() };
const read = (f) => fs.readFileSync(f, "utf8");
const DAY = 86_400_000;

let running = [];
afterEach(async () => {
  for (const s of running) await new Promise((r) => s.close(() => r()));
  running = [];
});

async function workspaceServer(server, root, port, storage = new LocalStorage(root)) {
  const audience = `http://127.0.0.1:${port}`;
  const http = createWorkspaceServer({
    store: new WorkspaceStore(root),
    tickets: supabaseTickets({ url: SB, publishableKey: "sb_publishable_test", audience, fetch: server.fetch, ttlMs: 0 }),
    storage,
    defaultQuotaBytes: 8 * 1024 * 1024,
    maxQuotaBytes: 16 * 1024 * 1024,
    allowInsecure: true,
  });
  await new Promise((r, j) => http.once("error", j).listen(port, "127.0.0.1", r));
  running.push(http);
  return { http, audience };
}

const freePort = async () => {
  const { createServer } = await import("node:net");
  return new Promise((r) => { const s = createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
};

function computer(name, server, extra = {}) {
  const dir = path.join(tmp, `${name}-${crypto.randomUUID()}`);
  const make = () => new TeamsService({
    config: () => ({ ok: true, config: { url: SB, publishableKey: "sb_publishable_test", source: "test" } }),
    fetch: server.fetch,
    sessions: new SessionStore(path.join(dir, "session.bin"), box),
    links: new LinkStore(path.join(dir, "links.json")),
    joins: new JoinStore(path.join(dir, "joins.json")),
    git: gitRunner(() => process.env),
    emit: () => undefined,
    workspaceDir: (id) => path.join(dir, "workspaces", "remote", id),
    ...extra,
  });
  return { dir, service: make(), restart: make };
}

async function register(service, email) {
  await service.sendCode(email, { mode: "register", username: `${email.split("@")[0]}_user` });
  await service.verifyCode("123456");
}

async function friends(a, b, bEmail) {
  await a.sendFriendRequest(`${bEmail.split("@")[0]}_user`);
  await b.refreshSocial();
  await b.respondFriend(b.view().friends.find((f) => f.state === "incoming").requestId, true);
  await a.refreshSocial();
}

const shared = (service, name) => service.view().teams.flatMap((t) => t.projects).find((p) => p.name === name);

describe("Managed workspaces (0rqestra Cloud in Supabase Storage), end to end", () => {
  it("sets up, joins without an address, shares files, survives reconnecting, warns about the quota, cleans up old versions, and revokes", async () => {
    const supa = new FakeSupabase();
    const annFolder = path.join(tmp, `ann-project-${crypto.randomUUID()}`);
    fs.mkdirSync(path.join(annFolder, "src"), { recursive: true });
    fs.writeFileSync(path.join(annFolder, "README.md"), "# Report\n");
    fs.writeFileSync(path.join(annFolder, "src", "app.js"), "console.log('hi')\n");
    fs.mkdirSync(path.join(annFolder, "node_modules", "x"), { recursive: true });
    fs.writeFileSync(path.join(annFolder, "node_modules", "x", "big.js"), "skip me");
    const granted = [];
    const ann = computer("ann", supa, { seedFolder: () => annFolder, grantCheckout: (id, f) => granted.push([id, f]) });
    const bobGrants = [];
    const bob = computer("bob", supa, { grantCheckout: (id, f) => bobGrants.push([id, f]) });
    const carl = computer("carl", supa);
    await register(ann.service, "ann@example.test");
    await register(bob.service, "bob@example.test");
    await register(carl.service, "carl@example.test");
    await friends(ann.service, bob.service, "bob@example.test");
    const bobId = supa.users.get("bob@example.test");
    await ann.service.startProjectTogether({ friendUserId: bobId, localProjectId: "ann-local", name: "Report" });
    const project = shared(ann.service, "Report");

    // 1. Setup: ready at once (no server), Ann's files uploaded, no address and no credential stored.
    const setup = await ann.service.setupProjectWorkspace({ sharedProjectId: project.id, kind: "managed", quotaBytes: 2 * 1024 * 1024, retentionDays: 7 });
    expect(setup.report.uploaded.sort()).toEqual(["README.md", "src/app.js"]);
    expect(supa.workspaces.get(project.id)).toMatchObject({ kind: "managed", endpoint: null, status: "ready", retention_days: 7 });
    expect(Object.keys(supa.workspaces.get(project.id)).sort()).toEqual(["cleanup_at_percent", "endpoint", "kind", "last_error", "project_id", "quota_bytes", "retention_days", "status"]);
    expect([...supa.storageObjects.keys()].every((k) => k.startsWith(`${project.id}/blobs/`))).toBe(true);
    expect(shared(ann.service, "Report").workspace).toMatchObject({ kind: "managed", status: "ready", usage: { files: 2, warning: null, retentionDays: 7 } });
    const again = await ann.service.setupProjectWorkspace({ sharedProjectId: project.id, kind: "managed" });
    expect(again.report.uploaded).toEqual([]);
    expect(granted[0][1]).toBe(path.join(ann.dir, "workspaces", "remote", project.id, "files"));

    // 2. Bob joins: no address, no folder; his own session; the files are on his computer.
    await bob.service.refreshSocial();
    const invite = bob.service.view().projectInvites.find((i) => i.direction === "incoming");
    const { join } = await bob.service.joinProject(invite.id);
    const bobFiles = path.join(bob.dir, "workspaces", "remote", project.id, "files");
    expect(join).toMatchObject({ state: "joined", role: "member", workspace: { kind: "managed", path: bobFiles } });
    expect(join.message).toMatch(/0rqestra Cloud workspace/);
    expect(read(path.join(bobFiles, "src", "app.js"))).toBe("console.log('hi')\n");
    expect(fs.existsSync(path.join(bobFiles, "node_modules"))).toBe(false);
    expect(bobGrants).toEqual([[`shared-${project.id}`, bobFiles]]);

    // 3. Same files both ways; a change on both sides is never overwritten.
    fs.writeFileSync(path.join(bobFiles, "README.md"), "# Report\n\nBob was here.\n");
    expect((await bob.service.pushWorkspace(project.id)).report.uploaded).toEqual(["README.md"]);
    const annFiles = path.join(ann.dir, "workspaces", "remote", project.id, "files");
    expect((await ann.service.pullWorkspace(project.id)).report.downloaded).toEqual(["README.md"]);
    expect(read(path.join(annFiles, "README.md"))).toMatch(/Bob was here/);
    fs.writeFileSync(path.join(annFiles, "src", "app.js"), "ann\n");
    fs.writeFileSync(path.join(bobFiles, "src", "app.js"), "bob\n");
    await ann.service.pushWorkspace(project.id);
    expect((await bob.service.pushWorkspace(project.id)).report.conflicts.map((c) => c.path)).toEqual(["src/app.js"]);
    // Phase 4: the conflict is kept (both versions) until Bob chooses, not reported again on every pull.
    await bob.service.pullWorkspace(project.id);
    expect(bob.service.view().sync[project.id].conflicts.map((c) => c.path)).toEqual(["src/app.js"]);
    expect(read(path.join(bobFiles, "src", "app.js"))).toBe("bob\n");

    // 4. Persistence after reconnecting: offline, then Bob's app restarts and gets what is there.
    supa.offline = true;
    await expect(bob.service.pullWorkspace(project.id)).rejects.toThrow();
    supa.offline = false;
    const bobAgain = bob.restart();
    await bobAgain.refresh();
    // Phase 4: Ann changes it after Bob reconnects; his restarted app brings the change in.
    fs.writeFileSync(path.join(annFiles, "README.md"), "# Report\n\nBob was here. Ann too.\n");
    await ann.service.pushWorkspace(project.id);
    expect((await bobAgain.pullWorkspace(project.id)).report.downloaded).toContain("README.md");
    expect(read(path.join(bobFiles, "README.md"))).toMatch(/Bob was here. Ann too/);

    // 5. Old versions are cleaned up after the retention (7 days), never the current files.
    const versionsBefore = supa.workspaceBlobs.filter((b) => b.project_id === project.id).length;
    for (const b of supa.workspaceBlobs) if (b.released_at !== null) b.released_at -= 8 * DAY;
    fs.writeFileSync(path.join(annFiles, "notes.md"), "trigger an upload\n");
    await ann.service.pushWorkspace(project.id);
    const left = supa.workspaceBlobs.filter((b) => b.project_id === project.id);
    expect(left.length).toBeLessThan(versionsBefore + 1);
    // No old version is left; everything stored is used by a current file (an upload that was refused as a
    // conflict stays "pending" for up to a day, so an upload in progress is never cleaned up under it).
    expect(left.filter((b) => b.released_at !== null)).toEqual([]);
    expect(left.filter((b) => b.state === "stored").every((b) => supa.workspaceFiles.some((f) => f.project_id === project.id && f.sha256 === b.sha256))).toBe(true);
    expect((await bobAgain.pullWorkspace(project.id)).report.downloaded).toContain("notes.md");

    // 6. Room for new versions: when an upload does not fit, the oldest old versions go first (even
    //    within the retention), so the workspace does not fill up with history. Above 80 % a warning
    //    shows; when current files alone do not fit, uploading stops with a clear message.
    const big = (n) => crypto.randomBytes(n);
    const usage = () => shared(ann.service, "Report").workspace.usage;
    for (let i = 0; i < 3; i++) {
      fs.writeFileSync(path.join(annFiles, "data.bin"), big(700 * 1024));
      const r = await ann.service.pushWorkspace(project.id);
      expect(r.report.full ?? null).toBeNull();
      expect(r.report.uploaded).toEqual(["data.bin"]);
    }
    expect(usage().usedBytes).toBeLessThanOrEqual(2 * 1024 * 1024);
    expect(usage().historyBytes).toBeGreaterThan(0);
    fs.writeFileSync(path.join(annFiles, "more.bin"), big(1000 * 1024));
    const high = await ann.service.pushWorkspace(project.id);
    expect(high.report.full ?? null).toBeNull();
    // Over 80 %: old versions were trimmed after the upload, and what is left is current files (plus Bob's
    // 4-byte upload refused as a conflict earlier, kept for a day in case an upload is still under way).
    expect(usage().warning).toBe("high");
    expect(usage().historyBytes).toBeLessThan(1024);
    expect(supa.workspaceBlobs.filter((b) => b.project_id === project.id && b.released_at !== null)).toEqual([]);
    fs.writeFileSync(path.join(annFiles, "too-much.bin"), big(600 * 1024));
    const full = await ann.service.pushWorkspace(project.id);
    expect(full.report.full).toMatch(/workspace is full/);
    expect(fs.existsSync(path.join(annFiles, "too-much.bin"))).toBe(true);
    expect(supa.workspaceBlobs.filter((b) => b.project_id === project.id).reduce((n, b) => n + b.size, 0)).toBeLessThanOrEqual(2 * 1024 * 1024);

    // 7. Cross-project denial: a second project Bob is not in.
    await friends(ann.service, carl.service, "carl@example.test");
    await ann.service.startProjectTogether({ friendUserId: supa.users.get("carl@example.test"), localProjectId: "ann-other", name: "Other" });
    const other = shared(ann.service, "Other");
    await ann.service.setupProjectWorkspace({ sharedProjectId: other.id, kind: "managed" });
    await expect(bobAgain.pullWorkspace(other.id)).rejects.toThrow(/Unknown|not a member/);
    const otherName = [...supa.storageObjects.keys()].find((k) => k.startsWith(other.id)) ?? `${other.id}/blobs/${"0".repeat(64)}`;
    const peek = await supa.fetch(`${SB}/storage/v1/object/authenticated/workspaces/${otherName}`, { method: "GET", headers: { apikey: "sb_publishable_test", Authorization: `Bearer ${[...supa.tokens].find(([, t]) => t.userId === bobId)[0]}` } });
    expect(peek.ok).toBe(false);
    await expect(carl.service.pullWorkspace(project.id)).rejects.toThrow(/Unknown|not a member/);

    // 8. Revoking ends Bob's access at once (reading too); he stays in the project; restoring gives it back.
    await ann.service.setWorkspaceAccess(project.id, bobId, false);
    expect(shared(ann.service, "Report").workspace.revoked).toEqual([bobId]);
    const bobLocal = (await import("node:fs")).readdirSync(bobFiles, { recursive: true }).length;
    await expect(bobAgain.pullWorkspace(project.id)).rejects.toThrow(/ended your access/);
    // Losing access never deletes this computer's copies (the server shows no files to him now).
    expect(fs.readdirSync(bobFiles, { recursive: true }).length).toBe(bobLocal);
    expect(fs.existsSync(path.join(bobFiles, "README.md"))).toBe(true);
    expect((await bobAgain.refresh(), shared(bobAgain, "Report"))).toBeTruthy();
    await ann.service.setWorkspaceAccess(project.id, bobId, true);
    await expect(bobAgain.pullWorkspace(project.id)).resolves.toBeTruthy();
    supa.members = supa.members.filter((m) => m.user_id !== bobId);
    await expect(bobAgain.pullWorkspace(project.id)).rejects.toThrow();
  });
});

describe("Owner-run workspace server, end to end", () => {
  it("provisions with retry, joins, keeps files across a server restart, denies other projects, and revokes", async () => {
    const supa = new FakeSupabase();
    const port = await freePort();
    const root = path.join(tmp, `own-${crypto.randomUUID()}`);
    let failures = 5;
    const flaky = { async ensureStorage() { if (failures-- > 0) throw new ProvisionError(true, "Storage is not ready yet."); return { kind: "local", ready: true, detail: root }; } };
    await workspaceServer(supa, root, port, flaky);
    const OWN = `http://127.0.0.1:${port}`;
    const granted = [];
    const ann = computer("own-ann", supa, { grantCheckout: (id, f) => granted.push([id, f]) });
    const bob = computer("own-bob", supa);
    await register(ann.service, "ann@example.test");
    await register(bob.service, "bob@example.test");
    await friends(ann.service, bob.service, "bob@example.test");
    const bobId = supa.users.get("bob@example.test");
    await ann.service.startProjectTogether({ friendUserId: bobId, localProjectId: "a", name: "Own" });
    const project = shared(ann.service, "Own");
    await expect(bob.service.setupProjectWorkspace({ sharedProjectId: project.id, kind: "remote", endpoint: OWN })).rejects.toThrow(/Unknown shared project|owner/);
    await expect(ann.service.setupProjectWorkspace({ sharedProjectId: project.id, kind: "remote", endpoint: "http://example.test" })).rejects.toThrow(/https/);
    await expect(ann.service.setupProjectWorkspace({ sharedProjectId: project.id, kind: "remote", endpoint: OWN })).rejects.toThrow(/could not be set up.*retry/i);
    expect(supa.workspaces.get(project.id)).toMatchObject({ status: "failed" });
    expect(granted).toEqual([]);
    await ann.service.setupProjectWorkspace({ sharedProjectId: project.id, kind: "remote", endpoint: OWN });
    expect(supa.workspaces.get(project.id)).toMatchObject({ status: "ready", endpoint: OWN });
    const annFiles = path.join(ann.dir, "workspaces", "remote", project.id, "files");
    fs.writeFileSync(path.join(annFiles, "plan.md"), "plan\n");
    await ann.service.pushWorkspace(project.id);
    expect(shared(ann.service, "Own").workspace.usage).toMatchObject({ usedBytes: 5, retentionDays: null });

    await bob.service.refreshSocial();
    const { join } = await bob.service.joinProject(bob.service.view().projectInvites[0].id);
    expect(join).toMatchObject({ state: "joined", workspace: { kind: "remote" } });
    expect(join.message).toMatch(/owner's workspace server/);
    expect(read(path.join(join.workspace.path, "plan.md"))).toBe("plan\n");

    // The server restarts with the same storage; Bob reconnects.
    for (const s of running) await new Promise((r) => s.close(() => r()));
    running = [];
    await expect(bob.service.pullWorkspace(project.id)).rejects.toThrow(/could not be reached/);
    await workspaceServer(supa, root, port);
    // Phase 4: a file removed here is a change of Bob's (sent, not undone), so the check is a change Ann
    // makes after the restart reaching Bob.
    fs.writeFileSync(path.join(ann.dir, "workspaces", "remote", project.id, "files", "plan.md"), "plan v2\n");
    await ann.service.pushWorkspace(project.id);
    expect((await bob.service.pullWorkspace(project.id)).report.downloaded).toEqual(["plan.md"]);
    expect(read(path.join(join.workspace.path, "plan.md"))).toBe("plan v2\n");

    // Bob's ticket does not open another project's workspace on the same server.
    const bobTicket = [...supa.workspaceTickets.entries()].find(([, t]) => t.user_id === bobId)[0];
    await expect(new RemoteWorkspaceClient(crypto.randomUUID(), async () => ({ ticket: bobTicket, endpoint: OWN })).list()).rejects.toMatchObject({ code: "unauthorized" });

    // Revoking ends his access at once, also with a ticket he kept.
    await ann.service.setWorkspaceAccess(project.id, bobId, false);
    await expect(bob.service.pullWorkspace(project.id)).rejects.toThrow(/ended your access/);
    await ann.service.setWorkspaceAccess(project.id, bobId, true);
    await expect(bob.service.pullWorkspace(project.id)).resolves.toBeTruthy();
    const p = supa.projects.find((x) => x.id === project.id);
    expect([p.repo_owner, p.repo_key]).toEqual([null, null]);
  });
});
