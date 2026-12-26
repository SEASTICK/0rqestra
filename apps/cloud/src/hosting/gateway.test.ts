import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Tunnel } from "../../../desktop/src/main/hosting/tunnel";
import { HostingGateway, hostingGrant, safeSetCookie, withoutOurCookie, type AccessDecision, type GatewayEvent } from "./gateway";
import type { Route } from "./routing";
import { publishStatic } from "./publish";

// The gateway against real sockets: a real "project" server, a real raw live-connection server and real files. Only the database's
// answer is scripted (`access`), because that is what hosting_check gives (tested against PostgreSQL in project-hosting.pg.test.ts).
const SECRET = "g".repeat(40);
const OWNER = "00000000-0000-4000-8000-0000000000aa";
const MEMBER = "00000000-0000-4000-8000-0000000000bb";
const OTHER = "00000000-0000-4000-8000-0000000000cc";
const HOST = "padel-12345678.sites.test";
const SITE = "site-87654321.sites.test";
const LINK = "a-long-secret-link-value-123";

describe("the Hosting Gateway", () => {
  let now = 1_000_000;
  let port = 0;
  let appPort = 0;
  let wsPort = 0;
  let root = "";
  let seen: http.IncomingHttpHeaders = {};
  let seenPath = "";
  let hits = 0;
  let asked = 0;
  const events: GatewayEvent[] = [];
  const routes = new Map<string, Route>();
  const access = { users: new Set<string>(), links: new Set<string>(), pub: false, epoch: 1, throws: false };
  const sha = async (s: string) => (await import("node:crypto")).createHash("sha256").update(s).digest("hex");

  const app = http.createServer((req, res) => {
    hits++;
    seen = req.headers;
    seenPath = req.url ?? "";
    // A response that goes on, like a game's list of events.
    if (req.url === "/events") return void res.writeHead(200, { "content-type": "text/event-stream" }).write("data: 1\n\n");
    res.setHeader("set-cookie", ["sid=abc; Path=/; Domain=sites.test; HttpOnly", "orq_host=evil; Path=/", "theme=dark"]);
    res.end("hello from the project");
  });
  const live = net.createServer((s) => {
    let head = "";
    s.on("data", (d: Buffer) => {
      if (!head.includes("\r\n\r\n")) {
        head += d.toString();
        if (head.includes("\r\n\r\n")) {
          seen = Object.fromEntries(head.split("\r\n").slice(1).filter(Boolean).map((l) => [l.slice(0, l.indexOf(":")).toLowerCase(), l.slice(l.indexOf(":") + 2)]));
          // A real WebSocket server answers only a real upgrade request.
          if (seen.upgrade?.toLowerCase() !== "websocket" || !/upgrade/i.test(seen.connection ?? "")) return void s.end("HTTP/1.1 400 Bad Request\r\ncontent-length: 0\r\n\r\n");
          s.write("HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\n\r\n");
        }
        return;
      }
      s.write(d.toString().toUpperCase());
    });
    s.on("error", () => {});
  });

  let woken = 0;
  let canWake = true;
  const used: string[] = [];
  const gateway = new HostingGateway({
    routes: () => routes,
    onUse: (p) => used.push(p),
    wake: async (p) => {
      woken++;
      if (canWake) routes.set(HOST, { project: p, kind: "container", upstream: { host: "127.0.0.1", port: appPort } });
      return canWake;
    },
    ownerOf: (p) => (p === "padel" || p === "site" ? OWNER : null),
    keyFor: (owner, project) => (owner === OWNER && (project === "padel-id" || project === "site-id") ? project.slice(0, -3) : null),
    secret: SECRET,
    now: () => now,
    cacheMs: 5_000,
    maxRequests: 50,
    windowMs: 10_000,
    maxSockets: 3,
    onEvent: (e) => events.push(e),
    check: ({ user, linkHash }): Promise<AccessDecision> => {
      asked++;
      if (access.throws) return Promise.reject(new Error("database down"));
      const hash = linkHash?.toString("hex") ?? null;
      const allow = access.pub || user === OWNER || (user !== null && access.users.has(user)) || (hash !== null && access.links.has(hash));
      return Promise.resolve({ allow, epoch: access.epoch, reason: allow ? "ok" : "denied" });
    },
  });

  const request = (host: string, p: string, o: { cookie?: string; method?: string; headers?: Record<string, string> } = {}) =>
    new Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
      const r = http.request({ host: "127.0.0.1", port, path: p, method: o.method ?? "GET", headers: { host, ...(o.cookie ? { cookie: o.cookie } : {}), ...o.headers } }, (res) => {
        let b = "";
        res.on("data", (c: Buffer) => { b += c.toString(); });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: b, headers: res.headers }));
      });
      r.on("error", reject);
      r.end();
    });
  const cookieOf = (r: { headers: http.IncomingHttpHeaders }) => String(r.headers["set-cookie"]).split(";")[0]!;
  const enter = async (host: string, user: string) => request(host, `/__orq/enter?g=${hostingGrant(SECRET, host, user, now + 60_000)}`);
  // A response that does not end: its first part, and when the connection it came on is closed.
  const listen = (options: http.RequestOptions) =>
    new Promise<{ first: string; closed: Promise<void>; stop: () => void }>((resolve, reject) => {
      const r = http.request({ path: "/events", ...options }, (res) => {
        const closed = new Promise<void>((done) => res.once("close", () => done()));
        res.on("error", () => {});
        res.once("data", (d: Buffer) => resolve({ first: d.toString(), closed, stop: () => r.destroy() }));
      });
      r.on("error", reject);
      r.end();
    });
  const connect = (host: string, cookie?: string) =>
    new Promise<{ socket?: net.Socket; status?: number }>((resolve, reject) => {
      const r = http.request({ host: "127.0.0.1", port, path: "/play?room=1", headers: { host, connection: "Upgrade", upgrade: "websocket", ...(cookie ? { cookie } : {}) } });
      r.on("upgrade", (_res, socket) => resolve({ socket }));
      r.on("response", (res) => {
        res.resume();
        resolve({ status: res.statusCode ?? 0 });
      });
      r.on("error", reject);
      r.end();
    });

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "orq-gw-"));
    fs.writeFileSync(path.join(root, "index.html"), "<h1>Site</h1>");
    await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
    await new Promise<void>((r) => live.listen(0, "127.0.0.1", r));
    appPort = (app.address() as net.AddressInfo).port;
    wsPort = (live.address() as net.AddressInfo).port;
    port = await gateway.listen();
  });
  afterAll(async () => {
    await gateway.close();
    app.close();
    live.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  beforeEach(() => {
    now += 600_000;
    hits = 0;
    asked = 0;
    events.length = 0;
    seen = {};
    access.users.clear();
    access.links.clear();
    access.pub = false;
    access.epoch = 1;
    access.throws = false;
    routes.clear();
    routes.set(HOST, { project: "padel", kind: "container", upstream: { host: "127.0.0.1", port: appPort } });
    routes.set(SITE, { project: "site", kind: "files", root });
  });

  it("knows no project it was not told about, and never reaches a private one without being let in", async () => {
    expect((await request("nothing.sites.test", "/")).status).toBe(404);
    const r = await request(HOST, "/");
    expect(r.status).toBe(403);
    expect(hits).toBe(0);
    expect(events.map((e) => e.type)).toEqual(["denied"]);
  });

  it("starts a paused project for someone who is let in, and for nobody else", async () => {
    woken = 0;
    canWake = true;
    routes.set(HOST, { project: "padel", kind: "asleep" });
    expect((await request(HOST, "/")).status).toBe(403);
    expect((await enter(HOST, OTHER)).status).toBe(403);
    expect(woken).toBe(0);
    const cookie = cookieOf(await enter(HOST, OWNER));
    canWake = false;
    expect(await request(HOST, "/", { cookie })).toMatchObject({ status: 503, body: "The project is paused and could not be started right now.\n" });
    canWake = true;
    expect(await request(HOST, "/", { cookie })).toMatchObject({ status: 200, body: "hello from the project" });
    expect(woken).toBe(2);
  });

  it("counts an open live connection as use, so it is not paused under the players", async () => {
    routes.set(HOST, { project: "padel", kind: "container", upstream: { host: "127.0.0.1", port: wsPort } });
    const open = await connect(HOST, cookieOf(await enter(HOST, OWNER)));
    used.length = 0;
    await gateway.sweep();
    expect(used).toEqual(["padel"]);
    open.socket!.destroy();
  });

  it("counts a response that is still coming as use, and cuts it when access ends", async () => {
    access.users.add(MEMBER);
    const open = await listen({ host: "127.0.0.1", port, headers: { host: HOST, cookie: cookieOf(await enter(HOST, MEMBER)) } });
    expect(open.first).toBe("data: 1\n\n");
    used.length = 0;
    expect(await gateway.sweep()).toBe(0);
    expect(used).toEqual(["padel"]);
    access.users.delete(MEMBER);
    expect(await gateway.sweep()).toBe(1);
    await open.closed;
    expect(events.at(-1)).toMatchObject({ type: "closed" });
    used.length = 0;
    expect(await gateway.sweep()).toBe(0);
    expect(used).toEqual([]);
  });

  it("forgets a response that finished, or that the person left", async () => {
    access.pub = true;
    expect((await request(HOST, "/")).status).toBe(200);
    used.length = 0;
    await gateway.sweep();
    expect(used).toEqual([]);
    const open = await listen({ host: "127.0.0.1", port, headers: { host: HOST } });
    open.stop();
    await open.closed;
    await new Promise((r) => setTimeout(r, 50));
    used.length = 0;
    await gateway.sweep();
    expect(used).toEqual([]);
  });

  it("hands a tester only the published files, by no address and no spelling anything else, and nothing once removed", async () => {
    const version = fs.mkdtempSync(path.join(os.tmpdir(), "orq-version-"));
    const write = (rel: string, body: string) => (fs.mkdirSync(path.dirname(path.join(version, rel)), { recursive: true }), fs.writeFileSync(path.join(version, rel), body));
    write("index.html", '<script src="app.js"></script>');
    write("app.js", "public");
    for (const rel of [".env", ".git/config", "package.json", "orqestra.json", "server.js", "src/admin.ts", "key.pem"]) write(rel, "PRIVATE");
    try {
      const published = publishStatic(version, ".");
      if (!published.ok) throw new Error(published.error);
      routes.set(SITE, { project: "site", kind: "files", root: published.root });
      // Nobody, and a person who was never let in.
      expect((await request(SITE, "/app.js")).status).toBe(403);
      expect((await enter(SITE, OTHER)).status).toBe(403);
      access.users.add(OTHER);
      const cookie = cookieOf(await enter(SITE, OTHER));
      expect(await request(SITE, "/app.js", { cookie })).toMatchObject({ status: 200, body: "public" });
      for (const target of ["/.env", "/.git/config", "/package.json", "/orqestra.json", "/server.js", "/src/admin.ts", "/key.pem", "/.orq-public/index.html",
        "/../server.js", "/%2e%2e/server.js", "/%2e%2e%2fserver.js", "/..%5cserver.js", "/a/..%2f..%2fserver.js", "/%252e%252e/server.js", "/server.js%00.html", "//etc/passwd"]) {
        const r = await request(SITE, target, { cookie });
        expect(`${target} ${r.body.includes("PRIVATE")}`).toBe(`${target} false`);
        expect([400, 403, 404]).toContain(r.status);
      }
      // Removed: the epoch moves, and the same cookie opens nothing.
      access.users.delete(OTHER);
      access.epoch += 1;
      now += 6_000;
      expect((await request(SITE, "/app.js", { cookie })).status).toBe(403);
    } finally {
      fs.rmSync(version, { recursive: true, force: true });
    }
  });

  it("lets a person in with a grant from the backend, as a cookie for this name only", async () => {
    access.users.add(MEMBER);
    const e = await enter(HOST, MEMBER);
    expect(e.status).toBe(303);
    const set = String(e.headers["set-cookie"]);
    expect(set).toMatch(/HttpOnly; Secure; SameSite=None/);
    expect(set).not.toMatch(/Domain=/i);
    const page = await request(HOST, "/anything?x=1", { cookie: cookieOf(e) });
    expect(page).toMatchObject({ status: 200, body: "hello from the project" });
    expect(seenPath).toBe("/anything?x=1");
    // The cookie does not open another project.
    expect((await request(SITE, "/", { cookie: cookieOf(e) })).status).toBe(403);
  });

  it("refuses grants that are forged, for another name, for a person who is not let in, expired or from too far ahead", async () => {
    access.users.add(MEMBER);
    const t = (g: string) => request(HOST, `/__orq/enter?g=${encodeURIComponent(g)}`);
    expect((await t(hostingGrant("x".repeat(40), HOST, MEMBER, now + 60_000))).status).toBe(403);
    expect((await t(hostingGrant(SECRET, SITE, MEMBER, now + 60_000))).status).toBe(403);
    expect((await t(hostingGrant(SECRET, HOST, MEMBER, now - 1))).status).toBe(403);
    expect((await t(hostingGrant(SECRET, HOST, MEMBER, now + 3_600_000))).status).toBe(403);
    expect((await t(hostingGrant(SECRET, HOST, MEMBER, now + 60_000).replace(MEMBER, OTHER))).status).toBe(403);
    expect((await t(hostingGrant(SECRET, HOST, OTHER, now + 60_000))).status).toBe(403);
    expect((await t("nonsense")).status).toBe(403);
    expect(hits).toBe(0);
  });

  it("keeps the project's own cookies and sign-in, takes ours out, and stops it from setting a cookie for a wider domain", async () => {
    const e = await enter(HOST, OWNER);
    const cookie = `${cookieOf(e)}; sid=mine; theme=light`;
    const r = await request(HOST, "/", { cookie, headers: { authorization: "Bearer project-token", "x-orq-user": OWNER, "x-forwarded-for": "203.0.113.9" } });
    expect(r.status).toBe(200);
    expect(seen.cookie).toBe("sid=mine; theme=light");
    expect(seen.authorization).toBe("Bearer project-token");
    expect(seen["x-orq-user"]).toBeUndefined();
    expect(seen["x-forwarded-proto"]).toBe("https");
    expect(seen["x-forwarded-host"]).toBe(HOST);
    expect(seen["x-forwarded-for"]).toBe("203.0.113.9");
    expect(seen.host).toBe(`127.0.0.1:${appPort}`);
    const set = [r.headers["set-cookie"]].flat().join("|");
    expect(set).toContain("sid=abc; Path=/; HttpOnly");
    expect(set).toContain("theme=dark");
    expect(set).not.toMatch(/Domain=/i);
    expect(set).not.toContain("orq_host=evil");
  });

  it("opens with a link, and shuts the door a few seconds after the owner revokes it", async () => {
    access.links.add(await sha(LINK));
    expect((await request(HOST, "/__orq/link?k=short")).status).toBe(403);
    expect((await request(HOST, "/__orq/link?k=wrong-wrong-wrong-wrong-wrong")).status).toBe(403);
    const e = await request(HOST, `/__orq/link?k=${LINK}&next=/lobby`);
    expect(e).toMatchObject({ status: 303 });
    expect(e.headers.location).toBe("/lobby");
    const cookie = cookieOf(e);
    expect((await request(HOST, "/", { cookie })).status).toBe(200);
    access.links.clear();
    access.epoch++;
    // Inside the cache time the old answer still holds; after it, the door is shut.
    expect((await request(HOST, "/", { cookie })).status).toBe(200);
    now += 6_000;
    expect((await request(HOST, "/", { cookie })).status).toBe(403);
    expect(events.map((e) => e.type)).toContain("link_used");
  });

  it("follows the owner's choice of a public project, and shuts it again", async () => {
    access.pub = true;
    expect((await request(HOST, "/")).status).toBe(200);
    access.pub = false;
    now += 6_000;
    expect((await request(HOST, "/")).status).toBe(403);
  });

  it("refuses a cookie that was changed, belongs to another name or ran out", async () => {
    access.users.add(MEMBER);
    const e = await enter(HOST, MEMBER);
    const c = cookieOf(e);
    expect((await request(HOST, "/", { cookie: c.replace(MEMBER, OWNER) })).status).toBe(403);
    expect((await request(HOST, "/", { cookie: c.slice(0, -2) + "00" })).status).toBe(403);
    now += 9 * 60 * 60_000;
    expect((await request(HOST, "/", { cookie: c })).status).toBe(403);
  });

  it("serves a project of files only to those let in, only for reading, and only inside its folder", async () => {
    expect((await request(SITE, "/")).status).toBe(403);
    const e = await enter(SITE, OWNER);
    const cookie = cookieOf(e);
    expect(await request(SITE, "/", { cookie })).toMatchObject({ status: 200, body: "<h1>Site</h1>" });
    expect((await request(SITE, "/%2e%2e/%2e%2e/etc/passwd", { cookie })).status).toBe(404);
    expect((await request(SITE, "/..%2f..%2fsecret", { cookie })).status).toBe(404);
    expect((await request(SITE, "/missing.html", { cookie })).status).toBe(404);
    expect((await request(SITE, "/", { cookie, method: "POST" })).status).toBe(405);
  });

  it("passes a live connection to the project for someone let in, and refuses it for anyone else", async () => {
    routes.set(HOST, { project: "padel", kind: "container", upstream: { host: "127.0.0.1", port: wsPort } });
    expect((await connect(HOST)).status).toBe(403);
    const cookie = cookieOf(await enter(HOST, OWNER));
    const { socket } = await connect(HOST, `${cookie}; sid=mine`);
    expect(socket).toBeDefined();
    const echoed = new Promise<string>((r) => socket!.once("data", (d: Buffer) => r(d.toString())));
    socket!.write("hello");
    expect(await echoed).toBe("HELLO");
    expect(seen.cookie).toBe("sid=mine");
    expect(seen).toMatchObject({ upgrade: "websocket", connection: "Upgrade", "x-forwarded-proto": "https" });
    socket!.destroy();
    // A page of files has nothing to talk to.
    expect((await connect(SITE, cookie)).status).toBe(403);
  });

  it("closes open live connections when access ends, and limits how many there can be", async () => {
    routes.set(HOST, { project: "padel", kind: "container", upstream: { host: "127.0.0.1", port: wsPort } });
    access.users.add(MEMBER);
    const cookie = cookieOf(await enter(HOST, MEMBER));
    const sockets: net.Socket[] = [];
    for (let i = 0; i < 3; i++) sockets.push((await connect(HOST, cookie)).socket!);
    expect((await connect(HOST, cookie)).status).toBe(503);
    const closed = Promise.all(sockets.map((s) => new Promise<void>((r) => s.once("close", () => r()))));
    access.users.delete(MEMBER);
    expect(await gateway.sweep()).toBe(3);
    await closed;
    expect(events.at(-1)).toMatchObject({ type: "closed" });
    expect(await gateway.sweep()).toBe(0);
  });

  // A signed-in person's app, as the relay hands it over: who it is comes from the relay, the project from the app.
  const DOOR = "127.0.0.1:23456";
  const member = (user: string, project = "padel-id", owner = OWNER) => {
    const app: Tunnel = new Tunnel({ send: (b) => setImmediate(() => worker.receive(b)), onEnd: () => undefined });
    const worker: Tunnel = new Tunnel({ send: (b) => setImmediate(() => app.receive(b)), onStream: (s, header) => gateway.member(s, user, header), onEnd: () => undefined });
    return (p: string, headers: Record<string, string> = {}) =>
      new Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders; socket?: NodeJS.ReadWriteStream & { destroy(): void } }>((resolve, reject) => {
        const r = http.request({ createConnection: () => app.open(JSON.stringify({ owner, project })), path: p, headers: { host: DOOR, ...headers } }, (res) => {
          let body = "";
          res.on("data", (c: Buffer) => { body += c.toString(); });
          res.on("end", () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }));
        });
        r.on("upgrade", (res, socket) => resolve({ status: 101, body: "", headers: res.headers, socket }));
        r.on("error", reject);
        r.end();
      });
  };

  it("opens a project for a member's app, with no address and no cookie, and only for those the database lets in", async () => {
    const ask = member(MEMBER);
    expect(await ask("/")).toMatchObject({ status: 403 });
    expect(hits).toBe(0);
    now += 6_000;
    access.users.add(MEMBER);
    const r = await ask("/play?room=1", { cookie: "sid=mine; orq_host=x", origin: `https://${DOOR}`, "x-orq-user": OWNER, "x-forwarded-for": "203.0.113.9" });
    expect(r).toMatchObject({ status: 200, body: "hello from the project" });
    expect(seenPath).toBe("/play?room=1");
    expect(seen).toMatchObject({ cookie: "sid=mine", origin: `https://${DOOR}`, "x-forwarded-host": DOOR, "x-forwarded-proto": "https", host: `127.0.0.1:${appPort}` });
    // Where the person sits is not the project's to know, and nothing of the app's own can be passed on.
    expect([seen["x-forwarded-for"], seen["x-orq-user"]]).toEqual([undefined, undefined]);
    expect([r.headers["set-cookie"]].flat().join("|")).not.toContain("orq_host=evil");
    expect(await member(MEMBER, "site-id")("/")).toMatchObject({ status: 200, body: "<h1>Site</h1>" });
    expect(await member(OTHER)("/")).toMatchObject({ status: 403 });
    // The name of a project says nothing about someone else's, and a way in for visitors is no way in here.
    for (const [project, owner] of [["padel-id", OTHER], ["nothing", OWNER], ["padel", OWNER], ["", ""]] as const) expect((await member(MEMBER, project, owner)("/")).status).toBe(404);
    expect((await ask(`/__orq/enter?g=${hostingGrant(SECRET, HOST, OWNER, now + 60_000)}`)).status).toBe(404);
    expect((await ask("/__orq/link?k=short")).status).toBe(404);
    // The gateway's own port still asks for a grant or a link.
    expect((await request(HOST, "/", { headers: { "x-orq-user": MEMBER } })).status).toBe(403);
  });

  it("refuses a stream that does not say what it wants, or whose person is no person", async () => {
    access.pub = true;
    for (const [user, header] of [[MEMBER, "not json"], [MEMBER, "null"], ["everyone", JSON.stringify({ owner: OWNER, project: "padel-id" })]] as const) {
      const app: Tunnel = new Tunnel({ send: (b) => setImmediate(() => worker.receive(b)), onEnd: () => undefined });
      const worker: Tunnel = new Tunnel({ send: (b) => setImmediate(() => app.receive(b)), onStream: (s) => gateway.member(s, user, header), onEnd: () => undefined });
      const closed = new Promise<string>((r) => http.get({ createConnection: () => app.open("x"), path: "/", headers: { host: DOOR } }, (res) => r(String(res.statusCode))).on("error", () => r("closed")));
      expect(await closed).toBe("closed");
    }
    expect(hits).toBe(0);
  });

  it("tells a member in plain words that the project is not running, and tries again by itself", async () => {
    const document = { "sec-fetch-dest": "document" };
    const gone = await member(MEMBER, "nothing")("/", document);
    expect(gone).toMatchObject({ status: 404, headers: { "content-type": "text/html; charset=utf-8" } });
    expect(gone.body).toContain("This project is not running right now.");
    expect(gone.body).toContain('http-equiv="refresh"');
    // It is running and does not answer: starting, or on its way down.
    routes.set(HOST, { project: "padel", kind: "container", upstream: { host: "127.0.0.1", port: 1 } });
    access.users.add(MEMBER);
    const down = await member(MEMBER)("/", document);
    expect(down).toMatchObject({ status: 502 });
    expect(down.body).toMatch(/http-equiv="refresh"[^]*not answering/);
    // To one it is not shared with, trying again says nothing new.
    const refused = await member(OTHER)("/", document);
    expect(refused).toMatchObject({ status: 403, headers: { "content-type": "text/plain; charset=utf-8" } });
    expect(refused.body).toBe("This project is not shared with you.\n");
  });

  it("carries a member's live connection, closes it when access ends, and slows only the member who asks too much", async () => {
    routes.set(HOST, { project: "padel", kind: "container", upstream: { host: "127.0.0.1", port: wsPort } });
    access.users.add(MEMBER);
    const { status, socket } = await member(MEMBER)("/live", { connection: "Upgrade", upgrade: "websocket" });
    expect(status).toBe(101);
    const echoed = new Promise<string>((r) => socket!.once("data", (d: Buffer) => r(d.toString())));
    socket!.write("hello");
    expect(await echoed).toBe("HELLO");
    const closed = new Promise<void>((r) => socket!.once("close", () => r()));
    access.users.delete(MEMBER);
    expect(await gateway.sweep()).toBe(1);
    await closed;

    routes.set(HOST, { project: "padel", kind: "container", upstream: { host: "127.0.0.1", port: appPort } });
    now += 11_000;
    access.users.add(MEMBER).add(OTHER);
    const ask = member(MEMBER);
    const got: number[] = [];
    for (let i = 0; i < 52; i++) got.push((await ask("/")).status);
    expect([got.filter((x) => x === 200).length, got.filter((x) => x === 429).length]).toEqual([50, 2]);
    expect((await member(OTHER)("/")).status).toBe(200);
  });

  it("cuts a response that is still coming to a member's or tester's app when their access ends", async () => {
    access.users.add(MEMBER);
    const app: Tunnel = new Tunnel({ send: (b) => setImmediate(() => worker.receive(b)), onEnd: () => undefined });
    const worker: Tunnel = new Tunnel({ send: (b) => setImmediate(() => app.receive(b)), onStream: (s, header) => gateway.member(s, MEMBER, header), onEnd: () => undefined });
    const open = await listen({ createConnection: () => app.open(JSON.stringify({ owner: OWNER, project: "padel-id" })), headers: { host: DOOR } });
    expect(open.first).toBe("data: 1\n\n");
    access.users.delete(MEMBER);
    expect(await gateway.sweep()).toBe(1);
    await open.closed;
  });

  it("slows a client that asks too much, per address and name, and writes it down once", async () => {
    access.pub = true;
    const results: number[] = [];
    for (let i = 0; i < 53; i++) results.push((await request(HOST, "/")).status);
    expect(results.filter((s) => s === 200)).toHaveLength(50);
    expect(results.filter((s) => s === 429)).toHaveLength(3);
    expect(events.filter((e) => e.type === "rate_limited")).toHaveLength(1);
    // Another name is not affected, and the next window starts clean.
    expect((await request(SITE, "/")).status).toBe(200);
    now += 11_000;
    expect((await request(HOST, "/")).status).toBe(200);
  });

  it("says so plainly when the project is not answering, and treats a database failure as a no", async () => {
    routes.set(HOST, { project: "padel", kind: "container", upstream: { host: "127.0.0.1", port: 1 } });
    access.pub = true;
    const r = await request(HOST, "/");
    expect(r.status).toBe(502);
    expect(r.body).toMatch(/not answering/);
    access.throws = true;
    now += 6_000;
    expect((await request(HOST, "/")).status).toBe(403);
    expect(asked).toBeGreaterThan(0);
  });

  it("will not start without a long secret, and keeps our cookie and a project's cookie scopes apart", () => {
    expect(() => new HostingGateway({ routes: () => routes, ownerOf: () => null, check: () => Promise.reject(new Error("x")), secret: "short" })).toThrow(/32/);
    expect(withoutOurCookie("a=1; orq_host=zzz; b=2")).toBe("a=1; b=2");
    expect(withoutOurCookie("orq_host=zzz")).toBeUndefined();
    expect(withoutOurCookie(undefined)).toBeUndefined();
    expect(safeSetCookie(["a=1; Domain=.example.com; Path=/", "b=2; domain = x.test; Secure", "orq_host=1"])).toEqual(["a=1; Path=/", "b=2; Secure"]);
    expect(safeSetCookie(undefined)).toEqual([]);
  });
});
