import { EventQueue, type ChatEvent, type ChatHandle, type ChatRequest, type ChatTurn, type FailureReason, type Usage } from "../providers/types";
import type { UsageLine } from "./budget";
import { ToolEngine, type EngineEvent, type EngineOptions, type EngineResult } from "./engine";
import type { Approver } from "./permissions";
import type { OfferedModel } from "./router";
import type { ModelClient, ModelErrorKind } from "./standard";
import { commandSandbox } from "./command-sandbox";
import { GuardError } from "./guard";

// Work directly with the Tool Engine: what an API model (Orqestra AI, or the person's own connection) does when the
// chat's Work directly is on, as Claude Code and Codex do with their own tools. The engine's progress becomes the
// chat's events: each step as a line, the lead's words as they come, and at the end its summary with who did what
// and what it cost.

export interface DirectOptions {
  client: ModelClient;
  models: OfferedModel[];
  approve: Approver;
  // Orqestra AI: the project id the gateway records (shared budgets). Absent for a connection.
  projectId?: string | null;
  qualityFirst?: boolean;
  limits?: EngineOptions["limits"];
  // For tests.
  engine?: Partial<EngineOptions>;
}

const FAILURES: Record<ModelErrorKind, FailureReason> = { auth: "not_signed_in", limit: "usage_limit", budget: "usage_limit", refused: "provider_error", unreachable: "provider_error", broken: "provider_error", cancelled: "provider_error" };

export function dollars(micros: number): string {
  return micros > 0 && micros < 10_000 ? "under $0.01" : `$${(micros / 1_000_000).toFixed(2)}`;
}

// Who worked on what, and what it cost: one line per agent.
export function teamLines(usage: UsageLine[], charged: boolean): string[] {
  const by = new Map<string, UsageLine & { models: Set<string> }>();
  for (const l of usage) {
    const key = `${l.agentName}\n${l.taskId}`;
    const prev = by.get(key);
    if (!prev) by.set(key, { ...l, models: new Set([l.model]) });
    else {
      prev.turns += l.turns; prev.inputTokens += l.inputTokens; prev.outputTokens += l.outputTokens; prev.chargedMicros += l.chargedMicros;
      prev.incomplete ||= l.incomplete; prev.estimated ||= l.estimated; prev.models.add(l.model);
    }
  }
  return [...by.values()].map((l) => `- ${l.agentName} (${[...l.models].join(", ")}): ${l.turns} ${l.turns === 1 ? "step" : "steps"}, ${(l.inputTokens + l.outputTokens).toLocaleString("en-US")} tokens${charged ? `, ${dollars(l.chargedMicros)}` : ""}${l.incomplete ? " (not every step reported its usage)" : l.estimated ? " (partly estimated)" : ""}`);
}

export function resultText(r: EngineResult, charged: boolean): string {
  const head = r.status === "limit" ? `**Stopped at the run's limit.** ${r.summary}` : r.status === "blocked" ? `**Not finished.** ${r.summary}` : r.summary;
  const lines = teamLines(r.usage, charged);
  const total = charged ? ` Total: ${dollars(r.totals.chargedMicros)}${r.totals.estimated ? " (partly estimated)" : ""}.` : "";
  return lines.length > 1 || charged ? `${head}\n\n**Who worked on it**${total}\n${lines.join("\n")}` : head;
}

// The goal for the lead: the person's message, with the last turns of the conversation for context.
export function goalFor(history: ChatTurn[], text: string): string {
  const recent = history.slice(-8).map((t) => `${t.role === "user" ? "Person" : "Orqestra"}: ${t.text.slice(0, 2000)}`).join("\n\n");
  return `${recent ? `The conversation so far (for context):\n${recent}\n\n` : ""}The person's request now:\n${text}`;
}

export function directWork(request: ChatRequest, o: DirectOptions): ChatHandle {
  const queue = new EventQueue<ChatEvent>();
  let engine: ToolEngine | null = null;
  let stopped = false;
  let text = "";
  const push = (t: string) => {
    text += t;
    queue.push({ type: "delta", text: t });
  };
  let atLineStart = true;
  const onEvent = (e: EngineEvent) => {
    if (e.type === "text") {
      push(e.text);
      atLineStart = e.text.endsWith("\n");
    } else if (e.type === "step") {
      push(`${atLineStart ? "" : "\n"}${e.text}${e.name === "Lead" ? "" : ` · ${e.name}`}\n`);
      atLineStart = true;
    } else if (e.type === "agent") {
      queue.push({ type: "agent", agent: { id: e.agentId, parentId: e.parentId, depth: e.depth, name: e.name, role: e.role, kind: e.kind, model: e.model, task: e.task, status: e.status } });
    }
    if (e.type === "agent" && e.name !== "Lead") {
      const line = e.status === "working" ? `**${e.name}** starts on ${e.model}.` : `**${e.name}** ${e.status === "done" ? "is done" : `stopped (${e.status})`}.`;
      push(`${atLineStart ? "" : "\n"}\n${line}\n\n`);
      atLineStart = true;
    }
  };
  void (async () => {
    const folder = request.workFolder;
    if (!folder) {
      queue.push({ type: "failed", reason: "provider_error", message: "Working directly needs a project folder.", text: "" });
      queue.end();
      return;
    }
    const goal = goalFor(request.history, request.text);
    try {
      const box = request.workCommands ? commandSandbox() : { sandbox: null, policy: "preferred" as const };
      engine = new ToolEngine({
        sandbox: box.sandbox, sandboxPolicy: box.policy,
        folder, goal, ...(o.qualityFirst ? { currentRequest: request.text, qualityFirst: true } : {}), client: o.client, models: o.models, leadModel: request.model && request.model !== "auto" && request.model !== "default" ? request.model : null,
        commands: Boolean(request.workCommands), browse: Boolean(request.workBrowser), approve: o.approve, projectId: o.projectId ?? null, ...(o.limits ? { limits: o.limits } : {}),
        ...(request.memory?.length ? { memory: request.memory } : {}), ...(request.router ? { router: request.router } : {}), onEvent, ...o.engine,
      });
    } catch (error) {
      queue.push({ type: "failed", reason: "provider_error", message: error instanceof GuardError ? error.message : "The project folder could not be opened.", text: "" });
      queue.end();
      return;
    }
    if (stopped) engine.stop();
    queue.push({ type: "started", model: request.model ?? null });
    const r = await engine.run();
    const charged = r.usage.some((l) => l.chargedMicros > 0);
    const usage: Usage = { inputTokens: r.totals.inputTokens, outputTokens: r.totals.outputTokens, cachedInputTokens: r.totals.cachedInputTokens, ...(charged ? { chargedMicros: r.totals.chargedMicros } : {}) };
    if (r.status === "stopped" || stopped) queue.push({ type: "cancelled", text });
    else if (r.status === "failed") queue.push({ type: "failed", reason: FAILURES[r.failure?.kind ?? "broken"], message: r.summary, text });
    else queue.push({ type: "completed", text: `${text.trim() ? `${text.trim()}\n\n` : ""}${resultText(r, charged)}`, usage, limits: [] });
    queue.end();
  })();
  return {
    events: queue,
    stop: () => {
      stopped = true;
      engine?.stop();
    },
  };
}
