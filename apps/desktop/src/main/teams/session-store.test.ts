import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SessionStore } from "./local-store";

// A customer app that was built against another backend (commercial-v0.1.46 used Orqestra Dev's) and then updates to
// a build with its own backend: the old sign-in belongs to the old backend and is never used with the new one.

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-session-")); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const box = { available: () => true, encrypt: (t: string) => Buffer.from(t, "utf8"), decrypt: (b: Buffer) => b.toString("utf8") };
const session = { accessToken: "a", refreshToken: "r", expiresAt: 1, user: { id: "u1", email: "ann@example.com", displayName: null } };

describe("a saved sign-in", () => {
  it("is only used with the backend it was made for", () => {
    const store = new SessionStore(path.join(dir, "session.bin"), box);
    store.save("https://wlwspolislzdkdqukdfd.supabase.co", session);
    expect(store.load("https://wlwspolislzdkdqukdfd.supabase.co")).toMatchObject({ user: { id: "u1" } });
    expect(store.load("https://new-customer-project.supabase.co")).toBeNull();
  });
});

describe("the web app's saved sign-in", () => {
  it("keeps who is signed in but no token: the refresh token is in the server's HttpOnly cookie", () => {
    const store = new SessionStore(path.join(dir, "session.bin"), box, { tokensOnServer: true });
    store.save("https://pcvfhmoedimxzpvsybkh.supabase.co", { ...session, accessToken: "eyJ.secret.token", refreshToken: "httponly", expiresAt: Date.now() + 3_600_000 });
    const raw = fs.readFileSync(path.join(dir, "session.bin"), "utf8");
    expect(raw).not.toContain("eyJ.secret.token");
    // Loaded at the next start: expired at once, so the first request refreshes through the cookie.
    expect(store.load("https://pcvfhmoedimxzpvsybkh.supabase.co")).toEqual({ accessToken: "", refreshToken: "httponly", expiresAt: 0, user: session.user });
  });
});
