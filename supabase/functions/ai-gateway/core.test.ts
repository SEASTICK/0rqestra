import { describe, expect, it } from "vitest";
import { configFrom, handle, maxMicros, microsFor, parseRates, parseRequest, type Database, type Fetch, type GatewayConfig, type Outcome } from "./core.ts";

// A fake AI company and a fake database: no real requests, no real keys. Rates are made-up test numbers, in USD per
// million tokens.
const RATES = JSON.stringify({
  "claude-x": { provider: "anthropic", input: 3, output: 15 },
  "gpt-x": { provider: "openai", input: 1.25, output: 10 },
  "tiny-x": { provider: "openai", input: 0.05, output: 0.4 },
  "bad model!": { provider: "anthropic", input: 1, output: 1 },
  "other-x": { provider: "other", input: 1, output: 1 },
});
const config = (over: Partial<GatewayConfig> = {}): GatewayConfig => ({ ...configFrom((n) => ({ GATEWAY_ENABLED: "true", GATEWAY_RATES: RATES, ANTHROPIC_API_KEY: "test-a", OPENAI_API_KEY: "test-o" } as Record<string, string>)[n]), ...over });

function fakeDb(balance = 1_000_000, opts: { settleFails?: boolean } = {}) {
  const calls: string[] = [];
  const holds = new Map<string, number>();
  let left = balance;
  const db: Database = {
    async reserve(user, micros) {
      calls.push(`reserve ${micros}`);
      if (micros > left) return { ok: false, reason: "no_credits", balance_micros: left };
      left -= micros;
      const id = `h${holds.size + 1}`;
      holds.set(id, micros);
      return { ok: true, hold_id: id, balance_micros: left };
    },
    async settle(hold, micros, outcome: Outcome, provider, model, input, output) {
      calls.push(`settle ${hold} ${micros} ${outcome} ${provider} ${model} ${input}/${output}`);
      if (opts.settleFails) throw new Error("database down");
      const held = holds.get(hold)!;
      left += held - (outcome === "ok" ? Math.min(micros, held) : 0);
      return { settled: true, balance_micros: left };
    },
  };
  return { db, calls, left: () => left };
}

function fakeAI(reply: { status?: number; body: unknown }) {
  const sent: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] = [];
  const fetch: Fetch = async (url, init) => {
    sent.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return { ok: (reply.status ?? 200) < 300, status: reply.status ?? 200, json: async () => (reply.body instanceof Error ? Promise.reject(reply.body) : reply.body) };
  };
  return { fetch, sent };
}

const ask = { model: "claude-x", system: "Be brief.", messages: [{ role: "user", content: "Hej" }], max_tokens: 1000, project_id: "p1" };

describe("rates and requests", () => {
  it("keeps only valid rates for known AI companies", () => {
    expect(Object.keys(parseRates(RATES))).toEqual(["claude-x", "gpt-x", "tiny-x"]);
    expect(parseRates("not json")).toEqual({});
    expect(configFrom(() => undefined)).toMatchObject({ enabled: false, rates: {}, maxOutputTokens: 8000 });
  });
  it("refuses a model without a rate, broken messages and a request that does not end with the person", () => {
    const c = config();
    expect(parseRequest({ ...ask, model: "gpt-unknown" }, c)).toEqual({ error: "model_not_offered" });
    expect(parseRequest({ ...ask, messages: [] }, c)).toEqual({ error: "invalid_messages" });
    expect(parseRequest({ ...ask, messages: [{ role: "system", content: "x" }] }, c)).toEqual({ error: "invalid_messages" });
    expect(parseRequest({ ...ask, messages: [{ role: "user", content: "a" }, { role: "assistant", content: "b" }] }, c)).toEqual({ error: "invalid_messages" });
    expect(parseRequest({ ...ask, max_tokens: 1e9 }, c)).toMatchObject({ maxTokens: 8000 });
    expect(parseRequest({ ...ask, project_id: "../x" }, c)).toMatchObject({ projectId: null });
  });
  it("counts the real cost in micro-dollars, so a cheap request is not rounded up to a cent", () => {
    const rates = config().rates;
    expect(microsFor(rates["claude-x"]!, 1_000_000, 0)).toBe(3_000_000); // 3 USD
    expect(microsFor(rates["claude-x"]!, 5000, 4000)).toBe(75_000); // 0.075 USD
    expect(microsFor(rates["tiny-x"]!, 100, 50)).toBe(25); // 0.000025 USD, not 0.01
    expect(microsFor(rates["tiny-x"]!, 1, 0)).toBe(1); // a fraction of a micro-dollar rounds up to one
    expect(microsFor(rates["tiny-x"]!, 0, 0)).toBe(0);
    const req = parseRequest(ask, config());
    if ("error" in req) throw new Error(req.error);
    expect(maxMicros(rates["claude-x"]!, req)).toBe(microsFor(rates["claude-x"]!, 12, 1000));
  });
});

describe("handle", () => {
  it("is closed until it is switched on", async () => {
    const { db, calls } = fakeDb();
    const r = await handle("u1", ask, { config: config({ enabled: false }), db, fetch: fakeAI({ body: {} }).fetch });
    expect(r.status).toBe(503);
    expect(calls).toEqual([]);
  });
  it("sends the request to Anthropic with Orqestra's key and settles its own hold with what was used", async () => {
    const { db, calls, left } = fakeDb();
    const long = { ...ask, messages: [{ role: "user", content: "Hej ".repeat(5000) }], max_tokens: 8000 };
    const ai = fakeAI({ body: { content: [{ type: "text", text: "Hej!" }], usage: { input_tokens: 5000, output_tokens: 4000 }, stop_reason: "end_turn" } });
    const r = await handle("u1", long, { config: config(), db, fetch: ai.fetch });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ text: "Hej!", cost_micros: 75_000, usage: { input_tokens: 5000, output_tokens: 4000 } });
    expect(ai.sent[0]!.url).toBe("https://api.anthropic.com/v1/messages");
    expect(ai.sent[0]!.headers["x-api-key"]).toBe("test-a");
    expect(ai.sent[0]!.body).toMatchObject({ model: "claude-x", max_tokens: 8000, system: "Be brief." });
    // Held: 20 009 characters as tokens and 8000 answer tokens at most. Charged: what was used.
    expect(calls).toEqual(["reserve 180027", "settle h1 75000 ok anthropic claude-x 5000/4000"]);
    expect(left()).toBe(1_000_000 - 75_000);
  });
  it("never charges more than was held", async () => {
    const { db } = fakeDb();
    const ai = fakeAI({ body: { content: [{ type: "text", text: "x" }], usage: { input_tokens: 9_000_000, output_tokens: 0 } } });
    const r = await handle("u1", ask, { config: config(), db, fetch: ai.fetch });
    expect(r.body.cost_micros).toBe(maxMicros(config().rates["claude-x"]!, parseRequest(ask, config()) as never));
  });
  it("sends an OpenAI model to OpenAI with the system text first", async () => {
    const { db } = fakeDb();
    const ai = fakeAI({ body: { choices: [{ message: { content: "Hi" }, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 50 } } });
    const r = await handle("u1", { ...ask, model: "tiny-x" }, { config: config(), db, fetch: ai.fetch });
    expect(r.body).toMatchObject({ text: "Hi", stop: "stop", cost_micros: 25 });
    expect(ai.sent[0]!.url).toBe("https://api.openai.com/v1/chat/completions");
    expect(ai.sent[0]!.headers.authorization).toBe("Bearer test-o");
    expect(ai.sent[0]!.body.messages).toEqual([{ role: "system", content: "Be brief." }, { role: "user", content: "Hej" }]);
  });
  it("refuses without enough left, before anything is sent", async () => {
    const { db } = fakeDb(1);
    const ai = fakeAI({ body: {} });
    const r = await handle("u1", ask, { config: config(), db, fetch: ai.fetch });
    expect(r.status).toBe(402);
    expect(ai.sent).toEqual([]);
  });
  it("a refusal from the AI company is 'failed' and free, and says nothing about the key", async () => {
    const { db, calls, left } = fakeDb();
    const r = await handle("u1", ask, { config: config(), db, fetch: fakeAI({ status: 401, body: { error: { message: "invalid x-api-key test-a" } } }).fetch });
    expect(r).toEqual({ status: 502, body: { error: "provider_error" } });
    expect(calls[1]).toMatch(/^settle h1 0 failed /);
    expect(left()).toBe(1_000_000);
  });
  it("a broken connection after sending is 'unknown': free for the person, recorded for the invoice check", async () => {
    const { db, calls, left } = fakeDb();
    const thrown = await handle("u1", ask, { config: config(), db, fetch: async () => { throw new Error("network test-a"); } });
    expect(thrown).toEqual({ status: 502, body: { error: "provider_unreachable" } });
    const unreadable = await handle("u1", ask, { config: config(), db, fetch: fakeAI({ body: new Error("cut off") }).fetch });
    expect(unreadable).toEqual({ status: 502, body: { error: "provider_unreadable" } });
    expect(calls.filter((c) => c.startsWith("settle")).map((c) => c.split(" ").slice(0, 4).join(" "))).toEqual(["settle h1 0 unknown", "settle h2 0 unknown"]);
    expect(left()).toBe(1_000_000);
  });
  it("still answers when the database cannot settle; the hold is then released by itself, not charged", async () => {
    const { db } = fakeDb(1_000_000, { settleFails: true });
    const ai = fakeAI({ body: { content: [{ type: "text", text: "Hej!" }], usage: { input_tokens: 10, output_tokens: 10 } } });
    const r = await handle("u1", ask, { config: config(), db, fetch: ai.fetch });
    expect(r.status).toBe(200);
    expect(r.body.text).toBe("Hej!");
    expect(r.body.balance_micros).toBeUndefined();
  });
  it("is closed for a model whose AI company has no key yet", async () => {
    const { db } = fakeDb();
    const r = await handle("u1", { ...ask, model: "gpt-x" }, { config: config({ keys: { anthropic: "test-a" } }), db, fetch: fakeAI({ body: {} }).fetch });
    expect(r.status).toBe(503);
  });
});
