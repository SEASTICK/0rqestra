import crypto from "node:crypto";
import http from "node:http";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import { silentLogger, type Logger } from "./log.js";
import type { LiveEnvironment } from "./config.js";
import { CLOSE, FEATURES, LIVE_PATH, MAX_FRAME_BYTES, PROTOCOL_VERSION, canPublish, parseClientMessage, visibleTo, type ClientMessage, type LiveEvent, type Role } from "./protocol.js";
import { ReplayBuffer } from "./replay.js";
import { AuthError, type Verifier } from "./supabase-auth.js";

// The Live Event Server (Live Sync phases 1 and 2). One WebSocket per app session; after
// authenticating, the app joins a channel per shared project. Every join and every event is checked
// against the project's membership in Supabase, with the user's own token, so access that is revoked
// stops both publishing and receiving. State is in memory only: one instance, no Redis (see README).
//
// Phase 2: besides the replay history, each project keeps the latest agent.status per task and the
// recent activity events ("work state"), sent to a client right after it joins. A client that comes
// back after the replay window, or after a server restart once the teammates' apps have published
// again, still sees the current work.

export interface LiveServerOptions {
  verifier: Verifier;
  // Which app's server this is (config.ts). Sent in "ready" and /healthz, so an app can refuse the other
  // environment's server. Default: dev.
  environment?: LiveEnvironment;
  port?: number;
  host?: string;
  logger?: Logger;
  now?: () => number;
  // The first frame must authenticate within this time.
  authTimeoutMs?: number;
  // Protocol-level ping; a connection that has not answered by the next round is closed.
  heartbeatIntervalMs?: number;
  // How long a membership answer may be reused. 0 (the default) asks Supabase for every join, every
  // published event and every delivery.
  accessTtlMs?: number;
  // Re-verifies every session and membership on this interval, so a sign-out or removal also ends
  // quiet subscriptions.
  revalidateIntervalMs?: number;
  // How long a session check with Supabase Auth is reused before publishing or delivering. A token
  // can still pass the Data API after its session was signed out (until it expires), so the session
  // itself is re-checked: a sign-out stops an active connection within this time.
  sessionTtlMs?: number;
  replayLimit?: number;
  replayMaxAgeMs?: number;
  // Work state (phase 2): finished tasks are kept this long, any task at most workMaxAgeMs.
  workFinishedMs?: number;
  workMaxAgeMs?: number;
  rateLimit?: { events: number; windowMs: number };
  maxProjectsPerConnection?: number;
  maxConnections?: number;
}

export interface LiveServerStats {
  connections: number;
  authenticated: number;
  // Per project: how many connections are subscribed.
  subscriptions: Record<string, number>;
  // Per connection: the user and the projects it is subscribed to.
  perConnection: { userId: string | null; projects: string[] }[];
}

export interface LiveServer {
  port: number;
  epoch: string;
  stats(): LiveServerStats;
  close(): Promise<void>;
}

interface Conn {
  id: string;
  ws: WebSocket;
  userId: string | null;
  token: string | null;
  expiryTimer: NodeJS.Timeout | null;
  authTimer: NodeJS.Timeout | null;
  projects: Set<string>;
  roles: Map<string, { role: Role | null; at: number }>;
  verifiedAt: number;
  verifying: Promise<void> | null;
  alive: boolean;
  publishes: number[];
  errors: number;
  closed: boolean;
  queue: Promise<void>;
}

type StoredEvent = LiveEvent & { sender: { userId: string }; sentAt: string };

// The latest status per (sender, run, task), and the recent activity, of one project.
interface WorkState {
  agents: Map<string, { event: StoredEvent; at: number }>;
  activity: { event: StoredEvent; at: number }[];
}
const MAX_WORK_AGENTS = 300;
const MAX_WORK_ACTIVITY = 50;
const FINISHED: ReadonlySet<string> = new Set(["done", "unverified", "failed", "blocked", "stopped"]);

const MAX_TIMER_MS = 2_147_000_000;

export async function startLiveServer(opts: LiveServerOptions): Promise<LiveServer> {
  const log = opts.logger ?? silentLogger;
  const environment: LiveEnvironment = opts.environment ?? "dev";
  const now = opts.now ?? Date.now;
  const authTimeoutMs = opts.authTimeoutMs ?? 10_000;
  const heartbeatIntervalMs = opts.heartbeatIntervalMs ?? 15_000;
  const accessTtlMs = opts.accessTtlMs ?? 0;
  const revalidateIntervalMs = opts.revalidateIntervalMs ?? 15_000;
  const sessionTtlMs = opts.sessionTtlMs ?? 10_000;
  const rate = opts.rateLimit ?? { events: 40, windowMs: 10_000 };
  const workFinishedMs = opts.workFinishedMs ?? 30 * 60_000;
  const workMaxAgeMs = opts.workMaxAgeMs ?? 12 * 3600_000;
  const work = new Map<string, WorkState>();
  const maxProjects = opts.maxProjectsPerConnection ?? 50;
  const maxConnections = opts.maxConnections ?? 1_000;
  const epoch = crypto.randomUUID();
  const buffer = new ReplayBuffer<StoredEvent>(opts.replayLimit ?? 200, opts.replayMaxAgeMs ?? 10 * 60_000, now);
  const conns = new Set<Conn>();
  const channels = new Map<string, Set<Conn>>();
  const projectQueues = new Map<string, Promise<void>>();

  const send = (conn: Conn, frame: Record<string, unknown>) => {
    if (!conn.closed && conn.ws.readyState === WebSocket.OPEN) conn.ws.send(JSON.stringify(frame));
  };
  const error = (conn: Conn, code: string, message: string, extra: Record<string, unknown> = {}) => send(conn, { type: "error", code, message, ...extra });

  const close = (conn: Conn, code: number, reason: string) => {
    if (conn.closed) return;
    send(conn, { type: "error", code: reason, message: reason.replace(/_/g, " ") });
    log("info", "connection closed by server", { conn: conn.id, user: conn.userId, code, reason });
    cleanup(conn);
    conn.ws.close(code, reason);
  };

  const cleanup = (conn: Conn) => {
    conn.closed = true;
    if (conn.expiryTimer) clearTimeout(conn.expiryTimer);
    if (conn.authTimer) clearTimeout(conn.authTimer);
    for (const projectId of conn.projects) unsubscribe(conn, projectId);
    conns.delete(conn);
  };

  const unsubscribe = (conn: Conn, projectId: string) => {
    conn.projects.delete(projectId);
    conn.roles.delete(projectId);
    const set = channels.get(projectId);
    if (!set) return;
    set.delete(conn);
    if (set.size === 0) channels.delete(projectId);
  };

  const evict = (conn: Conn, projectId: string) => {
    if (!conn.projects.has(projectId)) return;
    unsubscribe(conn, projectId);
    send(conn, { type: "revoked", projectId });
    log("info", "access revoked: left channel", { conn: conn.id, user: conn.userId, project: projectId });
  };

  // A refused or expired session closes the connection; Supabase being unreachable is reported to the
  // caller, which fails closed (nothing is published or delivered).
  const sessionFailed = (conn: Conn, err: unknown): "closed" | "unavailable" => {
    if (err instanceof AuthError && err.code === "session_expired") {
      close(conn, CLOSE.sessionExpired, "session_expired");
      return "closed";
    }
    if (err instanceof AuthError && err.code === "invalid_session") {
      close(conn, CLOSE.invalidSession, "invalid_session");
      return "closed";
    }
    log("warn", "access check unavailable", { conn: conn.id, error: err instanceof Error ? err.message : "unknown" });
    return "unavailable";
  };

  const roleFor = async (conn: Conn, projectId: string, fresh: boolean): Promise<Role | null> => {
    const cached = conn.roles.get(projectId);
    if (!fresh && cached && now() - cached.at < accessTtlMs) return cached.role;
    const role = await opts.verifier.projectRole(conn.token!, conn.userId!, projectId);
    if (!conn.closed) conn.roles.set(projectId, { role, at: now() });
    return role;
  };

  // Re-checks the session with Supabase Auth when the last check is older than sessionTtlMs (one
  // check at a time per connection). Throws AuthError like verify().
  const sessionFor = async (conn: Conn): Promise<void> => {
    if (now() - conn.verifiedAt < sessionTtlMs && conn.verifiedAt > 0) return;
    if (!conn.verifying) {
      const token = conn.token!;
      conn.verifying = opts.verifier
        .verify(token)
        .then(() => {
          if (conn.token === token) conn.verifiedAt = now();
        })
        .finally(() => {
          conn.verifying = null;
        });
    }
    await conn.verifying;
  };

  // Work on one project's channel runs in order, so events are delivered in sequence and a join's
  // replay never interleaves with a live event.
  const onProject = (projectId: string, task: () => Promise<void>): Promise<void> => {
    const previous = projectQueues.get(projectId) ?? Promise.resolve();
    const next = previous.then(task, task);
    const settled = next.catch(() => undefined);
    projectQueues.set(projectId, settled);
    void settled.then(() => {
      if (projectQueues.get(projectId) === settled) projectQueues.delete(projectId);
    });
    return next;
  };

  const eventFrame = (projectId: string, stored: { seq: number; event: StoredEvent }) => ({ type: "event", projectId, seq: stored.seq, event: stored.event });

  const pruneWork = (projectId: string) => {
    const w = work.get(projectId);
    if (!w) return;
    const t = now();
    for (const [key, a] of w.agents) {
      const status = a.event.kind === "agent.status" ? a.event.payload.status : "done";
      if (t - a.at > workMaxAgeMs || (FINISHED.has(status) && t - a.at > workFinishedMs)) w.agents.delete(key);
    }
    while (w.agents.size > MAX_WORK_AGENTS) w.agents.delete(w.agents.keys().next().value as string);
    w.activity = w.activity.filter((a) => t - a.at <= workMaxAgeMs).slice(-MAX_WORK_ACTIVITY);
    if (w.agents.size === 0 && w.activity.length === 0) work.delete(projectId);
  };

  // Keeps an accepted event in the project's work state. An older agent.status (lower rev) than the
  // one kept for the same task is not kept, so a late delivery never replaces newer status.
  const remember = (projectId: string, event: StoredEvent) => {
    if (event.kind !== "agent.status" && event.kind !== "activity") return;
    let w = work.get(projectId);
    if (!w) work.set(projectId, (w = { agents: new Map(), activity: [] }));
    if (event.kind === "agent.status") {
      const key = `${event.sender.userId}:${event.payload.runId}:${event.payload.taskId}`;
      const kept = w.agents.get(key)?.event;
      if (kept?.kind === "agent.status" && kept.payload.rev >= event.payload.rev) return;
      w.agents.delete(key);
      w.agents.set(key, { event, at: now() });
    } else {
      w.activity.push({ event, at: now() });
    }
    pruneWork(projectId);
  };

  const stateFrame = (projectId: string) => {
    pruneWork(projectId);
    const w = work.get(projectId);
    return { type: "state", projectId, agents: w ? [...w.agents.values()].map((a) => a.event) : [], activity: w ? w.activity.map((a) => a.event) : [] };
  };

  const deliver = async (projectId: string, stored: { seq: number; event: StoredEvent }, sender: Conn) => {
    const recipients = [...(channels.get(projectId) ?? [])].filter((c) => c !== sender && !c.closed && c.userId !== null && visibleTo(stored.event, c.userId));
    await Promise.all(
      recipients.map(async (c) => {
        try {
          await sessionFor(c);
          const role = await roleFor(c, projectId, false);
          if (!role) return evict(c, projectId);
          if (c.projects.has(projectId)) send(c, eventFrame(projectId, stored));
        } catch (err) {
          // Not delivered: the client reloads the project's state.
          if (sessionFailed(c, err) === "unavailable") send(c, { type: "resync", projectId });
        }
      }),
    );
  };

  const authenticate = async (conn: Conn, token: string) => {
    let session;
    try {
      session = await opts.verifier.verify(token);
    } catch (err) {
      if (sessionFailed(conn, err) === "unavailable") close(conn, CLOSE.authUnavailable, "auth_unavailable");
      return;
    }
    if (conn.closed) return;
    if (conn.userId && conn.userId !== session.userId) return close(conn, CLOSE.identityChanged, "identity_changed");
    const first = conn.userId === null;
    conn.userId = session.userId;
    conn.token = token;
    conn.roles.clear();
    conn.verifiedAt = now();
    if (conn.authTimer) clearTimeout(conn.authTimer);
    conn.authTimer = null;
    if (conn.expiryTimer) clearTimeout(conn.expiryTimer);
    conn.expiryTimer = setTimeout(() => close(conn, CLOSE.sessionExpired, "session_expired"), Math.min(Math.max(0, session.expiresAt - now()), MAX_TIMER_MS));
    if (first) log("info", "authenticated", { conn: conn.id, user: session.userId });
    send(conn, { type: "ready", protocol: PROTOCOL_VERSION, environment, userId: session.userId, epoch, expiresAt: session.expiresAt, features: [...FEATURES] });
  };

  const join = async (conn: Conn, projectId: string, since: { epoch: string; seq: number } | undefined) => {
    if (!conn.projects.has(projectId) && conn.projects.size >= maxProjects) return error(conn, "too_many_projects", "Too many projects on one connection.", { projectId });
    let role: Role | null;
    try {
      role = await roleFor(conn, projectId, true);
    } catch (err) {
      if (sessionFailed(conn, err) === "unavailable") error(conn, "auth_unavailable", "Access could not be checked. Try again.", { projectId });
      return;
    }
    if (conn.closed) return;
    if (!role) {
      unsubscribe(conn, projectId);
      log("info", "join refused", { conn: conn.id, user: conn.userId, project: projectId });
      return error(conn, "forbidden", "You are not a member of this project.", { projectId });
    }
    await onProject(projectId, async () => {
      if (conn.closed) return;
      // Joining twice keeps one subscription.
      conn.projects.add(projectId);
      let set = channels.get(projectId);
      if (!set) channels.set(projectId, (set = new Set()));
      set.add(conn);
      const result = since ? (since.epoch === epoch ? buffer.since(projectId, since.seq) : { kind: "resync" as const }) : { kind: "replay" as const, events: [] };
      // Phase 8: an addressed bridge message is replayed only to its addressees.
      const replay = result.kind === "replay" ? result.events.filter((e) => visibleTo(e.event, conn.userId!)) : [];
      send(conn, { type: "joined", projectId, role, epoch, seq: buffer.currentSeq(projectId), replayed: replay.length });
      if (result.kind === "replay") for (const s of replay) send(conn, eventFrame(projectId, s));
      else send(conn, { type: "resync", projectId });
      // The current work in the project, after the replay (phase 2). Delivered only after the
      // membership check above, like any event.
      send(conn, stateFrame(projectId));
    });
  };

  const publish = async (conn: Conn, projectId: string, event: LiveEvent) => {
    const ref = event.id;
    if (!conn.projects.has(projectId)) return error(conn, "not_joined", "Join the project before publishing.", { ref, projectId });
    const t = now();
    conn.publishes = conn.publishes.filter((p) => t - p < rate.windowMs);
    if (conn.publishes.length >= rate.events) return error(conn, "rate_limited", "Too many events. Slow down.", { ref, projectId });
    conn.publishes.push(t);
    let role: Role | null;
    try {
      await sessionFor(conn);
      role = await roleFor(conn, projectId, false);
    } catch (err) {
      if (sessionFailed(conn, err) === "unavailable") error(conn, "auth_unavailable", "Access could not be checked. Try again.", { ref, projectId });
      return;
    }
    if (conn.closed) return;
    if (!role) {
      evict(conn, projectId);
      return error(conn, "forbidden", "You are no longer a member of this project.", { ref, projectId });
    }
    if (!canPublish(role, event.kind, event.kind === "bridge.message" ? event.payload.type : undefined)) return error(conn, "forbidden", "Your access to this project is read-only.", { ref, projectId });
    // Phase 8: a bridge message goes to other members only, never back to the sender.
    if (event.kind === "bridge.message" && event.payload.to.includes(conn.userId!)) {
      log("warn", "bridge message refused", { conn: conn.id, user: conn.userId, project: projectId, reason: "addressed to sender" });
      return error(conn, "invalid_event", "A bridge message must be addressed to other members.", { ref, projectId });
    }
    await onProject(projectId, async () => {
      if (conn.closed) return;
      // A retried event (same id) is acknowledged again but not sent twice.
      const existing = buffer.findById(projectId, ref);
      if (existing) return send(conn, { type: "ack", ref, projectId, seq: existing.seq });
      const stored = buffer.append(projectId, { ...event, sender: { userId: conn.userId! }, sentAt: new Date(now()).toISOString() });
      remember(projectId, stored.event);
      send(conn, { type: "ack", ref, projectId, seq: stored.seq });
      await deliver(projectId, stored, conn);
    });
  };

  const handle = async (conn: Conn, message: ClientMessage) => {
    if (conn.closed) return;
    if (message.type === "auth") return authenticate(conn, message.token);
    if (!conn.userId) return error(conn, "not_authenticated", "Send auth first.");
    switch (message.type) {
      case "join":
        return join(conn, message.projectId, message.since);
      case "leave":
        unsubscribe(conn, message.projectId);
        return send(conn, { type: "left", projectId: message.projectId });
      case "publish":
        return publish(conn, message.projectId, message.event);
    }
  };

  const httpServer = http.createServer((req, res) => {
    if (req.method === "GET" && (req.url === "/healthz" || req.url === "/")) {
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ ok: true, service: "0rqestra-live", environment, protocol: PROTOCOL_VERSION, features: [...FEATURES] }));
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: false }));
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES });

  httpServer.on("upgrade", (req, socket, head) => {
    const path = (req.url ?? "").split("?")[0];
    if (path !== LIVE_PATH) {
      socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      return;
    }
    if (conns.size >= maxConnections) {
      socket.end("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws));
  });

  wss.on("connection", (ws: WebSocket) => {
    const conn: Conn = {
      id: crypto.randomUUID().slice(0, 8),
      ws,
      userId: null,
      token: null,
      expiryTimer: null,
      authTimer: null,
      projects: new Set(),
      roles: new Map(),
      verifiedAt: 0,
      verifying: null,
      alive: true,
      publishes: [],
      errors: 0,
      closed: false,
      queue: Promise.resolve(),
    };
    conns.add(conn);
    conn.authTimer = setTimeout(() => close(conn, CLOSE.authTimeout, "auth_timeout"), authTimeoutMs);
    log("info", "connection opened", { conn: conn.id });
    ws.on("pong", () => (conn.alive = true));
    ws.on("message", (data: RawData, isBinary: boolean) => {
      conn.alive = true;
      if (isBinary) return error(conn, "invalid_message", "Binary frames are not accepted.");
      const parsed = parseClientMessage(data.toString());
      if (!parsed.ok) {
        conn.errors += 1;
        if (conn.errors > 20) return close(conn, CLOSE.tooManyErrors, "too_many_errors");
        return error(conn, "invalid_message", parsed.reason, parsed.ref ? { ref: parsed.ref } : {});
      }
      const message = parsed.message;
      // Heartbeats are answered at once, never queued behind slower work.
      if (message.type === "ping") return send(conn, { type: "pong" });
      conn.queue = conn.queue.then(() => handle(conn, message)).catch((err: unknown) => log("error", "message handling failed", { conn: conn.id, error: err instanceof Error ? err.message : "unknown" }));
    });
    ws.on("close", () => {
      if (!conn.closed) log("info", "connection closed", { conn: conn.id, user: conn.userId });
      cleanup(conn);
    });
    ws.on("error", () => undefined);
  });

  const heartbeat = setInterval(() => {
    for (const conn of conns) {
      if (!conn.alive) {
        log("info", "heartbeat missed: connection dropped", { conn: conn.id, user: conn.userId });
        cleanup(conn);
        conn.ws.terminate();
        continue;
      }
      conn.alive = false;
      try {
        conn.ws.ping();
      } catch {
        /* closed in the meantime */
      }
    }
  }, heartbeatIntervalMs);

  const revalidate = setInterval(() => {
    for (const conn of conns) {
      if (!conn.userId || !conn.token) continue;
      conn.queue = conn.queue
        .then(async () => {
          if (conn.closed || !conn.token) return;
          try {
            await opts.verifier.verify(conn.token);
            conn.verifiedAt = now();
          } catch (err) {
            sessionFailed(conn, err);
            return;
          }
          for (const projectId of [...conn.projects]) {
            try {
              if (!(await roleFor(conn, projectId, true))) evict(conn, projectId);
            } catch (err) {
              if (sessionFailed(conn, err) === "closed") return;
            }
          }
        })
        .catch(() => undefined);
    }
  }, revalidateIntervalMs);

  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(opts.port ?? 0, opts.host ?? "0.0.0.0", () => resolve());
  });
  const address = httpServer.address();
  const port = typeof address === "object" && address ? address.port : 0;
  log("info", "live server listening", { port, epoch });

  return {
    port,
    epoch,
    stats() {
      const subscriptions: Record<string, number> = {};
      for (const [projectId, set] of channels) subscriptions[projectId] = set.size;
      return {
        connections: conns.size,
        authenticated: [...conns].filter((c) => c.userId).length,
        subscriptions,
        perConnection: [...conns].map((c) => ({ userId: c.userId, projects: [...c.projects] })),
      };
    },
    async close() {
      clearInterval(heartbeat);
      clearInterval(revalidate);
      for (const conn of [...conns]) {
        cleanup(conn);
        conn.ws.close(1001, "server_shutdown");
      }
      wss.close();
      await new Promise<void>((resolve) => {
        httpServer.close(() => resolve());
        httpServer.closeAllConnections();
      });
    },
  };
}
