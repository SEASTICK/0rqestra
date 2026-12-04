// Universal Workspace phase 6, end to end: the full flow with two independent desktop clients (own
// accounts, sessions, folders and Teams services), against 0rqestra Cloud in the stand-in Supabase and an
// owner-run workspace server over real HTTP:
//   project created with its files in the workspace (no GitHub) → friend invited → joins automatically and
//   inherits the workspace → only the owner and admins configure it → concurrent edits → offline and
//   reconnect → revocation during an active session → history and restore → project isolation.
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
import { LocalStorage } from "./provision.ts";
import { createWorkspaceServer } from "./server.ts";
import { WorkspaceStore } from "./store.ts";
import { supabaseTickets } from "./tickets.ts";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orq-ws6-"));
afterAll(() => {
  try {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    /* left in the temp folder */
  }
});
const SB = "https://test.supabase.co";
const box = { available: () => true, encrypt: (t) => Buffer.from(`enc:${t}`), decrypt: (d) => d.toString().replace(/^enc:/, "") };
let closers = [];
afterEach(async () => {
  for (const c of closers.reverse()) await c();
  closers = [];
});

const freePort = async () => {
  const { createServer } = await import("node:net");
  return new Promise((r) => { const s = createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
};

function supabaseNet(supa) {
  const net = { offline: false };
  net.fetch = async (url, init) => {
    if (net.offline) throw new TypeError("fetch failed: offline");
    return supa.fetch(url, init);
  };
  return net;
}

function computer(name, net, extra = {}) {
  const dir = path.join(tmp, `${name}-${crypto.randomUUID()}`);
  const service = new TeamsService({
    config: () => ({ ok: true, config: { url: SB, publishableKey: "sb_publishable_test", source: "test" } }),
    fetch: net.fetch,
    sessions: new SessionStore(path.join(dir, "session.bin"), box),
    links: new LinkStore(path.join(dir, "links.json")),
    joins: new JoinStore(path.join(dir, "joins.json")),
    git: gitRunner(() => process.env),
    emit: () => undefined,
    workspaceDir: (id) => path.join(dir, "workspaces", "remote", id),
    workLogFile: path.join(dir, "work-log.json"),
    autoSync: false,
    ...extra,
  });
  closers.push(async () => service.signOut().catch(() => undefined));
  return { dir, service };
}

async function register(service, email) {
  await service.sendCode(email, { mode: "register", username: `${email.split("@")[0]}_user` });
  await service.verifyCode("123456");
}

async function ownServer(supa, root) {
  const port = await freePort();
  const endpoint = `http://127.0.0.1:${port}`;
  const store = new WorkspaceStore(root);
  const server = createWorkspaceServer({
    store,
    tickets: supabaseTickets({ url: SB, publishableKey: "sb_publishable_test", audience: endpoint, fetch: supa.fetch, ttlMs: 0 }),
    storage: new LocalStorage(root),
    defaultQuotaBytes: 8 * 1024 * 1024,
    maxQuotaBytes: 16 * 1024 * 1024,
    allowInsecure: true,
  });
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  const ctl = { up: true };
  ctl.stop = () => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()); ctl.up = false; });
  ctl.start = () => new Promise((r) => server.listen(port, "127.0.0.1", () => { ctl.up = true; r(); }));
  closers.push(async () => { if (ctl.up) await ctl.stop(); });
  return { endpoint, store, ctl };
}

const rpc = (supa, token, fn, args) => supa.fetch(`${SB}/rest/v1/rpc/${fn}`, { method: "POST", headers: { apikey: "sb_publishable_test", Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(args) }).then(async (r) => ({ status: r.status, body: JSON.parse((await r.text()) || "null") }));

describe.each([["managed"], ["remote"]])("Phase 6 full flow, two clients, %s workspace", (kind) => {
  it("creates, invites, joins automatically, restricts configuration, edits concurrently, reconnects, revokes and restores", async () => {
    const supa = new FakeSupabase();
    const net = supabaseNet(supa);
    const own = kind === "remote" ? await ownServer(supa, path.join(tmp, `own-${crypto.randomUUID()}`)) : null;
    const seed = path.join(tmp, `atlas-src-${crypto.randomUUID()}`);
    fs.mkdirSync(path.join(seed, "src"), { recursive: true });
    fs.writeFileSync(path.join(seed, "README.md"), "# Atlas\n");
    fs.writeFileSync(path.join(seed, "src", "map.js"), "export const zoom = 1;\n");
    fs.writeFileSync(path.join(seed, ".env"), "SECRET=1\n");
    fs.writeFileSync(path.join(seed, "id_rsa"), "-----BEGIN OPENSSH PRIVATE KEY-----\n");
    const ann = computer("ann", net, { seedFolder: () => seed });
    const bob = computer("bob", net);
    await register(ann.service, "ann@example.test");
    await register(bob.service, "bob@example.test");
    await ann.service.sendFriendRequest("bob_user");
    await bob.service.refreshSocial();
    await bob.service.respondFriend(bob.service.view().friends.find((f) => f.state === "incoming").requestId, true);
    await ann.service.refreshSocial();
    const bobId = supa.users.get("bob@example.test");

    // An unrelated local project that Ann already had stays exactly as it was.
    const linksFile = path.join(ann.dir, "links.json");
    const before = fs.existsSync(linksFile) ? fs.readFileSync(linksFile, "utf8") : null;

    // 1. Ann creates the project with its files in the workspace from the start (no repository).
    const created = await ann.service.createWorkspaceProject({ localProjectId: "atlas-local", name: "Atlas", kind, endpoint: own?.endpoint });
    const id = created.sharedProjectId;
    const sp = () => ann.service.view().teams.flatMap((t) => t.projects).find((p) => p.id === id);
    expect(sp()).toMatchObject({ repo: null, canConfigureWorkspace: true, workspace: { kind, status: "ready" } });
    expect(created.report.uploaded.sort()).toEqual(["README.md", "src/map.js"]);
    if (before) expect(JSON.parse(fs.readFileSync(linksFile, "utf8"))).toEqual(expect.objectContaining(JSON.parse(before)));
    // Credentials never leave the computer; the session file is encrypted by the OS key store (box here).
    expect(fs.readFileSync(path.join(ann.dir, "session.bin"), "utf8")).toMatch(/^enc:/);
    for (const f of ["links.json", "joins.json"]) if (fs.existsSync(path.join(ann.dir, f))) expect(fs.readFileSync(path.join(ann.dir, f), "utf8")).not.toMatch(/access_token|refresh_token|ticket/i);

    // 2. Ann invites Bob; Bob joins without choosing a folder or an address: he inherits the workspace.
    await ann.service.startProjectTogether({ friendUserId: bobId, sharedProjectId: id });
    await bob.service.refreshSocial();
    const invite = bob.service.view().projectInvites.find((i) => i.direction === "incoming");
    const { join } = await bob.service.joinProject(invite.id);
    const bobFiles = path.join(bob.dir, "workspaces", "remote", id, "files");
    const annFiles = path.join(ann.dir, "workspaces", "remote", id, "files");
    expect(join).toMatchObject({ state: "joined", workspace: { kind, path: bobFiles } });
    expect(fs.readFileSync(path.join(bobFiles, "src", "map.js"), "utf8")).toBe("export const zoom = 1;\n");
    expect(fs.existsSync(path.join(bobFiles, ".env")) || fs.existsSync(path.join(bobFiles, "id_rsa"))).toBe(false);

    // 3. Only the owner and the admins the owner authorizes configure the workspace.
    const bobSp = () => bob.service.view().teams.flatMap((t) => t.projects).find((p) => p.id === id);
    expect(bobSp().canConfigureWorkspace).toBe(false);
    await expect(bob.service.setupProjectWorkspace({ sharedProjectId: id, kind, endpoint: own?.endpoint, retentionDays: 7 })).rejects.toThrow(/owner, or an admin/);
    expect((await rpc(supa, await bob.service.accessToken(), "set_project_workspace", { p_project_id: id, p_kind: "managed" })).body.message).toBe("not_team_owner");
    await ann.service.setWorkspaceAdmin(id, bobId, true);
    await bob.service.refresh();
    expect(bobSp().canConfigureWorkspace).toBe(true);
    await bob.service.setupProjectWorkspace({ sharedProjectId: id, kind, endpoint: own?.endpoint, retentionDays: 7 });
    expect(supa.workspaces.get(id).retention_days).toBe(7);
    // An admin made a viewer loses the right at once.
    supa.members.find((m) => m.user_id === bobId && m.role === "member").role = "viewer";
    expect((await rpc(supa, await bob.service.accessToken(), "set_project_workspace", { p_project_id: id, p_kind: kind, p_endpoint: own?.endpoint ?? null })).body.message).toBe("not_team_owner");
    supa.members.find((m) => m.user_id === bobId && m.role === "viewer").role = "member";
    await ann.service.setWorkspaceAdmin(id, bobId, false);
    await bob.service.refresh();
    expect(bobSp().canConfigureWorkspace).toBe(false);

    // 4. Concurrent edits: both versions kept until Bob decides.
    fs.writeFileSync(path.join(annFiles, "README.md"), "# Atlas\nann\n");
    fs.writeFileSync(path.join(bobFiles, "README.md"), "# Atlas\nbob\n");
    await ann.service.pushWorkspace(id);
    const conflicted = await bob.service.pushWorkspace(id);
    expect(conflicted.report.conflicts.map((c) => c.path)).toEqual(["README.md"]);
    const c = bob.service.view().sync[id].conflicts[0];
    await bob.service.resolveWorkspaceConflict(id, c.id, "both");
    await ann.service.pullWorkspace(id);
    expect(fs.readFileSync(path.join(annFiles, "README.md"), "utf8")).toBe("# Atlas\nbob\n");
    expect(fs.readFileSync(path.join(annFiles, "README (teammate's copy).md"), "utf8")).toBe("# Atlas\nann\n");
    const versionAfterMerge = ann.service.view().sync[id].version;

    // 5. Offline and reconnect: Bob's change made offline goes out when the connection is back.
    if (own) await own.ctl.stop();
    else net.offline = true;
    fs.writeFileSync(path.join(bobFiles, "src", "offline.js"), "// written offline\n");
    await expect(bob.service.pushWorkspace(id)).rejects.toThrow();
    expect(bob.service.view().sync[id].phase).toBe(own ? "host_unavailable" : "offline");
    if (own) await own.ctl.start();
    else net.offline = false;
    expect((await bob.service.pushWorkspace(id)).report.uploaded).toEqual(["src/offline.js"]);
    await ann.service.pullWorkspace(id);
    expect(fs.existsSync(path.join(annFiles, "src", "offline.js"))).toBe(true);

    // 6. Revocation during an active session: Bob's next call is refused by the server itself, his copy stays.
    await ann.service.setWorkspaceAccess(id, bobId, false);
    fs.writeFileSync(path.join(bobFiles, "src", "late.js"), "// after revocation\n");
    await expect(bob.service.pushWorkspace(id)).rejects.toThrow();
    expect(fs.existsSync(path.join(bobFiles, "src", "late.js"))).toBe(true);
    if (own) {
      const ticket = (await rpc(supa, await bob.service.accessToken(), "issue_workspace_ticket", { p_project_id: id })).body;
      expect(ticket?.ticket ?? null).toBeNull();
    } else {
      const put = await rpc(supa, await bob.service.accessToken(), "sync_put_file", { p_project_id: id, p_op_id: crypto.randomUUID(), p_path: "src/late.js", p_base: null, p_sha256: "0".repeat(64) });
      expect(put.body.message).toBe("not_workspace_writer");
    }
    await ann.service.pullWorkspace(id);
    expect(fs.existsSync(path.join(annFiles, "src", "late.js"))).toBe(false);
    await ann.service.setWorkspaceAccess(id, bobId, true);
    await bob.service.refresh();

    // 7. History and restore: the whole workspace back to how it was right after the merge.
    const history = await ann.service.workspaceHistory(id, "README.md");
    expect(history.entries.filter((e) => e.kind === "put").length).toBeGreaterThanOrEqual(2);
    const restored = await ann.service.restoreWorkspaceVersion(id, versionAfterMerge);
    expect(restored.restored.missing).toEqual([]);
    expect(fs.existsSync(path.join(annFiles, "src", "offline.js"))).toBe(false);
    expect(ann.service.workspaceBackups(id)[0].reason).toMatch(/restoring the workspace/);
    await bob.service.pushWorkspace(id);
    expect(fs.existsSync(path.join(bobFiles, "src", "offline.js"))).toBe(false);
    // Bob's unsent file from the revoked session is still his to keep and now goes out normally.
    expect(fs.existsSync(path.join(bobFiles, "src", "late.js"))).toBe(true);
    // One file back to an earlier version.
    const first = history.entries.filter((e) => e.kind === "put").at(-1);
    await bob.service.restoreWorkspaceFile(id, "README.md", first.sha256);
    await ann.service.pullWorkspace(id);
    expect(fs.readFileSync(path.join(annFiles, "README.md"), "utf8")).toBe("# Atlas\n");

    // 8. Project isolation: Bob cannot reach a project he is not in, with his own session or ticket.
    const other = await ann.service.createWorkspaceProject({ localProjectId: "secret-local", name: "Secret", kind, endpoint: own?.endpoint });
    const token = await bob.service.accessToken();
    expect((await rpc(supa, token, "workspace_changes", { p_project_id: other.sharedProjectId, p_since: 0 })).status).toBe(403);
    if (own) {
      expect((await rpc(supa, token, "issue_workspace_ticket", { p_project_id: other.sharedProjectId })).body?.ticket ?? null).toBeNull();
      const t = (await rpc(supa, token, "issue_workspace_ticket", { p_project_id: id })).body.ticket;
      const res = await fetch(`${own.endpoint}/v1/workspaces/${other.sharedProjectId}/files`, { headers: { Authorization: `Workspace ${t}` } });
      expect(res.status).toBe(401);
      for (const bad of ["..%2F..%2Fetc%2Fpasswd", "src%2F..%2F..%2Fx", "C%3A%5Cwindows", ".orqestra%2Fx", "a%5Cb"]) {
        const r = await fetch(`${own.endpoint}/v1/workspaces/${id}/files/${bad}`, { method: "PUT", headers: { Authorization: `Workspace ${t}`, "If-None-Match": "*" }, body: "x" });
        expect(r.status).toBe(400);
      }
    }
  }, 60_000);
});
