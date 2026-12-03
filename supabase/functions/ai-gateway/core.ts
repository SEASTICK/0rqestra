// Orqestra AI gateway: the logic of the Edge Function (index.ts), without Deno, so it is unit-tested with a fake AI
// company and a fake database. A request is: who asks (from their Orqestra sign-in), which model, the messages.
// The gateway holds the most the request can cost (one hold per request, with its own id), sends it to the AI company
// with Orqestra's own key, and then settles that hold with what the AI company counted. Money is in micro-dollars
// (0.000001 USD), so a cheap request costs what it cost. Keys and prompts are never logged or stored; only token
// counts are.

export type Provider = "anthropic" | "openai";

// What a model costs Orqestra, in USD per million tokens, exactly as on the AI company's price list. Set in the secret
// GATEWAY_RATES; a model without a rate is refused.
export interface Rate {
  provider: Provider;
  input: number;
  output: number;
}

export interface GatewayConfig {
  enabled: boolean;
  rates: Record<string, Rate>;
  keys: Partial<Record<Provider, string>>;
  maxOutputTokens: number;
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
  projectId: string | null;
}

// ok: answered. failed: the AI company refused before answering (it bills nothing). unknown: the connection broke after
// the request was sent, so the AI company may have billed Orqestra; the person is not charged, and the request is
// recorded to compare with the AI company's invoice.
export type Outcome = "ok" | "failed" | "unknown";

export interface Database {
  reserve(user: string, micros: number): Promise<{ ok: boolean; reason?: string; hold_id?: string; balance_micros: number }>;
  settle(hold: string, micros: number, outcome: Outcome, provider: Provider, model: string, input: number, output: number, project: string | null): Promise<{ settled: boolean; balance_micros: number }>;
}

export type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

const MODEL = /^[A-Za-z0-9._:-]{1,80}$/;
const PROJECT = /^[A-Za-z0-9_-]{1,80}$/;
const MAX_TEXT = 400_000;
const MAX_MESSAGES = 200;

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
    if (typeof x.input !== "number" || typeof x.output !== "number" || !(x.input >= 0) || !(x.output >= 0)) continue;
    out[model] = { provider: x.provider, input: x.input, output: x.output };
  }
  return out;
}

export function configFrom(env: (name: string) => string | undefined): GatewayConfig {
  const max = Number(env("GATEWAY_MAX_OUTPUT_TOKENS") ?? 8000);
  return {
    enabled: env("GATEWAY_ENABLED") === "true",
    rates: parseRates(env("GATEWAY_RATES")),
    keys: { anthropic: env("ANTHROPIC_API_KEY") || undefined, openai: env("OPENAI_API_KEY") || undefined },
    maxOutputTokens: Number.isInteger(max) && max > 0 && max <= 64_000 ? max : 8000,
  };
}

export function parseRequest(body: unknown, config: GatewayConfig): GatewayRequest | { error: string } {
  const v = (body ?? {}) as Record<string, unknown>;
  if (typeof v.model !== "string" || !MODEL.test(v.model)) return { error: "invalid_model" };
  if (!config.rates[v.model]) return { error: "model_not_offered" };
  if (!Array.isArray(v.messages) || !v.messages.length || v.messages.length > MAX_MESSAGES) return { error: "invalid_messages" };
  const messages: ChatMessage[] = [];
  let size = 0;
  for (const m of v.messages) {
    const x = (m ?? {}) as Record<string, unknown>;
    if ((x.role !== "user" && x.role !== "assistant") || typeof x.content !== "string" || !x.content) return { error: "invalid_messages" };
    size += x.content.length;
    messages.push({ role: x.role, content: x.content });
  }
  if (messages[messages.length - 1]!.role !== "user") return { error: "invalid_messages" };
  const system = typeof v.system === "string" && v.system ? v.system : null;
  size += system?.length ?? 0;
  if (size > MAX_TEXT) return { error: "too_long" };
  const asked = v.max_tokens === undefined ? config.maxOutputTokens : v.max_tokens;
  if (typeof asked !== "number" || !Number.isInteger(asked) || asked < 1) return { error: "invalid_max_tokens" };
  const projectId = typeof v.project_id === "string" && PROJECT.test(v.project_id) ? v.project_id : null;
  return { model: v.model, system, messages, maxTokens: Math.min(asked, config.maxOutputTokens), projectId };
}

// What a number of tokens costs, in micro-dollars: USD per million tokens times tokens is micro-dollars. Rounded up to
// the next micro-dollar (0.000001 USD), never to a whole cent.
export function microsFor(rate: Rate, input: number, output: number): number {
  return Math.max(0, Math.ceil(input * rate.input + output * rate.output - 1e-9));
}

// The most a request can cost: every character as a token (more than any tokenizer counts) and the full answer.
export function maxMicros(rate: Rate, req: GatewayRequest): number {
  const chars = (req.system?.length ?? 0) + req.messages.reduce((n, m) => n + m.content.length, 0);
  return microsFor(rate, chars, req.maxTokens);
}

interface Answer {
  text: string;
  input: number;
  output: number;
  stop: string | null;
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : 0);

type Failure = { error: string; status: number; outcome: Exclude<Outcome, "ok"> };

export async function askProvider(fetch: Fetch, key: string, rate: Rate, req: GatewayRequest, signal?: AbortSignal): Promise<Answer | Failure> {
  const res = rate.provider === "anthropic"
    ? await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: req.model, max_tokens: req.maxTokens, ...(req.system ? { system: req.system } : {}), messages: req.messages }),
      ...(signal ? { signal } : {}),
    })
    : await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({ model: req.model, max_completion_tokens: req.maxTokens, messages: [...(req.system ? [{ role: "system", content: req.system }] : []), ...req.messages] }),
      ...(signal ? { signal } : {}),
    });
  // A refusal (an error status) is not billed by the AI company. An answer that cannot be read may have been.
  if (!res.ok) return { error: res.status === 429 ? "provider_busy" : "provider_error", status: res.status, outcome: "failed" };
  let data: Record<string, unknown>;
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    return { error: "provider_unreadable", status: res.status, outcome: "unknown" };
  }
  if (rate.provider === "anthropic") {
    const content = Array.isArray(data.content) ? data.content : [];
    const text = content.map((c) => ((c as { type?: string }).type === "text" ? String((c as { text?: unknown }).text ?? "") : "")).join("");
    const usage = (data.usage ?? {}) as Record<string, unknown>;
    return { text, input: num(usage.input_tokens) + num(usage.cache_creation_input_tokens) + num(usage.cache_read_input_tokens), output: num(usage.output_tokens), stop: typeof data.stop_reason === "string" ? data.stop_reason : null };
  }
  const choice = (Array.isArray(data.choices) ? data.choices[0] : null) as { message?: { content?: unknown }; finish_reason?: unknown } | null;
  const usage = (data.usage ?? {}) as Record<string, unknown>;
  return { text: typeof choice?.message?.content === "string" ? choice.message.content : "", input: num(usage.prompt_tokens), output: num(usage.completion_tokens), stop: typeof choice?.finish_reason === "string" ? choice.finish_reason : null };
}

export interface Reply {
  status: number;
  body: Record<string, unknown>;
}

// One request from a signed-in person (`user` is their verified id).
export async function handle(user: string, body: unknown, deps: { config: GatewayConfig; db: Database; fetch: Fetch; signal?: AbortSignal }): Promise<Reply> {
  const { config, db } = deps;
  if (!config.enabled) return { status: 503, body: { error: "not_enabled", message: "Orqestra AI is not switched on yet." } };
  const req = parseRequest(body, config);
  if ("error" in req) return { status: 400, body: { error: req.error } };
  const rate = config.rates[req.model]!;
  const key = config.keys[rate.provider];
  if (!key) return { status: 503, body: { error: "not_enabled", message: "Orqestra AI is not switched on for this model yet." } };
  const most = maxMicros(rate, req);
  const hold = await db.reserve(user, most);
  if (!hold.ok || !hold.hold_id) {
    return { status: 402, body: { error: hold.reason ?? "no_credits", balance_micros: hold.balance_micros, message: hold.reason === "budget" ? "Your monthly AI budget is used up." : "Not enough credits left this month." } };
  }
  const settle = (micros: number, outcome: Outcome, input: number, output: number) =>
    // If the database cannot be reached now, the hold is released by itself after 15 minutes (not charged).
    db.settle(hold.hold_id!, micros, outcome, rate.provider, req.model, input, output, req.projectId).catch(() => null);
  let answer: Answer | Failure;
  try {
    answer = await askProvider(deps.fetch, key, rate, req, deps.signal);
  } catch {
    // Sent, but no answer came back (network, timeout): the AI company may have billed Orqestra.
    answer = { error: "provider_unreachable", status: 0, outcome: "unknown" };
  }
  if ("error" in answer) {
    await settle(0, answer.outcome, 0, 0);
    return { status: 502, body: { error: answer.error } };
  }
  const cost = Math.min(most, microsFor(rate, answer.input, answer.output));
  const settled = await settle(cost, "ok", answer.input, answer.output);
  return { status: 200, body: { text: answer.text, stop: answer.stop, usage: { input_tokens: answer.input, output_tokens: answer.output }, cost_micros: cost, ...(settled ? { balance_micros: settled.balance_micros } : {}) } };
}
