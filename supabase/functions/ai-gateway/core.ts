// Orqestra AI gateway: the logic of the Edge Function (index.ts), without Deno, so it is unit-tested with a fake AI
// company and a fake database. It speaks the OpenAI Chat Completions format (POST /chat/completions, GET /models), so
// the desktop app talks to it like to any OpenAI-compatible server: streamed or not, with tool calls, pictures and PDFs.
// For an Anthropic model the request and the answer are translated to and from the Messages API, and for an OpenAI
// model whose rate says "api":"responses" (the GPT-6 models, which call tools only there) to and from the Responses API.
//
// One request: who asks (their verified Orqestra sign-in), which model, the messages. The gateway holds the most the
// request can cost (one hold per request, with its own id), streams it from the AI company with Orqestra's own key,
// and settles the hold with what the AI company counted. Money is in micro-dollars (0.000001 USD). What the AI company
// charges Orqestra (provider cost) and what the person is charged (provider cost times GATEWAY_MARKUP) are kept apart;
// the cost is recorded as it is, also above what was held, and the person is never charged more than was held.
// Keys, prompts, pictures and answers are never logged or stored; only token counts are.

export type Provider = "anthropic" | "openai" | "google" | "deepseek" | "openrouter" | "xai" | "groq" | "cloudflare" | "kimi" | "cohere";

// What a model costs Orqestra, in USD per million tokens, exactly as on the AI company's price list (GATEWAY_RATES),
// and what it can do. cache_read and cache_write are the prices of cached input; left out, Anthropic's published
// multipliers are used (reads 0.1 times, writes 1.25 times the input price) and for OpenAI the full input price for
// reads and 1.25 times it for writes (GPT-5.6 and later; never less than the cost). tools, vision (pictures), pdf default
// to true; reasoning (a reasoning level is passed on) to false.
// effort: an OpenAI reasoning level always sent for this model, whatever the app asks ("none" for a model that can
// only call functions through Chat Completions with reasoning off, such as GPT-5.6 Terra).
// long: the prices when a request's input (all of it, cached or not) is more than `above` tokens, for models whose
// price list has a higher price for long input (OpenAI above 272K, Claude Haiku 5.5 above 100K).
// api: for OpenAI, "chat" (Chat Completions, the default) or "responses" (the Responses API).
// efforts: for a Responses model, the reasoning levels it takes (GPT-6.2 Sol and Astra refuse "none"); by default
// none, low, medium, high and xhigh. A level the model does not take is left out, and the model uses its default.
// listed: false keeps a model out of GET /models (so the app's router does not choose it yet) while it still answers
// a request that names it.
export interface Prices {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface Rate {
  provider: Provider;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  tools: boolean;
  vision: boolean;
  pdf: boolean;
  reasoning: boolean;
  effort: Effort | null;
  long: (Prices & { above: number }) | null;
  api: "chat" | "responses";
  // The reasoning levels the app may ask for (Responses models only; the others take low, medium and high).
  efforts: Effort[];
  // Listed in GET /models, where the app's router picks from. false: answered when asked for by name, not offered.
  listed: boolean;
  // Anthropic models that always think (Claude Fable 5.2): the level goes in output_config.effort, the thinking blocks
  // are handed back unchanged between tool calls, and a forced tool choice is refused (Anthropic answers it with 400).
  adaptive: boolean;
  // Days the AI company must keep the requests (Claude Fable 5.2: 30, a "Covered Model" that cannot run under zero
  // data retention). null: no such requirement is stated. A customer whose rules forbid retention never reaches it.
  retentionDays: number | null;
}

export type Effort = "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
const EFFORT_LIST: Effort[] = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
const EFFORTS = new Set<unknown>(EFFORT_LIST);

export interface GatewayConfig {
  enabled: boolean;
  rates: Record<string, Rate>;
  keys: Partial<Record<Provider, string>>;
  cloudflareAccountId?: string;
  cohereTestUsers?: readonly string[];
  maxOutputTokens: number;
  // A reasoning model's hidden reasoning counts against its output: its own, higher ceiling, so a long derivation
  // does not use all of it and leave no answer (DeepSeek V4 Pro used all 8000 tokens on reasoning, 2026-12).
  maxReasoningOutputTokens: number;
  markup: number;
}

// The gateway's own standard for a conversation, which both AI companies' formats are made from.
export type Part = { type: "text"; text: string } | { type: "image"; mediaType: string; data: string } | { type: "pdf"; name: string; data: string };
export interface ToolCall {
  id: string;
  name: string;
  // JSON text, as the model wrote it.
  arguments: string;
}
// A reasoning item the Responses API returned with an answer (its reasoning, encrypted by OpenAI; Orqestra cannot
// read it). The app hands it back with that answer, so the model keeps its reasoning between tool calls without
// OpenAI storing the conversation (store: false).
export interface ReasoningItem {
  id: string | null;
  encrypted: string;
}
export type ChatMessage =
  | { role: "user"; content: Part[] }
  | { role: "assistant"; content: string; toolCalls: ToolCall[]; reasoning: ReasoningItem[] }
  | { role: "tool"; toolCallId: string; content: string };
export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}
export type ToolChoice = "auto" | "none" | "required" | { name: string };

export interface GatewayRequest {
  model: string;
  system: string | null;
  messages: ChatMessage[];
  tools: ToolSpec[];
  toolChoice: ToolChoice;
  reasoning: Effort | null;
  maxTokens: number;
  stream: boolean;
  projectId: string | null;
  // Which agent and task the request is for (cost per agent and task), when the app says so.
  agent: string | null;
  task: string | null;
  // One Tool Engine run and its money limit (micro-dollars, what the person is charged): every request of the run
  // counts against it on the server, so agents working at the same time can never go over it together.
  runId: string | null;
  runCapMicros: number | null;
}

// ok: answered. failed: the AI company refused with an error status before answering; recorded with the status for
// the invoice check. unknown: sent, but the answer broke off, could not be read, or the AI company failed in a way it
// may bill for; free for the person, listed for follow-up. cancelled: the person stopped it while it was answering;
// charged for what was used, estimated.
export type Outcome = "ok" | "failed" | "unknown" | "cancelled";

export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface SettleInfo {
  // The token counts were incomplete and partly estimated.
  estimated: boolean;
  // The AI company's HTTP status for a refusal.
  status: number | null;
}

export interface Database {
  reserve(user: string, provider: Provider, model: string, project: string | null, micros: number, providerMicros: number, agent: string | null, task: string | null, run?: { id: string; capMicros: number } | null): Promise<{ ok: boolean; reason?: string; hold_id?: string; balance_micros?: number }>;
  settle(hold: string, outcome: Outcome, usage: Usage, providerCost: number, charged: number, info: SettleInfo): Promise<{ settled: boolean; balance_micros?: number }>;
}

export type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; body: ReadableStream<Uint8Array> | null }>;

const MODEL = /^[A-Za-z0-9._:-]{1,80}$/;
const PROJECT = /^[A-Za-z0-9_-]{1,80}$/;
const AGENT = /^[A-Za-z0-9 ._-]{1,60}$/;
const TASK = /^[A-Za-z0-9._:-]{1,80}$/;
const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;
const CALL_ID = /^[A-Za-z0-9_-]{1,80}$/;
const MAX_TEXT = 1_000_000;
const MAX_MESSAGES = 400;
const MAX_TOOLS = 64;
const MAX_FILES = 20;
const MAX_FILE_BYTES = 20_000_000;
// Reasoning handed back: at most this many items and bytes in one request.
const MAX_REASONING_ITEMS = 256;
const MAX_REASONING_BYTES = 4_000_000;
const REASONING_ID = /^[A-Za-z0-9_-]{1,200}$/;
const ENCRYPTED = /^[A-Za-z0-9+/=_.:-]+$/;
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
// The most tokens a picture can count as with either AI company (they scale big pictures down first).
const IMAGE_TOKENS = 6000;
// The most tokens a PDF page can count as (its text plus the page as a picture).
const PDF_PAGE_TOKENS = 5000;
// The AI companies add their own instructions when tools are sent (Anthropic: about 350 tokens), which the request's
// bytes do not show.
const TOOL_PROMPT_TOKENS = 1000;

const round6 = (v: number) => Math.round(v * 1e6) / 1e6;
const price = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v < 10_000 ? v : null);
const flag = (v: unknown, fallback: boolean) => (typeof v === "boolean" ? v : fallback);

// Anthropic models that always think (thinking cannot be turned off): their thinking blocks, and on Opus and Sonnet
// 5.5 the notes they write between tool calls, come back as thinking blocks that must go back unchanged and in order,
// and they refuse a forced tool choice. A rate can also say so itself with adaptive: true.
export const ALWAYS_THINKING = /^claude-(?:(?:opus|sonnet|haiku)-5-5|fable-|mythos-)/;

export function parseRates(raw: string | undefined): Record<string, Rate> {
  if (!raw) return {};
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return {};
  }
  const out: Record<string, Rate> = {};
  if (!v || typeof v !== "object") return out;
  for (const [model, r] of Object.entries(v as Record<string, unknown>)) {
    const x = (r ?? {}) as Record<string, unknown>;
    if (!MODEL.test(model) || (x.provider !== "anthropic" && x.provider !== "openai" && x.provider !== "google" && x.provider !== "deepseek" && x.provider !== "openrouter" && x.provider !== "xai" && x.provider !== "groq" && x.provider !== "cloudflare" && x.provider !== "kimi" && x.provider !== "cohere")) continue;
    // The initial OpenRouter integration offers only the fixed free router. Paid or arbitrary upstream models
    // require separately reviewed rates and a cost-accounting contract.
    if (x.provider === "openrouter" && model !== "openrouter-free") continue;
    if (x.provider === "groq" && !["groq-gpt-oss-20b", "groq-gpt-oss-120b"].includes(model)) continue;
    if (x.provider === "cloudflare" && !Object.hasOwn(CLOUDFLARE_MODELS, model)) continue;
    if (x.provider === "kimi" && model !== "kimi-k3.1-pro") continue;
    if (x.provider === "cohere" && model !== "command-a-plus-05-2026") continue;
    const input = price(x.input);
    const output = price(x.output);
    if (input === null || output === null) continue;
    if (x.provider === "openrouter" && (input !== 0 || output !== 0)) continue;
    if ((x.provider === "groq" || x.provider === "cloudflare" || x.provider === "cohere") && (input !== 0 || output !== 0 || x.long != null || (x.cache_read !== undefined && x.cache_read !== 0) || (x.cache_write !== undefined && x.cache_write !== 0))) continue;
    const anthropic = x.provider === "anthropic";
    const cacheRead = (inp: number, v: unknown) => price(v) ?? (anthropic ? round6(inp * 0.1) : inp);
    const cacheWrite = (inp: number, v: unknown) => price(v) ?? round6(inp * 1.25);
    const l = (x.long ?? null) as Record<string, unknown> | null;
    const above = l && typeof l.above === "number" && Number.isInteger(l.above) && l.above > 0 ? l.above : null;
    const longInput = l ? price(l.input) : null;
    const longOutput = l ? price(l.output) : null;
    // A long price that cannot be read leaves the model out: guessing could mean charging less than the cost.
    if (l && (above === null || longInput === null || longOutput === null)) continue;
    out[model] = {
      provider: x.provider,
      input,
      output,
      cacheRead: cacheRead(input, x.cache_read),
      cacheWrite: cacheWrite(input, x.cache_write),
      // Google's thought signatures must round-trip across tool calls before direct tools can be enabled.
      tools: x.provider !== "google" && x.provider !== "openrouter" && x.provider !== "groq" && x.provider !== "cloudflare" && x.provider !== "kimi" && x.provider !== "cohere" && flag(x.tools, true),
      vision: x.provider !== "openrouter" && x.provider !== "groq" && x.provider !== "cloudflare" && x.provider !== "kimi" && x.provider !== "cohere" && flag(x.vision, true),
      pdf: x.provider !== "openrouter" && x.provider !== "xai" && x.provider !== "groq" && x.provider !== "cloudflare" && x.provider !== "kimi" && x.provider !== "cohere" && flag(x.pdf, true),
      reasoning: x.provider !== "openrouter" && x.provider !== "cloudflare" && x.provider !== "kimi" && x.provider !== "cohere" && flag(x.reasoning, false),
      effort: x.provider === "openai" && EFFORTS.has(x.effort) ? (x.effort as Effort) : null,
      long: l && above !== null && longInput !== null && longOutput !== null
        ? { above, input: longInput, output: longOutput, cacheRead: cacheRead(longInput, l.cache_read), cacheWrite: cacheWrite(longInput, l.cache_write) }
        : null,
      api: x.provider === "openai" && x.api === "responses" ? "responses" : "chat",
      efforts: x.provider === "groq" ? ["low", "medium", "high"] : x.provider === "xai" ? (Array.isArray(x.efforts) ? EFFORT_LIST.filter(e => ["low", "medium", "high", "xhigh"].includes(e) && (x.efforts as unknown[]).includes(e)) : ["low", "medium", "high"]) : x.provider === "deepseek" ? ["none", "low", "high", "max"] : x.provider === "google"
        ? (Array.isArray(x.efforts) ? EFFORT_LIST.filter(e => ["minimal", "low", "medium", "high"].includes(e) && (x.efforts as unknown[]).includes(e)) : ["low", "high"])
        : x.provider === "openai" && x.api === "responses"
        ? (Array.isArray(x.efforts) ? EFFORT_LIST.filter((e) => (x.efforts as unknown[]).includes(e)) : ["none", "low", "medium", "high", "xhigh"])
        : anthropic && (x.adaptive === true || ALWAYS_THINKING.test(model))
        ? (Array.isArray(x.efforts) ? EFFORT_LIST.filter(e => ["low", "medium", "high", "xhigh", "max"].includes(e) && (x.efforts as unknown[]).includes(e)) : ["low", "medium", "high", "xhigh", "max"])
        : ["low", "medium", "high"],
      listed: flag(x.listed, true),
      adaptive: anthropic && (x.adaptive === true || ALWAYS_THINKING.test(model)),
      retentionDays: typeof x.retention_days === "number" && Number.isInteger(x.retention_days) && x.retention_days > 0 && x.retention_days <= 3650 ? x.retention_days : null,
    };
  }
  return out;
}

// Google's separate rate configuration never replaces OpenAI or Anthropic entries.
// Standard paid-tier text/image/PDF prices from https://ai.google.dev/gemini-api/docs/pricing.
// Flash's published introductory price ends 2026-12-31. Explicit operator overrides take precedence.
export function geminiRates(now = Date.now()): string {
  const promo = now < Date.parse("2027-01-01T00:00:00Z");
  const common = { provider: "google", tools: false, vision: true, pdf: true, reasoning: true };
  return JSON.stringify({
    "gemini-3.5-flash-lite": { ...common, input: 0.30, output: 2.50, cache_read: 0.03, cache_write: 0.30, efforts: ["minimal", "low", "medium", "high"] },
    "gemini-3.8-flash": { ...common, input: promo ? 0.75 : 1.50, output: promo ? 3.75 : 7.50, cache_read: promo ? 0.075 : 0.15, cache_write: promo ? 0.75 : 1.50, efforts: ["minimal", "low", "medium", "high"] },
    "gemini-3.1-pro-preview": { ...common, input: 2, output: 12, cache_read: 0.20, cache_write: 2, efforts: ["low", "high"], long: { above: 200000, input: 4, output: 18, cache_read: 0.40, cache_write: 4 } },
  });
}

// Published peak prices are conservative ceilings, not a claim about the discounted invoice.
// Keep fixed billing rates across reservation and settlement; a separate override can change them.
export function deepseekRates(): string {
  const common = { provider: "deepseek", tools: true, pdf: false, reasoning: true };
  return JSON.stringify({
    "deepseek-flash": { ...common, vision: true, input: 0.30, output: 1.20, cache_read: 0.006, cache_write: 0.30 },
    "deepseek-v4-pro": { ...common, vision: false, input: 1.32, output: 3.96, cache_read: 0.044, cache_write: 1.32 },
  });
}

// Claude Opus 5.5 at Anthropic's published standard rates (USD per million tokens; cache write is the 5-minute price).
// Separate opt-in (GATEWAY_OPUS_ENABLED) on the existing ANTHROPIC_API_KEY and Messages API; never replaces GATEWAY_RATES.
export function opusRates(): string {
  return JSON.stringify({ "claude-opus-5-5": { provider: "anthropic", input: 4, output: 20, cache_read: 0.20, cache_write: 5, tools: true, vision: true, pdf: true, reasoning: false } });
}

// Claude Fable 5.2 at Anthropic's published standard rates (USD per million tokens; cache write is the 5-minute price;
// 1M context, 128K output, which the gateway's own output ceiling keeps far below). It always thinks: the five levels
// go in output_config.effort (default high). Anthropic requires 30 days' retention for it (a Covered Model), so a
// customer whose rules forbid retention never reaches it. Separate opt-in (GATEWAY_FABLE_ENABLED) on the existing
// ANTHROPIC_API_KEY; never replaces GATEWAY_RATES.
export function fableRates(): string {
  return JSON.stringify({ "claude-fable-5-2": { provider: "anthropic", input: 8, output: 40, cache_read: 0.20, cache_write: 10, tools: true, vision: true, pdf: true, reasoning: true, adaptive: true, efforts: ["low", "medium", "high", "xhigh", "max"], retention_days: 30 } });
}

// The rest of OpenAI's GPT family, at the Standard prices on developers.openai.com/api/docs/pricing (USD per million
// tokens; long context is above 272K input tokens). Separate opt-in (GATEWAY_GPT_FAMILY_ENABLED) on the existing
// OPENAI_API_KEY; never replaces a GATEWAY_RATES entry, so the operator's own GPT-6.2 Sol, GPT-6 Luna and GPT-5.6
// Terra prices stay. All go through the Responses API, which is where OpenAI supports tool calls for GPT-6.
// Reasoning levels are the ones OpenAI's model pages list; a model without a page in OpenAI's catalog gets the
// three levels every reasoning model takes.
export function gptFamilyRates(): string {
  const common = { provider: "openai", api: "responses", reasoning: true, tools: true, vision: true, pdf: true };
  const basic = ["low", "medium", "high"];
  const long = (input: number, cache: number, output: number) => ({ above: 272000, input, cache_read: cache, output });
  return JSON.stringify({
    "gpt-6.2-sol": { ...common, efforts: ["low", "medium", "high", "xhigh", "max"], input: 2, cache_read: 0.10, output: 10, long: long(4, 0.20, 15) },
    "gpt-6.2-astra": { ...common, efforts: ["low", "medium", "high", "xhigh", "max"], input: 8, cache_read: 0.40, output: 40, long: long(16, 0.80, 60) },
    "gpt-6.1-terra": { ...common, efforts: ["none", "low", "medium", "high", "xhigh", "max"], input: 1, cache_read: 0.05, output: 5, long: long(2, 0.10, 7.5) },
    "gpt-6.1-sol": { ...common, efforts: basic, input: 2, cache_read: 0.10, output: 10, long: long(4, 0.20, 15) },
    "gpt-6-astra": { ...common, efforts: basic, input: 10, cache_read: 1, output: 50, long: long(20, 2, 75) },
    "gpt-6-sol": { ...common, efforts: basic, input: 2, cache_read: 0.20, output: 10, long: long(4, 0.40, 15) },
    "gpt-6-luna": { ...common, efforts: ["none", "low", "medium", "high", "xhigh", "max"], input: 0.10, cache_read: 0.01, output: 0.50, long: long(0.20, 0.02, 0.75) },
    "gpt-5.6-luna": { ...common, efforts: basic, input: 0.20, cache_read: 0.02, output: 1.20, long: long(0.40, 0.04, 1.80) },
    "gpt-5.6-terra": { ...common, efforts: basic, input: 2, cache_read: 0.20, output: 12, long: long(4, 0.40, 18) },
  });
}

// Global standard token rates, including long-context pricing; no paid server-side tools or priority tier.
export function grokRates(): string {
  return JSON.stringify({
    "grok-4.7": { provider: "xai", input: 2, output: 6, cache_read: 0.50, cache_write: 2, vision: true, pdf: false, tools: true, reasoning: true, efforts: ["low", "medium", "high", "xhigh"], long: { above: 199999, input: 4, output: 12, cache_read: 1, cache_write: 4 } },
    "grok-4.3": { provider: "xai", input: 1.25, output: 2.50, cache_read: 0.20, cache_write: 1.25, vision: true, pdf: false, tools: true, reasoning: false, long: { above: 199999, input: 2.50, output: 5, cache_read: 0.40, cache_write: 2.50 } },
  });
}

// Stable local IDs map to the documented Workers Free model catalog.
const CLOUDFLARE_MODELS: Readonly<Record<string, string>> = {
  "cloudflare-gemma-4-26b": "@cf/google/gemma-4-26b-a4b-it",
  "cloudflare-glm-4.7-flash": "@cf/zai-org/glm-4.7-flash",
  "cloudflare-llama-3.3-70b": "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  "cloudflare-mistral-small-3.1": "@cf/mistralai/mistral-small-3.1-24b-instruct",
};

export function configFrom(env: (name: string) => string | undefined, now = Date.now()): GatewayConfig {
  const max = Number(env("GATEWAY_MAX_OUTPUT_TOKENS") ?? 8000);
  const reasoningMax = Number(env("GATEWAY_MAX_REASONING_OUTPUT_TOKENS") ?? 32000);
  const markup = Number(env("GATEWAY_MARKUP") ?? 1);
  const rates = parseRates(env("GATEWAY_RATES"));
  const google = env("GATEWAY_GEMINI_ENABLED") === "false" ? undefined : env("GEMINI_API_KEY") || undefined;
  if (google) {
    for (const [id, rate] of Object.entries(parseRates(env("GATEWAY_GEMINI_RATES") ?? geminiRates(now)))) {
      if (rate.provider === "google" && !Object.hasOwn(rates, id)) rates[id] = rate;
    }
  }
  // Explicit operator opt-in: review commercial data handling before routing user content here.
  const deepseek = env("GATEWAY_DEEPSEEK_ENABLED") === "true" ? env("DEEPSEEK_API_KEY") || undefined : undefined;
  if (deepseek) {
    for (const [id, rate] of Object.entries(parseRates(env("GATEWAY_DEEPSEEK_RATES") ?? deepseekRates()))) {
      if (rate.provider === "deepseek" && !Object.hasOwn(rates, id)) rates[id] = rate;
    }
  }
  // Claude Opus costs twice Sonnet: offered only when the operator turns it on, and only with an Anthropic key.
  if (env("GATEWAY_OPUS_ENABLED") === "true" && env("ANTHROPIC_API_KEY")) {
    for (const [id, rate] of Object.entries(parseRates(opusRates()))) {
      if (rate.provider === "anthropic" && !Object.hasOwn(rates, id)) rates[id] = rate;
    }
  }
  // Claude Fable costs twice Opus: offered only when the operator turns it on, and only with an Anthropic key.
  if (env("GATEWAY_FABLE_ENABLED") === "true" && env("ANTHROPIC_API_KEY")) {
    for (const [id, rate] of Object.entries(parseRates(fableRates()))) {
      if (rate.provider === "anthropic" && !Object.hasOwn(rates, id)) rates[id] = rate;
    }
  }
  // The GPT models ChatGPT offers, beyond the ones the operator priced: offered only when turned on, with an OpenAI key.
  if (env("GATEWAY_GPT_FAMILY_ENABLED") === "true" && env("OPENAI_API_KEY")) {
    for (const [id, rate] of Object.entries(parseRates(gptFamilyRates()))) {
      if (rate.provider === "openai" && !Object.hasOwn(rates, id)) rates[id] = rate;
    }
  }
  // Opt in after reviewing customer data handling. No paid OpenRouter models are offered.
  const openrouter = env("GATEWAY_OPENROUTER_ENABLED") === "true" ? env("OPENROUTER_API_KEY") || undefined : undefined;
  if (openrouter && !Object.hasOwn(rates, "openrouter-free")) {
    Object.assign(rates, parseRates(JSON.stringify({ "openrouter-free": {
      provider: "openrouter", input: 0, output: 0, cache_read: 0, cache_write: 0,
      tools: false, vision: false, pdf: false, reasoning: false,
    } })));
  }
  // Accept the existing GROK_API_KEY secret as well as xAI's conventional XAI_API_KEY name.
  const xai = env("GATEWAY_GROK_ENABLED") === "true" ? env("GROK_API_KEY") || env("XAI_API_KEY") || undefined : undefined;
  if (xai) {
    for (const [id, rate] of Object.entries(parseRates(env("GATEWAY_GROK_RATES") ?? grokRates()))) {
      if (rate.provider === "xai" && !Object.hasOwn(rates, id)) rates[id] = rate;
    }
  }
  // Only enable after the operator verifies that the upstream project remains on Groq Free.
  // Never switch this connection to a paid plan while it uses zero-cost accounting.
  const groq = env("GATEWAY_GROQ_FREE_ENABLED") === "true" ? env("GROQ_API_KEY") || undefined : undefined;
  if (groq) {
    const free = { provider: "groq", input: 0, output: 0, cache_read: 0, cache_write: 0, vision: false, pdf: false, tools: false, reasoning: true };
    for (const [id, rate] of Object.entries(parseRates(JSON.stringify({ "groq-gpt-oss-20b": free, "groq-gpt-oss-120b": free })))) {
      if (!Object.hasOwn(rates, id)) rates[id] = rate;
    }
  }
  // The operator must confirm Workers Free. The API token cannot prove the billing plan.
  const accountId = env("CLOUDFLARE_ACCOUNT_ID")?.trim();
  const cloudflareAccountId = accountId && /^[a-f0-9]{32}$/i.test(accountId) ? accountId : undefined;
  const cloudflare = env("GATEWAY_CLOUDFLARE_FREE_ENABLED") === "true" && cloudflareAccountId ? env("CLOUDFLARE_API_TOKEN") || undefined : undefined;
  if (cloudflare) {
    const free = { provider: "cloudflare", input: 0, output: 0, cache_read: 0, cache_write: 0, vision: false, pdf: false, tools: false, reasoning: false };
    const catalog = Object.fromEntries(Object.keys(CLOUDFLARE_MODELS).map(id => [id, free]));
    for (const [id, rate] of Object.entries(parseRates(JSON.stringify(catalog)))) {
      if (!Object.hasOwn(rates, id)) rates[id] = rate;
    }
  }
  // Explicit opt-in; K3.1 Pro reasons natively, without an adjustable effort advertised here.
  // Standard published USD/MTok rates, no highspeed or paid built-in tools.
  const kimi = env("GATEWAY_KIMI_ENABLED") === "true" ? env("KIMI_API_KEY") || env("MOONSHOT_API_KEY") || undefined : undefined;
  if (kimi) {
    const defaults = JSON.stringify({ "kimi-k3.1-pro": { provider: "kimi", input: 2, output: 10, cache_read: 0.20, cache_write: 2, tools: false, vision: false, pdf: false, reasoning: false } });
    for (const [id, rate] of Object.entries(parseRates(env("GATEWAY_KIMI_RATES") ?? defaults))) {
      if (rate.provider === "kimi" && !Object.hasOwn(rates, id)) rates[id] = rate;
    }
  }
  // Trial keys are for evaluation, not customer traffic. Both a separate flag and dedicated test user UUIDs
  // are required. No production mode is available through this adapter.
  const cohereTestUsers = (env("GATEWAY_COHERE_TEST_USERS") ?? "").split(",").map(s => s.trim().toLowerCase()).filter(id => RUN_ID.test(id));
  const cohere = env("GATEWAY_COHERE_TRIAL_ENABLED") === "true" && cohereTestUsers.length ? env("COHERE_API_KEY") || undefined : undefined;
  if (cohere && !Object.hasOwn(rates, "command-a-plus-05-2026")) {
    Object.assign(rates, parseRates(JSON.stringify({ "command-a-plus-05-2026": { provider: "cohere", input: 0, output: 0, cache_read: 0, cache_write: 0, tools: false, vision: false, pdf: false, reasoning: false } })));
  }
  return {
    enabled: env("GATEWAY_ENABLED") === "true",
    rates,
    cohereTestUsers,
    ...(cloudflareAccountId ? { cloudflareAccountId } : {}),
    keys: { anthropic: env("ANTHROPIC_API_KEY") || undefined, openai: env("OPENAI_API_KEY") || undefined, google, deepseek, openrouter, xai, groq, cloudflare, kimi, cohere },
    maxOutputTokens: Number.isInteger(max) && max > 0 && max <= 64_000 ? max : 8000,
    maxReasoningOutputTokens: Number.isInteger(reasoningMax) && reasoningMax > 0 && reasoningMax <= 64_000 ? reasoningMax : 32000,
    markup: Number.isFinite(markup) && markup >= 1 && markup <= 10 ? markup : 1,
  };
}

// The models offered (GET /models), in the OpenAI format, with what each can do and costs (USD per million tokens, as
// charged to the person), so the app's router can choose per task.
function cohereAllowed(config: GatewayConfig, user?: string): boolean {
  return Boolean(user && config.keys.cohere && config.cohereTestUsers?.includes(user.toLowerCase()));
}

export function modelList(config: GatewayConfig, user?: string): Record<string, unknown> {
  const data = config.enabled
    ? Object.entries(config.rates).filter(([, r]) => r.listed && config.keys[r.provider] && (r.provider !== "cohere" || cohereAllowed(config, user))).map(([id, r]) => ({
        id, object: "model", owned_by: r.provider,
        orqestra: { tools: r.tools, vision: r.vision, pdf: r.pdf, reasoning: r.reasoning, ...(r.reasoning ? { efforts: r.efforts } : {}), api: r.provider === "anthropic" ? "messages" : r.api, ...(r.retentionDays ? { terms: { retention_days: r.retentionDays, zero_retention: false } } : {}), input_per_million: round6(r.input * config.markup), output_per_million: round6(r.output * config.markup) },
      }))
    : [];
  return { object: "list", data };
}

const DATA_URL = /^data:([a-z]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/]+={0,2})$/;

function decodedSize(b64: string): number {
  return Math.floor((b64.length * 3) / 4) - (b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0);
}

// One user message's content: a text, or OpenAI's parts (text, image_url with a data URL, file with a PDF data URL).
// Pictures and PDFs must be sent inline: the gateway never fetches a URL.
function userParts(content: unknown): Part[] | string {
  if (typeof content === "string") return content ? [{ type: "text", text: content }] : "invalid_messages";
  if (!Array.isArray(content) || !content.length) return "invalid_messages";
  const out: Part[] = [];
  for (const raw of content) {
    const p = (raw ?? {}) as Record<string, unknown>;
    if (p.type === "text" && typeof p.text === "string") {
      if (p.text) out.push({ type: "text", text: p.text });
    } else if (p.type === "image_url") {
      const url = String(((p.image_url ?? {}) as Record<string, unknown>).url ?? "");
      const m = DATA_URL.exec(url);
      if (!m || !IMAGE_TYPES.has(m[1]!)) return "invalid_image";
      if (decodedSize(m[2]!) > MAX_FILE_BYTES) return "file_too_large";
      out.push({ type: "image", mediaType: m[1]!, data: m[2]! });
    } else if (p.type === "file") {
      const f = (p.file ?? {}) as Record<string, unknown>;
      const m = DATA_URL.exec(String(f.file_data ?? ""));
      if (!m || m[1] !== "application/pdf") return "invalid_file";
      if (decodedSize(m[2]!) > MAX_FILE_BYTES) return "file_too_large";
      const name = typeof f.filename === "string" && /^[^\\/\0]{1,200}$/.test(f.filename) ? f.filename : "document.pdf";
      out.push({ type: "pdf", name, data: m[2]! });
    } else return "invalid_messages";
  }
  return out.length ? out : "invalid_messages";
}

function toolCallsOf(raw: unknown): ToolCall[] | string {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > MAX_TOOLS) return "invalid_tool_calls";
  const out: ToolCall[] = [];
  for (const c of raw) {
    const x = (c ?? {}) as Record<string, unknown>;
    const f = (x.function ?? {}) as Record<string, unknown>;
    if (typeof x.id !== "string" || !CALL_ID.test(x.id) || typeof f.name !== "string" || !TOOL_NAME.test(f.name)) return "invalid_tool_calls";
    const args = typeof f.arguments === "string" ? f.arguments : "{}";
    out.push({ id: x.id, name: f.name, arguments: args });
  }
  return out;
}

// The reasoning items an assistant message carries back (the gateway's own field, orqestra_reasoning). Only kept for
// a Responses model; any other model ignores them.
function reasoningOf(raw: unknown): ReasoningItem[] | string {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > MAX_REASONING_ITEMS) return "invalid_reasoning";
  const out: ReasoningItem[] = [];
  for (const r of raw) {
    const x = (r ?? {}) as Record<string, unknown>;
    if (x.type !== "reasoning" || typeof x.encrypted_content !== "string" || !x.encrypted_content || !ENCRYPTED.test(x.encrypted_content)) return "invalid_reasoning";
    if (x.id !== undefined && x.id !== null && (typeof x.id !== "string" || !REASONING_ID.test(x.id))) return "invalid_reasoning";
    out.push({ id: typeof x.id === "string" ? x.id : null, encrypted: x.encrypted_content });
  }
  return out;
}

function toolsOf(raw: unknown): ToolSpec[] | string {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > MAX_TOOLS) return "invalid_tools";
  const out: ToolSpec[] = [];
  for (const t of raw) {
    const x = (t ?? {}) as Record<string, unknown>;
    const f = (x.function ?? {}) as Record<string, unknown>;
    if (x.type !== "function" || typeof f.name !== "string" || !TOOL_NAME.test(f.name)) return "invalid_tools";
    const parameters = f.parameters && typeof f.parameters === "object" && !Array.isArray(f.parameters) ? (f.parameters as Record<string, unknown>) : { type: "object", properties: {} };
    out.push({ name: f.name, description: typeof f.description === "string" ? f.description.slice(0, 4000) : "", parameters });
  }
  if (new Set(out.map((t) => t.name)).size !== out.length) return "invalid_tools";
  return out;
}

function toolChoiceOf(raw: unknown, tools: ToolSpec[]): ToolChoice | string {
  if (raw === undefined || raw === null || raw === "auto") return "auto";
  if (raw === "none" || raw === "required") return raw;
  const name = ((raw as Record<string, unknown>)?.function as Record<string, unknown> | undefined)?.name;
  if (typeof name === "string" && tools.some((t) => t.name === name)) return { name };
  return "invalid_tool_choice";
}

export function parseRequest(body: unknown, config: GatewayConfig): GatewayRequest | { error: string } {
  const v = (body ?? {}) as Record<string, unknown>;
  if (typeof v.model !== "string" || !MODEL.test(v.model)) return { error: "invalid_model" };
  const rate = config.rates[v.model];
  if (!rate) return { error: "model_not_offered" };
  if (!Array.isArray(v.messages) || !v.messages.length || v.messages.length > MAX_MESSAGES) return { error: "invalid_messages" };
  const messages: ChatMessage[] = [];
  const system: string[] = typeof v.system === "string" && v.system ? [v.system] : [];
  let size = system.join("").length;
  let files = 0;
  let reasoningBytes = 0;
  let reasoningItems = 0;
  for (const m of v.messages) {
    const x = (m ?? {}) as Record<string, unknown>;
    if (x.role === "system" || x.role === "developer") {
      if (typeof x.content !== "string" || !x.content) return { error: "invalid_messages" };
      system.push(x.content);
      size += x.content.length;
    } else if (x.role === "user") {
      const parts = userParts(x.content);
      if (typeof parts === "string") return { error: parts };
      for (const p of parts) {
        if (p.type === "text") size += p.text.length;
        else files++;
      }
      messages.push({ role: "user", content: parts });
    } else if (x.role === "assistant") {
      const calls = toolCallsOf(x.tool_calls);
      if (typeof calls === "string") return { error: calls };
      const text = typeof x.content === "string" ? x.content : "";
      const carried = reasoningOf(x.orqestra_reasoning);
      if (typeof carried === "string") return { error: carried };
      // Handed back only where the AI company reads it: OpenAI's Responses API, and Anthropic's always-thinking models.
      const reasoning = rate.api === "responses" || rate.adaptive ? carried : [];
      if (!text && !calls.length && !reasoning.length) return { error: "invalid_messages" };
      size += text.length + calls.reduce((n, c) => n + c.arguments.length, 0);
      reasoningItems += reasoning.length;
      reasoningBytes += reasoning.reduce((n, r) => n + r.encrypted.length, 0);
      messages.push({ role: "assistant", content: text, toolCalls: calls, reasoning });
    } else if (x.role === "tool") {
      if (typeof x.tool_call_id !== "string" || !CALL_ID.test(x.tool_call_id) || typeof x.content !== "string") return { error: "invalid_messages" };
      size += x.content.length;
      messages.push({ role: "tool", toolCallId: x.tool_call_id, content: x.content });
    } else return { error: "invalid_messages" };
  }
  const end = messages[messages.length - 1];
  if (!end || end.role === "assistant") return { error: "invalid_messages" };
  if (size > MAX_TEXT) return { error: "too_long" };
  if (reasoningItems > MAX_REASONING_ITEMS || reasoningBytes > MAX_REASONING_BYTES) return { error: "too_long" };
  if (files > MAX_FILES) return { error: "too_many_files" };
  const hasImage = messages.some((m) => m.role === "user" && m.content.some((p) => p.type === "image"));
  const hasPdf = messages.some((m) => m.role === "user" && m.content.some((p) => p.type === "pdf"));
  if (hasImage && !rate.vision) return { error: "model_cannot_see" };
  if (hasPdf && !rate.pdf) return { error: "model_cannot_read_pdf" };
  const tools = toolsOf(v.tools);
  if (typeof tools === "string") return { error: tools };
  const usesTools = tools.length > 0 || messages.some((m) => m.role === "tool" || (m.role === "assistant" && m.toolCalls.length > 0));
  if (usesTools && !rate.tools) return { error: "model_without_tools" };
  const toolChoice = toolChoiceOf(v.tool_choice, tools);
  if (typeof toolChoice === "string" && toolChoice.startsWith("invalid")) return { error: toolChoice };
  // Anthropic refuses a forced tool call (any, or one named tool) on its always-thinking models: said before paying.
  if (rate.adaptive && toolChoice !== "auto" && toolChoice !== "none") return { error: "model_cannot_force_tool" };
  const asked = v.max_completion_tokens ?? v.max_tokens ?? config.maxOutputTokens;
  if (typeof asked !== "number" || !Number.isInteger(asked) || asked < 1) return { error: "invalid_max_tokens" };
  const effort = v.reasoning_effort;
  const reasoning = rate.reasoning && rate.efforts.includes(effort as Effort) ? (effort as Effort) : null;
  const meta = (v.metadata ?? {}) as Record<string, unknown>;
  // The customer's data rules: "no_retention" forbids a model whose AI company must keep the requests (see Rate).
  if (meta.data_policy === "no_retention" && rate.retentionDays) return { error: "model_not_allowed_by_data_policy" };
  const project = typeof v.project_id === "string" ? v.project_id : typeof meta.project_id === "string" ? meta.project_id : null;
  const agent = typeof meta.agent === "string" && AGENT.test(meta.agent) ? meta.agent : null;
  const task = typeof meta.task === "string" && TASK.test(meta.task) ? meta.task : null;
  const runId = typeof meta.run_id === "string" && RUN_ID.test(meta.run_id) ? meta.run_id.toLowerCase() : null;
  const cap = meta.run_budget_micros;
  const runCapMicros = runId && typeof cap === "number" && Number.isInteger(cap) && cap >= 1 && cap <= 1_000_000_000 ? cap : null;
  return {
    model: v.model, system: system.length ? system.join("\n\n") : null, messages, tools, toolChoice: toolChoice as ToolChoice, reasoning,
    maxTokens: Math.min(asked, rate.reasoning ? Math.max(config.maxOutputTokens, config.maxReasoningOutputTokens ?? 0) : config.maxOutputTokens), stream: v.stream === true, projectId: project && PROJECT.test(project) ? project : null, agent, task,
    runId: runCapMicros !== null ? runId : null, runCapMicros,
  };
}

// What tokens cost Orqestra, in micro-dollars (USD per million tokens times tokens), rounded up to the next one.
// The prices for a request with this much input (cached or not, in tokens).
export function pricesFor(rate: Rate, inputTokens: number): Prices {
  return rate.long && inputTokens > rate.long.above ? rate.long : rate;
}

export function providerMicros(rate: Rate, u: Usage): number {
  const p = pricesFor(rate, u.input + u.cacheRead + u.cacheWrite);
  return Math.max(0, Math.ceil(u.input * p.input + u.cacheRead * p.cacheRead + u.cacheWrite * p.cacheWrite + u.output * p.output - 1e-9));
}

export const chargeFor = (config: GatewayConfig, providerCost: number) => Math.max(0, Math.ceil(providerCost * config.markup - 1e-9));

const bytes = (s: string) => new TextEncoder().encode(s).length;

function pdfPages(b64: string): number {
  // Page objects in the file; a PDF that hides them in compressed streams still counts at least by its size below.
  let text: string;
  try {
    text = atob(b64);
  } catch {
    return 1;
  }
  return Math.max(1, (text.match(/\/Type\s*\/Page(?!s)/g) ?? []).length);
}

// The most the input can count as: every UTF-8 byte of text as a token (a token is never less than a byte), a few
// tokens per message for the format, the tool definitions and the AI company's own tool instructions, the most a picture can count as, and for a PDF the most
// per page or its size, whichever is more.
export function inputBound(req: GatewayRequest): number {
  let n = bytes(req.system ?? "") + 32 + bytes(JSON.stringify(req.tools)) + (req.tools.length ? TOOL_PROMPT_TOKENS : 0);
  for (const m of req.messages) {
    n += 8;
    if (m.role === "user") {
      for (const p of m.content) n += p.type === "text" ? bytes(p.text) : p.type === "image" ? IMAGE_TOKENS : Math.max(decodedSize(p.data), pdfPages(p.data) * PDF_PAGE_TOKENS);
    } else if (m.role === "assistant") {
      n += bytes(m.content) + m.toolCalls.reduce((t, c) => t + bytes(c.name) + bytes(c.arguments) + 16, 0);
      // Reasoning handed back counts as input; its encrypted form is never smaller than its tokens.
      n += m.reasoning.reduce((t, r) => t + r.encrypted.length, 0);
    }
    else n += bytes(m.content) + 16;
  }
  return n;
}

// The most a request can cost Orqestra: the input at its dearest price (a cache write) and the full answer.
// The bound is never less than the real input in tokens, so a request priced at the normal rate here can never turn
// out to be a long one.
export function maxProviderMicros(rate: Rate, req: GatewayRequest): number {
  const bound = inputBound(req);
  const p = pricesFor(rate, bound);
  return Math.max(0, Math.ceil(bound * Math.max(p.input, p.cacheWrite) + req.maxTokens * p.output - 1e-9));
}

// What the AI company sends while it answers, the same for all.
type Piece =
  | { text: string }
  | { reasoning: ReasoningItem }
  | { toolStart: { key: number; id: string; name: string } }
  | { toolArgs: { key: number; text: string } }
  | { usage: Partial<Usage> }
  | { stop: string }
  // code: the AI company's own error code (never the content), for the function log.
  | { error: string; code?: string };

// The AI company's error code from an error event, cut to a short, safe word.
function codeOf(raw: unknown): string | undefined {
  const e = (raw ?? {}) as Record<string, unknown>;
  const code = typeof e.code === "string" ? e.code : typeof e.type === "string" ? e.type : null;
  return code ? code.replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 60) : undefined;
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : 0);

async function* lines(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let rest = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      rest += decoder.decode(value, { stream: true });
      const parts = rest.split(/\r?\n/);
      rest = parts.pop() ?? "";
      for (const line of parts) if (line.startsWith("data:")) yield line.slice(5).trim();
    }
    if (rest.startsWith("data:")) yield rest.slice(5).trim();
  } finally {
    reader.releaseLock();
  }
}

// Anthropic's stop reasons in OpenAI's words.
const STOPS: Record<string, string> = { end_turn: "stop", stop_sequence: "stop", max_tokens: "length", tool_use: "tool_calls", refusal: "content_filter", pause_turn: "stop" };

// The Responses API's usage: input_tokens counts cached tokens and tokens written to the cache too; output_tokens
// counts the reasoning tokens, which are billed as output.
function responsesUsage(raw: unknown): Partial<Usage> {
  const u = (raw ?? {}) as Record<string, unknown>;
  const details = (u.input_tokens_details ?? {}) as Record<string, unknown>;
  const cached = num(details.cached_tokens);
  const written = Math.min(num(details.cache_write_tokens), Math.max(0, num(u.input_tokens) - cached));
  return { input: Math.max(0, num(u.input_tokens) - cached - written), cacheRead: cached, cacheWrite: written, output: num(u.output_tokens) };
}

// Why a Responses answer stopped early, in Chat Completions' words.
const INCOMPLETE: Record<string, string> = { max_output_tokens: "length", content_filter: "content_filter" };

export type Wire = Provider | "responses";
export const wireOf = (rate: Rate): Wire => (rate.provider === "openai" && rate.api === "responses" ? "responses" : rate.provider);

// An always-thinking Anthropic answer, kept whole for the app to hand back: its content blocks in order (thinking,
// redacted thinking, text and tool calls), exactly as they came. Anthropic needs them back unchanged between tool
// calls; the text and tool calls the app sees are not enough to rebuild them (thinking can sit between them).
const CARRIED_CONTENT = "anthropic-content:";
const MAX_CARRIED_BLOCKS = 200;

export function carriedContent(blocks: Block[]): ReasoningItem | null {
  const kept = blocks.filter(Boolean);
  if (!kept.some((b) => b.type === "thinking" || b.type === "redacted_thinking")) return null;
  const json = JSON.stringify(kept);
  const bytes = new TextEncoder().encode(json);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { id: null, encrypted: CARRIED_CONTENT + btoa(binary) };
}

// The blocks back from what the app handed back, only of the four kinds and fields the gateway made (anything else
// would let a request slip past the gateway's own checks, a picture or a link say). null: not one of these.
export function contentOfCarried(r: ReasoningItem): Block[] | null {
  if (!r.encrypted.startsWith(CARRIED_CONTENT)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(r.encrypted.slice(CARRIED_CONTENT.length)), (c) => c.charCodeAt(0))));
  } catch {
    return null;
  }
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_CARRIED_BLOCKS) return null;
  const out: Block[] = [];
  for (const b of raw as Record<string, unknown>[]) {
    if (b?.type === "thinking" && typeof b.thinking === "string" && typeof b.signature === "string") out.push({ type: "thinking", thinking: b.thinking, signature: b.signature });
    else if (b?.type === "redacted_thinking" && typeof b.data === "string") out.push({ type: "redacted_thinking", data: b.data });
    else if (b?.type === "text" && typeof b.text === "string") out.push({ type: "text", text: b.text });
    else if (b?.type === "tool_use" && typeof b.id === "string" && CALL_ID.test(b.id) && typeof b.name === "string" && TOOL_NAME.test(b.name) && b.input && typeof b.input === "object" && !Array.isArray(b.input)) out.push({ type: "tool_use", id: b.id, name: b.name, input: b.input });
    else return null;
  }
  return out;
}

export async function* providerPieces(wire: Wire, body: ReadableStream<Uint8Array>, opts: { keepThinking?: boolean } = {}): AsyncGenerator<Piece> {
  // Anthropic: the answer's content blocks by index, kept when its thinking must go back (see carriedContent).
  const blocks: Block[] = [];
  const toolJson = new Map<number, string>();
  // Responses: function calls by output index, and whether the answer called any.
  let called = false;
  // The end of the text so far, to put back the space a number token loses (see below).
  let tail = "";
  for await (const data of lines(body)) {
    if (!data || data === "[DONE]") continue;
    const json = JSON.parse(data) as Record<string, unknown>;
    if (wire === "responses") {
      const type = json.type;
      if (type === "response.output_text.delta") {
        if (typeof json.delta === "string" && json.delta) yield { text: json.delta };
      } else if (type === "response.output_item.added") {
        const item = (json.item ?? {}) as Record<string, unknown>;
        if (item.type === "function_call" && typeof item.call_id === "string" && typeof item.name === "string") {
          called = true;
          yield { toolStart: { key: num(json.output_index), id: item.call_id, name: item.name } };
        }
      } else if (type === "response.function_call_arguments.delta") {
        if (typeof json.delta === "string" && json.delta) yield { toolArgs: { key: num(json.output_index), text: json.delta } };
      } else if (type === "response.output_item.done") {
        const item = (json.item ?? {}) as Record<string, unknown>;
        if (item.type === "reasoning" && typeof item.encrypted_content === "string" && item.encrypted_content && ENCRYPTED.test(item.encrypted_content)) {
          yield { reasoning: { id: typeof item.id === "string" && REASONING_ID.test(item.id) ? item.id : null, encrypted: item.encrypted_content } };
        }
      } else if (type === "response.completed" || type === "response.incomplete") {
        const response = (json.response ?? {}) as Record<string, unknown>;
        yield { usage: responsesUsage(response.usage) };
        const reason = String(((response.incomplete_details ?? {}) as Record<string, unknown>).reason ?? "");
        yield { stop: type === "response.completed" ? (called ? "tool_calls" : "stop") : (INCOMPLETE[reason] ?? "length") };
      } else if (type === "response.failed" || type === "error") {
        const response = (json.response ?? {}) as Record<string, unknown>;
        if (response.usage) yield { usage: responsesUsage(response.usage) };
        yield { error: "provider_error", code: codeOf(type === "error" ? json : response.error) };
      }
    } else if (wire === "cohere") {
      const delta = (json.delta ?? {}) as Record<string, unknown>;
      const message = (delta.message ?? {}) as Record<string, unknown>;
      const content = (message.content ?? {}) as Record<string, unknown>;
      // Thinking content is not returned to the client.
      if (json.type === "content-delta" && typeof content.text === "string" && content.text) yield { text: content.text };
      else if (json.type === "message-end") {
        const usage = (delta.usage ?? {}) as Record<string, unknown>;
        const tokens = (usage.tokens ?? usage.billed_units ?? {}) as Record<string, unknown>;
        if (typeof tokens.input_tokens === "number" && typeof tokens.output_tokens === "number") {
          yield { usage: { input: num(tokens.input_tokens), output: num(tokens.output_tokens), cacheRead: 0, cacheWrite: 0 } };
        }
        if (delta.finish_reason === "COMPLETE") yield { stop: "stop" };
        else if (delta.finish_reason === "MAX_TOKENS") yield { stop: "length" };
        else yield { error: "provider_error" };
      } else if (json.type === "error") yield { error: "provider_error" };
    } else if (wire === "google") {
      const candidate = (Array.isArray(json.candidates) ? json.candidates[0] : null) as Record<string, unknown> | null;
      const content = (candidate?.content ?? {}) as Record<string, unknown>;
      for (const part of (Array.isArray(content.parts) ? content.parts : []) as Record<string, unknown>[]) {
        // Never expose or store hidden reasoning or thought signatures.
        if (part.thought !== true && typeof part.text === "string" && part.text) yield { text: part.text };
      }
      const finish = candidate?.finishReason;
      if (typeof finish === "string" && finish !== "FINISH_REASON_UNSPECIFIED")
        yield { stop: finish === "STOP" ? "stop" : finish === "MAX_TOKENS" ? "length" : "content_filter" };
      if (json.usageMetadata) {
        const u = json.usageMetadata as Record<string, unknown>;
        if (typeof u.promptTokenCount === "number") {
          const prompt = num(u.promptTokenCount), cached = Math.min(prompt, num(u.cachedContentTokenCount));
          yield { usage: { input: prompt - cached, cacheRead: cached, cacheWrite: 0 } };
        }
        // Google bills thought tokens as output. The total is an additional guard against undercounting.
        if (typeof u.totalTokenCount === "number" && typeof u.promptTokenCount === "number") {
          yield { usage: { output: Math.max(num(u.candidatesTokenCount) + num(u.thoughtsTokenCount), num(u.totalTokenCount) - num(u.promptTokenCount), 0) } };
        }
      }
      if (json.error || (json.promptFeedback as Record<string, unknown> | undefined)?.blockReason) yield { error: "provider_error", code: codeOf(json.error) };
    } else if (wire === "anthropic") {
      if (json.type === "message_start") {
        const u = ((json.message as Record<string, unknown> | undefined)?.usage ?? {}) as Record<string, unknown>;
        yield { usage: { input: num(u.input_tokens), cacheRead: num(u.cache_read_input_tokens), cacheWrite: num(u.cache_creation_input_tokens) } };
      } else if (json.type === "content_block_start") {
        const b = (json.content_block ?? {}) as Record<string, unknown>;
        const at = num(json.index);
        if (opts.keepThinking && at < MAX_CARRIED_BLOCKS) {
          if (b.type === "thinking") blocks[at] = { type: "thinking", thinking: typeof b.thinking === "string" ? b.thinking : "", signature: typeof b.signature === "string" ? b.signature : "" };
          else if (b.type === "redacted_thinking" && typeof b.data === "string") blocks[at] = { type: "redacted_thinking", data: b.data };
          else if (b.type === "text") blocks[at] = { type: "text", text: typeof b.text === "string" ? b.text : "" };
          else if (b.type === "tool_use" && typeof b.id === "string" && typeof b.name === "string") blocks[at] = { type: "tool_use", id: b.id, name: b.name, input: {} };
        }
        if (b.type === "tool_use" && typeof b.id === "string" && typeof b.name === "string") yield { toolStart: { key: at, id: b.id, name: b.name } };
      } else if (json.type === "content_block_delta") {
        const d = (json.delta ?? {}) as Record<string, unknown>;
        const at = num(json.index);
        const kept = opts.keepThinking ? blocks[at] : undefined;
        if (d.type === "text_delta" && typeof d.text === "string" && d.text) {
          if (kept?.type === "text") kept.text = String(kept.text) + d.text;
          yield { text: d.text };
        } else if (d.type === "input_json_delta" && typeof d.partial_json === "string" && d.partial_json) {
          if (kept) toolJson.set(at, (toolJson.get(at) ?? "") + d.partial_json);
          yield { toolArgs: { key: at, text: d.partial_json } };
        } else if (d.type === "thinking_delta" && typeof d.thinking === "string" && kept?.type === "thinking") kept.thinking = String(kept.thinking) + d.thinking;
        else if (d.type === "signature_delta" && typeof d.signature === "string" && kept?.type === "thinking") kept.signature = String(kept.signature) + d.signature;
      } else if (json.type === "message_delta") {
        const u = (json.usage ?? {}) as Record<string, unknown>;
        if (typeof u.output_tokens === "number") yield { usage: { output: num(u.output_tokens) } };
        if (opts.keepThinking) {
          for (const [at, text] of toolJson) {
            const b = blocks[at];
            if (b?.type !== "tool_use") continue;
            try {
              const input = JSON.parse(text || "{}");
              b.input = input && typeof input === "object" && !Array.isArray(input) ? input : {};
            } catch { /* left as {}: the app's own copy of the arguments says the same */ }
          }
          const carried = carriedContent(blocks);
          if (carried) yield { reasoning: carried };
        }
        const stop = (json.delta as Record<string, unknown> | undefined)?.stop_reason;
        if (typeof stop === "string") yield { stop: STOPS[stop] ?? "stop" };
      } else if (json.type === "error") yield { error: "provider_error", code: codeOf(json.error) };
    } else {
      const choice = (Array.isArray(json.choices) ? json.choices[0] : null) as Record<string, unknown> | null;
      const delta = (choice?.delta ?? {}) as Record<string, unknown>;
      // Cloudflare Workers AI can send a token that is only a number (" 10") as a JSON number, without its space.
      // Dropping it lost digits ("10 000 kronor" became "000 kronor"), so it is kept, with the space after a word.
      const piece = typeof delta.content === "string" ? delta.content
        : typeof delta.content === "number" && Number.isFinite(delta.content) ? `${/[\p{L}.,:;!?)]$/u.test(tail) ? " " : ""}${delta.content}` : "";
      if (piece) { tail = piece.slice(-1); yield { text: piece }; }
      for (const c of (Array.isArray(delta.tool_calls) ? delta.tool_calls : []) as Record<string, unknown>[]) {
        const f = (c.function ?? {}) as Record<string, unknown>;
        const key = num(c.index);
        if (typeof c.id === "string" && typeof f.name === "string") yield { toolStart: { key, id: c.id, name: f.name } };
        if (typeof f.arguments === "string" && f.arguments) yield { toolArgs: { key, text: f.arguments } };
      }
      if (typeof choice?.finish_reason === "string") yield { stop: choice.finish_reason };
      if (json.usage) {
        const u = json.usage as Record<string, unknown>;
        const details = (u.prompt_tokens_details ?? {}) as Record<string, unknown>;
        const cached = Math.min(num(u.prompt_tokens), num(wire === "deepseek" ? u.prompt_cache_hit_tokens ?? details.cached_tokens : details.cached_tokens));
        // GPT-5.6 and later bill tokens written to the cache at the cache-write price (prompt_tokens counts them too).
        const written = Math.min(num(details.cache_write_tokens), Math.max(0, num(u.prompt_tokens) - cached));
        if ((wire !== "deepseek" && wire !== "openrouter" && wire !== "xai" && wire !== "groq" && wire !== "cloudflare" && wire !== "kimi") || (typeof u.prompt_tokens === "number" && typeof u.completion_tokens === "number")) {
          // DeepSeek completion_tokens includes reasoning tokens. Never forward reasoning_content to the UI.
          yield { usage: { input: Math.max(0, num(u.prompt_tokens) - cached - written), cacheRead: cached, cacheWrite: written, output: (wire === "xai" || wire === "kimi") ? Math.max(num(u.completion_tokens), num(u.total_tokens) - num(u.prompt_tokens)) : num(u.completion_tokens) } };
        }
      }
      if (json.error) yield { error: "provider_error", code: codeOf(json.error) };
    }
  }
}

// ---- Requests to the AI companies ----------------------------------------------------------------------------

type Block = Record<string, unknown>;

// The conversation for Anthropic's Messages API: tool results go in a user turn, and turns of the same role are joined
// (Anthropic needs user and assistant turns in turn).
export function anthropicMessages(messages: ChatMessage[]): { role: "user" | "assistant"; content: Block[] }[] {
  const out: { role: "user" | "assistant"; content: Block[] }[] = [];
  const push = (role: "user" | "assistant", blocks: Block[]) => {
    if (!blocks.length) return;
    const prev = out[out.length - 1];
    if (prev && prev.role === role) prev.content.push(...blocks);
    else out.push({ role, content: blocks });
  };
  for (const m of messages) {
    if (m.role === "user") {
      push("user", m.content.map((p) => (p.type === "text" ? { type: "text", text: p.text } : p.type === "image" ? { type: "image", source: { type: "base64", media_type: p.mediaType, data: p.data } } : { type: "document", source: { type: "base64", media_type: "application/pdf", data: p.data }, title: p.name })));
    } else if (m.role === "assistant") {
      // The answer exactly as Anthropic sent it, when the app handed it back and it holds the same tool calls.
      const whole = m.reasoning.map(contentOfCarried).find((c) => c !== null) ?? null;
      const ids = (whole ?? []).filter((b) => b.type === "tool_use").map((b) => b.id);
      if (whole && ids.length === m.toolCalls.length && ids.every((id, i) => id === m.toolCalls[i]!.id)) {
        push("assistant", whole);
        continue;
      }
      const blocks: Block[] = m.content ? [{ type: "text", text: m.content }] : [];
      for (const c of m.toolCalls) {
        let input: unknown;
        try {
          input = JSON.parse(c.arguments || "{}");
        } catch {
          input = {};
        }
        blocks.push({ type: "tool_use", id: c.id, name: c.name, input: input && typeof input === "object" && !Array.isArray(input) ? input : {} });
      }
      push("assistant", blocks);
    } else push("user", [{ type: "tool_result", tool_use_id: m.toolCallId, content: m.content || "(no output)" }]);
  }
  return out;
}

function openaiMessages(req: GatewayRequest): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = req.system ? [{ role: "system", content: req.system }] : [];
  for (const m of req.messages) {
    if (m.role === "user") {
      const plain = m.content.every((p) => p.type === "text");
      out.push({ role: "user", content: plain ? m.content.map((p) => (p as { text: string }).text).join("\n\n") : m.content.map((p) => (p.type === "text" ? { type: "text", text: p.text } : p.type === "image" ? { type: "image_url", image_url: { url: `data:${p.mediaType};base64,${p.data}` } } : { type: "file", file: { filename: p.name, file_data: `data:application/pdf;base64,${p.data}` } })) });
    } else if (m.role === "assistant") {
      out.push({ role: "assistant", content: m.content || null, ...(m.toolCalls.length ? { tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.arguments } })) } : {}) });
    } else out.push({ role: "tool", tool_call_id: m.toolCallId, content: m.content });
  }
  return out;
}

// The conversation as Responses API input items: the system text goes in `instructions`; an assistant message gives
// its reasoning items first (as OpenAI returned them), then its text, then its function calls; a tool result is a
// function_call_output.
export function responsesInput(messages: ChatMessage[]): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const m of messages) {
    if (m.role === "user") {
      out.push({ role: "user", content: m.content.map((p) => (p.type === "text" ? { type: "input_text", text: p.text } : p.type === "image" ? { type: "input_image", image_url: `data:${p.mediaType};base64,${p.data}` } : { type: "input_file", filename: p.name, file_data: `data:application/pdf;base64,${p.data}` })) });
    } else if (m.role === "assistant") {
      for (const r of m.reasoning) out.push({ type: "reasoning", ...(r.id ? { id: r.id } : {}), encrypted_content: r.encrypted, summary: [] });
      if (m.content) out.push({ role: "assistant", content: m.content });
      for (const c of m.toolCalls) out.push({ type: "function_call", call_id: c.id, name: c.name, arguments: c.arguments || "{}" });
    } else out.push({ type: "function_call_output", call_id: m.toolCallId, output: m.content || "(no output)" });
  }
  return out;
}

// extra.safetyId: a stable, one-way id for the person (never their account id), which OpenAI asks for so that
// misuse is traced to one user and not to Orqestra as a whole.
export function providerRequest(rate: Rate, key: string, req: GatewayRequest, extra: { safetyId?: string; cloudflareAccountId?: string } = {}): { url: string; headers: Record<string, string>; body: string } {
  if (rate.provider === "cohere") {
    return {
      url: "https://api.cohere.com/v2/chat",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({ model: req.model, messages: openaiMessages(req), max_tokens: Math.min(req.maxTokens, 2048), stream: true, thinking: { type: "disabled" } }),
    };
  }
  if (rate.provider === "kimi") {
    return {
      url: "https://api.moonshot.ai/v1/chat/completions",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({ model: req.model, messages: openaiMessages(req), max_tokens: req.maxTokens, stream: true, stream_options: { include_usage: true } }),
    };
  }
  if (rate.provider === "cloudflare") {
    const account = extra.cloudflareAccountId;
    if (!account || !/^[a-f0-9]{32}$/i.test(account)) throw new Error("Missing valid Cloudflare account ID.");
    return {
      url: `https://api.cloudflare.com/client/v4/accounts/${account}/ai/v1/chat/completions`,
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: CLOUDFLARE_MODELS[req.model], messages: openaiMessages(req), max_completion_tokens: Math.min(req.maxTokens, 2048),
        stream: true, stream_options: { include_usage: true }, store: false,
      }),
    };
  }
  if (rate.provider === "groq") {
    const model = req.model === "groq-gpt-oss-120b" ? "openai/gpt-oss-120b" : "openai/gpt-oss-20b";
    return {
      url: "https://api.groq.com/openai/v1/chat/completions",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model, messages: openaiMessages(req), max_completion_tokens: Math.min(req.maxTokens, 2048),
        stream: true, reasoning_effort: req.reasoning ?? "low", include_reasoning: false,
      }),
    };
  }
  if (rate.provider === "xai") {
    const choice = typeof req.toolChoice === "string" ? req.toolChoice : { type: "function", function: { name: req.toolChoice.name } };
    return {
      url: "https://api.x.ai/v1/chat/completions",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: req.model, max_tokens: req.maxTokens, stream: true, stream_options: { include_usage: true }, messages: openaiMessages(req),
        ...(req.reasoning ? { reasoning_effort: req.reasoning } : {}),
        ...(req.tools.length ? { tools: req.tools.map(t => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } })), tool_choice: choice } : {}),
      }),
    };
  }
  if (rate.provider === "openrouter") {
    // Use the upstream free-only router, not openrouter/auto. Never send attachments or tool definitions.
    // The local id avoids changing existing model-id constraints in billing and the desktop.
    return {
      url: "https://openrouter.ai/api/v1/chat/completions",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: "openrouter/free", messages: openaiMessages(req), max_tokens: req.maxTokens,
        stream: true, stream_options: { include_usage: true },
        provider: { data_collection: "deny", zdr: true, max_price: { prompt: 0, completion: 0 } },
      }),
    };
  }
  if (rate.provider === "deepseek") {
    // With tools, use non-thinking mode so no private reasoning needs to be persisted or replayed.
    const usesTools = req.tools.length > 0 || req.messages.some(m => m.role === "tool" || (m.role === "assistant" && m.toolCalls.length > 0));
    const effort = rate.reasoning ? (req.reasoning ?? "low") : "none";
    const thinking = !usesTools && effort !== "none";
    const choice = typeof req.toolChoice === "string" ? req.toolChoice : { type: "function", function: { name: req.toolChoice.name } };
    return {
      url: "https://api.deepseek.com/chat/completions",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: req.model, max_tokens: req.maxTokens, stream: true, stream_options: { include_usage: true }, messages: openaiMessages(req),
        thinking: { type: thinking ? "enabled" : "disabled" },
        ...(thinking ? { reasoning_effort: effort } : {}),
        ...(req.tools.length ? { tools: req.tools.map(t => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } })), tool_choice: choice } : {}),
      }),
    };
  }
  if (rate.provider === "google") {
    // Native GenerateContent supports inline PDF/image data and reports thought tokens explicitly.
    // Tools are intentionally not advertised until the signature round trip is supported.
    const contents = req.messages.flatMap(m => {
      if (m.role === "user") return [{ role: "user", parts: m.content.map(p => p.type === "text"
        ? { text: p.text } : { inlineData: { mimeType: p.type === "image" ? p.mediaType : "application/pdf", data: p.data } }) }];
      if (m.role === "assistant") return [{ role: "model", parts: [{ text: m.content }] }];
      return [];
    });
    const level = rate.reasoning ? (req.reasoning ?? (rate.efforts.includes("low") ? "low" : rate.efforts[0])) : null;
    return {
      url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(req.model)}:streamGenerateContent?alt=sse`,
      headers: { "content-type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({ contents, ...(req.system ? { systemInstruction: { parts: [{ text: req.system }] } } : {}),
        generationConfig: { candidateCount: 1, maxOutputTokens: req.maxTokens,
          ...(level ? { thinkingConfig: { thinkingLevel: level.toUpperCase(), includeThoughts: false } } : {}) },
      }),
    };
  }
  if (rate.provider === "anthropic") {
    const choice = req.toolChoice === "auto" ? { type: "auto" } : req.toolChoice === "none" ? { type: "none" } : req.toolChoice === "required" ? { type: "any" } : { type: "tool", name: req.toolChoice.name };
    return {
      url: "https://api.anthropic.com/v1/messages",
      // An always-thinking model: its thinking blocks are bound to the conversation they came from. If an earlier turn
      // was changed (the app shortened an old tool result, say), the blocks that no longer match are dropped and the
      // model thinks again, instead of the whole request failing with 400 (beta thinking-binding-controls).
      headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01", ...(rate.adaptive ? { "anthropic-beta": "thinking-binding-controls-2026-08-01" } : {}) },
      body: JSON.stringify({
        model: req.model, max_tokens: req.maxTokens, stream: true, ...(req.system ? { system: req.system } : {}), messages: anthropicMessages(req.messages),
        // Thinking is always on for these (no budget, no sampling parameters); the level is the effort, default high.
        ...(rate.adaptive ? { thinking: { type: "adaptive", block_binding: { prefix_mismatch_behavior: "drop_block" } }, ...(req.reasoning ? { output_config: { effort: req.reasoning } } : {}) } : {}),
        // Automatic prompt caching: an agent resends the same growing conversation each step, and a cached prefix is
        // read back at a tenth of the input price. Writes cost a quarter more, which the rate's cache_write covers.
        cache_control: { type: "ephemeral" },
        ...(req.tools.length ? { tools: req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })), tool_choice: choice } : {}),
      }),
    };
  }
  if (rate.api === "responses") {
    const effort = rate.effort ?? req.reasoning;
    return {
      url: "https://api.openai.com/v1/responses",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: req.model, max_output_tokens: req.maxTokens, stream: true,
        // Nothing is kept at OpenAI: the app sends the conversation each time, with the reasoning handed back.
        store: false, include: ["reasoning.encrypted_content"],
        ...(req.system ? { instructions: req.system } : {}),
        input: responsesInput(req.messages),
        ...(req.tools.length
          ? { tools: req.tools.map((t) => ({ type: "function", name: t.name, description: t.description, parameters: t.parameters, strict: false })), tool_choice: typeof req.toolChoice === "string" ? req.toolChoice : { type: "function", name: req.toolChoice.name } }
          : {}),
        ...(effort ? { reasoning: { effort } } : {}),
        // Requests of one run share a cache key, so OpenAI routes them to the same cache.
        ...(req.runId ? { prompt_cache_key: `run-${req.runId}` } : {}),
        ...(extra.safetyId ? { safety_identifier: extra.safetyId } : {}),
      }),
    };
  }
  const choice = typeof req.toolChoice === "string" ? req.toolChoice : { type: "function", function: { name: req.toolChoice.name } };
  return {
    url: "https://api.openai.com/v1/chat/completions",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model: req.model, max_completion_tokens: req.maxTokens, stream: true, stream_options: { include_usage: true }, messages: openaiMessages(req),
      ...(req.tools.length ? { tools: req.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } })), tool_choice: choice } : {}),
      ...(rate.effort ?? req.reasoning ? { reasoning_effort: rate.effort ?? req.reasoning } : {}),
    }),
  };
}

// What comes back to the app: a JSON reply, or a stream of OpenAI-format chunks.
export type Reply = { status: number; body: Record<string, unknown> } | { status: number; stream: ReadableStream<Uint8Array> };

const REFUSED: Record<string, { status: number; message: string }> = {
  no_credits: { status: 402, message: "Not enough Orqestra AI left this month." },
  budget: { status: 402, message: "Your own monthly AI budget is used up. Raise it in AI & Billing." },
  project_budget: { status: 402, message: "This project's shared AI budget is used up for this month. The team owner can raise it." },
  run_budget: { status: 402, message: "This run's budget is used up." },
  run_busy: { status: 429, message: "Other agents in this run are still waiting for answers; trying again shortly." },
  rate_limited: { status: 429, message: "Too many requests in a minute. Wait a moment." },
  too_many_open: { status: 429, message: "Too many requests at the same time for your plan." },
  unconfirmed: { status: 403, message: "Confirm your email address first." },
  service_cap: { status: 503, message: "Orqestra AI is temporarily unavailable because a service spending safeguard is active. Contact support." },
  free_cap: { status: 503, message: "Orqestra AI's free use is used up for this month. A paid plan still works." },
};
const BAD_REQUEST: Record<string, string> = {
  model_not_offered: "Orqestra AI does not offer this model.",
  model_cannot_see: "This model cannot read pictures. Choose another model.",
  model_cannot_read_pdf: "This model cannot read PDFs. Choose another model.",
  model_without_tools: "This model cannot use tools. Choose another model.",
  model_cannot_force_tool: "This model cannot be made to call a particular tool. Let it choose (tool_choice auto).",
  model_not_allowed_by_data_policy: "Your data rules do not allow this model: its AI company keeps requests for 30 days. Choose another model.",
  too_long: "The request is too long.",
  too_many_files: "Too many pictures or files in one request.",
  file_too_large: "A picture or file is too large.",
  invalid_image: "Pictures must be PNG, JPEG, GIF or WebP, sent inline.",
  invalid_file: "Files must be PDFs, sent inline.",
  invalid_reasoning: "The reasoning handed back could not be read.",
};
const error = (status: number, code: string, message: string): Reply => ({ status, body: { error: { message, type: "orqestra_error", code } } });

// Statuses with which the AI companies refuse a request before any work on it (a bad request, a refused key, an
// unknown model, too large, too many requests). They do not bill those; each is still recorded with its status so the
// invoice can confirm it. Any other error status (an overloaded or failing server, a timeout) may have cost something:
// it is settled as unknown, counted at most, and listed for follow-up.
const REJECTED = new Set([400, 401, 403, 404, 413, 422, 429]);

// ---- Why an AI company refused ---------------------------------------------------------------------------------

export type UpstreamFailure = "provider_no_balance" | "provider_config" | "provider_busy" | "provider_rejected" | "provider_error";
const COMPANY: Partial<Record<Provider, string>> = { anthropic: "Anthropic", openai: "OpenAI", google: "Google", deepseek: "DeepSeek", openrouter: "OpenRouter", xai: "xAI", groq: "Groq", cloudflare: "Cloudflare", kimi: "Moonshot (Kimi)", cohere: "Cohere" };
const UPSTREAM: Record<UpstreamFailure, { status: number; message: (company: string) => string }> = {
  provider_no_balance: { status: 503, message: (c) => `${c}'s account behind Orqestra AI is out of credit. This is not your Orqestra balance; choose another model or Auto. Nothing was charged.` },
  provider_config: { status: 503, message: (c) => `Orqestra AI's connection to ${c} is set up wrong (its key, model name or address). This is not your balance; choose another model or Auto. Nothing was charged.` },
  provider_busy: { status: 503, message: (c) => `${c} is overloaded or rate-limited right now. Try again in a moment, or choose another model or Auto. Nothing was charged.` },
  provider_rejected: { status: 502, message: (c) => `${c} refused this request as sent. Nothing was charged.` },
  provider_error: { status: 502, message: (c) => `${c} could not answer. Nothing was charged.` },
};

// The AI company's error type and code from a refused request's body (at most 4 KB read; only short codes are kept).
export async function readUpstreamError(body: ReadableStream<Uint8Array>): Promise<{ code?: string; type?: string; credit?: boolean }> {
  try {
    const reader = body.getReader();
    let text = "";
    while (text.length < 4096) { const { done, value } = await reader.read(); if (done) break; text += new TextDecoder().decode(value); }
    reader.cancel().catch(() => {});
    const json = JSON.parse(text.slice(0, 4096)) as Record<string, unknown>;
    const e = (Array.isArray(json) ? json[0] : json.error ?? json) as Record<string, unknown>;
    const word = (v: unknown) => (typeof v === "string" && v ? v.replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 60) : typeof v === "number" ? String(v) : undefined);
    const code = word(e?.code) ?? word(e?.type) ?? word(e?.status);
    const type = word(e?.type) ?? word(e?.status);
    // Anthropic reports an empty account as a 400 invalid_request_error; only its message says so. The message itself
    // is never kept or logged, only whether it says the account is out of credit.
    const message = typeof e?.message === "string" ? e.message : "";
    const credit = /credit balance|insufficient (?:funds|balance|credit)|out of credit|billing/i.test(message);
    return { ...(code ? { code } : {}), ...(type ? { type } : {}), ...(credit ? { credit } : {}) };
  } catch {
    return {};
  }
}

// Status alone is not enough: Moonshot answers 429 both when its account is out of credit
// (exceeded_current_quota_error) and when it is overloaded (engine_overloaded_error, rate_limit_reached_error).
export function upstreamFailure(status: number, e: { code?: string; type?: string; credit?: boolean }): UpstreamFailure {
  const words = `${e.code ?? ""} ${e.type ?? ""}`.toLowerCase();
  if (e.credit || /insufficient|quota|balance|credit|billing|payment|suspended|exceeded_current/.test(words) || status === 402) return "provider_no_balance";
  if (/auth|api_key|apikey|permission|forbidden|not_found|model_not|invalid_model|no_such_model|unknown_model|resource_not_found/.test(words) || [401, 403, 404, 410].includes(status)) return "provider_config";
  if (/overload|rate_limit|ratelimit|too_many|capacity|unavailable|timeout/.test(words) || [429, 503, 529].includes(status)) return "provider_busy";
  if (status === 400 || status === 413 || status === 422) return "provider_rejected";
  return "provider_error";
}

export interface Deps {
  config: GatewayConfig;
  db: Database;
  fetch: Fetch;
  signal?: AbortSignal;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  // A cloud run's own token (x-orqestra-run-token, see cloud_run_token): every request counts against that run, with
  // its budget as the hard cap and its project, whatever the request itself says.
  run?: CloudRun | null;
}

export interface CloudRun { id: string; capMicros: number; projectId: string | null }

// What gateway_run_token answered, or null when it is not a usable run.
export function cloudRunOf(v: unknown): (CloudRun & { userId: string }) | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  if (typeof o.user_id !== "string" || !uuid.test(o.user_id) || typeof o.run_id !== "string" || !uuid.test(o.run_id)) return null;
  if (typeof o.cap_micros !== "number" || !Number.isInteger(o.cap_micros) || o.cap_micros < 1) return null;
  const project = typeof o.project_id === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(o.project_id) ? o.project_id : null;
  return { userId: o.user_id, id: o.run_id, capMicros: o.cap_micros, projectId: project };
}

// A stable one-way id for a person, for OpenAI's safety_identifier: their account id is never sent.
export async function safetyIdOf(user: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`orqestra-safety:${user}`));
  return `orq-${[...new Uint8Array(digest)].slice(0, 16).map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

// A reasoning model thinks before it writes, and the stream shows none of that thinking. When the person stops such an
// answer, OpenAI bills the reasoning tokens made so far, which nothing reports: they are estimated from the time it
// ran, at this many tokens a second (generous, so a stopped answer is not charged less than it cost; never more than
// was held).
export const REASONING_TOKENS_PER_SECOND = 200;

// One request from a signed-in person (`user` is their verified id).
export async function handle(user: string, body: unknown, deps: Deps): Promise<Reply> {
  const { config, db } = deps;
  if (!config.enabled) return error(503, "not_enabled", "Orqestra AI is not switched on yet.");
  const parsed = parseRequest(body, config);
  if ("error" in parsed) return error(400, parsed.error, BAD_REQUEST[parsed.error] ?? "The request could not be read.");
  const req = deps.run ? { ...parsed, runId: deps.run.id, runCapMicros: deps.run.capMicros, projectId: deps.run.projectId } : parsed;
  const rate = config.rates[req.model]!;
  if (rate.provider === "cohere" && (!cohereAllowed(config, user) || req.projectId !== null)) return error(400, "model_not_offered", "This model is not offered for this account or project.");
  const key = config.keys[rate.provider];
  if (!key) return error(503, "not_enabled", "Orqestra AI is not switched on for this model yet.");
  const mostCost = maxProviderMicros(rate, req);
  const most = chargeFor(config, mostCost);
  const hold = await db.reserve(user, rate.provider, req.model, req.projectId, most, mostCost, req.agent, req.task,
    req.runId && req.runCapMicros !== null ? { id: req.runId, capMicros: req.runCapMicros } : null);
  if (!hold.ok || !hold.hold_id) {
    const r = REFUSED[hold.reason ?? "no_credits"] ?? REFUSED.no_credits!;
    return error(r.status, hold.reason ?? "no_credits", r.message);
  }
  const holdId = hold.hold_id;
  const none: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  // Settled once. Tried three times; if the database still cannot be reached, the hold is released after 15 minutes
  // as 'expired' and listed for follow-up (gateway_followup), never silently free.
  const settle = async (outcome: Outcome, usage: Usage, cost: number, info: SettleInfo = { estimated: false, status: null }): Promise<{ balance_micros?: number } | null> => {
    const charged = outcome === "ok" || outcome === "cancelled" ? Math.min(most, chargeFor(config, cost)) : 0;
    for (let i = 0; i < 3; i++) {
      try {
        return await db.settle(holdId, outcome, usage, cost, charged, info);
      } catch {
        await (deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(200 * 4 ** i);
      }
    }
    return null;
  };

  const abort = new AbortController();
  if (deps.signal?.aborted) abort.abort();
  else deps.signal?.addEventListener("abort", () => abort.abort(), { once: true });
  const wire = wireOf(rate);
  const call = providerRequest(rate, key, req, wire === "responses" ? { safetyId: await safetyIdOf(user) } : wire === "cloudflare" ? { cloudflareAccountId: config.cloudflareAccountId } : {});
  // The request may have been cancelled while reserving credit or preparing the provider request.
  // Release the reservation without contacting the provider or estimating any token usage.
  if (abort.signal.aborted) {
    await settle("cancelled", none, 0);
    return error(502, "provider_error", "The request was cancelled before it was sent. Nothing was charged.");
  }
  const now = deps.now ?? Date.now;
  const started = now();
  let res: Awaited<ReturnType<Fetch>>;
  try {
    res = await deps.fetch(call.url, { method: "POST", headers: call.headers, body: call.body, signal: abort.signal });
  } catch {
    // Sent, but nothing came back: the AI company may have started.
    await settle("unknown", none, 0);
    return error(502, "provider_unreachable", "The AI company could not be reached. Nothing was charged.");
  }
  if (!res.ok || !res.body) {
    const upstreamUnavailable = ((rate.provider === "deepseek" || rate.provider === "xai" || rate.provider === "kimi") && res.status === 402)
      || ((rate.provider === "openrouter" || rate.provider === "groq" || rate.provider === "cloudflare" || rate.provider === "cohere") && [402, 404, 410, 429, 503].includes(res.status));
    const rejected = !res.ok && (REJECTED.has(res.status) || upstreamUnavailable);
    await settle(rejected ? "failed" : "unknown", none, 0, { estimated: false, status: res.ok ? null : res.status });
    // Why the AI company refused, from its own error code (never the content), so "out of credit", "busy" and "set up
    // wrong" are told apart instead of all being called busy. Logged for the operator without the request.
    const upstream = res.body ? await readUpstreamError(res.body) : {};
    const kind = upstreamFailure(res.status, upstream);
    console.warn(JSON.stringify({ gateway: "upstream_refused", provider: rate.provider, model: req.model, status: res.status, code: upstream.code ?? null, kind }));
    return error(UPSTREAM[kind].status, kind, UPSTREAM[kind].message(COMPANY[rate.provider] ?? "The AI company"));
  }

  // Reads the answer; `on` gets each piece of text and each tool call as it comes. Returns how it ended.
  const usage: Usage = { ...none };
  const reported = { input: false, output: false };
  let text = "";
  let pieces = 0;
  let stop: string | null = null;
  const reasoning: ReasoningItem[] = [];
  // Tool calls by the provider's own key (Anthropic: the content block index), numbered from 0 for the app.
  const calls = new Map<number, { index: number; id: string; name: string; arguments: string }>();
  type On = { text(t: string): void; toolStart(index: number, id: string, name: string): void; toolArgs(index: number, t: string): void };
  const read = async (on: On): Promise<Outcome> => {
    try {
      for await (const p of providerPieces(wire, res.body!, { keepThinking: rate.adaptive })) {
        if ("text" in p) { text += p.text; pieces++; on.text(p.text); }
        else if ("reasoning" in p) reasoning.push(p.reasoning);
        else if ("toolStart" in p) {
          if (!calls.has(p.toolStart.key)) {
            const c = { index: calls.size, id: p.toolStart.id, name: p.toolStart.name, arguments: "" };
            calls.set(p.toolStart.key, c);
            on.toolStart(c.index, c.id, c.name);
          }
        } else if ("toolArgs" in p) {
          const c = calls.get(p.toolArgs.key);
          if (c) { c.arguments += p.toolArgs.text; pieces++; on.toolArgs(c.index, p.toolArgs.text); }
        } else if ("usage" in p) {
          for (const [k, v] of Object.entries(p.usage)) if (typeof v === "number") usage[k as keyof Usage] = v;
          if (p.usage.input !== undefined) reported.input = true;
          if (p.usage.output !== undefined) reported.output = true;
        } else if ("stop" in p) stop = p.stop;
        else {
          console.warn(JSON.stringify({ gateway: "provider_error", model: req.model, code: p.code ?? null }));
          return "unknown";
        }
      }
      if (stop === null) console.warn(JSON.stringify({ gateway: "no_stop", model: req.model }));
      // A completed Google stream without token totals cannot be billed as an ordinary finished answer.
      if ((wire === "google" || wire === "deepseek" || wire === "openrouter" || wire === "xai" || wire === "groq" || wire === "cloudflare" || wire === "kimi" || wire === "cohere") && (!reported.input || !reported.output)) return "unknown";
      return stop !== null ? "ok" : "unknown";
    } catch (e) {
      if (!abort.signal.aborted) console.warn(JSON.stringify({ gateway: "read_failed", model: req.model, error: e instanceof Error ? e.name : "unknown" }));
      return abort.signal.aborted ? "cancelled" : "unknown";
    }
  };
  // Token counts the AI company did not report (stopped by the person, or a stream that ended without them) are
  // estimated, a token per four bytes: the output from what came through (at least one token a piece), the input from
  // the request. The settle is then marked estimated.
  const costOf = (outcome: Outcome): { cost: number; estimated: boolean } => {
    if (outcome !== "ok" && outcome !== "cancelled") return { cost: 0, estimated: false };
    let estimated = outcome === "cancelled";
    const written = bytes(text) + [...calls.values()].reduce((n, c) => n + bytes(c.name) + bytes(c.arguments), 0);
    if (!reported.output || outcome === "cancelled") {
      // Stopped on a Responses model: hidden reasoning tokens, estimated from the time it ran.
      const thinking = (wire === "responses" || wire === "google" || wire === "deepseek" || wire === "xai" || wire === "kimi") && !reported.output ? Math.min(req.maxTokens, Math.ceil(((now() - started) / 1000) * REASONING_TOKENS_PER_SECOND)) : 0;
      const guess = Math.max(pieces, Math.ceil(written / 4), thinking);
      if (!reported.output || guess > usage.output) { usage.output = Math.max(usage.output, guess); estimated = true; }
    }
    if (!reported.input && usage.input + usage.cacheRead + usage.cacheWrite === 0) {
      usage.input = Math.ceil(inputBound(req) / 4);
      estimated = true;
    }
    return { cost: providerMicros(rate, usage), estimated };
  };
  const tokens = () => ({ prompt_tokens: usage.input + usage.cacheRead + usage.cacheWrite, completion_tokens: usage.output, prompt_tokens_details: { cached_tokens: usage.cacheRead } });
  const finish = async (outcome: Outcome) => {
    const { cost, estimated } = costOf(outcome);
    const settled = await settle(outcome, usage, cost, { estimated, status: null });
    return { charged_micros: outcome === "ok" || outcome === "cancelled" ? Math.min(most, chargeFor(config, cost)) : 0, ...(settled?.balance_micros !== undefined ? { balance_micros: settled.balance_micros } : {}), ...(estimated ? { estimated: true } : {}) };
  };
  const toolCalls = () => [...calls.values()].map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.arguments } }));
  // The reasoning items for the app to hand back with this answer (see ReasoningItem).
  const carried = () => reasoning.map((r) => ({ type: "reasoning", ...(r.id ? { id: r.id } : {}), encrypted_content: r.encrypted }));

  if (!req.stream) {
    const outcome = await read({ text: () => {}, toolStart: () => {}, toolArgs: () => {} });
    const orqestra = await finish(outcome);
    if (outcome !== "ok") return error(502, "provider_error", "The answer broke off. Nothing was charged.");
    return { status: 200, body: { object: "chat.completion", model: req.model, choices: [{ index: 0, message: { role: "assistant", content: text || null, ...(calls.size ? { tool_calls: toolCalls() } : {}), ...(reasoning.length ? { orqestra_reasoning: carried() } : {}) }, finish_reason: stop }], usage: tokens(), orqestra } };
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (json: unknown) => { try { controller.enqueue(encoder.encode(`data: ${JSON.stringify(json)}\n\n`)); } catch { /* the app went away */ } };
      const chunk = (delta: Record<string, unknown>, finish: string | null = null, extra: Record<string, unknown> = {}) => send({ object: "chat.completion.chunk", model: req.model, choices: [{ index: 0, delta, finish_reason: finish }], ...extra });
      const outcome = await read({
        text: (t) => chunk({ content: t }),
        toolStart: (index, id, name) => chunk({ tool_calls: [{ index, id, type: "function", function: { name, arguments: "" } }] }),
        toolArgs: (index, t) => chunk({ tool_calls: [{ index, function: { arguments: t } }] }),
      });
      const orqestra = await finish(outcome);
      if (outcome === "ok" && reasoning.length) chunk({ orqestra_reasoning: carried() });
      if (outcome === "ok") chunk({}, stop, { usage: tokens(), orqestra });
      else if (outcome === "unknown") send({ error: { message: "The answer broke off. Nothing was charged.", type: "orqestra_error", code: "provider_error" } });
      try { controller.enqueue(encoder.encode("data: [DONE]\n\n")); controller.close(); } catch { /* closed */ }
    },
    cancel() {
      abort.abort();
    },
  });
  return { status: 200, stream };
}
