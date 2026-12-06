import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { startFakeSupabase, type FakeSupabase } from "./fake-supabase.fixture.js";
import { CLOSE, LIVE_PATH } from "./protocol.js";
import { startLiveServer, type LiveServer, type LiveServerOptions } from "./server.js";
import { supabaseVerifier } from "./supabase-auth.js";

// The Live Event Server end to end over real sockets, with the real Supabase verifier talking HTTP to
// a stand-in Supabase that applies the same row-level security as the real tables.

const P1 = "11111111-1111-4111-8111-111111111111";
const P2 = "22222222-2222-4222-8222-222222222222";
const T1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const T2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ALICE = "a0000000-0000-4000-8000-000000000001";
const BOB = "b0000000-0000-4000-8000-000000000002";
const CAROL = "c0000000-0000-4000-8000-000000000003"; // member of another project only
const DAVE = "d0000000-0000-4000-8000-000000000004"; // no membership at all
const VERA = "e0000000-0000-4000-8000-000000000005"; // viewer in P1's team

type Frame = Record<string, unknown> & { type: string };

class TestClient {
  frames: Frame[] = [];
  closed: { code: number; reason: string } | null = null;
  private waiters: (() => void)[] = [];
  constructor(readonly ws: WebSocket) {
    ws.on("message", (d) => {
      this.frames.push(JSON.parse(d.toString()) as Frame);
      this.waiters.splice(0).forEach((w) => w());
    });
    ws.on("close", (code, reason) => {
      this.closed = { code, reason: reason.toString() };
      this.waiters.splice(0).forEach((w) => w());
    });
  }
  static async open(port: number): Promise<TestClient> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${LIVE_PATH}`);
    const c = new TestClient(ws);
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    return c;
  }
  send(frame: unknown) {
    this.ws.send(typeof frame === "string" ? frame : JSON.stringify(frame));
  }
  async next(pred: (f: Frame) => boolean, ms = 3000): Promise<Frame> {
    const deadline = Date.now() + ms;
    for (;;) {
      const found = this.frames.find(pred);
      if (found) {
        this.frames.splice(this.frames.indexOf(found), 1);
        return found;
      }
      if (Date.now() > deadline) throw new Error(`timed out waiting; frames: ${JSON.stringify(this.frames)} closed: ${JSON.stringify(this.closed)}`);
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
        setTimeout(resolve, 50);
      });
    }
  }
  async closedWith(ms = 3000): Promise<{ code: number; reason: string }> {
    const deadline = Date.now() + ms;
    while (!this.closed) {
      if (Date.now() > deadline) throw new Error("not closed");
      await new Promise((r) => setTimeout(r, 20));
    }
    return this.closed;
  }
  async none(pred: (f: Frame) => boolean, ms = 300): Promise<void> {
    await new Promise((r) => setTimeout(r, ms));
    expect(this.frames.filter(pred)).toEqual([]);
  }
  async auth(token: string) {
    this.send({ type: "auth", token });
    return this.next((f) => f.type === "ready" || f.type === "error");
  }
  async join(projectId: string, since?: { epoch: string; seq: number }) {
    this.send({ type: "join", projectId, ...(since ? { since } : {}) });
    return this.next((f) => (f.type === "joined" || f.type === "error") && f.projectId === projectId);
  }
  publish(projectId: string, message: string, id: string = crypto.randomUUID()) {
    this.send({ type: "publish", projectId, event: { kind: "live.test", id, payload: { message } } });
    return { id, reply: () => this.next((f) => (f.type === "ack" || f.type === "error") && f.ref === id) };
  }
  close() {
    this.ws.close();
  }
}

let supa: FakeSupabase;
let server: LiveServer;
let clients: TestClient[];
let logs: string[];

async function start(extra: Partial<LiveServerOptions> = {}) {
  server = await startLiveServer({
    verifier: supabaseVerifier({ url: supa.url, publishableKey: "sb_publishable_test" }),
    port: 0,
    host: "127.0.0.1",
    logger: (level, msg, fields) => logs.push(JSON.stringify({ level, msg, ...fields })),
    ...extra,
  });
}

async function connect(userId: string, projects: string[] = [], ttl = 3600) {
  const c = await TestClient.open(server.port);
  clients.push(c);
  const token = supa.token(userId, ttl);
  const ready = await c.auth(token);
  expect(ready.type).toBe("ready");
  expect(ready.features).toEqual(["agent.model"]);
  for (const p of projects) expect((await c.join(p)).type).toBe("joined");
  return Object.assign(c, { token });
}

beforeEach(async () => {
  logs = [];
  clients = [];
  supa = await startFakeSupabase();
  supa.addProject(P1, T1);
  supa.addProject(P2, T2);
  supa.setMember(T1, ALICE, "owner");
  supa.setMember(T1, BOB, "member");
  supa.setMember(T1, VERA, "viewer");
  supa.setMember(T2, CAROL, "owner");
});

afterEach(async () => {
  for (const c of clients) c.ws.terminate();
  await server?.close();
  await supa.close();
});

describe("Live Event Server", () => {
  it("delivers test events between two members of the same project, in both directions", async () => {
    await start();
    const alice = await connect(ALICE, [P1]);
    const bob = await connect(BOB, [P1]);

    const a = alice.publish(P1, "hello from Alice");
    expect((await a.reply()).type).toBe("ack");
    const atBob = await bob.next((f) => f.type === "event");
    expect(atBob).toMatchObject({ projectId: P1, seq: 1, event: { kind: "live.test", id: a.id, payload: { message: "hello from Alice" }, sender: { userId: ALICE } } });

    const b = bob.publish(P1, "hi Alice");
    expect((await b.reply()).type).toBe("ack");
    expect(await alice.next((f) => f.type === "event")).toMatchObject({ seq: 2, event: { payload: { message: "hi Alice" }, sender: { userId: BOB } } });
    // The sender does not get its own event back.
    await alice.none((f) => f.type === "event" && (f.event as { id: string }).id !== b.id);
  });

  it("refuses a member of another project and a user without membership: no join, no publish, no delivery", async () => {
    await start();
    const alice = await connect(ALICE, [P1]);
    const carol = await connect(CAROL, [P2]);
    const dave = await connect(DAVE);

    for (const outsider of [carol, dave]) {
      expect(await outsider.join(P1)).toMatchObject({ type: "error", code: "forbidden", projectId: P1 });
      expect(await outsider.publish(P1, "let me in").reply()).toMatchObject({ type: "error", code: "not_joined" });
    }
    expect(server.stats().subscriptions[P1]).toBe(1);

    await alice.publish(P1, "members only").reply();
    await carol.none((f) => f.type === "event");
    await dave.none((f) => f.type === "event");

    // Events stay inside their project: Carol's event in P2 never reaches Alice.
    expect((await carol.publish(P2, "other project").reply()).type).toBe("ack");
    await alice.none((f) => f.type === "event");
  });

  it("checks membership for every event: revoked access stops both publishing and receiving", async () => {
    await start();
    const alice = await connect(ALICE, [P1]);
    const bob = await connect(BOB, [P1]);

    supa.removeMember(T1, BOB);

    // Bob can no longer receive: the delivery check removes him from the channel instead.
    await alice.publish(P1, "after removal").reply();
    expect(await bob.next((f) => f.type === "revoked")).toMatchObject({ projectId: P1 });
    await bob.none((f) => f.type === "event");
    expect(server.stats().subscriptions[P1]).toBe(1);

    // And cannot publish.
    expect(await bob.publish(P1, "still here?").reply()).toMatchObject({ type: "error" });
    await alice.none((f) => f.type === "event");
    // Nor join again.
    expect(await bob.join(P1)).toMatchObject({ type: "error", code: "forbidden" });
  });

  it("refuses a revoked publisher on its next event, before anything is delivered", async () => {
    await start();
    const alice = await connect(ALICE, [P1]);
    const bob = await connect(BOB, [P1]);
    supa.removeMember(T1, BOB);
    expect(await bob.publish(P1, "sneaky").reply()).toMatchObject({ type: "error", code: "forbidden" });
    expect(await bob.next((f) => f.type === "revoked")).toMatchObject({ projectId: P1 });
    await alice.none((f) => f.type === "event");
  });

  it("ends quiet subscriptions of removed members on the periodic re-check", async () => {
    await start({ revalidateIntervalMs: 100 });
    await connect(ALICE, [P1]);
    const bob = await connect(BOB, [P1]);
    supa.removeMember(T1, BOB);
    expect(await bob.next((f) => f.type === "revoked")).toMatchObject({ projectId: P1 });
  });

  it("stops a signed-out session: its token still passes the Data API, but the session check refuses it", async () => {
    await start({ sessionTtlMs: 0 });
    const alice = await connect(ALICE, [P1]);
    const bob = await connect(BOB, [P1]);
    supa.signOut(bob.token);
    // Receiving: the delivery check finds the session gone and closes Bob's connection.
    await alice.publish(P1, "after sign-out").reply();
    expect((await bob.closedWith()).code).toBe(CLOSE.invalidSession);
    expect(bob.frames.filter((f) => f.type === "event")).toEqual([]);
    // Publishing: the same for a sender.
    const carolLike = await connect(ALICE, [P1]);
    supa.signOut(carolLike.token);
    carolLike.publish(P1, "me again");
    expect((await carolLike.closedWith()).code).toBe(CLOSE.invalidSession);
  });

  it("ends a signed-out idle connection on the periodic re-check", async () => {
    await start({ revalidateIntervalMs: 100 });
    const bob = await connect(BOB, [P1]);
    supa.signOut(bob.token);
    expect((await bob.closedWith(2000)).code).toBe(CLOSE.invalidSession);
  });

  it("lets a viewer receive but not publish (the existing read-only role)", async () => {
    await start();
    const alice = await connect(ALICE, [P1]);
    const vera = await connect(VERA, [P1]);
    expect(await vera.publish(P1, "can I?").reply()).toMatchObject({ type: "error", code: "forbidden" });
    await alice.none((f) => f.type === "event");
    await alice.publish(P1, "for everyone").reply();
    expect(await vera.next((f) => f.type === "event")).toMatchObject({ event: { payload: { message: "for everyone" } } });
  });

  it("rejects an invalid session and closes the connection", async () => {
    await start();
    const c = await TestClient.open(server.port);
    clients.push(c);
    c.send({ type: "auth", token: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.forged-signature" });
    expect(await c.next((f) => f.type === "error")).toMatchObject({ code: "invalid_session" });
    expect((await c.closedWith()).code).toBe(CLOSE.invalidSession);
  });

  it("rejects an expired session, and a signed-out session", async () => {
    await start();
    const expired = await TestClient.open(server.port);
    clients.push(expired);
    expired.send({ type: "auth", token: supa.token(ALICE, -10) });
    expect(await expired.next((f) => f.type === "error")).toMatchObject({ code: "session_expired" });
    expect((await expired.closedWith()).code).toBe(CLOSE.sessionExpired);

    const out = await TestClient.open(server.port);
    clients.push(out);
    const token = supa.token(ALICE);
    supa.signOut(token);
    out.send({ type: "auth", token });
    expect((await out.closedWith()).code).toBe(CLOSE.invalidSession);
  });

  it("closes the connection when the session expires while connected", async () => {
    await start();
    // Three seconds, so a slow test machine still gets connected before the session runs out.
    const alice = await connect(ALICE, [P1], 3);
    expect((await alice.closedWith(8000)).code).toBe(CLOSE.sessionExpired);
    expect(server.stats().subscriptions[P1]).toBeUndefined();
  }, 15_000);

  it("accepts a renewed token on the same connection, but never another user's", async () => {
    await start();
    const alice = await connect(ALICE, [P1], 3600);
    expect((await alice.auth(supa.token(ALICE))).type).toBe("ready");
    alice.send({ type: "auth", token: supa.token(BOB) });
    expect((await alice.closedWith()).code).toBe(CLOSE.identityChanged);
  });

  it("requires authentication first, and closes a connection that never authenticates", async () => {
    await start({ authTimeoutMs: 200 });
    const c = await TestClient.open(server.port);
    clients.push(c);
    c.send({ type: "join", projectId: P1 });
    expect(await c.next((f) => f.type === "error")).toMatchObject({ code: "not_authenticated" });
    expect((await c.closedWith()).code).toBe(CLOSE.authTimeout);
  });

  it("rejects malformed events and frames without delivering anything", async () => {
    await start();
    const alice = await connect(ALICE, [P1]);
    const bob = await connect(BOB, [P1]);
    const id = crypto.randomUUID();
    const bad: unknown[] = [
      "not json",
      { type: "publish", projectId: P1, event: { kind: "live.unknown", id, payload: { message: "x" } } },
      { type: "publish", projectId: P1, event: { kind: "live.test", id: "not-a-uuid", payload: { message: "x" } } },
      { type: "publish", projectId: P1, event: { kind: "live.test", id, payload: { message: "" } } },
      { type: "publish", projectId: P1, event: { kind: "live.test", id, payload: { message: "x".repeat(501) } } },
      { type: "publish", projectId: P1, event: { kind: "live.test", id, payload: { message: "x", extra: 1 } } },
      { type: "publish", projectId: P1, event: { kind: "live.test", id, payload: { message: "bell\u0007" } } },
      { type: "publish", projectId: "not-a-uuid", event: { kind: "live.test", id, payload: { message: "x" } } },
      { type: "join", projectId: "../etc" },
      { type: "teleport" },
    ];
    for (const frame of bad) {
      alice.send(frame);
      expect(await alice.next((f) => f.type === "error")).toMatchObject({ code: "invalid_message" });
    }
    await bob.none((f) => f.type === "event");
    // An oversized frame closes the connection (1009).
    alice.send(JSON.stringify({ type: "ping", pad: "x".repeat(20_000) }));
    expect((await alice.closedWith()).code).toBe(1009);
  });

  it("replays missed events on rejoin with the same epoch, and asks for a resync otherwise", async () => {
    await start();
    const alice = await connect(ALICE, [P1]);
    const bob = await connect(BOB, [P1]);
    await alice.publish(P1, "one").reply();
    const first = await bob.next((f) => f.type === "event");
    bob.close();
    await new Promise((r) => setTimeout(r, 100));
    await alice.publish(P1, "two").reply();
    await alice.publish(P1, "three").reply();

    const bob2 = await connect(BOB);
    const joined = await bob2.join(P1, { epoch: server.epoch, seq: first.seq as number });
    expect(joined).toMatchObject({ type: "joined", replayed: 2, seq: 3 });
    expect((await bob2.next((f) => f.type === "event")).event).toMatchObject({ payload: { message: "two" } });
    expect((await bob2.next((f) => f.type === "event")).event).toMatchObject({ payload: { message: "three" } });

    const bob3 = await connect(BOB);
    expect(await bob3.join(P1, { epoch: "an-old-server", seq: 1 })).toMatchObject({ type: "joined", replayed: 0 });
    expect(await bob3.next((f) => f.type === "resync")).toMatchObject({ projectId: P1 });
  });

  it("joining twice keeps one subscription, and a retried event id is delivered once", async () => {
    await start();
    const alice = await connect(ALICE, [P1]);
    const bob = await connect(BOB, [P1]);
    expect((await bob.join(P1)).type).toBe("joined");
    expect(server.stats().perConnection.find((c) => c.userId === BOB)?.projects).toEqual([P1]);
    const id = crypto.randomUUID();
    await alice.publish(P1, "once", id).reply();
    await alice.publish(P1, "once", id).reply();
    await bob.next((f) => f.type === "event");
    await bob.none((f) => f.type === "event");
  });

  it("fails closed when Supabase cannot be reached", async () => {
    await start();
    const alice = await connect(ALICE, [P1]);
    await connect(BOB, [P1]);
    supa.setDown(true);
    expect(await alice.publish(P1, "anyone?").reply()).toMatchObject({ type: "error", code: "auth_unavailable" });
    const c = await TestClient.open(server.port);
    clients.push(c);
    c.send({ type: "auth", token: supa.token(DAVE) });
    expect((await c.closedWith()).code).toBe(CLOSE.authUnavailable);
  });

  it("answers ping, serves a health check, and refuses other paths", async () => {
    await start();
    const alice = await connect(ALICE);
    alice.send({ type: "ping" });
    expect((await alice.next((f) => f.type === "pong")).type).toBe("pong");
    const health = await fetch(`http://127.0.0.1:${server.port}/healthz`);
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ ok: true });
    const other = new WebSocket(`ws://127.0.0.1:${server.port}/elsewhere`);
    await expect(new Promise((resolve, reject) => { other.once("open", resolve); other.once("error", reject); })).rejects.toThrow();
  });

  it("drops a connection that stops answering heartbeats", async () => {
    await start({ heartbeatIntervalMs: 100 });
    const alice = await connect(ALICE, [P1]);
    // Stop answering protocol pings (as a dead network would).
    (alice.ws as unknown as { _receiver: { removeAllListeners: (e: string) => void } })._receiver.removeAllListeners("ping");
    alice.ws.pong = () => undefined;
    await new Promise((r) => setTimeout(r, 400));
    expect(server.stats().connections).toBe(0);
    expect(server.stats().subscriptions[P1]).toBeUndefined();
  });

  it("never writes a token to the log", async () => {
    await start();
    const alice = await connect(ALICE, [P1]);
    await connect(BOB, [P1]);
    await alice.publish(P1, "log check").reply();
    const bad = await TestClient.open(server.port);
    clients.push(bad);
    const forged = `${alice.token.split(".").slice(0, 2).join(".")}.tampered-signature-xyz`;
    bad.send({ type: "auth", token: forged });
    await bad.closedWith();
    const all = logs.join("\n");
    expect(logs.length).toBeGreaterThan(3);
    expect(all).not.toContain(alice.token);
    expect(all).not.toContain(alice.token.split(".")[1]);
    expect(all).not.toContain("tampered-signature-xyz");
  });
});

describe("Live Event Server, phase 2 work state", () => {
  const status = (over: Record<string, unknown> = {}) => ({ runId: "run_1", taskId: "t1", agentId: "builder-1", agentName: "Builder", role: "Builder", status: "working", title: "Add login", summary: "", attempt: 1, rev: 10, ...over });
  const publishWork = (c: TestClient, projectId: string, kind: string, payload: unknown, id: string = crypto.randomUUID()) => {
    c.send({ type: "publish", projectId, event: { kind, id, payload } });
    return { id, reply: () => c.next((f) => (f.type === "ack" || f.type === "error") && f.ref === id) };
  };

  it("delivers agent status and activity live, and sends the current work state after a join", async () => {
    await start();
    const alice = await connect(ALICE, [P1]);
    const bob = await connect(BOB, [P1]);
    await bob.next((f) => f.type === "state");
    expect((await publishWork(alice, P1, "agent.status", status()).reply()).type).toBe("ack");
    expect(await bob.next((f) => f.type === "event")).toMatchObject({ event: { kind: "agent.status", payload: { status: "working", title: "Add login" }, sender: { userId: ALICE } } });
    expect((await publishWork(alice, P1, "activity", { action: "task_started", runId: "run_1", taskId: "t1", agentName: "Builder", title: "Add login" }).reply()).type).toBe("ack");
    await bob.next((f) => f.type === "event" && (f.event as Frame).kind === "activity");

    // A late, older status is accepted but never replaces the newer one in the work state.
    expect((await publishWork(alice, P1, "agent.status", status({ status: "done", rev: 20 })).reply()).type).toBe("ack");
    expect((await publishWork(alice, P1, "agent.status", status({ status: "waiting", rev: 5 })).reply()).type).toBe("ack");

    const later = await connect(BOB, []);
    expect((await later.join(P1)).type).toBe("joined");
    const state = await later.next((f) => f.type === "state" && f.projectId === P1);
    expect(state.agents).toHaveLength(1);
    expect((state.agents as Frame[])[0]).toMatchObject({ kind: "agent.status", payload: { status: "done", rev: 20 }, sender: { userId: ALICE } });
    expect((state.activity as Frame[]).map((e) => (e.payload as Frame).action)).toEqual(["task_started"]);
  });

  it("gives the work state of a project only to its members, and only for that project", async () => {
    await start();
    const alice = await connect(ALICE, [P1]);
    expect((await publishWork(alice, P1, "agent.status", status()).reply()).type).toBe("ack");
    const carol = await connect(CAROL, [P2]);
    const p2 = await carol.next((f) => f.type === "state" && f.projectId === P2);
    expect(p2).toMatchObject({ agents: [], activity: [] });
    expect((await carol.join(P1)).code).toBe("forbidden");
    const dave = await connect(DAVE);
    expect((await dave.join(P1)).code).toBe("forbidden");
    await carol.none((f) => f.type === "state" && f.projectId === P1);
    await dave.none((f) => f.type === "state" || f.type === "event");
  });

  it("stops a removed member from publishing work events and from receiving them", async () => {
    await start();
    const alice = await connect(ALICE, [P1]);
    const bob = await connect(BOB, [P1]);
    supa.removeMember(T1, BOB);
    const refused = await publishWork(bob, P1, "agent.status", status({ agentId: "bob-builder" })).reply();
    expect(refused).toMatchObject({ type: "error", code: "forbidden" });
    await bob.next((f) => f.type === "revoked" && f.projectId === P1);
    expect((await publishWork(alice, P1, "activity", { action: "run_started", runId: "run_9", title: "Secret plan" }).reply()).type).toBe("ack");
    await bob.none((f) => f.type === "event");
    expect((await bob.join(P1)).code).toBe("forbidden");
  });

  it("lets a viewer receive work events but not publish them", async () => {
    await start();
    const alice = await connect(ALICE, [P1]);
    const vera = await connect(VERA, [P1]);
    expect(await publishWork(vera, P1, "agent.status", status()).reply()).toMatchObject({ type: "error", code: "forbidden" });
    expect((await publishWork(alice, P1, "agent.status", status()).reply()).type).toBe("ack");
    await vera.next((f) => f.type === "event" && (f.event as Frame).kind === "agent.status");
  });

  it("delivers checklist changes as id and version only, and forgets finished tasks after a while", async () => {
    let t = Date.now();
    await start({ now: () => t, workFinishedMs: 1000 });
    const alice = await connect(ALICE, [P1]);
    const bob = await connect(BOB, [P1]);
    const item = "12345678-1234-4234-8234-123456789012";
    expect((await publishWork(alice, P1, "checklist.changed", { itemId: item, version: 4 }).reply()).type).toBe("ack");
    expect(await bob.next((f) => f.type === "event")).toMatchObject({ event: { kind: "checklist.changed", payload: { itemId: item, version: 4 } } });
    expect((await publishWork(alice, P1, "agent.status", status({ status: "done" })).reply()).type).toBe("ack");
    t += 5000;
    const again = await connect(BOB, [P1]);
    expect((await again.next((f) => f.type === "state")).agents).toEqual([]);
  });
});

describe("Live Event Server, phase 8 bridge messages", () => {
  const bridge = (to: string[], extra: Record<string, unknown> = {}, id: string = crypto.randomUUID()) => ({
    id,
    frame: { type: "publish", projectId: P1, event: { kind: "bridge.message", id, payload: { type: "api_contract", to, taskKey: "ui", ref: "users-api", version: 2, title: "Users API v2 approved", digest: "0123456789abcdef", ...extra } } },
  });

  it("delivers an addressed message only to its addressees, also on replay after a reconnect", async () => {
    supa.setMember(T1, CAROL, "member");
    await start();
    const alice = await connect(ALICE, [P1]);
    const bob = await connect(BOB, [P1]);
    const carol = await connect(CAROL, [P1]);
    const m = bridge([BOB]);
    alice.send(m.frame);
    expect(await alice.next((f) => f.type === "ack" && f.ref === m.id)).toMatchObject({ seq: 1 });
    expect(await bob.next((f) => f.type === "event")).toMatchObject({ event: { kind: "bridge.message", payload: { type: "api_contract", to: [BOB] }, sender: { userId: ALICE } } });
    await carol.none((f) => f.type === "event");
    // Carol rejoins from before the message: the replay skips what was not addressed to her.
    const joined = await carol.join(P1, { epoch: (await alice.join(P1)).epoch as string, seq: 0 });
    expect(joined.type).toBe("joined");
    await carol.none((f) => f.type === "event");
    // Bob rejoins from before it: he gets it again (de-duplicated by id in the app).
    const again = await bob.join(P1, { epoch: joined.epoch as string, seq: 0 });
    expect(again.type).toBe("joined");
    expect(await bob.next((f) => f.type === "event")).toMatchObject({ event: { id: m.id } });
  });

  it("refuses unknown fields, unknown types, bad recipients, messages to oneself and work requests from viewers", async () => {
    await start();
    const alice = await connect(ALICE, [P1]);
    const vera = await connect(VERA, [P1]);
    const reply = (c: TestClient, id: string) => c.next((f) => (f.type === "ack" || f.type === "error") && f.ref === id);
    for (const [extra, code] of [[{ permissions: ["write"] }, "invalid"], [{ type: "run_shell" }, "invalid"], [{ to: ["not-a-uuid"] }, "invalid"], [{ title: "two\nlines" }, "invalid"], [{ chain: [ALICE, BOB, VERA, DAVE] }, "invalid"]] as const) {
      const m = bridge([BOB], extra);
      alice.send(m.frame);
      expect((await reply(alice, m.id)).type).toBe("error");
      void code;
    }
    const self = bridge([ALICE]);
    alice.send(self.frame);
    expect(await reply(alice, self.id)).toMatchObject({ type: "error", code: "invalid_event" });
    const viewerWork = bridge([ALICE], { type: "handoff_request" });
    vera.send(viewerWork.frame);
    expect(await reply(vera, viewerWork.id)).toMatchObject({ type: "error", code: "forbidden" });
    const viewerAsk = bridge([ALICE], { type: "status_request" });
    vera.send(viewerAsk.frame);
    expect((await reply(vera, viewerAsk.id)).type).toBe("ack");
    expect(logs.some((l) => l.includes("bridge message refused"))).toBe(true);
  });

  it("a duplicated message (same id) is acknowledged again but delivered once", async () => {
    await start();
    const alice = await connect(ALICE, [P1]);
    const bob = await connect(BOB, [P1]);
    const m = bridge([BOB], { type: "handoff_request", chain: [ALICE] });
    alice.send(m.frame);
    alice.send(m.frame);
    await alice.next((f) => f.type === "ack" && f.ref === m.id);
    await alice.next((f) => f.type === "ack" && f.ref === m.id);
    await bob.next((f) => f.type === "event");
    await bob.none((f) => f.type === "event");
  });
});
