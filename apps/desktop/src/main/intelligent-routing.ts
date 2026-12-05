import fs from "node:fs";
import path from "node:path";

export type RoutingNeed = "light" | "standard" | "strong";
export type RoutingSurface = "chat" | "team" | "tool-engine";
export type RoutingTaskType = "chat" | "writing" | "research" | "code" | "test" | "security" | "data" | "design" | "other";

export interface RoutingTask {
  surface: RoutingSurface;
  text?: string;
  role?: string;
  deliverables?: number;
  dependencies?: number;
  acceptanceChecks?: number;
  review?: boolean;
  discovery?: boolean;
  panel?: boolean;
  attachments?: string[];
  requiredAbilities?: string[];
  retryLevel?: number;
  explicitNeed?: RoutingNeed;
}

export interface RouteAssessment {
  need: RoutingNeed;
  taskType: RoutingTaskType;
  score: number;
  reasons: string[];
}

export interface RoutingCandidate {
  provider: string;
  model: string;
  efforts?: string[];
  abilities?: string[];
  preferredAbilities?: string[];
  strengths?: RoutingTaskType[];
  tier?: RoutingNeed;
  inputPrice?: number | null;
  outputPrice?: number | null;
  quotaRemaining?: number | null;
  speedMs?: number | null;
  activeRequests?: number;
  requestsUsed?: number;
}

export interface RoutingChoice extends RouteAssessment {
  provider: string;
  model: string;
  effort: string | null;
  estimatedCostMicros: number | null;
}

interface OutcomeAggregate {
  provider: string;
  model: string;
  taskType: RoutingTaskType;
  need: RoutingNeed;
  calls: number;
  passed: number;
  failed: number;
  qualityRejected: number;
  retryCount: number;
  costMicros: number;
  costSamples: number;
  elapsedMs: number;
  elapsedSamples: number;
  updatedAt: number;
}

export interface RoutingOutcome {
  provider: string;
  model: string;
  task: RoutingTask;
  passed: boolean;
  qualityRejected?: boolean;
  retryCount?: number;
  costMicros?: number | null;
  elapsedMs?: number | null;
}

const TIERS: RoutingNeed[] = ["light", "standard", "strong"];
const tierValue = (need: RoutingNeed): number => TIERS.indexOf(need);
const word = (value: string, names: string): boolean => new RegExp("(?:^|[^a-z])(?:" + names + ")(?:[^a-z]|$)", "i").test(value);

export function modelTier(model: string): RoutingNeed {
  return word(model, "haiku|mini|nano|flash|lite|small|spark") ? "light" : word(model, "opus|pro|ultra|max|large|high") ? "strong" : "standard";
}

export function offeredModelTier(model: Pick<RoutingCandidate, "model" | "outputPrice">, offers: Pick<RoutingCandidate, "model" | "outputPrice">[]): RoutingNeed {
  const named = modelTier(model.model);
  if (named !== "standard") return named;
  const priced = [...offers].filter((offer) => typeof offer.outputPrice === "number").sort((a, b) => a.outputPrice! - b.outputPrice!);
  if (priced.length < 2) return named;
  const at = priced.findIndex((offer) => offer.model === model.model);
  return at === 0 ? "light" : at === priced.length - 1 ? "strong" : "standard";
}

function taskTypeOf(text: string): RoutingTaskType {
  if (word(text, "security|privacy|authentication|authorization|encryption|compliance|säkerhet|integritet|autentisering")) return "security";
  if (word(text, "database|sql|migration|schema|data|databas|migrering")) return "data";
  if (word(text, "test|tests|pytest|vitest|jest|verify|verification|testa|tester|verifiera")) return "test";
  if (word(text, "design|layout|color|colour|button|spacing|css|style|designa|färg|knapp|layout|mellanrum") && !word(text, "bug|bugg|debug|error|exception|typeerror|api|function|funktion|typescript|javascript|python|compile|refactor|programmera|kod")) return "design";
  if (word(text, "build|develop|create|implement|utveckla|bygg|skapa") && word(text, "app|application|website|webapp|mobilapp")) return "code";
  if (word(text, "code|coding|bug|bugg[a-z]*|debug|stacktrace|typeerror|exception|error|function|script|api|compile|refactor|typescript|javascript|python|rust|kod|programmera|funktion|implement|```")) return "code";
  if (word(text, "build (a |an )?(web |desktop |mobile )?app|develop an app|bygg (en )?app|utveckla en app")) return "code";
  if (word(text, "research|investigate|compare|sources|research|undersök|jämför|källor")) return "research";
  if (word(text, "write|rewrite|draft|essay|email|summarize|translate|story|poem|plan|study|skriv|mejl|uppsats|sammanfatta|översätt|planera|studievecka|studera")) return "writing";
  if (!text.trim()) return "other";
  return "chat";
}

export function assessTask(task: RoutingTask): RouteAssessment {
  const text = task.text ?? "";
  const lower = text.toLowerCase();
  const taskType = taskTypeOf(text);
  const reasons: string[] = [];
  let score = 0;
  if (task.explicitNeed) {
    score = tierValue(task.explicitNeed);
    reasons.push("explicit task requirement");
  } else {
    if (taskType === "security" || taskType === "data") { score += 2; reasons.push("high-impact security or data work"); }
    if (taskType === "test") { score += 1; reasons.push("verification work"); }
    if (taskType === "writing" || taskType === "research") { score += 1; reasons.push("substantive writing or research"); }
    if (taskType === "code") {
      score += 1;
      reasons.push("code change");
      if ((word(lower, "build|develop|create|implement|utveckla|bygg|skapa") && word(lower, "app|application|website|webapp|mobilapp")) || word(lower, "multiple agents|parallel agents|new application|ny applikation")) { score += 1; reasons.push("substantial implementation"); }
      if (word(lower, "bugg[a-z]*|bug|debug|stacktrace|typeerror|exception|error|race condition|deadlock|regression|kraschar|felsök|databas|migration|migrering")) {
        score += 1;
        reasons.push("diagnosis or stateful code change");
      }
      if (word(lower, "change|adjust|rename|color|colour|spacing|button label|copy|text|färg|knapptext|mellanrum|byt namn|justera")) score -= 1;
    }
    if (task.deliverables !== undefined && task.deliverables >= 3) { score += 1; reasons.push("multiple deliverables"); }
    if (task.dependencies !== undefined && task.dependencies >= 2) { score += 1; reasons.push("dependent subtasks"); }
    if (task.acceptanceChecks !== undefined && task.acceptanceChecks >= 2) { score += 1; reasons.push("multiple acceptance checks"); }
    if (task.review) { score += 1; reasons.push("review required"); }
    if (task.panel) { score += 2; reasons.push("independent panel review"); }
    if (task.discovery) { score += 1; reasons.push("repository or domain discovery"); }
    if (task.requiredAbilities?.includes("vision") || task.attachments?.some((a) => a === "image" || a === "pdf")) { score += 1; reasons.push("attached visual or document context"); }
    // Prompt size alone does not raise model strength.
  }
  const retryLevel = Math.max(0, Math.min(2, Math.floor(task.retryLevel ?? 0)));
  if (retryLevel) { score += retryLevel; reasons.push("quality retry escalation"); }
  const need: RoutingNeed = score <= 0 ? "light" : score >= 2 ? "strong" : "standard";
  return { need, taskType, score, reasons };
}

function effortFor(candidate: RoutingCandidate, need: RoutingNeed): string | null {
  const efforts = candidate.efforts ?? [];
  const preferred = need === "strong" ? ["high", "xhigh", "max", "medium"] : need === "light" ? ["low", "minimal", "medium"] : ["medium", "low", "high"];
  return preferred.find((effort) => efforts.includes(effort)) ?? null;
}

function estimatedCost(task: RoutingTask, candidate: RoutingCandidate): number | null {
  if (typeof candidate.inputPrice !== "number" || typeof candidate.outputPrice !== "number") return null;
  const inputTokens = Math.max(200, Math.ceil((task.text?.length ?? 0) / 3));
  const outputTokens = 500;
  // Prices are USD per million tokens; multiplying tokens by that rate yields micro-dollars.
  return Math.ceil(inputTokens * candidate.inputPrice + outputTokens * candidate.outputPrice);
}

export class RoutingTelemetry {
  private readonly aggregates = new Map<string, OutcomeAggregate>();
  constructor(private readonly filePath?: string, private readonly now: () => number = Date.now) {
    this.load();
  }

  private key(provider: string, model: string, type: RoutingTaskType, need: RoutingNeed): string {
    return [provider, model, type, need].join("\u001f");
  }

  private load(): void {
    if (!this.filePath) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as { version?: number; entries?: OutcomeAggregate[] };
      if (parsed.version !== 1 || !Array.isArray(parsed.entries)) return;
      for (const item of parsed.entries.slice(-2000)) {
        if (typeof item.provider === "string" && typeof item.model === "string" && Number.isFinite(item.calls)) this.aggregates.set(this.key(item.provider, item.model, item.taskType, item.need), item);
      }
    } catch { /* a missing or invalid local metrics file never blocks routing */ }
  }

  private save(): void {
    if (!this.filePath) return;
    const temp = this.filePath + ".tmp";
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.writeFileSync(temp, JSON.stringify({ version: 1, entries: [...this.aggregates.values()] }), { encoding: "utf8", mode: 0o600 });
      fs.renameSync(temp, this.filePath);
    } catch {
      try { fs.rmSync(temp, { force: true }); } catch { /* best effort only */ }
    }
  }

  profile(provider: string, model: string, type: RoutingTaskType): { samples: number; passRate: number; qualityRejections: number; retries: number; averageCostMicros: number | null; averageElapsedMs: number | null } | null {
    const entries = [...this.aggregates.values()].filter((entry) => entry.provider === provider && entry.model === model && entry.taskType === type);
    const calls = entries.reduce((sum, entry) => sum + entry.calls, 0);
    if (!calls) return null;
    const costSamples = entries.reduce((sum, entry) => sum + entry.costSamples, 0);
    const elapsedSamples = entries.reduce((sum, entry) => sum + entry.elapsedSamples, 0);
    return {
      samples: calls,
      passRate: entries.reduce((sum, entry) => sum + entry.passed, 0) / calls,
      qualityRejections: entries.reduce((sum, entry) => sum + entry.qualityRejected, 0),
      retries: entries.reduce((sum, entry) => sum + entry.retryCount, 0),
      averageCostMicros: costSamples ? entries.reduce((sum, entry) => sum + entry.costMicros, 0) / costSamples : null,
      averageElapsedMs: elapsedSamples ? entries.reduce((sum, entry) => sum + entry.elapsedMs, 0) / elapsedSamples : null,
    };
  }

  record(outcome: RoutingOutcome): void {
    const assessment = assessTask(outcome.task);
    const key = this.key(outcome.provider, outcome.model, assessment.taskType, assessment.need);
    const entry = this.aggregates.get(key) ?? { provider: outcome.provider, model: outcome.model, taskType: assessment.taskType, need: assessment.need, calls: 0, passed: 0, failed: 0, qualityRejected: 0, retryCount: 0, costMicros: 0, costSamples: 0, elapsedMs: 0, elapsedSamples: 0, updatedAt: this.now() };
    entry.calls += 1;
    if (outcome.passed) entry.passed += 1; else entry.failed += 1;
    if (outcome.qualityRejected) entry.qualityRejected += 1;
    entry.retryCount += Math.max(0, Math.floor(outcome.retryCount ?? 0));
    if (typeof outcome.costMicros === "number" && Number.isFinite(outcome.costMicros) && outcome.costMicros >= 0) { entry.costMicros += outcome.costMicros; entry.costSamples += 1; }
    if (typeof outcome.elapsedMs === "number" && Number.isFinite(outcome.elapsedMs) && outcome.elapsedMs >= 0) { entry.elapsedMs += outcome.elapsedMs; entry.elapsedSamples += 1; }
    entry.updatedAt = this.now();
    this.aggregates.set(key, entry);
    while (this.aggregates.size > 2000) this.aggregates.delete(this.aggregates.keys().next().value!);
    this.save();
  }
}

export class IntelligentRouter {
  constructor(readonly telemetry = new RoutingTelemetry()) {}

  assess(task: RoutingTask): RouteAssessment { return assessTask(task); }

  choose(task: RoutingTask, candidates: RoutingCandidate[], options: { budgetMicros?: number | null; avoid?: string[]; requiredAbilities?: string[] } = {}): RoutingChoice | null {
    const assessment = assessTask({ ...task, retryLevel: task.retryLevel ?? 0 });
    const avoid = new Set(options.avoid ?? []);
    const required = new Set([...(task.requiredAbilities ?? []), ...(options.requiredAbilities ?? [])]);
    const viable = candidates.filter((candidate) => !avoid.has(candidate.model) && [...required].every((ability) => (candidate.abilities ?? []).includes(ability)) && (candidate.quotaRemaining === undefined || candidate.quotaRemaining === null || candidate.quotaRemaining > 0));
    if (!viable.length) return null;
    const scored = viable.map((candidate) => {
      const tier = candidate.tier ?? modelTier(candidate.model);
      const cost = estimatedCost(task, candidate);
      if (options.budgetMicros !== undefined && options.budgetMicros !== null && cost !== null && cost > options.budgetMicros) return null;
      const profile = this.telemetry.profile(candidate.provider, candidate.model, assessment.taskType);
      const observedCost = cost ?? profile?.averageCostMicros ?? null;
      const observedSpeed = candidate.speedMs ?? profile?.averageElapsedMs ?? null;
      const costScore = observedCost === null ? 0 : Math.log10(1 + observedCost) * 2;
      const speedScore = observedSpeed === null ? 0 : Math.min(observedSpeed / 1000, 60) * 0.2;
      const quotaScore = candidate.quotaRemaining === null || candidate.quotaRemaining === undefined ? 0 : (100 - Math.max(0, Math.min(100, candidate.quotaRemaining))) * 1.2;
      const outcomeScore = profile && profile.samples >= 3 ? (0.8 - profile.passRate) * 80 : 0;
      const competenceScore = candidate.strengths?.includes(assessment.taskType) ? -55 : candidate.strengths?.length ? 20 : 0;
      const modalityScore = [...required].some((ability) => (candidate.preferredAbilities ?? []).includes(ability)) ? -140 : 0;
      const activeScore = Math.max(0, candidate.activeRequests ?? 0) * 100;
      const usageScore = Math.max(0, candidate.requestsUsed ?? 0) * 8;
      const score = Math.abs(tierValue(tier) - tierValue(assessment.need)) * 30 + competenceScore + modalityScore + costScore + speedScore + quotaScore + outcomeScore + activeScore + usageScore;
      return { candidate, score, cost };
    }).filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
    scored.sort((a, b) => a.score - b.score || a.candidate.provider.localeCompare(b.candidate.provider) || a.candidate.model.localeCompare(b.candidate.model));
    const best = scored[0];
    if (!best) return null;
    return { ...assessment, provider: best.candidate.provider, model: best.candidate.model, effort: effortFor(best.candidate, assessment.need), estimatedCostMicros: best.cost };
  }

  record(outcome: RoutingOutcome): void { this.telemetry.record(outcome); }
}
