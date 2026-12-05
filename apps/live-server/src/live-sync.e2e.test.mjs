import net from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LiveSyncClient } from "../../desktop/src/main/teams/live-sync.ts";
import { startFakeSupabase } from "./fake-supabase.fixture.ts";
import { startLiveServer } from "./server.ts";
import { supabaseVerifier } from "./supabase-auth.ts";

// The desktop app's Live Sync client (apps/desktop/src/main/teams/live-sync.ts) against the real Live
// Event Server, over Node's own WebSocket (the same one Electron's main process uses), with the real
// Supabase verifier talking HTTP to a stand-in Supabase. A TCP proxy in between simulates a network
// outage: it stops forwarding without closing anything, as when Wi-Fi drops.

const P1 = "11111111-1111-4111-8111-111111111111";
const T1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ALICE = "a0000000-0000-4000-8000-000000000001";
const BOB = "b0000000-0000-4000-8000-000000000002";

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
        // The network goes away: nothing is forwarded and nothing is closed; new connections fail.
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

function client(userId, port, opts = {}) {
  const events = [];
  const states = [];
  const resyncs = [];
  let tokens = 0;
  const c = new LiveSyncClient({
    url: `ws://127.0.0.1:${port}/v1/live`,
    createSocket: (u) => new WebSocket(u),
    getToken: async () => {
      tokens += 1;
      return opts.tokenFor ? opts.tokenFor(tokens) : supa.token(userId);
    },
    onEvent: (e) => events.push(e),
    onState: (s) => states.push(s),
    onResync: (p) => resyncs.push(p),
    pingIntervalMs: 100,
    pongTimeoutMs: 600,
    backoffBaseMs: 50,
    backoffMaxMs: 400,
    ...opts.client,
  });
  made.push(c);
  return { c, events, states, resyncs, tokenCalls: () => tokens };
}

const live = (x) => x.c.state().projects[P1] === "live";
// Publishing needs a live connection at that moment; on a slow machine a heartbeat can briefly drop one, so wait for it.
async function publishWhenLive(x, project, message) {
  await until(() => x.c.isLive(project), 5000, "publisher live");
  return x.c.publishTest(project, message);
}
const bobConnections = () => server.stats().perConnection.filter((c) => c.userId === BOB);

beforeEach(async () => {
  made = [];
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

describe("desktop Live Sync client with the Live Event Server", () => {
  it("two members of the same shared project receive each other's test events in real time", async () => {
    const alice = client(ALICE, server.port);
    const bob = client(BOB, server.port);
    alice.c.setProjects([P1]);
    bob.c.setProjects([P1]);
    await until(() => live(alice) && live(bob), 5000, "both live");

    const sent = await publishWhenLive(alice, P1, "Hej från Alice");
    expect(sent.seq).toBe(1);
    await until(() => bob.events.length === 1, 3000, "Bob receives");
    expect(bob.events[0]).toMatchObject({ projectId: P1, message: "Hej från Alice", senderId: ALICE, seq: 1 });

    await publishWhenLive(bob, P1, "Hej Alice");
    await until(() => alice.events.length === 1, 3000, "Alice receives");
    expect(alice.events[0]).toMatchObject({ message: "Hej Alice", senderId: BOB });
    expect(alice.events).toHaveLength(1);
    expect(bob.events).toHaveLength(1);
  });

  it("detects a network outage, reconnects with backoff, gets the missed event once, and keeps one subscription", async () => {
    const alice = client(ALICE, server.port);
    const bob = client(BOB, net1.port);
    alice.c.setProjects([P1]);
    bob.c.setProjects([P1]);
    await until(() => live(alice) && live(bob), 5000, "both live");
    await publishWhenLive(alice, P1, "before");
    await until(() => bob.events.length === 1);

    net1.cut();
    // The client notices without any close from the network (missed pong) and starts reconnecting.
    await until(() => bob.c.state().connection === "reconnecting", 3000, "outage detected");
    await publishWhenLive(alice, P1, "during the outage");
    // The server, too, drops the dead connection on its heartbeat.
    await until(() => bobConnections().length === 0, 3000, "server dropped the dead connection");
    await new Promise((r) => setTimeout(r, 500)); // several failed reconnect attempts

    net1.restore();
    await until(() => live(bob), 5000, "Bob live again");
    await until(() => bob.events.length === 2, 3000, "missed event replayed");
    expect(bob.events.map((e) => e.message)).toEqual(["before", "during the outage"]);
    expect(bob.resyncs).toEqual([]);

    // Exactly one connection and one subscription for Bob, and a new event arrives once.
    expect(bobConnections()).toEqual([{ userId: BOB, projects: [P1] }]);
    expect(server.stats().subscriptions[P1]).toBe(2);
    await publishWhenLive(alice, P1, "after");
    await until(() => bob.events.length === 3);
    await new Promise((r) => setTimeout(r, 300));
    expect(bob.events.map((e) => e.message)).toEqual(["before", "during the outage", "after"]);
    // It went through reconnecting and back to live.
    const connections = bob.states.map((s) => s.connection);
    expect(connections).toContain("reconnecting");
    expect(connections.at(-1)).toBe("live");
  });

  it("after an outage, does not rejoin a project the user was removed from in the meantime", async () => {
    const alice = client(ALICE, server.port);
    const bob = client(BOB, net1.port);
    alice.c.setProjects([P1]);
    bob.c.setProjects([P1]);
    await until(() => live(alice) && live(bob), 5000, "both live");

    net1.cut();
    await until(() => bob.c.state().connection === "reconnecting", 3000, "outage detected");
    supa.removeMember(T1, BOB);
    net1.restore();

    // The session is verified again and the join is refused by the membership check.
    await until(() => bob.c.state().connection === "live" && bob.c.state().projects[P1] === "forbidden", 5000, "rejoin refused");
    // The dead connection from before the outage is dropped by the server's heartbeat; the new one
    // holds no subscription.
    await until(() => JSON.stringify(bobConnections()) === JSON.stringify([{ userId: BOB, projects: [] }]), 3000, "only the new connection, unsubscribed");
    await publishWhenLive(alice, P1, "not for Bob");
    await new Promise((r) => setTimeout(r, 300));
    expect(bob.events).toEqual([]);
    await expect(bob.c.publishTest(P1, "let me back")).rejects.toThrow("not_connected");
  });

  it("asks the app to reload shared state when the server restarted and its history is gone", async () => {
    const bob = client(BOB, server.port);
    bob.c.setProjects([P1]);
    await until(() => live(bob));
    const port = server.port;
    await server.close();
    await until(() => bob.c.state().connection === "reconnecting", 3000, "server gone");
    server = await startLiveServer({ verifier: supabaseVerifier({ url: supa.url, publishableKey: "sb_publishable_test" }), port, host: "127.0.0.1" });
    await until(() => live(bob), 5000, "live on the new server");
    await until(() => bob.resyncs.length === 1, 3000, "resync requested");
    expect(bob.resyncs).toEqual([P1]);
  });

  it("hands a renewed session token to the server, so the connection outlives the first token", async () => {
    // The first token expires within two seconds (exp has whole seconds); later ones (as after the
    // app's refresh) after an hour.
    const bob = client(BOB, server.port, { tokenFor: (n) => supa.token(BOB, n === 1 ? 2 : 3600) });
    bob.c.setProjects([P1]);
    await until(() => live(bob));
    await new Promise((r) => setTimeout(r, 2800));
    expect(bob.states.map((s) => s.connection)).not.toContain("reconnecting");
    expect(bobConnections()).toEqual([{ userId: BOB, projects: [P1] }]);
  });

  it("verifies the session again: an expired session is closed and refused until a fresh one reconnects", async () => {
    // The app cannot renew for 1.8 s (for example offline from Supabase): it keeps handing over the
    // same token, which expires after one second. Then renewal works again.
    // A token's expiry is in whole seconds, so one minted late in a second can expire within milliseconds, before the
    // first connection is live (it then never closes at expiry). Mint it just after a second starts.
    await new Promise((r) => setTimeout(r, 1000 - (Date.now() % 1000) + 10));
    const start = Date.now();
    const stale = supa.token(BOB, 1);
    const bob = client(BOB, server.port, { tokenFor: () => (Date.now() - start < 1800 ? stale : supa.token(BOB, 3600)) });
    bob.c.setProjects([P1]);
    await until(() => live(bob));
    await until(() => bob.c.state().connection === "reconnecting", 4000, "closed at expiry");
    await until(() => live(bob), 6000, "live again with a fresh token");
    expect(Date.now() - start).toBeGreaterThan(1800);
    expect(bobConnections()).toEqual([{ userId: BOB, projects: [P1] }]);
  });

  it("keeps working without a server: no errors, backoff grows, and publishing reports not connected", async () => {
    const closedPort = await new Promise((resolve) => {
      const s = net.createServer();
      s.listen(0, "127.0.0.1", () => {
        const p = s.address().port;
        s.close(() => resolve(p));
      });
    });
    const attempts = [];
    const lone = client(BOB, closedPort, {
      client: {
        createSocket: (u) => {
          attempts.push(Date.now());
          return new WebSocket(u);
        },
      },
    });
    lone.c.setProjects([P1]);
    await new Promise((r) => setTimeout(r, 1200));
    expect(lone.c.state().connection).toBe("reconnecting");
    expect(attempts.length).toBeGreaterThan(2);
    expect(attempts.length).toBeLessThan(15);
    await expect(lone.c.publishTest(P1, "hello?")).rejects.toThrow("not_connected");
    lone.c.setProjects([]);
    expect(lone.c.state().connection).toBe("off");
  });
});
