// The web app's server: serves apps/web/dist and forwards /supabase/* to the one Supabase project this
// site uses (Edge Functions do not answer the browser's cross-origin checks, so the page calls this site).
// It only forwards to that project, adds no credentials of its own, and keeps nothing.
//
//   ORQESTRA_SUPABASE_URL=https://<ref>.supabase.co ORQESTRA_SUPABASE_PUBLISHABLE_KEY=sb_publishable_... node apps/web/server.mjs
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { RateLimit, SENSITIVE, allowedPath, clientAddress, createsAccount } from "./src/server/proxy-rules.mjs";
import { NO_SESSION, clearCookie, isLogout, isRefresh, issuesSession, refreshBody, secureRequest, setCookie, withdrawRefresh } from "./src/server/session-cookie.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
// The app is served at /app/, the website (apps/web/site) at /.
const dist = path.join(here, "dist");
const site = path.join(here, "site");
// The admin panel (apps/web/admin), only where it is switched on: Philip's own computer, or the private test.
const admin = path.join(here, "admin");
const adminOn = process.env.ORQESTRA_WEB_ADMIN === "1";
// "Continue with Google" on the account screen. Off by default: turn it on only once Google is set up in the
// Supabase project (provider, client and redirect allowlist; docs/google-inloggning.md).
const googleSignIn = process.env.ORQESTRA_GOOGLE_SIGN_IN === "1";
const port = Number(process.env.PORT || 8787);
const supabaseUrl = (process.env.ORQESTRA_SUPABASE_URL || "").replace(/\/+$/, "");
const publishableKey = process.env.ORQESTRA_SUPABASE_PUBLISHABLE_KEY || "";
if (!/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(supabaseUrl) && !/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(supabaseUrl)) {
  console.error("Set ORQESTRA_SUPABASE_URL to the project URL (https://<ref>.supabase.co).");
  process.exit(1);
}
if (!publishableKey.startsWith("sb_publishable_") && !publishableKey.startsWith("eyJ")) {
  console.error("Set ORQESTRA_SUPABASE_PUBLISHABLE_KEY to the project's publishable key.");
  process.exit(1);
}
// The deploy tool (deploy/orqestra-web-deploy) writes version.txt (gh-<commit>), so a deploy can see that the new
// release is the one answering.
const version = process.env.ORQESTRA_WEB_VERSION || (() => {
  try {
    const v = fs.readFileSync(path.join(here, "version.txt"), "utf8").trim();
    if (/^[A-Za-z0-9._-]{1,64}$/.test(v)) return v;
  } catch {
    // no version.txt: an install by hand
  }
  try {
    return JSON.parse(fs.readFileSync(path.join(dist, "..", "..", "desktop", "package.json"), "utf8")).version;
  } catch {
    return "web";
  }
})();
const realtime = supabaseUrl.replace(/^http/, "ws");

const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".png": "image/png", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".txt": "text/plain; charset=utf-8", ".map": "application/json" };
const security = {
  "content-security-policy": `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; base-uri 'none'; form-action 'none'; connect-src 'self' ${realtime}; object-src 'none'; frame-ancestors 'none'`,
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cross-origin-opener-policy": "same-origin",
  "strict-transport-security": "max-age=31536000",
  "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=()",
};
const trustProxy = process.env.ORQESTRA_TRUST_PROXY === "1";
// Sign-in, sign-up, email and code requests per visitor a minute. A class behind one network address shares it: raise it for the event
// (docs/klassrumsinloggning.md), then set it back.
const authLimit = new RateLimit({ limit: Number(process.env.ORQESTRA_WEB_AUTH_PER_MINUTE) || 20, windowMs: 60_000 });
// New accounts per visitor: a few an hour is plenty for a person, and slows down mass registration.
const signupLimit = new RateLimit({ limit: Number(process.env.ORQESTRA_WEB_SIGNUPS_PER_HOUR || 5), windowMs: 3_600_000 });
// Only what a browser request to the backend needs goes on; cookies and the site's own headers do not.
const FORWARD = ["authorization", "apikey", "content-type", "accept", "x-client-info", "prefer", "range", "accept-profile", "content-profile"];

// Requests to the backend are small (chat text, images and PDFs as data); larger ones are refused.
const MAX_BODY = 32 * 1024 * 1024;
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error("request too large"));
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function forward(req, res) {
  const rest = req.url.slice("/supabase".length);
  if (!allowedPath(rest)) {
    res.writeHead(404, { "content-type": "application/json", "x-content-type-options": "nosniff" });
    res.end(JSON.stringify({ error: "not_found" }));
    return;
  }
  const visitor = clientAddress(req, trustProxy);
  if (SENSITIVE.test(rest) && !authLimit.allow(visitor)) {
    res.writeHead(429, { "content-type": "application/json", "x-content-type-options": "nosniff", "retry-after": "60" });
    res.end(JSON.stringify({ error: "too_many_requests", message: "Too many attempts. Wait a minute and try again." }));
    return;
  }
  const secure = secureRequest(req, trustProxy);
  // The admin panel keeps its own session in memory and leaves the app's cookie alone.
  const cookieSession = req.headers["x-orqestra-session"] !== "memory";
  const target = supabaseUrl + rest;
  const headers = {};
  for (const name of FORWARD) if (req.headers[name]) headers[name] = req.headers[name];
  const controller = new AbortController();
  res.on("close", () => controller.abort());
  const started = Date.now();
  try {
    let body = req.method === "GET" || req.method === "HEAD" ? undefined : await readBody(req);
    if (req.method === "POST" && createsAccount(rest, body) && !signupLimit.allow(visitor)) {
      res.writeHead(429, { "content-type": "application/json", "x-content-type-options": "nosniff", "retry-after": "3600" });
      res.end(JSON.stringify({ error: "too_many_requests", message: "Too many new accounts from this network. Try again later." }));
      return;
    }
    if (cookieSession && req.method === "POST" && isRefresh(rest)) {
      body = refreshBody(body, req.headers.cookie);
      if (body === null) {
        res.writeHead(400, { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff", "set-cookie": clearCookie(secure) });
        res.end(NO_SESSION);
        return;
      }
    }
    const upstream = await fetch(target, { method: req.method, headers, body, signal: controller.signal });
    const out = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
    for (const [name, value] of upstream.headers) if (["content-type", "content-range", "x-orqestra-cost-micros"].includes(name) || name.startsWith("x-orqestra-")) out[name] = value;
    // The session's refresh token goes into the HttpOnly cookie, never to the page (src/server/session-cookie.mjs).
    if (cookieSession && req.method === "POST" && issuesSession(rest)) {
      const { text, token } = withdrawRefresh(await upstream.text());
      if (token) out["set-cookie"] = setCookie(token, secure);
      else if (isRefresh(rest) && [400, 401, 403].includes(upstream.status)) out["set-cookie"] = clearCookie(secure);
      res.writeHead(upstream.status, out);
      res.end(text);
      return;
    }
    if (cookieSession && isLogout(rest)) out["set-cookie"] = clearCookie(secure);
    res.writeHead(upstream.status, out);
    if (process.env.ORQESTRA_WEB_LOG) {
      console.log(`${req.method} ${req.url.split("?")[0]} ${upstream.status} ${Date.now() - started}ms`);
      res.on("finish", () => console.log(`  done ${req.url.split("?")[0]} ${Date.now() - started}ms`));
    }
    if (upstream.body) Readable.fromWeb(upstream.body).pipe(res);
    else res.end();
  } catch (error) {
    if (process.env.ORQESTRA_WEB_LOG) console.log(`${req.method} ${req.url.split("?")[0]} failed ${Date.now() - started}ms ${error?.message}`);
    if (!res.headersSent) res.writeHead(502, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "backend_unreachable" }));
  }
}

function serveFile(req, res) {
  const url = new URL(req.url, "http://site");
  if (url.pathname === "/app" || (adminOn && url.pathname === "/admin")) {
    res.writeHead(301, { ...security, location: `${url.pathname}/` });
    res.end();
    return;
  }
  const inApp = url.pathname.startsWith("/app/");
  const inAdmin = adminOn && url.pathname.startsWith("/admin/");
  const base = inApp ? dist : inAdmin ? admin : site;
  const pathname = inApp ? url.pathname.slice("/app".length) : inAdmin ? url.pathname.slice("/admin".length) : url.pathname;
  if (inApp && pathname === "/config.js") {
    res.writeHead(200, { ...security, "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" });
    res.end(`window.__ORQESTRA_WEB__=${JSON.stringify({ supabaseUrl, publishableKey, version, ...(googleSignIn ? { googleSignIn: true } : {}) })};`);
    return;
  }
  let rel;
  try {
    rel = decodeURIComponent(pathname === "/" ? "/index.html" : pathname);
  } catch {
    rel = "/missing";
  }
  const file = path.resolve(base, "." + rel);
  if (!file.startsWith(base + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404, { ...security, "content-type": "text/plain" });
    res.end("Not found");
    return;
  }
  res.writeHead(200, { ...security, "content-type": types[path.extname(file)] || "application/octet-stream", "cache-control": rel === "/index.html" ? "no-store" : "public, max-age=300" });
  fs.createReadStream(file).pipe(res);
}

http
  .createServer((req, res) => {
    if (req.url.startsWith("/supabase/")) void forward(req, res);
    else if (req.method === "GET" || req.method === "HEAD") serveFile(req, res);
    else {
      res.writeHead(405);
      res.end();
    }
  })
  .listen(port, () => console.log(`Orqestra web: http://localhost:${port}`));
