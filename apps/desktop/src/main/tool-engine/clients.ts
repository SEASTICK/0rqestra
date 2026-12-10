import { cleanError, type FetchLike } from "../connections/openai-compatible";
import { AnthropicStream, anthropicMessages, anthropicTools, ModelError, openAIMessages, OpenAIStream, openAITools, type ModelClient, type ModelErrorKind, type ModelTurn, type TurnRequest } from "./standard";
import { systemFetch } from "../net/system-fetch";

// The providers in Orqestra's tool standard (standard.ts). Each sends one model turn with the tools and streams the
// answer back: Chat Completions (OpenAI, Orqestra AI's gateway, and every OpenAI-compatible connection) and Anthropic's
// Messages API. Keys only ever go in a header; errors are built from the status and the provider's own short message.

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

// Orqestra AI's refusal codes (supabase/functions/ai-gateway/core.ts) and common statuses, as kinds of error.
const CODES: Record<string, ModelErrorKind> = {
  no_credits: "budget", budget: "budget", project_budget: "budget", service_cap: "limit", free_cap: "limit", rate_limited: "limit", too_many_open: "limit",
  provider_busy: "limit", provider_no_balance: "limit", provider_config: "refused", provider_rejected: "refused", provider_error: "unreachable", unconfirmed: "auth", not_enabled: "refused",
};

export function errorFor(status: number, text: string): ModelError {
  let code = "";
  try {
    const e = (JSON.parse(text) as { error?: { code?: unknown } }).error;
    if (typeof e?.code === "string") code = e.code;
  } catch {
    // Not JSON.
  }
  const message = cleanError(text) || `The AI answered ${status}.`;
  const kind: ModelErrorKind = CODES[code] ?? (status === 401 || status === 403 ? "auth" : status === 402 ? "budget" : status === 429 ? "limit" : status >= 500 ? "unreachable" : "refused");
  return new ModelError(message, kind, status, code || null);
}

async function post(fetchImpl: FetchLike, url: string, headers: Record<string, string>, body: unknown, signal: AbortSignal): Promise<ReadableStream<Uint8Array>> {
  let res: Awaited<ReturnType<FetchLike>>;
  try {
    res = await fetchImpl(url, { method: "POST", headers, body: JSON.stringify(body), signal });
  } catch (error) {
    if (signal.aborted) throw new ModelError("Stopped.", "cancelled");
    throw new ModelError(`The AI could not be reached (${cleanError(error instanceof Error ? error.message : String(error))}).`, "unreachable");
  }
  if (!res.ok) throw errorFor(res.status, await res.text());
  if (!res.body) throw new ModelError("The AI sent an empty answer.", "broken");
  return res.body;
}

async function read(body: ReadableStream<Uint8Array>, signal: AbortSignal, add: (json: Record<string, unknown>) => void): Promise<boolean> {
  let done = false;
  try {
    await readEvents(body, (data) => {
      if (!data) return;
      if (data === "[DONE]") { done = true; return; }
      try {
        add(JSON.parse(data) as Record<string, unknown>);
      } catch {
        // A line that is not JSON is skipped.
      }
    });
  } catch {
    if (signal.aborted) throw new ModelError("Stopped.", "cancelled");
    throw new ModelError("The answer broke off.", "broken");
  }
  return done;
}

export interface OpenAIClientOptions {
  name: string;
  // The Chat Completions URL (…/chat/completions).
  url: string;
  // The headers for each request (a fresh sign-in token for Orqestra AI, the key for a connection).
  headers: () => Promise<Record<string, string>>;
  fetch?: FetchLike;
  // Send `metadata` (Orqestra AI records usage per agent and task with it). Other providers may refuse it.
  metadata?: boolean;
}

export function openAIClient(o: OpenAIClientOptions): ModelClient {
  const fetchImpl = o.fetch ?? systemFetch;
  return {
    name: o.name,
    async turn(r: TurnRequest): Promise<ModelTurn> {
      const body = {
        model: r.model, stream: true, stream_options: { include_usage: true }, max_completion_tokens: r.maxTokens,
        messages: openAIMessages(r.system, r.messages, { carry: o.metadata === true, model: r.model }),
        ...(r.tools.length ? { tools: openAITools(r.tools), tool_choice: "auto" } : {}),
        ...(r.reasoning ? { reasoning_effort: r.reasoning } : {}),
        ...(o.metadata && Object.keys(r.metadata).length ? { metadata: r.metadata } : {}),
      };
      const stream = new OpenAIStream();
      const done = await read(await post(fetchImpl, o.url, { "content-type": "application/json", accept: "text/event-stream", ...(await o.headers()) }, body, r.signal), r.signal, (json) => stream.add(json, r.onText));
      if (stream.error) throw new ModelError(cleanError(stream.error), "broken");
      if (!stream.finish && !done) throw new ModelError("The answer broke off.", "broken");
      return { text: stream.text, toolCalls: stream.toolCalls(), finish: stream.finish ?? "stop", usage: stream.usage, ...(stream.carry.length ? { carry: stream.carry } : {}) };
    },
  };
}

export interface AnthropicClientOptions {
  key: () => Promise<string>;
  fetch?: FetchLike;
  url?: string;
}

export function anthropicClient(o: AnthropicClientOptions): ModelClient {
  const fetchImpl = o.fetch ?? systemFetch;
  return {
    name: "Anthropic",
    async turn(r: TurnRequest): Promise<ModelTurn> {
      const body = {
        model: r.model, max_tokens: r.maxTokens, stream: true, ...(r.system ? { system: r.system } : {}), messages: anthropicMessages(r.messages),
        ...(r.tools.length ? { tools: anthropicTools(r.tools), tool_choice: { type: "auto" } } : {}),
      };
      const headers = { "content-type": "application/json", "x-api-key": await o.key(), "anthropic-version": "2023-06-01" };
      const stream = new AnthropicStream();
      await read(await post(fetchImpl, o.url ?? "https://api.anthropic.com/v1/messages", headers, body, r.signal), r.signal, (json) => stream.add(json, r.onText));
      if (stream.error) throw new ModelError(cleanError(stream.error), "broken");
      if (!stream.finish) throw new ModelError("The answer broke off.", "broken");
      return { text: stream.text, toolCalls: stream.toolCalls(), finish: stream.finish, usage: stream.usage() };
    },
  };
}
