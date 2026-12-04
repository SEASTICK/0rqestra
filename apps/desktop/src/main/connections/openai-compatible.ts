import { buildPrompt } from "../providers/history";
import { withTextFiles } from "../attachments";
import { EventQueue, type ChatEvent, type ChatHandle, type ChatRequest, type FailureReason, type ProviderAdapter, type ProviderStatus, type ToolId, type Usage } from "../providers/types";
import type { Wire } from "./catalog";
import { anthropicClient, openAIClient } from "../tool-engine/clients";
import { directWork } from "../tool-engine/direct";
import { approve } from "../tool-engine/approvals";

// One adapter for every provider that speaks the OpenAI API (Chat Completions, or Responses for Perplexity):
// API providers and the user's own LLM. It sends one text request, the same prompt the CLI tools get, and
// streams the answer back. No tools are offered to the model, so it can only answer in text; 0rqestra checks
// that text and the user reviews it before anything is written (team/runner.ts).
//
// The key is only ever put in the Authorization header. It is never logged, never in a URL, and never in an
// error message (errors are built from the status code and the provider's own message, which is cut short).

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
  body?: ReadableStream<Uint8Array> | null;
}>;

export interface Endpoint {
  baseUrl: string;
  wire: Wire;
  key: string | null;
}

export interface CompatibleOptions {
  id: ToolId;
  endpoint: () => Endpoint;
  // Shown to agents and in the picker.
  status: () => ProviderStatus;
  fetch?: FetchLike;
  timeoutMs?: number;
  idleMs?: number;
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export function isLocalUrl(url: string): boolean {
  try {
    return LOCAL_HOSTS.has(new URL(url).hostname);
  } catch {
    return false;
  }
}

// A base URL 0rqestra will send to: http(s) only, no credentials or query in it, and a key is never sent
// over plain http to another computer.
export function checkBaseUrl(raw: string, hasKey: boolean): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error("Enter a full base URL, starting with https:// (or http:// for this computer).");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("The base URL must start with https:// or http://.");
  if (url.username || url.password) throw new Error("Put the key in the key field, not in the URL.");
  if (url.search || url.hash) throw new Error("The base URL cannot have a query or #part.");
  if (url.protocol === "http:" && hasKey && !LOCAL_HOSTS.has(url.hostname)) throw new Error("A key is only sent over https://, or over http:// to this computer.");
  return url.toString().replace(/\/+$/, "");
}

const headers = (key: string | null): Record<string, string> => ({
  "content-type": "application/json",
  accept: "text/event-stream, application/json",
  ...(key ? { authorization: `Bearer ${key}` } : {}),
});

// The provider's own error text, short and without anything that looks like a key.
export function cleanError(text: string): string {
  let message = text;
  try {
    const json = JSON.parse(text) as { error?: { message?: unknown } | string; message?: unknown; detail?: unknown };
    const e = json.error;
    message = typeof e === "string" ? e : typeof e?.message === "string" ? e.message : typeof json.message === "string" ? json.message : typeof json.detail === "string" ? json.detail : text;
  } catch {
    // Not JSON: the text itself.
  }
  return message.replace(/(sk|pk|key|xai|gsk|AIza)[-_A-Za-z0-9]{12,}/g, "[hidden]").replace(/\s+/g, " ").trim().slice(0, 300);
}

export function failureFor(status: number, message: string): { reason: FailureReason; message: string } {
  if (status === 401 || status === 403) return { reason: "not_signed_in", message: `The provider refused the key (${status}). Check the key under Add AI.${message ? ` ${message}` : ""}` };
  if (status === 429) return { reason: "usage_limit", message: message || "The provider's rate or usage limit is reached." };
  if (status === 404) return { reason: "provider_error", message: `Not found (404): check the base URL and the model id.${message ? ` ${message}` : ""}` };
  return { reason: "provider_error", message: `The provider answered ${status}.${message ? ` ${message}` : ""}` };
}

function networkMessage(error: unknown, baseUrl: string): string {
  const text = error instanceof Error ? `${error.message} ${(error as { cause?: { code?: string } }).cause?.code ?? ""}` : String(error);
  if (/ECONNREFUSED/.test(text)) return `Nothing answered at ${baseUrl}. Is the server running?`;
  if (/ENOTFOUND|EAI_AGAIN/.test(text)) return `The address ${baseUrl} could not be found.`;
  return `Could not reach ${baseUrl} (${cleanError(text)}).`;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);

export function usageOf(u: unknown): Usage | null {
  const t = (u ?? {}) as Record<string, unknown>;
  const input = num(t.prompt_tokens) ?? num(t.input_tokens);
  const output = num(t.completion_tokens) ?? num(t.output_tokens);
  if (input === null && output === null) return null;
  const details = (t.prompt_tokens_details ?? t.input_tokens_details ?? {}) as Record<string, unknown>;
  return { inputTokens: input, outputTokens: output, cachedInputTokens: num(details.cached_tokens) };
}

// Text in one Chat Completions chunk or full answer.
function chatText(json: Record<string, unknown>, streamed: boolean): string {
  const choice = (Array.isArray(json.choices) ? json.choices[0] : null) as Record<string, unknown> | null;
  const part = (streamed ? choice?.delta : choice?.message) as { content?: unknown } | undefined;
  return typeof part?.content === "string" ? part.content : "";
}

// Text in a full Responses answer: output_text, or the output items' text parts.
export function responsesText(json: Record<string, unknown>): string {
  if (typeof json.output_text === "string") return json.output_text;
  const out: string[] = [];
  for (const item of (Array.isArray(json.output) ? json.output : []) as { content?: unknown }[]) {
    for (const c of (Array.isArray(item?.content) ? item.content : []) as { type?: unknown; text?: unknown }[]) {
      if (typeof c?.text === "string" && (c.type === "output_text" || c.type === "text" || c.type === undefined)) out.push(c.text);
    }
  }
  return out.join("");
}

// Reads server-sent events ("data: {...}" lines) from a stream.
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

export function requestBody(wire: Wire, model: string, prompt: string): Record<string, unknown> {
  return wire === "responses" ? { model, input: prompt } : { model, messages: [{ role: "user", content: prompt }], stream: true };
}

export function promptFor(request: ChatRequest): string {
  const body = request.raw ? request.text : buildPrompt(request.history, request.text, request.team, request.teamNow, request.planMode ? "plan" : "auto", request.memory ?? [], request.manager, Boolean(request.coordinatorOnly), request);
  return withTextFiles(body, request.attachments ?? []);
}

// The models an endpoint lists (GET {base}/models), when it lists them. Ollama, LM Studio, vLLM and most
// providers do; an endpoint that does not simply returns none, and the model id is typed instead.
// `unreachable` is set when nothing answered at all (as opposed to an answer without models).
export async function discoverModels(endpoint: Endpoint, fetchImpl: FetchLike = fetch as unknown as FetchLike, timeoutMs = 15_000): Promise<{ models: string[]; problem: string | null; unreachable?: true; listed?: true }> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`${endpoint.baseUrl}/models`, { method: "GET", headers: headers(endpoint.key), signal: abort.signal });
    const text = await res.text();
    if (!res.ok) return { models: [], problem: failureFor(res.status, cleanError(text)).message };
    const json = JSON.parse(text) as { data?: unknown; models?: unknown };
    const list = (Array.isArray(json.data) ? json.data : Array.isArray(json.models) ? json.models : []) as { id?: unknown; name?: unknown }[];
    const ids = list.map((m) => (typeof m?.id === "string" ? m.id : typeof m?.name === "string" ? m.name.replace(/^models\//, "") : "")).filter((id) => MODEL_ID.test(id));
    return { models: [...new Set(ids)].sort().slice(0, 200), problem: ids.length ? null : "The endpoint listed no models. Type the model id.", listed: true };
  } catch (error) {
    if (abort.signal.aborted) return { models: [], problem: "The endpoint did not answer in time.", unreachable: true };
    if (error instanceof SyntaxError) return { models: [], problem: "The endpoint does not list models. Type the model id." };
    return { models: [], problem: networkMessage(error, endpoint.baseUrl), unreachable: true };
  } finally {
    clearTimeout(timer);
  }
}

// Model ids of connections: hosted models often have a slash (meta-llama/Llama-4) and Ollama a tag (llama3.2:3b).
export const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/@\-[\]]{0,127}$/;

export class OpenAICompatibleAdapter implements ProviderAdapter {
  readonly id: ToolId;

  constructor(private readonly options: CompatibleOptions) {
    this.id = options.id;
  }

  async status(): Promise<ProviderStatus> {
    return this.options.status();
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

  // Work directly in the project folder with the Tool Engine (tool-engine/), with this connection's own key. Only the
  // Chat Completions wire takes tools; Anthropic's own API is spoken natively.
  private direct(request: ChatRequest): ChatHandle {
    const status = this.options.status();
    const endpoint = this.options.endpoint();
    const failed = (message: string, reason: FailureReason = "provider_error"): ChatHandle => {
      const queue = new EventQueue<ChatEvent>();
      queue.push({ type: "failed", reason, message, text: "" });
      queue.end();
      return { events: queue, stop: () => {} };
    };
    if (!status.signedIn) return failed(status.problem ?? "This connection needs a key. Add it under Add AI.", "not_signed_in");
    if (endpoint.wire !== "chat") return failed(`${status.name} cannot use tools here, so it cannot work directly in files. Turn off Work directly, or choose another AI.`);
    const models = status.models.filter((m) => MODEL_ID.test(m.id)).map((m) => ({ id: m.id, abilities: { tools: true, vision: false, pdf: false, reasoning: m.efforts.length > 0 }, outputPrice: null }));
    if (!models.length) return failed("This connection has no model. Choose one under Add AI.");
    const fetchImpl = this.options.fetch ?? (fetch as unknown as FetchLike);
    const anthropic = (() => { try { return new URL(endpoint.baseUrl).hostname === "api.anthropic.com"; } catch { return false; } })();
    const client = anthropic && endpoint.key
      ? anthropicClient({ key: async () => endpoint.key!, fetch: fetchImpl, url: `${endpoint.baseUrl.replace(/\/v1$/, "")}/v1/messages` })
      : openAIClient({ name: status.name, url: `${endpoint.baseUrl}/chat/completions`, headers: async () => (endpoint.key ? { authorization: `Bearer ${endpoint.key}` } : {}), fetch: fetchImpl });
    const fallback = status.models.find((m) => m.isDefault)?.id ?? models[0]!.id;
    return directWork({ ...request, model: request.model && request.model !== "auto" && request.model !== "default" ? request.model : fallback }, { client, models, approve, limits: { maxMicros: null } });
  }

  private async run(request: ChatRequest, queue: EventQueue<ChatEvent>, abort: AbortController, control: { stopped: boolean }): Promise<void> {
    let text = "";
    let finished = false;
    const finish = (event: ChatEvent) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      clearInterval(watchdog);
      queue.push(event);
      queue.end();
    };
    const fail = (reason: FailureReason, message: string) => finish({ type: "failed", reason, message, text });
    let lastData = Date.now();
    let why: { reason: FailureReason; message: string } | null = null;
    const timeout = setTimeout(() => { why = { reason: "timeout", message: "No answer within the time limit." }; abort.abort(); }, this.options.timeoutMs ?? 10 * 60_000);
    const idleMs = this.options.idleMs ?? 180_000;
    const watchdog = setInterval(() => {
      if (Date.now() - lastData >= idleMs) { why = { reason: "provider_error", message: `The provider stopped sending (nothing for ${Math.round(idleMs / 1000)} seconds).` }; abort.abort(); }
    }, Math.min(2000, Math.max(50, Math.floor(idleMs / 4))));
    watchdog.unref?.();

    const status = this.options.status();
    const endpoint = this.options.endpoint();
    const model = request.model && request.model !== "auto" && request.model !== "default" ? request.model : status.models.find((m) => m.isDefault)?.id ?? status.models[0]?.id ?? null;
    if (!status.signedIn) return fail("not_signed_in", status.problem ?? "This connection needs a key. Add it under Add AI.");
    if (!model || !MODEL_ID.test(model)) return fail("provider_error", "This connection has no model. Choose one under Add AI.");
    if ((request.attachments ?? []).some((a) => a.kind !== "text")) return fail("provider_error", `${status.name} cannot take pictures or PDFs here yet. Choose Claude Code for those.`);
    const fetchImpl = this.options.fetch ?? (fetch as unknown as FetchLike);
    const path = endpoint.wire === "responses" ? "/responses" : "/chat/completions";
    try {
      const res = await fetchImpl(`${endpoint.baseUrl}${path}`, { method: "POST", headers: headers(endpoint.key), body: JSON.stringify(requestBody(endpoint.wire, model, promptFor(request))), signal: abort.signal });
      lastData = Date.now();
      if (!res.ok) {
        const f = failureFor(res.status, cleanError(await res.text()));
        return fail(f.reason, f.message);
      }
      queue.push({ type: "started", model });
      let usage: Usage | null = null;
      const type = res.headers.get("content-type") ?? "";
      if (type.includes("text/event-stream") && res.body) {
        let streamError: string | null = null;
        await readEvents(res.body, (data) => {
          lastData = Date.now();
          if (!data || data === "[DONE]") return;
          let json: Record<string, unknown>;
          try { json = JSON.parse(data) as Record<string, unknown>; } catch { return; }
          if (json.error) streamError = cleanError(JSON.stringify(json));
          const delta = endpoint.wire === "responses" ? (json.type === "response.output_text.delta" && typeof json.delta === "string" ? json.delta : "") : chatText(json, true);
          if (delta) { text += delta; queue.push({ type: "delta", text: delta }); }
          if (json.usage) usage = usageOf(json.usage) ?? usage;
          const done = json.type === "response.completed" ? (json.response as Record<string, unknown> | undefined) : null;
          if (done?.usage) usage = usageOf(done.usage) ?? usage;
          if (done && !text) { const all = responsesText(done); if (all) { text = all; queue.push({ type: "delta", text: all }); } }
        });
        if (streamError && !text) return fail("provider_error", streamError);
      } else {
        const json = JSON.parse(await res.text()) as Record<string, unknown>;
        const all = endpoint.wire === "responses" ? responsesText(json) : chatText(json, false);
        if (all) { text = all; queue.push({ type: "delta", text: all }); }
        usage = usageOf(json.usage);
      }
      if (control.stopped) return finish({ type: "cancelled", text });
      if (!text.trim()) return fail("provider_error", "The provider sent an empty answer.");
      finish({ type: "completed", text: text.replace(/\s+$/, ""), usage, limits: [] });
    } catch (error) {
      if (control.stopped) return finish({ type: "cancelled", text });
      if (why) return fail((why as { reason: FailureReason }).reason, (why as { message: string }).message);
      if (error instanceof SyntaxError) return fail("provider_error", "The provider's answer could not be read (not the OpenAI format).");
      fail("provider_error", networkMessage(error, endpoint.baseUrl));
    }
  }
}
