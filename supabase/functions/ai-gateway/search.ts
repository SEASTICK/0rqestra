// Web search for every model (POST …/ai-gateway/search). Orqestra searches centrally, so a model without its own
// tools (Llama on Cloudflare, Kimi) answers questions about current facts from real sources, the same as Claude or GPT.
//
// The search runs on Anthropic's server-side web search tool with the existing ANTHROPIC_API_KEY: a small Claude model
// searches, tries other phrasings when the first search does not find the exact thing asked about, and writes down
// what the sources say. The sources returned to the app come from the search results themselves (their URLs and
// titles), not from the model's text, so a source can never be made up. Paid like any call: a hold before, the real
// cost after (tokens at the model's rate plus Anthropic's $10 per 1,000 searches), from the person's credits.
//
// Off until the operator sets GATEWAY_SEARCH_ENABLED=true. GATEWAY_SEARCH_MODEL picks the model (default Claude Haiku
// 5.5, which must have a rate in GATEWAY_RATES or the Opus opt-in).
import { chargeFor, providerMicros, type Deps, type GatewayConfig, type Reply, type Usage } from "./core.ts";

export const SEARCH_FEE_MICROS = 10_000; // USD 0.01 per search (Anthropic: $10 per 1,000).
export const SEARCH_MAX_USES = 4;
const SEARCH_MAX_OUTPUT = 2500;
// Search results enter the model's context as input: bounded for the hold.
const SEARCH_INPUT_BOUND = 80_000;
// Models with web_search_20260209 (dynamic filtering); others use the basic tool.
const DYNAMIC = /^claude-(opus-5|opus-4-[678]|sonnet-5|sonnet-4-6|fable|mythos)/;

export interface SearchConfig { model: string; tool: string }

export function searchConfig(env: (name: string) => string | undefined, config: GatewayConfig): SearchConfig | null {
  if (env("GATEWAY_SEARCH_ENABLED") !== "true" || !config.keys.anthropic) return null;
  const model = (env("GATEWAY_SEARCH_MODEL") || "claude-haiku-5-5").trim();
  const rate = config.rates[model];
  if (!rate || rate.provider !== "anthropic") return null;
  return { model, tool: DYNAMIC.test(model) ? "web_search_20260209" : "web_search_20250305" };
}

export interface SearchSource { url: string; title: string; age: string | null }
export interface SearchAnswer { found: boolean; notes: string; sources: SearchSource[]; queries: string[] }

const SYSTEM = [
  "You are the research desk of Orqestra. Search the web and report what reliable sources say about the request.",
  "Rules:",
  "- Search for the exact name or term first. If the first results do not show that exact entity, search again with",
  "  other phrasings: the name in quotes, with its country, its industry, 'investor relations', 'quarterly report',",
  "  'kvartalsrapport', 'delårsrapport', the company's own site, a stock exchange listing. Use up to four searches.",
  "- Never replace the entity asked about with another that only has a similar name. If you find a similarly named",
  "  entity, say clearly that it is a different one.",
  "- Prefer primary sources (the organisation's own site, official filings, exchanges) and recent dates. Give dates.",
  "- Report only what the sources say, with the source for each fact. No advice, no guesses.",
  "Answer in English, in this form:",
  "FOUND: yes or no (yes only when a source is clearly about the exact thing asked about)",
  "NOTES: the facts, each with [n] pointing at the source's position in the search results you used, and what is",
  "uncertain or missing.",
].join("\n");

// Pulls the real search results, the queries made and the final text out of a Messages API reply.
export function readSearchReply(json: Record<string, unknown>): SearchAnswer & { usage: Usage; searches: number } {
  const content = Array.isArray(json.content) ? json.content as Record<string, unknown>[] : [];
  const sources: SearchSource[] = [];
  const queries: string[] = [];
  let text = "";
  for (const block of content) {
    if (block.type === "server_tool_use" && block.name === "web_search") {
      const q = (block.input as Record<string, unknown> | undefined)?.query;
      if (typeof q === "string" && q.trim()) queries.push(q.trim().slice(0, 200));
    } else if (block.type === "web_search_tool_result" && Array.isArray(block.content)) {
      for (const r of block.content as Record<string, unknown>[]) {
        if (r.type !== "web_search_result" || typeof r.url !== "string" || !/^https?:\/\//i.test(r.url)) continue;
        if (sources.some((s) => s.url === r.url)) continue;
        sources.push({ url: r.url.slice(0, 500), title: typeof r.title === "string" ? r.title.slice(0, 200) : r.url.slice(0, 200), age: typeof r.page_age === "string" ? r.page_age.slice(0, 40) : null });
      }
    } else if (block.type === "text" && typeof block.text === "string") text += block.text;
  }
  const u = (json.usage ?? {}) as Record<string, unknown>;
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
  const searches = n(((u.server_tool_use ?? {}) as Record<string, unknown>).web_search_requests);
  const found = /^\s*FOUND:\s*yes\b/im.test(text) && sources.length > 0;
  const notes = (text.split(/^\s*NOTES:\s*/im)[1] ?? text).trim().slice(0, 6000);
  return { found, notes, sources: sources.slice(0, 20), queries: queries.slice(0, SEARCH_MAX_USES), searches,
    usage: { input: n(u.input_tokens), output: n(u.output_tokens), cacheRead: n(u.cache_read_input_tokens), cacheWrite: n(u.cache_creation_input_tokens) } };
}

const err = (status: number, code: string, message: string): Reply => ({ status, body: { error: { message, type: "orqestra_error", code } } });

export async function handleSearch(user: string, body: unknown, deps: Deps & { search: SearchConfig | null }): Promise<Reply> {
  const { config, db, search } = deps;
  if (!config.enabled || !search) return err(503, "search_not_enabled", "Web search is not switched on in Orqestra AI yet.");
  const b = (body ?? {}) as Record<string, unknown>;
  const query = typeof b.query === "string" ? b.query.replace(/\s+/g, " ").trim() : "";
  if (!query || query.length > 500) return err(400, "invalid_request", "Give a search of at most 500 characters.");
  const context = typeof b.context === "string" ? b.context.trim().slice(0, 2000) : "";
  const project = typeof b.project_id === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(b.project_id) ? b.project_id : null;
  const rate = config.rates[search.model]!;
  const key = config.keys.anthropic!;
  const most = providerMicros(rate, { input: SEARCH_INPUT_BOUND, output: SEARCH_MAX_OUTPUT, cacheRead: 0, cacheWrite: 0 }) + SEARCH_MAX_USES * SEARCH_FEE_MICROS;
  const hold = await db.reserve(user, "anthropic", search.model, project, chargeFor(config, most), most, null, null, null);
  if (!hold.ok || !hold.hold_id) return err(402, hold.reason ?? "no_credits", "Not enough Orqestra AI left for a web search.");
  const settle = (outcome: "ok" | "failed" | "unknown", usage: Usage, cost: number, status: number | null) =>
    db.settle(hold.hold_id!, outcome, usage, cost, outcome === "ok" ? Math.min(chargeFor(config, most), chargeFor(config, cost)) : 0, { estimated: false, status }).catch(() => null);
  const none: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  let res: Awaited<ReturnType<Deps["fetch"]>>;
  try {
    res = await deps.fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({
        model: search.model, max_tokens: SEARCH_MAX_OUTPUT, system: SYSTEM,
        tools: [{ type: search.tool, name: "web_search", max_uses: SEARCH_MAX_USES }],
        messages: [{ role: "user", content: `Find current, reliable information for this request.\nSearch: ${query}${context ? `\nWhat the person asked: ${context}` : ""}` }],
      }),
      ...(deps.signal ? { signal: deps.signal } : {}),
    });
  } catch {
    await settle("unknown", none, most, null);
    return err(502, "search_failed", "The web search could not be reached.");
  }
  if (!res.ok) {
    await settle(res.status < 500 ? "failed" : "unknown", none, res.status < 500 ? 0 : most, res.status);
    return err(502, "search_failed", `The web search failed (status ${res.status}).`);
  }
  let json: Record<string, unknown>;
  try { json = await new Response(res.body).json() as Record<string, unknown>; } catch { await settle("unknown", none, most, res.status); return err(502, "search_failed", "The web search answer could not be read."); }
  const answer = readSearchReply(json);
  const cost = providerMicros(rate, answer.usage) + answer.searches * SEARCH_FEE_MICROS;
  const settled = await settle("ok", answer.usage, cost, res.status);
  return { status: 200, body: { found: answer.found, notes: answer.notes, sources: answer.sources, queries: answer.queries, searches: answer.searches, model: search.model, charged_micros: Math.min(chargeFor(config, most), chargeFor(config, cost)), ...(settled && typeof (settled as { balance_micros?: number }).balance_micros === "number" ? { balance_micros: (settled as { balance_micros: number }).balance_micros } : {}) } };
}
