import net from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LiveSyncClient } from "../../desktop/src/main/teams/live-sync.ts";
import { LiveWorkPublisher, LiveWorkStore } from "../../desktop/src/main/teams/live-work.ts";
import { startFakeSupabase } from "./fake-supabase.fixture.ts";
import { startLiveServer } from "./server.ts";
import { supabaseVerifier } from "./supabase-auth.ts";

// Live Sync phase 2 end to end: two desktop apps (the real LiveSyncClient, LiveWorkPublisher and
// LiveWorkStore, wired as main/teams/teams-ipc.ts wires them) against the real Live Event Server,
// with the real Supabase verifier over HTTP to a stand-in Supabase. The shared checklist is a stand-in
// for Supabase's checklist_items (the source of truth); each app re-reads it as teams-service does.
// A TCP proxy in front of one app simulates a network outage.

const P1 = "11111111-1111-4111-8111-111111111111";
const T1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ALICE = "a0000000-0000-4000-8000-000000000001";
const BOB = "b0000000-0000-4000-8000-000000000002";
const CAROL = "c0000000-0000-4000-8000-000000000003";
const ITEM = "12345678-1234-4234-8234-123456789012";

function proxy(targetPort) {
  let blocked = false;
  const pairs = new Set();
  const server = net.createServer((client) => {
    if (blocked) return client.destroy();
    const upstream = net.connect(targetPort, "127.0.0.1");
    const pair = { client, upstream };
    pairs.add(pair);
    client.on("data", (d) => !blocked && upstream.write(d));
    upstream.on("data", (d) => !blocked && client.write(d));
    const end = () => {
      pairs.delete(pair);
      client.destroy();
      upstream.destroy();
    };
    client.on("close", end);
    upstream.on("close", end);
    client.on("error", () => undefined);
    upstream.on("error", () => undefined);
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve({
        port: server.address().port,
        cut: () => (blocked = true),
        restore: () => (blocked = false),
        close: () =>
          new Promise((r) => {
            for (const p of pairs) {
              p.client.destroy();
              p.upstream.destroy();
            }
            server.close(() => r());
          }),
      }),
    ),
  );
}

async function until(fn, ms = 5000, what = "condition") {
  const deadline = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

let supa;
let server;
let net1;
let made;
// Supabase's checklist_items for P1: the source of truth.
let checklistSource;

function app(userId, port) {
  const checklist = {};
  const published = [];
  let refreshes = 0;
  const refresh = () => {
    refreshes += 1;
    for (const [id, v] of Object.entries(checklistSource)) checklist[id] = { ...v };
  };
  const store = new LiveWorkStore({ selfId: () => userId });
  let pub;
  const c = new LiveSyncClient({
    url: `ws://127.0.0.1:${port}/v1/live`,
    createSocket: (u) => new WebSocket(u),
    getToken: async () => supa.token(userId),
    onEvent: (e) => {
      if (e.kind === "live.test") return;
      if (e.kind === "checklist.changed") {
        const known = checklist[e.payload.itemId]?.version ?? null;
        if (known === null || known < e.payload.version) refresh();
        return;
      }
      store.apply(e);
    },
    onSnapshot: (s) => store.snapshot(s),
    onState: (s) => {
      for (const [p, st] of Object.entries(s.projects)) {
        store.setLive(p, s.connection === "live" && st === "live");
        if (st === "forbidden") store.forget(p);
      }
    },
    onJoined: (p, first) => {
      pub.rejoined(p);
      if (!first) refresh();
    },
    onResync: () => refresh(),
    pingIntervalMs: 100,
    pongTimeoutMs: 600,
    backoffBaseMs: 50,
    backoffMaxMs: 400,
  });
  pub = new LiveWorkPublisher({
    linkFor: () => ({ sharedProjectId: P1, userId }),
    isLive: (p) => c.isLive(p),
    publish: (p, kind, payload, id) => {
      published.push({ kind, payload });
      return c.publish(p, kind, payload, id);
    },
    sendsModel: () => c.supports("agent.model"),
    onLocal: (_p, e) => store.apply(e),
  });
  // The user changes a checklist item through the app (the server's change function, then a re-read).
  const setChecklist = (itemId, status) => {
    const before = checklist[itemId]?.version ?? 0;
    checklistSource[itemId] = { status, version: (checklistSource[itemId]?.version ?? 0) + 1 };
    refresh();
    if (before < checklist[itemId].version) pub.checklistChanged(P1, itemId, checklist[itemId].version);
  };
  made.push(c);
  return { c, store, pub, checklist, published, setChecklist, refreshes: () => refreshes, live: () => c.state().projects[P1] === "live" };
}

const plan = (title) => ({
  goal: title,
  tasks: [
    { id: "t1", title: `${title}: build`, role: "Builder", goal: "Build it", dependsOn: [], deliverables: [] },
    { id: "t2", title: `${title}: review`, role: "Code Reviewer", goal: "Review it", dependsOn: ["t1"], deliverables: [] },
  ],
});
function startRun(a, runId, title, agentPrefix) {
  const info = { runId, localProjectId: "local", plan: plan(title) };
  a.pub.onRunEvent(info, {
    type: "run-started",
    tasks: [
      { id: "t1", title: `${title}: build`, role: "Builder", agentId: `${agentPrefix}-builder`, agentName: `${agentPrefix} Builder`, deliverables: [] },
      { id: "t2", title: `${title}: review`, role: "Code Reviewer", agentId: `${agentPrefix}-reviewer`, agentName: `${agentPrefix} Reviewer`, deliverables: [] },
    ],
  });
  return (taskId, status, attempt = 1) => a.pub.onRunEvent(info, { type: "task", taskId, status, agentId: `${agentPrefix}-${taskId === "t1" ? "builder" : "reviewer"}`, attempt });
}
const agent = (a, userId, agentId) => a.store.view(P1).agents.find((x) => x.userId === userId && x.agentId === agentId);
const feedIds = (a) => a.store.view(P1).activity.map((x) => x.id);

beforeEach(async () => {
  made = [];
  checklistSource = { [ITEM]: { status: "todo", version: 1 } };
  supa = await startFakeSupabase();
  supa.addProject(P1, T1);
  supa.setMember(T1, ALICE, "owner");
  supa.setMember(T1, BOB, "member");
  server = await startLiveServer({
    verifier: supabaseVerifier({ url: supa.url, publishableKey: "sb_publishable_test" }),
    port: 0,
    host: "127.0.0.1",
    heartbeatIntervalMs: 400,
  });
  net1 = await proxy(server.port);
});

afterEach(async () => {
  for (const c of made) c.stop();
  await net1.close();
  await server.close();
  await supa.close();
});

describe("Live Sync phase 2: agent status, activity and checklist between two apps", () => {
  it("each app sees the other's agents, their current task and status, and the activity, in both directions", async () => {
    const alice = app(ALICE, server.port);
    const bob = app(BOB, server.port);
    alice.c.setProjects([P1]);
    bob.c.setProjects([P1]);
    await until(() => alice.live() && bob.live(), 5000, "both live");

    const aliceTask = startRun(alice, "run_alice", "Add login", "alice");
    aliceTask("t1", "working");
    await until(() => agent(bob, ALICE, "alice-builder")?.status === "working" && agent(bob, ALICE, "alice-reviewer")?.status === "waiting", 3000, "Bob sees Alice's builder working and reviewer waiting");
    expect(agent(bob, ALICE, "alice-builder")).toMatchObject({ title: "Add login: build", role: "Builder", agentName: "alice Builder", summary: "Build it" });
    expect(agent(bob, ALICE, "alice-reviewer")).toMatchObject({ status: "waiting", title: "Add login: review" });

    const bobTask = startRun(bob, "run_bob", "Fix tests", "bob");
    bobTask("t1", "working");
    bobTask("t1", "done");
    await until(() => agent(alice, BOB, "bob-builder")?.status === "done", 3000, "Alice sees Bob's builder done");

    await until(() => bob.store.view(P1).activity.some((x) => x.action === "task_started" && x.userId === ALICE), 3000, "Bob's feed");
    await until(() => alice.store.view(P1).activity.some((x) => x.action === "task_done" && x.userId === BOB), 3000, "Alice's feed");
    // Each feed holds both people's lines: the other's from the server, its own from this computer.
    const aliceFeed = alice.store.view(P1).activity.map((x) => `${x.userId === ALICE ? "alice" : "bob"}:${x.action}`);
    expect(aliceFeed).toEqual(expect.arrayContaining(["alice:run_started", "alice:task_started", "bob:run_started", "bob:task_started", "bob:task_done"]));
    expect(new Set(feedIds(alice)).size).toBe(feedIds(alice).length);
    // Neither app lists its own agents as a teammate's.
    expect(alice.store.view(P1).agents.every((x) => x.userId === BOB)).toBe(true);
    expect(bob.store.view(P1).agents.every((x) => x.userId === ALICE)).toBe(true);
  });

  it("a teammate's agent shows the model it really runs on, through the server and in the late joiner's state", async () => {
    const alice = app(ALICE, server.port);
    alice.c.setProjects([P1]);
    await until(() => alice.live(), 5000, "Alice live");
    expect(alice.c.supports("agent.model")).toBe(true);
    const info = { runId: "run_m", localProjectId: "local", plan: plan("Write report") };
    const aliceTask = startRun(alice, "run_m", "Write report", "alice");
    aliceTask("t1", "working");
    alice.pub.onRunEvent(info, { type: "output", taskId: "t1", agentId: "alice-builder", kind: "work", attempt: 1, text: "", done: false, tool: "claude", model: "claude-sonnet-5-5" });
    await until(() => alice.published.some((x) => x.payload.model === "claude-sonnet-5-5"), 3000, "Alice publishes the model");
    // Bob joins afterwards: the server's state carries the model too.
    const bob = app(BOB, server.port);
    bob.c.setProjects([P1]);
    await until(() => agent(bob, ALICE, "alice-builder")?.model === "claude-sonnet-5-5", 3000, "Bob sees Alice's model");
    expect(agent(bob, ALICE, "alice-builder")).toMatchObject({ provider: "claude", status: "working" });
  });

  it("a checklist change shows the same value in both apps, and incoming changes are not sent back", async () => {
    const alice = app(ALICE, server.port);
    const bob = app(BOB, server.port);
    alice.c.setProjects([P1]);
    bob.c.setProjects([P1]);
    await until(() => alice.live() && bob.live(), 5000, "both live");

    alice.setChecklist(ITEM, "in_progress");
    await until(() => bob.checklist[ITEM]?.status === "in_progress", 3000, "Bob shows in_progress");
    expect(bob.checklist[ITEM]).toEqual(alice.checklist[ITEM]);

    bob.setChecklist(ITEM, "done");
    await until(() => alice.checklist[ITEM]?.status === "done", 3000, "Alice shows done");
    expect(alice.checklist[ITEM]).toEqual({ status: "done", version: 3 });
    expect(bob.checklist[ITEM]).toEqual({ status: "done", version: 3 });
    await new Promise((r) => setTimeout(r, 300));
    // Each app published only its own user's change, never the one it received.
    expect(alice.published.filter((p) => p.kind === "checklist.changed").map((p) => p.payload.version)).toEqual([2]);
    expect(bob.published.filter((p) => p.kind === "checklist.changed").map((p) => p.payload.version)).toEqual([3]);
  });

  it("an app that was cut off shows the current status after reconnecting, without duplicate feed lines", async () => {
    const alice = app(ALICE, server.port);
    const bob = app(BOB, net1.port);
    alice.c.setProjects([P1]);
    bob.c.setProjects([P1]);
    await until(() => alice.live() && bob.live(), 5000, "both live");
    const task = startRun(alice, "run_1", "Add login", "alice");
    task("t1", "working");
    await until(() => agent(bob, ALICE, "alice-builder")?.status === "working", 3000, "Bob sees working");

    net1.cut();
    await until(() => bob.store.view(P1).stale, 3000, "Bob marks the status stale");
    expect(agent(bob, ALICE, "alice-builder")?.status).toBe("working");
    // Changes while Bob is away.
    task("t1", "done");
    task("t2", "working");
    alice.setChecklist(ITEM, "blocked");
    const refreshesBefore = bob.refreshes();
    await new Promise((r) => setTimeout(r, 300));
    expect(bob.checklist[ITEM]?.status).not.toBe("blocked");

    net1.restore();
    await until(() => bob.live() && !bob.store.view(P1).stale, 8000, "Bob back and current");
    await until(() => agent(bob, ALICE, "alice-builder")?.status === "done" && agent(bob, ALICE, "alice-reviewer")?.status === "working", 3000, "Bob has the current status");
    await until(() => bob.checklist[ITEM]?.status === "blocked", 3000, "Bob has the current checklist");
    expect(bob.refreshes()).toBeGreaterThan(refreshesBefore);

    const actions = bob.store.view(P1).activity.filter((x) => x.userId === ALICE).map((x) => `${x.taskId ?? "run"}:${x.action}`);
    expect(actions).toEqual(["run:run_started", "t1:task_started", "t1:task_done", "t2:task_started"]);
    expect(new Set(feedIds(bob)).size).toBe(feedIds(bob).length);
    // One subscription for Bob after the reconnect.
    await until(() => server.stats().perConnection.filter((c) => c.userId === BOB).length === 1, 3000, "one connection for Bob");
  });

  it("an account without access to the project neither receives nor publishes its work", async () => {
    supa.setMember("cccccccc-cccc-4ccc-8ccc-cccccccccccc", CAROL, "owner");
    const alice = app(ALICE, server.port);
    const carol = app(CAROL, server.port);
    alice.c.setProjects([P1]);
    carol.c.setProjects([P1]);
    await until(() => alice.live(), 5000, "Alice live");
    await until(() => carol.c.state().projects[P1] === "forbidden", 5000, "Carol refused");

    const task = startRun(alice, "run_1", "Secret feature", "alice");
    task("t1", "working");
    const carolTask = startRun(carol, "run_c", "Intrusion", "carol");
    carolTask("t1", "working");
    await new Promise((r) => setTimeout(r, 500));
    expect(carol.store.view(P1).agents).toEqual([]);
    expect(carol.store.view(P1).activity.filter((x) => x.userId !== CAROL)).toEqual([]);
    expect(alice.store.view(P1).agents).toEqual([]);
    expect(alice.store.view(P1).activity.filter((x) => x.userId === CAROL)).toEqual([]);
    // Carol's app did not even try: it never had the channel.
    expect(carol.published).toEqual([]);
  });

  it("a member removed from the project stops receiving work events at once", async () => {
    const alice = app(ALICE, server.port);
    const bob = app(BOB, server.port);
    alice.c.setProjects([P1]);
    bob.c.setProjects([P1]);
    await until(() => alice.live() && bob.live(), 5000, "both live");
    const task = startRun(alice, "run_1", "Add login", "alice");
    task("t1", "working");
    await until(() => agent(bob, ALICE, "alice-builder")?.status === "working", 3000, "Bob sees it");

    supa.removeMember(T1, BOB);
    task("t1", "done");
    await until(() => bob.c.state().projects[P1] === "forbidden", 3000, "Bob's access ended");
    expect(bob.store.view(P1).agents).toEqual([]);
    await new Promise((r) => setTimeout(r, 300));
    expect(bob.store.view(P1).agents).toEqual([]);
    expect(bob.store.view(P1).activity.filter((x) => x.action === "task_done")).toEqual([]);
  });

  it("without a reachable server, runs and the app's own feed work as before", async () => {
    const alice = app(ALICE, 1);
    alice.c.setProjects([P1]);
    const task = startRun(alice, "run_1", "Solo work", "alice");
    expect(() => {
      task("t1", "working");
      task("t1", "done");
    }).not.toThrow();
    await new Promise((r) => setTimeout(r, 300));
    expect(alice.c.state().connection).toBe("reconnecting");
    expect(alice.published.filter((p) => p.kind === "agent.status")).toEqual([]);
    expect(alice.store.view(P1).activity.map((x) => x.action)).toEqual(["run_started", "task_started", "task_done"]);
    expect(alice.store.view(P1).stale).toBe(true);
  });
});
