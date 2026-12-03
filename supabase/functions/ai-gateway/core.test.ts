import { describe, expect, it } from "vitest";
import { chargeFor, configFrom, handle, inputBound, maxProviderMicros, modelList, parseRates, parseRequest, providerMicros, type Database, type Fetch, type GatewayConfig, type Outcome, type Reply, type Usage } from "./core.ts";

// A fake AI company and a fake database: no real requests, no real keys. Rates are made-up test numbers, in USD per
// million tokens.
const RATES = JSON.stringify({
  "claude-x": { provider: "anthropic", input: 3, output: 15 },
  "gpt-x": { provider: "openai", input: 1.25, output: 10, cache_read: 0.125 },
  "tiny-x": { provider: "openai", input: 0.05, output: 0.4 },
  "bad model!": { provider: "anthropic", input: 1, output: 1 },
  "other-x": { provider: "other", input: 1, output: 1 },
});
const ENV: Record<string, string> = { GATEWAY_ENABLED: "true", GATEWAY_RATES: RATES, ANTHROPIC_API_KEY: "test-a", OPENAI_API_KEY: "test-o" };
const config = (over: Partial<GatewayConfig> = {}, env: Record<string, string> = {}): GatewayConfig => ({ ...configFrom((n) => ({ ...ENV, ...env })[n]), ...over });
const noSleep = async () => {};

interface Settled { hold: string; outcome: Outcome; usage: Usage; cost: number; charged: number }

function fakeDb(balance = 1_000_000, opts: { settleFailures?: number; refuse?: string } = {}) {
  const reserved: { micros: number; providerMicros: number; provider: string; model: string; project: string | null }[] = [];
  const settled: Settled[] = [];
  const holds = new Map<string, number>();
  let left = balance;
  let failures = opts.settleFailures ?? 0;
  const db: Database = {
    async reserve(_user, provider, model, project, micros, providerMicros) {
      reserved.push({ micros, providerMicros, provider, model, project });
      if (opts.refuse) return { ok: false, reason: opts.refuse };
      if (micros > left) return { ok: false, reason: "no_credits", balance_micros: left };
      left -= micros;
      const id = `h${holds.size + 1}`;
      holds.set(id, micros);
      return { ok: true, hold_id: id, balance_micros: left };
    },
    async settle(hold, outcome, usage, cost, charged) {
      if (failures-- > 0) throw new Error("database down");
      settled.push({ hold, outcome, usage, cost, charged });
      left += holds.get(hold)! - charged;
      return { settled: true, balance_micros: left };
    },
  };
  return { db, reserved, settled, left: () => left };
}

// A server-sent-events body, split into small chunks so lines arrive in pieces like on a real network.
function sse(events: unknown[], opts: { cutAfter?: number; raw?: string } = {}): ReadableStream<Uint8Array> {
  const text = events.map((e) => `data: ${typeof e === "string" ? e : JSON.stringify(e)}\n\n`).join("") + (opts.raw ?? "");
  const bytes = new TextEncoder().encode(text);
  let at = 0;
  return new ReadableStream({
    pull(c) {
      if (opts.cutAfter !== undefined && at >= opts.cutAfter) return c.error(new Error("connection reset"));
      if (at >= bytes.length) return c.close();
      c.enqueue(bytes.slice(at, at + 7));
      at += 7;
    },
  });
}

const anthropicStream = (text: string[], usage: { input: number; output: number; cacheRead?: number; cacheWrite?: number }, stop = "end_turn") => [
  { type: "message_start", message: { usage: { input_tokens: usage.input, cache_read_input_tokens: usage.cacheRead ?? 0, cache_creation_input_tokens: usage.cacheWrite ?? 0, output_tokens: 1 } } },
  { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  ...text.map((t) => ({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: t } })),
  { type: "content_block_stop", index: 0 },
  { type: "message_delta", delta: { stop_reason: stop }, usage: { output_tokens: usage.output } },
  { type: "message_stop" },
];

const openaiStream = (text: string[], usage: { prompt: number; completion: number; cached?: number }) => [
  ...text.map((t) => ({ choices: [{ index: 0, delta: { content: t }, finish_reason: null }] })),
  { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
  { choices: [], usage: { prompt_tokens: usage.prompt, completion_tokens: usage.completion, prompt_tokens_details: { cached_tokens: usage.cached ?? 0 } } },
  "[DONE]",
];

function fakeAI(reply: { status?: number; events?: unknown[]; cutAfter?: number; raw?: string; hang?: boolean }) {
  const sent: { url: string; headers: Record<string, string>; body: Record<string, unknown>; signal?: AbortSignal }[] = [];
  const fetch: Fetch = async (url, init) => {
    sent.push({ url, headers: init.headers, body: JSON.parse(init.body), signal: init.signal });
    const status = reply.status ?? 200;
    if (reply.hang) {
      // Sends one piece, then waits until it is aborted.
      const signal = init.signal!;
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "Hello there, " }, finish_reason: null }] })}\n\n`));
          signal.addEventListener("abort", () => c.error(new DOMException("aborted", "AbortError")));
        },
      });
      return { ok: true, status, body };
    }
    return { ok: status < 300, status, body: sse(reply.events ?? [], { cutAfter: reply.cutAfter, raw: reply.raw }) };
  };
  return { fetch, sent };
}

const ask = { model: "claude-x", system: "Be brief.", messages: [{ role: "user", content: "Hej" }], max_tokens: 1000, project_id: "p1" };

async function chunks(reply: Reply): Promise<Record<string, unknown>[]> {
  if (!("stream" in reply)) throw new Error("not a stream");
  const text = await new Response(reply.stream).text();
  const data = text.split("\n\n").filter(Boolean).map((l) => l.replace(/^data: /, ""));
  expect(data.at(-1)).toBe("[DONE]");
  return data.slice(0, -1).map((d) => JSON.parse(d) as Record<string, unknown>);
}
const bodyOf = (r: Reply) => ("body" in r ? r.body : {}) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe("rates and requests", () => {
  it("keeps only valid rates for known AI companies, with cache prices", () => {
    const rates = parseRates(RATES);
    expect(Object.keys(rates)).toEqual(["claude-x", "gpt-x", "tiny-x"]);
    expect(rates["claude-x"]).toMatchObject({ input: 3, cacheRead: 0.3, cacheWrite: 3.75 });
    expect(rates["gpt-x"]).toMatchObject({ cacheRead: 0.125, cacheWrite: 1.25 });
    expect(rates["tiny-x"]).toMatchObject({ cacheRead: 0.05 });
    expect(parseRates("not json")).toEqual({});
    expect(configFrom(() => undefined)).toMatchObject({ enabled: false, rates: {}, maxOutputTokens: 8000, markup: 1 });
  });
  it("reads the markup, and ignores one outside 1 to 10", () => {
    expect(config({}, { GATEWAY_MARKUP: "1.5" }).markup).toBe(1.5);
    expect(config({}, { GATEWAY_MARKUP: "0.5" }).markup).toBe(1);
    expect(config({}, { GATEWAY_MARKUP: "50" }).markup).toBe(1);
  });
  it("lists only models whose AI company has a key, and none while switched off", () => {
    expect(modelList(config())).toEqual({ object: "list", data: [{ id: "claude-x", object: "model", owned_by: "anthropic" }, { id: "gpt-x", object: "model", owned_by: "openai" }, { id: "tiny-x", object: "model", owned_by: "openai" }] });
    expect((modelList(config({ keys: { anthropic: "test-a" } })).data as unknown[]).length).toBe(1);
    expect(modelList(config({ enabled: false })).data).toEqual([]);
  });
  it("reads the OpenAI format: system and developer messages become the system text", () => {
    const r = parseRequest({ model: "gpt-x", messages: [{ role: "system", content: "A" }, { role: "developer", content: "B" }, { role: "user", content: "Hej" }], max_completion_tokens: 50, stream: true, metadata: { project_id: "p2" } }, config());
    expect(r).toEqual({ model: "gpt-x", system: "A\n\nB", messages: [{ role: "user", content: "Hej" }], maxTokens: 50, stream: true, projectId: "p2" });
  });
  it("refuses a model without a rate, broken messages and a request that does not end with the person", () => {
    const c = config();
    expect(parseRequest({ ...ask, model: "gpt-unknown" }, c)).toEqual({ error: "model_not_offered" });
    expect(parseRequest({ ...ask, messages: [] }, c)).toEqual({ error: "invalid_messages" });
    expect(parseRequest({ ...ask, messages: [{ role: "system", content: "x" }] }, c)).toEqual({ error: "invalid_messages" });
    expect(parseRequest({ ...ask, messages: [{ role: "tool", content: "x" }] }, c)).toEqual({ error: "invalid_messages" });
    expect(parseRequest({ ...ask, messages: [{ role: "user", content: "a" }, { role: "assistant", content: "b" }] }, c)).toEqual({ error: "invalid_messages" });
    expect(parseRequest({ ...ask, max_tokens: 0 }, c)).toEqual({ error: "invalid_max_tokens" });
    expect(parseRequest({ ...ask, max_tokens: 1e9 }, c)).toMatchObject({ maxTokens: 8000 });
    expect(parseRequest({ ...ask, project_id: "../x" }, c)).toMatchObject({ projectId: null });
  });
});

describe("cost", () => {
  const rates = config().rates;
  const u = (input: number, output: number, cacheRead = 0, cacheWrite = 0): Usage => ({ input, output, cacheRead, cacheWrite });
  it("counts the real cost in micro-dollars, so a cheap request is not rounded up to a cent", () => {
    expect(providerMicros(rates["claude-x"]!, u(1_000_000, 0))).toBe(3_000_000); // 3 USD
    expect(providerMicros(rates["claude-x"]!, u(5000, 4000))).toBe(75_000); // 0.075 USD
    expect(providerMicros(rates["tiny-x"]!, u(100, 50))).toBe(25); // 0.000025 USD, not 0.01
    expect(providerMicros(rates["tiny-x"]!, u(1, 0))).toBe(1); // a fraction of a micro-dollar rounds up to one
    expect(providerMicros(rates["tiny-x"]!, u(0, 0))).toBe(0);
  });
  it("prices cached input at the cache rates", () => {
    // Anthropic: 1000 new at 3, 10 000 read at 0.3, 2000 written at 3.75, 100 out at 15.
    expect(providerMicros(rates["claude-x"]!, u(1000, 100, 10_000, 2000))).toBe(3000 + 3000 + 7500 + 1500);
    expect(providerMicros(rates["gpt-x"]!, u(0, 0, 8000))).toBe(1000);
  });
  it("charges the cost times the markup, kept apart from the cost", () => {
    expect(chargeFor(config(), 1001)).toBe(1001);
    expect(chargeFor(config({ markup: 1.5 }), 1001)).toBe(1502);
  });
  it("holds the most a request can cost: every byte as a token at the dearest input price, and the full answer", () => {
    const req = parseRequest({ ...ask, messages: [{ role: "user", content: "Hejå" }] }, config());
    if ("error" in req) throw new Error(req.error);
    expect(inputBound(req)).toBe(9 + 5 + 8 + 32); // "Be brief." 9 bytes, "Hejå" 5 bytes
    expect(maxProviderMicros(rates["claude-x"]!, req)).toBe(Math.ceil(54 * 3.75 + 1000 * 15));
  });
});

describe("handle, not streamed", () => {
  it("is closed until it is switched on", async () => {
    const { db, reserved } = fakeDb();
    const r = await handle("u1", ask, { config: config({ enabled: false }), db, fetch: fakeAI({}).fetch });
    expect(r.status).toBe(503);
    expect(bodyOf(r).error.code).toBe("not_enabled");
    expect(reserved).toEqual([]);
  });
  it("is closed for a model whose AI company has no key yet", async () => {
    const { db } = fakeDb();
    const r = await handle("u1", { ...ask, model: "gpt-x" }, { config: config({ keys: { anthropic: "test-a" } }), db, fetch: fakeAI({}).fetch });
    expect(r.status).toBe(503);
  });
  it("streams from Anthropic with Orqestra's key and settles its own hold with what was used, cache included", async () => {
    const { db, reserved, settled, left } = fakeDb();
    const ai = fakeAI({ events: anthropicStream(["Hej", "!"], { input: 5000, output: 800, cacheRead: 10_000 }) });
    const long = { ...ask, messages: [{ role: "user", content: "Hej ".repeat(5000) }] };
    const r = await handle("u1", long, { config: config({ markup: 2 }), db, fetch: ai.fetch, sleep: noSleep });
    expect(r.status).toBe(200);
    const cost = 15_000 + 3000 + 12_000;
    expect(bodyOf(r)).toMatchObject({ object: "chat.completion", choices: [{ message: { role: "assistant", content: "Hej!" }, finish_reason: "end_turn" }], usage: { prompt_tokens: 15_000, completion_tokens: 800, prompt_tokens_details: { cached_tokens: 10_000 } }, orqestra: { charged_micros: cost * 2 } });
    expect(ai.sent[0]!.url).toBe("https://api.anthropic.com/v1/messages");
    expect(ai.sent[0]!.headers["x-api-key"]).toBe("test-a");
    expect(ai.sent[0]!.body).toMatchObject({ model: "claude-x", max_tokens: 1000, system: "Be brief.", stream: true });
    expect(reserved[0]).toMatchObject({ provider: "anthropic", model: "claude-x", project: "p1" });
    expect(reserved[0]!.micros).toBe(reserved[0]!.providerMicros * 2);
    expect(settled).toEqual([{ hold: "h1", outcome: "ok", usage: { input: 5000, output: 800, cacheRead: 10_000, cacheWrite: 0 }, cost, charged: cost * 2 }]);
    expect(left()).toBe(1_000_000 - cost * 2);
    expect(bodyOf(r).orqestra.balance_micros).toBe(left());
  });
  it("sends an OpenAI model to OpenAI with the system text first, and counts cached input apart", async () => {
    const { db, settled } = fakeDb();
    const ai = fakeAI({ events: openaiStream(["H", "i"], { prompt: 8100, completion: 50, cached: 8000 }) });
    const r = await handle("u1", { ...ask, model: "gpt-x" }, { config: config(), db, fetch: ai.fetch, sleep: noSleep });
    expect(bodyOf(r).choices[0].message.content).toBe("Hi");
    expect(ai.sent[0]!.url).toBe("https://api.openai.com/v1/chat/completions");
    expect(ai.sent[0]!.headers.authorization).toBe("Bearer test-o");
    expect(ai.sent[0]!.body).toMatchObject({ stream: true, stream_options: { include_usage: true }, max_completion_tokens: 1000, messages: [{ role: "system", content: "Be brief." }, { role: "user", content: "Hej" }] });
    expect(settled[0]!.usage).toEqual({ input: 100, output: 50, cacheRead: 8000, cacheWrite: 0 });
    expect(settled[0]!.cost).toBe(Math.ceil(100 * 1.25 + 8000 * 0.125 + 50 * 10));
  });
  it("never charges more than was held", async () => {
    const { db, reserved, settled } = fakeDb();
    const ai = fakeAI({ events: anthropicStream(["x"], { input: 9_000_000, output: 0 }) });
    await handle("u1", ask, { config: config(), db, fetch: ai.fetch, sleep: noSleep });
    expect(settled[0]!.charged).toBe(reserved[0]!.micros);
    expect(settled[0]!.cost).toBe(reserved[0]!.providerMicros);
  });
  it("refuses with the database's reason, before anything is sent", async () => {
    const cases: [string, number][] = [["no_credits", 402], ["budget", 402], ["rate_limited", 429], ["too_many_open", 429], ["unconfirmed", 403], ["service_cap", 503], ["free_cap", 503]];
    for (const [reason, status] of cases) {
      const { db } = fakeDb(1_000_000, { refuse: reason });
      const ai = fakeAI({});
      const r = await handle("u1", ask, { config: config(), db, fetch: ai.fetch });
      expect([r.status, bodyOf(r).error.code]).toEqual([status, reason]);
      expect(ai.sent).toEqual([]);
    }
  });
  it("a refusal from the AI company is 'failed' and free, and says nothing about the key", async () => {
    const { db, settled, left } = fakeDb();
    const r = await handle("u1", ask, { config: config(), db, fetch: fakeAI({ status: 401, events: [{ error: { message: "invalid x-api-key test-a" } }] }).fetch });
    expect(r.status).toBe(502);
    expect(JSON.stringify(bodyOf(r))).not.toContain("test-a");
    expect(settled.map((s) => [s.outcome, s.charged])).toEqual([["failed", 0]]);
    expect(left()).toBe(1_000_000);
    const busy = await handle("u1", ask, { config: config(), db, fetch: fakeAI({ status: 429 }).fetch });
    expect([busy.status, bodyOf(busy).error.code]).toEqual([503, "provider_busy"]);
  });
  it("a broken connection is 'unknown': free for the person, recorded for follow-up", async () => {
    const { db, settled, left } = fakeDb();
    const thrown = await handle("u1", ask, { config: config(), db, fetch: async () => { throw new Error("network test-a"); } });
    expect([thrown.status, bodyOf(thrown).error.code]).toEqual([502, "provider_unreachable"]);
    const cut = await handle("u1", ask, { config: config(), db, fetch: fakeAI({ events: anthropicStream(["Hej"], { input: 10, output: 10 }), cutAfter: 200 }).fetch });
    expect(cut.status).toBe(502);
    const noStop = await handle("u1", ask, { config: config(), db, fetch: fakeAI({ events: anthropicStream(["Hej"], { input: 10, output: 10 }).slice(0, 3) }).fetch });
    expect(noStop.status).toBe(502);
    const garbage = await handle("u1", ask, { config: config(), db, fetch: fakeAI({ raw: "data: {not json\n\n" }).fetch });
    expect(garbage.status).toBe(502);
    expect(settled.map((s) => [s.outcome, s.charged])).toEqual([["unknown", 0], ["unknown", 0], ["unknown", 0], ["unknown", 0]]);
    expect(left()).toBe(1_000_000);
  });
  it("an error event from the AI company mid-answer is 'unknown'", async () => {
    const { db, settled } = fakeDb();
    const events = [...anthropicStream(["Hej"], { input: 10, output: 10 }).slice(0, 3), { type: "error", error: { type: "overloaded_error" } }];
    const r = await handle("u1", ask, { config: config(), db, fetch: fakeAI({ events }).fetch });
    expect(r.status).toBe(502);
    expect(settled[0]!.outcome).toBe("unknown");
  });
  it("tries to settle three times, and still answers if the database stays down (the hold then expires, listed for follow-up)", async () => {
    const waits: number[] = [];
    const sleep = async (ms: number) => { waits.push(ms); };
    const once = fakeDb(1_000_000, { settleFailures: 2 });
    const r1 = await handle("u1", ask, { config: config(), db: once.db, fetch: fakeAI({ events: anthropicStream(["Hej!"], { input: 10, output: 10 }) }).fetch, sleep });
    expect(waits).toEqual([200, 800]);
    expect(once.settled.length).toBe(1);
    expect(bodyOf(r1).orqestra.balance_micros).toBe(once.left());
    const down = fakeDb(1_000_000, { settleFailures: 99 });
    const r2 = await handle("u1", ask, { config: config(), db: down.db, fetch: fakeAI({ events: anthropicStream(["Hej!"], { input: 10, output: 10 }) }).fetch, sleep: noSleep });
    expect(r2.status).toBe(200);
    expect(bodyOf(r2).choices[0].message.content).toBe("Hej!");
    expect(bodyOf(r2).orqestra.balance_micros).toBeUndefined();
  });
});

describe("handle, streamed", () => {
  it("passes the text on as it comes, then the usage and what was charged", async () => {
    const { db, settled, left } = fakeDb();
    const ai = fakeAI({ events: openaiStream(["Hej", " då", "!"], { prompt: 20, completion: 3 }) });
    const r = await handle("u1", { ...ask, model: "tiny-x", stream: true }, { config: config(), db, fetch: ai.fetch, sleep: noSleep });
    const got = await chunks(r);
    expect(got.slice(0, 3).map((c) => (c.choices as { delta: { content: string } }[])[0]!.delta.content)).toEqual(["Hej", " då", "!"]);
    expect(got[3]).toMatchObject({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 20, completion_tokens: 3 }, orqestra: { charged_micros: 3, balance_micros: left() } });
    expect(settled[0]!.outcome).toBe("ok");
  });
  it("a stream that breaks off ends with an error chunk and is not charged", async () => {
    const { db, settled, left } = fakeDb();
    const ai = fakeAI({ events: anthropicStream(["Hej", " igen"], { input: 10, output: 10 }), cutAfter: 280 });
    const got = await chunks(await handle("u1", { ...ask, stream: true }, { config: config(), db, fetch: ai.fetch, sleep: noSleep }));
    expect(got.at(-1)).toMatchObject({ error: { code: "provider_error" } });
    expect(settled[0]).toMatchObject({ outcome: "unknown", charged: 0 });
    expect(left()).toBe(1_000_000);
  });
  it("stopped by the person: the AI company's request is aborted and what was written is charged, estimated", async () => {
    const { db, settled } = fakeDb();
    const ai = fakeAI({ hang: true });
    const r = await handle("u1", { ...ask, model: "gpt-x", stream: true }, { config: config(), db, fetch: ai.fetch, sleep: noSleep });
    if (!("stream" in r)) throw new Error("not a stream");
    const reader = r.stream.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    expect(first).toContain("Hello there, ");
    await reader.cancel();
    await new Promise((done) => setTimeout(done, 10));
    expect(ai.sent[0]!.signal!.aborted).toBe(true);
    // "Hello there, " is 13 bytes: 4 tokens out. OpenAI had not reported the input: 52 bytes, so 13 tokens.
    expect(settled[0]).toMatchObject({ outcome: "cancelled", usage: { input: 13, output: 4 }, cost: Math.ceil(13 * 1.25 + 4 * 10), charged: 57 });
  });
});
