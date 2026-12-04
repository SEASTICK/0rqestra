import type { TurnUsage } from "./standard";

// The limits of one Tool Engine run, shared by every agent in it: model turns, money (what Orqestra AI charged),
// tokens and time. A run stops cleanly when one is reached: each agent finishes its current step and reports.
// Usage is also counted per agent and per task, so the person sees what each cost.

export interface RunLimits {
  // Model turns, all agents together.
  maxTurns: number;
  // Micro-dollars charged by Orqestra AI (0.000001 USD); null: no money limit (the person's own connection).
  maxMicros: number | null;
  // Tokens, input and output together; a limit for connections that report no money.
  maxTokens: number;
  maxMs: number;
  // Agents working at the same time.
  maxParallel: number;
  // Agents in the whole run (the lead included).
  maxAgents: number;
}

export const DEFAULT_LIMITS: RunLimits = { maxTurns: 200, maxMicros: 2_000_000, maxTokens: 6_000_000, maxMs: 60 * 60_000, maxParallel: 4, maxAgents: 12 };

export interface UsageLine {
  agentId: string;
  agentName: string;
  taskId: string;
  model: string;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  chargedMicros: number;
  // Some turns reported no usage, or only estimated usage: the totals are a lower bound or partly estimated.
  incomplete: boolean;
  estimated: boolean;
}

export class RunBudget {
  readonly startedAt: number;
  turns = 0;
  tokens = 0;
  micros = 0;
  private lines = new Map<string, UsageLine>();

  constructor(readonly limits: RunLimits, private readonly now: () => number = Date.now) {
    this.startedAt = now();
  }

  // Why the run may not take another turn, or null.
  stopReason(): string | null {
    if (this.turns >= this.limits.maxTurns) return `The run's limit of ${this.limits.maxTurns} model turns is reached.`;
    if (this.limits.maxMicros !== null && this.micros >= this.limits.maxMicros) return `The run's budget of $${(this.limits.maxMicros / 1_000_000).toFixed(2)} is used up.`;
    if (this.tokens >= this.limits.maxTokens) return `The run's limit of ${this.limits.maxTokens.toLocaleString("en-US")} tokens is reached.`;
    if (this.now() - this.startedAt >= this.limits.maxMs) return `The run's time limit of ${Math.round(this.limits.maxMs / 60_000)} minutes is reached.`;
    return null;
  }

  turnStarted(): void {
    this.turns += 1;
  }

  record(agent: { id: string; name: string; taskId: string }, model: string, usage: TurnUsage | null): void {
    const key = `${agent.id}\n${agent.taskId}\n${model}`;
    const line = this.lines.get(key) ?? { agentId: agent.id, agentName: agent.name, taskId: agent.taskId, model, turns: 0, inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, chargedMicros: 0, incomplete: false, estimated: false };
    line.turns += 1;
    if (!usage || usage.inputTokens === null || usage.outputTokens === null) line.incomplete = true;
    if (usage?.estimated) line.estimated = true;
    line.inputTokens += usage?.inputTokens ?? 0;
    line.outputTokens += usage?.outputTokens ?? 0;
    line.cachedInputTokens += usage?.cachedInputTokens ?? 0;
    line.chargedMicros += usage?.chargedMicros ?? 0;
    this.lines.set(key, line);
    this.tokens += (usage?.inputTokens ?? 0) + (usage?.outputTokens ?? 0);
    this.micros += usage?.chargedMicros ?? 0;
  }

  usage(): UsageLine[] {
    return [...this.lines.values()];
  }

  totals(): { inputTokens: number; outputTokens: number; cachedInputTokens: number; chargedMicros: number; incomplete: boolean; estimated: boolean } {
    const all = this.usage();
    return {
      inputTokens: all.reduce((n, l) => n + l.inputTokens, 0), outputTokens: all.reduce((n, l) => n + l.outputTokens, 0), cachedInputTokens: all.reduce((n, l) => n + l.cachedInputTokens, 0),
      chargedMicros: all.reduce((n, l) => n + l.chargedMicros, 0), incomplete: all.some((l) => l.incomplete), estimated: all.some((l) => l.estimated),
    };
  }
}
