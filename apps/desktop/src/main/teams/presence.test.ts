import { describe, expect, it } from "vitest";
import { ActivityMonitor, isActive } from "./activity";
import { HEARTBEAT_MS, PresenceHub, UNAVAILABLE_AFTER_MS, friendPresenceTopic, inboxTopic, presenceTopic, type PresenceSnapshot, type SocketLike } from "./presence";

// A controlled clock and timers, and sockets that record what is sent.
function harness() {
  let now = 1_000_000;
  let timers: { at: number; fn: () => void; id: number }[] = [];
  let nextId = 1;
  const sockets: FakeSocket[] = [];
  const snapshots: PresenceSnapshot[] = [];
  let token: string | null = "token-1";
  class FakeSocket implements SocketLike {
    sent: Record<string, unknown>[] = [];
    closed = false;
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: unknown }) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: (() => void) | null = null;
    send(data: string) {
      this.sent.push(JSON.parse(data) as Record<string, unknown>);
    }
    close() {
      this.closed = true;
    }
    serverSends(msg: Record<string, unknown>) {
      this.onmessage?.({ data: JSON.stringify(msg) });
    }
    joins() {
      return this.sent.filter((m) => m.event === "phx_join");
    }
    // Answers every pending join with ok and an empty presence state.
    acceptJoins(state: Record<string, Record<string, unknown>> = {}) {
      for (const j of this.joins()) {
        if ((j as { answered?: boolean }).answered) continue;
        (j as { answered?: boolean }).answered = true;
        this.serverSends({ topic: j.topic, event: "phx_reply", payload: { status: "ok", response: {} }, ref: j.ref, join_ref: j.join_ref });
        this.serverSends({ topic: j.topic, event: "presence_state", payload: state[String(j.topic)] ?? {}, ref: null, join_ref: j.join_ref });
      }
    }
    joinRefOf(topic: string) {
      return this.joins().filter((j) => j.topic === `realtime:${topic}`).at(-1)?.join_ref;
    }
  }
  const hub = new PresenceHub({
    url: "wss://x/realtime/v1/websocket?apikey=k&vsn=1.0.0",
    sessionKey: "session-me",
    createSocket: () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
    getToken: async () => token,
    onChange: (s) => snapshots.push(s),
    now: () => now,
    setTimer: (fn, ms) => {
      const id = nextId++;
      timers.push({ at: now + ms, fn, id });
      return id;
    },
    clearTimer: (id) => {
      timers = timers.filter((t) => t.id !== id);
    },
  });
  const advance = (ms: number) => {
    const end = now + ms;
    for (;;) {
      const due = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      timers = timers.filter((t) => t !== due);
      now = due.at;
      due.fn();
    }
    now = end;
  };
  const flush = () => new Promise((r) => setTimeout(r, 0));
  return { hub, sockets, snapshots, advance, flush, last: () => snapshots.at(-1)!, setToken: (t: string | null) => (token = t) };
}

const P = "11111111-1111-1111-1111-111111111111";
const ME = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const ANN = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const meta = (ref: string) => ({ metas: [{ phx_ref: ref, session: ref }] });

async function connected() {
  const h = harness();
  h.hub.setTargets([{ projectId: P, selfId: ME, memberIds: [ME, ANN] }]);
  const s = h.sockets[0]!;
  s.onopen?.();
  await h.flush();
  return { ...h, s };
}

describe("presence over private Realtime channels", () => {
  it("joins one private channel per member, with the access token, and publishes only on its own topic", async () => {
    const { s } = await connected();
    const joins = s.joins().filter((j) => String(j.topic).includes(":user:"));
    expect(joins.map((j) => j.topic).sort()).toEqual([`realtime:${presenceTopic(P, ANN)}`, `realtime:${presenceTopic(P, ME)}`].sort());
    for (const j of joins) expect(j.payload).toMatchObject({ config: { private: true, presence: { enabled: true, key: "session-me" } }, access_token: "token-1" });
    s.acceptJoins();
    const tracks = s.sent.filter((m) => m.event === "presence");
    expect(tracks).toHaveLength(1);
    expect(tracks[0]).toMatchObject({ topic: `realtime:${presenceTopic(P, ME)}`, payload: { type: "presence", event: "track" } });
  });

  it("is connecting until every channel has synced, then shows who is online", async () => {
    const h = await connected();
    expect(h.last()[P]!.connection).toBe("connecting");
    h.s.acceptJoins({ [`realtime:${presenceTopic(P, ANN)}`]: { "session-ann": meta("r1") } });
    expect(h.last()[P]).toMatchObject({ connection: "live", online: [ANN], publishing: true });
  });

  it("takes identity from the topic, not from the payload", async () => {
    const h = await connected();
    // Someone's presence entry claims to be Ann, but it arrives on my own topic: it counts as me.
    h.s.acceptJoins({ [`realtime:${presenceTopic(P, ME)}`]: { "fake-ann": { metas: [{ phx_ref: "x", user_id: ANN, email: "ann@x" }] } } });
    expect(h.last()[P]!.online).toEqual([ME]);
  });

  it("keeps a person online while at least one of their sessions is there", async () => {
    const h = await connected();
    const annTopic = `realtime:${presenceTopic(P, ANN)}`;
    h.s.acceptJoins({ [annTopic]: { laptop: meta("r1"), desktop: meta("r2") } });
    const ref = h.s.joinRefOf(presenceTopic(P, ANN));
    h.s.serverSends({ topic: annTopic, event: "presence_diff", payload: { joins: {}, leaves: { laptop: meta("r1") } }, ref: null, join_ref: ref });
    expect(h.last()[P]!.online).toEqual([ANN]);
    h.s.serverSends({ topic: annTopic, event: "presence_diff", payload: { joins: {}, leaves: { desktop: meta("r2") } }, ref: null, join_ref: ref });
    expect(h.last()[P]!.online).toEqual([]);
    h.s.serverSends({ topic: annTopic, event: "presence_diff", payload: { joins: { desktop: meta("r3") }, leaves: {} }, ref: null, join_ref: ref });
    expect(h.last()[P]!.online).toEqual([ANN]);
  });

  it("stays connected while idle and marks itself Away, then Online again, without leaving", async () => {
    const h = await connected();
    h.s.acceptJoins();
    expect(h.s.sent.filter((m) => m.event === "presence").at(-1)).toMatchObject({ payload: { event: "track", payload: { state: "online" } } });
    h.hub.setActive(false);
    expect(h.s.sent.at(-1)).toMatchObject({ event: "presence", payload: { event: "track", payload: { state: "away" } } });
    expect(h.s.sent.some((m) => m.event === "presence" && (m.payload as { event?: string }).event === "untrack")).toBe(false);
    expect(h.last()[P]).toMatchObject({ connection: "live", publishing: false });
    expect(h.s.sent.some((m) => m.event === "phx_leave")).toBe(false);
    h.hub.setActive(true);
    expect(h.s.sent.at(-1)).toMatchObject({ event: "presence", payload: { event: "track", payload: { state: "online" } } });
    expect(h.last()[P]!.publishing).toBe(true);
  });

  it("shows a teammate Away while all their sessions are idle, Online with one active, Offline when gone", async () => {
    const h = await connected();
    h.s.acceptJoins({ [`realtime:${presenceTopic(P, ANN)}`]: { a: { metas: [{ phx_ref: "r1", session: "s1", state: "away" }] } } });
    expect(h.last()[P]).toMatchObject({ online: [ANN], away: [ANN] });
    h.s.serverSends({ topic: `realtime:${presenceTopic(P, ANN)}`, event: "presence_diff", payload: { joins: { b: { metas: [{ phx_ref: "r2", session: "s2", state: "online" }] } }, leaves: {} } });
    expect(h.last()[P]).toMatchObject({ online: [ANN], away: [] });
    h.s.serverSends({ topic: `realtime:${presenceTopic(P, ANN)}`, event: "presence_diff", payload: { joins: {}, leaves: { a: { metas: [{ phx_ref: "r1" }] }, b: { metas: [{ phx_ref: "r2" }] } } } });
    expect(h.last()[P]).toMatchObject({ online: [], away: [] });
  });

  it("shows Reconnecting when the connection drops, Status unavailable after a while, and recovers", async () => {
    const h = await connected();
    h.s.acceptJoins({ [`realtime:${presenceTopic(P, ANN)}`]: { a: meta("r1") } });
    h.s.onclose?.();
    expect(h.last()[P]).toMatchObject({ connection: "reconnecting", online: [] });
    // The reconnect attempts fail for a while.
    h.advance(1_000);
    h.sockets.at(-1)!.onclose?.();
    h.advance(UNAVAILABLE_AFTER_MS);
    expect(h.last()[P]!.connection).toBe("unavailable");
    h.advance(30_000);
    const fresh = h.sockets.at(-1)!;
    fresh.onopen?.();
    await h.flush();
    fresh.acceptJoins({ [`realtime:${presenceTopic(P, ANN)}`]: { a: meta("r9") } });
    expect(h.last()[P]).toMatchObject({ connection: "live", online: [ANN], publishing: true });
  });

  it("treats an unanswered heartbeat as a lost connection (network loss)", async () => {
    const h = await connected();
    h.s.acceptJoins();
    h.advance(HEARTBEAT_MS);
    const beat = h.s.sent.at(-1)!;
    expect(beat).toMatchObject({ topic: "phoenix", event: "heartbeat" });
    h.s.serverSends({ topic: "phoenix", event: "phx_reply", payload: { status: "ok", response: {} }, ref: beat.ref });
    h.advance(HEARTBEAT_MS);
    expect(h.last()[P]!.connection).toBe("live");
    // No answer to this heartbeat: at the next one the connection is given up and reopened.
    h.advance(HEARTBEAT_MS);
    expect(h.s.closed).toBe(true);
    expect(h.last()[P]!.connection).toBe("reconnecting");
  });

  it("reports refused access instead of a status", async () => {
    const h = await connected();
    const j = h.s.joins()[0]!;
    h.s.serverSends({ topic: j.topic, event: "phx_reply", payload: { status: "error", response: { reason: "Unauthorized: You do not have permissions to read from this Channel topic" } }, ref: j.ref, join_ref: j.join_ref });
    expect(h.last()[P]).toMatchObject({ connection: "unavailable", online: [], problem: "You do not have access to this project's status." });
  });

  it("sends a renewed token to joined channels", async () => {
    const h = await connected();
    h.s.acceptJoins();
    h.setToken("token-2");
    await h.hub.refreshToken();
    const updates = h.s.sent.filter((m) => m.event === "access_token");
    // Two presence channels and the project's briefs channel.
    expect(updates).toHaveLength(3);
    expect(updates[0]!.payload).toEqual({ access_token: "token-2" });
  });

  it("leaves channels on account or project changes, and closes everything on sign-out", async () => {
    const h = await connected();
    h.s.acceptJoins();
    const OTHER = "cccccccc-cccc-cccc-cccc-cccccccccccc";
    h.hub.setTargets([{ projectId: P, selfId: OTHER, memberIds: [OTHER] }]);
    expect(h.s.sent.filter((m) => m.event === "phx_leave").map((m) => m.topic).sort()).toEqual([`realtime:${presenceTopic(P, ANN)}`, `realtime:${presenceTopic(P, ME)}`].sort());
    await h.flush();
    expect(h.s.joins().at(-1)!.topic).toBe(`realtime:${presenceTopic(P, OTHER)}`);
    h.hub.setTargets([]);
    expect(h.s.closed).toBe(true);
    expect(h.last()).toEqual({});
  });
});

describe("activity from the system idle time", () => {
  it("goes inactive at exactly 10 minutes without input and active again on input", () => {
    expect(isActive(0)).toBe(true);
    expect(isActive(599)).toBe(true);
    expect(isActive(600)).toBe(false);
    expect(isActive(NaN)).toBe(true);
  });

  it("polls the idle time with a controlled clock", () => {
    let idle = 0;
    const changes: boolean[] = [];
    let pending: (() => void) | null = null;
    const monitor = new ActivityMonitor({
      idleSeconds: () => idle,
      onChange: (a) => changes.push(a),
      setTimer: (fn) => {
        pending = fn;
        return 1;
      },
      clearTimer: () => {
        pending = null;
      },
    });
    monitor.start();
    const tick = (seconds: number) => {
      idle = seconds;
      const fn = pending!;
      fn();
    };
    tick(300);
    tick(599);
    expect(changes).toEqual([]);
    tick(600);
    expect(changes).toEqual([false]);
    tick(900);
    tick(2);
    expect(changes).toEqual([false, true]);
    expect(monitor.isActive()).toBe(true);
    monitor.stop();
    expect(pending).toBeNull();
  });
});

describe("team chat over the private briefs channel", () => {
  it("asks for the chat to be read again when the channel is joined and when a message is added", async () => {
    const chat: string[] = [];
    const briefs: string[] = [];
    const h = harness();
    const deps = (h.hub as unknown as { deps: { onBriefs: (p: string) => void; onChat: (p: string) => void } }).deps;
    deps.onBriefs = (p) => briefs.push(p);
    deps.onChat = (p) => chat.push(p);
    h.hub.setTargets([{ projectId: P, selfId: ME, memberIds: [ME] }]);
    const s = h.sockets[0]!;
    s.onopen?.();
    await h.flush();
    const join = s.joins().find((j) => j.topic === `realtime:teams:${P}:briefs`)!;
    s.acceptJoins();
    expect(chat).toEqual([P]);
    s.serverSends({ topic: join.topic, event: "broadcast", payload: { type: "broadcast", event: "message_added", payload: { message_id: "m" } }, ref: null });
    expect(chat).toEqual([P, P]);
    // A chat message does not make the briefs be read again.
    expect(briefs).toEqual([P]);
  });
});

describe("brief changes over the private briefs channel", () => {
  it("joins the project's briefs channel without presence and asks for a re-read on join and on each change", async () => {
    const changed: string[] = [];
    const h = harness();
    // Swap in an onBriefs listener on the same hub instance.
    (h.hub as unknown as { deps: { onBriefs: (p: string) => void } }).deps.onBriefs = (p) => changed.push(p);
    h.hub.setTargets([{ projectId: P, selfId: ME, memberIds: [ME] }]);
    const s = h.sockets[0]!;
    s.onopen?.();
    await h.flush();
    const join = s.joins().find((j) => j.topic === `realtime:teams:${P}:briefs`)!;
    expect(join.payload).toMatchObject({ config: { private: true, presence: { enabled: false } } });
    s.acceptJoins();
    expect(changed).toEqual([P]);
    expect(h.last()[P]!.connection).toBe("live");
    s.serverSends({ topic: join.topic, event: "broadcast", payload: { type: "broadcast", event: "brief_changed", payload: { brief_id: "b" } }, ref: null });
    expect(changed).toEqual([P, P]);
    // Nothing is ever published on the briefs channel.
    expect(s.sent.filter((m) => m.topic === join.topic && m.event !== "phx_join")).toEqual([]);
    // After a reconnect the briefs are read again, recovering missed changes.
    s.onclose?.();
    h.advance(1_000);
    const s2 = h.sockets.at(-1)!;
    s2.onopen?.();
    await h.flush();
    s2.acceptJoins();
    expect(changed).toEqual([P, P, P]);
  });
});

describe("team membership changes", () => {
  it("asks to read the team again when someone joins or leaves", async () => {
    const changed: string[] = [];
    const h = harness();
    (h.hub as unknown as { deps: { onTeamChanged: (p: string) => void } }).deps.onTeamChanged = (p) => changed.push(p);
    h.hub.setTargets([{ projectId: P, selfId: ME, memberIds: [ME] }]);
    const s = h.sockets[0]!;
    s.onopen?.();
    await h.flush();
    s.acceptJoins();
    const topic = `realtime:teams:${P}:briefs`;
    s.serverSends({ topic, event: "broadcast", payload: { type: "broadcast", event: "team_changed", payload: { team_id: "t" } }, ref: null });
    expect(changed).toEqual([P]);
    // A new member then gets their own presence channel as soon as the targets include them.
    h.hub.setTargets([{ projectId: P, selfId: ME, memberIds: [ME, ANN] }]);
    await h.flush();
    expect(s.joins().some((j) => j.topic === `realtime:${presenceTopic(P, ANN)}`)).toBe(true);
  });
});

describe("friend changes", () => {
  it("listens on the user's own topic without any project, and reads friends again on each change", async () => {
    let changed = 0;
    const h = harness();
    (h.hub as unknown as { deps: { onFriendsChanged: () => void } }).deps.onFriendsChanged = () => (changed += 1);
    h.hub.setInbox(ME);
    const s = h.sockets[0]!;
    s.onopen?.();
    await h.flush();
    const join = s.joins().find((j) => j.topic === `realtime:${inboxTopic(ME)}`)!;
    expect(join).toBeTruthy();
    expect((join.payload as { config: { private: boolean; presence: { enabled: boolean } } }).config).toMatchObject({ private: true, presence: { enabled: false } });
    s.acceptJoins();
    // Joining reads the lists once (recovers anything missed), then every broadcast reads them again.
    expect(changed).toBe(1);
    s.serverSends({ topic: join.topic, event: "broadcast", payload: { type: "broadcast", event: "friends_changed", payload: {} }, ref: null });
    expect(changed).toBe(2);
    // Nothing is ever sent on it, and the project status is unaffected.
    expect(s.sent.filter((m) => m.topic === join.topic && m.event !== "phx_join")).toEqual([]);
    expect(h.hub.snapshot()).toEqual({});
    // Signing out leaves the topic and closes the connection.
    h.hub.setInbox(null);
    expect(s.closed).toBe(true);
  });

  it("a refused friends topic does not keep the projects from going live", async () => {
    const h = harness();
    h.hub.setTargets([{ projectId: P, selfId: ME, memberIds: [ME] }]);
    h.hub.setInbox(ME);
    const s = h.sockets[0]!;
    s.onopen?.();
    await h.flush();
    const inbox = s.joins().find((j) => j.topic === `realtime:${inboxTopic(ME)}`)!;
    (inbox as { answered?: boolean }).answered = true;
    s.serverSends({ topic: inbox.topic, event: "phx_reply", payload: { status: "error", response: { reason: "Unauthorized" } }, ref: inbox.ref, join_ref: inbox.join_ref });
    s.acceptJoins();
    expect(h.last()[P]!.connection).toBe("live");
  });
});

describe("checklist changes", () => {
  it("reads the checklist again on a checklist_changed broadcast and when the project channel is (re)joined", async () => {
    const changed: string[] = [];
    const h = harness();
    (h.hub as unknown as { deps: { onChecklist: (p: string) => void } }).deps.onChecklist = (p) => changed.push(p);
    h.hub.setTargets([{ projectId: P, selfId: ME, memberIds: [ME] }]);
    const s = h.sockets[0]!;
    s.onopen?.();
    await h.flush();
    s.acceptJoins();
    expect(changed).toEqual([P]);
    s.serverSends({ topic: `realtime:teams:${P}:briefs`, event: "broadcast", payload: { type: "broadcast", event: "checklist_changed", payload: { item_id: "x" } }, ref: null });
    expect(changed).toEqual([P, P]);
    // After a lost connection the rejoin reads it again, recovering missed changes.
    s.onclose?.();
    h.advance(1_000);
    const s2 = h.sockets.at(-1)!;
    s2.onopen?.();
    await h.flush();
    s2.acceptJoins();
    expect(changed).toEqual([P, P, P]);
  });
});

describe("friends' presence", () => {
  const BOB = "cccccccc-cccc-cccc-cccc-cccccccccccc";
  it("shows a friend online while one of their sessions is there, and goes offline when the last leaves", async () => {
    const friends: unknown[] = [];
    const h = harness();
    (h.hub as unknown as { deps: { onFriends: (f: unknown) => void } }).deps.onFriends = (f) => friends.push(f);
    h.hub.setFriends(ME, [ANN, BOB]);
    const s = h.sockets[0]!;
    s.onopen?.();
    await h.flush();
    const annTopic = `realtime:${friendPresenceTopic(ANN)}`;
    expect(s.joins().map((j) => j.topic).sort()).toEqual([friendPresenceTopic(ANN), friendPresenceTopic(BOB), friendPresenceTopic(ME)].map((t) => `realtime:${t}`).sort());
    s.acceptJoins({ [annTopic]: { k1: meta("a1"), k2: meta("a2") } });
    expect(h.hub.friendsSnapshot()).toMatchObject({ connection: "live", online: [ANN], statuses: { [ANN]: "online" }, problem: null });
    // My own presence is published on my topic only.
    expect(s.sent.some((m) => m.topic === `realtime:${friendPresenceTopic(ME)}` && m.event === "presence")).toBe(true);
    expect(s.sent.some((m) => m.topic === annTopic && m.event === "presence")).toBe(false);
    // One of Ann's two sessions leaves: still online. The last one leaves: offline.
    s.serverSends({ topic: annTopic, event: "presence_diff", payload: { joins: {}, leaves: { k1: meta("a1") } }, ref: null, join_ref: s.joinRefOf(friendPresenceTopic(ANN)) });
    expect(h.hub.friendsSnapshot().online).toEqual([ANN]);
    s.serverSends({ topic: annTopic, event: "presence_diff", payload: { joins: {}, leaves: { k2: meta("a2") } }, ref: null, join_ref: s.joinRefOf(friendPresenceTopic(ANN)) });
    expect(h.hub.friendsSnapshot().online).toEqual([]);
    expect(friends.at(-1)).toEqual({ connection: "live", online: [], statuses: {}, problem: null });
  });

  it("publishes my state (and only my state) on my topic, keeps it while the computer is idle elsewhere, and updates it", async () => {
    const h = harness();
    h.hub.setFriends(ME, [ANN]);
    const s = h.sockets[0]!;
    s.onopen?.();
    await h.flush();
    s.acceptJoins();
    const mine = `realtime:${friendPresenceTopic(ME)}`;
    const tracks = () => s.sent.filter((m) => m.topic === mine && m.event === "presence").map((m) => m.payload as { event: string; payload?: Record<string, unknown> });
    expect(tracks()).toEqual([{ type: "presence", event: "track", payload: { session: "session-me", state: "online", manual: false } }]);
    // The Team Bridge's computer-wide idle check does not take my friends status away.
    h.hub.setActive(false);
    expect(tracks()).toHaveLength(1);
    h.hub.setFriendStatus({ state: "idle", manual: false });
    h.hub.setFriendStatus({ state: "idle", manual: false });
    h.hub.setFriendStatus({ state: "away", manual: true });
    expect(tracks().map((t) => [t.event, t.payload?.state, t.payload?.manual])).toEqual([["track", "online", false], ["track", "idle", false], ["track", "away", true]]);
  });

  it("shows each friend as Online, Idle or Away from their most active session, and Offline when the last session expires", async () => {
    const BOB = "cccccccc-cccc-cccc-cccc-cccccccccccc";
    const h = harness();
    h.hub.setFriends(ME, [ANN, BOB]);
    const s = h.sockets[0]!;
    s.onopen?.();
    await h.flush();
    const annTopic = `realtime:${friendPresenceTopic(ANN)}`;
    const m = (ref: string, state: string, manual = false) => ({ metas: [{ phx_ref: ref, session: ref, state, manual }] });
    s.acceptJoins({ [annTopic]: { laptop: m("l1", "idle"), desktop: m("d1", "away") }, [`realtime:${friendPresenceTopic(BOB)}`]: { k: m("b1", "online", false) } });
    expect(h.hub.friendsSnapshot().statuses).toEqual({ [ANN]: "idle", [BOB]: "online" });
    // Ann becomes active on her laptop: Online. Then she sets herself Away by hand on the desktop: Away.
    s.serverSends({ topic: annTopic, event: "presence_diff", payload: { joins: { laptop: m("l2", "online") }, leaves: { laptop: m("l1", "idle") } }, ref: null, join_ref: s.joinRefOf(friendPresenceTopic(ANN)) });
    expect(h.hub.friendsSnapshot().statuses[ANN]).toBe("online");
    s.serverSends({ topic: annTopic, event: "presence_diff", payload: { joins: { desktop: m("d2", "away", true) }, leaves: { desktop: m("d1", "away") } }, ref: null, join_ref: s.joinRefOf(friendPresenceTopic(ANN)) });
    expect(h.hub.friendsSnapshot().statuses[ANN]).toBe("away");
    // Her sessions end (sign-out, app closed, or the server's heartbeat expiry after a crash or sleep): Offline.
    s.serverSends({ topic: annTopic, event: "presence_diff", payload: { joins: {}, leaves: { laptop: m("l2", "online"), desktop: m("d2", "away", true) } }, ref: null, join_ref: s.joinRefOf(friendPresenceTopic(ANN)) });
    expect(h.hub.friendsSnapshot().statuses).toEqual({ [BOB]: "online" });
  });

  it("says status is unavailable when the server refuses my topic or the connection stays down, and stops on sign-out", async () => {
    const h = harness();
    h.hub.setFriends(ME, [ANN]);
    const s = h.sockets[0]!;
    s.onopen?.();
    await h.flush();
    const mine = s.joins().find((j) => j.topic === `realtime:${friendPresenceTopic(ME)}`)!;
    (mine as { answered?: boolean }).answered = true;
    s.serverSends({ topic: mine.topic, event: "phx_reply", payload: { status: "error", response: { reason: "Unauthorized" } }, ref: mine.ref, join_ref: mine.join_ref });
    s.acceptJoins();
    expect(h.hub.friendsSnapshot().connection).toBe("unavailable");
    h.hub.setFriends(null);
    expect(h.hub.friendsSnapshot()).toEqual({ connection: "off", online: [], statuses: {}, problem: null });
    expect(s.closed).toBe(true);
  });

  it("reports a lost connection as unavailable after the grace period, and live again after reconnecting", async () => {
    const h = harness();
    h.hub.setFriends(ME, [ANN]);
    const s = h.sockets[0]!;
    s.onopen?.();
    await h.flush();
    s.acceptJoins({ [`realtime:${friendPresenceTopic(ANN)}`]: { k: meta("a") } });
    s.onclose?.();
    expect(h.hub.friendsSnapshot().connection).toBe("reconnecting");
    h.advance(UNAVAILABLE_AFTER_MS + 100);
    expect(h.hub.friendsSnapshot()).toMatchObject({ connection: "unavailable", online: [] });
    const s2 = h.sockets.at(-1)!;
    s2.onopen?.();
    await h.flush();
    s2.acceptJoins({ [`realtime:${friendPresenceTopic(ANN)}`]: { k: meta("a") } });
    expect(h.hub.friendsSnapshot()).toMatchObject({ connection: "live", online: [ANN], statuses: { [ANN]: "online" }, problem: null });
  });
});
