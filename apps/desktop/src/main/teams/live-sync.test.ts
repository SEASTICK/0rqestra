import { describe, expect, it } from "vitest";
import { checkLiveUrl, dropStaleLiveUrl, loadLiveUrl, resolveLiveUrl } from "./live-config";
import { LiveSyncClient, type LiveSocket, type LiveSyncState, type ReceivedEvent } from "./live-sync";

const P1 = "11111111-1111-4111-8111-111111111111";
const P2 = "22222222-2222-4222-8222-222222222222";

// Controlled timers and sockets that record what is sent.
function harness(opts: { token?: () => string | null; expect?: "dev" | "commercial" } = {}) {
  let timers: { id: number; ms: number; fn: () => void }[] = [];
  let nextId = 1;
  const sockets: FakeSocket[] = [];
  const events: ReceivedEvent[] = [];
  const states: LiveSyncState[] = [];
  const resyncs: string[] = [];
  const refused: string[] = [];
  class FakeSocket implements LiveSocket {
    sent: Record<string, unknown>[] = [];
    closed = false;
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: unknown }) => void) | null = null;
    onclose: ((event: { code?: number }) => void) | null = null;
    onerror: (() => void) | null = null;
    send(data: string) {
      this.sent.push(JSON.parse(data) as Record<string, unknown>);
    }
    close() {
      this.closed = true;
    }
    server(frame: Record<string, unknown>) {
      this.onmessage?.({ data: JSON.stringify(frame) });
    }
  }
  let n = 0;
  const client = new LiveSyncClient({
    url: "wss://live.example/v1/live",
    createSocket: () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
    getToken: async () => (opts.token ? opts.token() : "a.b.c"),
    ...(opts.expect ? { expectEnvironment: opts.expect, onRefused: (r: string) => refused.push(r) } : {}),
    onEvent: (e) => events.push(e),
    onState: (s) => states.push(s),
    onResync: (p) => resyncs.push(p),
    newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
    random: () => 1,
    setTimer: (fn, ms) => {
      const id = nextId++;
      timers.push({ id, ms, fn });
      return id;
    },
    clearTimer: (id) => {
      timers = timers.filter((t) => t.id !== id);
    },
  });
  const flush = () => new Promise((r) => setTimeout(r, 0));
  // Runs the earliest pending timer.
  const fire = async () => {
    const t = timers.sort((a, b) => a.ms - b.ms).shift();
    t?.fn();
    await flush();
    return t?.ms;
  };
  const connectReady = async (extra: Record<string, unknown> = {}) => {
    await flush();
    const s = sockets.at(-1)!;
    s.onopen?.();
    s.server({ type: "ready", userId: "u", epoch: "e1", expiresAt: 0, ...extra });
    return s;
  };
  return { client, sockets, events, states, resyncs, refused, timers: () => timers, fire, flush, connectReady };
}

describe("LiveSyncClient", () => {
  it("authenticates in the first frame, never in the URL, then joins each project once", async () => {
    const h = harness();
    h.client.setProjects([P1, P2, "not-a-uuid"]);
    const s = await h.connectReady();
    expect(s.sent[0]).toEqual({ type: "auth", token: "a.b.c" });
    expect(s.sent.filter((m) => m.type === "join").map((m) => m.projectId)).toEqual([P1, P2]);
    s.server({ type: "joined", projectId: P1, role: "member", epoch: "e1", seq: 4, replayed: 0 });
    expect(h.client.state()).toEqual({ connection: "live", projects: { [P1]: "live", [P2]: "joining" } });
  });

  it("delivers events once (de-duplicated by id) and only for joined projects", async () => {
    const h = harness();
    h.client.setProjects([P1]);
    const s = await h.connectReady();
    s.server({ type: "joined", projectId: P1, role: "member", epoch: "e1", seq: 0, replayed: 0 });
    const ev = { kind: "live.test", id: "99999999-9999-4999-8999-999999999999", payload: { message: "hi" }, sender: { userId: "x" }, sentAt: "t" };
    s.server({ type: "event", projectId: P1, seq: 1, event: ev });
    s.server({ type: "event", projectId: P1, seq: 1, event: ev });
    s.server({ type: "event", projectId: P2, seq: 1, event: { ...ev, id: "88888888-8888-4888-8888-888888888888" } });
    s.server({ type: "event", projectId: P1, seq: 2, event: { ...ev, id: "77777777-7777-4777-8777-777777777777", kind: "other" } });
    expect(h.events).toEqual([{ projectId: P1, seq: 1, kind: "live.test", id: ev.id, message: "hi", senderId: "x", sentAt: "t" }]);
  });

  it("detects a dead connection by a missing pong and reconnects with growing backoff, rejoining with its cursor", async () => {
    const h = harness();
    h.client.setProjects([P1]);
    const s = await h.connectReady();
    s.server({ type: "joined", projectId: P1, role: "member", epoch: "e1", seq: 7, replayed: 0 });
    expect(await h.fire()).toBe(15_000); // ping
    expect(s.sent.at(-1)).toEqual({ type: "ping" });
    // Pong timer, then (no pong) the socket is replaced.
    const pongTimer = h.timers().find((t) => t.ms === 10_000);
    expect(pongTimer).toBeTruthy();
    h.timers().splice(h.timers().indexOf(pongTimer!), 1);
    pongTimer!.fn();
    await h.flush();
    expect(s.closed).toBe(true);
    expect(h.client.state().connection).toBe("reconnecting");
    // Backoff doubles while connecting fails: 1 s, 2 s, 4 s …
    const delays: number[] = [];
    for (let i = 0; i < 4; i++) {
      const reconnect = h.timers().find((t) => t.ms >= 1000)!;
      delays.push(reconnect.ms);
      h.timers().splice(h.timers().indexOf(reconnect), 1);
      reconnect.fn();
      await h.flush();
      h.sockets.at(-1)!.onclose?.({ code: 1006 });
      await h.flush();
    }
    expect(delays).toEqual([1000, 2000, 4000, 8000]);
    // Events from an old socket are ignored.
    s.server({ type: "event", projectId: P1, seq: 9, event: { kind: "live.test", id: "99999999-9999-4999-8999-999999999999", payload: { message: "old" }, sender: {}, sentAt: "" } });
    expect(h.events).toEqual([]);
    // The next connection joins once, with the cursor, so the server can replay what was missed.
    const reconnect = h.timers().find((t) => t.ms >= 1000)!;
    h.timers().splice(h.timers().indexOf(reconnect), 1);
    reconnect.fn();
    const s2 = await h.connectReady();
    expect(s2.sent.filter((m) => m.type === "join")).toEqual([{ type: "join", projectId: P1, since: { epoch: "e1", seq: 7 } }]);
  });

  it("hands a renewed token to the server on the heartbeat", async () => {
    let token = "a.b.c";
    const h = harness({ token: () => token });
    h.client.setProjects([P1]);
    const s = await h.connectReady();
    token = "d.e.f";
    await h.fire();
    await h.flush();
    expect(s.sent.filter((m) => m.type === "auth")).toEqual([{ type: "auth", token: "a.b.c" }, { type: "auth", token: "d.e.f" }]);
  });

  it("marks revoked and refused projects and stops publishing to them; resync is passed to the app", async () => {
    const h = harness();
    h.client.setProjects([P1, P2]);
    const s = await h.connectReady();
    s.server({ type: "joined", projectId: P1, role: "member", epoch: "e1", seq: 0, replayed: 0 });
    s.server({ type: "error", code: "forbidden", projectId: P2, message: "no" });
    s.server({ type: "resync", projectId: P1 });
    expect(h.resyncs).toEqual([P1]);
    s.server({ type: "revoked", projectId: P1 });
    expect(h.client.state().projects).toEqual({ [P1]: "forbidden", [P2]: "forbidden" });
    await expect(h.client.publishTest(P1, "hi")).rejects.toThrow("not_connected");
  });

  it("publishes a validated test event and resolves on the server's ack", async () => {
    const h = harness();
    h.client.setProjects([P1]);
    const s = await h.connectReady();
    s.server({ type: "joined", projectId: P1, role: "member", epoch: "e1", seq: 0, replayed: 0 });
    await expect(h.client.publishTest(P1, "   ")).rejects.toThrow("invalid_message");
    await expect(h.client.publishTest(P1, "x".repeat(501))).rejects.toThrow("invalid_message");
    const p = h.client.publishTest(P1, "  hello  ");
    const sent = s.sent.at(-1) as { event: { id: string } };
    expect(sent).toEqual({ type: "publish", projectId: P1, event: { kind: "live.test", id: sent.event.id, payload: { message: "hello" } } });
    s.server({ type: "ack", ref: sent.event.id, projectId: P1, seq: 3 });
    await expect(p).resolves.toEqual({ seq: 3 });
  });

  it("closes the connection when there are no shared projects, and does nothing without a token", async () => {
    const h = harness({ token: () => null });
    h.client.setProjects([P1]);
    await h.flush();
    expect(h.sockets).toHaveLength(0);
    expect(h.client.state().connection).toBe("reconnecting");
    h.client.setProjects([]);
    expect(h.client.state().connection).toBe("off");
    expect(h.timers()).toEqual([]);
  });
});

describe("live server address", () => {
  it("accepts wss anywhere and ws only on this computer, adding the protocol path", () => {
    expect(checkLiveUrl("wss://live.example.com")).toBe("wss://live.example.com/v1/live");
    expect(checkLiveUrl("ws://127.0.0.1:8080")).toBe("ws://127.0.0.1:8080/v1/live");
    expect(checkLiveUrl("ws://live.example.com")).toBeNull();
    expect(checkLiveUrl("https://live.example.com")).toBeNull();
    expect(checkLiveUrl("wss://live.example.com/v1/live?token=x")).toBeNull();
    expect(checkLiveUrl("wss://u:p@live.example.com")).toBeNull();
    expect(checkLiveUrl("")).toBeNull();
  });

  it("an installed app uses only the address its release ships, and flags an older one in the user's settings", () => {
    const files: Record<string, string> = { user: JSON.stringify({ liveUrl: "wss://old.example.com", other: 1 }), bundled: JSON.stringify({ liveUrl: "wss://live.example.com" }) };
    const base = { env: {}, readFile: (f: string) => files[f] ?? null, userFile: "user", bundledFile: "bundled" };
    expect(resolveLiveUrl({ ...base, packaged: true })).toEqual({ url: "wss://live.example.com/v1/live", source: "bundled", staleUserUrl: true });
    // The customer app's release ships no address yet: an old one in the user's settings still does not count.
    files.bundled = JSON.stringify({ supabaseUrl: "https://x.supabase.co" });
    expect(resolveLiveUrl({ ...base, packaged: true })).toEqual({ url: null, source: null, staleUserUrl: true });
    // In development the user's file still works.
    expect(resolveLiveUrl({ ...base, packaged: false })).toMatchObject({ url: "wss://old.example.com/v1/live", source: "user", staleUserUrl: false });
    // Removing it keeps everything else in the file.
    expect(JSON.parse(dropStaleLiveUrl(files.user!)!)).toEqual({ other: 1 });
    expect(dropStaleLiveUrl(JSON.stringify({ other: 1 }))).toBeNull();
    expect(dropStaleLiveUrl("not json")).toBeNull();
    expect(dropStaleLiveUrl(null)).toBeNull();
  });

  it("is off unless configured (environment first, then the config files)", () => {
    const files: Record<string, string> = { user: "{}", bundled: JSON.stringify({ supabaseUrl: "https://x.supabase.co", publishableKey: "sb_publishable_x" }) };
    const base = { readFile: (f: string) => files[f] ?? null, userFile: "user", bundledFile: "bundled" };
    expect(loadLiveUrl({ env: {}, ...base })).toBeNull();
    files.bundled = JSON.stringify({ liveUrl: "wss://live.example.com" });
    expect(loadLiveUrl({ env: {}, ...base })).toBe("wss://live.example.com/v1/live");
    expect(loadLiveUrl({ env: { ORQESTRA_LIVE_URL: "ws://localhost:9000" }, ...base })).toBe("ws://localhost:9000/v1/live");
  });
});

describe("LiveSyncClient: the server's environment", () => {
  it("uses a server of its own environment", async () => {
    const h = harness({ expect: "commercial" });
    h.client.setProjects([P1]);
    const s = await h.connectReady({ environment: "commercial" });
    expect(s.sent.some((m) => m.type === "join")).toBe(true);
    expect(h.refused).toEqual([]);
  });

  it("leaves the other environment's server at once and does not try it again", async () => {
    const h = harness({ expect: "commercial" });
    h.client.setProjects([P1]);
    const s = await h.connectReady({ environment: "dev" });
    expect(s.closed).toBe(true);
    expect(s.sent.some((m) => m.type === "join")).toBe(false);
    expect(h.refused).toEqual(["The Live Sync server is for dev, not commercial."]);
    expect(h.states.at(-1)?.connection).toBe("off");
    expect(h.timers()).toEqual([]);
  });

  it("lets Orqestra Dev keep its existing server (which names no environment), but not the customer app", async () => {
    const dev = harness({ expect: "dev" });
    dev.client.setProjects([P1]);
    expect((await dev.connectReady()).sent.some((m) => m.type === "join")).toBe(true);
    const com = harness({ expect: "commercial" });
    com.client.setProjects([P1]);
    expect((await com.connectReady()).closed).toBe(true);
    expect(com.refused).toHaveLength(1);
  });
});
