// Phase 8.16: the real Live Event Server, locally (127.0.0.1, the Supabase stand-in for auth and membership): delivery
// latency of addressed bridge messages between two clients, reconnect-and-replay time, frames and bytes, and the
// server process's CPU and memory (the test clients run in the same process, so these are upper bounds). Runs only with
// MP_BENCH=<output file>; not part of the normal suite. This is not a test against the deployed DigitalOcean service.

import crypto from "node:crypto";
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { startFakeSupabase } from "./fake-supabase.fixture.js";
import { LIVE_PATH } from "./protocol.js";
import { startLiveServer } from "./server.js";
import { supabaseVerifier } from "./supabase-auth.js";

const P1 = "11111111-1111-4111-8111-111111111111";
const T1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ALICE = "a0000000-0000-4000-8000-000000000001";
const BOB = "b0000000-0000-4000-8000-000000000002";

type Frame = Record<string, unknown> & { type: string };
async function open(port: number, token: string) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${LIVE_PATH}`);
  const frames: Frame[] = [];
  let bytes = 0;
  const waiters: (() => void)[] = [];
  ws.on("message", (d) => { bytes += d.toString().length; frames.push(JSON.parse(d.toString()) as Frame); waiters.splice(0).forEach((w) => w()); });
  await new Promise<void>((r, j) => { ws.once("open", () => r()); ws.once("error", j); });
  const next = async (pred: (f: Frame) => boolean) => {
    for (;;) {
      const i = frames.findIndex(pred);
      if (i >= 0) return frames.splice(i, 1)[0]!;
      await new Promise<void>((r) => { waiters.push(r); setTimeout(r, 20); });
    }
  };
  ws.send(JSON.stringify({ type: "auth", token }));
  await next((f) => f.type === "ready");
  return { ws, next, frames, bytes: () => bytes };
}

describe.skipIf(!process.env.MP_BENCH)("phase 8 live server benchmark (local)", () => {
  it("measures bridge message latency, reconnect and resource use", async () => {
    const supa = await startFakeSupabase();
    supa.addProject(P1, T1);
    supa.setMember(T1, ALICE, "owner");
    supa.setMember(T1, BOB, "member");
    // A generous rate limit: the benchmark measures throughput, the limit itself is tested in server.test.ts.
    const server = await startLiveServer({ verifier: supabaseVerifier({ url: supa.url, publishableKey: "sb_publishable_test" }), port: 0, host: "127.0.0.1", logger: () => {}, rateLimit: { events: 10_000, windowMs: 1000 } });
    const cpu0 = process.cpuUsage();
    const mem0 = process.memoryUsage().rss;
    const alice = await open(server.port, supa.token(ALICE, 3600));
    const bob = await open(server.port, supa.token(BOB, 3600));
    alice.ws.send(JSON.stringify({ type: "join", projectId: P1 }));
    bob.ws.send(JSON.stringify({ type: "join", projectId: P1 }));
    const joinedA = await alice.next((f) => f.type === "joined");
    await bob.next((f) => f.type === "joined");
    const N = 200;
    const lat: number[] = [];
    let lastSeq = 0;
    for (let i = 0; i < N; i++) {
      const id = crypto.randomUUID();
      const t0 = performance.now();
      alice.ws.send(JSON.stringify({ type: "publish", projectId: P1, event: { kind: "bridge.message", id, payload: { type: "status_request", to: [BOB], version: i, title: `status ${i}` } } }));
      const f = await bob.next((x) => x.type === "event" && (x.event as { id: string }).id === id);
      lat.push(performance.now() - t0);
      lastSeq = f.seq as number;
    }
    // Reconnect: Bob drops, Alice sends 20 more, Bob comes back with his last seq and gets them replayed.
    bob.ws.terminate();
    const missed = Array.from({ length: 20 }, () => crypto.randomUUID());
    missed.forEach((id, i) => alice.ws.send(JSON.stringify({ type: "publish", projectId: P1, event: { kind: "bridge.message", id, payload: { type: "status_request", to: [BOB], version: N + i, title: `missed ${i}` } } })));
    for (const id of missed) await alice.next((f) => f.type === "ack" && f.ref === id);
    const r0 = performance.now();
    const bob2 = await open(server.port, supa.token(BOB, 3600));
    bob2.ws.send(JSON.stringify({ type: "join", projectId: P1, since: { epoch: joinedA.epoch, seq: lastSeq } }));
    const joined = await bob2.next((f) => f.type === "joined");
    for (let i = 0; i < 20; i++) await bob2.next((f) => f.type === "event");
    const reconnectMs = performance.now() - r0;
    const cpu = process.cpuUsage(cpu0);
    const sorted = [...lat].sort((a, b) => a - b);
    const out = {
      messages: N, p50ms: sorted[Math.floor(N * 0.5)], p95ms: sorted[Math.floor(N * 0.95)], maxms: sorted[N - 1],
      reconnectAndReplay20ms: reconnectMs, replayed: joined.replayed,
      bytesToBob: bob.bytes() + bob2.bytes(), bytesToAlice: alice.bytes(),
      cpuUserMs: cpu.user / 1000, cpuSystemMs: cpu.system / 1000, rssDeltaMB: (process.memoryUsage().rss - mem0) / 1048576,
      serverStats: server.stats(),
    };
    expect(joined.replayed).toBe(20);
    fs.writeFileSync(process.env.MP_BENCH!, JSON.stringify(out, null, 1));
    for (const c of [alice, bob2]) c.ws.terminate();
    await server.close();
    await supa.close();
  }, 120_000);
});
