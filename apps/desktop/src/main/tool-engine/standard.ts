// Orqestra's own tool standard: how an agent's conversation, its tools and the model's tool calls look inside the
// Tool Engine, whatever AI company answers. Each AI company's format is made from this (clients.ts), so another
// provider joins by adding one client, not by touching the tools or the loop.

// A tool the model may call: a name, what it does, and its arguments as a JSON Schema object.
export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  // The arguments as the model wrote them (JSON text); parsed and checked by the tool.
  arguments: string;
}

export type EngineMessage =
  | { role: "user"; content: string }
  // carry: what the model's service asked to get back with this answer, unread by Orqestra. Orqestra AI's GPT-6
  // models (OpenAI's Responses API) return their reasoning encrypted, and need it back to keep reasoning between tool
  // calls; it is only ever sent back to Orqestra AI, which passes it on only to the model that made it.
  // carryModel: the model that made it; it goes back only to that model (another model, even from the same company,
  // cannot read it).
  | { role: "assistant"; content: string; toolCalls: ToolCall[]; carry?: unknown[]; carryModel?: string }
  | { role: "tool"; toolCallId: string; name: string; content: string };

// Tokens and money one model turn used. chargedMicros: what Orqestra AI charged (micro-dollars), when it says so.
export interface TurnUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  cachedInputTokens: number | null;
  chargedMicros: number | null;
  // The counts were partly estimated by the gateway.
  estimated: boolean;
}

export interface ModelTurn {
  text: string;
  toolCalls: ToolCall[];
  // stop, tool_calls, length, content_filter, or what the provider said.
  finish: string;
  usage: TurnUsage | null;
  // See EngineMessage: kept with the answer and sent back with it.
  carry?: unknown[];
}

export interface TurnRequest {
  model: string;
  system: string;
  messages: EngineMessage[];
  tools: ToolSpec[];
  // A reasoning level the model takes (from its list), or null for its default.
  reasoning: string | null;
  maxTokens: number;
  // Sent to Orqestra AI so its usage is recorded per agent and per task (ignored by other providers).
  metadata: { agent?: string; task?: string; project_id?: string; run_id?: string; run_budget_micros?: number };
  signal: AbortSignal;
  // Each piece of text as it streams in.
  onText?: (text: string) => void;
}

// One provider, in the standard: one model turn at a time. Throws ModelError when the provider refuses or fails.
export interface ModelClient {
  readonly name: string;
  turn(request: TurnRequest): Promise<ModelTurn>;
}

export type ModelErrorKind = "auth" | "limit" | "budget" | "refused" | "unreachable" | "broken" | "cancelled";

export class ModelError extends Error {
  // code: the provider's own error code when it sent one (Orqestra AI: run_budget, project_budget, ...).
  constructor(message: string, readonly kind: ModelErrorKind, readonly status: number | null = null, readonly code: string | null = null) {
    super(message);
  }
}

// What a model can do (the gateway's /models list, or what the person's connection is known to support).
export interface ModelAbilities {
  tools: boolean;
  vision: boolean;
  pdf: boolean;
  reasoning: boolean;
  // The reasoning levels it takes, when the service lists them (Orqestra AI's /models).
  efforts?: string[];
  // The AI company's API behind it, when known: "messages", "chat" or "responses".
  api?: string;  // Days its AI company must keep the requests (Claude Fable 5.2: 30), when the gateway says so.
  retentionDays?: number;
}

export const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;

// The arguments of a tool call as an object; a broken JSON text gives null (the tool then says so to the model).
export function parseArguments(text: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(text || "{}") as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

// ---- OpenAI Chat Completions --------------------------------------------------------------------------------

// carry: hand back what Orqestra AI asked to get back (only for Orqestra AI; other services would refuse the field),
// and only to the model that made it (`model`: the model this request goes to).
export function openAIMessages(system: string, messages: EngineMessage[], opts: { carry?: boolean; model?: string } = {}): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = system ? [{ role: "system", content: system }] : [];
  for (const m of messages) {
    if (m.role === "user") out.push({ role: "user", content: m.content });
    else if (m.role === "assistant") out.push({ role: "assistant", content: m.content || null, ...(m.toolCalls.length ? { tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.arguments || "{}" } })) } : {}), ...(opts.carry && m.carry?.length && m.carryModel && m.carryModel === opts.model ? { orqestra_reasoning: m.carry } : {}) });
    else out.push({ role: "tool", tool_call_id: m.toolCallId, content: m.content || "(no output)" });
  }
  return out;
}

export function openAITools(tools: ToolSpec[]): Record<string, unknown>[] {
  return tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } }));
}

// Gathers a streamed Chat Completions answer: text, tool calls by index, the finish reason and the usage.
export class OpenAIStream {
  text = "";
  finish: string | null = null;
  usage: TurnUsage | null = null;
  error: string | null = null;
  // Orqestra AI's encrypted reasoning for this answer (see EngineMessage).
  carry: unknown[] = [];
  private calls = new Map<number, ToolCall>();

  add(json: Record<string, unknown>, onText?: (t: string) => void): void {
    if (json.error) {
      const e = json.error as { message?: unknown };
      this.error = typeof e.message === "string" ? e.message : "The answer broke off.";
      return;
    }
    const choice = (Array.isArray(json.choices) ? json.choices[0] : null) as Record<string, unknown> | null;
    const delta = (choice?.delta ?? choice?.message ?? {}) as Record<string, unknown>;
    if (typeof delta.content === "string" && delta.content) {
      this.text += delta.content;
      onText?.(delta.content);
    }
    if (Array.isArray(delta.orqestra_reasoning)) this.carry.push(...(delta.orqestra_reasoning as unknown[]));
    const calls = Array.isArray(delta.tool_calls) ? (delta.tool_calls as Record<string, unknown>[]) : [];
    calls.forEach((c, i) => {
      const f = (c.function ?? {}) as Record<string, unknown>;
      const index = typeof c.index === "number" ? c.index : i;
      const known = this.calls.get(index);
      if (!known) this.calls.set(index, { id: typeof c.id === "string" ? c.id : `call_${index}`, name: typeof f.name === "string" ? f.name : "", arguments: typeof f.arguments === "string" ? f.arguments : "" });
      else {
        if (typeof f.name === "string" && !known.name) known.name = f.name;
        if (typeof f.arguments === "string") known.arguments += f.arguments;
      }
    });
    if (typeof choice?.finish_reason === "string") this.finish = choice.finish_reason;
    if (json.usage) {
      const u = json.usage as Record<string, unknown>;
      const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);
      const o = (json.orqestra ?? {}) as Record<string, unknown>;
      this.usage = {
        inputTokens: n(u.prompt_tokens), outputTokens: n(u.completion_tokens), cachedInputTokens: n((u.prompt_tokens_details as Record<string, unknown> | undefined)?.cached_tokens),
        chargedMicros: n(o.charged_micros), estimated: o.estimated === true,
      };
    }
  }

  toolCalls(): ToolCall[] {
    return [...this.calls.entries()].sort((a, b) => a[0] - b[0]).map(([, c]) => c).filter((c) => c.name);
  }
}

// ---- Anthropic Messages -------------------------------------------------------------------------------------

type Block = Record<string, unknown>;

// Tool results go in a user turn and turns of the same role are joined (Anthropic needs them in turn).
export function anthropicMessages(messages: EngineMessage[]): { role: "user" | "assistant"; content: Block[] }[] {
  const out: { role: "user" | "assistant"; content: Block[] }[] = [];
  const push = (role: "user" | "assistant", blocks: Block[]) => {
    if (!blocks.length) return;
    const prev = out[out.length - 1];
    if (prev && prev.role === role) prev.content.push(...blocks);
    else out.push({ role, content: blocks });
  };
  for (const m of messages) {
    if (m.role === "user") push("user", [{ type: "text", text: m.content }]);
    else if (m.role === "assistant") push("assistant", [...(m.content ? [{ type: "text", text: m.content }] : []), ...m.toolCalls.map((c) => ({ type: "tool_use", id: c.id, name: c.name, input: parseArguments(c.arguments) ?? {} }))]);
    else push("user", [{ type: "tool_result", tool_use_id: m.toolCallId, content: m.content || "(no output)" }]);
  }
  return out;
}

export function anthropicTools(tools: ToolSpec[]): Record<string, unknown>[] {
  return tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
}

const STOPS: Record<string, string> = { end_turn: "stop", stop_sequence: "stop", max_tokens: "length", tool_use: "tool_calls", refusal: "content_filter" };

// Gathers a streamed Messages answer.
export class AnthropicStream {
  text = "";
  finish: string | null = null;
  error: string | null = null;
  private input: number | null = null;
  private cached: number | null = null;
  private output: number | null = null;
  private blocks = new Map<number, ToolCall>();

  add(json: Record<string, unknown>, onText?: (t: string) => void): void {
    const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);
    if (json.type === "message_start") {
      const u = ((json.message as Record<string, unknown> | undefined)?.usage ?? {}) as Record<string, unknown>;
      this.cached = (n(u.cache_read_input_tokens) ?? 0) + (n(u.cache_creation_input_tokens) ?? 0);
      this.input = (n(u.input_tokens) ?? 0) + this.cached;
    } else if (json.type === "content_block_start") {
      const b = (json.content_block ?? {}) as Record<string, unknown>;
      if (b.type === "tool_use" && typeof b.id === "string" && typeof b.name === "string") this.blocks.set(n(json.index) ?? this.blocks.size, { id: b.id, name: b.name, arguments: "" });
    } else if (json.type === "content_block_delta") {
      const d = (json.delta ?? {}) as Record<string, unknown>;
      if (d.type === "text_delta" && typeof d.text === "string") {
        this.text += d.text;
        onText?.(d.text);
      } else if (d.type === "input_json_delta" && typeof d.partial_json === "string") {
        const c = this.blocks.get(n(json.index) ?? -1);
        if (c) c.arguments += d.partial_json;
      }
    } else if (json.type === "message_delta") {
      const u = (json.usage ?? {}) as Record<string, unknown>;
      if (n(u.output_tokens) !== null) this.output = n(u.output_tokens);
      const stop = (json.delta as Record<string, unknown> | undefined)?.stop_reason;
      if (typeof stop === "string") this.finish = STOPS[stop] ?? "stop";
    } else if (json.type === "error") {
      const e = (json.error ?? {}) as { message?: unknown };
      this.error = typeof e.message === "string" ? e.message : "The answer broke off.";
    }
  }

  usage(): TurnUsage | null {
    if (this.input === null && this.output === null) return null;
    return { inputTokens: this.input, outputTokens: this.output, cachedInputTokens: this.cached, chargedMicros: null, estimated: false };
  }

  toolCalls(): ToolCall[] {
    return [...this.blocks.entries()].sort((a, b) => a[0] - b[0]).map(([, c]) => c);
  }
}
