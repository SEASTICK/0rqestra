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
  // How many levels of agents may start agents: 1, only the lead delegates; 2, the lead's workers may also start
  // their own (a sub-agent cannot). Raised only together with maxAgents and the budget.
  maxDepth: number;
}

export const DEFAULT_LIMITS: RunLimits = { maxTurns: 200, maxMicros: 2_000_000, maxTokens: 6_000_000, maxMs: 60 * 60_000, maxParallel: 4, maxAgents: 12, maxDepth: 2 };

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

// What one model turn may use at most, held while it runs (see RunBudget.reserve).
export interface Reservation {
  readonly id: number;
  // The most output tokens the turn may ask for.
  readonly maxOutput: number;
  readonly tokens: number;
  readonly micros: number;
}

// The least output worth a turn: with less room than this, the run stops instead of starting a turn it cannot finish.
export const MIN_OUTPUT = 1000;

export class RunBudget {
  readonly startedAt: number;
  turns = 0;
  tokens = 0;
  micros = 0;
  private lines = new Map<string, UsageLine>();
  // Turns that are running, with what each may still use. Counted together with what is used, so agents working at
  // the same time can never go over a limit together.
  private open = new Map<number, Reservation>();
  private nextId = 1;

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

  // Before a turn: hold the most it can use. inputTokens is a generous estimate of what is sent; prices are USD per
  // million tokens (that is, micro-dollars per token), null when unknown. The turn's output is cut to what is left;
  // when not even MIN_OUTPUT is left the turn is refused, with the reason. A turn counts once it is reserved.
  reserve(o: { inputTokens: number; maxOutput: number; inputPrice?: number | null; outputPrice?: number | null }): Reservation | { refused: string } {
    const reason = this.stopReason();
    if (reason) return { refused: reason };
    let heldTokens = 0;
    let heldMicros = 0;
    for (const r of this.open.values()) {
      heldTokens += r.tokens;
      heldMicros += r.micros;
    }
    const input = Math.max(0, Math.ceil(o.inputTokens));
    const byTokens = this.limits.maxTokens - this.tokens - heldTokens - input;
    const priced = typeof o.inputPrice === "number" && typeof o.outputPrice === "number" && o.outputPrice > 0;
    const byMoney = this.limits.maxMicros !== null && priced
      ? Math.floor((this.limits.maxMicros - this.micros - heldMicros - input * o.inputPrice!) / o.outputPrice!)
      : Infinity;
    const maxOutput = Math.min(o.maxOutput, byTokens, byMoney);
    if (maxOutput < Math.min(MIN_OUTPUT, o.maxOutput)) {
      return { refused: byMoney <= byTokens
        ? `The run's budget of $${(this.limits.maxMicros! / 1_000_000).toFixed(2)} is used up (counting the turns still running).`
        : `The run's limit of ${this.limits.maxTokens.toLocaleString("en-US")} tokens is reached (counting the turns still running).` };
    }
    const r: Reservation = { id: this.nextId++, maxOutput, tokens: input + maxOutput, micros: priced ? Math.ceil(input * o.inputPrice! + maxOutput * o.outputPrice!) : 0 };
    this.open.set(r.id, r);
    this.turns += 1;
    return r;
  }

  // After the turn, whatever happened: the hold goes. What was used is recorded with record(); for the limits, a turn
  // that reported no usage (or no charge, when it was priced) counts as if it used all it held.
  release(r: Reservation, usage: TurnUsage | null): void {
    this.open.delete(r.id);
    if (!usage || usage.inputTokens === null || usage.outputTokens === null) this.tokens += r.tokens;
    if (r.micros > 0 && typeof usage?.chargedMicros !== "number") this.micros += r.micros;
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

  // For the run journal: what the run has used so far.
  snapshot(): { turns: number; tokens: number; micros: number; elapsedMs: number } {
    return { turns: this.turns, tokens: this.tokens, micros: this.micros, elapsedMs: this.now() - this.startedAt };
  }

  // A resumed run goes on with what it had used: its money, tokens and turns count against the limits again. Its time
  // limit starts over, since the time it stood still is not work.
  restore(used: { turns: number; tokens: number; micros: number }, lines: UsageLine[]): void {
    this.turns = used.turns;
    this.tokens = used.tokens;
    this.micros = used.micros;
    for (const l of lines) this.lines.set(`${l.agentId}\n${l.taskId}\n${l.model}`, { ...l });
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
