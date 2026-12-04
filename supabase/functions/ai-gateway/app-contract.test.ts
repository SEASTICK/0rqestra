import { describe, expect, it } from "vitest";
import { OrqestraAI } from "../../../apps/desktop/src/main/orqestra-ai/orqestra-ai";
import type { FetchLike } from "../../../apps/desktop/src/main/connections/openai-compatible";
import type { ChatEvent } from "../../../apps/desktop/src/main/providers/types";
import { configFrom, handle, modelList, type Database, type Fetch, type Outcome } from "./core.ts";

// The desktop app's Orqestra AI against the gateway's real logic (core.ts): only the AI company and the database are
// fakes. This checks that the two halves speak the same format, streamed, refused and stopped.
const ENV: Record<string, string> = { GATEWAY_ENABLED: "true", GATEWAY_RATES: JSON.stringify({ "claude-x": { provider: "anthropic", input: 3, output: 15 } }), ANTHROPIC_API_KEY: "test-a" };
const config = configFrom((n) => ENV[n]);

function anthropic(text: string[], hang?: AbortSignal): ReadableStream<Uint8Array> {
  const events = [
    { type: "message_start", message: { usage: { input_tokens: 40, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 1 } } },
    ...text.map((t) => ({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: t } })),
    ...(hang ? [] : [{ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 6 } }, { type: "message_stop" }]),
  ];
  const bytes = new TextEncoder().encode(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""));
  return new ReadableStream({
    start(c) {
      c.enqueue(bytes);
      if (hang) hang.addEventListener("abort", () => c.error(new DOMException("aborted", "AbortError")));
      else c.close();
    },
  });
}

function setup(opts: { refuse?: string; hang?: boolean } = {}) {
  const settled: { outcome: Outcome; charged: number }[] = [];
  const db: Database = {
    reserve: async () => (opts.refuse ? { ok: false, reason: opts.refuse } : { ok: true, hold_id: "h1", balance_micros: 1_000_000 }),
    settle: async (_h, outcome, _u, _c, charged) => {
      settled.push({ outcome, charged });
      return { settled: true, balance_micros: 1_000_000 - charged };
    },
  };
  const company: Fetch = async (_url, init) => ({ ok: true, status: 200, body: anthropic(["Hej", " då"], opts.hang ? init.signal : undefined) });
  // What Supabase would do: route to the function, which answers like index.ts.
  const app: FetchLike = async (url, init) => {
    const reply = url.endsWith("/models")
      ? { status: 200, body: modelList(config) }
      : await handle("u1", JSON.parse(init.body ?? "{}"), { config, db, fetch: company, ...(init.signal ? { signal: init.signal } : {}), sleep: async () => {} });
    const body = "stream" in reply ? reply.stream : null;
    const text = "body" in reply ? JSON.stringify(reply.body) : "";
    return { ok: reply.status < 300, status: reply.status, headers: { get: () => (body ? "text/event-stream" : "application/json") }, text: async () => text, body };
  };
  const ai = new OrqestraAI({ backend: () => ({ url: "https://shop123.supabase.co", publishableKey: "sb_publishable_test" }), token: async () => "test-token", fetch: app });
  return { ai, settled };
}

async function all(h: { events: AsyncIterable<ChatEvent> }, stopOnDelta?: () => void) {
  const out: ChatEvent[] = [];
  for await (const e of h.events) {
    out.push(e);
    if (e.type === "delta") stopOnDelta?.();
  }
  return out;
}

describe("the app and the gateway together", () => {
  it("lists the model, streams the answer and reports what was charged", async () => {
    const { ai, settled } = setup();
    await ai.refresh();
    expect(ai.status().models.map((m) => m.id)).toEqual(["claude-x"]);
    const got = await all(ai.chat({ provider: "conn_orqestraai", model: null, effort: null, history: [], text: "Hej", cwd: "/tmp", raw: true }));
    const cost = Math.ceil(40 * 3 + 6 * 15);
    expect(got).toEqual([
      { type: "started", model: "claude-x" },
      { type: "delta", text: "Hej" },
      { type: "delta", text: " då" },
      { type: "completed", text: "Hej då", usage: { inputTokens: 40, outputTokens: 6, cachedInputTokens: 0, chargedMicros: cost }, limits: [] },
    ]);
    expect(settled).toEqual([{ outcome: "ok", charged: cost }]);
  });
  it("shows the gateway's refusal in plain words", async () => {
    const { ai } = setup({ refuse: "no_credits" });
    const got = await all(ai.chat({ provider: "conn_orqestraai", model: null, effort: null, history: [], text: "Hej", cwd: "/tmp", raw: true }));
    expect(got).toEqual([expect.objectContaining({ type: "failed", reason: "usage_limit", message: expect.stringContaining("used up") })]);
  });
  it("Stop in the app stops the AI company's answer, and the gateway settles it as cancelled", async () => {
    const { ai, settled } = setup({ hang: true });
    const h = ai.chat({ provider: "conn_orqestraai", model: null, effort: null, history: [], text: "Hej", cwd: "/tmp", raw: true });
    const got = await all(h, () => h.stop());
    expect(got.at(-1)).toMatchObject({ type: "cancelled" });
    for (let i = 0; i < 20 && !settled.length; i++) await new Promise((r) => setTimeout(r, 5));
    expect(settled).toEqual([{ outcome: "cancelled", charged: expect.any(Number) }]);
    expect(settled[0]!.charged).toBeGreaterThan(0);
  });
});
