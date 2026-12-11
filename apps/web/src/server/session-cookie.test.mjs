// The web server's session cookie (session-cookie.mjs) and limit on new accounts, against server.mjs itself with a
// stand-in for Supabase Auth on localhost.
import { spawn } from "node:child_process";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PLACEHOLDER, readCookie, refreshBody, withdrawRefresh } from "./session-cookie.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

describe("session cookie rules", () => {
  it("takes the refresh token out of a session for the page", () => {
    const { text, token } = withdrawRefresh(JSON.stringify({ access_token: "a", refresh_token: "r1", user: { id: "u" } }));
    expect(token).toBe("r1");
    expect(JSON.parse(text)).toEqual({ access_token: "a", refresh_token: PLACEHOLDER, user: { id: "u" } });
    expect(withdrawRefresh('{"user":{"id":"u"}}')).toEqual({ text: '{"user":{"id":"u"}}', token: null });
    expect(withdrawRefresh("not json").token).toBeNull();
  });

  it("puts the cookie's token in a refresh, and only for the placeholder", () => {
    const body = Buffer.from(JSON.stringify({ refresh_token: PLACEHOLDER }));
    expect(JSON.parse(refreshBody(body, "a=1; orq_rt=r9; b=2").toString())).toEqual({ refresh_token: "r9" });
    expect(refreshBody(body, "a=1")).toBeNull();
    const real = Buffer.from(JSON.stringify({ refresh_token: "old-real-token" }));
    expect(refreshBody(real, "orq_rt=r9")).toBe(real);
    expect(readCookie("x=1;orq_rt=a%2Bb")).toBe("a+b");
  });
});

// ---- server.mjs end to end ---------------------------------------------------------------------------------------

let auth;
let authPort;
let web;
let webPort;
const seen = [];
let next = 1;

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}

beforeAll(async () => {
  auth = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      seen.push({ url: req.url, headers: req.headers, body });
      res.setHeader("content-type", "application/json");
      if (req.url.startsWith("/auth/v1/token") || req.url.startsWith("/auth/v1/verify")) {
        const sent = body ? JSON.parse(body) : {};
        if (req.url.includes("grant_type=refresh_token") && !/^rt\d+$/.test(sent.refresh_token ?? "")) {
          res.statusCode = 400;
          res.end(JSON.stringify({ error_code: "refresh_token_not_found", msg: "Invalid Refresh Token" }));
          return;
        }
        res.end(JSON.stringify({ access_token: `at${next}`, refresh_token: `rt${next++}`, expires_in: 3600, user: { id: "u1", email: "ann@example.test" } }));
      } else if (req.url.startsWith("/auth/v1/logout")) {
        res.statusCode = 204;
        res.end();
      } else res.end("{}");
    });
  });
  authPort = await listen(auth);
  // A free port for the web server: listen on 0, close, and use it.
  const probe = http.createServer();
  webPort = await listen(probe);
  await new Promise((r) => probe.close(r));
  web = spawn(process.execPath, [path.resolve(here, "../../server.mjs")], {
    env: { ...process.env, PORT: String(webPort), ORQESTRA_SUPABASE_URL: `http://127.0.0.1:${authPort}`, ORQESTRA_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test", ORQESTRA_TRUST_PROXY: "1", ORQESTRA_WEB_SIGNUPS_PER_HOUR: "3" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  await new Promise((resolve, reject) => {
    web.stdout.on("data", (d) => String(d).includes("Orqestra web") && resolve());
    web.on("exit", (code) => reject(new Error(`server exited ${code}`)));
  });
}, 20_000);

afterAll(async () => {
  web?.kill();
  await new Promise((r) => auth?.close(r));
});

beforeEach(() => {
  seen.length = 0;
});

const call = (p, { body, cookie, headers = {} } = {}) =>
  fetch(`http://127.0.0.1:${webPort}/supabase${p}`, {
    method: "POST",
    headers: { apikey: "sb_publishable_test", "content-type": "application/json", ...(cookie ? { cookie } : {}), ...headers },
    body: JSON.stringify(body ?? {}),
  });

describe("server.mjs keeps the refresh token in an HttpOnly cookie", () => {
  it("signs in: the page gets the placeholder, the cookie gets the token", async () => {
    const res = await call("/auth/v1/token?grant_type=password", { body: { email: "ann@example.test", password: "x" } });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.refresh_token).toBe(PLACEHOLDER);
    expect(data.access_token).toMatch(/^at\d+$/);
    const cookie = res.headers.get("set-cookie");
    expect(cookie).toMatch(/^orq_rt=rt\d+; Path=\/supabase\/auth\/v1\/; Max-Age=\d+; HttpOnly; SameSite=Strict$/);
  });

  it("refreshes through the cookie, turns the token over, and sends no cookie to Supabase", async () => {
    const signIn = await call("/auth/v1/token?grant_type=password", { body: {} });
    const first = signIn.headers.get("set-cookie").split(";")[0];
    const res = await call("/auth/v1/token?grant_type=refresh_token", { body: { refresh_token: PLACEHOLDER }, cookie: first });
    expect(res.status).toBe(200);
    expect((await res.json()).refresh_token).toBe(PLACEHOLDER);
    const sent = seen.at(-1);
    expect(JSON.parse(sent.body).refresh_token).toBe(first.split("=")[1]);
    expect(sent.headers.cookie).toBeUndefined();
    expect(res.headers.get("set-cookie").split(";")[0]).not.toBe(first);
  });

  it("ends the session without a cookie, and clears a cookie Supabase refuses", async () => {
    const none = await call("/auth/v1/token?grant_type=refresh_token", { body: { refresh_token: PLACEHOLDER } });
    expect(none.status).toBe(400);
    expect((await none.json()).error_code).toBe("refresh_token_not_found");
    expect(seen).toHaveLength(0);
    const stale = await call("/auth/v1/token?grant_type=refresh_token", { body: { refresh_token: PLACEHOLDER }, cookie: "orq_rt=revoked" });
    expect(stale.status).toBe(400);
    expect(stale.headers.get("set-cookie")).toMatch(/^orq_rt=; .*Max-Age=0/);
  });

  it("clears the cookie at sign-out", async () => {
    const res = await call("/auth/v1/logout?scope=local", { cookie: "orq_rt=rt1", headers: { authorization: "Bearer at1" } });
    expect(res.status).toBe(204);
    expect(res.headers.get("set-cookie")).toMatch(/^orq_rt=; .*Max-Age=0/);
  });

  it("marks the cookie Secure when the visitor came over HTTPS through the proxy", async () => {
    const res = await call("/auth/v1/token?grant_type=password", { headers: { "x-forwarded-proto": "https" } });
    expect(res.headers.get("set-cookie")).toMatch(/; Secure$/);
  });

  it("leaves the cookie alone for the admin panel, which keeps its session in memory", async () => {
    const res = await call("/auth/v1/token?grant_type=password", { headers: { "x-orqestra-session": "memory" } });
    expect((await res.json()).refresh_token).toMatch(/^rt\d+$/);
    expect(res.headers.get("set-cookie")).toBeNull();
    // Its placeholder-free refresh goes through as sent; the app's placeholder is never swapped for it.
    const viaMemory = await call("/auth/v1/token?grant_type=refresh_token", { body: { refresh_token: PLACEHOLDER }, cookie: "orq_rt=rt1", headers: { "x-orqestra-session": "memory" } });
    expect(viaMemory.status).toBe(400);
  });

  it("serves the admin panel only where it is switched on", async () => {
    expect((await fetch(`http://127.0.0.1:${webPort}/admin/`)).status).toBe(404);
  });

  it("allows a few new accounts an hour per visitor; codes for existing accounts do not count", async () => {
    const from = { "x-forwarded-for": "203.0.113.7" };
    for (let i = 0; i < 5; i += 1) expect((await call("/auth/v1/otp", { body: { email: "a@b.test", create_user: false }, headers: from })).status).toBe(200);
    const made = [];
    for (let i = 0; i < 4; i += 1) made.push((await call("/auth/v1/signup", { body: { email: `n${i}@b.test`, password: "x" }, headers: from })).status);
    expect(made).toEqual([200, 200, 200, 429]);
    expect((await call("/auth/v1/otp", { body: { email: "c@b.test", create_user: true }, headers: from })).status).toBe(429);
    expect((await call("/auth/v1/signup", { body: { email: "z@b.test", password: "x" }, headers: { "x-forwarded-for": "198.51.100.2" } })).status).toBe(200);
  });
});
