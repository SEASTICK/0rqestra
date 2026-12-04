import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FetchLike } from "../connections/openai-compatible";
import { OpenAICompatibleAdapter } from "../connections/openai-compatible";
import type { ChatEvent } from "../providers/types";
import { ORQESTRA_AI_ID, OrqestraAI } from "./orqestra-ai";

// Work directly through Orqestra AI and through a person's own connection, end to end in the app's main process: a
// fake gateway (or provider) that answers with tool calls, the real Tool Engine, a real temporary folder. No network,
// no real model, no real sign-in (the token is a made-up string).

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-direct-")); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const sse = (events: unknown[]) => events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n";
const toolTurn = (name: string, args: unknown, charged = 1500) => sse([
  { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: `c_${name}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: null }] },
  { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 900, completion_tokens: 60 }, orqestra: { charged_micros: charged } },
]);

function fakeServer(turns: string[], models: unknown) {
  const sent: { url: string; body: Record<string, unknown> | null; headers: Record<string, string> }[] = [];
  let at = 0;
  const fetch: FetchLike = async (url, init) => {
    sent.push({ url, headers: init.headers, body: init.body ? (JSON.parse(init.body) as Record<string, unknown>) : null });
    const text = url.endsWith("/models") ? JSON.stringify(models) : turns[at++] ?? toolTurn("finish", { status: "done", summary: "Done." });
    return { ok: true, status: 200, headers: { get: () => null }, text: async () => text, body: new Response(text).body };
  };
  return { fetch, sent };
}

async function all(events: AsyncIterable<ChatEvent>): Promise<ChatEvent[]> {
  const out: ChatEvent[] = [];
  for await (const e of events) out.push(e);
  return out;
}

describe("Work directly with an API model", () => {
  it("Orqestra AI: the lead writes a file with tools through the gateway, paid per agent and task", async () => {
    const models = { data: [{ id: "claude-x", orqestra: { tools: true, vision: true, pdf: true, reasoning: false, input_per_million: 3, output_per_million: 15 } }, { id: "old-x", orqestra: { tools: false } }] };
    const gw = fakeServer([toolTurn("write_file", { path: "index.html", content: "<h1>Hej</h1>\n" }), toolTurn("finish", { status: "done", summary: "Made index.html. Not checked in a browser." })], models);
    const ai = new OrqestraAI({ backend: () => ({ url: "https://shop.supabase.co", publishableKey: "sb_publishable_test" }), token: async () => "test-token", fetch: gw.fetch });
    const events = await all(ai.chat({ provider: ORQESTRA_AI_ID, model: null, effort: null, history: [], text: "Make a page that says Hej", cwd: dir, workFolder: dir }).events);
    expect(fs.readFileSync(path.join(dir, "index.html"), "utf8")).toBe("<h1>Hej</h1>\n");
    const done = events.at(-1) as Extract<ChatEvent, { type: "completed" }>;
    expect(done.type).toBe("completed");
    expect(done.text).toContain("Made index.html. Not checked in a browser.");
    expect(done.text).toContain("Lead (claude-x): 2 steps");
    expect(done.usage).toMatchObject({ inputTokens: 1800, outputTokens: 120, chargedMicros: 3000 });
    expect(events.some((e) => e.type === "delta" && e.text.includes("› Wrote `index.html`"))).toBe(true);
    const turns = gw.sent.filter((s) => s.url.endsWith("/chat/completions"));
    expect(turns).toHaveLength(2);
    expect(turns[0]!.headers).toMatchObject({ authorization: "Bearer test-token", apikey: "sb_publishable_test" });
    expect(turns[0]!.body).toMatchObject({ model: "claude-x", metadata: { agent: "Lead", task: "main" }, tools: expect.arrayContaining([expect.objectContaining({ function: expect.objectContaining({ name: "write_file" }) })]) });
    // Run commands is off: no command tools are offered.
    expect(JSON.stringify(turns[0]!.body!.tools)).not.toContain("run_command");
  });

  it("Orqestra AI: refuses to work directly when none of its models can use tools", async () => {
    const gw = fakeServer([], { data: [{ id: "old-x", orqestra: { tools: false } }] });
    const ai = new OrqestraAI({ backend: () => ({ url: "https://shop.supabase.co", publishableKey: "sb_publishable_test" }), token: async () => "test-token", fetch: gw.fetch });
    const events = await all(ai.chat({ provider: ORQESTRA_AI_ID, model: null, effort: null, history: [], text: "x", cwd: dir, workFolder: dir }).events);
    expect(events.at(-1)).toMatchObject({ type: "failed", message: expect.stringContaining("can use tools") });
    expect(gw.sent.filter((s) => s.url.endsWith("/chat/completions"))).toEqual([]);
  });

  it("a person's own connection works directly with its own key, and nothing else is sent the key", async () => {
    const srv = fakeServer([toolTurn("write_file", { path: "a.txt", content: "a" }), toolTurn("finish", { status: "done", summary: "Wrote a.txt." })], {});
    const adapter = new OpenAICompatibleAdapter({
      id: "conn_mine", fetch: srv.fetch,
      endpoint: () => ({ baseUrl: "https://api.example.com/v1", wire: "chat", key: "test-key" }),
      status: () => ({ provider: "conn_mine", name: "My AI", installed: true, version: null, signedIn: true, plan: null, subscription: false, models: [{ id: "model-x", label: "model-x", efforts: [], isDefault: true }], limits: [], problem: null, authMethod: "api-key" }),
    });
    const events = await all(adapter.chat({ provider: "conn_mine", model: null, effort: null, history: [], text: "Write a.txt", cwd: dir, workFolder: dir }).events);
    expect(events.at(-1)).toMatchObject({ type: "completed", text: expect.stringContaining("Wrote a.txt.") });
    expect(fs.readFileSync(path.join(dir, "a.txt"), "utf8")).toBe("a");
    expect(srv.sent.every((s) => s.url === "https://api.example.com/v1/chat/completions" && s.headers.authorization === "Bearer test-key")).toBe(true);
    expect(srv.sent[0]!.body).not.toHaveProperty("metadata");
  });
});
