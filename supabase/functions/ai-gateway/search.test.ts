import { describe, expect, it } from "vitest";
import { configFrom, type Database, type Fetch } from "./core.ts";
import { handleSearch, readSearchReply, searchConfig, SEARCH_FEE_MICROS } from "./search.ts";

// No real requests and no real keys: a fake Anthropic answer and a fake database.
const ENV: Record<string, string> = {
  GATEWAY_ENABLED: "true", ANTHROPIC_API_KEY: "test-a", GATEWAY_SEARCH_ENABLED: "true",
  GATEWAY_RATES: JSON.stringify({ "claude-haiku-5-5": { provider: "anthropic", input: 0.5, output: 2.5 } }),
};
const env = (over: Record<string, string> = {}) => (n: string) => ({ ...ENV, ...over })[n];

// The shape of a Messages API reply with web search: the queries, the real results, and the final text.
const REPLY = {
  content: [
    { type: "server_tool_use", id: "s1", name: "web_search", input: { query: "Enity Holding" } },
    { type: "web_search_tool_result", tool_use_id: "s1", content: [{ type: "web_search_result", url: "https://www.example-unity.com/", title: "Unity Software", page_age: null }] },
    { type: "server_tool_use", id: "s2", name: "web_search", input: { query: "\"Enity Holding\" delårsrapport" } },
    { type: "web_search_tool_result", tool_use_id: "s2", content: [{ type: "web_search_result", url: "https://ir.example-enity.se/rapporter", title: "Enity Holding – Delårsrapport", page_age: "2026-11-05" }, { type: "web_search_result", url: "javascript:alert(1)", title: "bad" }] },
    { type: "text", text: "FOUND: yes\nNOTES: Enity Holding published its interim report on 5 November 2026 [2]. Unity Software [1] is a different company." },
  ],
  usage: { input_tokens: 12000, output_tokens: 400, server_tool_use: { web_search_requests: 2 } },
};

function fakes(reply: unknown = REPLY, status = 200) {
  const settled: { outcome: string; cost: number; charged: number }[] = [];
  const reserved: { micros: number; model: string }[] = [];
  const sent: Record<string, unknown>[] = [];
  const db: Database = {
    reserve: async (_u, _p, model, _project, micros) => { reserved.push({ micros, model }); return { ok: true, hold_id: "h1" }; },
    settle: async (_h, outcome, _usage, cost, charged) => { settled.push({ outcome, cost, charged }); return { settled: true, balance_micros: 1 }; },
  };
  const fetch: Fetch = async (_url, init) => { sent.push(JSON.parse(init.body)); return { ok: status < 300, status, body: new Response(JSON.stringify(reply)).body }; };
  return { db, fetch, settled, reserved, sent };
}

describe("central web search", () => {
  it("is off unless switched on, with an Anthropic key and a rate for its model", () => {
    expect(searchConfig(env({ GATEWAY_SEARCH_ENABLED: "" }), configFrom(env({ GATEWAY_SEARCH_ENABLED: "" })))).toBeNull();
    expect(searchConfig(env({ ANTHROPIC_API_KEY: "" }), configFrom(env({ ANTHROPIC_API_KEY: "" })))).toBeNull();
    expect(searchConfig(env({ GATEWAY_SEARCH_MODEL: "claude-unknown" }), configFrom(env()))).toBeNull();
    expect(searchConfig(env(), configFrom(env()))).toEqual({ model: "claude-haiku-5-5", tool: "web_search_20250305" });
  });
  it("keeps only real result URLs as sources, with the queries made, and sees the exact entity", () => {
    const r = readSearchReply(REPLY);
    expect(r.found).toBe(true);
    expect(r.queries).toEqual(["Enity Holding", "\"Enity Holding\" delårsrapport"]);
    expect(r.sources.map((s) => s.url)).toEqual(["https://www.example-unity.com/", "https://ir.example-enity.se/rapporter"]);
    expect(r.notes).toMatch(/different company/);
    expect(r.searches).toBe(2);
  });
  it("is not 'found' without sources, whatever the text claims", () => {
    expect(readSearchReply({ content: [{ type: "text", text: "FOUND: yes\nNOTES: trust me" }] }).found).toBe(false);
  });
  it("holds before, charges tokens plus each search after, and returns the sources", async () => {
    const f = fakes();
    const config = configFrom(env());
    const reply = await handleSearch("u1", { query: "Enity Holding senaste kvartalsrapport", context: "Analysera Enity Holding" }, { config, db: f.db, fetch: f.fetch, search: searchConfig(env(), config) });
    expect(reply.status).toBe(200);
    const body = (reply as { body: Record<string, unknown> }).body;
    expect(body.found).toBe(true);
    expect((body.sources as unknown[]).length).toBe(2);
    expect(f.sent[0]).toMatchObject({ model: "claude-haiku-5-5", tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 4 }] });
    expect(JSON.stringify(f.sent[0])).toMatch(/Never replace the entity/);
    const cost = Math.ceil(12000 * 0.5 + 400 * 2.5) + 2 * SEARCH_FEE_MICROS;
    expect(f.settled[0]).toMatchObject({ outcome: "ok", cost, charged: cost });
    expect(f.reserved[0]!.micros).toBeGreaterThanOrEqual(cost);
  });
  it("refuses when off or for a bad query, and charges nothing when Anthropic refuses", async () => {
    const off = configFrom(env({ GATEWAY_SEARCH_ENABLED: "" }));
    const f = fakes();
    expect((await handleSearch("u1", { query: "x" }, { config: off, db: f.db, fetch: f.fetch, search: null })).status).toBe(503);
    const config = configFrom(env());
    expect((await handleSearch("u1", { query: "" }, { config, db: f.db, fetch: f.fetch, search: searchConfig(env(), config) })).status).toBe(400);
    const bad = fakes({ error: { type: "invalid_request_error" } }, 400);
    expect((await handleSearch("u1", { query: "x" }, { config, db: bad.db, fetch: bad.fetch, search: searchConfig(env(), config) })).status).toBe(502);
    expect(bad.settled[0]).toMatchObject({ outcome: "failed", charged: 0 });
  });
});
