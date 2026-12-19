import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { gitRunner } from "./git-checkout";
import { LinkStore, SessionStore, type SecretBox } from "./local-store";
import { FakeSupabase } from "./fake-supabase.fixture";
import { SUPABASE_DEFAULTS, limitedFetch } from "./classroom-limits.fixture";
import { SupabaseError } from "./supabase-api";
import { BUSY_RETRY_SECONDS, TeamsService, busyNotice, friendlyError } from "./teams-service";

// What a person sees when email or sign-in is busy: plain words, one next step, the email kept, and nothing about whether an address has an account.

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orq-busy-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
const box: SecretBox = { available: () => true, encrypt: (t) => Buffer.from(t), decrypt: (d) => d.toString() };
const config = () => ({ ok: true as const, config: { url: "https://test.supabase.co", publishableKey: "sb_publishable_test", source: "test" } });
const PASSWORD = "Correct-horse-9";

function computer(server: FakeSupabase, fetch = server.fetch) {
  const dir = fs.mkdtempSync(path.join(tmp, "u-"));
  return new TeamsService({ config, fetch, sessions: new SessionStore(path.join(dir, "s.bin"), box), links: new LinkStore(path.join(dir, "l.json")), git: gitRunner(() => process.env), emit: () => {}, now: () => server.now });
}
const err = (status: number, code: string, message: string) => new SupabaseError(message, status, code);

describe("busy notices", () => {
  it("says when email is slow, in plain words with the wait", () => {
    expect(busyNotice(err(429, "over_email_send_rate_limit", "Email rate limit exceeded"))?.message).toBe(`Many people are signing up right now, so email is slow. We will retry in ${BUSY_RETRY_SECONDS} seconds.`);
    expect(busyNotice(err(429, "over_request_rate_limit", "Request rate limit reached"))?.message).toMatch(/Many people are signing in right now\. We will retry in 30 seconds\.$/);
    expect(busyNotice(err(429, "over_email_send_rate_limit", "For security purposes, you can only request this after 42 seconds."))).toMatchObject({ seconds: 42 });
  });
  it("does not retry an hour-long limit, and does not show the friend-request text for the web server's 429", () => {
    const web = err(429, "too_many_requests", "Too many new accounts from this network. Try again later.");
    expect(busyNotice(web)).toBeNull();
    expect(friendlyError(web)).toMatch(/in an hour, or from another network/);
    expect(friendlyError(err(429, "too_many_requests", "Too many attempts. Wait a minute and try again."))).not.toMatch(/friend/);
    expect(busyNotice(err(400, "otp_expired", "Token has expired or is invalid"))).toBeNull();
  });
  it("gives a wrong or old code one next step", () => {
    expect(friendlyError(err(403, "otp_expired", "Token has expired or is invalid"))).toMatch(/Type it again.*Send a new code/);
  });
});

describe("a busy server", () => {
  it("keeps the pending email, and says the same for an address with an account and one without", async () => {
    const server = new FakeSupabase();
    server.users.set("old@example.test", "u1");
    const { fetch } = limitedFetch(server, { ...SUPABASE_DEFAULTS, emailsPerHour: 0 });
    const a = computer(server, fetch);
    const known = await a.sendCode("old@example.test").catch((e: Error) => e.message);
    const unknown = await a.sendCode("new@example.test", { mode: "register", username: "new_one" }).catch((e: Error) => e.message);
    expect(known).toBe(unknown);
    expect(known).toMatch(/We will retry in 30 seconds\.$/);
    expect(a.view().resendAt).toBe(server.now + 30_000);
  });
  it("keeps the code step and the email when the check is refused, and works when retried", async () => {
    const server = new FakeSupabase();
    const { fetch } = limitedFetch(server, { ...SUPABASE_DEFAULTS, verifyBurst: 0 });
    const a = computer(server, fetch);
    await a.register("ann@example.test", "ann_p", PASSWORD, PASSWORD);
    await expect(a.verifyCode("123456")).rejects.toThrow(/Many people are signing in right now\. We will retry in 30 seconds\.$/);
    expect(a.view()).toMatchObject({ status: "code_sent", pendingEmail: "ann@example.test" });
    const ok = computer(server);
    await ok.register("bo@example.test", "bo_p", PASSWORD, PASSWORD);
    expect((await ok.verifyCode("123456")).status).toBe("signed_in");
  });
});
