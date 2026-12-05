import net from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LiveSyncClient } from "../../desktop/src/main/teams/live-sync.ts";
import { BridgeLive, buildMessage, toPayload, wireId } from "../../desktop/src/main/teams/multiplayer/bridge-live.ts";
import { startFakeSupabase } from "./fake-supabase.fixture.ts";
import { startLiveServer } from "./server.ts";
import { supabaseVerifier } from "./supabase-auth.ts";

// Phase 8 end to end: the desktop apps' real LiveSyncClient and BridgeLive (wired as main/teams/teams-ipc.ts wires
// them) against the real Live Event Server, with the real Supabase verifier over HTTP to a stand-in Supabase.
// Structured cross-team messages between two members' teams, an outsider, a network outage (TCP proxy)
// and a removed member. Synthetic data only; this is not a test against the deployed service.

const P1 = "11111111-1111-4111-8111-111111111111";
const T1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const T2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const P2 = "22222222-2222-4222-8222-222222222222";
const ALICE = "a0000000-0000-4000-8000-000000000001";
const BOB = "b0000000-0000-4000-8000-000000000002";
const CAROL = "c0000000-0000-4000-8000-000000000003"; // member of another project only

function proxy(targetPort) {
  let blocked = false;
  const pairs = new Set();
  const server = net.createServer((client) => {
    if (blocked) return client.destroy();
    const upstream = net.connect(targetPort(), "127.0.0.1");
    const pair = { client, upstream };
    pairs.add(pair);
    client.on("data", (d) => !blocked && upstream.write(d));
    upstream.on("data", (d) => !blocked && client.write(d));
    const end = () => { pairs.delete(pair); client.destroy(); upstream.destroy(); };
    client.on("close", end);
    upstream.on("close", end);
    client.on("error", () => undefined);
    upstream.on("error", () => undefined);
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve({
        port: server.address().port,
        cut: () => { blocked = true; for (const p of pairs) { p.client.destroy(); p.upstream.destroy(); } },
        restore: () => (blocked = false),
        close: () => new Promise((r) => { for (const p of pairs) { p.client.destroy(); p.upstream.destroy(); } server.close(() => r()); }),
      }),
    ),
  );
}

async function until(fn, ms = 6000, what = "condition") {
  const deadline = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

let supa;
let server;
let front;
let made;
const members = () => new Map([[ALICE, "owner"], [BOB, "member"]]);
let membership;

function app(userId, projects, myTasks = []) {
  const bridge = new BridgeLive({
    me: () => userId,
    membership: (projectId) => (projectId === P1 && membership().has(userId) ? { projectId, members: membership() } : null),
    myTasks: () => new Set(myTasks),
    callsLeft: () => 3,
  });
  const results = [];
  const c = new LiveSyncClient({
    url: `ws://127.0.0.1:${front.port}/v1/live`,
    createSocket: (u) => new WebSocket(u),
    getToken: async () => supa.token(userId),
    onEvent: (e) => { if (e.kind === "bridge.message") results.push(bridge.receive(e)); },
    onState: (s) => { for (const [p, st] of Object.entries(s.projects)) if (st === "forbidden") bridge.forget(p); },
    pingIntervalMs: 100,
    pongTimeoutMs: 600,
    backoffBaseMs: 50,
    backoffMaxMs: 400,
  });
  c.setProjects(projects);
  made.push(c);
  const send = (m) => c.publish(P1, "bridge.message", toPayload(m), wireId(m.id));
  return { c, bridge, results, send, live: (p = P1) => c.state().projects[p] === "live" };
}

beforeEach(async () => {
  made = [];
  membership = members;
  supa = await startFakeSupabase();
  supa.addProject(P1, T1);
  supa.addProject(P2, T2);
  supa.setMember(T1, ALICE, "owner");
  supa.setMember(T1, BOB, "member");
  supa.setMember(T2, CAROL, "owner");
  server = await startLiveServer({ verifier: supabaseVerifier({ url: supa.url, publishableKey: "sb_publishable_test" }), port: 0, host: "127.0.0.1", heartbeatIntervalMs: 400 });
  const current = { port: server.port };
  front = await proxy(() => current.port);
  front.current = current;
});

afterEach(async () => {
  for (const c of made) c.stop();
  await front.close();
  await server.close();
  await supa.close();
});

describe("phase 8: cross-team messages between two members' apps (real server)", () => {
  it("delivers an API contract update to the affected team only, once, and treats it as routine", async () => {
    const alice = app(ALICE, [P1]);
    const bob = app(BOB, [P1], ["ui-form"]);
    const carol = app(CAROL, [P2]);
    await until(() => alice.live() && bob.live() && carol.live(P2), 6000, "all joined");
    const m = buildMessage({ projectId: P1, from: ALICE, to: [BOB], kind: "api_contract", taskKey: "ui-form", ref: "users-api", version: 2, title: "Users API v2 approved", digest: "0123456789abcdef" });
    await alice.send(m);
    // The same message again (a retry after a lost answer): acknowledged, not delivered twice.
    await alice.send(m).catch(() => undefined);
    await until(() => bob.bridge.view(P1).length === 1, 6000, "bob received");
    await new Promise((r) => setTimeout(r, 300));
    expect(bob.bridge.view(P1)).toHaveLength(1);
    expect(bob.bridge.view(P1)[0]).toMatchObject({ disposition: "routine", message: { kind: "api_contract", from: ALICE, ref: "users-api", version: 2 } });
    expect(alice.results).toEqual([]);
    expect(carol.results).toEqual([]);
  });

  it("a handoff request reaches the person (not an AI); a circular one and a stale version are dropped", async () => {
    const alice = app(ALICE, [P1]);
    const bob = app(BOB, [P1], ["ui-form"]);
    await until(() => alice.live() && bob.live(), 6000, "joined");
    await alice.send(buildMessage({ projectId: P1, from: ALICE, to: [BOB], kind: "handoff_request", taskKey: "ui-form", version: 1, title: "Please build the signup form", chain: [ALICE] }));
    await alice.send(buildMessage({ projectId: P1, from: ALICE, to: [BOB], kind: "handoff_request", taskKey: "ui-list", version: 1, title: "Back to you", chain: [ALICE, BOB] }));
    await alice.send(buildMessage({ projectId: P1, from: ALICE, to: [BOB], kind: "schema", taskKey: "ui-form", ref: "users-table", version: 3, title: "users table v3" }));
    await alice.send(buildMessage({ projectId: P1, from: ALICE, to: [BOB], kind: "schema", taskKey: "ui-form", ref: "users-table", version: 2, title: "users table v2 (late)" }));
    await until(() => bob.results.length === 4, 6000, "four arrived");
    expect(bob.results.map((r) => (r.accepted ? r.disposition : r.why))).toEqual(["user", "circular", "routine", "stale"]);
  });

  it("a message altered on the way, or sent by an outsider, is refused", async () => {
    const alice = app(ALICE, [P1]);
    const bob = app(BOB, [P1], ["ui-form"]);
    await until(() => alice.live() && bob.live(), 6000, "joined");
    const m = buildMessage({ projectId: P1, from: ALICE, to: [BOB], kind: "decision", taskKey: "ui-form", ref: "currency", version: 1, title: "Currency is EUR" });
    // Same wire id, different content: the receiver recomputes the content id and refuses it.
    await alice.c.publish(P1, "bridge.message", { ...toPayload(m), title: "Currency is SEK" }, wireId(m.id));
    await until(() => bob.results.length === 1, 6000, "arrived");
    expect(bob.results[0]).toEqual({ accepted: false, why: "id" });
    // An outsider cannot even join the project's channel.
    const carol = app(CAROL, [P1]);
    await until(() => carol.c.state().projects[P1] === "forbidden", 6000, "carol refused");
  });

  it("a network outage: both apps reconnect by themselves and messages keep arriving in order, none duplicated", async () => {
    const alice = app(ALICE, [P1]);
    const bob = app(BOB, [P1], ["ui-form"]);
    await until(() => alice.live() && bob.live(), 6000, "joined");
    const first = buildMessage({ projectId: P1, from: ALICE, to: [BOB], kind: "partial_result", taskKey: "ui-form", ref: "users-endpoint", version: 1, title: "GET /users works" });
    await alice.send(first);
    await until(() => bob.bridge.view(P1).length === 1, 6000, "first");
    // Bob's network drops; Alice's next message waits in the server's history and is replayed when Bob is back.
    const bobSocketsBefore = bob.c.state().connection;
    expect(bobSocketsBefore).toBe("live");
    front.cut();
    await until(() => bob.c.state().connection !== "live" && alice.c.state().connection !== "live", 6000, "both see the outage");
    front.restore();
    await until(() => alice.live() && bob.live(), 8000, "both back");
    const second = buildMessage({ projectId: P1, from: ALICE, to: [BOB], kind: "partial_result", taskKey: "ui-form", ref: "users-endpoint", version: 2, title: "POST /users works" });
    await alice.send(second);
    await until(() => bob.bridge.view(P1).length === 2, 6000, "second after outage");
    expect(bob.bridge.view(P1).map((e) => e.message.version)).toEqual([1, 2]);
  });

  it("a member removed during an active connection gets nothing more and forgets the project's messages", async () => {
    const alice = app(ALICE, [P1]);
    const bob = app(BOB, [P1], ["ui-form"]);
    await until(() => alice.live() && bob.live(), 6000, "joined");
    await alice.send(buildMessage({ projectId: P1, from: ALICE, to: [BOB], kind: "status_request", taskKey: "ui-form", version: 1, title: "How is the form going?" }));
    await until(() => bob.bridge.view(P1).length === 1, 6000, "delivered");
    supa.removeMember(T1, BOB);
    membership = () => new Map([[ALICE, "owner"]]);
    // The next delivery re-checks Bob's membership and evicts him.
    await alice.send(buildMessage({ projectId: P1, from: ALICE, to: [BOB], kind: "status_request", taskKey: "ui-form", version: 2, title: "Still there?" })).catch(() => undefined);
    await until(() => bob.c.state().projects[P1] === "forbidden", 8000, "bob revoked");
    expect(bob.bridge.view(P1)).toEqual([]);
  });
});
