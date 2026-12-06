import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { PROJECT_REFS, readConfig } from "./config.js";
import { startFakeSupabase, type FakeSupabase } from "./fake-supabase.fixture.js";
import { LIVE_PATH } from "./protocol.js";
import { startLiveServer, type LiveServer } from "./server.js";
import { supabaseVerifier } from "./supabase-auth.js";

// Orqestra Dev and the customer app each have their own Live Event Server, with their own Supabase project, on the
// same droplet. A session of one environment must never be accepted by the other's server.

const P1 = "11111111-1111-4111-8111-111111111111";
const T1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ALICE = "a0000000-0000-4000-8000-000000000001";

const DEV = `https://${PROJECT_REFS.dev}.supabase.co`;
const COM = `https://${PROJECT_REFS.commercial}.supabase.co`;
const KEY = "sb_publishable_x";

describe("readConfig", () => {
  it("keeps the existing droplet's env file working: no LIVE_ENVIRONMENT means Orqestra Dev", () => {
    expect(readConfig({ SUPABASE_URL: DEV, SUPABASE_PUBLISHABLE_KEY: KEY })).toMatchObject({ config: { environment: "dev", supabaseUrl: DEV, port: 8080 } });
  });

  it("starts the customer app's server only with the customer project", () => {
    expect(readConfig({ LIVE_ENVIRONMENT: "commercial", SUPABASE_URL: COM, SUPABASE_PUBLISHABLE_KEY: KEY })).toMatchObject({ config: { environment: "commercial" } });
    expect(readConfig({ LIVE_ENVIRONMENT: "commercial", SUPABASE_URL: DEV, SUPABASE_PUBLISHABLE_KEY: KEY })).toEqual({ error: "SUPABASE_URL is the dev project, but LIVE_ENVIRONMENT is commercial." });
    expect(readConfig({ LIVE_ENVIRONMENT: "dev", SUPABASE_URL: COM, SUPABASE_PUBLISHABLE_KEY: KEY })).toEqual({ error: "SUPABASE_URL is the commercial project, but LIVE_ENVIRONMENT is dev." });
    expect(readConfig({ LIVE_ENVIRONMENT: "commercial", SUPABASE_URL: "https://someoneelse.supabase.co", SUPABASE_PUBLISHABLE_KEY: KEY })).toEqual({ error: "SUPABASE_URL is not the commercial project." });
  });

  it("refuses unknown environments, secret keys and bad addresses", () => {
    expect(readConfig({ LIVE_ENVIRONMENT: "prod", SUPABASE_URL: DEV, SUPABASE_PUBLISHABLE_KEY: KEY })).toHaveProperty("error");
    expect(readConfig({ SUPABASE_URL: DEV, SUPABASE_PUBLISHABLE_KEY: "sb_secret_abc" })).toHaveProperty("error");
    expect(readConfig({ SUPABASE_URL: "http://example.com", SUPABASE_PUBLISHABLE_KEY: KEY })).toHaveProperty("error");
    expect(readConfig({ SUPABASE_URL: DEV, SUPABASE_PUBLISHABLE_KEY: KEY, PORT: "99999" })).toHaveProperty("error");
  });
});

describe("two environments side by side", () => {
  const made: { supa: FakeSupabase; server: LiveServer }[] = [];
  const sockets: WebSocket[] = [];
  afterEach(async () => {
    for (const s of sockets.splice(0)) s.terminate();
    for (const m of made.splice(0)) {
      await m.server.close();
      await m.supa.close();
    }
  });

  async function env(environment: "dev" | "commercial") {
    const supa = await startFakeSupabase();
    supa.addProject(P1, T1);
    supa.setMember(T1, ALICE, "owner");
    const server = await startLiveServer({ verifier: supabaseVerifier({ url: supa.url, publishableKey: "sb_publishable_test" }), port: 0, host: "127.0.0.1", environment });
    made.push({ supa, server });
    return { supa, server };
  }

  // The first answer of the server to an "auth" frame: ready, or the error and the close.
  async function signIn(port: number, token: string): Promise<{ frame: Record<string, unknown> | null; code: number | null }> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${LIVE_PATH}`);
    sockets.push(ws);
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    return new Promise((resolve) => {
      let frame: Record<string, unknown> | null = null;
      ws.on("message", (d) => {
        frame = JSON.parse(d.toString()) as Record<string, unknown>;
        if (frame.type === "ready") resolve({ frame, code: null });
      });
      ws.on("close", (code) => resolve({ frame, code }));
      ws.send(JSON.stringify({ type: "auth", token }));
    });
  }

  it("each server accepts only its own environment's sessions, and says which environment it is", async () => {
    const dev = await env("dev");
    const com = await env("commercial");
    const devToken = dev.supa.token(ALICE);
    const comToken = com.supa.token(ALICE);

    expect((await signIn(dev.server.port, devToken)).frame).toMatchObject({ type: "ready", environment: "dev", userId: ALICE });
    expect((await signIn(com.server.port, comToken)).frame).toMatchObject({ type: "ready", environment: "commercial", userId: ALICE });

    // The same person's Dev session at the customer server, and the other way round: refused, without a "ready".
    const crossA = await signIn(com.server.port, devToken);
    const crossB = await signIn(dev.server.port, comToken);
    for (const r of [crossA, crossB]) {
      expect(r.frame?.type).not.toBe("ready");
      expect(r.code).toBe(4001);
    }
    // Refused from the token's issuer: the customer server never even asked its Supabase about the Dev token.
    expect(com.supa.requests.filter((q) => q.path === "/auth/v1/user")).toHaveLength(1);

    const health = async (port: number) => (await fetch(`http://127.0.0.1:${port}/healthz`)).json();
    expect(await health(dev.server.port)).toMatchObject({ ok: true, environment: "dev" });
    expect(await health(com.server.port)).toMatchObject({ ok: true, environment: "commercial" });
  });

  it("refuses another environment's session even without an issuer claim (Supabase does not know it)", async () => {
    const dev = await env("dev");
    const com = await env("commercial");
    const devToken = dev.supa.token(ALICE);
    const [h, p, sig] = devToken.split(".") as [string, string, string];
    const claims = JSON.parse(Buffer.from(p, "base64url").toString()) as Record<string, unknown>;
    delete claims.iss;
    const stripped = `${h}.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.${sig}`;
    const r = await signIn(com.server.port, stripped);
    expect(r.frame?.type).not.toBe("ready");
    expect(r.code).toBe(4001);
  });
});
