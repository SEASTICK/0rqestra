import type { FetchLike } from "./supabase-api";
import type { FakeSupabase } from "./fake-supabase.fixture";

// Supabase Auth's and our web server's volume limits, put in front of the stand-in server so a test or the classroom
// simulation (tools/classroom-sim) can see how the app copes. Everything is local: nothing here reaches a real project.
// Defaults follow Supabase's documentation (Auth rate limits, checked 19 Dec 2026): with custom SMTP 30 emails an hour for
// the whole project, one email request per address a minute, and 360 verifications an hour per IP with bursts of 30.
export interface ClassroomLimits {
  emailsPerHour: number;
  // The same address may ask for an email again after this many seconds.
  perAddressSeconds: number;
  verifyBurst: number;
  verifyPerHour: number;
  // Our web server (apps/web/server.mjs): sign-in, sign-up and email requests per visitor, and new accounts per hour. null: not behind it.
  web: { perMinute: number; accountsPerHour: number } | null;
}
export const SUPABASE_DEFAULTS: ClassroomLimits = { emailsPerHour: 30, perAddressSeconds: 60, verifyBurst: 30, verifyPerHour: 360, web: null };

export interface LimitCounts { served: number; refused: Record<string, number> }

// Every student is behind one network address, as in a classroom: the limits per IP then apply to all of them together.
export function limitedFetch(server: FakeSupabase, limits: ClassroomLimits, counts: LimitCounts = { served: 0, refused: {} }): { fetch: FetchLike; counts: LimitCounts } {
  const emails: number[] = [];
  const lastFor = new Map<string, number>();
  const webHits: number[] = [];
  const accounts: number[] = [];
  let tokens = limits.verifyBurst;
  let refilledAt = server.now;
  const refuse = (kind: string, status: number, body: unknown) => {
    counts.refused[kind] = (counts.refused[kind] ?? 0) + 1;
    const text = JSON.stringify(body);
    return { ok: false, status, text: async () => text };
  };
  const fetch: FetchLike = async (url, init) => {
    const path = new URL(url).pathname;
    const now = server.now;
    if (path.startsWith("/auth/v1/") && /\/(token|signup|otp|verify|recover|resend)$/.test(path)) {
      if (limits.web) {
        while (webHits.length && now - webHits[0]! >= 60_000) webHits.shift();
        if (webHits.length >= limits.web.perMinute) return refuse("web per minute", 429, { error: "too_many_requests", message: "Too many attempts. Wait a minute and try again." });
        webHits.push(now);
      }
      const body = typeof init.body === "string" && init.body ? (JSON.parse(init.body) as Record<string, unknown>) : {};
      const creates = path.endsWith("/signup") || (path.endsWith("/otp") && body.create_user === true);
      if (limits.web && creates) {
        while (accounts.length && now - accounts[0]! >= 3_600_000) accounts.shift();
        if (accounts.length >= limits.web.accountsPerHour) return refuse("web new accounts", 429, { error: "too_many_requests", message: "Too many new accounts from this network. Try again later." });
        accounts.push(now);
      }
      if (path.endsWith("/verify")) {
        tokens = Math.min(limits.verifyBurst, tokens + ((now - refilledAt) / 3_600_000) * limits.verifyPerHour);
        refilledAt = now;
        if (tokens < 1) return refuse("verify per IP", 429, { code: 429, error_code: "over_request_rate_limit", msg: "Request rate limit reached" });
        tokens -= 1;
      } else if (!path.endsWith("/token")) {
        const email = String(body.email ?? "");
        const last = lastFor.get(email);
        if (last !== undefined && now - last < limits.perAddressSeconds * 1000) {
          const wait = Math.ceil((limits.perAddressSeconds * 1000 - (now - last)) / 1000);
          return refuse("one address a minute", 429, { code: 429, error_code: "over_email_send_rate_limit", msg: `For security purposes, you can only request this after ${wait} seconds.` });
        }
        while (emails.length && now - emails[0]! >= 3_600_000) emails.shift();
        if (emails.length >= limits.emailsPerHour) return refuse("emails per hour", 429, { code: 429, error_code: "over_email_send_rate_limit", msg: "Email rate limit exceeded" });
        emails.push(now);
        lastFor.set(email, now);
      }
    }
    counts.served += 1;
    return server.fetch(url, init);
  };
  return { fetch, counts };
}
