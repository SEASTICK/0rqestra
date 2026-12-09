import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gitRunner } from "./git-checkout";
import { LinkStore, SessionStore, type SecretBox } from "./local-store";
import { FakeSupabase } from "./fake-supabase.fixture";
import { TeamsService, passwordProblem, type TeamsView } from "./teams-service";

// The 0rqestra account with a password: register, sign in with password and then an email code,
// "Keep me logged in", password reset for accounts made with codes only, and sign-out. Against the
// stand-in for Supabase Auth (Confirm email on, as in both projects).

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orq-account-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const SERVER = "https://test.supabase.co";
const config = () => ({ ok: true as const, config: { url: SERVER, publishableKey: "sb_publishable_test", source: "test" } });
const PASSWORD = "Correct-horse-9";

// The system key store: `ready` is false until Electron's ready event (it then reports encryption unavailable).
function keyStore() {
  const state = { ready: true };
  const box: SecretBox = {
    available: () => state.ready,
    encrypt: (text) => Buffer.from(`enc:${Buffer.from(text).toString("base64")}`),
    decrypt: (data) => Buffer.from(data.toString().replace(/^enc:/, ""), "base64").toString(),
  };
  return { state, box };
}

function computer(server: FakeSupabase, now: () => number = () => server.now) {
  const dir = fs.mkdtempSync(path.join(tmp, "userdata-"));
  const keys = keyStore();
  const events: TeamsView[] = [];
  const make = () =>
    new TeamsService({
      config,
      fetch: server.fetch,
      sessions: new SessionStore(path.join(dir, "session.bin"), keys.box),
      links: new LinkStore(path.join(dir, "links.json")),
      git: gitRunner(() => process.env),
      emit: (v) => events.push(v),
      now,
    });
  const file = path.join(dir, "session.bin");
  return { dir, file, keys, events, service: make(), restart: make, saved: () => fs.existsSync(file) };
}

// Requests that would mean a code was asked for (or a sign-in made) instead of the saved session.
const signInRequests = (server: FakeSupabase) => server.requests.filter((r) => /\/auth\/v1\/(otp|verify|signup|recover|resend)|grant_type=password/.test(r.url));

describe("register", () => {
  let server: FakeSupabase;
  beforeEach(() => { server = new FakeSupabase(); });

  it("refuses passwords that do not match, and sends nothing", async () => {
    const a = computer(server);
    await expect(a.service.register("ann@example.test", "ann_p", PASSWORD, `${PASSWORD}x`)).rejects.toThrow(/do not match/);
    expect(passwordProblem(PASSWORD, "other-password")).toMatch(/do not match/);
    expect(server.requests.some((r) => r.url.includes("/auth/v1/signup"))).toBe(false);
    expect(a.service.view().status).toBe("signed_out");
  });

  it("refuses a weak password, and shows Supabase's own stricter rule", async () => {
    const a = computer(server);
    await expect(a.service.register("ann@example.test", "ann_p", "short1", "short1")).rejects.toThrow(/at least 8 characters/);
    await expect(a.service.register("ann@example.test", "ann_p", "        ", "        ")).rejects.toThrow(/only spaces/);
    await expect(a.service.register("ann@example.test", "ann_p", "x".repeat(73), "x".repeat(73))).rejects.toThrow(/at most 72/);
    expect(server.requests.some((r) => r.url.includes("/auth/v1/signup"))).toBe(false);
    server.minPassword = 12;
    await expect(a.service.register("ann@example.test", "ann_p", "eight-ch", "eight-ch")).rejects.toThrow(/stronger password.*at least 12/);
  });

  it("confirms the address with a code, then signs in with the username; the code page keeps the session", async () => {
    const a = computer(server);
    server.profiles.set("x", "taken_name");
    await expect(a.service.register("ann@example.test", "taken_name", PASSWORD, PASSWORD)).rejects.toThrow(/username is taken/);
    const sent = await a.service.register(" Ann@Example.test ", "@Ann_P", PASSWORD, PASSWORD);
    expect(sent).toMatchObject({ status: "code_sent", pendingEmail: "ann@example.test", pendingMode: "register" });
    // "Send a new code" sends the confirmation again (after the cooldown).
    await expect(a.service.resendCode()).rejects.toThrow(/in 60 seconds/);
    await expect(a.service.verifyCode("000000")).rejects.toThrow(/wrong or has expired/);
    const v = await a.service.verifyCode("123 456", { keep: true });
    expect(v).toMatchObject({ status: "signed_in", email: "ann@example.test", username: "ann_p", needsUsername: false, needsPassword: false });
    expect(server.confirmed.has("ann@example.test")).toBe(true);
    expect(a.saved()).toBe(true);
  });
});

describe("keep me logged in", () => {
  let server: FakeSupabase;
  beforeEach(() => { server = new FakeSupabase(); });

  async function registered(a: ReturnType<typeof computer>, keep = true) {
    await a.service.register("bo@example.test", "bo_k", PASSWORD, PASSWORD);
    return a.service.verifyCode("123456", { keep });
  }

  it("on: the session is saved and the next start signs in directly, with no password and no code", async () => {
    let now = server.now;
    const a = computer(server, () => now);
    await registered(a);
    await a.service.signOut();
    // Password, then the email code.
    await expect(a.service.signInWithPassword("bo@example.test", "wrong-password")).rejects.toThrow(/Wrong email or password/);
    const code = await a.service.signInWithPassword("bo@example.test", PASSWORD);
    expect(code).toMatchObject({ status: "code_sent", pendingMode: "sign_in", userId: null });
    expect(server.otpRequests.at(-1)).toEqual({ email: "bo@example.test", createUser: false });
    // The password's own session is ended at once; only the code's session signs in.
    expect(server.loggedOut).toHaveLength(2);
    expect((await a.service.verifyCode("123456", { keep: true })).status).toBe("signed_in");
    expect(a.saved()).toBe(true);

    const before = signInRequests(server).length;
    now += 3 * 3600_000; // hours later: the access token has expired
    const restarted = a.restart();
    expect(restarted.view()).toMatchObject({ status: "signed_in", email: "bo@example.test", sessionEnded: null });
    expect((await restarted.refresh()).status).toBe("signed_in");
    expect(server.requests.some((r) => r.url.includes("grant_type=refresh_token"))).toBe(true);
    expect(signInRequests(server).length).toBe(before);
    // The refreshed session is saved again, so the start after that also signs in directly.
    expect(a.restart().view().status).toBe("signed_in");
  });

  it("off: no session is saved, and after a restart the person signs in again", async () => {
    const a = computer(server);
    // A session kept earlier on this computer does not come back either.
    await registered(a, true);
    expect(a.saved()).toBe(true);
    await a.service.signOut();
    await a.service.signInWithPassword("bo@example.test", PASSWORD);
    const v = await a.service.verifyCode("123456", { keep: false });
    expect(v.status).toBe("signed_in");
    expect(a.saved()).toBe(false);
    // Still signed in while the app runs, also after the access token is refreshed.
    expect((await a.service.refresh()).status).toBe("signed_in");
    expect(a.saved()).toBe(false);
    expect(a.restart().view()).toMatchObject({ status: "signed_out", sessionEnded: null });
  });

  it("is not offered where the computer cannot encrypt the session", async () => {
    const a = computer(server);
    a.keys.state.ready = false;
    expect(a.service.view().rememberSession).toBe(false);
  });

  it("reads the saved session after Electron is ready, even if the app asked before", async () => {
    const a = computer(server);
    await registered(a);
    const early = a.restart();
    a.keys.state.ready = false; // a view before the ready event finds no encryption
    expect(early.view().status).toBe("signed_out");
    a.keys.state.ready = true;
    expect(early.view()).toMatchObject({ status: "signed_in", email: "bo@example.test" });
  });

  it("keeps the session through a rate-limited or offline refresh, and ends it only when Supabase refuses it", async () => {
    let now = server.now;
    const a = computer(server, () => now);
    await registered(a);
    now += 2 * 3600_000;
    server.rateLimited = true;
    expect((await a.service.refresh()).status).toBe("signed_in");
    expect(a.saved()).toBe(true);
    server.rateLimited = false;
    server.refreshTokens.clear();
    const v = await a.service.refresh();
    expect(v).toMatchObject({ status: "signed_out" });
    expect(v.sessionEnded).toMatch(/session has ended/);
    expect(a.saved()).toBe(false);
  });
});

describe("sign-out", () => {
  it("removes the saved session and ends it on the server, also with an expired access token", async () => {
    const server = new FakeSupabase();
    let now = server.now;
    const a = computer(server, () => now);
    await a.service.register("cy@example.test", "cy_k", PASSWORD, PASSWORD);
    await a.service.verifyCode("123456");
    expect(a.saved()).toBe(true);
    now += 2 * 3600_000;
    const out = await a.service.signOut();
    expect(out).toMatchObject({ status: "signed_out", email: null });
    expect(a.saved()).toBe(false);
    expect(server.loggedOut).toHaveLength(1);
    expect(a.restart().view().status).toBe("signed_out");
  });
});

describe("accounts made with codes only, and forgotten passwords", () => {
  it("sets a password with a reset code, then signs in with it", async () => {
    const server = new FakeSupabase();
    const a = computer(server);
    // An account from before passwords.
    await a.service.sendCode("old@example.test", { mode: "register", username: "old_one" });
    await a.service.verifyCode("123456");
    await a.service.signOut();
    await expect(a.service.signInWithPassword("old@example.test", PASSWORD)).rejects.toThrow(/Forgot password/);
    expect(await a.service.requestPasswordReset("old@example.test")).toMatchObject({ status: "code_sent", pendingMode: "recovery" });
    const v = await a.service.verifyCode("123456", { keep: true });
    expect(v).toMatchObject({ status: "signed_in", needsPassword: true, username: "old_one" });
    await expect(a.service.setPassword(PASSWORD, "different-one")).rejects.toThrow(/do not match/);
    await expect(a.service.setPassword("short", "short")).rejects.toThrow(/at least 8/);
    expect((await a.service.setPassword(PASSWORD, PASSWORD)).needsPassword).toBe(false);
    await a.service.signOut();
    await a.service.signInWithPassword("old@example.test", PASSWORD);
    expect((await a.service.verifyCode("123456")).status).toBe("signed_in");
  });

  it("sends the confirmation code again when an unconfirmed account signs in", async () => {
    const server = new FakeSupabase();
    const a = computer(server);
    await a.service.register("new@example.test", "new_one", PASSWORD, PASSWORD);
    a.service.cancelCode();
    expect(await a.service.signInWithPassword("new@example.test", PASSWORD)).toMatchObject({ status: "code_sent", pendingMode: "register" });
    expect((await a.service.verifyCode("123456")).status).toBe("signed_in");
  });
});

describe("a password never reaches the window or the logs", () => {
  const spies: ReturnType<typeof vi.spyOn>[] = [];
  afterEach(() => { for (const s of spies.splice(0)) s.mockRestore(); });

  it("is not in any view, event, error, log line or saved file", async () => {
    const logged: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug", "trace"] as const) {
      spies.push(vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { logged.push(args.map((x) => (x instanceof Error ? `${x.message} ${x.stack}` : typeof x === "string" ? x : JSON.stringify(x))).join(" ")); }));
    }
    const server = new FakeSupabase();
    const a = computer(server);
    const secret = "Unique-Secret-Pw-4711";
    const shown: unknown[] = [];
    const attempt = async (fn: () => Promise<TeamsView>) => {
      try { shown.push(await fn()); } catch (e) { shown.push((e as Error).message, String((e as Error).cause ?? "")); }
    };
    await attempt(() => a.service.register("dee@example.test", "dee_k", secret, `${secret}!`));
    await attempt(() => a.service.register("dee@example.test", "dee_k", secret, secret));
    await attempt(() => a.service.verifyCode("123456"));
    await attempt(() => a.service.signOut());
    await attempt(() => a.service.signInWithPassword("dee@example.test", `${secret}-wrong`));
    await attempt(() => a.service.signInWithPassword("dee@example.test", secret));
    await attempt(() => a.service.verifyCode("123456"));
    await attempt(() => a.service.setPassword(`${secret}2`, `${secret}2`));
    const everything = JSON.stringify({ shown, events: a.events, logged, file: a.keys.box.decrypt(fs.readFileSync(a.file)), dir: fs.readdirSync(a.dir).map((f) => fs.readFileSync(path.join(a.dir, f)).toString()) });
    expect(everything).not.toContain("Unique-Secret-Pw");
    expect(a.service.view().status).toBe("signed_in");
  });

  it("goes from the preload straight to the main process, with no logging there", () => {
    const preload = fs.readFileSync(path.join(__dirname, "..", "..", "preload", "preload.ts"), "utf8");
    const lines = preload.split("\n").filter((l) => /password/i.test(l));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line).not.toMatch(/console\.|localStorage|sessionStorage/);
    const ipc = fs.readFileSync(path.join(__dirname, "teams-ipc.ts"), "utf8");
    const handlers = ipc.slice(ipc.indexOf('"teams:register"'), ipc.indexOf('"teams:verify-code"'));
    expect(handlers).not.toMatch(/console\.|log\(/);
  });
});
