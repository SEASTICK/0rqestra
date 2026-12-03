import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { classifyText, COPILOT, KIMI, TextCliAdapter } from "./text-cli.js";
import type { ChatEvent, ChatHandle, ChatRequest } from "./types.js";

const node = { path: process.execPath, viaCmd: false };
const fake = path.join(__dirname, "fake-text-cli.mjs");
let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-textcli-")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 }));

const adapter = (spec = COPILOT, extra: Record<string, string> = {}, more: Record<string, unknown> = {}) =>
  new TextCliAdapter(spec, { find: () => node, prefixArgs: [fake], env: { ...process.env, FAKE_LOG: path.join(dir, "log.jsonl"), GH_TOKEN: "x", GITHUB_TOKEN: "y", KIMI_API_KEY: "z", COPILOT_HOME: path.join(dir, "copilot-home"), ...extra }, stateFile: path.join(dir, "state.json"), ...more });
const request = (over: Partial<ChatRequest> = {}): ChatRequest => ({ provider: "copilot", model: null, effort: null, history: [], text: "Hej", cwd: dir, ...over });
async function collect(h: ChatHandle): Promise<ChatEvent[]> { const out: ChatEvent[] = []; for await (const e of h.events) out.push(e); return out; }
const calls = () => fs.readFileSync(path.join(dir, "log.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));

describe("Copilot and Kimi as text tools", () => {
  it("answers in text, keeps tokens and keys out of the process, and starts in the empty folder", async () => {
    const events = await collect(adapter().chat(request({ text: "Vad är fotosyntes?" })));
    expect(events.filter((e) => e.type === "delta").map((e) => (e as { text: string }).text).join("")).toBe("Hej från verktyget\n");
    expect(events.at(-1)).toMatchObject({ type: "completed", text: "Hej från verktyget" });
    const c = calls()[0];
    expect(c.tokenReached).toBe(false);
    expect(fs.realpathSync(c.cwd)).toBe(fs.realpathSync(dir));
    // Copilot: the prompt is the documented --prompt value, every tool is excluded, and nothing may run.
    expect(c.args.find((a: string) => a.startsWith("--prompt="))).toContain("Vad är fotosyntes?");
    expect(c.args).toEqual(expect.arrayContaining(["--silent", "--no-ask-user", "--deny-tool=shell", "--deny-tool=write", "--deny-tool=url"]));
    expect(c.args.find((a: string) => a.startsWith("--excluded-tools="))).toMatch(/bash.*edit.*web_fetch/);
    expect(c.args.join(" ")).not.toMatch(/--allow/);
    const kimi = await collect(adapter(KIMI).chat(request({ provider: "kimi" })));
    expect(kimi.at(-1)).toMatchObject({ type: "completed" });
    expect(calls()[1].args.slice(0, 1)).toEqual(["--prompt"]);
    expect(calls()[1].args).toEqual(expect.arrayContaining(["--output-format", "text"]));
    expect(calls()[1].kimiKeyReached).toBe(false);
  });

  it("reads Copilot's sign-in from its config, and otherwise needs a chat that worked", async () => {
    const home = path.join(dir, "copilot-home");
    expect(await adapter().status()).toMatchObject({ installed: true, signedIn: false, subscription: false, version: "1.2.3" });
    fs.mkdirSync(home);
    fs.writeFileSync(path.join(home, "config.json"), '// comment\n{"logged_in_users":[{"host":"https://github.com","login":"seastick"}],"last_logged_in_user":{"host":"https://github.com","login":"seastick"}}');
    expect(await adapter().status()).toMatchObject({ signedIn: true, subscription: true, plan: "@seastick", authMethod: "subscription", problem: null });
    fs.writeFileSync(path.join(home, "config.json"), '{"logged_in_users":[]}');
    const out = await adapter().status();
    expect(out).toMatchObject({ signedIn: false, problem: expect.stringMatching(/not signed in/i) });
    // Kimi has nothing local to read: a chat that worked is what proves it, and it is remembered.
    const k = adapter(KIMI);
    expect((await k.status()).signedIn).toBe(false);
    await collect(k.chat(request({ provider: "kimi" })));
    expect(await k.status()).toMatchObject({ signedIn: true, subscription: true });
    // A sign-in failure forgets it again.
    await collect(adapter(KIMI, { FAKE_MODE: "signedout" }).chat(request({ provider: "kimi" })));
    expect((await adapter(KIMI).status()).signedIn).toBe(false);
  });

  it("sorts failures: signed out, usage limit, crash, empty; and stops on request and when it goes silent", async () => {
    expect((await collect(adapter(COPILOT, { FAKE_MODE: "signedout" }).chat(request()))).at(-1)).toMatchObject({ type: "failed", reason: "not_signed_in" });
    expect((await collect(adapter(COPILOT, { FAKE_MODE: "quota" }).chat(request()))).at(-1)).toMatchObject({ type: "failed", reason: "usage_limit" });
    expect((await collect(adapter(COPILOT, { FAKE_MODE: "crash" }).chat(request()))).at(-1)).toMatchObject({ type: "failed", reason: "crashed" });
    expect((await collect(adapter(COPILOT, { FAKE_MODE: "empty" }).chat(request()))).at(-1)).toMatchObject({ type: "failed", message: expect.stringMatching(/nothing/) });
    const quiet = await collect(adapter(COPILOT, { FAKE_MODE: "stall" }, { idleMs: 300 }).chat(request()));
    expect(quiet.at(-1)).toMatchObject({ type: "failed", reason: "provider_error", message: expect.stringMatching(/waiting for an approval/) });
    const handle = adapter(COPILOT, { FAKE_MODE: "stall" }).chat(request());
    const seen: ChatEvent[] = [];
    for await (const e of handle.events) { seen.push(e); if (e.type === "delta") handle.stop(); }
    expect(seen.at(-1)).toMatchObject({ type: "cancelled" });
    expect(classifyText(KIMI, "Please log in with kimi login").reason).toBe("not_signed_in");
  });

  it("refuses pictures and over-long messages, and answers as not installed when the tool is missing", async () => {
    const png = path.join(dir, "p.png");
    fs.writeFileSync(png, "x");
    expect((await collect(adapter().chat(request({ attachments: [{ id: "a".repeat(24), name: "p.png", kind: "image", mediaType: "image/png", size: 1, path: png }] })))).at(-1)).toMatchObject({ type: "failed", message: expect.stringMatching(/pictures/) });
    expect((await collect(adapter().chat(request({ text: "x".repeat(25_000) })))).at(-1)).toMatchObject({ type: "failed", message: expect.stringMatching(/too long/) });
    const none = new TextCliAdapter(KIMI, { find: () => null });
    expect(await none.status()).toMatchObject({ installed: false, problem: expect.stringMatching(/not installed/) });
    expect((await collect(none.chat(request({ provider: "kimi" })))).at(-1)).toMatchObject({ type: "failed", reason: "not_installed" });
  });
  it("counts Kimi as signed in once its own login finished, until a chat says otherwise", async () => {
    const marker = path.join(dir, "kimi-signed-in.marker");
    const k = (mode = "ok") => adapter(KIMI, { FAKE_MODE: mode }, { signInMarker: marker, stateFile: path.join(dir, "state.json") });
    expect((await k().status()).signedIn).toBe(false);
    fs.writeFileSync(marker, "signed-in");
    expect(await k().status()).toMatchObject({ signedIn: true, problem: null });
    await collect(k("signedout").chat(request({ provider: "kimi" })));
    expect(fs.existsSync(marker)).toBe(false);
    expect((await k().status()).signedIn).toBe(false);
  });
  it("tries Kimi for Coding when Kimi's default model fails, and keeps using it", async () => {
    const k = adapter(KIMI, { FAKE_MODE: "k3only" });
    expect((await collect(k.chat(request({ provider: "kimi" })))).at(-1)).toMatchObject({ type: "completed" });
    const runs = calls();
    expect(runs).toHaveLength(2);
    expect(runs[0].args).not.toContain("--model");
    expect(runs[1].args).toEqual(expect.arrayContaining(["--model", "kimi-code/kimi-for-coding"]));
    await collect(k.chat(request({ provider: "kimi" })));
    expect(calls()).toHaveLength(3);
    expect(calls()[2].args).toEqual(expect.arrayContaining(["--model", "kimi-code/kimi-for-coding"]));
  });
});

describe("Kimi's own sign-in on disk", () => {
  it("counts a saved kimi-code credential, and says nothing when there is none", async () => {
    const fs = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");
    const { KIMI } = await import("./text-cli.js");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-kimi-"));
    expect(KIMI.localLogin({ KIMI_SHARE_DIR: dir })).toBeNull();
    fs.mkdirSync(path.join(dir, "credentials"));
    fs.writeFileSync(path.join(dir, "credentials", "kimi-code.json"), "{}");
    expect(KIMI.localLogin({ KIMI_SHARE_DIR: dir })).toEqual({ who: null });
  });
});

describe("Kimi Code as it is today", () => {
  it("finds the sign-in in Kimi Code's own folder (~/.kimi-code, or KIMI_CODE_HOME)", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "orq-kimi-code-"));
    try {
      expect(KIMI.localLogin({ KIMI_CODE_HOME: home, KIMI_SHARE_DIR: path.join(home, "none") })).toBeNull();
      fs.mkdirSync(path.join(home, "credentials"));
      fs.writeFileSync(path.join(home, "credentials", "oauth.json"), '{"x":1}');
      expect(KIMI.localLogin({ KIMI_CODE_HOME: home, KIMI_SHARE_DIR: path.join(home, "none") })).toEqual({ who: null });
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("says on Windows that Git for Windows is needed, and stops asking once Git Bash is there", async () => {
    const env = { ProgramFiles: path.join(dir, "pf"), PATH: "" };
    const kimi = (extra: Record<string, string> = {}) => adapter(KIMI, { ...env, ...extra }, { platform: "win32" });
    const missing = await kimi().status();
    expect(missing.problem).toMatch(/Git for Windows/);
    expect(missing.signedIn).toBe(false);
    const events = await collect(kimi().chat(request({ provider: "kimi" })));
    expect(events.at(-1)).toMatchObject({ type: "failed", reason: "not_installed" });
    fs.mkdirSync(path.join(dir, "pf", "Git", "bin"), { recursive: true });
    fs.writeFileSync(path.join(dir, "pf", "Git", "bin", "bash.exe"), "");
    expect((await kimi().status()).problem ?? "").not.toMatch(/Git for Windows/);
    // Not on other systems, and not for Copilot.
    expect((await adapter(KIMI, env, { platform: "darwin" }).status()).problem ?? "").not.toMatch(/Git/);
  });

  it("removes Kimi Code's bullet before each paragraph, but keeps list items", async () => {
    const events = await collect(adapter(KIMI, { FAKE_MODE: "bullets" }).chat(request({ provider: "kimi" })));
    expect(events.at(-1)).toMatchObject({ type: "completed", text: "Första stycket.\n\nAndra stycket:\n- en punkt i en lista" });
  });
});
