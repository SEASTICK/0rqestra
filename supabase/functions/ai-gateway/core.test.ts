import { describe, expect, it } from "vitest";
import { cloudRunOf, anthropicMessages, carriedContent, contentOfCarried, fableRates, chargeFor, providerPieces, configFrom, deepseekRates, opusRates, gptFamilyRates, geminiRates, handle, inputBound, maxProviderMicros, modelList, parseRates, parseRequest, providerMicros, readUpstreamError, responsesInput, upstreamFailure, safetyIdOf, wireOf, type Database, type Fetch, type GatewayConfig, type Outcome, type Reply, type SettleInfo, type Usage } from "./core.ts";

// A fake AI company and a fake database: no real requests, no real keys. Rates are made-up test numbers, in USD per
// million tokens.
const RATES = JSON.stringify({
  "claude-x": { provider: "anthropic", input: 3, output: 15 },
  "gpt-x": { provider: "openai", input: 1.25, output: 10, cache_read: 0.125 },
  "tiny-x": { provider: "openai", input: 0.05, output: 0.4 },
  "plain-x": { provider: "openai", input: 1, output: 2, tools: false, vision: false, pdf: false },
  "think-x": { provider: "openai", input: 1, output: 2, reasoning: true },
  "bad model!": { provider: "anthropic", input: 1, output: 1 },
  "other-x": { provider: "other", input: 1, output: 1 },
});
const ENV: Record<string, string> = { GATEWAY_ENABLED: "true", GATEWAY_RATES: RATES, ANTHROPIC_API_KEY: "test-a", OPENAI_API_KEY: "test-o" };
const config = (over: Partial<GatewayConfig> = {}, env: Record<string, string> = {}): GatewayConfig => ({ ...configFrom((n) => ({ ...ENV, ...env })[n]), ...over });
const noSleep = async () => {};

interface Settled { hold: string; outcome: Outcome; usage: Usage; cost: number; charged: number; info: SettleInfo }

function fakeDb(balance = 1_000_000, opts: { settleFailures?: number; refuse?: string } = {}) {
  const reserved: { micros: number; providerMicros: number; provider: string; model: string; project: string | null; agent: string | null; task: string | null; run: { id: string; capMicros: number } | null }[] = [];
  const settled: Settled[] = [];
  const holds = new Map<string, number>();
  let left = balance;
  let failures = opts.settleFailures ?? 0;
  const db: Database = {
    async reserve(_user, provider, model, project, micros, providerMicros, agent, task, run) {
      reserved.push({ micros, providerMicros, provider, model, project, agent, task, run: run ?? null });
      if (opts.refuse) return { ok: false, reason: opts.refuse };
      if (micros > left) return { ok: false, reason: "no_credits", balance_micros: left };
      left -= micros;
      const id = `h${holds.size + 1}`;
      holds.set(id, micros);
      return { ok: true, hold_id: id, balance_micros: left };
    },
    async settle(hold, outcome, usage, cost, charged, info) {
      if (failures-- > 0) throw new Error("database down");
      settled.push({ hold, outcome, usage, cost, charged, info });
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

const openaiStream = (text: string[], usage: { prompt: number; completion: number; cached?: number; written?: number }) => [
  ...text.map((t) => ({ choices: [{ index: 0, delta: { content: t }, finish_reason: null }] })),
  { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
  { choices: [], usage: { prompt_tokens: usage.prompt, completion_tokens: usage.completion, prompt_tokens_details: { cached_tokens: usage.cached ?? 0, cache_write_tokens: usage.written ?? 0 } } },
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
    expect(Object.keys(rates)).toEqual(["claude-x", "gpt-x", "tiny-x", "plain-x", "think-x"]);
    expect(rates["claude-x"]).toMatchObject({ tools: true, vision: true, pdf: true, reasoning: false });
    expect(rates["plain-x"]).toMatchObject({ tools: false, vision: false, pdf: false });
    expect(rates["claude-x"]).toMatchObject({ input: 3, cacheRead: 0.3, cacheWrite: 3.75 });
    expect(rates["gpt-x"]).toMatchObject({ cacheRead: 0.125, cacheWrite: 1.5625, long: null });
    expect(rates["tiny-x"]).toMatchObject({ cacheRead: 0.05 });
    expect(parseRates("not json")).toEqual({});
    expect(configFrom(() => undefined)).toMatchObject({ enabled: false, rates: {}, maxOutputTokens: 8000, markup: 1 });
  });
  it("reads the markup, and ignores one outside 1 to 10", () => {
    expect(config({}, { GATEWAY_MARKUP: "1.5" }).markup).toBe(1.5);
    expect(config({}, { GATEWAY_MARKUP: "0.5" }).markup).toBe(1);
    expect(config({}, { GATEWAY_MARKUP: "50" }).markup).toBe(1);
  });
  it("lists only models whose AI company has a key, with what they can do and cost, and none while switched off", () => {
    const list = modelList(config({ markup: 2 })).data as Record<string, unknown>[];
    expect(list.map((m) => m.id)).toEqual(["claude-x", "gpt-x", "tiny-x", "plain-x", "think-x"]);
    expect(list[0]).toEqual({ id: "claude-x", object: "model", owned_by: "anthropic", orqestra: { tools: true, vision: true, pdf: true, reasoning: false, api: "messages", input_per_million: 6, output_per_million: 30 } });
    expect(list[3]).toMatchObject({ orqestra: { tools: false, vision: false, pdf: false } });
    expect((modelList(config({ keys: { anthropic: "test-a" } })).data as unknown[]).length).toBe(1);
    expect(modelList(config({ enabled: false })).data).toEqual([]);
  });
  it("reads the OpenAI format: system and developer messages become the system text", () => {
    const r = parseRequest({ model: "gpt-x", messages: [{ role: "system", content: "A" }, { role: "developer", content: "B" }, { role: "user", content: "Hej" }], max_completion_tokens: 50, stream: true, metadata: { project_id: "p2" } }, config());
    expect(r).toEqual({ model: "gpt-x", system: "A\n\nB", messages: [{ role: "user", content: [{ type: "text", text: "Hej" }] }], tools: [], toolChoice: "auto", reasoning: null, maxTokens: 50, stream: true, projectId: "p2", agent: null, task: null, runId: null, runCapMicros: null });
  });
  it("reads a run's id and cap, and ignores a cap without a valid run id or a cap that is not a sane number", () => {
    const run = "6F1D2C3B-0A9E-4C7D-8B6A-5E4F3D2C1B0A";
    expect(parseRequest({ ...ask, metadata: { run_id: run, run_budget_micros: 2_000_000 } }, config())).toMatchObject({ runId: run.toLowerCase(), runCapMicros: 2_000_000 });
    for (const metadata of [{ run_id: "not-a-uuid", run_budget_micros: 5 }, { run_id: run }, { run_id: run, run_budget_micros: 0 }, { run_id: run, run_budget_micros: 1.5 }, { run_id: run, run_budget_micros: 2e9 }])
      expect(parseRequest({ ...ask, metadata }, config())).toMatchObject({ runId: null, runCapMicros: null });
  });
  it("passes the run to the reservation", async () => {
    const { db, reserved } = fakeDb();
    const ai = fakeAI({ status: 400 });
    await handle("u1", { ...ask, metadata: { run_id: "6f1d2c3b-0a9e-4c7d-8b6a-5e4f3d2c1b0a", run_budget_micros: 900_000 } }, { config: config(), db, fetch: ai.fetch, sleep: noSleep });
    expect(reserved[0]!.run).toEqual({ id: "6f1d2c3b-0a9e-4c7d-8b6a-5e4f3d2c1b0a", capMicros: 900_000 });
  });
  it("a cloud run's token decides the run, its cap and its project, whatever the request says", async () => {
    const { db, reserved } = fakeDb();
    const ai = fakeAI({ status: 400 });
    const run = { id: "11111111-2222-4333-8444-555555555555", capMicros: 300_000, projectId: "cloudproj" };
    await handle("u1", { ...ask, metadata: { project_id: "other", run_id: "6f1d2c3b-0a9e-4c7d-8b6a-5e4f3d2c1b0a", run_budget_micros: 900_000 } }, { config: config(), db, fetch: ai.fetch, sleep: noSleep, run });
    expect(reserved[0]!.run).toEqual({ id: run.id, capMicros: 300_000 });
    expect(reserved[0]!.project).toBe("cloudproj");
  });
  it("reads gateway_run_token's answer and refuses anything else", () => {
    const ok = { user_id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", run_id: "11111111-2222-4333-8444-555555555555", cap_micros: 5000, project_id: "p1" };
    expect(cloudRunOf(ok)).toEqual({ userId: ok.user_id, id: ok.run_id, capMicros: 5000, projectId: "p1" });
    expect(cloudRunOf({ ...ok, project_id: "../x" })).toMatchObject({ projectId: null });
    for (const bad of [null, "x", {}, { ...ok, user_id: "u1" }, { ...ok, run_id: 5 }, { ...ok, cap_micros: 0 }, { ...ok, cap_micros: 1.5 }, { ...ok, cap_micros: "5000" }])
      expect(cloudRunOf(bad)).toBeNull();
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
    // A reasoning model gets its own, higher ceiling (its reasoning counts against the output).
    expect(parseRequest({ ...ask, model: "think-x", max_tokens: 1e9 }, c)).toMatchObject({ maxTokens: 32000 });
    expect(parseRequest({ ...ask, model: "think-x", max_tokens: 20000 }, c)).toMatchObject({ maxTokens: 20000 });
    expect(parseRequest({ ...ask, model: "think-x", max_tokens: 1e9 }, config({}, { GATEWAY_MAX_REASONING_OUTPUT_TOKENS: "16000" }))).toMatchObject({ maxTokens: 16000 });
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
  it("uses the long-input prices only above their limit, counting cached input too", () => {
    const r = parseRates(JSON.stringify({ "gpt-long": { provider: "openai", input: 2, output: 10, cache_read: 0.1, long: { above: 272_000, input: 4, output: 15, cache_read: 0.2 } } }))["gpt-long"]!;
    expect(r.long).toEqual({ above: 272_000, input: 4, output: 15, cacheRead: 0.2, cacheWrite: 5 });
    expect(providerMicros(r, u(272_000, 1000))).toBe(272_000 * 2 + 10_000);
    expect(providerMicros(r, u(2000, 1000, 270_000, 1))).toBe(2000 * 4 + 270_000 * 0.2 + 5 + 15_000);
    // A long price that cannot be read leaves the model out instead of guessing.
    expect(parseRates(JSON.stringify({ "gpt-bad": { provider: "openai", input: 2, output: 10, long: { above: 272_000, input: 4 } } }))).toEqual({});
  });
  it("holds a request at the long price when its input could be long", () => {
    const r = parseRates(JSON.stringify({ "h": { provider: "anthropic", input: 0.1, output: 0.5, long: { above: 10, input: 0.5, output: 2.5 } } }))["h"]!;
    const req = parseRequest({ ...ask, model: "claude-x", messages: [{ role: "user", content: "Hejå" }] }, config());
    if ("error" in req) throw new Error(req.error);
    expect(maxProviderMicros(r, req)).toBe(Math.ceil(56 * 0.625 + 1000 * 2.5));
  });
  it("charges the cost times the markup, kept apart from the cost", () => {
    expect(chargeFor(config(), 1001)).toBe(1001);
    expect(chargeFor(config({ markup: 1.5 }), 1001)).toBe(1502);
  });
  it("holds the most a request can cost: every byte as a token at the dearest input price, and the full answer", () => {
    const req = parseRequest({ ...ask, messages: [{ role: "user", content: "Hejå" }] }, config());
    if ("error" in req) throw new Error(req.error);
    expect(inputBound(req)).toBe(9 + 5 + 8 + 32 + 2); // "Be brief." 9 bytes, "Hejå" 5 bytes, no tools "[]"
    expect(maxProviderMicros(rates["claude-x"]!, req)).toBe(Math.ceil(56 * 3.75 + 1000 * 15));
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
    expect(bodyOf(r)).toMatchObject({ object: "chat.completion", choices: [{ message: { role: "assistant", content: "Hej!" }, finish_reason: "stop" }], usage: { prompt_tokens: 15_000, completion_tokens: 800, prompt_tokens_details: { cached_tokens: 10_000 } }, orqestra: { charged_micros: cost * 2 } });
    expect(ai.sent[0]!.url).toBe("https://api.anthropic.com/v1/messages");
    expect(ai.sent[0]!.headers["x-api-key"]).toBe("test-a");
    expect(ai.sent[0]!.body).toMatchObject({ model: "claude-x", max_tokens: 1000, system: "Be brief.", stream: true, cache_control: { type: "ephemeral" } });
    expect(reserved[0]).toMatchObject({ provider: "anthropic", model: "claude-x", project: "p1" });
    expect(reserved[0]!.micros).toBe(reserved[0]!.providerMicros * 2);
    expect(settled).toEqual([{ hold: "h1", outcome: "ok", usage: { input: 5000, output: 800, cacheRead: 10_000, cacheWrite: 0 }, cost, charged: cost * 2, info: { estimated: false, status: null } }]);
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
  it("always sends a model's fixed reasoning level to OpenAI, whatever the app asked", async () => {
    const rates = JSON.stringify({ "gpt-terra": { provider: "openai", input: 2, output: 12, reasoning: true, effort: "none" }, "claude-y": { provider: "anthropic", input: 1, output: 2, effort: "none" } });
    const parsed = parseRates(rates);
    expect(parsed["gpt-terra"]!.effort).toBe("none");
    expect(parsed["claude-y"]!.effort).toBeNull();
    const { db } = fakeDb();
    const ai = fakeAI({ events: openaiStream(["Hi"], { prompt: 10, completion: 2 }) });
    await handle("u1", { ...ask, model: "gpt-terra", reasoning_effort: "high" }, { config: config({ rates: parsed }), db, fetch: ai.fetch, sleep: noSleep });
    expect(ai.sent[0]!.body).toMatchObject({ reasoning_effort: "none" });
  });
  it("bills tokens OpenAI wrote to its cache at the cache-write price (GPT-5.6 and later)", async () => {
    const { db, settled } = fakeDb();
    const ai = fakeAI({ events: openaiStream(["Hi"], { prompt: 9100, completion: 50, cached: 1000, written: 8000 }) });
    await handle("u1", { ...ask, model: "gpt-x" }, { config: config(), db, fetch: ai.fetch, sleep: noSleep });
    expect(settled[0]!.usage).toEqual({ input: 100, output: 50, cacheRead: 1000, cacheWrite: 8000 });
    expect(settled[0]!.cost).toBe(Math.ceil(100 * 1.25 + 1000 * 0.125 + 8000 * 1.5625 + 50 * 10));
  });
  it("records the real cost even above the hold, and never charges the person more than was held", async () => {
    const { db, reserved, settled } = fakeDb();
    const ai = fakeAI({ events: anthropicStream(["x"], { input: 9_000_000, output: 0 }) });
    await handle("u1", ask, { config: config(), db, fetch: ai.fetch, sleep: noSleep });
    expect(settled[0]!.charged).toBe(reserved[0]!.micros);
    expect(settled[0]!.cost).toBe(27_000_000);
    expect(settled[0]!.cost).toBeGreaterThan(reserved[0]!.providerMicros);
  });
  it("refuses with the database's reason, before anything is sent", async () => {
    const cases: [string, number][] = [["no_credits", 402], ["budget", 402], ["rate_limited", 429], ["too_many_open", 429], ["unconfirmed", 403], ["service_cap", 503], ["free_cap", 503], ["project_budget", 402], ["run_budget", 402]];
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
    expect([r.status, bodyOf(r).error.code]).toEqual([503, "provider_config"]);
    expect(JSON.stringify(bodyOf(r))).not.toContain("test-a");
    expect(settled.map((s) => [s.outcome, s.charged, s.info.status])).toEqual([["failed", 0, 401]]);
    expect(left()).toBe(1_000_000);
    const busy = await handle("u1", ask, { config: config(), db, fetch: fakeAI({ status: 429 }).fetch });
    expect([busy.status, bodyOf(busy).error.code]).toEqual([503, "provider_busy"]);
    expect(settled[1]).toMatchObject({ outcome: "failed", info: { status: 429 } });
  });
  it("a server error from the AI company may have cost something: 'unknown' with its status, free for the person", async () => {
    for (const status of [500, 502, 504, 529]) {
      const { db, settled, left } = fakeDb();
      const r = await handle("u1", ask, { config: config(), db, fetch: fakeAI({ status }).fetch });
      expect(r.status).toBe(status === 529 ? 503 : 502);
      expect(settled).toEqual([expect.objectContaining({ outcome: "unknown", charged: 0, cost: 0, info: { estimated: false, status } })]);
      expect(left()).toBe(1_000_000);
    }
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
    // "Hello there, " is 13 bytes: 4 tokens out. OpenAI had not reported the input: 54 bytes, so 14 tokens.
    expect(settled[0]).toMatchObject({ outcome: "cancelled", usage: { input: 14, output: 4 }, cost: Math.ceil(14 * 1.25 + 4 * 10), charged: 58, info: { estimated: true } });
  });
});

// A tiny PNG and a one-page PDF, as base64 (made-up test files).
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const PDF = btoa("%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R >> endobj\n%%EOF");
const TOOLS = [{ type: "function", function: { name: "read_file", description: "Read a file in the project.", parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } } }];

describe("tool calls", () => {
  const conversation = [
    { role: "user", content: "What is in a.txt?" },
    { role: "assistant", content: "I will look.", tool_calls: [{ id: "call_1", type: "function", function: { name: "read_file", arguments: "{\"path\":\"a.txt\"}" } }] },
    { role: "tool", tool_call_id: "call_1", content: "hello" },
  ];
  it("reads tools, earlier tool calls and tool results into the gateway's own standard", () => {
    const r = parseRequest({ model: "claude-x", messages: conversation, tools: TOOLS, tool_choice: { type: "function", function: { name: "read_file" } } }, config());
    if ("error" in r) throw new Error(r.error);
    expect(r.tools).toEqual([{ name: "read_file", description: "Read a file in the project.", parameters: TOOLS[0]!.function.parameters }]);
    expect(r.toolChoice).toEqual({ name: "read_file" });
    expect(r.messages[1]).toEqual({ role: "assistant", content: "I will look.", toolCalls: [{ id: "call_1", name: "read_file", arguments: "{\"path\":\"a.txt\"}" }], reasoning: [] });
    expect(r.messages[2]).toEqual({ role: "tool", toolCallId: "call_1", content: "hello" });
  });
  it("refuses broken tools, tool calls and a tool choice for a tool that is not offered", () => {
    const c = config();
    expect(parseRequest({ ...ask, tools: [{ type: "function", function: { name: "bad name" } }] }, c)).toEqual({ error: "invalid_tools" });
    expect(parseRequest({ ...ask, tools: [...TOOLS, ...TOOLS] }, c)).toEqual({ error: "invalid_tools" });
    expect(parseRequest({ ...ask, tools: TOOLS, tool_choice: { type: "function", function: { name: "rm" } } }, c)).toEqual({ error: "invalid_tool_choice" });
    expect(parseRequest({ ...ask, messages: [{ role: "assistant", tool_calls: [{ id: "x y", function: { name: "read_file" } }] }, { role: "user", content: "a" }] }, c)).toEqual({ error: "invalid_tool_calls" });
    expect(parseRequest({ ...ask, model: "plain-x", tools: TOOLS }, c)).toEqual({ error: "model_without_tools" });
    expect(parseRequest({ ...ask, model: "plain-x", messages: conversation }, c)).toEqual({ error: "model_without_tools" });
  });
  it("turns the conversation into Anthropic's format: tool_use in the assistant turn, tool_result in a user turn", () => {
    const r = parseRequest({ model: "claude-x", messages: [...conversation, { role: "user", content: "Thanks" }] }, config());
    if ("error" in r) throw new Error(r.error);
    expect(anthropicMessages(r.messages)).toEqual([
      { role: "user", content: [{ type: "text", text: "What is in a.txt?" }] },
      { role: "assistant", content: [{ type: "text", text: "I will look." }, { type: "tool_use", id: "call_1", name: "read_file", input: { path: "a.txt" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "call_1", content: "hello" }, { type: "text", text: "Thanks" }] },
    ]);
  });
  it("Anthropic: sends the tools, and passes its tool call back in the OpenAI format, streamed", async () => {
    const { db, settled, reserved } = fakeDb();
    const events = [
      { type: "message_start", message: { usage: { input_tokens: 300, output_tokens: 1 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Looking." } },
      { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_9", name: "read_file", input: {} } },
      { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "{\"path\":" } },
      { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "\"a.txt\"}" } },
      { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 40 } },
      { type: "message_stop" },
    ];
    const ai = fakeAI({ events });
    const r = await handle("u1", { model: "claude-x", messages: [{ role: "user", content: "Read a.txt" }], tools: TOOLS, tool_choice: "required", stream: true, metadata: { project_id: "p1", agent: "Builder 1", task: "t-42" } }, { config: config(), db, fetch: ai.fetch, sleep: noSleep });
    expect(ai.sent[0]!.body).toMatchObject({ tools: [{ name: "read_file", description: "Read a file in the project.", input_schema: TOOLS[0]!.function.parameters }], tool_choice: { type: "any" } });
    const got = await chunks(r);
    const deltas = got.map((c) => (c.choices as { delta: Record<string, unknown> }[])[0]!.delta);
    expect(deltas).toEqual([
      { content: "Looking." },
      { tool_calls: [{ index: 0, id: "toolu_9", type: "function", function: { name: "read_file", arguments: "" } }] },
      { tool_calls: [{ index: 0, function: { arguments: "{\"path\":" } }] },
      { tool_calls: [{ index: 0, function: { arguments: "\"a.txt\"}" } }] },
      {},
    ]);
    expect(got.at(-1)).toMatchObject({ choices: [{ finish_reason: "tool_calls" }] });
    expect(reserved[0]).toMatchObject({ agent: "Builder 1", task: "t-42" });
    expect(settled[0]).toMatchObject({ outcome: "ok", usage: { input: 300, output: 40 }, info: { estimated: false } });
  });
  it("OpenAI: passes tools on as they are and gathers its tool calls into one answer, not streamed", async () => {
    const { db } = fakeDb();
    const events = [
      { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_a", type: "function", function: { name: "read_file", arguments: "" } }] }, finish_reason: null }] },
      { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: "{\"path\":\"a.txt\"}" } }] }, finish_reason: null }] },
      { choices: [{ index: 0, delta: { tool_calls: [{ index: 1, id: "call_b", type: "function", function: { name: "read_file", arguments: "{\"path\":\"b.txt\"}" } }] }, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
      { choices: [], usage: { prompt_tokens: 200, completion_tokens: 30 } },
      "[DONE]",
    ];
    const ai = fakeAI({ events });
    const r = await handle("u1", { model: "gpt-x", messages: conversation, tools: TOOLS }, { config: config(), db, fetch: ai.fetch, sleep: noSleep });
    expect(ai.sent[0]!.body).toMatchObject({ tools: TOOLS, tool_choice: "auto" });
    expect(ai.sent[0]!.body.messages).toEqual([
      { role: "user", content: "What is in a.txt?" },
      { role: "assistant", content: "I will look.", tool_calls: [{ id: "call_1", type: "function", function: { name: "read_file", arguments: "{\"path\":\"a.txt\"}" } }] },
      { role: "tool", tool_call_id: "call_1", content: "hello" },
    ]);
    expect(bodyOf(r).choices[0]).toEqual({ index: 0, finish_reason: "tool_calls", message: { role: "assistant", content: null, tool_calls: [
      { id: "call_a", type: "function", function: { name: "read_file", arguments: "{\"path\":\"a.txt\"}" } },
      { id: "call_b", type: "function", function: { name: "read_file", arguments: "{\"path\":\"b.txt\"}" } },
    ] } });
  });
  it("passes a reasoning level on only to a model that takes one", () => {
    expect(parseRequest({ ...ask, model: "think-x", reasoning_effort: "high" }, config())).toMatchObject({ reasoning: "high" });
    expect(parseRequest({ ...ask, model: "gpt-x", reasoning_effort: "high" }, config())).toMatchObject({ reasoning: null });
    expect(parseRequest({ ...ask, model: "think-x", reasoning_effort: "extreme" }, config())).toMatchObject({ reasoning: null });
  });
});

describe("pictures and PDFs", () => {
  const withFiles = (model = "claude-x") => ({ model, messages: [{ role: "user", content: [
    { type: "text", text: "What is this?" },
    { type: "image_url", image_url: { url: `data:image/png;base64,${PNG}` } },
    { type: "file", file: { filename: "spec.pdf", file_data: `data:application/pdf;base64,${PDF}` } },
  ] }] });
  it("reads inline pictures and PDFs, and refuses links, other file types and models that cannot read them", () => {
    const c = config();
    const r = parseRequest(withFiles(), c);
    if ("error" in r) throw new Error(r.error);
    expect(r.messages[0]).toEqual({ role: "user", content: [{ type: "text", text: "What is this?" }, { type: "image", mediaType: "image/png", data: PNG }, { type: "pdf", name: "spec.pdf", data: PDF }] });
    const one = (part: unknown) => parseRequest({ ...ask, messages: [{ role: "user", content: [part] }] }, c);
    expect(one({ type: "image_url", image_url: { url: "https://example.com/a.png" } })).toEqual({ error: "invalid_image" });
    expect(one({ type: "image_url", image_url: { url: `data:image/svg+xml;base64,${PNG}` } })).toEqual({ error: "invalid_image" });
    expect(one({ type: "file", file: { file_data: `data:text/plain;base64,${PNG}` } })).toEqual({ error: "invalid_file" });
    expect(one({ type: "image_url", image_url: { url: `data:image/png;base64,${"A".repeat(27_000_000)}` } })).toEqual({ error: "file_too_large" });
    expect(parseRequest({ ...ask, messages: [{ role: "user", content: Array.from({ length: 21 }, () => ({ type: "image_url", image_url: { url: `data:image/png;base64,${PNG}` } })) }] }, c)).toEqual({ error: "too_many_files" });
    expect(parseRequest(withFiles("plain-x"), c)).toEqual({ error: "model_cannot_see" });
  });
  it("holds enough for a picture and for every PDF page", () => {
    const r = parseRequest(withFiles(), config());
    if ("error" in r) throw new Error(r.error);
    expect(inputBound(r)).toBe(32 + 2 + 8 + 13 + 6000 + 5000);
  });
  it("Anthropic gets an image block and a document block; OpenAI gets them as they came", async () => {
    const a = fakeAI({ events: anthropicStream(["A cat."], { input: 2000, output: 5 }) });
    await handle("u1", withFiles(), { config: config(), db: fakeDb().db, fetch: a.fetch, sleep: noSleep });
    expect((a.sent[0]!.body.messages as { content: unknown[] }[])[0]!.content).toEqual([
      { type: "text", text: "What is this?" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: PNG } },
      { type: "document", source: { type: "base64", media_type: "application/pdf", data: PDF }, title: "spec.pdf" },
    ]);
    const o = fakeAI({ events: openaiStream(["A cat."], { prompt: 2000, completion: 5 }) });
    await handle("u1", withFiles("gpt-x"), { config: config(), db: fakeDb().db, fetch: o.fetch, sleep: noSleep });
    expect((o.sent[0]!.body.messages as { content: unknown }[])[0]!.content).toEqual(withFiles().messages[0]!.content);
  });
});

describe("incomplete token counts", () => {
  it("a finished answer without an output count is estimated from what was written, and marked", async () => {
    const { db, settled } = fakeDb();
    const events = anthropicStream(["x".repeat(400)], { input: 100, output: 0 }).filter((e) => e.type !== "message_delta");
    events.splice(-1, 0, { type: "message_delta", delta: { stop_reason: "end_turn" } } as never);
    const r = await handle("u1", ask, { config: config(), db, fetch: fakeAI({ events }).fetch, sleep: noSleep });
    expect(r.status).toBe(200);
    expect(settled[0]).toMatchObject({ outcome: "ok", usage: { input: 100, output: 100 }, info: { estimated: true } });
    expect(bodyOf(r).orqestra.estimated).toBe(true);
  });
  it("an OpenAI stream that never reports usage is estimated from the request and the answer", async () => {
    const { db, settled } = fakeDb();
    const events = openaiStream(["Hej då"], { prompt: 0, completion: 0 }).filter((e) => typeof e === "string" || !("usage" in (e as object)));
    const r = await handle("u1", { ...ask, model: "gpt-x" }, { config: config(), db, fetch: fakeAI({ events }).fetch, sleep: noSleep });
    expect(r.status).toBe(200);
    // Input: 56 bytes, 14 tokens. Output: "Hej då" is 7 bytes, 2 tokens.
    expect(settled[0]).toMatchObject({ outcome: "ok", usage: { input: 14, output: 2 }, info: { estimated: true } });
    expect(settled[0]!.cost).toBeGreaterThan(0);
  });
  it("the counts the AI company sends are used as they are, not estimated", async () => {
    const { db, settled } = fakeDb();
    await handle("u1", ask, { config: config(), db, fetch: fakeAI({ events: anthropicStream(["Hej"], { input: 10, output: 1 }) }).fetch, sleep: noSleep });
    expect(settled[0]).toMatchObject({ usage: { input: 10, output: 1 }, info: { estimated: false } });
  });
});

// ---- The Responses API (GPT-6 models) --------------------------------------------------------------------------
// Made-up test numbers shaped like the GPT-6 price list: a long price above 272K input tokens.
const RESP_RATES = JSON.stringify({
  "resp-x": { provider: "openai", api: "responses", input: 2, output: 10, cache_read: 0.1, cache_write: 2.5, reasoning: true, efforts: ["low", "medium", "high", "xhigh", "max"], long: { above: 272000, input: 4, output: 15, cache_read: 0.2, cache_write: 5 } },
  "resp-small": { provider: "openai", api: "responses", input: 0.1, output: 0.5, reasoning: true },
  "hidden-x": { provider: "openai", api: "responses", input: 1, output: 1, listed: false },
  "chat-x": { provider: "openai", input: 1, output: 2, reasoning: true },
  "claude-x": { provider: "anthropic", input: 3, output: 15 },
});
const respConfig = () => config({}, { GATEWAY_RATES: RESP_RATES });
const respAsk = { model: "resp-x", system: "Be brief.", messages: [{ role: "user", content: "Hej" }], max_tokens: 1000, project_id: "p1" };
const ENC = "gAAAAB" + "x".repeat(60);

const responsesStream = (o: { text?: string[]; calls?: { id: string; name: string; args: string[] }[]; reasoning?: string[]; usage?: Record<string, unknown>; end?: "completed" | "incomplete" | "failed"; reason?: string }) => {
  const events: unknown[] = [{ type: "response.created", response: { id: "resp_1" } }];
  let i = 0;
  for (const r of o.reasoning ?? []) {
    events.push({ type: "response.output_item.added", output_index: i, item: { type: "reasoning", id: `rs_${i}` } });
    events.push({ type: "response.output_item.done", output_index: i, item: { type: "reasoning", id: `rs_${i}`, encrypted_content: r, summary: [] } });
    i++;
  }
  if (o.text) {
    events.push({ type: "response.output_item.added", output_index: i, item: { type: "message", id: "msg_1" } });
    for (const t of o.text) events.push({ type: "response.output_text.delta", output_index: i, delta: t });
    i++;
  }
  for (const c of o.calls ?? []) {
    events.push({ type: "response.output_item.added", output_index: i, item: { type: "function_call", id: `fc_${i}`, call_id: c.id, name: c.name, arguments: "" } });
    for (const a of c.args) events.push({ type: "response.function_call_arguments.delta", output_index: i, delta: a });
    events.push({ type: "response.output_item.done", output_index: i, item: { type: "function_call", call_id: c.id, name: c.name, arguments: c.args.join("") } });
    i++;
  }
  const end = o.end ?? "completed";
  events.push({ type: `response.${end}`, response: { status: end, usage: o.usage, ...(end === "incomplete" ? { incomplete_details: { reason: o.reason ?? "max_output_tokens" } } : {}) } });
  return events;
};
const respUsage = (input: number, output: number, cached = 0, written = 0) => ({ input_tokens: input, output_tokens: output, input_tokens_details: { cached_tokens: cached, cache_write_tokens: written }, output_tokens_details: { reasoning_tokens: 0 } });

describe("the Responses API", () => {
  it("reads api and reasoning levels from the rates; other models stay on Chat Completions and Messages", () => {
    const rates = parseRates(RESP_RATES);
    expect(rates["resp-x"]).toMatchObject({ api: "responses", efforts: ["low", "medium", "high", "xhigh", "max"] });
    expect(rates["resp-small"]).toMatchObject({ api: "responses", efforts: ["none", "low", "medium", "high", "xhigh"], cacheRead: 0.1 });
    expect(rates["chat-x"]).toMatchObject({ api: "chat", efforts: ["low", "medium", "high"] });
    expect(rates["claude-x"]!.api).toBe("chat");
    expect(wireOf(rates["resp-x"]!)).toBe("responses");
    expect(wireOf(rates["chat-x"]!)).toBe("openai");
    expect(wireOf(rates["claude-x"]!)).toBe("anthropic");
    const listed = (modelList(respConfig()).data as { id: string; orqestra: Record<string, unknown> }[]);
    expect(listed.find((m) => m.id === "resp-x")!.orqestra).toMatchObject({ api: "responses", efforts: ["low", "medium", "high", "xhigh", "max"] });
    expect(listed.find((m) => m.id === "claude-x")!.orqestra).toMatchObject({ api: "messages" });
    // Not listed for the router, but answered when named.
    expect(listed.map((m) => m.id)).not.toContain("hidden-x");
    expect(parseRequest({ ...respAsk, model: "hidden-x" }, respConfig())).toMatchObject({ model: "hidden-x" });
  });
  it("takes the reasoning levels the model takes and leaves out the others", () => {
    const c = respConfig();
    const level = (model: string, effort: string) => (parseRequest({ ...respAsk, model, reasoning_effort: effort }, c) as { reasoning: string | null }).reasoning;
    expect(level("resp-x", "xhigh")).toBe("xhigh");
    expect(level("resp-x", "max")).toBe("max");
    expect(level("resp-x", "none")).toBeNull();
    expect(level("resp-small", "none")).toBe("none");
    expect(level("resp-small", "max")).toBeNull();
    expect(level("chat-x", "xhigh")).toBeNull();
    expect(level("chat-x", "high")).toBe("high");
  });
  it("builds a Responses request: no storing, encrypted reasoning, flat tools, reasoning level, cache key and a one-way user id", async () => {
    const { db } = fakeDb();
    const ai = fakeAI({ events: responsesStream({ text: ["Hej"], usage: respUsage(20, 3) }) });
    const run = "0f0e0d0c-0b0a-4908-8706-050403020100";
    await handle("u1", { ...respAsk, reasoning_effort: "high", tools: TOOLS, tool_choice: { type: "function", function: { name: "read_file" } }, metadata: { run_id: run, run_budget_micros: 100_000 } }, { config: respConfig(), db, fetch: ai.fetch, sleep: noSleep });
    const sent = ai.sent[0]!;
    expect(sent.url).toBe("https://api.openai.com/v1/responses");
    expect(sent.headers.authorization).toBe("Bearer test-o");
    expect(sent.body).toMatchObject({
      model: "resp-x", max_output_tokens: 1000, stream: true, store: false, include: ["reasoning.encrypted_content"], instructions: "Be brief.",
      input: [{ role: "user", content: [{ type: "input_text", text: "Hej" }] }],
      tools: [{ type: "function", name: "read_file", description: "Read a file in the project.", parameters: TOOLS[0]!.function.parameters, strict: false }],
      tool_choice: { type: "function", name: "read_file" }, reasoning: { effort: "high" }, prompt_cache_key: `run-${run}`,
    });
    expect(sent.body.safety_identifier).toBe(await safetyIdOf("u1"));
    expect(String(sent.body.safety_identifier)).toMatch(/^orq-[0-9a-f]{32}$/);
    expect(String(sent.body.safety_identifier)).not.toContain("u1");
    expect(sent.body).not.toHaveProperty("messages");
    expect(sent.body).not.toHaveProperty("max_completion_tokens");
  });
  it("turns a conversation with pictures, a PDF, tool calls, tool results and reasoning into input items", () => {
    const c = respConfig();
    const r = parseRequest({ ...respAsk, tools: TOOLS, messages: [
      { role: "user", content: [{ type: "text", text: "Se här" }, { type: "image_url", image_url: { url: `data:image/png;base64,${PNG}` } }, { type: "file", file: { filename: "a.pdf", file_data: `data:application/pdf;base64,${PDF}` } }] },
      { role: "assistant", content: "Jag tittar.", tool_calls: [{ id: "call_1", type: "function", function: { name: "read_file", arguments: "{\"path\":\"a.txt\"}" } }], orqestra_reasoning: [{ type: "reasoning", id: "rs_1", encrypted_content: ENC }] },
      { role: "tool", tool_call_id: "call_1", content: "innehåll" },
    ] }, c);
    if ("error" in r) throw new Error(r.error);
    expect(responsesInput(r.messages)).toEqual([
      { role: "user", content: [{ type: "input_text", text: "Se här" }, { type: "input_image", image_url: `data:image/png;base64,${PNG}` }, { type: "input_file", filename: "a.pdf", file_data: `data:application/pdf;base64,${PDF}` }] },
      { type: "reasoning", id: "rs_1", encrypted_content: ENC, summary: [] },
      { role: "assistant", content: "Jag tittar." },
      { type: "function_call", call_id: "call_1", name: "read_file", arguments: "{\"path\":\"a.txt\"}" },
      { type: "function_call_output", call_id: "call_1", output: "innehåll" },
    ]);
  });
  it("checks reasoning handed back, and only Responses models get it", () => {
    const c = respConfig();
    const turn = (model: string, reasoning: unknown) => parseRequest({ ...respAsk, model, messages: [{ role: "user", content: "a" }, { role: "assistant", content: "b", orqestra_reasoning: reasoning }, { role: "user", content: "c" }] }, c);
    expect(turn("resp-x", [{ type: "summary", encrypted_content: ENC }])).toEqual({ error: "invalid_reasoning" });
    expect(turn("resp-x", [{ type: "reasoning", encrypted_content: "<script>" }])).toEqual({ error: "invalid_reasoning" });
    expect(turn("resp-x", [{ type: "reasoning", id: "bad id", encrypted_content: ENC }])).toEqual({ error: "invalid_reasoning" });
    expect(turn("resp-x", "x")).toEqual({ error: "invalid_reasoning" });
    expect(turn("resp-x", Array.from({ length: 257 }, () => ({ type: "reasoning", encrypted_content: ENC })))).toEqual({ error: "invalid_reasoning" });
    const ok = turn("resp-x", [{ type: "reasoning", encrypted_content: ENC }]);
    if ("error" in ok) throw new Error(ok.error);
    expect(ok.messages[1]).toMatchObject({ reasoning: [{ id: null, encrypted: ENC }] });
    // Another company's model never gets OpenAI's encrypted reasoning.
    for (const model of ["claude-x", "chat-x"]) {
      const other = turn(model, [{ type: "reasoning", encrypted_content: ENC }]);
      if ("error" in other) throw new Error(other.error);
      expect(other.messages[1]).toMatchObject({ reasoning: [] });
    }
    // Reasoning handed back counts toward what the request can cost.
    const without = turn("resp-x", null);
    if ("error" in without || "error" in ok) throw new Error("bad");
    expect(inputBound(ok)).toBe(inputBound(without) + ENC.length);
  });
  it("the hold counts the AI company's own tool instructions", () => {
    const c = respConfig();
    const plain = parseRequest({ ...respAsk, model: "claude-x" }, c);
    const tools = parseRequest({ ...respAsk, model: "claude-x", tools: TOOLS }, c);
    if ("error" in plain || "error" in tools) throw new Error("bad");
    expect(inputBound(tools) - inputBound(plain)).toBe(1000 + new TextEncoder().encode(JSON.stringify(tools.tools)).length - 2);
  });
  it("too much reasoning handed back in all is refused as too long", () => {
    const big = "A".repeat(1_000_001);
    const msgs: unknown[] = [{ role: "user", content: "a" }];
    for (let i = 0; i < 4; i++) msgs.push({ role: "assistant", content: "b", orqestra_reasoning: [{ type: "reasoning", encrypted_content: big }] }, { role: "user", content: "c" });
    expect(parseRequest({ ...respAsk, messages: msgs }, respConfig())).toEqual({ error: "too_long" });
  });
  it("streams text, then hands the reasoning back and charges by the Responses usage (cache reads and writes)", async () => {
    const { db, settled } = fakeDb();
    const ai = fakeAI({ events: responsesStream({ reasoning: [ENC], text: ["Hej", " då"], usage: respUsage(50, 500, 30, 10) }) });
    const got = await chunks(await handle("u1", { ...respAsk, stream: true }, { config: respConfig(), db, fetch: ai.fetch, sleep: noSleep }));
    expect(got.slice(0, 2).map((c) => (c.choices as { delta: { content: string } }[])[0]!.delta.content)).toEqual(["Hej", " då"]);
    expect(got[2]).toMatchObject({ choices: [{ delta: { orqestra_reasoning: [{ type: "reasoning", id: "rs_0", encrypted_content: ENC }] } }] });
    // input_tokens counts the cached and written tokens: 10 at the normal price, 30 read, 10 written.
    const cost = Math.ceil(10 * 2 + 30 * 0.1 + 10 * 2.5 + 500 * 10);
    expect(got[3]).toMatchObject({ choices: [{ finish_reason: "stop" }], usage: { prompt_tokens: 50, completion_tokens: 500, prompt_tokens_details: { cached_tokens: 30 } }, orqestra: { charged_micros: cost } });
    expect(settled[0]).toMatchObject({ outcome: "ok", usage: { input: 10, cacheRead: 30, cacheWrite: 10, output: 500 }, cost, info: { estimated: false } });
  });
  it("streams tool calls in Chat Completions' format and stops with tool_calls; not streamed gives the same answer", async () => {
    const events = responsesStream({ reasoning: [ENC], calls: [{ id: "call_a", name: "read_file", args: ["{\"pa", "th\":\"a.txt\"}"] }, { id: "call_b", name: "read_file", args: ["{}"] }], usage: respUsage(100, 40) });
    const s = fakeDb();
    const got = await chunks(await handle("u1", { ...respAsk, tools: TOOLS, stream: true }, { config: respConfig(), db: s.db, fetch: fakeAI({ events }).fetch, sleep: noSleep }));
    const deltas = got.map((c) => (c.choices as { delta: Record<string, unknown> }[])[0]!.delta);
    expect(deltas[0]).toEqual({ tool_calls: [{ index: 0, id: "call_a", type: "function", function: { name: "read_file", arguments: "" } }] });
    expect(deltas[1]).toEqual({ tool_calls: [{ index: 0, function: { arguments: "{\"pa" } }] });
    expect(deltas[3]).toEqual({ tool_calls: [{ index: 1, id: "call_b", type: "function", function: { name: "read_file", arguments: "" } }] });
    expect(got.at(-1)).toMatchObject({ choices: [{ finish_reason: "tool_calls" }] });
    const n = fakeDb();
    const r = await handle("u1", { ...respAsk, tools: TOOLS }, { config: respConfig(), db: n.db, fetch: fakeAI({ events }).fetch, sleep: noSleep });
    expect(bodyOf(r).choices[0]).toEqual({ index: 0, finish_reason: "tool_calls", message: { role: "assistant", content: null,
      tool_calls: [{ id: "call_a", type: "function", function: { name: "read_file", arguments: "{\"path\":\"a.txt\"}" } }, { id: "call_b", type: "function", function: { name: "read_file", arguments: "{}" } }],
      orqestra_reasoning: [{ type: "reasoning", id: "rs_0", encrypted_content: ENC }] } });
  });
  it("an answer cut short by the token limit ends with length and is charged", async () => {
    const { db, settled } = fakeDb();
    const r = await handle("u1", respAsk, { config: respConfig(), db, fetch: fakeAI({ events: responsesStream({ text: ["Hej"], usage: respUsage(20, 1000), end: "incomplete" }) }).fetch, sleep: noSleep });
    expect(bodyOf(r).choices[0].finish_reason).toBe("length");
    expect(settled[0]).toMatchObject({ outcome: "ok", cost: Math.ceil(20 * 2 + 1000 * 10) });
  });
  it("a failed response is not charged", async () => {
    const { db, settled, left } = fakeDb();
    const r = await handle("u1", respAsk, { config: respConfig(), db, fetch: fakeAI({ events: responsesStream({ text: ["Hej"], end: "failed" }) }).fetch, sleep: noSleep });
    expect(r.status).toBe(502);
    expect(settled[0]).toMatchObject({ outcome: "unknown", charged: 0 });
    expect(left()).toBe(1_000_000);
  });
  it("long input (above 272K tokens) is charged at the long price for the whole request", async () => {
    const { db, settled } = fakeDb(100_000_000);
    await handle("u1", respAsk, { config: respConfig(), db, fetch: fakeAI({ events: responsesStream({ text: ["Hej"], usage: respUsage(300_000, 100, 200_000, 0) }) }).fetch, sleep: noSleep });
    expect(settled[0]!.cost).toBe(Math.ceil(100_000 * 4 + 200_000 * 0.2 + 100 * 15));
    const { db: db2, settled: s2 } = fakeDb(100_000_000);
    await handle("u1", respAsk, { config: respConfig(), db: db2, fetch: fakeAI({ events: responsesStream({ text: ["Hej"], usage: respUsage(272_000, 100) }) }).fetch, sleep: noSleep });
    expect(s2[0]!.cost).toBe(Math.ceil(272_000 * 2 + 100 * 10));
  });
  it("stopped by the person while it reasons: the hidden reasoning is estimated from the time it ran", async () => {
    const { db, settled } = fakeDb();
    let clock = 1_000_000;
    const signal = new AbortController();
    let connected = () => {};
    const ready = new Promise<void>((resolve) => { connected = resolve; });
    const fetch: Fetch = async (_url, init) => {
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type: "response.created", response: { id: "r" } })}\n\n`));
          init.signal!.addEventListener("abort", () => c.error(new DOMException("aborted", "AbortError")));
          connected();
        },
      });
      return { ok: true, status: 200, body };
    };
    const r = handle("u1", respAsk, { config: respConfig(), db, fetch, sleep: noSleep, signal: signal.signal, now: () => clock });
    await ready;
    clock += 3000;
    signal.abort();
    await r;
    // Three seconds at 200 tokens a second: 600 reasoning tokens; the input is estimated from the request.
    expect(settled[0]).toMatchObject({ outcome: "cancelled", usage: { output: 600 }, info: { estimated: true } });
    expect(settled[0]!.charged).toBeGreaterThan(600 * 10 - 1);
  });
  it("the reasoning estimate never goes over the token limit", async () => {
    const { db, settled } = fakeDb();
    let clock = 0;
    const signal = new AbortController();
    let connected = () => {};
    const ready = new Promise<void>((resolve) => { connected = resolve; });
    const fetch: Fetch = async (_url, init) => ({ ok: true, status: 200, body: new ReadableStream<Uint8Array>({ start(c) { init.signal!.addEventListener("abort", () => c.error(new DOMException("aborted", "AbortError"))); connected(); } }) });
    const r = handle("u1", respAsk, { config: respConfig(), db, fetch, sleep: noSleep, signal: signal.signal, now: () => clock });
    await ready;
    clock += 3_600_000;
    signal.abort();
    await r;
    expect(settled[0]!.usage.output).toBe(1000);
  });
  it("a request cancelled before the provider starts releases its hold without contacting the provider", async () => {
    const { db, reserved, settled, left } = fakeDb();
    const signal = new AbortController();
    const reserve = db.reserve;
    db.reserve = async (...args) => {
      const hold = await reserve(...args);
      signal.abort();
      return hold;
    };
    let calls = 0;
    const fetch: Fetch = async () => { calls++; throw new Error("unexpected provider call"); };
    await handle("u1", respAsk, { config: respConfig(), db, fetch, sleep: noSleep, signal: signal.signal });
    expect(calls).toBe(0);
    expect(reserved).toHaveLength(1);
    expect(settled).toHaveLength(1);
    expect(settled[0]).toMatchObject({ outcome: "cancelled", cost: 0, charged: 0, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } });
    expect(left()).toBe(1_000_000);
  });
  it("retries zero-cost cancellation of the same hold without contacting the provider", async () => {
    for (const failures of [2, 99]) {
      const { db, reserved, settled, left } = fakeDb(1_000_000, { settleFailures: failures });
      const signal = new AbortController();
      const reserve = db.reserve;
      db.reserve = async (...args) => {
        const hold = await reserve(...args);
        signal.abort();
        return hold;
      };
      const settle = db.settle;
      const attempts: Parameters<Database["settle"]>[] = [];
      db.settle = async (...args) => {
        attempts.push(args);
        return settle(...args);
      };
      let calls = 0;
      const fetch: Fetch = async () => { calls++; throw new Error("unexpected provider call"); };
      const r = await handle("u1", respAsk, { config: respConfig(), db, fetch, sleep: noSleep, signal: signal.signal });
      expect(r.status).toBe(502);
      expect(calls).toBe(0);
      expect(reserved).toHaveLength(1);
      expect(attempts).toHaveLength(3);
      for (const attempt of attempts) {
        expect(attempt).toEqual(["h1", "cancelled", { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, 0, 0, { estimated: false, status: null }]);
      }
      // A lost settlement is not a confirmed refund. The database expires the remaining hold later.
      expect(settled).toHaveLength(failures === 2 ? 1 : 0);
      expect(left()).toBe(failures === 2 ? 1_000_000 : 1_000_000 - reserved[0]!.micros);
    }
  });

});


describe("native Gemini gateway", () => {
  const model = "gemini-3.8-flash";
  const request = { ...ask, model, reasoning_effort: "medium", stream: false };
  const events = [
    { candidates: [{ content: { parts: [{ text: "private", thought: true }, { text: "Hej!" }] }, index: 0 }] },
    { candidates: [{ finishReason: "STOP", index: 0 }], usageMetadata: { promptTokenCount: 100, cachedContentTokenCount: 20, candidatesTokenCount: 20, thoughtsTokenCount: 40, totalTokenCount: 160 } },
  ];
  const enabled = () => {
    const env: Record<string, string> = { ...ENV, GEMINI_API_KEY: "test-g" };
    return configFrom(n => env[n], Date.parse("2026-12-08T00:00:00Z"));
  };
  it("adds Google models only with the key, without changing other rates; handles the published price change", () => {
    expect(parseRates(geminiRates(Date.parse("2026-12-31T12:00:00Z")))[model]).toMatchObject({ provider: "google", input: 0.75, output: 3.75, tools: false });
    expect(parseRates(geminiRates(Date.parse("2027-01-02T00:00:00Z")))[model]).toMatchObject({ input: 1.5, output: 7.5 });
    expect(enabled().rates["gpt-x"]).toEqual(config().rates["gpt-x"]);
    expect(config().rates[model]).toBeUndefined();
    expect((modelList(enabled()).data as {id:string}[]).some(m=>m.id===model)).toBe(true);
    expect(config({}, { GEMINI_API_KEY: "test-g", GATEWAY_GEMINI_ENABLED: "false" }).keys.google).toBeUndefined();
    expect(parseRates(JSON.stringify({g:{provider:"google",input:1,output:2,tools:true}})).g?.tools).toBe(false);
  });
  it("sends a native authenticated request, excludes thoughts from text and bills all output including thoughts", async () => {
    const ai = fakeAI({ events });
    const { db, reserved, settled } = fakeDb();
    const r = await handle("u1", request, { config: enabled(), db, fetch: ai.fetch, sleep: noSleep });
    expect(r.status).toBe(200);
    expect(ai.sent[0]).toMatchObject({url:"https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:streamGenerateContent?alt=sse",headers:{"x-goog-api-key":"test-g"},body:{contents:[{role:"user",parts:[{text:"Hej"}]}],systemInstruction:{parts:[{text:"Be brief."}]},generationConfig:{candidateCount:1,maxOutputTokens:1000,thinkingConfig:{thinkingLevel:"MEDIUM",includeThoughts:false}}}});
    expect(reserved[0]).toMatchObject({ provider: "google", model });
    expect(bodyOf(r).choices[0].message.content).toBe("Hej!");
    expect(settled[0]).toMatchObject({outcome:"ok",usage:{input:80,cacheRead:20,cacheWrite:0,output:60},cost:287,charged:287});
  });
  it("relays text streaming and does not send an unsupported tool call", async () => {
    const ai = fakeAI({events}); const {db} = fakeDb();
    const r = await handle("u1",{...request,stream:true},{config:enabled(),db,fetch:ai.fetch,sleep:noSleep});
    expect(JSON.stringify(await chunks(r))).toContain("Hej!");
    expect(parseRequest({...request,tools:[{type:"function",function:{name:"read_file",parameters:{type:"object"}}}]},enabled())).toEqual({error:"model_without_tools"});
  });
  it("keeps a Google rate refusal distinct from Orqestra budget limits",async()=>{
    const ai=fakeAI({status:429});const {db,settled}=fakeDb();
    const r=await handle("u1",request,{config:enabled(),db,fetch:ai.fetch,sleep:noSleep});
    expect(r.status).toBe(503);expect(bodyOf(r).error.code).toBe("provider_busy");expect(settled[0]?.charged).toBe(0);
  });
  it("does not settle a stopped but unmetered upstream stream as successful",async()=>{
    const ai=fakeAI({events:[events[0],{candidates:[{finishReason:"STOP",index:0}]}]});const {db,settled}=fakeDb();
    const r=await handle("u1",request,{config:enabled(),db,fetch:ai.fetch,sleep:noSleep});
    expect(r.status).toBe(502);expect(settled[0]?.outcome).toBe("unknown");
  });
});

describe("DeepSeek gateway", () => {
  const model = "deepseek-flash";
  const request = { ...ask, model, reasoning_effort: "high" };
  const enabled = () => config({}, { DEEPSEEK_API_KEY: "test-d", GATEWAY_DEEPSEEK_ENABLED: "true" });
  it("uses explicit activation and preserves other providers", () => {
    expect(config({}, {DEEPSEEK_API_KEY:"test-d"}).keys.deepseek).toBeUndefined();
    expect(enabled().rates["gpt-x"]).toEqual(config().rates["gpt-x"]);
    expect(parseRates(deepseekRates())[model]).toMatchObject({provider:"deepseek",input:0.3,output:1.2,tools:true,vision:true,pdf:false});
    expect(enabled().rates["deepseek-v4-pro"]?.vision).toBe(false);
    expect((modelList(enabled()).data as {id:string}[]).some(m=>m.id===model)).toBe(true);
  });
  it("streams only visible content and bills cached input plus all completion tokens", async () => {
    const events = [
      {choices:[{index:0,delta:{reasoning_content:"private reasoning"},finish_reason:null}]},
      {choices:[{index:0,delta:{content:"Hej!"},finish_reason:null}]},
      {choices:[{index:0,delta:{},finish_reason:"stop"}]},
      {choices:[],usage:{prompt_tokens:1000,prompt_cache_hit_tokens:500,prompt_cache_miss_tokens:500,completion_tokens:100,total_tokens:1100}},
      "[DONE]"
    ];
    const ai=fakeAI({events});const {db,settled,reserved}=fakeDb();
    const r=await handle("u1",{...request,stream:true},{config:enabled(),db,fetch:ai.fetch,sleep:noSleep});
    expect(r.status).toBe(200);
    const output=JSON.stringify(await chunks(r));
    expect(output).toContain("Hej!");expect(output).not.toContain("private reasoning");
    expect(ai.sent[0]).toMatchObject({url:"https://api.deepseek.com/chat/completions",headers:{authorization:"Bearer test-d"},body:{max_tokens:1000,thinking:{type:"enabled"},reasoning_effort:"high"}});
    expect(reserved[0]).toMatchObject({provider:"deepseek",model});
    expect(settled[0]).toMatchObject({outcome:"ok",usage:{input:500,cacheRead:500,cacheWrite:0,output:100},cost:273,charged:273});
  });
  it("uses non-thinking mode for tool calls and preserves the tool result", async () => {
    const events=[
      {choices:[{index:0,delta:{tool_calls:[{index:0,id:"call_1",type:"function",function:{name:"read_file",arguments:"{}"}}]},finish_reason:null}]},
      {choices:[{index:0,delta:{},finish_reason:"tool_calls"}]},
      {choices:[],usage:{prompt_tokens:100,completion_tokens:10}}, "[DONE]"
    ];
    const ai=fakeAI({events});const {db}=fakeDb();
    const r=await handle("u1",{...request,tools:[{type:"function",function:{name:"read_file",parameters:{type:"object"}}}]},{config:enabled(),db,fetch:ai.fetch,sleep:noSleep});
    expect(bodyOf(r).choices[0].message.tool_calls[0]).toMatchObject({id:"call_1",function:{name:"read_file",arguments:"{}"}});
    expect(ai.sent[0]?.body.thinking).toEqual({type:"disabled"});
    expect(ai.sent[0]?.body.reasoning_effort).toBeUndefined();
  });
  it("treats a provider balance failure or rate limit as upstream unavailable, not Orqestra quota",async()=>{
    for(const status of [402,429]){
      const ai=fakeAI({status});const {db,settled}=fakeDb();
      const r=await handle("u1",request,{config:enabled(),db,fetch:ai.fetch,sleep:noSleep});
      expect(r.status).toBe(503);expect(bodyOf(r).error.code).toBe(({402:"provider_no_balance",404:"provider_config"} as Record<number,string>)[status]??"provider_busy");
      expect(settled[0]).toMatchObject({outcome:"failed",charged:0});
    }
  });
});

describe("why an AI company refused", () => {
  const stream = (json: unknown) => new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new TextEncoder().encode(JSON.stringify(json))); c.close(); } });
  it("knows an Anthropic account out of credit from its message, without keeping the message", async () => {
    const e = await readUpstreamError(stream({ type: "error", error: { type: "invalid_request_error", message: "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits." } }));
    expect(e).toEqual({ code: "invalid_request_error", type: "invalid_request_error", credit: true });
    expect(upstreamFailure(400, e)).toBe("provider_no_balance");
    const bad = await readUpstreamError(stream({ type: "error", error: { type: "invalid_request_error", message: "max_tokens: field required" } }));
    expect(upstreamFailure(400, bad)).toBe("provider_rejected");
  });
});

describe("OpenRouter free-only gateway", () => {
  const model = "openrouter-free";
  const request = { ...ask, model };
  const enabled = () => config({}, { OPENROUTER_API_KEY: "test-r", GATEWAY_OPENROUTER_ENABLED: "true" });
  it("only offers the free router on explicit activation and does not change paid rates", () => {
    expect(config({}, {OPENROUTER_API_KEY:"test-r"}).keys.openrouter).toBeUndefined();
    expect(enabled().rates["gpt-x"]).toEqual(config().rates["gpt-x"]);
    expect(enabled().rates[model]).toMatchObject({provider:"openrouter",input:0,output:0,tools:false,vision:false,pdf:false,reasoning:false});
    expect(parseRates(JSON.stringify({"openrouter-paid":{provider:"openrouter",input:1,output:2}}))).toEqual({});
    expect((modelList(enabled()).data as {id:string}[]).some(m=>m.id===model)).toBe(true);
  });
  it("sends a free-only request with privacy filters and settles at zero cost", async () => {
    const ai=fakeAI({events:[
      {choices:[{index:0,delta:{content:"Hej!"},finish_reason:null}]},
      {choices:[{index:0,delta:{},finish_reason:"stop"}]},
      {choices:[],usage:{prompt_tokens:100,completion_tokens:10,total_tokens:110,cost:0}}, "[DONE]"
    ]});
    const {db,reserved,settled}=fakeDb();
    const r=await handle("u1",request,{config:enabled(),db,fetch:ai.fetch,sleep:noSleep});
    expect(r.status).toBe(200);
    expect(bodyOf(r).choices[0].message.content).toBe("Hej!");
    expect(ai.sent[0]).toMatchObject({url:"https://openrouter.ai/api/v1/chat/completions",headers:{authorization:"Bearer test-r"},body:{model:"openrouter/free",provider:{data_collection:"deny",zdr:true,max_price:{prompt:0,completion:0}}}});
    expect(reserved[0]).toMatchObject({provider:"openrouter",model,micros:0,providerMicros:0});
    expect(settled[0]).toMatchObject({outcome:"ok",cost:0,charged:0});
    expect(parseRequest({...request,tools:[{type:"function",function:{name:"read_file",parameters:{type:"object"}}}]},enabled())).toEqual({error:"model_without_tools"});
  });
  it("treats a refused free route as upstream unavailability and never attempts a paid OpenRouter model", async () => {
    for(const status of [402,404,429,503]){
      const ai=fakeAI({status});const {db,settled}=fakeDb();
      const r=await handle("u1",request,{config:enabled(),db,fetch:ai.fetch,sleep:noSleep});
      expect(r.status).toBe(503);expect(bodyOf(r).error.code).toBe(({402:"provider_no_balance",404:"provider_config"} as Record<number,string>)[status]??"provider_busy");
      expect(settled[0]).toMatchObject({outcome:"failed",charged:0});
      expect(ai.sent).toHaveLength(1);
    }
  });
});

describe("Grok gateway", () => {
  const model = "grok-4.7";
  const request = { ...ask, model, reasoning_effort: "high" };
  const enabled = () => config({}, { GROK_API_KEY: "test-xai", GATEWAY_GROK_ENABLED: "true" });
  it("accepts the existing GROK_API_KEY and the conventional alias, only with opt-in", () => {
    expect(config({}, {GROK_API_KEY:"test-xai"}).keys.xai).toBeUndefined();
    expect(config({}, {XAI_API_KEY:"alias",GATEWAY_GROK_ENABLED:"true"}).keys.xai).toBe("alias");
    expect(enabled().keys.xai).toBe("test-xai");
    expect(enabled().rates["gpt-x"]).toEqual(config().rates["gpt-x"]);
    expect(enabled().rates[model]).toMatchObject({provider:"xai",input:2,output:6,tools:true,vision:true,pdf:false,reasoning:true,long:{above:199999,input:4,output:12}});
  });
  it("sends a native Grok request and includes reasoning in cost accounting", async () => {
    const ai=fakeAI({events:[
      {choices:[{index:0,delta:{reasoning_content:"hidden"},finish_reason:null}]},
      {choices:[{index:0,delta:{content:"Hej!"},finish_reason:null}]},
      {choices:[{index:0,delta:{},finish_reason:"stop"}]},
      {choices:[],usage:{prompt_tokens:100,prompt_tokens_details:{cached_tokens:20},completion_tokens:10,total_tokens:140}}, "[DONE]"
    ]});
    const {db,reserved,settled}=fakeDb();
    const r=await handle("u1",request,{config:enabled(),db,fetch:ai.fetch,sleep:noSleep});
    expect(r.status).toBe(200);
    expect(bodyOf(r).choices[0].message.content).toBe("Hej!");
    expect(ai.sent[0]).toMatchObject({url:"https://api.x.ai/v1/chat/completions",headers:{authorization:"Bearer test-xai"},body:{model,max_tokens:1000,reasoning_effort:"high"}});
    expect(reserved[0]).toMatchObject({provider:"xai",model});
    expect(settled[0]).toMatchObject({outcome:"ok",usage:{input:80,cacheRead:20,cacheWrite:0,output:40},cost:410,charged:410});
  });
  it("separates upstream balance and rate limits from user budgets",async()=>{
    for(const status of [402,429]){
      const ai=fakeAI({status});const {db,settled}=fakeDb();
      const r=await handle("u1",request,{config:enabled(),db,fetch:ai.fetch,sleep:noSleep});
      expect(r.status).toBe(503);expect(bodyOf(r).error.code).toBe(({402:"provider_no_balance",404:"provider_config"} as Record<number,string>)[status]??"provider_busy");
      expect(settled[0]).toMatchObject({outcome:"failed",charged:0});
    }
  });
});

describe("Groq free-plan gateway", () => {
  const model = "groq-gpt-oss-120b";
  const request = { ...ask, model, reasoning_effort: "medium" };
  const enabled = () => config({}, { GROQ_API_KEY: "test-q", GATEWAY_GROQ_FREE_ENABLED: "true" });
  it("only exposes explicitly enabled free models with verified capabilities", () => {
    expect(config({}, {GROQ_API_KEY:"test-q"}).keys.groq).toBeUndefined();
    expect(enabled().rates["gpt-x"]).toEqual(config().rates["gpt-x"]);
    expect(enabled().rates[model]).toMatchObject({provider:"groq",input:0,output:0,tools:false,vision:false,pdf:false,reasoning:true});
    expect(enabled().rates["groq-gpt-oss-20b"]).toMatchObject({provider:"groq",input:0,output:0});
    expect(chargeFor(enabled(),0)).toBe(0);
  });
  it("sends a bounded text-only request and settles free usage at zero cost", async () => {
    const ai=fakeAI({events:[
      {choices:[{index:0,delta:{content:"Hej!"},finish_reason:null}]},
      {choices:[{index:0,delta:{},finish_reason:"stop"}]},
      {choices:[],usage:{prompt_tokens:100,completion_tokens:10,total_tokens:110}}, "[DONE]"
    ]});
    const {db,reserved,settled}=fakeDb();
    const r=await handle("u1",request,{config:enabled(),db,fetch:ai.fetch,sleep:noSleep});
    expect(r.status).toBe(200);
    expect(bodyOf(r).choices[0].message.content).toBe("Hej!");
    expect(ai.sent[0]).toMatchObject({url:"https://api.groq.com/openai/v1/chat/completions",headers:{authorization:"Bearer test-q"},body:{model:"openai/gpt-oss-120b",max_completion_tokens:1000,reasoning_effort:"medium",include_reasoning:false}});
    expect(reserved[0]).toMatchObject({provider:"groq",model,micros:0,providerMicros:0});
    expect(settled[0]).toMatchObject({outcome:"ok",cost:0,charged:0});
    expect(parseRequest({...request,tools:[{type:"function",function:{name:"read_file",parameters:{type:"object"}}}]},enabled())).toEqual({error:"model_without_tools"});
  });
  it("handles quota exhaustion without bypassing the account budget",async()=>{
    const ai=fakeAI({status:429});const {db,settled}=fakeDb();
    const r=await handle("u1",request,{config:enabled(),db,fetch:ai.fetch,sleep:noSleep});
    expect(r.status).toBe(503);expect(bodyOf(r).error.code).toBe("provider_busy");
    expect(settled[0]).toMatchObject({outcome:"failed",charged:0});
  });
});

describe("Cloudflare Workers Free gateway", () => {
  const account = "1234567890abcdef1234567890abcdef";
  const model = "cloudflare-gemma-4-26b";
  const env = { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: "test-cf", GATEWAY_CLOUDFLARE_FREE_ENABLED: "true" };
  const enabled = () => config({}, env);
  const request = { ...ask, model };
  it("requires explicit free-plan confirmation, a valid account ID and token", () => {
    expect(config({}, { ...env, GATEWAY_CLOUDFLARE_FREE_ENABLED: "false" }).keys.cloudflare).toBeUndefined();
    expect(config({}, { ...env, CLOUDFLARE_ACCOUNT_ID: "invalid" }).keys.cloudflare).toBeUndefined();
    expect(config({}, { ...env, CLOUDFLARE_API_TOKEN: "" }).keys.cloudflare).toBeUndefined();
    expect(enabled().rates["gpt-x"]).toEqual(config().rates["gpt-x"]);
    expect(enabled().rates[model]).toMatchObject({ provider: "cloudflare", input: 0, output: 0, tools: false, vision: false, pdf: false });
    expect(enabled().rates["cloudflare-glm-4.7-flash"]?.provider).toBe("cloudflare");
    expect(enabled().rates["cloudflare-nemotron-3-120b"]).toBeUndefined();
    expect(enabled().rates["cloudflare-llama-3.3-70b"]).toMatchObject({ provider: "cloudflare", input: 0, output: 0, tools: false, vision: false, pdf: false });
    expect(enabled().rates["cloudflare-mistral-small-3.1"]).toMatchObject({ provider: "cloudflare", input: 0, output: 0, tools: false, vision: false, pdf: false });
    expect(parseRates(JSON.stringify({ "cloudflare-unapproved": { provider: "cloudflare", input: 0, output: 0 } }))).toEqual({});
  });
  it("routes Llama and Mistral through the existing free Cloudflare connection", async () => {
    for (const [id, upstream] of [
      ["cloudflare-llama-3.3-70b", "@cf/meta/llama-3.3-70b-instruct-fp8-fast"],
      ["cloudflare-mistral-small-3.1", "@cf/mistralai/mistral-small-3.1-24b-instruct"],
    ]) {
      const ai = fakeAI({ events: [
        { choices: [{ index: 0, delta: { content: "Hej!" }, finish_reason: null }] },
        { choices: [], usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } },
        { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }, "[DONE]"
      ] });
      const { db, reserved, settled } = fakeDb();
      const r = await handle("u1", { ...request, model: id }, { config: enabled(), db, fetch: ai.fetch, sleep: noSleep });
      expect(r.status).toBe(200);
      expect(ai.sent[0]).toMatchObject({ body: { model: upstream, stream: true } });
      expect(reserved[0]).toMatchObject({ provider: "cloudflare", model: id, micros: 0 });
      expect(settled[0]).toMatchObject({ outcome: "ok", cost: 0, charged: 0 });
    }
  });
  it("maps local IDs to documented models and records zero charges", async () => {
    const ai = fakeAI({ events: [
      { choices: [{ index: 0, delta: { content: "Hej!" }, finish_reason: null }] },
      { choices: [], usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } },
      { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }, "[DONE]"
    ] });
    const { db, reserved, settled } = fakeDb();
    const r = await handle("u1", request, { config: enabled(), db, fetch: ai.fetch, sleep: noSleep });
    expect(r.status).toBe(200);
    expect(bodyOf(r).choices[0].message.content).toBe("Hej!");
    expect(ai.sent[0]).toMatchObject({ url: "https://api.cloudflare.com/client/v4/accounts/" + account + "/ai/v1/chat/completions", headers: { authorization: "Bearer test-cf" }, body: { model: "@cf/google/gemma-4-26b-a4b-it", max_completion_tokens: 1000, stream: true, store: false } });
    expect(reserved[0]).toMatchObject({ provider: "cloudflare", model, micros: 0, providerMicros: 0 });
    expect(settled[0]).toMatchObject({ outcome: "ok", cost: 0, charged: 0 });
  });
  it("rejects tool requests and supports fallback on provider quota exhaustion", async () => {
    expect(parseRequest({ ...request, tools: [{ type: "function", function: { name: "read_file", parameters: { type: "object" } } }] }, enabled())).toEqual({ error: "model_without_tools" });
    const ai = fakeAI({ status: 429 }); const { db, settled } = fakeDb();
    const r = await handle("u1", request, { config: enabled(), db, fetch: ai.fetch, sleep: noSleep });
    expect(r.status).toBe(503); expect(bodyOf(r).error.code).toBe("provider_busy");
    expect(settled[0]).toMatchObject({ outcome: "failed", charged: 0 });
  });
});

describe("Kimi gateway", () => {
  const model = "kimi-k3.1-pro";
  const request = { ...ask, model };
  const enabled = () => config({}, { KIMI_API_KEY: "test-k", GATEWAY_KIMI_ENABLED: "true" });
  it("only exposes explicitly enabled Kimi with conservative capabilities", () => {
    expect(config({}, {KIMI_API_KEY:"test-k"}).keys.kimi).toBeUndefined();
    expect(config({}, {MOONSHOT_API_KEY:"alias",GATEWAY_KIMI_ENABLED:"true"}).keys.kimi).toBe("alias");
    expect(enabled().rates["gpt-x"]).toEqual(config().rates["gpt-x"]);
    expect(enabled().rates[model]).toMatchObject({provider:"kimi",input:2,output:10,tools:false,vision:false,pdf:false,reasoning:false});
    expect(parseRequest({...request,tools:[{type:"function",function:{name:"read_file",parameters:{type:"object"}}}]},enabled())).toEqual({error:"model_without_tools"});
  });
  it("streams only visible content and accounts for cached and reasoning tokens", async () => {
    const ai=fakeAI({events:[
      {choices:[{index:0,delta:{reasoning_content:"private"},finish_reason:null}]},
      {choices:[{index:0,delta:{content:"Hej!"},finish_reason:null}]},
      {choices:[{index:0,delta:{},finish_reason:"stop"}]},
      {choices:[],usage:{prompt_tokens:100,prompt_tokens_details:{cached_tokens:20},completion_tokens:10,total_tokens:140}}, "[DONE]"
    ]});
    const {db,reserved,settled}=fakeDb();
    const r=await handle("u1",request,{config:enabled(),db,fetch:ai.fetch,sleep:noSleep});
    expect(r.status).toBe(200);
    expect(bodyOf(r).choices[0].message.content).toBe("Hej!");
    expect(ai.sent[0]).toMatchObject({url:"https://api.moonshot.ai/v1/chat/completions",headers:{authorization:"Bearer test-k"},body:{model,max_tokens:1000,stream:true}});
    expect(reserved[0]).toMatchObject({provider:"kimi",model});
    expect(settled[0]).toMatchObject({outcome:"ok",usage:{input:80,cacheRead:20,cacheWrite:0,output:40},cost:564,charged:564});
  });
  it("handles credit and rate refusals without charging the request",async()=>{
    for(const status of [402,429]){
      const ai=fakeAI({status});const {db,settled}=fakeDb();
      const r=await handle("u1",request,{config:enabled(),db,fetch:ai.fetch,sleep:noSleep});
      expect(r.status).toBe(503);expect(bodyOf(r).error.code).toBe(({402:"provider_no_balance",404:"provider_config"} as Record<number,string>)[status]??"provider_busy");
      expect(settled[0]).toMatchObject({outcome:"failed",charged:0});
    }
  });
});

describe("Cohere trial gateway", () => {
  const user = "12345678-1234-1234-1234-123456789abc";
  const model = "command-a-plus-05-2026";
  const env = { COHERE_API_KEY: "test-co", GATEWAY_COHERE_TRIAL_ENABLED: "true", GATEWAY_COHERE_TEST_USERS: user };
  const enabled = () => config({}, env);
  // The shared ask fixture has a project ID; the trial only allows personal requests.
  const request = { ...ask, model, project_id: null };
  const visible = (c: GatewayConfig, id?: string) => (modelList(c, id).data as {id:string}[]).some(m => m.id === model);
  it("fails closed for missing opt-in or test user and never lists the trial model to other accounts", () => {
    expect(config({}, { ...env, GATEWAY_COHERE_TRIAL_ENABLED: "false" }).keys.cohere).toBeUndefined();
    expect(config({}, { ...env, GATEWAY_COHERE_TEST_USERS: "invalid" }).keys.cohere).toBeUndefined();
    expect(visible(enabled())).toBe(false);
    expect(visible(enabled(), "u1")).toBe(false);
    expect(visible(enabled(), user)).toBe(true);
    expect(enabled().rates[model]).toMatchObject({ provider: "cohere", input: 0, output: 0, tools: false, vision: false, pdf: false, reasoning: false });
    expect(parseRates(JSON.stringify({ [model]: { provider: "cohere", input: 1, output: 1 } }))).toEqual({});
  });
  it("blocks direct requests from other users and shared projects before any reservation or upstream call", async () => {
    const {db,reserved} = fakeDb();
    const ai = fakeAI({});
    for (const [id,body] of [[ "u1", request ], [ user, { ...request, project_id: "p1" } ]] as const) {
      const r = await handle(id, body, { config: enabled(), db, fetch: ai.fetch, sleep: noSleep });
      expect(r.status).toBe(400);
      expect(bodyOf(r).error.code).toBe("model_not_offered");
    }
    expect(reserved).toEqual([]);
    expect(ai.sent).toEqual([]);
  });
  it("uses native streaming, hides reasoning and records zero-cost trial usage for the dedicated tester", async () => {
    const ai = fakeAI({ events: [
      { type: "content-delta", index: 0, delta: { message: { content: { thinking: "private" } } } },
      { type: "content-delta", index: 1, delta: { message: { content: { text: "Hej!" } } } },
      { type: "message-end", delta: { finish_reason: "COMPLETE", usage: { tokens: { input_tokens: 100, output_tokens: 10 } } } }
    ] });
    const {db,reserved,settled} = fakeDb();
    const r = await handle(user, request, { config: enabled(), db, fetch: ai.fetch, sleep: noSleep });
    expect(r.status).toBe(200);
    expect(bodyOf(r).choices[0].message.content).toBe("Hej!");
    expect(ai.sent[0]).toMatchObject({url:"https://api.cohere.com/v2/chat",headers:{authorization:"Bearer test-co"},body:{model,stream:true,max_tokens:1000,thinking:{type:"disabled"}}});
    expect(reserved[0]).toMatchObject({provider:"cohere",model,project:null,micros:0,providerMicros:0});
    expect(settled[0]).toMatchObject({outcome:"ok",cost:0,charged:0,usage:{input:100,output:10,cacheRead:0,cacheWrite:0}});
  });
  it("returns provider busy at the trial rate limit", async () => {
    const ai = fakeAI({status:429}); const {db,settled} = fakeDb();
    const r = await handle(user,request,{config:enabled(),db,fetch:ai.fetch,sleep:noSleep});
    expect(r.status).toBe(503);
    expect(bodyOf(r).error.code).toBe("provider_busy");
    expect(settled[0]).toMatchObject({outcome:"failed",charged:0});
  });
});

describe("number tokens from Cloudflare", () => {
  it("keeps a token sent as a JSON number, with its space after a word", async () => {
    const chunk = (content: unknown) => ({ choices: [{ delta: { content } }] });
    const text: string[] = [];
    for await (const p of providerPieces("cloudflare", sse([chunk("Du har"), chunk(10), chunk(" 000 kronor, 20"), chunk(26), chunk(".")]))) if (p.text) text.push(p.text);
    expect(text.join("")).toBe("Du har 10 000 kronor, 2026.");
  });
});

describe("GPT family opt-in", () => {
  const ON = { OPENAI_API_KEY: "test-o", GATEWAY_GPT_FAMILY_ENABLED: "true" };
  const FAMILY = ["gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.1-terra", "gpt-6.1-sol", "gpt-6-astra", "gpt-6-sol", "gpt-6-luna", "gpt-5.6-luna", "gpt-5.6-terra"];
  it("is offered only when turned on and an OpenAI key exists, through the Responses API", () => {
    expect(config().rates["gpt-6.2-astra"]).toBeUndefined();
    expect(config({}, { OPENAI_API_KEY: "test-o" }).rates["gpt-6.2-astra"]).toBeUndefined();
    expect(config({}, { GATEWAY_GPT_FAMILY_ENABLED: "true", OPENAI_API_KEY: "" }).rates["gpt-6.2-astra"]).toBeUndefined();
    const on = config({}, ON);
    for (const id of FAMILY) expect(on.rates[id]).toMatchObject({ provider: "openai", api: "responses", tools: true, reasoning: true });
    const listed = (modelList(on).data as { id: string }[]).map((m) => m.id);
    for (const id of FAMILY) expect(listed).toContain(id);
  });
  it("charges OpenAI's published Standard prices, with long context above 272K", () => {
    const r = config({}, ON).rates;
    expect(r["gpt-6.2-astra"]).toMatchObject({ input: 8, output: 40, cacheRead: 0.4, long: { above: 272000, input: 16, output: 60, cacheRead: 0.8 } });
    expect(r["gpt-6.1-terra"]).toMatchObject({ input: 1, output: 5, cacheRead: 0.05, efforts: ["none", "low", "medium", "high", "xhigh", "max"] });
    expect(r["gpt-6-astra"]).toMatchObject({ input: 10, output: 50, cacheRead: 1 });
    expect(r["gpt-6-sol"]).toMatchObject({ input: 2, output: 10, cacheRead: 0.2 });
    expect(r["gpt-6.1-sol"]).toMatchObject({ input: 2, output: 10, cacheRead: 0.1, efforts: ["low", "medium", "high"] });
    expect(r["gpt-5.6-luna"]).toMatchObject({ input: 0.2, output: 1.2, cacheRead: 0.02 });
    // A cache write is never priced below the input price.
    for (const rate of Object.values(parseRates(gptFamilyRates()))) expect(rate.cacheWrite).toBeGreaterThanOrEqual(rate.input);
  });
  it("keeps the operator's own GPT prices and every other GATEWAY_RATES entry", () => {
    const own = config({}, { ...ON, GATEWAY_RATES: JSON.stringify({ "gpt-6.2-sol": { provider: "openai", api: "responses", input: 3, output: 11 } }) });
    expect(own.rates["gpt-6.2-sol"]).toMatchObject({ input: 3, output: 11 });
    expect(own.rates["gpt-6.2-astra"]?.input).toBe(8);
    expect(config({}, ON).rates["claude-x"]).toEqual(config().rates["claude-x"]);
  });
});

describe("Claude Opus opt-in", () => {
  const ON = { ANTHROPIC_API_KEY: "test-a", GATEWAY_OPUS_ENABLED: "true" };
  it("is offered only when turned on and an Anthropic key exists, at the published rates", () => {
    expect(config().rates["claude-opus-5-5"]).toBeUndefined();
    expect(config({}, { ANTHROPIC_API_KEY: "test-a" }).rates["claude-opus-5-5"]).toBeUndefined();
    expect(config({}, { GATEWAY_OPUS_ENABLED: "true", ANTHROPIC_API_KEY: "" }).rates["claude-opus-5-5"]).toBeUndefined();
    expect(config({}, ON).rates["claude-opus-5-5"]).toMatchObject({ provider: "anthropic", input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5, tools: true });
    expect((modelList(config({}, ON)).data as { id: string }[]).some((m) => m.id === "claude-opus-5-5")).toBe(true);
  });
  it("keeps every GATEWAY_RATES entry and never replaces an operator's own Opus price", () => {
    expect(config({}, ON).rates["claude-x"]).toEqual(config().rates["claude-x"]);
    const own = config({}, { ...ON, GATEWAY_RATES: JSON.stringify({ "claude-opus-5-5": { provider: "anthropic", input: 5, output: 25 } }) });
    expect(own.rates["claude-opus-5-5"]?.input).toBe(5);
    expect(parseRates(opusRates())["claude-opus-5-5"]?.output).toBe(20);
  });
});

describe("Claude Fable 5.2 opt-in", () => {
  const ON = { ANTHROPIC_API_KEY: "test-a", GATEWAY_FABLE_ENABLED: "true" };
  const fable = { model: "claude-fable-5-2", messages: [{ role: "user", content: "Hej" }] };
  // An always-thinking answer: a thinking block (empty text, as Anthropic sends it by default), text, then a tool call.
  const thinkingStream = (stop = "tool_use") => [
    { type: "message_start", message: { usage: { input_tokens: 1000, cache_read_input_tokens: 2000, cache_creation_input_tokens: 500, output_tokens: 1 } } },
    { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig/AB+c=" } },
    { type: "content_block_stop", index: 0 },
    { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Jag läser." } },
    { type: "content_block_stop", index: 1 },
    { type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "toolu_1", name: "read_file", input: {} } },
    { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: "{\"path\":" } },
    { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: "\"a.txt\"}" } },
    { type: "content_block_stop", index: 2 },
    { type: "message_delta", delta: { stop_reason: stop }, usage: { output_tokens: 3000 } },
    { type: "message_stop" },
  ];

  it("is offered only when turned on and an Anthropic key exists, at the published rates, with its five levels", () => {
    expect(config().rates["claude-fable-5-2"]).toBeUndefined();
    expect(config({}, { ANTHROPIC_API_KEY: "test-a" }).rates["claude-fable-5-2"]).toBeUndefined();
    expect(config({}, { GATEWAY_FABLE_ENABLED: "true", ANTHROPIC_API_KEY: "" }).rates["claude-fable-5-2"]).toBeUndefined();
    expect(config({}, { GATEWAY_OPUS_ENABLED: "true", ANTHROPIC_API_KEY: "test-a" }).rates["claude-fable-5-2"]).toBeUndefined();
    expect(config({}, ON).rates["claude-fable-5-2"]).toMatchObject({ provider: "anthropic", input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10, tools: true, vision: true, pdf: true, reasoning: true, adaptive: true, efforts: ["low", "medium", "high", "xhigh", "max"], retentionDays: 30, long: null });
    const listed = (modelList(config({}, ON)).data as { id: string; owned_by: string; orqestra: Record<string, unknown> }[]).find((m) => m.id === "claude-fable-5-2");
    expect(listed).toMatchObject({ owned_by: "anthropic", orqestra: { reasoning: true, efforts: ["low", "medium", "high", "xhigh", "max"], api: "messages", terms: { retention_days: 30, zero_retention: false }, input_per_million: 8, output_per_million: 40 } });
  });
  it("keeps every GATEWAY_RATES entry, never replaces an operator's own Fable price, and leaves Opus and Sonnet as they were", () => {
    expect(config({}, ON).rates["claude-x"]).toEqual(config().rates["claude-x"]);
    const own = config({}, { ...ON, GATEWAY_RATES: JSON.stringify({ "claude-fable-5-2": { provider: "anthropic", input: 9, output: 45 } }) });
    expect(own.rates["claude-fable-5-2"]?.input).toBe(9);
    expect(parseRates(fableRates())["claude-fable-5-2"]?.output).toBe(40);
    expect(config({}, { ...ON, GATEWAY_OPUS_ENABLED: "true" }).rates["claude-opus-5-5"]).toMatchObject({ adaptive: true, retentionDays: null, reasoning: false });
    expect(config().rates["claude-x"]).toMatchObject({ adaptive: false, retentionDays: null });
  });
  it("sends adaptive thinking with the level as effort, no sampling or budget, and the beta that drops a mismatched block", async () => {
    const ai = fakeAI({ events: anthropicStream(["Hej"], { input: 10, output: 10 }) });
    await handle("u1", { ...fable, reasoning_effort: "xhigh", max_completion_tokens: 32000 }, { config: config({}, ON), db: fakeDb(100_000_000).db, fetch: ai.fetch, sleep: noSleep });
    const sent = ai.sent[0]!;
    expect(sent.url).toBe("https://api.anthropic.com/v1/messages");
    expect(sent.headers["anthropic-beta"]).toBe("thinking-binding-controls-2026-08-01");
    expect(sent.body).toMatchObject({ model: "claude-fable-5-2", max_tokens: 32000, thinking: { type: "adaptive", block_binding: { prefix_mismatch_behavior: "drop_block" } }, output_config: { effort: "xhigh" } });
    for (const k of ["temperature", "top_p", "top_k"]) expect(sent.body).not.toHaveProperty(k);
    expect(JSON.stringify(sent.body)).not.toContain("budget_tokens");
    // No level asked: none sent, and Anthropic uses its default (high).
    const plain = fakeAI({ events: anthropicStream(["Hej"], { input: 10, output: 10 }) });
    await handle("u1", fable, { config: config({}, ON), db: fakeDb(100_000_000).db, fetch: plain.fetch, sleep: noSleep });
    expect(plain.sent[0]!.body).not.toHaveProperty("output_config");
    // Other Claude models are sent as before.
    const sonnet = fakeAI({ events: anthropicStream(["Hej"], { input: 10, output: 10 }) });
    await handle("u1", { ...fable, model: "claude-x" }, { config: config({}, ON), db: fakeDb().db, fetch: sonnet.fetch, sleep: noSleep });
    expect(sonnet.sent[0]!.body).not.toHaveProperty("thinking");
    expect(sonnet.sent[0]!.headers).not.toHaveProperty("anthropic-beta");
  });
  it("refuses a forced tool call before paying, and lets the model choose", () => {
    const c = config({}, ON);
    expect(parseRequest({ ...fable, tools: TOOLS, tool_choice: "required" }, c)).toEqual({ error: "model_cannot_force_tool" });
    expect(parseRequest({ ...fable, tools: TOOLS, tool_choice: { type: "function", function: { name: "read_file" } } }, c)).toEqual({ error: "model_cannot_force_tool" });
    expect(parseRequest({ ...fable, tools: TOOLS, tool_choice: "auto" }, c)).not.toHaveProperty("error");
    expect(parseRequest({ ...fable, tools: TOOLS }, c)).not.toHaveProperty("error");
    expect(parseRequest({ ...fable, model: "claude-x", tools: TOOLS, tool_choice: "required" }, c)).not.toHaveProperty("error");
  });
  it("is refused where the customer's data rules forbid retention; other models are not", async () => {
    const c = config({}, ON);
    expect(parseRequest({ ...fable, metadata: { data_policy: "no_retention" } }, c)).toEqual({ error: "model_not_allowed_by_data_policy" });
    expect(parseRequest({ ...fable, model: "claude-x", metadata: { data_policy: "no_retention" } }, c)).not.toHaveProperty("error");
    const ai = fakeAI({ events: anthropicStream(["Hej"], { input: 10, output: 10 }) });
    const { db, reserved } = fakeDb(100_000_000);
    const r = await handle("u1", { ...fable, metadata: { data_policy: "no_retention" } }, { config: c, db, fetch: ai.fetch, sleep: noSleep });
    expect(r.status).toBe(400);
    expect(bodyOf(r).error.code).toBe("model_not_allowed_by_data_policy");
    expect(ai.sent).toHaveLength(0);
    expect(reserved).toHaveLength(0);
  });
  it("streams text and tool calls, hands its thinking back whole, and charges thinking as output at Fable's rates", async () => {
    const { db, settled } = fakeDb(100_000_000);
    const got = await chunks(await handle("u1", { ...fable, tools: TOOLS, stream: true }, { config: config({}, ON), db, fetch: fakeAI({ events: thinkingStream() }).fetch, sleep: noSleep }));
    const deltas = got.map((c) => (c.choices as { delta: Record<string, unknown> }[] | undefined)?.[0]?.delta ?? {});
    expect(deltas.some((d) => d.content === "Jag läser.")).toBe(true);
    expect(deltas.some((d) => JSON.stringify(d.tool_calls ?? "").includes("toolu_1"))).toBe(true);
    const carried = deltas.find((d) => d.orqestra_reasoning)?.orqestra_reasoning as { type: string; encrypted_content: string }[];
    expect(carried).toHaveLength(1);
    expect(contentOfCarried({ id: null, encrypted: carried[0]!.encrypted_content })).toEqual([
      { type: "thinking", thinking: "", signature: "sig/AB+c=" },
      { type: "text", text: "Jag läser." },
      { type: "tool_use", id: "toolu_1", name: "read_file", input: { path: "a.txt" } },
    ]);
    expect(got.at(-1)).toMatchObject({ choices: [{ finish_reason: "tool_calls" }] });
    // 1000 input at 8, 2000 cache reads at 0.20, 500 cache writes at 10, 3000 output (thinking included) at 40.
    const cost = Math.ceil(1000 * 8 + 2000 * 0.2 + 500 * 10 + 3000 * 40);
    expect(settled[0]).toMatchObject({ outcome: "ok", usage: { input: 1000, cacheRead: 2000, cacheWrite: 500, output: 3000 }, cost });
  });
  it("sends the thinking back unchanged and in order on the next turn, and refuses one that was tampered with", async () => {
    const first = await handle("u1", { ...fable, tools: TOOLS }, { config: config({}, ON), db: fakeDb(100_000_000).db, fetch: fakeAI({ events: thinkingStream() }).fetch, sleep: noSleep });
    const message = bodyOf(first).choices[0].message;
    expect(message.orqestra_reasoning).toHaveLength(1);
    const next = { ...fable, tools: TOOLS, messages: [{ role: "user", content: "Läs a.txt" }, message, { role: "tool", tool_call_id: "toolu_1", content: "innehåll" }] };
    const ai = fakeAI({ events: anthropicStream(["Klar"], { input: 10, output: 10 }) });
    await handle("u1", next, { config: config({}, ON), db: fakeDb(100_000_000).db, fetch: ai.fetch, sleep: noSleep });
    const sentMessages = ai.sent[0]!.body.messages as { role: string; content: Record<string, unknown>[] }[];
    expect(sentMessages[1]).toEqual({ role: "assistant", content: [
      { type: "thinking", thinking: "", signature: "sig/AB+c=" },
      { type: "text", text: "Jag läser." },
      { type: "tool_use", id: "toolu_1", name: "read_file", input: { path: "a.txt" } },
    ] });
    expect(sentMessages[2]!.content[0]).toMatchObject({ type: "tool_result", tool_use_id: "toolu_1" });
    // A block the gateway did not make (a picture fetched from a link) is never passed on; the turn is rebuilt instead.
    const sneaky = carriedContent([{ type: "thinking", thinking: "", signature: "s" }, { type: "image", source: { type: "url", url: "https://example.com/x.png" } }])!;
    const r = parseRequest({ ...next, messages: [next.messages[0], { ...message, orqestra_reasoning: [{ type: "reasoning", encrypted_content: sneaky.encrypted }] }, next.messages[2]] }, config({}, ON));
    if ("error" in r) throw new Error(r.error);
    expect(JSON.stringify(anthropicMessages(r.messages))).not.toContain("example.com");
    // Other models never get it back (they could not read it).
    const sonnet = parseRequest({ ...next, model: "claude-x" }, config({}, ON));
    if ("error" in sonnet) throw new Error(sonnet.error);
    expect(sonnet.messages[1]).toMatchObject({ role: "assistant", reasoning: [] });
  });
  it("a refusal ends as content_filter and is charged for what was used", async () => {
    const { db, settled } = fakeDb(100_000_000);
    const r = await handle("u1", fable, { config: config({}, ON), db, fetch: fakeAI({ events: anthropicStream([], { input: 50, output: 0 }, "refusal") }).fetch, sleep: noSleep });
    expect(bodyOf(r).choices[0].finish_reason).toBe("content_filter");
    expect(settled[0]).toMatchObject({ outcome: "ok", usage: { input: 50, output: 0 } });
  });
  it("its hold covers the whole answer at Fable's price, so the budget guards stop it before any call", async () => {
    const { db, reserved } = fakeDb(100);
    const ai = fakeAI({ events: anthropicStream(["Hej"], { input: 10, output: 10 }) });
    const r = await handle("u1", { ...fable, max_completion_tokens: 32000 }, { config: config({}, ON), db, fetch: ai.fetch, sleep: noSleep });
    expect(r.status).toBe(402);
    expect(ai.sent).toHaveLength(0);
    expect(reserved[0]!.providerMicros).toBeGreaterThanOrEqual(32000 * 40);
  });
  it("its hold also covers all input at the dearest input price (a cache write) and the thinking handed back", () => {
    const c = config({}, ON);
    const long = "a".repeat(400_000);
    const r = parseRequest({ ...fable, max_completion_tokens: 32000, messages: [{ role: "user", content: long }] }, c);
    if ("error" in r) throw new Error(r.error);
    const rate = c.rates["claude-fable-5-2"]!;
    // 400 000 characters are at most 400 000 tokens; each at 10 (cache write, dearer than 8), plus 32 000 at 40.
    expect(maxProviderMicros(rate, r)).toBeGreaterThanOrEqual(400_000 * 10 + 32_000 * 40);
    // Thinking handed back counts as input too.
    const carried = carriedContent([{ type: "thinking", thinking: "", signature: "s".repeat(50_000) }, { type: "text", text: "x" }])!;
    const withThinking = parseRequest({ ...fable, max_completion_tokens: 32000, messages: [{ role: "user", content: "Hej" }, { role: "assistant", content: "x", orqestra_reasoning: [{ type: "reasoning", encrypted_content: carried.encrypted }] }, { role: "user", content: "Mer" }] }, c);
    if ("error" in withThinking) throw new Error(withThinking.error);
    expect(maxProviderMicros(rate, withThinking)).toBeGreaterThanOrEqual(50_000 * 10 + 32_000 * 40);
  });

  describe("Opus, Sonnet and Haiku 5.5 always think too", () => {
    const RATES5 = JSON.stringify({
      "claude-sonnet-5-5": { provider: "anthropic", input: 2, output: 10, cache_read: 0.1, cache_write: 2.5, tools: true },
      "claude-haiku-5-5": { provider: "anthropic", input: 0.5, output: 2.5, tools: true },
      "claude-sonnet-4-6": { provider: "anthropic", input: 3, output: 15, tools: true },
    });
    const c5 = () => config({}, { ANTHROPIC_API_KEY: "test-a", GATEWAY_OPUS_ENABLED: "true", GATEWAY_RATES: RATES5 });
    it("are marked as always thinking, from the operator's own rates as well; older Claude models are not", () => {
      const c = c5();
      for (const m of ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"]) expect(c.rates[m]).toMatchObject({ adaptive: true, retentionDays: null });
      expect(c.rates["claude-sonnet-4-6"]).toMatchObject({ adaptive: false });
      expect(c.rates["claude-sonnet-5-5"]).toMatchObject({ input: 2, output: 10 });
    });
    it("hand their thinking and the notes between tool calls back unchanged on the next turn", async () => {
      for (const model of ["claude-opus-5-5", "claude-sonnet-5-5"]) {
        const first = await handle("u1", { model, tools: TOOLS, messages: [{ role: "user", content: "Läs a.txt" }] }, { config: c5(), db: fakeDb(100_000_000).db, fetch: fakeAI({ events: thinkingStream() }).fetch, sleep: noSleep });
        const message = bodyOf(first).choices[0].message;
        expect(message.orqestra_reasoning).toHaveLength(1);
        const ai = fakeAI({ events: anthropicStream(["Klar"], { input: 10, output: 10 }) });
        await handle("u1", { model, tools: TOOLS, messages: [{ role: "user", content: "Läs a.txt" }, message, { role: "tool", tool_call_id: "toolu_1", content: "innehåll" }] }, { config: c5(), db: fakeDb(100_000_000).db, fetch: ai.fetch, sleep: noSleep });
        const sent = ai.sent[0]!;
        expect(sent.headers["anthropic-beta"]).toBe("thinking-binding-controls-2026-08-01");
        expect(sent.body).toMatchObject({ thinking: { type: "adaptive", block_binding: { prefix_mismatch_behavior: "drop_block" } } });
        expect(JSON.stringify(sent.body)).not.toContain("budget_tokens");
        expect((sent.body.messages as { content: unknown }[])[1]).toEqual({ role: "assistant", content: [
          { type: "thinking", thinking: "", signature: "sig/AB+c=" },
          { type: "text", text: "Jag läser." },
          { type: "tool_use", id: "toolu_1", name: "read_file", input: { path: "a.txt" } },
        ] });
      }
    });
    it("refuse a forced tool call before paying", () => {
      const c = c5();
      for (const model of ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"]) {
        expect(parseRequest({ model, messages: [{ role: "user", content: "Hej" }], tools: TOOLS, tool_choice: "required" }, c)).toEqual({ error: "model_cannot_force_tool" });
        expect(parseRequest({ model, messages: [{ role: "user", content: "Hej" }], tools: TOOLS, tool_choice: "auto" }, c)).not.toHaveProperty("error");
      }
      expect(parseRequest({ model: "claude-sonnet-4-6", messages: [{ role: "user", content: "Hej" }], tools: TOOLS, tool_choice: "required" }, c)).not.toHaveProperty("error");
    });
    it("send no effort when the rate offers no levels, so Anthropic's default applies", async () => {
      const ai = fakeAI({ events: anthropicStream(["Hej"], { input: 10, output: 10 }) });
      await handle("u1", { model: "claude-opus-5-5", reasoning_effort: "high", messages: [{ role: "user", content: "Hej" }] }, { config: c5(), db: fakeDb(100_000_000).db, fetch: ai.fetch, sleep: noSleep });
      expect(ai.sent[0]!.body).not.toHaveProperty("output_config");
    });
  });
});
