// Orqestra AI gateway: the logic of the Edge Function (index.ts), without Deno, so it is unit-tested with a fake AI
// company and a fake database. It speaks the OpenAI Chat Completions format (POST /chat/completions, GET /models), so
// the desktop app's API adapter talks to it like to any OpenAI-compatible server, streamed or not.
//
// One request: who asks (their verified Orqestra sign-in), which model, the messages. The gateway holds the most the
// request can cost (one hold per request, with its own id), streams it from the AI company with Orqestra's own key,
// and settles the hold with what the AI company counted. Money is in micro-dollars (0.000001 USD). What the AI company
// charges Orqestra (provider cost) and what the person is charged (provider cost times GATEWAY_MARKUP) are kept apart.
// Keys and prompts are never logged or stored; only token counts are.

export type Provider = "anthropic" | "openai";

// What a model costs Orqestra, in USD per million tokens, exactly as on the AI company's price list (GATEWAY_RATES).
// cache_read and cache_write are the prices of cached input; left out, Anthropic's published multipliers are used
// (reads 0.1 times, writes 1.25 times the input price) and for OpenAI the full input price (never less than the cost).
export interface Rate {
  provider: Provider;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface GatewayConfig {
  enabled: boolean;
  rates: Record<string, Rate>;
  keys: Partial<Record<Provider, string>>;
  maxOutputTokens: number;
  markup: number;
}

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface GatewayRequest {
  model: string;
  system: string | null;
  messages: ChatMessage[];
  maxTokens: number;
  stream: boolean;
  projectId: string | null;
}

// ok: answered. failed: the AI company refused before answering (it bills nothing). unknown: sent, but the answer
// broke off or could not be read, so the AI company may have billed Orqestra; free for the person, listed for
// follow-up. cancelled: the person stopped it while it was answering; charged for what was used, estimated.
export type Outcome = "ok" | "failed" | "unknown" | "cancelled";

export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface Database {
  reserve(user: string, provider: Provider, model: string, project: string | null, micros: number, providerMicros: number): Promise<{ ok: boolean; reason?: string; hold_id?: string; balance_micros?: number }>;
  settle(hold: string, outcome: Outcome, usage: Usage, providerCost: number, charged: number): Promise<{ settled: boolean; balance_micros?: number }>;
}

export type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; body: ReadableStream<Uint8Array> | null }>;

const MODEL = /^[A-Za-z0-9._:-]{1,80}$/;
const PROJECT = /^[A-Za-z0-9_-]{1,80}$/;
const MAX_TEXT = 400_000;
const MAX_MESSAGES = 200;

const round6 = (v: number) => Math.round(v * 1e6) / 1e6;
const price = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v < 10_000 ? v : null);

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
    if (!MODEL.test(model) || (x.provider !== "anthropic" && x.provider !== "openai")) continue;
    const input = price(x.input);
    const output = price(x.output);
    if (input === null || output === null) continue;
    const anthropic = x.provider === "anthropic";
    out[model] = {
      provider: x.provider,
      input,
      output,
      cacheRead: price(x.cache_read) ?? (anthropic ? round6(input * 0.1) : input),
      cacheWrite: price(x.cache_write) ?? (anthropic ? round6(input * 1.25) : input),
    };
  }
  return out;
}

export function configFrom(env: (name: string) => string | undefined): GatewayConfig {
  const max = Number(env("GATEWAY_MAX_OUTPUT_TOKENS") ?? 8000);
  const markup = Number(env("GATEWAY_MARKUP") ?? 1);
  return {
    enabled: env("GATEWAY_ENABLED") === "true",
    rates: parseRates(env("GATEWAY_RATES")),
    keys: { anthropic: env("ANTHROPIC_API_KEY") || undefined, openai: env("OPENAI_API_KEY") || undefined },
    maxOutputTokens: Number.isInteger(max) && max > 0 && max <= 64_000 ? max : 8000,
    markup: Number.isFinite(markup) && markup >= 1 && markup <= 10 ? markup : 1,
  };
}

// The models offered (GET /models), in the OpenAI format.
export function modelList(config: GatewayConfig): Record<string, unknown> {
  return { object: "list", data: config.enabled ? Object.entries(config.rates).filter(([, r]) => config.keys[r.provider]).map(([id, r]) => ({ id, object: "model", owned_by: r.provider })) : [] };
}

export function parseRequest(body: unknown, config: GatewayConfig): GatewayRequest | { error: string } {
  const v = (body ?? {}) as Record<string, unknown>;
  if (typeof v.model !== "string" || !MODEL.test(v.model)) return { error: "invalid_model" };
  if (!config.rates[v.model]) return { error: "model_not_offered" };
  if (!Array.isArray(v.messages) || !v.messages.length || v.messages.length > MAX_MESSAGES) return { error: "invalid_messages" };
  const messages: ChatMessage[] = [];
  const system: string[] = typeof v.system === "string" && v.system ? [v.system] : [];
  let size = system.join("").length;
  for (const m of v.messages) {
    const x = (m ?? {}) as Record<string, unknown>;
    if (typeof x.content !== "string" || !x.content) return { error: "invalid_messages" };
    size += x.content.length;
    if (x.role === "system" || x.role === "developer") system.push(x.content);
    else if (x.role === "user" || x.role === "assistant") messages.push({ role: x.role, content: x.content });
    else return { error: "invalid_messages" };
  }
  if (!messages.length || messages[messages.length - 1]!.role !== "user") return { error: "invalid_messages" };
  if (size > MAX_TEXT) return { error: "too_long" };
  const asked = v.max_completion_tokens ?? v.max_tokens ?? config.maxOutputTokens;
  if (typeof asked !== "number" || !Number.isInteger(asked) || asked < 1) return { error: "invalid_max_tokens" };
  const meta = (v.metadata ?? {}) as Record<string, unknown>;
  const project = typeof v.project_id === "string" ? v.project_id : typeof meta.project_id === "string" ? meta.project_id : null;
  return { model: v.model, system: system.length ? system.join("\n\n") : null, messages, maxTokens: Math.min(asked, config.maxOutputTokens), stream: v.stream === true, projectId: project && PROJECT.test(project) ? project : null };
}

// What tokens cost Orqestra, in micro-dollars (USD per million tokens times tokens), rounded up to the next one.
export function providerMicros(rate: Rate, u: Usage): number {
  return Math.max(0, Math.ceil(u.input * rate.input + u.cacheRead * rate.cacheRead + u.cacheWrite * rate.cacheWrite + u.output * rate.output - 1e-9));
}

export const chargeFor = (config: GatewayConfig, providerCost: number) => Math.ceil(providerCost * config.markup - 1e-9);

const bytes = (s: string) => new TextEncoder().encode(s).length;

// The most the input can count as: every UTF-8 byte as a token (a token is never less than a byte), plus a few
// tokens per message for the format.
export function inputBound(req: GatewayRequest): number {
  return bytes(req.system ?? "") + req.messages.reduce((n, m) => n + bytes(m.content) + 8, 0) + 32;
}

// The most a request can cost Orqestra: the input at its dearest price (a cache write) and the full answer.
export function maxProviderMicros(rate: Rate, req: GatewayRequest): number {
  return providerMicros({ ...rate, input: Math.max(rate.input, rate.cacheWrite) }, { input: inputBound(req), output: req.maxTokens, cacheRead: 0, cacheWrite: 0 });
}

// What the AI company sends while it answers, the same for both.
type Piece = { text: string } | { usage: Partial<Usage> } | { stop: string } | { error: string };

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

export async function* providerPieces(provider: Provider, body: ReadableStream<Uint8Array>): AsyncGenerator<Piece> {
  for await (const data of lines(body)) {
    if (!data || data === "[DONE]") continue;
    const json = JSON.parse(data) as Record<string, unknown>;
    if (provider === "anthropic") {
      if (json.type === "message_start") {
        const u = ((json.message as Record<string, unknown> | undefined)?.usage ?? {}) as Record<string, unknown>;
        yield { usage: { input: num(u.input_tokens), cacheRead: num(u.cache_read_input_tokens), cacheWrite: num(u.cache_creation_input_tokens), output: num(u.output_tokens) } };
      } else if (json.type === "content_block_delta") {
        const d = (json.delta ?? {}) as Record<string, unknown>;
        if (d.type === "text_delta" && typeof d.text === "string" && d.text) yield { text: d.text };
      } else if (json.type === "message_delta") {
        const u = (json.usage ?? {}) as Record<string, unknown>;
        yield { usage: { output: num(u.output_tokens) } };
        const stop = (json.delta as Record<string, unknown> | undefined)?.stop_reason;
        if (typeof stop === "string") yield { stop };
      } else if (json.type === "error") yield { error: "provider_error" };
    } else {
      const choice = (Array.isArray(json.choices) ? json.choices[0] : null) as Record<string, unknown> | null;
      const content = (choice?.delta as Record<string, unknown> | undefined)?.content;
      if (typeof content === "string" && content) yield { text: content };
      if (typeof choice?.finish_reason === "string") yield { stop: choice.finish_reason };
      if (json.usage) {
        const u = json.usage as Record<string, unknown>;
        const cached = num((u.prompt_tokens_details as Record<string, unknown> | undefined)?.cached_tokens);
        yield { usage: { input: Math.max(0, num(u.prompt_tokens) - cached), cacheRead: cached, cacheWrite: 0, output: num(u.completion_tokens) } };
      }
      if (json.error) yield { error: "provider_error" };
    }
  }
}

function providerRequest(rate: Rate, key: string, req: GatewayRequest): { url: string; headers: Record<string, string>; body: string } {
  if (rate.provider === "anthropic") {
    return {
      url: "https://api.anthropic.com/v1/messages",
      headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: req.model, max_tokens: req.maxTokens, stream: true, ...(req.system ? { system: req.system } : {}), messages: req.messages }),
    };
  }
  return {
    url: "https://api.openai.com/v1/chat/completions",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify({ model: req.model, max_completion_tokens: req.maxTokens, stream: true, stream_options: { include_usage: true }, messages: [...(req.system ? [{ role: "system", content: req.system }] : []), ...req.messages] }),
  };
}

// What comes back to the app: a JSON reply, or a stream of OpenAI-format chunks.
export type Reply = { status: number; body: Record<string, unknown> } | { status: number; stream: ReadableStream<Uint8Array> };

const REFUSED: Record<string, { status: number; message: string }> = {
  no_credits: { status: 402, message: "Not enough Orqestra AI left this month." },
  budget: { status: 402, message: "Your own monthly AI budget is used up. Raise it in AI & Billing." },
  rate_limited: { status: 429, message: "Too many requests in a minute. Wait a moment." },
  too_many_open: { status: 429, message: "Too many requests at the same time for your plan." },
  unconfirmed: { status: 403, message: "Confirm your email address first." },
  service_cap: { status: 503, message: "Orqestra AI has reached its limit for this month. It is not your plan; try again later." },
  free_cap: { status: 503, message: "Orqestra AI's free use is used up for this month. A paid plan still works." },
};
const error = (status: number, code: string, message: string): Reply => ({ status, body: { error: { message, type: "orqestra_error", code } } });

export interface Deps {
  config: GatewayConfig;
  db: Database;
  fetch: Fetch;
  signal?: AbortSignal;
  sleep?: (ms: number) => Promise<void>;
}

// One request from a signed-in person (`user` is their verified id).
export async function handle(user: string, body: unknown, deps: Deps): Promise<Reply> {
  const { config, db } = deps;
  if (!config.enabled) return error(503, "not_enabled", "Orqestra AI is not switched on yet.");
  const req = parseRequest(body, config);
  if ("error" in req) return error(400, req.error, req.error === "model_not_offered" ? "Orqestra AI does not offer this model." : "The request could not be read.");
  const rate = config.rates[req.model]!;
  const key = config.keys[rate.provider];
  if (!key) return error(503, "not_enabled", "Orqestra AI is not switched on for this model yet.");
  const mostCost = maxProviderMicros(rate, req);
  const most = chargeFor(config, mostCost);
  const hold = await db.reserve(user, rate.provider, req.model, req.projectId, most, mostCost);
  if (!hold.ok || !hold.hold_id) {
    const r = REFUSED[hold.reason ?? "no_credits"] ?? REFUSED.no_credits!;
    return error(r.status, hold.reason ?? "no_credits", r.message);
  }
  const holdId = hold.hold_id;
  // Settled once. Tried three times; if the database still cannot be reached, the hold is released after 15 minutes
  // as 'expired' and listed for follow-up (gateway_followup), never silently free.
  const settle = async (outcome: Outcome, usage: Usage, cost: number): Promise<{ balance_micros?: number } | null> => {
    const charged = outcome === "ok" || outcome === "cancelled" ? Math.min(most, chargeFor(config, cost)) : 0;
    for (let i = 0; i < 3; i++) {
      try {
        return await db.settle(holdId, outcome, usage, cost, charged);
      } catch {
        await (deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(200 * 4 ** i);
      }
    }
    return null;
  };
  const none: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

  const abort = new AbortController();
  deps.signal?.addEventListener("abort", () => abort.abort(), { once: true });
  const call = providerRequest(rate, key, req);
  let res: Awaited<ReturnType<Fetch>>;
  try {
    res = await deps.fetch(call.url, { method: "POST", headers: call.headers, body: call.body, signal: abort.signal });
  } catch {
    // Sent, but nothing came back: the AI company may have started.
    await settle("unknown", none, 0);
    return error(502, "provider_unreachable", "The AI company could not be reached. Nothing was charged.");
  }
  if (!res.ok || !res.body) {
    await settle(res.ok ? "unknown" : "failed", none, 0);
    return res.status === 429 ? error(503, "provider_busy", "The AI company is busy. Try again in a moment.") : error(502, "provider_error", "The AI company could not answer. Nothing was charged.");
  }

  // Reads the answer; `onText` gets each piece. Returns how it ended and what was used.
  const usage: Usage = { ...none };
  let text = "";
  let pieces = 0;
  let stop: string | null = null;
  const read = async (onText: (t: string) => void): Promise<Outcome> => {
    try {
      for await (const p of providerPieces(rate.provider, res.body!)) {
        if ("text" in p) { text += p.text; pieces++; onText(p.text); }
        else if ("usage" in p) for (const [k, v] of Object.entries(p.usage)) { if (typeof v === "number") usage[k as keyof Usage] = v; }
        else if ("stop" in p) stop = p.stop;
        else return "unknown";
      }
      return stop !== null ? "ok" : "unknown";
    } catch {
      return abort.signal.aborted ? "cancelled" : "unknown";
    }
  };
  // Stopped by the person: the AI company counted the input and what it wrote so far. What it did not report yet is
  // estimated, a token per four bytes: the output from what came through (at least one token a piece), the input
  // from the request (OpenAI reports usage only at the end).
  const costOf = (outcome: Outcome) => {
    if (outcome === "cancelled") {
      usage.output = Math.max(usage.output, pieces, Math.ceil(bytes(text) / 4));
      if (usage.input + usage.cacheRead + usage.cacheWrite === 0) usage.input = Math.ceil(inputBound(req) / 4);
    }
    return outcome === "ok" || outcome === "cancelled" ? providerMicros(rate, usage) : 0;
  };
  const tokens = () => ({ prompt_tokens: usage.input + usage.cacheRead + usage.cacheWrite, completion_tokens: usage.output, prompt_tokens_details: { cached_tokens: usage.cacheRead } });

  if (!req.stream) {
    const outcome = await read(() => {});
    const cost = Math.min(mostCost, costOf(outcome));
    const settled = await settle(outcome, usage, cost);
    if (outcome !== "ok") return error(502, "provider_error", "The answer broke off. Nothing was charged.");
    return { status: 200, body: { object: "chat.completion", model: req.model, choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: stop }], usage: tokens(), orqestra: { charged_micros: Math.min(most, chargeFor(config, cost)), ...(settled?.balance_micros !== undefined ? { balance_micros: settled.balance_micros } : {}) } } };
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (json: unknown) => { try { controller.enqueue(encoder.encode(`data: ${JSON.stringify(json)}\n\n`)); } catch { /* the app went away */ } };
      const outcome = await read((t) => send({ object: "chat.completion.chunk", model: req.model, choices: [{ index: 0, delta: { content: t }, finish_reason: null }] }));
      const cost = Math.min(mostCost, costOf(outcome));
      const settled = await settle(outcome, usage, cost);
      if (outcome === "ok") {
        send({ object: "chat.completion.chunk", model: req.model, choices: [{ index: 0, delta: {}, finish_reason: stop }], usage: tokens(), orqestra: { charged_micros: Math.min(most, chargeFor(config, cost)), ...(settled?.balance_micros !== undefined ? { balance_micros: settled.balance_micros } : {}) } });
      } else if (outcome === "unknown") {
        send({ error: { message: "The answer broke off. Nothing was charged.", type: "orqestra_error", code: "provider_error" } });
      }
      try { controller.enqueue(encoder.encode("data: [DONE]\n\n")); controller.close(); } catch { /* closed */ }
    },
    cancel() {
      abort.abort();
    },
  });
  return { status: 200, stream };
}
