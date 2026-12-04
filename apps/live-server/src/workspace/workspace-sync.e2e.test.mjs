// Universal Workspace phase 4, end to end: two independent desktop clients (each with its own account,
// session, folders and Teams service) synchronize a GitHub-free shared project automatically, against
//   - a managed workspace (0rqestra Cloud) in the stand-in Supabase (same rules as the migration), and
//   - an owner-run workspace server over real HTTP, behind a proxy that can cut connections.
// Covers initial sync, incremental create/edit/rename/delete, automatic propagation (file watcher and the
// "workspace_changed" signal), concurrent edits (both versions kept, then resolved), offline changes on
// both sides, interrupted transfers (lost answers, cut downloads), duplicate events, denied access
// (outsider, viewer, revoked member, refused paths), the owner's server being unavailable, and the team's
// work log with catch-up after being away.
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { FakeSupabase } from "../../../desktop/src/main/teams/fake-supabase.fixture.ts";
import { gitRunner } from "../../../desktop/src/main/teams/git-checkout.ts";
import { LinkStore, SessionStore } from "../../../desktop/src/main/teams/local-store.ts";
import { JoinStore } from "../../../desktop/src/main/teams/project-join.ts";
import { TeamsService } from "../../../desktop/src/main/teams/teams-service.ts";
import { WorkLogPublisher } from "../../../desktop/src/main/teams/work-log.ts";
import { LocalStorage } from "./provision.ts";
import { createWorkspaceServer } from "./server.ts";
import { WorkspaceStore } from "./store.ts";
import { supabaseTickets } from "./tickets.ts";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orq-wssync-"));
afterAll(() => {
  try {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    /* left in the temp folder */
  }
});
const SB = "https://test.supabase.co";
const box = { available: () => true, encrypt: (t) => Buffer.from(t), decrypt: (d) => d.toString() };
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");

let closers = [];
afterEach(async () => {
  for (const c of closers.reverse()) await c();
  closers = [];
});

const freePort = async () => {
  const { createServer } = await import("node:net");
  return new Promise((r) => { const s = createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
};

// The stand-in Supabase's fetch with switches: offline, and a hook to change answers (duplicates) or fail
// a call after the server applied it (a lost answer).
function supabaseNet(supa) {
  const net = { offline: false, hook: null };
  net.fetch = async (url, init) => {
    if (net.offline) throw new TypeError("fetch failed: offline");
    const r = await supa.fetch(url, init);
    return net.hook ? net.hook(url, init, r) : r;
  };
  return net;
}

function computer(name, net, extra = {}) {
  const dir = path.join(tmp, `${name}-${crypto.randomUUID()}`);
  const make = () => new TeamsService({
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
  const service = make();
  closers.push(async () => service.signOut().catch(() => undefined));
  return { dir, service, restart: make };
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

// Ann owns a GitHub-free project (files only, no repository) and Bob joins it.
async function team(net, supa, kind, endpoint, opts = {}) {
  const annFolder = path.join(tmp, `ann-src-${crypto.randomUUID()}`);
  fs.mkdirSync(path.join(annFolder, "src"), { recursive: true });
  fs.writeFileSync(path.join(annFolder, "README.md"), "# Notes\n");
  fs.writeFileSync(path.join(annFolder, "src", "app.js"), "export const v = 1;\n");
  fs.writeFileSync(path.join(annFolder, ".env"), "API_KEY=secret\n");
  fs.writeFileSync(path.join(annFolder, "deploy.pem"), "-----BEGIN PRIVATE KEY-----\n");
  fs.mkdirSync(path.join(annFolder, "node_modules", "dep"), { recursive: true });
  fs.writeFileSync(path.join(annFolder, "node_modules", "dep", "index.js"), "dep");
  const ann = computer("ann", net, { seedFolder: () => annFolder, ...opts.ann });
  const bob = computer("bob", net, opts.bob);
  await register(ann.service, "ann@example.test");
  await register(bob.service, "bob@example.test");
  await friends(ann.service, bob.service, "bob@example.test");
  const bobId = supa.users.get("bob@example.test");
  await ann.service.startProjectTogether({ friendUserId: bobId, localProjectId: "ann-local", name: "Notes" });
  const project = shared(ann.service, "Notes");
  expect(project.repo).toBeNull();
  const setup = await ann.service.setupProjectWorkspace({ sharedProjectId: project.id, kind, endpoint });
  expect(setup.report.uploaded.sort()).toEqual(["README.md", "src/app.js"]);
  await bob.service.refreshSocial();
  const { join } = await bob.service.joinProject(bob.service.view().projectInvites.find((i) => i.direction === "incoming").id);
  expect(join.state).toBe("joined");
  const files = (who) => path.join(who.dir, "workspaces", "remote", project.id, "files");
  const f = (who, rel) => path.join(files(who), ...rel.split("/"));
  return {
    ann, bob, project, bobId,
    write: (who, rel, text) => { fs.mkdirSync(path.dirname(f(who, rel)), { recursive: true }); fs.writeFileSync(f(who, rel), text); },
    read: (who, rel) => (fs.existsSync(f(who, rel)) ? fs.readFileSync(f(who, rel), "utf8") : null),
    rm: (who, rel) => fs.rmSync(f(who, rel)),
    mv: (who, a, b) => { fs.mkdirSync(path.dirname(f(who, b)), { recursive: true }); fs.renameSync(f(who, a), f(who, b)); },
    files,
  };
}

// A workspace server reached through a proxy that can be stopped (the owner's computer is off) or told to
// drop the next answer after the server applied the request (a lost answer).
async function ownServer(supa, root) {
  const port = await freePort();
  const proxyPort = await freePort();
  const audience = `http://127.0.0.1:${proxyPort}`;
  const store = new WorkspaceStore(root);
  const server = createWorkspaceServer({
    store,
    tickets: supabaseTickets({ url: SB, publishableKey: "sb_publishable_test", audience, fetch: supa.fetch, ttlMs: 0 }),
    storage: new LocalStorage(root),
    defaultQuotaBytes: 8 * 1024 * 1024,
    maxQuotaBytes: 16 * 1024 * 1024,
    allowInsecure: true,
  });
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  const ctl = { dropNext: null, cutNextDownload: false, proxy: null, store };
  const startProxy = () => new Promise((r) => {
    ctl.proxy = http.createServer((req, res) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const up = http.request({ host: "127.0.0.1", port, path: req.url, method: req.method, headers: req.headers }, (ur) => {
          const body = [];
          ur.on("data", (c) => body.push(c));
          ur.on("end", () => {
            const data = Buffer.concat(body);
            if (ctl.dropNext && ctl.dropNext(req)) {
              ctl.dropNext = null;
              req.socket.destroy();
              return;
            }
            if (ctl.cutNextDownload && req.method === "GET" && req.url.includes("/files/")) {
              // Half the bytes, then the connection ends.
              ctl.cutNextDownload = false;
              res.writeHead(ur.statusCode, { ...ur.headers, "content-length": String(data.length) });
              res.write(data.subarray(0, Math.floor(data.length / 2)));
              req.socket.destroy();
              return;
            }
            res.writeHead(ur.statusCode, ur.headers);
            res.end(data);
          });
        });
        up.on("error", () => res.destroy());
        up.end(Buffer.concat(chunks));
      });
    });
    ctl.proxy.listen(proxyPort, "127.0.0.1", r);
  });
  ctl.stop = () => new Promise((r) => { ctl.proxy.closeAllConnections?.(); ctl.proxy.close(() => r()); });
  ctl.start = startProxy;
  await startProxy();
  closers.push(async () => { await ctl.stop().catch(() => undefined); await new Promise((r) => server.close(() => r())); });
  return { endpoint: audience, ctl };
}

const sync = (who, project) => who.service.pushWorkspace(project.id).then((r) => r.report);
const status = (who, project) => who.service.view().sync[project.id];

describe.each([["managed"], ["remote"]])("Phase 4 automatic sync, two clients, %s workspace", (kind) => {
  async function setup(opts) {
    const supa = new FakeSupabase();
    const net = supabaseNet(supa);
    const own = kind === "remote" ? await ownServer(supa, path.join(tmp, `own-${crypto.randomUUID()}`)) : null;
    const t = await team(net, supa, kind, own?.endpoint, opts);
    return { supa, net, own, ...t };
  }

  it("initial sync leaves credentials and dependencies behind, then create, edit, rename and delete flow both ways", async () => {
    const { ann, bob, project, write, read, rm, mv, files } = await setup();
    // Initial sync on Bob's computer: the files, without the .env, the key or node_modules.
    expect(read(bob, "src/app.js")).toBe("export const v = 1;\n");
    expect(fs.readdirSync(files(bob)).sort()).toEqual(["README.md", "src"]);
    expect(status(bob, project)).toMatchObject({ phase: "idle", conflicts: [] });

    write(bob, "src/app.js", "export const v = 2;\n");
    write(bob, "docs/guide.md", "Guide\n");
    mv(bob, "README.md", "docs/README.md");
    const r1 = await sync(bob, project);
    expect(r1.uploaded.sort()).toEqual(["docs/guide.md", "src/app.js"]);
    expect(r1.renamed).toEqual([{ from: "README.md", to: "docs/README.md" }]);
    const r2 = await sync(ann, project);
    expect(r2.downloaded.sort()).toEqual(["docs/guide.md", "src/app.js"]);
    expect(r2.renamed).toEqual([{ from: "README.md", to: "docs/README.md" }]);
    expect(read(ann, "README.md")).toBeNull();
    expect(read(ann, "docs/README.md")).toBe("# Notes\n");

    rm(ann, "docs/guide.md");
    expect((await sync(ann, project)).removed).toEqual(["docs/guide.md"]);
    expect((await sync(bob, project)).removed).toEqual(["docs/guide.md"]);
    expect(read(bob, "docs/guide.md")).toBeNull();
    // Both copies are at the same workspace version, and a further cycle has nothing to do.
    await sync(ann, project);
    expect(status(ann, project).version).toBe(status(bob, project).version);
    const quiet = await sync(bob, project);
    expect([quiet.downloaded, quiet.uploaded, quiet.removed, quiet.conflicts].flat()).toEqual([]);
  });

  it("concurrent edits keep both versions until a person chooses; Keep both sends both", async () => {
    const { ann, bob, project, write, read } = await setup();
    write(ann, "src/app.js", "export const v = 'ann';\n");
    write(bob, "src/app.js", "export const v = 'bob';\n");
    await sync(ann, project);
    const r = await sync(bob, project);
    expect(r.conflicts).toEqual([{ path: "src/app.js", reason: expect.stringMatching(/Both versions are kept/) }]);
    const c = status(bob, project).conflicts[0];
    expect(c).toMatchObject({ path: "src/app.js", kind: "both_changed", remoteSha: sha("export const v = 'ann';\n"), localSha: sha("export const v = 'bob';\n") });
    // Nothing is overwritten while undecided, on either side.
    await sync(bob, project);
    await sync(ann, project);
    expect(read(ann, "src/app.js")).toBe("export const v = 'ann';\n");
    expect(read(bob, "src/app.js")).toBe("export const v = 'bob';\n");
    await bob.service.resolveWorkspaceConflict(project.id, c.id, "both");
    await sync(ann, project);
    expect(read(ann, "src/app.js")).toBe("export const v = 'bob';\n");
    expect(read(ann, "src/app (teammate's copy).js")).toBe("export const v = 'ann';\n");
    expect(status(bob, project).conflicts).toEqual([]);
  });

  it("changes made offline on both sides merge when the connection is back; the owner's server shows as unavailable", async () => {
    const { ann, bob, project, write, read, rm, net, own } = await setup();
    // Bob loses his connection (managed: Supabase unreachable; remote: the owner's server is off).
    if (own) await own.ctl.stop();
    else net.offline = true;
    write(bob, "offline-bob.md", "written offline\n");
    await expect(sync(bob, project)).rejects.toThrow();
    expect(status(bob, project).phase).toBe(own ? "host_unavailable" : "offline");
    expect(status(bob, project).message).toMatch(own ? /owner's workspace server can't be reached/ : /Offline/);
    if (own) {
      // Ann (the owner) cannot reach her server either while it is off; her edit waits too.
      write(ann, "README.md", "# Notes\nedited while the server was off\n");
      await expect(sync(ann, project)).rejects.toThrow();
      expect(status(ann, project).phase).toBe("host_unavailable");
      await own.ctl.start();
    } else {
      net.offline = false;
      write(ann, "README.md", "# Notes\nedited while Bob was offline\n");
    }
    rm(ann, "src/app.js");
    await sync(ann, project);
    const r = await sync(bob, project);
    expect(r.uploaded).toEqual(["offline-bob.md"]);
    expect(r.downloaded).toEqual(["README.md"]);
    expect(r.removed).toEqual(["src/app.js"]);
    await sync(ann, project);
    expect(read(ann, "offline-bob.md")).toBe("written offline\n");
    expect(status(bob, project).phase).toBe("idle");
  });

  it("an upload whose answer is lost is retried under the same operation id and applied once; a cut download is completed", async () => {
    const { supa, ann, bob, project, write, read, files, net, own } = await setup();
    write(ann, "data.csv", "a,b\n1,2\n");
    let applied = 0;
    if (own) {
      own.ctl.dropNext = (req) => req.method === "PUT" && req.url.endsWith("/data.csv") && ++applied === 1;
    } else {
      net.hook = (url, init, r) => {
        if (url.endsWith("/rpc/sync_put_file") && ++applied === 1) throw new TypeError("fetch failed: connection reset after the server applied it");
        return r;
      };
    }
    if (own) {
      // The owner-server client retries an operation carrying an id by itself; the server recognises it.
      await sync(ann, project);
    } else {
      await expect(sync(ann, project)).rejects.toThrow();
    }
    expect(applied).toBe(1);
    net.hook = null;
    const restarted = ann.restart();
    await restarted.refresh();
    await restarted.pushWorkspace(project.id);
    const puts = own
      ? (await own.ctl.store.changes(project.id, 0, 1000)).events.filter((e) => e.path === "data.csv")
      : supa.workspaceEvents.filter((e) => e.project_id === project.id && e.path === "data.csv");
    expect(puts).toHaveLength(1);
    expect(restarted.view().sync[project.id]).toMatchObject({ phase: "idle", pending: 0, conflicts: [] });

    // Bob's download is cut off midway: his file is untouched, then completed on the next cycle.
    write(ann, "data.csv", "a,b\n1,2\n3,4\n5,6\n7,8\n");
    await restarted.pushWorkspace(project.id);
    await sync(bob, project);
    write(ann, "data.csv", "a,b\n" + "9,9\n".repeat(50));
    await restarted.pushWorkspace(project.id);
    if (own) own.ctl.cutNextDownload = true;
    else net.hook = (url, init, r) => (url.includes("/storage/v1/object/authenticated/workspaces/") && init.method === "GET" ? { ...r, arrayBuffer: async () => (await r.arrayBuffer()).slice(0, 10) } : r);
    const old = "a,b\n1,2\n3,4\n5,6\n7,8\n";
    const outcome = await sync(bob, project).then(() => "retried", () => "failed");
    net.hook = null;
    // Never a half-written file: either the old version is untouched (and the next cycle completes it),
    // or the client's own retry already brought the whole new one.
    const mid = read(bob, "data.csv");
    if (outcome === "failed") expect(mid).toBe(old);
    else expect(mid).toBe("a,b\n" + "9,9\n".repeat(50));
    if (!own) expect(outcome).toBe("failed");
    expect(fs.readdirSync(files(bob)).filter((n) => n.endsWith(".orqestra-tmp"))).toEqual([]);
    await sync(bob, project);
    expect(read(bob, "data.csv")).toBe("a,b\n" + "9,9\n".repeat(50));
  });

  it("refuses outsiders, viewers' changes, revoked members and credential paths, and keeps local copies", async () => {
    const { supa, ann, bob, project, bobId, write, read, net, own } = await setup();
    // A viewer receives but cannot send.
    supa.members.find((m) => m.user_id === bobId).role = "viewer";
    await bob.service.refresh();
    write(bob, "viewer.txt", "not sent\n");
    write(ann, "README.md", "# Notes v2\n");
    await sync(ann, project);
    await sync(bob, project);
    expect(read(bob, "README.md")).toBe("# Notes v2\n");
    expect(status(bob, project).readOnly).toBe(true);
    await sync(ann, project);
    expect(read(ann, "viewer.txt")).toBeNull();
    supa.members.find((m) => m.user_id === bobId).role = "member";
    await bob.service.refresh();

    // The owner ends Bob's workspace access: syncing stops, his copy stays.
    await ann.service.setWorkspaceAccess(project.id, bobId, false);
    await bob.service.refresh();
    expect(status(bob, project).phase).toBe("denied");
    await expect(bob.service.pullWorkspace(project.id)).rejects.toThrow(/ended your access|not valid|access/);
    expect(read(bob, "README.md")).toBe("# Notes v2\n");
    await ann.service.setWorkspaceAccess(project.id, bobId, true);
    await bob.service.refresh();
    await sync(bob, project);
    expect(status(bob, project).phase).toBe("idle");

    // An outsider (another account, never a member) gets nothing.
    const carl = computer("carl", net);
    await register(carl.service, "carl@example.test");
    if (own) {
      const res = await fetch(`${own.endpoint}/v1/workspaces/${project.id}/events?since=0`, { headers: { Authorization: `Workspace ${"0".repeat(64)}` } });
      expect(res.status).toBe(401);
    }
    await expect(carl.service.catchUpWorkLog(project.id)).rejects.toThrow();
    const token = await carl.service.accessToken();
    const denied = await supa.fetch(`${SB}/rest/v1/rpc/workspace_changes`, { method: "POST", headers: { apikey: "sb_publishable_test", Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ p_project_id: project.id, p_since: 0 }) });
    expect(denied.status).toBe(403);

    // A tampered client sending a .env or a key is refused by the workspace itself.
    if (own) {
      const ticket = await supa.fetch(`${SB}/rest/v1/rpc/issue_workspace_ticket`, { method: "POST", headers: { apikey: "sb_publishable_test", Authorization: `Bearer ${await bob.service.accessToken()}`, "Content-Type": "application/json" }, body: JSON.stringify({ p_project_id: project.id }) }).then((r) => r.text()).then(JSON.parse);
      const res = await fetch(`${own.endpoint}/v1/workspaces/${project.id}/files/${encodeURIComponent(".env")}`, { method: "PUT", headers: { Authorization: `Workspace ${ticket.ticket}`, "If-None-Match": "*" }, body: "EVIL=1" });
      expect(res.status).toBe(400);
    } else {
      const r = await supa.fetch(`${SB}/rest/v1/rpc/sync_put_file`, { method: "POST", headers: { apikey: "sb_publishable_test", Authorization: `Bearer ${await bob.service.accessToken()}`, "Content-Type": "application/json" }, body: JSON.stringify({ p_project_id: project.id, p_op_id: crypto.randomUUID(), p_path: "config/.env", p_base: null, p_sha256: sha("x") }) });
      expect(JSON.parse(await r.text()).message).toBe("workspace_path_not_syncable");
    }
  });
});

describe("Phase 4 work log and automatic propagation (managed workspace)", () => {
  it("records agent activity, task progress, reviews and versions once each; a teammate who was away catches up", async () => {
    const supa = new FakeSupabase();
    const net = supabaseNet(supa);
    const { ann, bob, project } = await team(net, supa, "managed");
    const versions = [];
    const publisher = new WorkLogPublisher({
      linkFor: () => ({ sharedProjectId: project.id, userId: supa.users.get("ann@example.test") }),
      append: (pid, opId, k, info) => ann.service.appendWorkEvent(pid, opId, k, info),
      permanent: (e) => /not_project_member|project_read_only|bad_work_event/.test(String(e?.message)),
    });
    // Bob is away while Ann's agents work.
    net.offline = false;
    const info = { runId: "run1", localProjectId: "ann-local", plan: { goal: "Write C:\\Users\\ann\\secret notes", tasks: [{ id: "t1" }, { id: "t2" }] } };
    publisher.onRunEvent(info, { type: "run-started", tasks: [{ id: "t1", title: "Outline", role: "Planner", agentId: "a1", agentName: "Planner" }, { id: "t2", title: "Draft", role: "Builder", agentId: "a2", agentName: "Builder" }] });
    publisher.onRunEvent(info, { type: "task", taskId: "t1", status: "working", agentId: "a1", attempt: 1 });
    publisher.onRunEvent(info, { type: "task", taskId: "t1", status: "reviewing", agentId: "a1", attempt: 1 });
    publisher.onRunEvent(info, { type: "review", taskId: "t1", reviewerId: "a2", approved: true, problems: [] });
    publisher.onRunEvent(info, { type: "task", taskId: "t1", status: "done", agentId: "a1", attempt: 1 });
    await publisher.flush();
    // Sending the same entries again (a reconnect or a retry) adds nothing.
    const before = supa.workspaceEvents.length;
    publisher.onRunEvent(info, { type: "task", taskId: "t1", status: "done", agentId: "a1", attempt: 1 });
    await publisher.flush();
    expect(supa.workspaceEvents.length).toBe(before);
    for (const e of supa.workspaceEvents.filter((x) => x.kind !== "file.put")) expect(JSON.stringify(e.info)).not.toMatch(/Users|ann\\|secret notes/i);
    publisher.versionReached(project.id, supa.users.get("ann@example.test"), 7, 2);
    await publisher.flush();
    versions.push(...supa.workspaceEvents.filter((e) => e.kind === "workspace.version"));
    expect(versions).toHaveLength(1);

    await bob.service.catchUpWorkLog(project.id);
    const log = bob.service.view().workLog[project.id];
    const kinds = log.entries.map((e) => `${e.kind}:${e.info.action ?? e.info.status ?? e.info.version}`);
    expect(kinds).toEqual(expect.arrayContaining(["agent.activity:run_started", "agent.activity:task_started", "task.progress:working", "review.status:in_review", "review.status:approved", "agent.activity:task_done", "task.progress:done", "workspace.version:7"]));
    expect(log.versions[supa.users.get("ann@example.test")]).toBe(7);
    // Reading again (a duplicate "workspace_changed", or a rejoin) changes nothing.
    const n = log.entries.length;
    await bob.service.catchUpWorkLog(project.id);
    await bob.service.catchUpWorkLog(project.id);
    expect(bob.service.view().workLog[project.id].entries.length).toBe(n);
    // Every change was announced on the project's private topic.
    expect(supa.broadcasts.every((b) => b.topic === `teams:${project.id}:briefs` && b.event === "workspace_changed")).toBe(true);
  });

  it("propagates automatically: Ann's file watcher sends, the workspace_changed signal makes Bob's app fetch", async () => {
    const supa = new FakeSupabase();
    const net = supabaseNet(supa);
    const { ann, bob, project, write, read } = await team(net, supa, "managed", undefined, { ann: { autoSync: true }, bob: { autoSync: true } });
    await ann.service.refresh();
    await bob.service.refresh();
    const until = async (fn, ms = 15_000) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        if (await fn()) return true;
        await new Promise((r) => setTimeout(r, 100));
      }
      return false;
    };
    write(ann, "live.md", "typed by Ann\n");
    // Ann presses nothing: her app notices the file and sends it after it settles.
    expect(await until(() => supa.workspaceFiles.some((f) => f.project_id === project.id && f.path === "live.md"))).toBe(true);
    // Realtime would deliver this broadcast to Bob's app; the presence hub calls workspaceChanged.
    const signal = supa.broadcasts.at(-1);
    expect(signal).toMatchObject({ topic: `teams:${project.id}:briefs`, event: "workspace_changed" });
    bob.service.workspaceChanged(project.id);
    expect(await until(() => read(bob, "live.md") === "typed by Ann\n")).toBe(true);
    expect(await until(() => status(bob, project)?.version === status(ann, project)?.version)).toBe(true);
  });
});
