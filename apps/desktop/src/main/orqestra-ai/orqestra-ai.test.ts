import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { FetchLike } from "../connections/openai-compatible";
import type { ChatEvent, ChatRequest, ConnectionAdapters } from "../providers/types";
import { ORQESTRA_AI_ID, OrqestraAI, parseBilling, refusalFor, stripePage, withOrqestraAI } from "./orqestra-ai";

// A fake Orqestra gateway: no network, no real sign-in. The token is a made-up string.
const BACKEND = { url: "https://shop123.supabase.co", publishableKey: "sb_publishable_test" };
const GATEWAY = "https://shop123.supabase.co/functions/v1/ai-gateway";

interface Sent { url: string; method: string; headers: Record<string, string>; body: Record<string, unknown> | null; signal?: AbortSignal }

const sse = (events: unknown[]) => events.map((e) => `data: ${typeof e === "string" ? e : JSON.stringify(e)}\n\n`).join("");
const chunk = (t: string) => ({ object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: t }, finish_reason: null }] });
const final = { object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 120, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 100 } }, orqestra: { charged_micros: 42, balance_micros: 999_958 } };

function stream(text: string, opts: { hang?: AbortSignal } = {}): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream({
    start(c) {
      for (let i = 0; i < bytes.length; i += 9) c.enqueue(bytes.slice(i, i + 9));
      if (opts.hang) opts.hang.addEventListener("abort", () => c.error(new DOMException("aborted", "AbortError")));
      else c.close();
    },
  });
}

type Route = (sent: Sent) => { status?: number; text?: string; hang?: boolean } | Error;

function fakeGateway(routes: Record<string, Route>) {
  const sent: Sent[] = [];
  const fetch: FetchLike = async (url, init) => {
    const s: Sent = { url, method: init.method, headers: init.headers, body: init.body ? (JSON.parse(init.body) as Record<string, unknown>) : null, ...(init.signal ? { signal: init.signal } : {}) };
    sent.push(s);
    const route = Object.entries(routes).find(([path]) => url.endsWith(path))?.[1];
    const r = route ? route(s) : { status: 404, text: "" };
    if (r instanceof Error) throw r;
    const status = r.status ?? 200;
    const text = r.text ?? "";
    return { ok: status < 300, status, headers: { get: () => "text/event-stream" }, text: async () => text, body: stream(text, r.hang && init.signal ? { hang: init.signal } : {}) };
  };
  return { fetch, sent };
}

const MODELS = { text: JSON.stringify({ object: "list", data: [{ id: "claude-x", object: "model" }, { id: "gpt-x", object: "model" }] }) };

function make(routes: Record<string, Route>, opts: { token?: string | null; backend?: typeof BACKEND | null } = {}) {
  const gw = fakeGateway(routes);
  let now = 1_000_000;
  const ai = new OrqestraAI({ backend: () => (opts.backend === undefined ? BACKEND : opts.backend), token: async () => (opts.token === undefined ? "test-token" : opts.token), fetch: gw.fetch, now: () => now });
  return { ai, sent: gw.sent, tick: (ms: number) => { now += ms; } };
}

const request = (over: Partial<ChatRequest> = {}): ChatRequest => ({ provider: ORQESTRA_AI_ID, model: null, effort: null, history: [], text: "Hej", cwd: "/tmp", raw: true, ...over });

async function events(handle: { events: AsyncIterable<ChatEvent> }): Promise<ChatEvent[]> {
  const out: ChatEvent[] = [];
  for await (const e of handle.events) out.push(e);
  return out;
}

describe("Orqestra AI status", () => {
  it("lists the gateway's models with the person's sign-in, and is ready", async () => {
    const { ai, sent } = make({ "/models": () => MODELS });
    await ai.refresh();
    expect(sent[0]).toMatchObject({ url: `${GATEWAY}/models`, method: "GET", headers: { authorization: "Bearer test-token", apikey: "sb_publishable_test" } });
    expect(ai.status()).toMatchObject({ provider: ORQESTRA_AI_ID, name: "Orqestra AI", signedIn: true, subscription: true, billing: "orqestra", problem: null, models: [{ id: "claude-x", isDefault: true }, { id: "gpt-x", isDefault: false }] });
  });
  it("is not ready, with the reason, when signed out, without a backend, switched off, not deployed or unreachable", async () => {
    const cases: [ReturnType<typeof make>, string][] = [
      [make({ "/models": () => MODELS }, { token: null }), "Sign in to Orqestra"],
      [make({ "/models": () => MODELS }, { backend: null }), "not available in this build"],
      [make({ "/models": () => ({ text: JSON.stringify({ object: "list", data: [] }) }) }), "not switched on"],
      [make({}), "not switched on"], // not deployed: Supabase answers 404
      [make({ "/models": () => ({ status: 503, text: "{}" }) }), "not switched on"],
      [make({ "/models": () => new Error("ECONNRESET") }), "could not be reached"],
    ];
    for (const [{ ai }, problem] of cases) {
      await ai.refresh();
      expect(ai.status()).toMatchObject({ signedIn: false, subscription: false, models: [] });
      expect(ai.status().problem).toContain(problem);
    }
  });
  it("reads the list again after five minutes while it works, after a minute while it does not, and never sends without a sign-in", async () => {
    const { ai, sent, tick } = make({ "/models": () => MODELS });
    await ai.refresh();
    tick(4 * 60_000);
    await ai.refresh();
    expect(sent.length).toBe(1);
    tick(2 * 60_000);
    await ai.refresh();
    expect(sent.length).toBe(2);
    const off = make({});
    await off.ai.refresh();
    off.tick(30_000);
    await off.ai.refresh();
    expect(off.sent.length).toBe(1);
    off.tick(31_000);
    await off.ai.refresh();
    expect(off.sent.length).toBe(2);
    const out = make({ "/models": () => MODELS }, { token: null });
    await out.ai.refresh();
    await out.ai.refresh();
    expect(out.sent).toEqual([]);
  });
  it("comes first among the connections, and only its own id reaches it", async () => {
    const { ai } = make({ "/models": () => MODELS });
    const other = { id: "conn_abcdefghij" };
    const connections: ConnectionAdapters = { adapter: (id) => (id === "conn_abcdefghij" ? (other as never) : null), statuses: async () => [{ provider: "conn_abcdefghij" } as never] };
    const all = withOrqestraAI(connections, ai);
    expect((await all.statuses()).map((s) => s.provider)).toEqual([ORQESTRA_AI_ID, "conn_abcdefghij"]);
    expect(all.adapter(ORQESTRA_AI_ID)?.id).toBe(ORQESTRA_AI_ID);
    expect(all.adapter("conn_abcdefghij")).toBe(other);
    expect(all.adapter("conn_zzzzzzzzzz")).toBeNull();
  });
});

describe("Orqestra AI chat", () => {
  it("streams the answer from the gateway and reports tokens and what was charged", async () => {
    const { ai, sent } = make({ "/models": () => MODELS, "/chat/completions": () => ({ text: sse([chunk("Hej"), chunk(" då"), final, "[DONE]"]) }) });
    const got = await events(ai.chat(request({ model: "gpt-x" })));
    expect(got).toEqual([
      { type: "started", model: "gpt-x" },
      { type: "delta", text: "Hej" },
      { type: "delta", text: " då" },
      { type: "completed", text: "Hej då", usage: { inputTokens: 120, outputTokens: 7, cachedInputTokens: 100, chargedMicros: 42 }, limits: [] },
    ]);
    const call = sent.find((s) => s.url.endsWith("/chat/completions"))!;
    expect(call.url).toBe(`${GATEWAY}/chat/completions`);
    expect(call.headers.authorization).toBe("Bearer test-token");
    expect(call.body).toEqual({ model: "gpt-x", stream: true, messages: [{ role: "user", content: "Hej" }] });
  });
  it("uses the first model when the agent has none, and refuses a model the gateway does not list", async () => {
    const { ai, sent } = make({ "/models": () => MODELS, "/chat/completions": () => ({ text: sse([chunk("x"), final, "[DONE]"]) }) });
    expect((await events(ai.chat(request({ model: "auto" }))))[0]).toEqual({ type: "started", model: "claude-x" });
    const refused = await events(ai.chat(request({ model: "gpt-unknown" })));
    expect(refused).toEqual([expect.objectContaining({ type: "failed", reason: "provider_error", message: expect.stringContaining("does not offer this model") })]);
    expect(sent.filter((s) => s.url.endsWith("/chat/completions")).length).toBe(1);
  });
  it("never calls the gateway while signed out or switched off", async () => {
    const out = make({ "/models": () => MODELS }, { token: null });
    expect(await events(out.ai.chat(request()))).toEqual([expect.objectContaining({ type: "failed", reason: "not_signed_in" })]);
    const off = make({ "/models": () => ({ text: JSON.stringify({ data: [] }) }) });
    expect(await events(off.ai.chat(request()))).toEqual([expect.objectContaining({ type: "failed", message: "Orqestra AI is not switched on yet." })]);
    expect([...out.sent, ...off.sent].filter((s) => s.url.endsWith("/chat/completions"))).toEqual([]);
  });
  it("turns the gateway's refusals into plain words", async () => {
    const cases: [number, string, string, string][] = [
      [402, "no_credits", "usage_limit", "used up"],
      [402, "budget", "usage_limit", "not enough for this request. Raise the budget in Alerts & Billing"],
      [429, "rate_limited", "usage_limit", "Wait a moment"],
      [403, "unconfirmed", "not_signed_in", "Confirm your email"],
      [503, "service_cap", "usage_limit", "spending safeguard"],
      [503, "free_cap", "usage_limit", "A paid plan still works"],
    ];
    for (const [status, code, reason, words] of cases) {
      const { ai } = make({ "/models": () => MODELS, "/chat/completions": () => ({ status, text: JSON.stringify({ error: { code, message: "x", type: "orqestra_error" } }) }) });
      const [e] = await events(ai.chat(request()));
      expect(e).toMatchObject({ type: "failed", reason });
      expect((e as { message: string }).message).toContain(words);
    }
    expect(refusalFor(503, JSON.stringify({ error: { code: "provider_busy" } }))).toMatchObject({ reason: "provider_error", failureCode: "provider_busy", message: expect.stringContaining("overloaded or rate-limited") });
    // An AI company out of credit or set up wrong is told apart from a busy one, in the gateway's own words.
    const broke = refusalFor(503, JSON.stringify({ error: { code: "provider_no_balance", message: "Moonshot's account behind Orqestra AI is out of credit. This is not your Orqestra balance; choose another model or Auto. Nothing was charged." } }));
    expect(broke).toMatchObject({ reason: "provider_error", failureCode: "provider_no_balance", message: expect.stringContaining("Moonshot's account") });
    expect(broke.message).not.toMatch(/temporarily|busy/i);
    expect(refusalFor(503, JSON.stringify({ error: { code: "provider_config" } }))).toMatchObject({ failureCode: "provider_config", message: expect.stringContaining("set up wrong") });
    expect(refusalFor(503, JSON.stringify({ error: { code: "provider_no_balance" } })).message).toContain("out of credit");
    expect(refusalFor(401, "")).toMatchObject({ reason: "not_signed_in" });
    expect(refusalFor(500, "<html>")).toMatchObject({ reason: "provider_error", message: "Orqestra AI answered 500. Nothing was charged." });
  });
  it("an answer that broke off fails (it was not charged), even with text", async () => {
    const broke = make({ "/models": () => MODELS, "/chat/completions": () => ({ text: sse([chunk("Hej"), { error: { message: "The answer broke off. Nothing was charged.", code: "provider_error" } }, "[DONE]"]) }) });
    expect((await events(broke.ai.chat(request()))).at(-1)).toMatchObject({ type: "failed", text: "Hej", message: "The answer broke off. Nothing was charged." });
    const cut = make({ "/models": () => MODELS, "/chat/completions": () => ({ text: sse([chunk("Hej")]) }) });
    expect((await events(cut.ai.chat(request()))).at(-1)).toMatchObject({ type: "failed", message: expect.stringContaining("broke off") });
    const down = make({ "/models": () => MODELS, "/chat/completions": () => new Error("ECONNRESET") });
    expect((await events(down.ai.chat(request()))).at(-1)).toMatchObject({ type: "failed", message: expect.stringContaining("could not be reached") });
  });
  it("Stop aborts the request to the gateway, which then charges only what was written", async () => {
    const { ai, sent } = make({ "/models": () => MODELS, "/chat/completions": () => ({ text: sse([chunk("Hello there, ")]), hang: true }) });
    const handle = ai.chat(request());
    const seen: ChatEvent[] = [];
    for await (const e of handle.events) {
      seen.push(e);
      if (e.type === "delta") handle.stop();
    }
    expect(seen.at(-1)).toEqual({ type: "cancelled", text: "Hello there, " });
    expect(sent.find((s) => s.url.endsWith("/chat/completions"))!.signal!.aborted).toBe(true);
  });
  it("refuses pictures and PDFs before sending, for a model the gateway does not list as able to read them", async () => {
    const { ai, sent } = make({ "/models": () => MODELS });
    const got = await events(ai.chat(request({ attachments: [{ kind: "image" } as never] })));
    expect(got[0]).toMatchObject({ type: "failed", message: expect.stringContaining("pictures") });
    const pdf = await events(ai.chat(request({ attachments: [{ kind: "pdf" } as never] })));
    expect(pdf[0]).toMatchObject({ type: "failed", message: expect.stringContaining("PDFs") });
    expect(sent.filter((s) => s.url.endsWith("/chat/completions"))).toEqual([]);
  });
  it("reads each model's reasoning levels, API and prices from the gateway, and sends the chosen level as it is", async () => {
    const listed = { text: JSON.stringify({ object: "list", data: [
      { id: "gpt-6-luna", orqestra: { tools: true, vision: true, pdf: true, reasoning: true, efforts: ["none", "low", "medium", "high", "<bad>"], api: "responses", input_per_million: 0.1, output_per_million: 0.5 } },
      { id: "claude-haiku-x", orqestra: { tools: true, vision: true, pdf: true, reasoning: false, efforts: ["high"], api: "messages", input_per_million: 0.1, output_per_million: 0.5 } },
    ] }) };
    const { ai, sent } = make({ "/models": () => listed, "/chat/completions": () => ({ text: sse([chunk("4"), final, "[DONE]"]) }) });
    await ai.refresh();
    const models = ai.status().models;
    expect(models[0]).toEqual({ id: "gpt-6-luna", label: "gpt-6-luna", efforts: ["none", "low", "medium", "high"], isDefault: true, abilities: ["tools", "vision", "pdf"], inputPrice: 0.1, outputPrice: 0.5 });
    // A model that does not reason has no levels, whatever the list says.
    expect(models[1]!.efforts).toEqual([]);
    expect(ai.offered()[0]!.abilities).toMatchObject({ api: "responses", efforts: ["none", "low", "medium", "high"] });
    await events(ai.chat(request({ model: "gpt-6-luna", effort: "medium" })));
    await events(ai.chat(request({ model: "claude-haiku-x", effort: "medium" })));
    await events(ai.chat(request({ model: "gpt-6-luna", effort: "turbo" })));
    const bodies = sent.filter((x) => x.url.endsWith("/chat/completions")).map((x) => x.body!);
    expect(bodies[0]!.reasoning_effort).toBe("medium");
    expect(bodies[1]).not.toHaveProperty("reasoning_effort");
    expect(bodies[2]).not.toHaveProperty("reasoning_effort");
  });
  // Regression: DeepSeek V4 Pro used all 8000 output tokens on reasoning for the damped pendulum and wrote nothing.
  it("gives a reasoning model room to reason, and reports an answer that is only reasoning as empty, so Auto can move on", async () => {
    const listed = { text: JSON.stringify({ object: "list", data: [
      { id: "deepseek-v4-pro", orqestra: { tools: true, vision: false, pdf: false, reasoning: true, efforts: ["none", "low", "high", "max"], api: "chat", input_per_million: 1, output_per_million: 4 } },
      { id: "gpt-x", orqestra: { tools: true, vision: true, pdf: true, reasoning: false, api: "chat", input_per_million: 1, output_per_million: 4 } },
    ] }) };
    const cut = { object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "length" }], usage: { prompt_tokens: 1623, completion_tokens: 8000 }, orqestra: { charged_micros: 32516, balance_micros: 1 } };
    const { ai, sent } = make({ "/models": () => listed, "/chat/completions": () => ({ text: sse([cut, "[DONE]"]) }) });
    await ai.refresh();
    const got = await events(ai.chat(request({ model: "deepseek-v4-pro", effort: "high" })));
    expect(got.at(-1)).toMatchObject({ type: "failed", reason: "provider_error", failureCode: "empty_answer", message: expect.stringContaining("used its whole output limit on reasoning") });
    await events(ai.chat(request({ model: "gpt-x" })));
    const bodies = sent.filter((x) => x.url.endsWith("/chat/completions")).map((x) => x.body!);
    expect(bodies[0]!.max_completion_tokens).toBe(32_000);
    expect(bodies[1]).not.toHaveProperty("max_completion_tokens");
  });
  it("sends pictures and PDFs inline to a model that reads them, and knows what each model can do", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orqai-"));
    const png = path.join(dir, "a.png");
    const doc = path.join(dir, "b.pdf");
    fs.writeFileSync(png, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    fs.writeFileSync(doc, "%PDF-1.4 test");
    const able = { text: JSON.stringify({ object: "list", data: [{ id: "claude-x", orqestra: { tools: true, vision: true, pdf: true, reasoning: false } }, { id: "gpt-x" }] }) };
    const { ai, sent } = make({ "/models": () => able, "/chat/completions": () => ({ text: sse([chunk("A cat."), final, "[DONE]"]) }) });
    const files = [{ id: "1", name: "a.png", kind: "image", mediaType: "image/png", size: 4, path: png }, { id: "2", name: "b.pdf", kind: "pdf", mediaType: "application/pdf", size: 13, path: doc }] as const;
    const got = await events(ai.chat(request({ model: "claude-x", text: "What is this?", attachments: [...files] })));
    expect(got.at(-1)).toMatchObject({ type: "completed", text: "A cat." });
    const body = sent.find((s) => s.url.endsWith("/chat/completions"))!.body!;
    expect((body.messages as { content: unknown }[])[0]!.content).toEqual([
      { type: "text", text: expect.stringContaining("What is this?") },
      { type: "image_url", image_url: { url: `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64")}` } },
      { type: "file", file: { filename: "b.pdf", file_data: `data:application/pdf;base64,${Buffer.from("%PDF-1.4 test").toString("base64")}` } },
    ]);
    expect(ai.offered()).toEqual([{ id: "claude-x", abilities: { tools: true, vision: true, pdf: true, reasoning: false }, outputPrice: null, inputPrice: null }, { id: "gpt-x", abilities: { tools: false, vision: false, pdf: false, reasoning: false }, outputPrice: null, inputPrice: null }]);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  it("turns a shared project's used-up budget into plain words", () => {
    expect(refusalFor(402, JSON.stringify({ error: { code: "project_budget", message: "x" } })).message).toContain("project's shared AI budget");
  });
});

describe("Orqestra AI billing", () => {
  const row = { plan: "free", plan_micros: 1_000_000, balance_micros: 958, spent_micros: 999_042, budget_micros: null, period_start: "2026-12-01", payments_mode: "test", models: [{ provider: "openai", model: "gpt-x", requests: 3, input_tokens: 360, output_tokens: 21, charged_micros: 126 }] };
  it("reads the person's own month with their sign-in", async () => {
    const { ai, sent } = make({ "/rest/v1/rpc/my_ai_billing": () => ({ text: JSON.stringify(row) }) });
    expect(await ai.billing()).toEqual({ ok: true, billing: { plan: "free", planMicros: 1_000_000, balanceMicros: 958, spentMicros: 999_042, budgetMicros: null, periodStart: "2026-12-01", paymentsMode: "test", models: [{ provider: "openai", model: "gpt-x", requests: 3, inputTokens: 360, outputTokens: 21, chargedMicros: 126 }], plans: [], subscription: null, freeHold: null, pricesFinal: false } });
    expect(sent[0]).toMatchObject({ url: "https://shop123.supabase.co/rest/v1/rpc/my_ai_billing", method: "POST", headers: { authorization: "Bearer test-token", apikey: "sb_publishable_test" } });
  });
  it("says why it cannot be read, and never makes numbers up", async () => {
    expect(await make({}, { token: null }).ai.billing()).toEqual({ ok: false, state: "signed_out" });
    expect(await make({}, { backend: null }).ai.billing()).toEqual({ ok: false, state: "no_backend" });
    expect(await make({}).ai.billing()).toEqual({ ok: false, state: "not_enabled" }); // the migration is not applied: 404
    expect(await make({ "/rest/v1/rpc/my_ai_billing": () => new Error("offline") }).ai.billing()).toEqual({ ok: false, state: "unreachable" });
    expect(parseBilling({ nope: 1 })).toBeNull();
  });
  it("reads the plans on offer and the subscription, and leaves out what it does not know", () => {
    const b = parseBilling({ ...row, plans: [{ id: "pro", name: "Pro", monthly_micros: 20_000_000, price_month_cents: 2000, price_year_cents: null, currency: "usd", checkout: true }, { id: "gold", name: "Gold" }, { id: "max", currency: "NOPE", price_month_cents: -1 }], subscription: { plan: "pro", interval: "year", status: "past_due", period_end: "2027-01-01T00:00:00Z", cancel_at_period_end: true } });
    expect(b?.plans).toEqual([
      { id: "pro", name: "Pro", monthlyMicros: 20_000_000, priceMonthCents: 2000, priceYearCents: null, currency: "usd", checkout: true },
      { id: "max", name: "max", monthlyMicros: 0, priceMonthCents: null, priceYearCents: null, currency: "usd", checkout: false },
    ]);
    expect(b?.subscription).toEqual({ plan: "pro", interval: "year", status: "past_due", periodEnd: "2027-01-01T00:00:00Z", cancelAtPeriodEnd: true });
    expect(b?.freeHold).toBeNull();
    expect(b?.pricesFinal).toBe(false);
    expect(parseBilling({ ...row, free_hold: "duplicate", prices_final: true })).toMatchObject({ freeHold: "duplicate", pricesFinal: true });
    expect(parseBilling({ ...row, free_hold: "<script>" })?.freeHold).toBeNull();
  });
  it("asks the billing function for Checkout or the portal, and opens only Stripe's own pages", async () => {
    const { ai, sent } = make({ "/functions/v1/billing/checkout": () => ({ text: JSON.stringify({ url: "https://checkout.stripe.com/c/pay/cs_1" }) }), "/functions/v1/billing/portal": () => ({ text: JSON.stringify({ url: "https://evil.example/portal" }) }) });
    expect(await ai.billingPage("checkout", "pro", "year")).toEqual({ ok: true, url: "https://checkout.stripe.com/c/pay/cs_1" });
    expect(sent[0]).toMatchObject({ url: "https://shop123.supabase.co/functions/v1/billing/checkout", method: "POST", headers: { authorization: "Bearer test-token" } });
    expect(sent[0]!.body).toEqual({ plan: "pro", interval: "year" });
    expect((await ai.billingPage("portal")).ok).toBe(false);
    expect(stripePage("https://billing.stripe.com/p/session/x")).toBe("https://billing.stripe.com/p/session/x");
    expect(stripePage("http://checkout.stripe.com/x")).toBeNull();
    expect(stripePage("https://checkout.stripe.com.evil.example/x")).toBeNull();
  });
  it("explains why a plan cannot be bought", async () => {
    const refusing = (error: string, status = 400) => make({ "/functions/v1/billing/checkout": () => ({ status, text: JSON.stringify({ error }) }) }).ai;
    expect(await refusing("already_subscribed", 409).billingPage("checkout", "pro")).toEqual({ ok: false, message: "You already have a subscription. Use Manage subscription to change it." });
    expect(await refusing("email_not_confirmed", 403).billingPage("checkout", "pro")).toEqual({ ok: false, message: "Confirm your email address first, then try again." });
    expect(await make({}).ai.billingPage("checkout", "pro")).toEqual({ ok: false, message: "Payments are not switched on yet." });
    expect(await make({}, { token: null }).ai.billingPage("portal")).toEqual({ ok: false, message: "Sign in to Orqestra first." });
  });
});

describe("the quick check of the hybrid assessment", () => {
  const listed = { text: JSON.stringify({ object: "list", data: [
    { id: "claude-sonnet-x", orqestra: { input_per_million: 3, output_per_million: 15 } },
    { id: "claude-haiku-x", orqestra: { input_per_million: 1, output_per_million: 5 } },
  ] }) };
  const withLuna = { text: JSON.stringify({ object: "list", data: [
    { id: "claude-haiku-x", orqestra: { input_per_million: 1, output_per_million: 5 } },
    { id: "gpt-luna-x", orqestra: { reasoning: true, efforts: ["none", "low"], input_per_million: 1, output_per_million: 5 } },
  ] }) };
  const reply = (content: string, charged: number | null = 120, usage: Record<string, number> | null = null) => ({ text: JSON.stringify({ object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content } }], ...(charged === null ? {} : { orqestra: { charged_micros: charged } }), ...(usage ? { usage } : {}) }) });
  // The call's own facts for the reply details: no reasoning level here, tokens as reported, a measured time.
  const call = (over: Record<string, unknown> = {}) => ({ model: "claude-haiku-x", costMicros: 120, effort: null, inputTokens: null, outputTokens: null, elapsedMs: expect.any(Number), ...over });

  it("asks the cheapest model briefly, without streaming, and returns its rating and real cost", async () => {
    const { ai, sent } = make({ "/models": () => listed, "/chat/completions": () => reply('{"level": 4, "why": "a derivation with several steps"}', 120, { prompt_tokens: 310, completion_tokens: 14 }) });
    await ai.refresh();
    const advice = await ai.judgeComplexity("Härled formeln", { sharedProjectId: "proj-1" });
    expect(advice).toEqual({ level: 4, why: "a derivation with several steps", ...call({ inputTokens: 310, outputTokens: 14 }) });
    const body = sent.find((x) => x.url.endsWith("/chat/completions"))!.body!;
    expect(body).toMatchObject({ model: "claude-haiku-x", stream: false, max_tokens: 200, metadata: { project_id: "proj-1" } });
    expect(body).not.toHaveProperty("reasoning_effort");
    const messages = body.messages as { role: string; content: string }[];
    expect(messages[0]!.role).toBe("system");
    expect(messages[1]!.content).toContain("Härled formeln");
  });

  it("asks an equally cheap model with reasoning off, so hidden reasoning does not use up the answer", async () => {
    const { ai, sent } = make({ "/models": () => withLuna, "/chat/completions": () => reply('{"level": 2, "why": "routine"}') });
    await ai.refresh();
    expect(await ai.judgeComplexity("Hej")).toMatchObject({ level: 2, model: "gpt-luna-x" });
    expect(sent.find((x) => x.url.endsWith("/chat/completions"))!.body).toMatchObject({ model: "gpt-luna-x", reasoning_effort: "none" });
  });

  it("gives no advice, and never throws, when the answer is unusable or the gateway fails", async () => {
    // Charged but unusable (a cheap model ran out of tokens): no rating, but its cost.
    for (const content of ["I think it is hard", '{"level": 9}', '{"why": "cut off']) {
      const { ai } = make({ "/models": () => listed, "/chat/completions": () => reply(content) });
      await ai.refresh();
      expect(await ai.judgeComplexity("Hej")).toEqual({ level: Number.NaN, why: "", ...call() });
    }
    for (const route of [() => reply("I think it is hard", null), () => ({ status: 402, text: "{}" }), () => new Error("offline"), () => ({ text: "not json" })]) {
      const { ai } = make({ "/models": () => listed, "/chat/completions": route as Route });
      await ai.refresh();
      expect(await ai.judgeComplexity("Hej")).toBeNull();
    }
    const signedOut = make({ "/models": () => listed }, { token: null });
    await signedOut.ai.refresh();
    expect(await signedOut.ai.judgeComplexity("Hej")).toBeNull();
    expect(signedOut.sent.some((x) => x.url.endsWith("/chat/completions"))).toBe(false);
  });

  it("reads the rating from a reply with extra words, and an unknown cost as unknown", async () => {
    const { ai } = make({ "/models": () => listed, "/chat/completions": () => reply('Sure: {"level": "2", "why": "  short\\n explanation "}', null) });
    await ai.refresh();
    expect(await ai.judgeComplexity("Vad är en vektor?")).toEqual({ level: 2, why: "short explanation", ...call({ costMicros: null }) });
  });
});

describe("Settings → AI: models switched off", () => {
  it("are listed but never offered, routed to or called", async () => {
    const { ai, sent } = make({ "/models": () => MODELS, "/chat/completions": () => ({ text: sse([chunk("x"), final, "[DONE]"]) }) });
    await ai.refresh(true);
    expect(ai.setOff(["claude-x", 7, "bad id!"])).toEqual(["claude-x"]);
    expect(ai.listed()).toEqual([{ id: "claude-x", allowed: false }, { id: "gpt-x", allowed: true }]);
    expect(ai.status().models.map((m) => m.id)).toEqual(["gpt-x"]);
    expect((await events(ai.chat(request({ model: "auto" }))))[0]).toEqual({ type: "started", model: "gpt-x" });
    const refused = await events(ai.chat(request({ model: "claude-x" })));
    expect(refused).toEqual([expect.objectContaining({ type: "failed", message: expect.stringContaining("switched off") })]);
    ai.setOff(["claude-x", "gpt-x"]);
    expect(await events(ai.chat(request({ model: "auto" })))).toEqual([expect.objectContaining({ type: "failed", message: expect.stringContaining("Every Orqestra AI model is switched off") })]);
    expect(sent.filter((s) => s.url.endsWith("/chat/completions")).map((s) => s.body?.model)).toEqual(["gpt-x"]);
  });
});

describe("Settings → AI: the customer's data rules", () => {
  const WITH_FABLE = { text: JSON.stringify({ object: "list", data: [
    { id: "claude-x", object: "model", orqestra: { tools: true, reasoning: false } },
    { id: "claude-fable-5-2", object: "model", orqestra: { tools: true, vision: true, pdf: true, reasoning: true, efforts: ["low", "medium", "high", "xhigh", "max"], api: "messages", terms: { retention_days: 30, zero_retention: false } } },
  ] }) };
  it("reads what each model's AI company keeps, and offers Fable with its five levels when nothing forbids it", async () => {
    const { ai } = make({ "/models": () => WITH_FABLE });
    await ai.refresh(true);
    expect(ai.abilitiesFor("claude-fable-5-2")).toMatchObject({ reasoning: true, retentionDays: 30, efforts: ["low", "medium", "high", "xhigh", "max"] });
    expect(ai.abilitiesFor("claude-x").retentionDays).toBeUndefined();
    expect(ai.status().models.find((m) => m.id === "claude-fable-5-2")).toMatchObject({ retentionDays: 30, efforts: ["low", "medium", "high", "xhigh", "max"] });
    expect(ai.listed()).toEqual([{ id: "claude-x", allowed: true }, { id: "claude-fable-5-2", allowed: true, retentionDays: 30 }]);
  });
  it("with no retention allowed: Fable is never offered, routed to or called, and every request tells the gateway", async () => {
    const { ai, sent } = make({ "/models": () => WITH_FABLE, "/chat/completions": () => ({ text: sse([chunk("x"), final, "[DONE]"]) }) });
    await ai.refresh(true);
    expect(ai.setDataPolicy("no_retention")).toBe("no_retention");
    expect(ai.status().models.map((m) => m.id)).toEqual(["claude-x"]);
    expect(ai.listed()).toEqual([{ id: "claude-x", allowed: true }, { id: "claude-fable-5-2", allowed: false, retentionDays: 30, blocked: "data_policy" }]);
    expect(await events(ai.chat(request({ model: "claude-fable-5-2" })))).toEqual([expect.objectContaining({ type: "failed", message: expect.stringContaining("data rules") })]);
    await events(ai.chat(request({ model: "auto" })));
    const calls = sent.filter((s) => s.url.endsWith("/chat/completions"));
    expect(calls.map((s) => s.body?.model)).toEqual(["claude-x"]);
    expect(calls[0]!.body?.metadata).toEqual({ data_policy: "no_retention" });
    // Anything else clears it.
    expect(ai.setDataPolicy("something")).toBeNull();
    expect(ai.status().models.map((m) => m.id)).toEqual(["claude-x", "claude-fable-5-2"]);
  });
});

describe("voice input through Orqestra AI", () => {
  const models = (transcription: boolean) => () => ({ text: JSON.stringify({ object: "list", data: [{ id: "claude-x", orqestra: {} }], orqestra: { transcription } }) });
  const make = (routes: Record<string, Route>) => {
    const gw = fakeGateway(routes);
    return { ai: new OrqestraAI({ backend: () => BACKEND, token: async () => "tok", fetch: gw.fetch }), sent: gw.sent };
  };

  it("is ready only when the gateway says voice input is switched on", async () => {
    const on = make({ "/models": models(true) });
    await on.ai.refresh(true);
    expect(on.ai.transcriptionReady()).toBe(true);
    const off = make({ "/models": models(false) });
    await off.ai.refresh(true);
    expect(off.ai.transcriptionReady()).toBe(false);
    expect(await off.ai.transcribe(new Uint8Array([1]), "audio/webm")).toMatchObject({ code: "not_ready" });
    expect(off.sent.filter((s) => s.url.endsWith("/audio/transcriptions"))).toHaveLength(0);
  });

  it("sends the recording as base64 with the sign-in and returns the text", async () => {
    const f = make({ "/models": models(true), "/audio/transcriptions": () => ({ text: JSON.stringify({ text: "Fix the login bug", charged_micros: 600 }) }) });
    await f.ai.refresh(true);
    const audio = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0, 255]);
    expect(await f.ai.transcribe(audio, "audio/webm;codecs=opus", { language: "sv" })).toEqual({ text: "Fix the login bug" });
    const sent = f.sent.find((s) => s.url === `${GATEWAY}/audio/transcriptions`)!;
    expect(sent.headers.authorization).toBe("Bearer tok");
    expect(sent.body).toEqual({ audio: Buffer.from(audio).toString("base64"), mime_type: "audio/webm;codecs=opus", language: "sv" });
  });

  it("passes on the gateway's refusal, and says so when it cannot be reached", async () => {
    const broke = make({ "/models": models(true), "/audio/transcriptions": () => ({ status: 402, text: JSON.stringify({ error: { message: "Not enough Orqestra AI left to turn speech into text.", code: "no_credits" } }) }) });
    await broke.ai.refresh(true);
    expect(await broke.ai.transcribe(new Uint8Array([1]), "audio/webm")).toEqual({ error: "Not enough Orqestra AI left to turn speech into text.", code: "no_credits" });
    const down = make({ "/models": models(true), "/audio/transcriptions": () => new Error("offline") });
    await down.ai.refresh(true);
    expect(await down.ai.transcribe(new Uint8Array([1]), "audio/webm")).toMatchObject({ code: "transcribe_failed" });
  });
});
