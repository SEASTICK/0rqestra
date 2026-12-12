// Rules for the web server's forwarding to Supabase (server.mjs), kept apart so they can be tested.

// Only the parts of Supabase the app uses: sign-in, the database API, Edge Functions and file storage.
// Everything else (for example /auth/v1/admin, /pg, /graphql) is refused before it leaves this server.
const ALLOWED = [/^\/auth\/v1\/(token|signup|otp|verify|recover|user|logout|resend|settings|health)(\/|$|\?)/, /^\/rest\/v1\//, /^\/functions\/v1\/[a-z0-9-]+(\/|$|\?)/, /^\/storage\/v1\/object\//];

export function allowedPath(path) {
  if (typeof path !== "string" || !path.startsWith("/") || path.includes("..") || path.includes("\\") || /%2e|%2f|%5c/i.test(path)) return false;
  return ALLOWED.some((rule) => rule.test(path));
}

// Sign-in, sign-up and e-mail requests per client address. Behind one server, Supabase sees every visitor as one
// address, so its own limits would let one visitor use them up for all; this limit is per visitor.
export const SENSITIVE = /^\/auth\/v1\/(token|signup|otp|verify|recover|resend)(\/|$|\?)/;

// Whether a request creates an account: a sign-up with a password, or a code sent with create_user.
export function createsAccount(path, body) {
  if (/^\/auth\/v1\/signup(\/|$|\?)/.test(path)) return true;
  if (!/^\/auth\/v1\/otp(\/|$|\?)/.test(path)) return false;
  try {
    return JSON.parse(Buffer.from(body ?? []).toString("utf8"))?.create_user === true;
  } catch {
    return false;
  }
}

export class RateLimit {
  constructor({ limit = 20, windowMs = 60_000, now = Date.now, max = 10_000 } = {}) {
    Object.assign(this, { limit, windowMs, now, max });
    this.hits = new Map();
  }
  allow(key) {
    const t = this.now();
    const recent = (this.hits.get(key) ?? []).filter((at) => t - at < this.windowMs);
    if (recent.length >= this.limit) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(t);
    this.hits.delete(key);
    this.hits.set(key, recent);
    if (this.hits.size > this.max) this.hits.delete(this.hits.keys().next().value);
    return true;
  }
}

// The visitor's address. Behind a proxy this server trusts (ORQESTRA_TRUST_PROXY=1), the last address that proxy
// added; otherwise the connection's own.
export function clientAddress(req, trustProxy) {
  if (trustProxy) {
    const forwarded = String(req.headers["x-forwarded-for"] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    if (forwarded.length) return forwarded[forwarded.length - 1];
  }
  return req.socket?.remoteAddress ?? "unknown";
}
