// The Hosting Gateway: the only way to a hosted project. The reverse proxy sends every hosted name here; the gateway finds the
// project, decides whether this person may open it, and only then passes the request on, to the project's container or to its
// folder of files. A project that nobody has been let into is never reachable just because it is running.
//
// Who is asking is proven in one of two ways, then kept in a cookie for this one name (no Domain, so it is never sent to another
// project):
//   - a grant from Orqestra's backend (it checked the signed-in person), as /__orq/enter?g=<expires>.<user>.<mac>
//   - a link the owner made, as /__orq/link?k=<secret>; only the secret's hash is ever looked up
// A project's members need neither: their app comes through the relay in the Live server, which has checked who they are (members.ts, `member`
// below). The same decision is asked for them.
// The decision itself comes from the database (`check`: hosting_check). It is asked again every few seconds, so a revoked link or
// a removed member is shut out within that time, and their open live connections (WebSocket) are closed.
// The project's own cookies, sign-in and sessions pass through untouched; ours is taken out, and a project can never set a cookie
// for a wider domain (siblings share the parent domain).

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import type { Duplex } from "node:stream";
import { refuse as tellMember } from "../../../desktop/src/main/hosting/door";
import { contentType, MAX_PREVIEW_BYTES } from "../../../desktop/src/main/preview/products";
import { safeRelativePath } from "../../../desktop/src/main/team/plan";
import { inside } from "../../../desktop/src/main/team/workspace";
import { RateLimiter } from "./rate-limit";
import type { Route } from "./routing";

export interface AccessDecision {
  allow: boolean;
  epoch: number;
  reason: string;
}
export type AccessCheck = (q: { owner: string; project: string; user: string | null; linkHash: Buffer | null }) => Promise<AccessDecision>;

export interface GatewayEvent {
  at: number;
  host: string;
  type: "entered" | "link_used" | "denied" | "rate_limited" | "closed";
  detail: string;
}

export interface GatewayOptions {
  // Where each hosted name goes now (routing.ts routeTable); asked on every request, so it follows the controller.
  routes: () => Map<string, Route>;
  ownerOf: (project: string) => string | null;
  // The route's name for a project, from its owner and its own id; null for one this worker does not have. Needed for `member`.
  keyFor?: (owner: string, project: string) => string | null;
  check: AccessCheck;
  // The key the backend signs grants with, and cookies are signed with here. Never in git.
  secret: string;
  now?: () => number;
  // How long a decision is trusted before the database is asked again.
  cacheMs?: number;
  // Requests per client address per host in `windowMs`, and live connections at once per host.
  maxRequests?: number;
  windowMs?: number;
  maxSockets?: number;
  onEvent?: (e: GatewayEvent) => void;
  // Called for every request that is let through, with the project (the controller uses it to see that a project is in use).
  onUse?: (project: string) => void;
  // Starts a project that was paused for being idle. Asked only for someone who was let in.
  wake?: (project: string) => Promise<boolean>;
}

const USER = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const COOKIE = "orq_host";
const sign = (secret: string, text: string) => createHmac("sha256", secret).update(text).digest("hex");
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

// A grant to enter `host` as `userId` until `expiresAt` (ms). Made by the backend after it checked the person.
export function hostingGrant(secret: string, host: string, userId: string, expiresAt: number): string {
  return `${expiresAt}.${userId}.${sign(secret, `hgrant|${host}|${userId}|${expiresAt}`)}`;
}

// The same cookie text minus ours, so the project sees only its own cookies.
export function withoutOurCookie(header: string | undefined): string | undefined {
  const rest = (header ?? "").split(/;\s*/).filter((c) => c && !c.startsWith(`${COOKIE}=`));
  return rest.length ? rest.join("; ") : undefined;
}

// A project's Set-Cookie with the Domain attribute removed (the cookie then belongs to this name alone), and refused outright when
// it tries to set ours.
export function safeSetCookie(values: string[] | undefined): string[] {
  return (values ?? [])
    .filter((v) => !v.trimStart().startsWith(`${COOKIE}=`))
    .map((v) => v.split(";").filter((part, i) => i === 0 || !/^\s*domain\s*=/i.test(part)).join(";"));
}

const DROP = new Set(["connection", "keep-alive", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "forwarded"]);

interface Who {
  user: string | null;
  linkHash: string | null;
}
// Which project a request is for (`route` undefined: none here), who asks, and what their rate is counted on.
interface Asked {
  host: string;
  route: Route | undefined;
  who: Who;
  from: string;
  member: boolean;
}

export class HostingGateway {
  private server: http.Server | null = null;
  private readonly decisions = new Map<string, { at: number; d: AccessDecision }>();
  private readonly sockets = new Map<Duplex, { host: string; who: Who; epoch: number }>();
  // Responses the project is still sending. One may go on for hours (a list of events), so access is looked at again for these too.
  private readonly streams = new Map<http.ServerResponse, { host: string; who: Who }>();
  private readonly limiter: RateLimiter;
  private readonly noted = new Map<string, number>();
  // The members' streams, answered by a server that listens nowhere.
  private readonly members = new WeakMap<Duplex, { user: string; owner: string; project: string }>();
  private readonly inner: http.Server;

  constructor(private readonly o: GatewayOptions) {
    if (o.secret.length < 32) throw new Error("The gateway secret must be at least 32 characters.");
    this.limiter = new RateLimiter(o.maxRequests ?? 300, o.windowMs ?? 10_000, () => this.now());
    this.inner = this.serve();
  }

  private serve(): http.Server {
    const server = http.createServer((req, res) => void this.handle(req, res));
    return server.on("upgrade", (req, socket, head) => void this.upgrade(req, socket, head));
  }

  // One request or live connection from a signed-in person's app. The relay says who it is; the app says which project, as {"owner","project"}.
  member(stream: Duplex, user: string, header: string): void {
    let ask: { owner?: unknown; project?: unknown } = {};
    try {
      ask = (JSON.parse(header) ?? {}) as typeof ask;
    } catch {
      /* refused below */
    }
    const { owner, project } = ask;
    if (!USER.test(user) || typeof owner !== "string" || typeof project !== "string") return void stream.destroy();
    this.members.set(stream, { user, owner, project });
    this.inner.emit("connection", stream);
  }

  async listen(host = "127.0.0.1", port = 0): Promise<number> {
    this.server = this.serve();
    await new Promise<void>((r) => this.server!.listen(port, host, r));
    return (this.server.address() as net.AddressInfo).port;
  }

  async close(): Promise<void> {
    for (const s of [...this.sockets.keys(), ...this.streams.keys()]) s.destroy();
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()));
  }

  // Looks again at every open live connection and every response still coming; closes those whose access has ended. Run it every few seconds.
  async sweep(): Promise<number> {
    let closed = 0;
    for (const [open, info] of [...this.sockets, ...this.streams]) {
      const route = this.o.routes().get(info.host);
      const d = route ? await this.decide(info.host, route, info.who, true) : null;
      // It may have ended while the database was asked.
      if (!this.sockets.has(open as Duplex) && !this.streams.has(open as http.ServerResponse)) continue;
      // What is still open is someone using the project: it must not be paused under them.
      if (route && d?.allow) this.o.onUse?.(route.project);
      if (!d || !d.allow) {
        open.destroy();
        this.sockets.delete(open as Duplex);
        this.streams.delete(open as http.ServerResponse);
        closed++;
        this.note(info.host, "closed", "Access ended; the live connection was closed.");
      }
    }
    return closed;
  }

  supervise(everyMs = 5_000): () => void {
    let running = false;
    const t = setInterval(() => {
      if (running) return;
      running = true;
      void this.sweep().finally(() => {
        running = false;
      });
    }, everyMs);
    t.unref();
    return () => clearInterval(t);
  }

  private now(): number {
    return (this.o.now ?? Date.now)();
  }

  private note(host: string, type: GatewayEvent["type"], detail: string, once = false): void {
    // A denial is written once a minute per name, so a hammering client cannot flood the audit trail.
    if (once) {
      const key = `${host}|${type}`;
      if ((this.noted.get(key) ?? 0) > this.now() - 60_000) return;
      this.noted.set(key, this.now());
      if (this.noted.size > 5_000) this.noted.clear();
    }
    this.o.onEvent?.({ at: this.now(), host, type, detail });
  }

  private asked(req: http.IncomingMessage): Asked {
    const m = this.members.get(req.socket);
    if (m) {
      const key = this.o.keyFor?.(m.owner, m.project) ?? null;
      const [host, route] = [...this.o.routes()].find(([, r]) => r.project === key) ?? ["", undefined];
      return { host, route, who: { user: m.user, linkHash: null }, from: m.user, member: true };
    }
    const host = this.hostOf(req);
    return { host, route: this.o.routes().get(host), who: this.whoFrom(req, host) ?? { user: null, linkHash: null }, from: this.clientIp(req), member: false };
  }

  private hostOf(req: http.IncomingMessage): string {
    return String(req.headers.host ?? "").toLowerCase().replace(/:\d+$/, "");
  }

  // The client's address: what the reverse proxy saw, trusted only when the proxy (on this machine) sent it.
  private clientIp(req: http.IncomingMessage): string {
    const peer = req.socket.remoteAddress ?? "unknown";
    const local = peer === "127.0.0.1" || peer === "::1" || peer === "::ffff:127.0.0.1";
    const fwd = String(req.headers["x-forwarded-for"] ?? "").split(",")[0]?.trim();
    return local && fwd && /^[0-9a-fA-F:.]{3,45}$/.test(fwd) ? fwd : peer;
  }

  private cookieFor(host: string, who: Who): { value: string; maxAge: number } {
    const until = this.now() + 8 * 60 * 60_000;
    const w = who.user ? `u-${who.user}` : `l-${who.linkHash}`;
    return { value: `${until}~${w}~${sign(this.o.secret, `hcookie|${host}|${w}|${until}`)}`, maxAge: 8 * 60 * 60 };
  }

  private whoFrom(req: http.IncomingMessage, host: string): Who | null {
    const raw = String(req.headers.cookie ?? "").split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) ?? "";
    const [until, w, mac] = raw.split("~");
    if (!until || !w || !mac || !(Number(until) >= this.now()) || !same(mac, sign(this.o.secret, `hcookie|${host}|${w}|${until}`))) return null;
    if (w.startsWith("u-") && USER.test(w.slice(2))) return { user: w.slice(2), linkHash: null };
    if (w.startsWith("l-") && /^[0-9a-f]{64}$/.test(w.slice(2))) return { user: null, linkHash: w.slice(2) };
    return null;
  }

  // The database's answer, trusted for a few seconds. A failed question is a no.
  private async decide(host: string, route: Route, who: Who, fresh = false): Promise<AccessDecision> {
    const key = `${host}|${who.user ?? ""}|${who.linkHash ?? ""}`;
    const hit = this.decisions.get(key);
    if (!fresh && hit && this.now() - hit.at < (this.o.cacheMs ?? 5_000)) return hit.d;
    const owner = this.o.ownerOf(route.project);
    let d: AccessDecision = { allow: false, epoch: 0, reason: "unknown" };
    if (owner) {
      try {
        d = await this.o.check({ owner, project: route.project, user: who.user, linkHash: who.linkHash ? Buffer.from(who.linkHash, "hex") : null });
      } catch {
        d = { allow: false, epoch: 0, reason: "error" };
      }
    }
    if (this.decisions.size > 20_000) this.decisions.clear();
    this.decisions.set(key, { at: this.now(), d });
    return d;
  }

  // The first look at a request: the route, the rate limit, and who is asking. Null means the answer was already sent.
  private async admit(req: http.IncomingMessage, refuse: (status: number, text: string) => void): Promise<{ host: string; route: Route; who: Who; d: AccessDecision } | null> {
    const { host, route, who, from, member } = this.asked(req);
    if (!route) {
      refuse(404, member ? "This project is not running right now." : "No project here.");
      return null;
    }
    if (!this.limiter.allow(`${host}|${from}`)) {
      this.note(host, "rate_limited", "Too many requests from one address.", true);
      refuse(429, "Too many requests. Wait a moment.");
      return null;
    }
    const d = await this.decide(host, route, who);
    if (!d.allow) {
      this.note(host, "denied", `Not let in (${d.reason}).`, true);
      refuse(403, member ? "This project is not shared with you." : "Open this project from Orqestra, or use a link its owner gave you.");
      return null;
    }
    this.o.onUse?.(route.project);
    // Paused for being idle: started now, for someone who is let in, and the request waits for it.
    let now = route;
    if (route.kind === "asleep") {
      const woke = await this.o.wake?.(route.project).catch(() => false);
      const next = woke ? this.o.routes().get(host) : undefined;
      if (!next || next.kind === "asleep") {
        refuse(503, "The project is paused and could not be started right now.");
        return null;
      }
      now = next;
    }
    return { host, route: now, who, d };
  }

  // /__orq/enter and /__orq/link: turns a grant or a link into a cookie, then on to the page.
  private async enter(res: http.ServerResponse, host: string, route: Route, url: URL): Promise<void> {
    const fail = (status: number, text: string) => void res.writeHead(status, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }).end(`${text}\n`);
    let who: Who | null = null;
    if (url.pathname === "/__orq/enter") {
      const [exp, user, mac] = (url.searchParams.get("g") ?? "").split(".");
      const expires = Number(exp);
      if (user && USER.test(user) && mac && Number.isFinite(expires) && expires >= this.now() && expires <= this.now() + 10 * 60_000 && same(mac, sign(this.o.secret, `hgrant|${host}|${user}|${expires}`))) who = { user, linkHash: null };
    } else {
      const secret = url.searchParams.get("k") ?? "";
      if (/^[A-Za-z0-9_-]{20,128}$/.test(secret)) who = { user: null, linkHash: createHash("sha256").update(secret).digest("hex") };
    }
    if (!who) {
      this.note(host, "denied", "A grant or link that does not work.", true);
      return fail(403, "This link is not valid, or it has run out. Ask the owner for a new one.");
    }
    const d = await this.decide(host, route, who, true);
    if (!d.allow) {
      this.note(host, "denied", `Not let in (${d.reason}).`, true);
      return fail(403, "This link is not valid, or it has run out. Ask the owner for a new one.");
    }
    this.note(host, who.user ? "entered" : "link_used", who.user ? `Signed-in person let in (${d.reason}).` : "Let in with a link.", true);
    const c = this.cookieFor(host, who);
    const next = url.searchParams.get("next") ?? "/";
    res.writeHead(303, {
      location: /^\/[A-Za-z0-9._~/-]*$/.test(next) && !next.startsWith("//") ? next : "/",
      "cache-control": "no-store",
      "set-cookie": `${COOKIE}=${c.value}; Path=/; HttpOnly; Secure; SameSite=None; Max-Age=${c.maxAge}`,
    });
    res.end();
  }

  private refuse(req: http.IncomingMessage, res: http.ServerResponse, status: number, text: string): void {
    if (this.members.has(req.socket)) return tellMember(req, res, status, text);
    res.writeHead(status, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }).end(`${text}\n`);
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const refuse = (status: number, text: string): void => this.refuse(req, res, status, text);
    try {
      let url: URL;
      try {
        url = new URL(req.url ?? "/", "http://gateway");
      } catch {
        return refuse(400, "Bad request.");
      }
      const { host, route, from, member } = this.asked(req);
      if (route && (url.pathname === "/__orq/enter" || url.pathname === "/__orq/link")) {
        // A member is let in as who they are, never with a grant or a link.
        if (member) return refuse(404, "Not found.");
        if (!this.limiter.allow(`${host}|${from}`)) return refuse(429, "Too many requests. Wait a moment.");
        return await this.enter(res, host, route, url);
      }
      const ok = await this.admit(req, refuse);
      if (!ok) return;
      if (ok.route.kind === "files") return this.serveFile(req, res, ok.route.root, url.pathname);
      if (ok.route.kind === "container") this.forward(req, res, ok.route.upstream, host, `${url.pathname}${url.search}`, ok.who);
    } catch {
      if (!res.headersSent) refuse(500, "Something went wrong.");
      else res.destroy();
    }
  }

  private serveFile(req: http.IncomingMessage, res: http.ServerResponse, root: string, pathname: string): void {
    const fail = (status: number, text: string): void => void res.writeHead(status, { "content-type": "text/plain; charset=utf-8" }).end(`${text}\n`);
    if (req.method !== "GET" && req.method !== "HEAD") return fail(405, "Read only.");
    let rel: string;
    try {
      rel = decodeURIComponent(pathname).replace(/^\/+/, "");
    } catch {
      return fail(400, "Bad path.");
    }
    if (rel === "" || rel.endsWith("/")) rel += "index.html";
    // The folder holds only what was approved (publish.ts); a hidden name is refused here as well.
    if (!safeRelativePath(rel) || rel.split("/").some((part) => part.startsWith(".") && part !== ".well-known")) return fail(404, "Not found.");
    try {
      const file = inside(root, rel);
      const st = fs.lstatSync(file);
      if (!st.isFile() || st.size > MAX_PREVIEW_BYTES * 20) return fail(404, "Not found.");
      res.writeHead(200, { "content-type": contentType(rel), "content-length": st.size, "x-content-type-options": "nosniff" });
      if (req.method === "HEAD") return void res.end();
      fs.createReadStream(file).pipe(res);
    } catch {
      fail(404, "Not found.");
    }
  }

  private upstreamHeaders(req: http.IncomingMessage, host: string, target: { host: string; port: number }): http.OutgoingHttpHeaders {
    const out: http.OutgoingHttpHeaders = {};
    for (const [k, v] of Object.entries(req.headers)) if (!DROP.has(k) && !k.startsWith("x-orq-")) out[k] = v;
    const cookie = withoutOurCookie(req.headers.cookie);
    if (cookie) out.cookie = cookie;
    else delete out.cookie;
    // A member's page is at an address of their own app, and where they sit is not known here.
    const member = this.members.has(req.socket);
    if (!member) out["x-forwarded-for"] = this.clientIp(req);
    out["x-forwarded-host"] = member ? (req.headers.host ?? host) : host;
    out["x-forwarded-proto"] = "https";
    out.host = `${target.host}:${target.port}`;
    return out;
  }

  private forward(req: http.IncomingMessage, res: http.ServerResponse, target: { host: string; port: number }, host: string, pathAndQuery: string, who: Who): void {
    this.streams.set(res, { host, who });
    const up = http.request({ host: target.host, port: target.port, method: req.method, path: pathAndQuery, headers: this.upstreamHeaders(req, host, target), timeout: 60_000 }, (r) => {
      const out: http.OutgoingHttpHeaders = { ...r.headers, "x-content-type-options": "nosniff" };
      const cookies = safeSetCookie(r.headers["set-cookie"]);
      if (cookies.length) out["set-cookie"] = cookies;
      else delete out["set-cookie"];
      res.writeHead(r.statusCode ?? 502, out);
      r.pipe(res);
    });
    up.on("timeout", () => up.destroy());
    up.on("error", () => {
      if (!res.headersSent) this.refuse(req, res, 502, "The project is not answering. It may be starting, or it has stopped.");
      else res.destroy();
    });
    // One who has left is not waited for: a page that streams would go on for nobody.
    res.on("close", () => {
      this.streams.delete(res);
      up.destroy();
    });
    req.pipe(up);
  }

  // A live connection (WebSocket): the same admission as a page, then the bytes go through untouched. Registered, so sweep() can
  // close it when access ends.
  private async upgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    socket.on("error", () => socket.destroy());
    const refuse = (status: number, text: string): void => void socket.end(`HTTP/1.1 ${status} ${http.STATUS_CODES[status] ?? "Error"}\r\nconnection: close\r\ncontent-length: ${Buffer.byteLength(text) + 1}\r\n\r\n${text}\n`);
    try {
      const ok = await this.admit(req, refuse);
      if (!ok) return;
      if (ok.route.kind !== "container") return refuse(400, "Only a running project takes a live connection.");
      const perHost = [...this.sockets.values()].filter((s) => s.host === ok.host).length;
      if (perHost >= (this.o.maxSockets ?? 100)) return refuse(503, "Too many live connections to this project.");
      // Only a WebSocket is an upgrade the gateway passes on.
      if (String(req.headers.upgrade ?? "").toLowerCase() !== "websocket") return refuse(400, "Only a WebSocket connection is supported.");
      const target = (ok.route as Extract<Route, { kind: "container" }>).upstream;
      const url = new URL(req.url ?? "/", "http://gateway");
      const upstream = net.connect({ host: target.host, port: target.port, noDelay: true });
      upstream.setTimeout(30_000);
      upstream.once("timeout", () => upstream.destroy());
      upstream.once("connect", () => {
        upstream.setTimeout(0);
        const lines = [`${req.method ?? "GET"} ${url.pathname}${url.search} HTTP/1.1`];
        const headers = this.upstreamHeaders(req, ok.host, target);
        // Raw header names keep their spelling; the ones we set or removed come from `headers`.
        for (const [k, v] of Object.entries(headers)) for (const one of Array.isArray(v) ? v : [v]) if (one !== undefined) lines.push(`${k}: ${String(one)}`);
        // The hop-by-hop headers were taken out above, and this is the one hop that needs them: the project must be asked to upgrade.
        lines.push("connection: Upgrade", "upgrade: websocket");
        upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
        if (head.length) upstream.write(head);
        socket.pipe(upstream);
        upstream.pipe(socket);
      });
      this.sockets.set(socket, { host: ok.host, who: ok.who, epoch: ok.d.epoch });
      const end = (): void => {
        this.sockets.delete(socket);
        socket.destroy();
        upstream.destroy();
      };
      socket.once("close", end);
      upstream.once("close", end);
      upstream.on("error", () => upstream.destroy());
    } catch {
      socket.destroy();
    }
  }

  // The route a name has now (for the UI and the tests).
  routeFor(host: string): Route | undefined {
    return this.o.routes().get(host.toLowerCase());
  }
}

