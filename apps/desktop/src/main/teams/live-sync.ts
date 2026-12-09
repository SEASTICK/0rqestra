// Live Sync: the app's connection to the 0rqestra Live Event Server (apps/live-server).
//
// One WebSocket per app session. It authenticates with the 0rqestra session (the token stays in the
// main process and is sent in the first frame, never in the URL), joins one channel per shared
// project the user belongs to, and carries small validated events between teammates in real time,
// without commits, pushes or pulls: the phase 1 test event, and in phase 2 agent status, activity and
// checklist changes (live-work.ts decides what is sent). After each join the server sends the
// project's current work state (onSnapshot).
//
// Recovery:
//   - Heartbeat: a ping every 15 s; no pong within 10 s means the connection is dead (also when the
//     network drops without closing the socket), and it is replaced.
//   - Reconnect with exponential backoff and jitter (1 s, 2 s, 4 s … up to 30 s), reset once the
//     server has accepted the session again. Every reconnect authenticates afresh, and every project
//     is joined again only through the server's membership check, so a project the user has lost
//     access to is not rejoined. Each project is joined once per connection; the old socket's events
//     are ignored, so there are never two subscriptions.
//   - Missed events: each project remembers the server's epoch and the last sequence number seen, and
//     sends them when it joins again. The server replays what it still holds; if it cannot (restarted,
//     or the gap is too old) it answers "resync" and onResync reloads the project's state from
//     Supabase, which remains the source of truth. Events are de-duplicated by id.
//
// When the server is not configured or cannot be reached, nothing else in the app changes: solo
// projects and Teams work exactly as before.

export interface LiveSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code?: number }) => void) | null;
  onerror: (() => void) | null;
}

export type LiveConnection = "off" | "connecting" | "live" | "reconnecting";
export type ProjectLive = "joining" | "live" | "forbidden" | "unavailable";

export interface LiveSyncState {
  connection: LiveConnection;
  projects: Record<string, ProjectLive>;
}

export interface ReceivedTestEvent {
  projectId: string;
  seq: number;
  kind: "live.test";
  id: string;
  message: string;
  senderId: string;
  sentAt: string;
}

// Phase 2 kinds. The payload is checked by the server; the receiver (live-work.ts) checks it again.
export type WorkKind = "agent.status" | "activity" | "checklist.changed";
export const WORK_KINDS: readonly WorkKind[] = ["agent.status", "activity", "checklist.changed"];
export interface ReceivedWorkEvent {
  projectId: string;
  seq: number;
  kind: WorkKind;
  id: string;
  payload: Record<string, unknown>;
  senderId: string;
  sentAt: string;
}
// Phase 8: a structured cross-team message, addressed to this person (multiplayer/bridge-live.ts checks it).
export interface ReceivedBridgeEvent {
  projectId: string;
  seq: number;
  kind: "bridge.message";
  id: string;
  payload: Record<string, unknown>;
  senderId: string;
  sentAt: string;
}
export type ReceivedEvent = ReceivedTestEvent | ReceivedWorkEvent | ReceivedBridgeEvent;

// The project's work state, sent by the server after every join.
export interface WorkSnapshot {
  projectId: string;
  agents: ReceivedWorkEvent[];
  activity: ReceivedWorkEvent[];
}

export interface LiveSyncOptions {
  url: string;
  createSocket: (url: string) => LiveSocket;
  getToken: () => Promise<string | null>;
  onEvent: (event: ReceivedEvent) => void;
  onResync?: (projectId: string) => void;
  onSnapshot?: (snapshot: WorkSnapshot) => void;
  // A project's channel was joined (again): first is false after a reconnect or a rejoin.
  onJoined?: (projectId: string, first: boolean) => void;
  onState?: (state: LiveSyncState) => void;
  newId?: () => string;
  random?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
  pingIntervalMs?: number;
  pongTimeoutMs?: number;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  publishTimeoutMs?: number;
  // Which environment's server this app may use (its flavor: "dev" or "commercial"). The server says its environment
  // in "ready"; a server of the other environment is left at once and not tried again. A server that names no
  // environment (one from before environments) is accepted only by Orqestra Dev, whose server it was.
  expectEnvironment?: "dev" | "commercial";
  // Called once when the server is refused for being the wrong environment (the client then stays off).
  onRefused?: (reason: string) => void;
}

export const MAX_TEST_MESSAGE_CHARS = 500;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SEEN_LIMIT = 1_000;

type Frame = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === "string" ? v : "");

export class LiveSyncClient {
  private wanted = new Set<string>();
  private projects = new Map<string, ProjectLive>();
  private cursors = new Map<string, { epoch: string; seq: number }>();
  private seen = new Set<string>();
  private socket: LiveSocket | null = null;
  private generation = 0;
  private token: string | null = null;
  private ready = false;
  // What the connected server accepts beyond protocol 1's first form ("ready" features): empty for older servers.
  private features = new Set<string>();
  private attempt = 0;
  private connection: LiveConnection = "off";
  private connecting = false;
  private reconnectTimer: unknown = null;
  private pingTimer: unknown = null;
  private pongTimer: unknown = null;
  private pending = new Map<string, { resolve: (v: { seq: number }) => void; reject: (e: Error) => void; timer: unknown }>();
  private stopped = false;
  private lastState = "";
  private joinedOnce = new Set<string>();
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (id: unknown) => void;

  constructor(private readonly opts: LiveSyncOptions) {
    this.setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = opts.clearTimer ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  }

  // The shared projects to be connected to (the user's projects, from Teams). An empty list closes
  // the connection.
  setProjects(ids: string[]): void {
    if (this.stopped) return;
    const next = new Set(ids.filter((id) => UUID.test(id)));
    for (const id of this.wanted) {
      if (next.has(id)) continue;
      if (this.ready) this.send({ type: "leave", projectId: id });
      this.projects.delete(id);
      this.cursors.delete(id);
      this.joinedOnce.delete(id);
    }
    const added = [...next].filter((id) => !this.wanted.has(id));
    this.wanted = next;
    if (next.size === 0) {
      this.disconnect();
      this.setConnection("off");
      return;
    }
    if (!this.socket) void this.connect();
    else if (this.ready) for (const id of added) this.join(id);
    this.emitState();
  }

  state(): LiveSyncState {
    const projects: Record<string, ProjectLive> = {};
    for (const id of this.wanted) projects[id] = this.projects.get(id) ?? "joining";
    return { connection: this.connection, projects };
  }

  // Sends one test event to everyone else in the project. Resolves with the server's sequence
  // number once the server has accepted it.
  publishTest(projectId: string, rawMessage: string): Promise<{ seq: number }> {
    const message = typeof rawMessage === "string" ? rawMessage.trim() : "";
    if (!message || [...message].length > MAX_TEST_MESSAGE_CHARS) return Promise.reject(new Error("invalid_message"));
    return this.publish(projectId, "live.test", { message });
  }

  // Whether the connected server accepts an optional addition (an older server lists none).
  supports(feature: string): boolean {
    return this.ready && this.features.has(feature);
  }

  // Whether events can be published to this project now.
  isLive(projectId: string): boolean {
    return this.ready && this.projects.get(projectId) === "live";
  }

  // Sends one event to everyone else in the project. id: a stable id, so a retry or a republish of
  // the same event is not delivered twice (the server acknowledges it again).
  publish(projectId: string, kind: "live.test" | WorkKind | "bridge.message", payload: Record<string, unknown>, stableId?: string): Promise<{ seq: number }> {
    if (!this.isLive(projectId)) return Promise.reject(new Error("not_connected"));
    const id = stableId && UUID.test(stableId) ? stableId : this.opts.newId ? this.opts.newId() : crypto.randomUUID();
    if (this.pending.has(id)) return Promise.reject(new Error("already_sending"));
    this.remember(id);
    return new Promise((resolve, reject) => {
      const timer = this.setTimer(() => {
        this.pending.delete(id);
        reject(new Error("timeout"));
      }, this.opts.publishTimeoutMs ?? 10_000);
      this.pending.set(id, { resolve, reject, timer });
      this.send({ type: "publish", projectId, event: { kind, id, payload } });
    });
  }

  stop(): void {
    this.stopped = true;
    this.disconnect();
    this.setConnection("off");
  }

  // Called when the computer wakes or the network comes back: try now instead of waiting.
  nudge(): void {
    if (this.stopped || this.socket || this.wanted.size === 0) return;
    if (this.reconnectTimer) this.clearTimer(this.reconnectTimer);
    this.reconnectTimer = null;
    this.attempt = 0;
    void this.connect();
  }

  // ---- connection -----------------------------------------------------------------------------

  private async connect(): Promise<void> {
    if (this.socket || this.connecting || this.stopped || this.wanted.size === 0) return;
    this.connecting = true;
    this.reconnectTimer = null;
    let token: string | null = null;
    try {
      token = await this.opts.getToken();
    } catch {
      token = null;
    }
    this.connecting = false;
    if (this.socket || this.stopped || this.wanted.size === 0) return;
    if (!token) return this.scheduleReconnect();
    const gen = ++this.generation;
    this.setConnection(this.attempt === 0 && this.connection === "off" ? "connecting" : "reconnecting");
    let socket: LiveSocket;
    try {
      socket = this.opts.createSocket(this.opts.url);
    } catch {
      return this.scheduleReconnect();
    }
    this.socket = socket;
    socket.onopen = () => {
      if (gen !== this.generation) return;
      this.token = token;
      this.send({ type: "auth", token });
    };
    socket.onmessage = (event) => {
      if (gen !== this.generation) return;
      let frame: unknown;
      try {
        frame = JSON.parse(typeof event.data === "string" ? event.data : String(event.data));
      } catch {
        return;
      }
      if (frame && typeof frame === "object") this.handle(frame as Frame);
    };
    socket.onclose = () => {
      if (gen === this.generation) this.dropped();
    };
    socket.onerror = () => undefined;
  }

  private dropped(): void {
    const socket = this.socket;
    this.socket = null;
    this.generation += 1;
    this.ready = false;
    this.stopHeartbeat();
    try {
      socket?.close();
    } catch {
      /* already closed */
    }
    for (const id of this.wanted) if (this.projects.get(id) !== "forbidden") this.projects.set(id, "joining");
    this.failPending("disconnected");
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.wanted.size === 0) {
      this.setConnection("off");
      return;
    }
    this.setConnection("reconnecting");
    if (this.reconnectTimer) return;
    const base = this.opts.backoffBaseMs ?? 1_000;
    const max = this.opts.backoffMaxMs ?? 30_000;
    const delay = Math.min(max, base * 2 ** this.attempt);
    const random = this.opts.random ?? Math.random;
    this.attempt = Math.min(this.attempt + 1, 30);
    this.reconnectTimer = this.setTimer(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, Math.round(delay * (0.5 + random() * 0.5)));
  }

  private disconnect(): void {
    if (this.reconnectTimer) this.clearTimer(this.reconnectTimer);
    this.reconnectTimer = null;
    this.stopHeartbeat();
    const socket = this.socket;
    this.socket = null;
    this.generation += 1;
    this.ready = false;
    this.attempt = 0;
    try {
      socket?.close(1000, "client_closed");
    } catch {
      /* already closed */
    }
    this.failPending("disconnected");
  }

  private send(frame: Frame): void {
    try {
      this.socket?.send(JSON.stringify(frame));
    } catch {
      /* the close handler reconnects */
    }
  }

  private join(projectId: string): void {
    this.projects.set(projectId, "joining");
    const since = this.cursors.get(projectId);
    this.send({ type: "join", projectId, ...(since ? { since } : {}) });
  }

  // ---- heartbeat ------------------------------------------------------------------------------

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.pingTimer = this.setTimer(() => void this.tick(), this.opts.pingIntervalMs ?? 15_000);
  }

  private stopHeartbeat(): void {
    if (this.pingTimer) this.clearTimer(this.pingTimer);
    if (this.pongTimer) this.clearTimer(this.pongTimer);
    this.pingTimer = null;
    this.pongTimer = null;
  }

  private async tick(): Promise<void> {
    this.pingTimer = null;
    if (!this.ready) return;
    const gen = this.generation;
    this.send({ type: "ping" });
    if (!this.pongTimer) {
      this.pongTimer = this.setTimer(() => {
        this.pongTimer = null;
        // No answer: the connection is dead even if the socket has not noticed.
        if (gen === this.generation) this.dropped();
      }, this.opts.pongTimeoutMs ?? 10_000);
    }
    // A renewed session token is handed to the server before the old one expires.
    try {
      const token = await this.opts.getToken();
      if (gen === this.generation && this.ready && token && token !== this.token) {
        this.token = token;
        this.send({ type: "auth", token });
      }
    } catch {
      /* try again on the next tick */
    }
    // Projects whose access check could not be made are tried again.
    if (gen === this.generation && this.ready) for (const id of this.wanted) if (this.projects.get(id) === "unavailable") this.join(id);
    if (gen === this.generation && this.ready) this.pingTimer = this.setTimer(() => void this.tick(), this.opts.pingIntervalMs ?? 15_000);
  }

  // ---- frames ---------------------------------------------------------------------------------

  private handle(frame: Frame): void {
    const projectId = str(frame.projectId);
    switch (frame.type) {
      case "ready": {
        const expected = this.opts.expectEnvironment;
        const said = typeof frame.environment === "string" ? frame.environment : null;
        if (expected && (said ? said !== expected : expected !== "dev")) {
          this.stop();
          this.opts.onRefused?.(`The Live Sync server is for ${said ?? "an unknown environment"}, not ${expected}.`);
          break;
        }
        this.ready = true;
        this.features = new Set(Array.isArray(frame.features) ? frame.features.filter((f): f is string => typeof f === "string").slice(0, 50) : []);
        this.attempt = 0;
        this.setConnection("live");
        this.startHeartbeat();
        for (const id of this.wanted) this.join(id);
        break;
      }
      case "joined": {
        if (!this.wanted.has(projectId)) {
          this.send({ type: "leave", projectId });
          break;
        }
        this.projects.set(projectId, "live");
        const previous = this.cursors.get(projectId);
        const replayed = typeof frame.replayed === "number" ? frame.replayed : 0;
        const seq = typeof frame.seq === "number" ? frame.seq : 0;
        // With a replay the events that follow move the cursor forward.
        this.cursors.set(projectId, { epoch: str(frame.epoch), seq: replayed > 0 && previous ? previous.seq : seq });
        const first = !this.joinedOnce.has(projectId);
        this.joinedOnce.add(projectId);
        this.emitState();
        this.opts.onJoined?.(projectId, first);
        break;
      }
      case "state":
        this.snapshot(projectId, frame);
        break;
      case "event":
        this.received(projectId, frame);
        break;
      case "resync":
        if (this.wanted.has(projectId)) this.opts.onResync?.(projectId);
        break;
      case "ack": {
        const p = this.pending.get(str(frame.ref));
        if (!p) break;
        this.pending.delete(str(frame.ref));
        this.clearTimer(p.timer);
        p.resolve({ seq: typeof frame.seq === "number" ? frame.seq : 0 });
        break;
      }
      case "revoked":
        if (this.wanted.has(projectId)) this.projects.set(projectId, "forbidden");
        this.cursors.delete(projectId);
        break;
      case "error": {
        const code = str(frame.code) || "error";
        const p = this.pending.get(str(frame.ref));
        if (p) {
          this.pending.delete(str(frame.ref));
          this.clearTimer(p.timer);
          p.reject(new Error(code));
        }
        if (projectId && this.wanted.has(projectId) && !frame.ref) {
          if (code === "forbidden") this.projects.set(projectId, "forbidden");
          else if (code === "auth_unavailable") this.projects.set(projectId, "unavailable");
        }
        break;
      }
      case "pong":
        if (this.pongTimer) this.clearTimer(this.pongTimer);
        this.pongTimer = null;
        break;
    }
    this.emitState();
  }

  private received(projectId: string, frame: Frame): void {
    if (!this.wanted.has(projectId) || this.projects.get(projectId) !== "live") return;
    const seq = typeof frame.seq === "number" ? frame.seq : 0;
    const cursor = this.cursors.get(projectId);
    if (cursor && seq > cursor.seq) cursor.seq = seq;
    const event = this.parse(projectId, seq, frame.event);
    if (!event || this.seen.has(event.id)) return;
    this.remember(event.id);
    this.opts.onEvent(event);
  }

  private parse(projectId: string, seq: number, raw: unknown): ReceivedEvent | null {
    const e = (raw && typeof raw === "object" ? raw : {}) as Frame;
    const payload = (e.payload && typeof e.payload === "object" && !Array.isArray(e.payload) ? e.payload : {}) as Frame;
    const sender = (e.sender && typeof e.sender === "object" ? e.sender : {}) as Frame;
    const id = str(e.id);
    if (!UUID.test(id)) return null;
    const base = { projectId, seq, id, senderId: str(sender.userId), sentAt: str(e.sentAt) };
    if (e.kind === "live.test") {
      const message = str(payload.message);
      return message ? { ...base, kind: "live.test", message: message.slice(0, MAX_TEST_MESSAGE_CHARS) } : null;
    }
    if ((WORK_KINDS as readonly unknown[]).includes(e.kind)) return { ...base, kind: e.kind as WorkKind, payload };
    if (e.kind === "bridge.message") return { ...base, kind: "bridge.message", payload };
    return null;
  }

  // The work state after a join. Not de-duplicated against seen events: it is the current state,
  // which the receiver orders by rev and de-duplicates by id itself.
  private snapshot(projectId: string, frame: Frame): void {
    if (!this.wanted.has(projectId) || this.projects.get(projectId) !== "live") return;
    const list = (v: unknown) => (Array.isArray(v) ? v.slice(0, 500) : []).map((raw) => this.parse(projectId, 0, raw)).filter((e): e is ReceivedWorkEvent => !!e && e.kind !== "live.test" && e.kind !== "bridge.message");
    this.opts.onSnapshot?.({ projectId, agents: list(frame.agents), activity: list(frame.activity) });
  }

  private remember(id: string): void {
    this.seen.add(id);
    if (this.seen.size > SEEN_LIMIT) this.seen.delete(this.seen.values().next().value as string);
  }

  private failPending(reason: string): void {
    for (const [id, p] of this.pending) {
      this.clearTimer(p.timer);
      p.reject(new Error(reason));
      this.pending.delete(id);
    }
  }

  private setConnection(next: LiveConnection): void {
    this.connection = next;
    this.emitState();
  }

  private emitState(): void {
    const state = this.state();
    const key = JSON.stringify(state);
    if (key === this.lastState) return;
    this.lastState = key;
    this.opts.onState?.(state);
  }
}
