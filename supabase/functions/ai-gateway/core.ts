// Orqestra AI gateway: the logic of the Edge Function (index.ts), without Deno, so it is unit-tested with a fake AI
// company and a fake database. A request is: who asks (from their Orqestra sign-in), which model, the messages.
// The gateway holds the most the request can cost, sends it to the AI company with Orqestra's own key, and then
// charges what the AI company counted. Keys and prompts are never logged or stored; only token counts are.

export type Provider = "anthropic" | "openai";

// What a model costs Orqestra, in credits per million tokens (1 credit = 0.01 USD). Set by Philip in the secret
// GATEWAY_RATES from the AI companies' price lists; a model without a rate is refused.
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

export interface Database {
  reserve(user: string, credits: number): Promise<{ ok: boolean; reason?: string; credits_left: number }>;
  settle(user: string, reserved: number, credits: number, provider: Provider, model: string, input: number, output: number, project: string | null): Promise<{ credits_left: number }>;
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

// Credits for a number of tokens, rounded up (a request that used anything costs at least one credit).
export function creditsFor(rate: Rate, input: number, output: number): number {
  const cost = (input * rate.input + output * rate.output) / 1_000_000;
  return input + output > 0 ? Math.max(1, Math.ceil(cost)) : 0;
}

// The most a request can cost: every character as a token (more than any tokenizer counts) and the full answer.
export function maxCredits(rate: Rate, req: GatewayRequest): number {
  const chars = (req.system?.length ?? 0) + req.messages.reduce((n, m) => n + m.content.length, 0);
  return creditsFor(rate, chars, req.maxTokens);
}

interface Answer {
  text: string;
  input: number;
  output: number;
  stop: string | null;
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : 0);

export async function askProvider(fetch: Fetch, key: string, rate: Rate, req: GatewayRequest, signal?: AbortSignal): Promise<Answer | { error: string; status: number }> {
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
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) return { error: res.status === 429 ? "provider_busy" : "provider_error", status: res.status };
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
  const hold = maxCredits(rate, req);
  const reserved = await db.reserve(user, hold);
  if (!reserved.ok) {
    return { status: 402, body: { error: reserved.reason ?? "no_credits", credits_left: reserved.credits_left, message: reserved.reason === "budget" ? "Your monthly AI budget is used up." : "Not enough credits left this month." } };
  }
  let answer: Answer | { error: string; status: number };
  try {
    answer = await askProvider(deps.fetch, key, rate, req, deps.signal);
  } catch {
    answer = { error: "provider_unreachable", status: 0 };
  }
  if ("error" in answer) {
    // Nothing was answered: the held credits go back.
    await db.settle(user, hold, 0, rate.provider, req.model, 0, 0, req.projectId);
    return { status: 502, body: { error: answer.error } };
  }
  const credits = Math.min(hold, creditsFor(rate, answer.input, answer.output));
  const settled = await db.settle(user, hold, credits, rate.provider, req.model, answer.input, answer.output, req.projectId);
  return { status: 200, body: { text: answer.text, stop: answer.stop, usage: { input_tokens: answer.input, output_tokens: answer.output }, credits, credits_left: settled.credits_left } };
}
