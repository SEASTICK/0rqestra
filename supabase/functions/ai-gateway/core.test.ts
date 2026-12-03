import { describe, expect, it } from "vitest";
import { configFrom, creditsFor, handle, maxCredits, parseRates, parseRequest, type Database, type Fetch, type GatewayConfig } from "./core.ts";

// A fake AI company and a fake database: no real requests, no real keys.
const RATES = JSON.stringify({ "claude-x": { provider: "anthropic", input: 300, output: 1500 }, "gpt-x": { provider: "openai", input: 125, output: 1000 }, "bad model!": { provider: "anthropic", input: 1, output: 1 }, "free-x": { provider: "other", input: 1, output: 1 } });
const config = (over: Partial<GatewayConfig> = {}): GatewayConfig => ({ ...configFrom((n) => ({ GATEWAY_ENABLED: "true", GATEWAY_RATES: RATES, ANTHROPIC_API_KEY: "test-a", OPENAI_API_KEY: "test-o" } as Record<string, string>)[n]), ...over });

function fakeDb(credits = 1000) {
  const calls: string[] = [];
  let left = credits;
  const db: Database = {
    async reserve(user, c) {
      calls.push(`reserve ${c}`);
      if (c > left) return { ok: false, reason: "no_credits", credits_left: left };
      left -= c;
      return { ok: true, credits_left: left };
    },
    async settle(user, reserved, c, provider, model, input, output) {
      calls.push(`settle ${reserved}->${c} ${provider} ${model} ${input}/${output}`);
      left += reserved - c;
      return { credits_left: left };
    },
  };
  return { db, calls, left: () => left };
}

function fakeAI(reply: { status?: number; body: unknown }) {
  const sent: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] = [];
  const fetch: Fetch = async (url, init) => {
    sent.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return { ok: (reply.status ?? 200) < 300, status: reply.status ?? 200, json: async () => reply.body };
  };
  return { fetch, sent };
}

const ask = { model: "claude-x", system: "Be brief.", messages: [{ role: "user", content: "Hej" }], max_tokens: 1000, project_id: "p1" };

describe("rates and requests", () => {
  it("keeps only valid rates for known AI companies", () => {
    expect(Object.keys(parseRates(RATES))).toEqual(["claude-x", "gpt-x"]);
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
  it("counts credits from tokens, rounded up, and holds more than a request can cost", () => {
    const rate = config().rates["claude-x"]!;
    expect(creditsFor(rate, 1_000_000, 0)).toBe(300);
    expect(creditsFor(rate, 10, 10)).toBe(1);
    expect(creditsFor(rate, 0, 0)).toBe(0);
    const req = parseRequest(ask, config());
    if ("error" in req) throw new Error(req.error);
    expect(maxCredits(rate, req)).toBe(creditsFor(rate, 11, 1000));
  });
});

describe("handle", () => {
  it("is closed until it is switched on", async () => {
    const { db, calls } = fakeDb();
    const r = await handle("u1", ask, { config: config({ enabled: false }), db, fetch: fakeAI({ body: {} }).fetch });
    expect(r.status).toBe(503);
    expect(calls).toEqual([]);
  });
  it("sends the request to Anthropic with Orqestra's key and charges what was used", async () => {
    const { db, calls, left } = fakeDb();
    const long = { ...ask, messages: [{ role: "user", content: "Hej ".repeat(5000) }], max_tokens: 8000 };
    const ai = fakeAI({ body: { content: [{ type: "text", text: "Hej!" }], usage: { input_tokens: 5000, output_tokens: 4000 }, stop_reason: "end_turn" } });
    const r = await handle("u1", long, { config: config(), db, fetch: ai.fetch });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ text: "Hej!", credits: 8, usage: { input_tokens: 5000, output_tokens: 4000 } });
    expect(ai.sent[0]!.url).toBe("https://api.anthropic.com/v1/messages");
    expect(ai.sent[0]!.headers["x-api-key"]).toBe("test-a");
    expect(ai.sent[0]!.body).toMatchObject({ model: "claude-x", max_tokens: 8000, system: "Be brief." });
    // 19 credits held (20 011 characters and 8000 answer tokens at most), 8 charged.
    expect(calls).toEqual(["reserve 19", "settle 19->8 anthropic claude-x 5000/4000"]);
    expect(left()).toBe(992);
  });
  it("never charges more than was held", async () => {
    const { db } = fakeDb();
    const ai = fakeAI({ body: { content: [{ type: "text", text: "x" }], usage: { input_tokens: 9_000_000, output_tokens: 0 } } });
    const r = await handle("u1", ask, { config: config(), db, fetch: ai.fetch });
    expect(r.body.credits).toBe(maxCredits(config().rates["claude-x"]!, parseRequest(ask, config()) as never));
  });
  it("sends an OpenAI model to OpenAI with the system text first", async () => {
    const { db } = fakeDb();
    const ai = fakeAI({ body: { choices: [{ message: { content: "Hi" }, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 50 } } });
    const r = await handle("u1", { ...ask, model: "gpt-x" }, { config: config(), db, fetch: ai.fetch });
    expect(r.body).toMatchObject({ text: "Hi", stop: "stop", credits: 1 });
    expect(ai.sent[0]!.url).toBe("https://api.openai.com/v1/chat/completions");
    expect(ai.sent[0]!.headers.authorization).toBe("Bearer test-o");
    expect(ai.sent[0]!.body.messages).toEqual([{ role: "system", content: "Be brief." }, { role: "user", content: "Hej" }]);
  });
  it("refuses without credits, before anything is sent", async () => {
    const { db } = fakeDb(1);
    const ai = fakeAI({ body: {} });
    const r = await handle("u1", ask, { config: config(), db, fetch: ai.fetch });
    expect(r.status).toBe(402);
    expect(ai.sent).toEqual([]);
  });
  it("gives the held credits back when the AI company fails, and says nothing about the key", async () => {
    const { db, left } = fakeDb();
    const r = await handle("u1", ask, { config: config(), db, fetch: fakeAI({ status: 401, body: { error: { message: "invalid x-api-key test-a" } } }).fetch });
    expect(r).toEqual({ status: 502, body: { error: "provider_error" } });
    expect(left()).toBe(1000);
    const thrown = await handle("u1", ask, { config: config(), db, fetch: async () => { throw new Error("network test-a"); } });
    expect(thrown).toEqual({ status: 502, body: { error: "provider_unreachable" } });
    expect(left()).toBe(1000);
  });
  it("is closed for a model whose AI company has no key yet", async () => {
    const { db } = fakeDb();
    const r = await handle("u1", { ...ask, model: "gpt-x" }, { config: config({ keys: { anthropic: "test-a" } }), db, fetch: fakeAI({ body: {} }).fetch });
    expect(r.status).toBe(503);
  });
});
