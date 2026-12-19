import fs from "node:fs";
import { upstreamFamily } from "../quality-policy";
import { profileOf } from "../model-profiles";
import type { Attachment } from "../attachments";
import { cleanError, MODEL_ID, promptFor, usageOf, type FetchLike } from "../connections/openai-compatible";
import { openAIClient } from "../tool-engine/clients";
import { directWork } from "../tool-engine/direct";
import { approve } from "../tool-engine/approvals";
import { customerPlanId } from "./customer-plans";
import { ADVISOR_MAX_TOKENS, ADVISOR_TIMEOUT_MS, advisorMessages, advisorModel, parseAdvice } from "./complexity-advisor";
import type { ComplexityAdvice } from "../intelligent-routing";
import { EventQueue, isUpstreamFailure, type UpstreamFailure, type FailureCode, type ChatEvent, type ChatHandle, type ChatRequest, type ConnectionAdapters, type ConnectionId, type FailureReason, type ProviderAdapter, type ProviderStatus, type Usage } from "../providers/types";
import { systemFetch } from "../net/system-fetch";
import { withPermit, type WebResearch } from "../web-research";

// Orqestra AI in the customer app: AI paid from the person's Orqestra credits, through Orqestra's gateway (the Edge
// Function supabase/functions/ai-gateway, docs/orqestra-ai.md). The gateway speaks the OpenAI format; the key is the
// person's own Orqestra sign-in, fetched fresh for every request and never stored here.
//
// It shows up as one more connection (a fixed id), so the chat, the Manager's model choice, the team pool and
// automatic routing use it like any API connection. The models are the ones the gateway lists; until it is switched
// on (or the person is signed out) Orqestra AI is shown as not ready, with the reason, and never called.

export const ORQESTRA_AI_ID: ConnectionId = "conn_orqestraai";
export const ORQESTRA_AI_NAME = "Orqestra AI";

export interface Backend {
  url: string;
  publishableKey: string;
}

export interface OrqestraAIDeps {
  backend: () => Backend | null;
  token: () => Promise<string | null>;
  fetch?: FetchLike;
  now?: () => number;
  // How long a model list is kept before it is read again.
  refreshMs?: number;
}

export type AIState = "ready" | "no_backend" | "signed_out" | "not_enabled" | "unreachable" | "checking";

const PROBLEMS: Record<AIState, string> = {
  ready: "",
  no_backend: "Orqestra AI is not available in this build.",
  signed_out: "Sign in to Orqestra to use Orqestra AI.",
  not_enabled: "Orqestra AI is not switched on yet.",
  unreachable: "Orqestra AI could not be reached. Check your connection.",
  checking: "Checking Orqestra AI…",
};

// What the person sees when the gateway refuses, by its error code (supabase/functions/ai-gateway/core.ts).
const REFUSALS: Record<string, { reason: FailureReason; message: string }> = {
  no_credits: { reason: "usage_limit", message: "Your Orqestra AI for this month is used up. It fills up again next month." },
  // The gateway holds the most a request could cost before it starts: what is left of the budget may be enough for a
  // short question but not for a long one.
  budget: { reason: "usage_limit", message: "What is left of your own monthly AI budget is not enough for this request. Raise the budget in Alerts & Billing, or ask something shorter." },
  project_budget: { reason: "usage_limit", message: "This project's shared AI budget is used up for this month. The team owner can raise it." },
  rate_limited: { reason: "usage_limit", message: "Too many requests in a minute. Wait a moment and try again." },
  too_many_open: { reason: "usage_limit", message: "Too many requests at the same time for your plan. Wait for one to finish." },
  unconfirmed: { reason: "not_signed_in", message: "Confirm your email address to use Orqestra AI." },
  not_signed_in: { reason: "not_signed_in", message: "Sign in to Orqestra again to use Orqestra AI." },
  service_cap: { reason: "usage_limit", message: "Orqestra AI is temporarily unavailable because a service spending safeguard is active. Contact support." },
  free_cap: { reason: "usage_limit", message: "Free Orqestra AI is used up for this month. A paid plan still works." },
  not_enabled: { reason: "provider_error", message: PROBLEMS.not_enabled },
  model_not_offered: { reason: "provider_error", message: "Orqestra AI does not offer this model. Choose another in the agent's settings." },
  too_long: { reason: "provider_error", message: "This request is too long for Orqestra AI. Start a new chat or attach less text." },
  model_cannot_see: { reason: "provider_error", message: "This model cannot read pictures. Choose another Orqestra AI model." },
  model_cannot_read_pdf: { reason: "provider_error", message: "This model cannot read PDFs. Choose another Orqestra AI model." },
  model_without_tools: { reason: "provider_error", message: "This model cannot use tools. Choose another Orqestra AI model." },
  model_cannot_force_tool: { reason: "provider_error", message: "This model cannot be made to call a particular tool. Choose another Orqestra AI model." },
  model_not_allowed_by_data_policy: { reason: "provider_error", message: "Your data rules do not allow this model: its AI company keeps requests for 30 days. Choose another model." },
  too_many_files: { reason: "provider_error", message: "Too many pictures or files in one message for Orqestra AI." },
  file_too_large: { reason: "provider_error", message: "A picture or file is too large for Orqestra AI." },
  provider_busy: { reason: "provider_error", message: "The AI company is overloaded or rate-limited. Try again in a moment. Nothing was charged." },
  provider_no_balance: { reason: "provider_error", message: "The AI company's account behind Orqestra AI is out of credit. This is not your Orqestra balance; choose another model or Auto. Nothing was charged." },
  provider_config: { reason: "provider_error", message: "Orqestra AI's connection to this AI company is set up wrong. This is not your balance; choose another model or Auto. Nothing was charged." },
  provider_rejected: { reason: "provider_error", message: "The AI company refused this request as sent. Choose another model or Auto. Nothing was charged." },
  provider_error: { reason: "provider_error", message: "The AI company could not answer. Try again, or choose another model or Auto. Nothing was charged." },
};

export function refusalFor(status: number, body: string): { reason: FailureReason; message: string; failureCode?: UpstreamFailure } {
  let code = "";
  let message = "";
  try {
    const e = (JSON.parse(body) as { error?: { code?: unknown; message?: unknown } }).error;
    code = typeof e?.code === "string" ? e.code : "";
    message = typeof e?.message === "string" ? cleanError(e.message) : "";
  } catch {
    // Not the gateway's format (a proxy or Supabase itself).
  }
  const known = REFUSALS[code];
  // The gateway names the company and the kind of failure; its own words are kept when it sent them.
  if (isUpstreamFailure(code)) return { reason: "provider_error", message: message || REFUSALS[code]!.message, failureCode: code };
  if (known) return known;
  if (status === 401) return REFUSALS.not_signed_in!;
  return { reason: "provider_error", message: message || `Orqestra AI answered ${status}. Nothing was charged.` };
}

// The output limit asked for a reasoning model's chat answer (its reasoning counts against it).
export const REASONING_OUTPUT_TOKENS = 32_000;

const profileName = (model: string) => profileOf(model)?.name ?? model;

export function emptyAnswerMessage(name: string, finishReason: string | null): string {
  return finishReason === "length"
    ? `${name} used its whole output limit on reasoning and wrote no answer.`
    : `${name} sent an empty answer.`;
}

export function gatewayUrl(backend: Backend): string {
  return `${backend.url.replace(/\/+$/, "")}/functions/v1/ai-gateway`;
}

// The person's Orqestra AI this month (my_ai_billing in the migration), in micro-dollars.
export interface AIBilling {
  plan: string;
  planMicros: number;
  balanceMicros: number;
  spentMicros: number;
  budgetMicros: number | null;
  periodStart: string;
  paymentsMode: string;
  models: { provider: string; model: string; requests: number; inputTokens: number; outputTokens: number; chargedMicros: number }[];
  // The plans on offer (prices in cents of `currency`); `checkout`: it can be bought now.
  plans: { id: string; name: string; monthlyMicros: number; priceMonthCents: number | null; priceYearCents: number | null; currency: string; checkout: boolean }[];
  // The Stripe subscription, when there is one.
  subscription: { plan: string; interval: string; status: string; periodEnd: string; cancelAtPeriodEnd: boolean } | null;
  // Why the Free credits are held back (beta_guard), or null; and whether the prices are final (false: test values).
  freeHold: string | null;
  pricesFinal: boolean;
}

const n = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

export function parseBilling(raw: unknown): AIBilling | null {
  if (!raw || typeof raw !== "object") return null;
  const v = raw as Record<string, unknown>;
  if (typeof v.plan !== "string") return null;
  return {
    // Future plan ids are recognized by the desktop backend; unknown/legacy server values stay visible
    // to the caller, but this layer still has no plan-change or payment operation.
    plan: customerPlanId(v.plan) ?? v.plan,
    planMicros: n(v.plan_micros),
    balanceMicros: n(v.balance_micros),
    spentMicros: n(v.spent_micros),
    budgetMicros: typeof v.budget_micros === "number" ? v.budget_micros : null,
    periodStart: typeof v.period_start === "string" ? v.period_start : "",
    paymentsMode: typeof v.payments_mode === "string" ? v.payments_mode : "test",
    models: (Array.isArray(v.models) ? v.models : []).slice(0, 100).map((m) => {
      const x = (m ?? {}) as Record<string, unknown>;
      return { provider: String(x.provider ?? ""), model: String(x.model ?? ""), requests: n(x.requests), inputTokens: n(x.input_tokens), outputTokens: n(x.output_tokens), chargedMicros: n(x.charged_micros) };
    }),
    plans: (Array.isArray(v.plans) ? v.plans : []).slice(0, 10).flatMap((p) => {
      const x = (p ?? {}) as Record<string, unknown>;
      const id = customerPlanId(x.id);
      if (!id) return [];
      const cents = (c: unknown) => (typeof c === "number" && Number.isFinite(c) && c >= 0 ? c : null);
      return [{ id, name: String(x.name ?? id).slice(0, 40), monthlyMicros: n(x.monthly_micros), priceMonthCents: cents(x.price_month_cents), priceYearCents: cents(x.price_year_cents), currency: /^[a-z]{3}$/.test(String(x.currency)) ? String(x.currency) : "usd", checkout: x.checkout === true }];
    }),
    subscription: (() => {
      const x = v.subscription && typeof v.subscription === "object" ? (v.subscription as Record<string, unknown>) : null;
      if (!x || typeof x.plan !== "string" || typeof x.status !== "string") return null;
      return { plan: x.plan, interval: x.interval === "year" ? "year" : "month", status: x.status, periodEnd: typeof x.period_end === "string" ? x.period_end : "", cancelAtPeriodEnd: x.cancel_at_period_end === true };
    })(),
    freeHold: typeof v.free_hold === "string" && /^[a-z_]{1,20}$/.test(v.free_hold) ? v.free_hold : null,
    pricesFinal: v.prices_final === true,
  };
}

// Stripe's own pages: Checkout and the Customer Portal. Nothing else is opened from a billing answer.
export function stripePage(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && (url.hostname === "checkout.stripe.com" || url.hostname === "billing.stripe.com") ? url.href : null;
  } catch {
    return null;
  }
}

const BILLING_REFUSALS: Record<string, string> = {
  not_enabled: "Payments are not switched on yet.",
  invalid_plan: "That plan cannot be bought.",
  already_subscribed: "You already have a subscription. Use Manage subscription to change it.",
  no_subscription: "There is no subscription to manage yet.",
  email_not_confirmed: "Confirm your email address first, then try again.",
  testers_only: "Payments are in test mode. Only invited testers can subscribe for now.",
  not_signed_in: "Sign in to Orqestra first.",
};

// A shared project's Orqestra AI this month (project_ai_usage in the migration), in micro-dollars.
export interface ProjectUsage {
  budgetMicros: number | null;
  spentMicros: number;
  members: { email: string; requests: number; chargedMicros: number }[];
  agents: { agent: string; requests: number; inputTokens: number; outputTokens: number; chargedMicros: number }[];
}

export function parseProjectUsage(raw: unknown): ProjectUsage | null {
  if (!raw || typeof raw !== "object") return null;
  const v = raw as Record<string, unknown>;
  const list = (x: unknown) => (Array.isArray(x) ? x : []).slice(0, 100).map((m) => (m ?? {}) as Record<string, unknown>);
  return {
    budgetMicros: typeof v.budget_micros === "number" ? v.budget_micros : null,
    spentMicros: n(v.spent_micros),
    members: list(v.members).map((m) => ({ email: typeof m.email === "string" ? m.email : "A member", requests: n(m.requests), chargedMicros: n(m.charged_micros) })),
    agents: list(v.agents).map((a) => ({ agent: typeof a.agent === "string" && a.agent ? a.agent : "Chat", requests: n(a.requests), inputTokens: n(a.input_tokens), outputTokens: n(a.output_tokens), chargedMicros: n(a.charged_micros) })),
  };
}

// What the server's refusal means, in plain words (the functions raise these codes).
const RPC_REFUSALS: Record<string, string> = {
  not_owner: "Only the team's owner can set the project's AI budget.",
  not_member: "You are not a member of this project's team.",
  not_signed_in: "Sign in to Orqestra first.",
  invalid_budget: "Enter an amount of 0 or more, or remove the budget.",
};

const MAX_BUDGET_MICROS = 10_000_000_000;
const SHARED_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Reads server-sent events ("data: …" lines).
async function readEvents(body: ReadableStream<Uint8Array>, onData: (data: string) => void): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let rest = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    rest += decoder.decode(value, { stream: true });
    const lines = rest.split(/\r?\n/);
    rest = lines.pop() ?? "";
    for (const line of lines) if (line.startsWith("data:")) onData(line.slice(5).trim());
  }
  if (rest.startsWith("data:")) onData(rest.slice(5).trim());
}

// What a model can do, as the gateway lists it (GET /models, `orqestra`). A gateway without the list: text only.
export interface ModelAbilities {
  tools: boolean;
  vision: boolean;
  pdf: boolean;
  reasoning: boolean;
  // The reasoning levels it takes (low, medium, ...), as the gateway lists them; empty when it lists none.
  efforts?: string[];
  // Which provider API the gateway calls for it: "messages", "chat" or "responses".
  api?: string;
  // Days its AI company must keep the requests (the gateway's `terms`; Claude Fable 5.2: 30). Absent: none stated.
  retentionDays?: number;
}
const TEXT_ONLY: ModelAbilities = { tools: false, vision: false, pdf: false, reasoning: false };
const EFFORT = /^[a-z]{2,12}$/;

export function abilitiesOf(raw: unknown): ModelAbilities {
  const o = (raw ?? {}) as Record<string, unknown>;
  const reasoning = o.reasoning === true;
  const efforts = reasoning && Array.isArray(o.efforts) ? [...new Set(o.efforts.filter((e): e is string => typeof e === "string" && EFFORT.test(e)))].slice(0, 10) : [];
  const api = typeof o.api === "string" && ["messages", "chat", "responses"].includes(o.api) ? o.api : undefined;
  const days = ((o.terms ?? {}) as Record<string, unknown>).retention_days;
  const retentionDays = typeof days === "number" && Number.isInteger(days) && days > 0 && days <= 3650 ? days : undefined;
  return { tools: o.tools === true, vision: o.vision === true, pdf: o.pdf === true, reasoning, ...(efforts.length ? { efforts } : {}), ...(api ? { api } : {}), ...(retentionDays ? { retentionDays } : {}) };
}

// The levels a model takes: its own list, or the three every reasoning model takes when the gateway lists none.
export const effortsFor = (a: ModelAbilities): string[] => (a.reasoning ? (a.efforts?.length ? a.efforts : ["low", "medium", "high"]) : []);

// A user message with its files in the OpenAI format. `prompt` already holds the text files (promptFor); pictures and
// PDFs go along as inline data (the gateway never fetches links).
export function messageContent(prompt: string, attachments: Attachment[], read: (path: string) => Buffer = (p) => fs.readFileSync(p)): string | unknown[] {
  if (!attachments.some((a) => a.kind !== "text")) return prompt;
  const parts: unknown[] = [{ type: "text", text: prompt }];
  for (const a of attachments) {
    if (a.kind === "image") parts.push({ type: "image_url", image_url: { url: `data:${a.mediaType};base64,${read(a.path).toString("base64")}` } });
    else if (a.kind === "pdf") parts.push({ type: "file", file: { filename: a.name, file_data: `data:application/pdf;base64,${read(a.path).toString("base64")}` } });
  }
  return parts;
}

// Base64 without Buffer, so the same code runs in the web version.
function base64Of(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

export class OrqestraAI {
  private models: string[] = [];
  // Models the person switched off under Settings → AI: never offered, routed to or called.
  private off = new Set<string>();
  // The customer's data rules: "no_retention" leaves out every model whose AI company must keep requests, and the
  // gateway is told too, so it refuses one if a request names it anyway.
  private dataPolicy: "no_retention" | null = null;
  private abilities = new Map<string, ModelAbilities>();
  private prices = new Map<string, number>();
  private inputPrices = new Map<string, number>();
  private state: AIState = "checking";
  // Voice input in the chat: whether the gateway turns speech into text (GET /models, `orqestra.transcription`).
  private transcription = false;
  private checkedAt = 0;
  private checking: Promise<void> | null = null;
  private readonly fetchImpl: FetchLike;
  private readonly now: () => number;

  constructor(private readonly deps: OrqestraAIDeps) {
    this.fetchImpl = deps.fetch ?? systemFetch;
    this.now = deps.now ?? Date.now;
  }

  // Reads the gateway's model list, at most once per refreshMs while it works and once a minute while it does not (or
  // now, with force). Signed out or without a backend, nothing is sent, so that is looked at every time.
  async refresh(force = false): Promise<void> {
    const every = this.state === "ready" ? (this.deps.refreshMs ?? 5 * 60_000) : this.state === "not_enabled" || this.state === "unreachable" ? 60_000 : 0;
    if (!force && this.checkedAt && this.now() - this.checkedAt < every) return;
    this.checking ??= this.check().finally(() => {
      this.checking = null;
    });
    return this.checking;
  }

  private async check(): Promise<void> {
    const set = (state: AIState, models: string[] = [], abilities = new Map<string, ModelAbilities>(), prices = new Map<string, number>(), inputPrices = new Map<string, number>()) => {
      this.state = state;
      this.models = models;
      this.abilities = abilities;
      this.prices = prices;
      this.inputPrices = inputPrices;
      this.transcription = false;
      this.checkedAt = this.now();
    };
    const backend = this.deps.backend();
    if (!backend) return set("no_backend");
    const token = await this.deps.token();
    if (!token) return set("signed_out");
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 10_000);
    try {
      const res = await this.fetchImpl(`${gatewayUrl(backend)}/models`, { method: "GET", headers: { authorization: `Bearer ${token}`, apikey: backend.publishableKey }, signal: abort.signal });
      const text = await res.text();
      // A gateway that is not deployed yet answers 404 from Supabase: the same as switched off.
      if (res.status === 401) return set("signed_out");
      if (!res.ok) return set(res.status >= 500 && res.status !== 503 ? "unreachable" : "not_enabled");
      const parsed = JSON.parse(text) as { data?: { id?: unknown; orqestra?: unknown }[]; orqestra?: { transcription?: unknown } };
      const list = parsed.data ?? [];
      const abilities = new Map<string, ModelAbilities>();
      const prices = new Map<string, number>();
      const inputPrices = new Map<string, number>();
      for (const m of list) {
        if (typeof m?.id !== "string" || !MODEL_ID.test(m.id) || abilities.size >= 100) continue;
        abilities.set(m.id, abilitiesOf(m.orqestra));
        const listed = m.orqestra as { output_per_million?: unknown; input_per_million?: unknown } | undefined;
        const price = listed?.output_per_million;
        if (typeof price === "number" && Number.isFinite(price) && price >= 0) prices.set(m.id, price);
        const input = listed?.input_per_million;
        if (typeof input === "number" && Number.isFinite(input) && input >= 0) inputPrices.set(m.id, input);
      }
      const ids = [...abilities.keys()];
      set(ids.length ? "ready" : "not_enabled", ids, abilities, prices, inputPrices);
      this.transcription = ids.length > 0 && parsed.orqestra?.transcription === true;
    } catch {
      set("unreachable");
    } finally {
      clearTimeout(timer);
    }
  }

  // Signed in or out, or a new backend: read again on the next status.
  invalidate(): void {
    this.checkedAt = 0;
  }

  currentState(): AIState {
    return this.state;
  }

  // What a listed model can do (text only for a model that is not listed).
  abilitiesFor(model: string): ModelAbilities {
    return this.abilities.get(model) ?? TEXT_ONLY;
  }

  // The person's choice under Settings → AI: the models switched off (ids the gateway may not list yet are kept, so a
  // model that comes back stays off).
  setOff(ids: unknown): string[] {
    const list = Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string" && MODEL_ID.test(id)).slice(0, 200) : [];
    this.off = new Set(list);
    return [...this.off];
  }

  setDataPolicy(policy: unknown): "no_retention" | null {
    this.dataPolicy = policy === "no_retention" ? "no_retention" : null;
    return this.dataPolicy;
  }

  // A model the data rules leave out: its AI company must keep the requests.
  private forbidden(id: string): boolean {
    return this.dataPolicy === "no_retention" && Boolean(this.abilitiesFor(id).retentionDays);
  }

  // Every model the gateway lists, switched on or off (Settings → AI shows them all), with what its AI company keeps.
  listed(): { id: string; allowed: boolean; retentionDays?: number; blocked?: "data_policy" }[] {
    return this.models.map((id) => {
      const days = this.abilitiesFor(id).retentionDays;
      return { id, allowed: !this.off.has(id) && !this.forbidden(id), ...(days ? { retentionDays: days } : {}), ...(this.forbidden(id) ? { blocked: "data_policy" as const } : {}) };
    });
  }

  private allowedModels(): string[] {
    return this.models.filter((id) => !this.off.has(id) && !this.forbidden(id));
  }

  // The request metadata every call carries: the shared project, and the data rules for the gateway to enforce.
  private meta(projectId?: string | null): { metadata?: Record<string, string> } {
    const m: Record<string, string> = { ...(projectId ? { project_id: projectId } : {}), ...(this.dataPolicy ? { data_policy: this.dataPolicy } : {}) };
    return Object.keys(m).length ? { metadata: m } : {};
  }

  // The models offered with what each can do, for the router: only the ones the person allows.
  offered(): { id: string; abilities: ModelAbilities; outputPrice: number | null; inputPrice: number | null }[] {
    return this.allowedModels().map((id) => ({ id, abilities: this.abilitiesFor(id), outputPrice: this.prices.get(id) ?? null, inputPrice: this.inputPrices.get(id) ?? null }));
  }

  // The quick check of the hybrid assessment (complexity-advisor.ts): the cheapest model rates how hard a message is.
  // Paid from the person's credits like any call; null when Orqestra AI is not ready, on any error, or after the time
  // limit, and then the rules decide alone.
  async judgeComplexity(message: string, opts: { sharedProjectId?: string } = {}): Promise<ComplexityAdvice | null> {
    if (this.state !== "ready") return null;
    const backend = this.deps.backend();
    const token = await this.deps.token().catch(() => null);
    const pick = advisorModel(this.offered().map((m) => ({ ...m, efforts: effortsFor(m.abilities) })));
    if (!backend || !token || !pick) return null;
    const model = pick.id;
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), ADVISOR_TIMEOUT_MS);
    const startedAt = this.now();
    try {
      const res = await this.fetchImpl(`${gatewayUrl(backend)}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}`, apikey: backend.publishableKey },
        body: JSON.stringify({ model, stream: false, max_tokens: ADVISOR_MAX_TOKENS, ...(pick.effort ? { reasoning_effort: pick.effort } : {}), messages: advisorMessages(message), ...this.meta(opts.sharedProjectId) }),
        signal: abort.signal,
      });
      if (!res.ok) return null;
      const json = JSON.parse(await res.text()) as { choices?: { message?: { content?: unknown } }[]; orqestra?: { charged_micros?: unknown }; usage?: { prompt_tokens?: unknown; completion_tokens?: unknown } };
      const content = json.choices?.[0]?.message?.content;
      const advice = typeof content === "string" ? parseAdvice(content) : null;
      const charged = json.orqestra?.charged_micros;
      const costMicros = typeof charged === "number" && Number.isFinite(charged) && charged >= 0 ? charged : null;
      const count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);
      const call = { model, costMicros, effort: pick.effort, inputTokens: count(json.usage?.prompt_tokens), outputTokens: count(json.usage?.completion_tokens), elapsedMs: Math.max(0, this.now() - startedAt) };
      // Charged but unusable: no rating, but the cost is still reported.
      if (!advice) return costMicros ? { level: Number.NaN, why: "", ...call } : null;
      return { ...advice, ...call };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  // Orqestra's central web search (gateway /search, web-research.ts), paid from the person's credits. An error says
  // why (search off, no credits), so the reply can say no search was made instead of guessing.
  async webSearch(query: string, context: string, opts: { projectId?: string; signal?: AbortSignal } = {}): Promise<WebResearch | { error: string; code: string }> {
    if (this.state !== "ready") return { error: "Orqestra AI is not ready.", code: "not_ready" };
    const backend = this.deps.backend();
    const token = await this.deps.token().catch(() => null);
    if (!backend || !token) return { error: "Sign in to Orqestra first.", code: "not_signed_in" };
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 90_000);
    opts.signal?.addEventListener("abort", () => abort.abort(), { once: true });
    try {
      const res = await this.fetchImpl(`${gatewayUrl(backend)}/search`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}`, apikey: backend.publishableKey },
        body: JSON.stringify({ query, context, ...(opts.projectId ? { project_id: opts.projectId } : {}) }),
        signal: abort.signal,
      });
      const json = JSON.parse(await res.text()) as Record<string, unknown>;
      if (!res.ok) { const e = (json.error ?? {}) as Record<string, unknown>; return { error: typeof e.message === "string" ? e.message : `Search failed (${res.status}).`, code: typeof e.code === "string" ? e.code : "search_failed" }; }
      const sources = (Array.isArray(json.sources) ? json.sources : []).flatMap((x) => {
        const r = x as Record<string, unknown>;
        return typeof r.url === "string" && /^https?:\/\//i.test(r.url) ? [{ url: r.url, title: typeof r.title === "string" ? r.title : r.url, age: typeof r.age === "string" ? r.age : null }] : [];
      }).slice(0, 20);
      const charged = json.charged_micros;
      return {
        found: json.found === true && sources.length > 0, notes: typeof json.notes === "string" ? json.notes.slice(0, 6000) : "", sources,
        queries: (Array.isArray(json.queries) ? json.queries : []).filter((q): q is string => typeof q === "string").slice(0, 6),
        costMicros: typeof charged === "number" && Number.isFinite(charged) && charged >= 0 ? charged : null, model: typeof json.model === "string" ? json.model : null,
      };
    } catch {
      return { error: "The web search could not be reached.", code: "search_failed" };
    } finally {
      clearTimeout(timer);
    }
  }

  transcriptionReady(): boolean {
    return this.state === "ready" && this.transcription;
  }

  // Speech to text for voice input (POST …/ai-gateway/audio/transcriptions, supabase/functions/ai-gateway/transcribe.ts).
  // The recording goes to the gateway and the text comes back; nothing is kept here.
  async transcribe(audio: Uint8Array, mimeType: string, opts: { language?: string; signal?: AbortSignal } = {}): Promise<{ text: string } | { error: string; code: string }> {
    if (!this.transcriptionReady()) return { error: "Voice input is not switched on in Orqestra AI yet.", code: "not_ready" };
    const backend = this.deps.backend();
    const token = await this.deps.token().catch(() => null);
    if (!backend || !token) return { error: "Sign in to Orqestra first.", code: "not_signed_in" };
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 60_000);
    opts.signal?.addEventListener("abort", () => abort.abort(), { once: true });
    try {
      const res = await this.fetchImpl(`${gatewayUrl(backend)}/audio/transcriptions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}`, apikey: backend.publishableKey },
        body: JSON.stringify({ audio: base64Of(audio), mime_type: mimeType, ...(opts.language ? { language: opts.language } : {}) }),
        signal: abort.signal,
      });
      const json = JSON.parse(await res.text()) as Record<string, unknown>;
      if (!res.ok) {
        const e = (json.error ?? {}) as Record<string, unknown>;
        return { error: typeof e.message === "string" ? e.message : `Turning speech into text failed (${res.status}).`, code: typeof e.code === "string" ? e.code : "transcribe_failed" };
      }
      return { text: typeof json.text === "string" ? json.text.slice(0, 20_000) : "" };
    } catch {
      return { error: "Orqestra AI could not be reached. Check your connection.", code: "transcribe_failed" };
    } finally {
      clearTimeout(timer);
    }
  }

  status(): ProviderStatus {
    const ready = this.state === "ready";
    return {
      provider: ORQESTRA_AI_ID,
      name: ORQESTRA_AI_NAME,
      installed: true,
      version: null,
      signedIn: ready,
      plan: "Orqestra AI, from your credits",
      // Ready to use: it is part of the person's Orqestra account and never billed outside it.
      subscription: ready,
      // Real levels, abilities and prices from the gateway, so automatic routing (chat-service.autoModelChoice) can
      // choose the cheapest model expected to be good enough, and a manual choice offers only levels the model takes.
      models: this.offered().map((m, i) => ({
        id: m.id, label: m.id, efforts: effortsFor(m.abilities), isDefault: i === 0,
        abilities: [...(m.abilities.tools ? ["tools"] : []), ...(m.abilities.vision ? ["vision"] : []), ...(m.abilities.pdf ? ["pdf"] : [])],
        inputPrice: m.inputPrice, outputPrice: m.outputPrice, ...(m.abilities.retentionDays ? { retentionDays: m.abilities.retentionDays } : {}),
      })),
      limits: [],
      problem: PROBLEMS[this.state] || null,
      authMethod: "other",
      billing: "orqestra",
      connection: { id: ORQESTRA_AI_ID, vendor: "orqestra", method: "orqestra-ai", roles: ["chat", "planning", "research"] },
    };
  }

  adapter(): ProviderAdapter {
    return {
      id: ORQESTRA_AI_ID,
      status: async () => {
        await this.refresh();
        return this.status();
      },
      chat: (request) => this.chat(request),
    };
  }

  chat(request: ChatRequest): ChatHandle {
    if (request.workFolder) return this.direct(request);
    const queue = new EventQueue<ChatEvent>();
    const abort = new AbortController();
    const control = { stopped: false };
    void this.run(request, queue, abort, control);
    return {
      events: queue,
      stop: () => {
        control.stopped = true;
        abort.abort();
      },
    };
  }

  // Work directly in the project folder with the Tool Engine, through the gateway: every model turn is paid from the
  // person's credits, recorded per agent and task, and the run stops at its own budget (DEFAULT_LIMITS).
  private direct(request: ChatRequest): ChatHandle {
    const queue = new EventQueue<ChatEvent>();
    let inner: ChatHandle | null = null;
    let stopped = false;
    void (async () => {
      const fail = (reason: FailureReason, message: string) => { queue.push({ type: "failed", reason, message, text: "" }); queue.end(); };
      await this.refresh();
      const backend = this.deps.backend();
      if (!backend) return fail("not_installed", PROBLEMS.no_backend);
      if (this.state !== "ready") return fail(this.state === "signed_out" ? "not_signed_in" : "provider_error", PROBLEMS[this.state]);
      const tooled = this.offered().filter((m) => m.abilities.tools);
      // "Claude → Auto" in the menu: only that company's models, if it has any that can use tools.
      const ofFamily = request.family ? tooled.filter((m) => upstreamFamily(m.id) === request.family) : [];
      const models = ofFamily.length ? ofFamily : tooled;
      if (!models.length) return fail("provider_error", "None of Orqestra AI's models can use tools yet, so it cannot work directly in files.");
      const client = openAIClient({
        name: ORQESTRA_AI_NAME, url: `${gatewayUrl(backend)}/chat/completions`, fetch: this.fetchImpl, metadata: true,
        headers: async () => {
          const token = await this.deps.token();
          return token ? { authorization: `Bearer ${token}`, apikey: backend.publishableKey } : { apikey: backend.publishableKey };
        },
      });
      if (stopped) { queue.push({ type: "cancelled", text: "" }); queue.end(); return; }
      inner = directWork(request, { client, models, approve, projectId: request.sharedProjectId ?? null, qualityFirst: true, engine: { webSearch: withPermit((q, c, o) => this.webSearch(q, c, o), request.webPermit) } });
      for await (const event of inner.events) queue.push(event);
      queue.end();
    })();
    return { events: queue, stop: () => { stopped = true; inner?.stop(); } };
  }

  private async run(request: ChatRequest, queue: EventQueue<ChatEvent>, abort: AbortController, control: { stopped: boolean }): Promise<void> {
    let text = "";
    let finished = false;
    const finish = (event: ChatEvent) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      queue.push(event);
      queue.end();
    };
    const fail = (reason: FailureReason, message: string, failureCode?: FailureCode) => finish({ type: "failed", reason, message, text, ...(failureCode ? { failureCode } : {}) });
    let timedOut = false;
    const timeout = setTimeout(() => { timedOut = true; abort.abort(); }, 10 * 60_000);

    await this.refresh();
    const backend = this.deps.backend();
    if (!backend) return fail("not_installed", PROBLEMS.no_backend);
    const token = await this.deps.token();
    if (!token) return fail("not_signed_in", PROBLEMS.signed_out);
    if (this.state !== "ready") return fail(this.state === "signed_out" ? "not_signed_in" : "provider_error", PROBLEMS[this.state]);
    // The chat routes "auto" before it gets here (chat-service.autoModelChoice); a caller that did not gets the first
    // listed model that can take the attached files.
    const needs = (a: ModelAbilities) => (!(request.attachments ?? []).some((f) => f.kind === "image") || a.vision) && (!(request.attachments ?? []).some((f) => f.kind === "pdf") || a.pdf);
    const allowed = this.allowedModels();
    if (!allowed.length) return fail("provider_error", "Every Orqestra AI model is switched off. Switch one on under Settings → AI.");
    const model = request.model && request.model !== "auto" && request.model !== "default" ? request.model : (allowed.find((id) => needs(this.abilitiesFor(id))) ?? allowed[0]!);
    if (this.off.has(model)) return fail("provider_error", `${model} is switched off under Settings → AI.`);
    if (this.forbidden(model)) return fail("provider_error", REFUSALS.model_not_allowed_by_data_policy!.message);
    if (!this.models.includes(model)) return fail("provider_error", REFUSALS.model_not_offered!.message);
    const files = request.attachments ?? [];
    const can = this.abilitiesFor(model);
    if (files.some((a) => a.kind === "image") && !can.vision) return fail("provider_error", REFUSALS.model_cannot_see!.message);
    if (files.some((a) => a.kind === "pdf") && !can.pdf) return fail("provider_error", REFUSALS.model_cannot_read_pdf!.message);
    // The level chosen (by the router or the person) is sent as it is, and only when the model takes it.
    const effort = request.effort && effortsFor(can).includes(request.effort) ? request.effort : null;
    let content: string | unknown[];
    try {
      content = messageContent(promptFor(request), files);
    } catch {
      return fail("provider_error", "An attached file could not be read. Attach it again.");
    }

    try {
      const res = await this.fetchImpl(`${gatewayUrl(backend)}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "text/event-stream", authorization: `Bearer ${token}`, apikey: backend.publishableKey },
        // A reasoning model's hidden reasoning counts against the output limit: with the gateway's default (8000) a
        // long derivation could use all of it and leave no answer. The gateway caps what is asked for at its own limit.
        body: JSON.stringify({ model, stream: true, messages: [{ role: "user", content }], ...(can.reasoning ? { max_completion_tokens: REASONING_OUTPUT_TOKENS } : {}), ...(effort ? { reasoning_effort: effort } : {}), ...this.meta(request.sharedProjectId) }),
        signal: abort.signal,
      });
      if (!res.ok) {
        const f = refusalFor(res.status, await res.text());
        if (f.reason === "not_signed_in" || res.status === 503) this.invalidate();
        return fail(f.reason, f.message, f.failureCode);
      }
      if (!res.body) return fail("provider_error", "Orqestra AI sent an empty answer. Nothing was charged.");
      queue.push({ type: "started", model });
      let usage: Usage | null = null;
      let broke: string | null = null;
      let done = false;
      let finishReason: string | null = null;
      await readEvents(res.body, (data) => {
        if (!data) return;
        if (data === "[DONE]") { done = true; return; }
        let json: Record<string, unknown>;
        try { json = JSON.parse(data) as Record<string, unknown>; } catch { return; }
        if (json.error) {
          const e = json.error as { message?: unknown };
          broke = typeof e.message === "string" ? cleanError(e.message) : "The answer broke off. Nothing was charged.";
          return;
        }
        const choice = (Array.isArray(json.choices) ? json.choices[0] : null) as { delta?: { content?: unknown }; finish_reason?: unknown } | null;
        if (typeof choice?.finish_reason === "string") finishReason = choice.finish_reason;
        const delta = typeof choice?.delta?.content === "string" ? choice.delta.content : "";
        if (delta) { text += delta; queue.push({ type: "delta", text: delta }); }
        if (json.usage) {
          const charged = (json.orqestra as { charged_micros?: unknown } | undefined)?.charged_micros;
          usage = { ...(usageOf(json.usage) ?? { inputTokens: null, outputTokens: null }), ...(typeof charged === "number" ? { chargedMicros: charged } : {}) };
        }
      });
      if (control.stopped) return finish({ type: "cancelled", text });
      // A broken-off answer was not charged, so it is not kept as a finished one.
      if (broke) return fail("provider_error", broke);
      if (!done || !usage) return fail("provider_error", "The answer broke off. Nothing was charged.");
      // No answer, often because the model's reasoning used the whole output limit: Auto tries another model (it was
      // charged for the tokens it used, so a person's own choice is not retried behind their back).
      if (!text.trim()) return fail("provider_error", emptyAnswerMessage(profileName(model), finishReason), "empty_answer");
      finish({ type: "completed", text: text.replace(/\s+$/, ""), usage, limits: [] });
    } catch {
      if (control.stopped) return finish({ type: "cancelled", text });
      if (timedOut) return fail("timeout", "No answer within the time limit.");
      this.invalidate();
      fail("provider_error", PROBLEMS.unreachable);
    }
  }

  // One call to a database function with the person's sign-in. A refusal comes back in plain words.
  private async rpc(name: string, body: Record<string, unknown>): Promise<{ ok: true; json: unknown } | { ok: false; message: string }> {
    const backend = this.deps.backend();
    if (!backend) return { ok: false, message: PROBLEMS.no_backend };
    const token = await this.deps.token();
    if (!token) return { ok: false, message: PROBLEMS.signed_out };
    try {
      const res = await this.fetchImpl(`${backend.url.replace(/\/+$/, "")}/rest/v1/rpc/${name}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}`, apikey: backend.publishableKey }, body: JSON.stringify(body) });
      const text = await res.text();
      if (!res.ok) {
        let code = "";
        try { code = String((JSON.parse(text) as { message?: unknown }).message ?? ""); } catch { /* not JSON */ }
        return { ok: false, message: RPC_REFUSALS[code] ?? (res.status === 401 ? PROBLEMS.signed_out : res.status === 404 ? PROBLEMS.not_enabled : "Orqestra could not save it. Try again.") };
      }
      return { ok: true, json: text ? JSON.parse(text) : null };
    } catch {
      return { ok: false, message: PROBLEMS.unreachable };
    }
  }

  // The person's own monthly cap on Orqestra AI (set_ai_budget); null removes it.
  async setBudget(micros: number | null): Promise<{ ok: true } | { ok: false; message: string }> {
    if (micros !== null && (!Number.isInteger(micros) || micros < 0 || micros > MAX_BUDGET_MICROS)) return { ok: false, message: RPC_REFUSALS.invalid_budget! };
    const r = await this.rpc("set_ai_budget", { p_micros: micros });
    return r.ok ? { ok: true } : r;
  }

  // A shared project's budget and use this month, for its members.
  async projectUsage(project: string): Promise<{ ok: true; usage: ProjectUsage } | { ok: false; message: string }> {
    if (!SHARED_ID.test(project)) return { ok: false, message: "Not a shared project." };
    const r = await this.rpc("project_ai_usage", { p_project: project });
    if (!r.ok) return r;
    const usage = parseProjectUsage(r.json);
    return usage ? { ok: true, usage } : { ok: false, message: "The project's AI use could not be read." };
  }

  // A shared project's monthly budget (set_project_ai_budget; the team's owner only); null removes it.
  async setProjectBudget(project: string, micros: number | null): Promise<{ ok: true } | { ok: false; message: string }> {
    if (!SHARED_ID.test(project)) return { ok: false, message: "Not a shared project." };
    if (micros !== null && (!Number.isInteger(micros) || micros < 0 || micros > MAX_BUDGET_MICROS)) return { ok: false, message: RPC_REFUSALS.invalid_budget! };
    const r = await this.rpc("set_project_ai_budget", { p_project: project, p_micros: micros });
    return r.ok ? { ok: true } : r;
  }

  // A Stripe Checkout page for a plan, or the Customer Portal: the billing function makes it for the signed-in person.
  async billingPage(kind: "checkout" | "portal", plan?: string, interval?: string): Promise<{ ok: true; url: string } | { ok: false; message: string }> {
    const backend = this.deps.backend();
    const token = backend ? await this.deps.token() : null;
    if (!backend || !token) return { ok: false, message: BILLING_REFUSALS.not_signed_in! };
    const body = kind === "checkout" ? { plan: customerPlanId(plan) ?? "", interval: interval === "year" ? "year" : "month" } : {};
    try {
      const res = await this.fetchImpl(`${backend.url.replace(/\/+$/, "")}/functions/v1/billing/${kind}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}`, apikey: backend.publishableKey }, body: JSON.stringify(body) });
      let data: Record<string, unknown> = {};
      try {
        data = JSON.parse(await res.text()) as Record<string, unknown>;
      } catch {
        /* not JSON */
      }
      const url = res.ok ? stripePage(data.url) : null;
      if (url) return { ok: true, url };
      const code = typeof data.error === "string" ? data.error : res.status === 404 ? "not_enabled" : "";
      return { ok: false, message: BILLING_REFUSALS[code] ?? "Payments could not be reached. Try again." };
    } catch {
      return { ok: false, message: "Payments could not be reached. Try again." };
    }
  }

  // The person's Orqestra AI this month, or why it cannot be read.
  async billing(): Promise<{ ok: true; billing: AIBilling } | { ok: false; state: AIState }> {
    const backend = this.deps.backend();
    if (!backend) return { ok: false, state: "no_backend" };
    const token = await this.deps.token();
    if (!token) return { ok: false, state: "signed_out" };
    try {
      const res = await this.fetchImpl(`${backend.url.replace(/\/+$/, "")}/rest/v1/rpc/my_ai_billing`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}`, apikey: backend.publishableKey }, body: "{}" });
      // Not set up in this backend yet (the migration is not applied): the same as switched off.
      if (!res.ok) return { ok: false, state: res.status === 401 ? "signed_out" : res.status >= 500 ? "unreachable" : "not_enabled" };
      const billing = parseBilling(JSON.parse(await res.text()));
      return billing ? { ok: true, billing } : { ok: false, state: "not_enabled" };
    } catch {
      return { ok: false, state: "unreachable" };
    }
  }
}

// The person's connections plus Orqestra AI first, for the customer app.
export function withOrqestraAI(connections: ConnectionAdapters, ai: OrqestraAI): ConnectionAdapters {
  const adapter = ai.adapter();
  return {
    billing: (id) => connections.billing?.(id) ?? "api",
    adapter: (id) => (id === ORQESTRA_AI_ID ? adapter : connections.adapter(id)),
    statuses: async () => {
      await ai.refresh();
      return [ai.status(), ...(await connections.statuses())];
    },
  };
}
