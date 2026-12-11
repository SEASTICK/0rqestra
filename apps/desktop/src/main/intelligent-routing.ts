// The one router behind every automatic model choice: the chat, the team (Teams) and the Tool Engine all ask it.
//
// 1. assessTask reads the task (its words, deliverables, dependencies, checks, attachments, retries) and sets the
//    quality it needs, on the 1-5 scale of model-profiles.ts.
// 2. choose looks at every model and reasoning level that could do it and takes the cheapest one expected to reach
//    that quality. Expected quality comes from the model's profile, adjusted by the reasoning level and by verified
//    outcomes on this computer. Only when no model is expected to reach it does the strongest one win. The dearest
//    model is never assumed to be the best.
// 3. record keeps aggregate outcomes per model and kind of task: whether the call worked (technical) and, separately,
//    whether its result was verified (tests passed, a reviewer approved). Only verified outcomes count as quality.
//    Nothing of the prompt or the answer is kept.

import { routineArithmetic } from "./quality-policy";
import { presentationNeed } from "./visual-format";
import fs from "node:fs";
import path from "node:path";
import { profileOf } from "./model-profiles";

export type RoutingNeed = "light" | "standard" | "strong";
export type RoutingSurface = "chat" | "team" | "tool-engine";
export type RoutingTaskType = "chat" | "writing" | "research" | "analysis" | "code" | "test" | "security" | "data" | "design" | "other";

export interface RoutingTask {
  surface: RoutingSurface;
  text?: string;
  // The person's message alone, when text also carries earlier turns for context (the chat).
  message?: string;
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
  // How long the answer is expected to be, in tokens, when the caller knows.
  expectedOutputTokens?: number;
  // Many steps with tools on its own (the Tool Engine's lead and workers): agentic skill counts too.
  agentic?: boolean;
  // Commercial automatic routing: quality first, proportional reasoning, cost second.
  qualityFirst?: boolean;
}

export interface RouteAssessment {
  need: RoutingNeed;
  taskType: RoutingTaskType;
  score: number;
  // The quality (1-5, see model-profiles.ts) a model must be expected to reach for this task.
  requiredQuality: number;
  reasons: string[];
  // How sure the rules are: "clear" (obviously simple, or several independent signs of hard work) or "uncertain"
  // (a cheap model may be asked to judge it, see adviseAssessment).
  certainty?: "clear" | "uncertain";
  // Complexity on a 1-5 scale, for the person (from the score, or the advisor's rating when it judged).
  complexity?: number;
  // Set when a cheap model judged an uncertain task: its rating and short reason.
  advice?: ComplexityAdvice | null;
}

// A cheap model's judgement of a task the rules were unsure about (see adviseAssessment).
export interface ComplexityAdvice {
  // 1 trivial, 2 simple, 3 moderate, 4 hard (multi-step expert reasoning), 5 very hard.
  level: number;
  why: string;
  model?: string | null;
  costMicros?: number | null;
  // The quick check's own call, as reported: its level, tokens and time (shown with the reply).
  effort?: string | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  elapsedMs?: number | null;
}

export interface RoutingCandidate {
  provider: string;
  model: string;
  // The reasoning levels the model takes (from Orqestra AI's /models, or the tool's own list). Empty: none to choose.
  efforts?: string[];
  abilities?: string[];
  preferredAbilities?: string[];
  strengths?: RoutingTaskType[];
  tier?: RoutingNeed;
  inputPrice?: number | null;
  outputPrice?: number | null;
  quotaRemaining?: number | null;
  // Days the AI company must keep the requests (Claude Fable 5.2: 30). null or absent: no such requirement stated.
  retentionDays?: number | null;
  speedMs?: number | null;
  activeRequests?: number;
  requestsUsed?: number;
}

export interface RoutingChoice extends RouteAssessment {
  provider: string;
  model: string;
  effort: string | null;
  estimatedCostMicros: number | null;
  expectedQuality: number;
  // Whether the choice is expected to reach the required quality (false: the strongest there is, still short).
  sufficient: boolean;
}

export interface RoutingOutcome {
  provider: string;
  model: string;
  task: RoutingTask;
  // The call itself worked: an answer came back (not an error, a limit or a stop).
  passed: boolean;
  // Whether the result was checked and held up: true (tests passed, review approved), false (tests failed, review
  // rejected), null or absent (not checked). Only this counts as quality.
  verified?: boolean | null;
  // Older callers: a rejected result. The same as verified: false.
  qualityRejected?: boolean;
  retryCount?: number;
  costMicros?: number | null;
  elapsedMs?: number | null;
}

interface OutcomeAggregate {
  provider: string;
  model: string;
  taskType: RoutingTaskType;
  need: RoutingNeed;
  calls: number;
  passed: number;
  failed: number;
  verified: number;
  verifiedPassed: number;
  qualityRejected: number;
  retryCount: number;
  costMicros: number;
  costSamples: number;
  elapsedMs: number;
  elapsedSamples: number;
  updatedAt: number;
}

const TIERS: RoutingNeed[] = ["light", "standard", "strong"];
const tierValue = (need: RoutingNeed): number => TIERS.indexOf(need);
// Whole words only ("gemini" is not "mini"); å, ä and ö are letters too.
const word = (value: string, names: string): boolean => new RegExp("(?:^|[^a-zåäö])(?:" + names + ")(?:[^a-zåäö]|$)", "i").test(value);
// Words that start with a stem, in any form: "härled" finds härled, härleda, härledningen.
const stem = (value: string, names: string): boolean => new RegExp("(?:^|[^a-zåäö])(?:" + names + ")", "i").test(value);
// A stem anywhere in a word. Swedish (and German, Dutch, Danish) writes compounds as one word, so "ekvation" must
// also be found in "differentialekvationen" and "formel" in "knäckningsformel". Only for stems too long and specific
// to turn up inside unrelated words.
const within = (value: string, names: string): boolean => new RegExp("(?:" + names + ")", "i").test(value);

// General vocabulary of mathematics, science and engineering, found inside compounds too. These name kinds of
// reasoning (an equation, a proof, a derivative), not topics: no person, formula or field is listed by name.
const TECHNICAL_STEMS = "ekvation|equation|formel|formul|derivat|integral|differential|matris|matrix|matrices|vektor|vector|eigen|egenvärde|egenvektor|sannolikhet|probabilit|statisti|teorem|theorem|lemma|axiom|algoritm|algorithm|polynom|logaritm|logarithm|koefficient|coefficient|gränsvärde|asymptot|konvergen|convergen|optimering|optimi[sz]ation|hypotes|hypothes|regression|varians|variance|kovarians|covarian|tensor|topolog|kvantmekan|quantum|termodynam|thermodynam|elasticitet|elasticity|hållfasthet|tröghetsmoment|inertia|kinemat|termodynamik";
// Asking for reasoning rather than a fact: derive, prove, explain why, justify, analyse, evaluate, compare, solve.
const REASONING_STEMS = "härled|derive|deriv|bevis|prove|proof|demonstrate|visa att|show that|förklara varför|explain why|motivera|justify|resonera|reason (?:about|through)|analy[sz]|utvärder|evaluat|jämför|compare|lös |solve|beräkna|calculat|compute|optimer|optimi[sz]|uppskatta|estimate|modellera|model the|design an? |architect";
// Asking for completeness: every step, all variables, in detail.
const THOROUGH = /(?:^|[^a-zåäö])(?:varje|varenda|samtliga|alla|every|each|all(?: the)?)\s+(?:[a-zåäö]+\s+)?(?:steg|step|variab|antagande|assumption|fall|case|detalj|detail|term|led|del|part|moment)|steg för steg|step[- ]by[- ]step|i detalj|in detail|utförlig|thorough|rigorous|stringent|noggrant/i;
// Mathematical notation: an equation, an operator between numbers or letters, powers, sums, roots, LaTeX.
const NOTATION = /[=∫∑∏√≤≥±∂∞πλσθ]|\\(?:frac|int|sum|partial|sqrt)|\b[a-z]\s*\^\s*\d|\d\s*[*/^]\s*\d|\bd[a-z]\s*\/\s*d[a-z]\b/i;
// Small talk that needs no thought: greetings, thanks, a yes or no.
const SMALL_TALK = /^\s*(?:hej|hejsan|hallå|tja|tjena|god (?:morgon|kväll|dag)|hi|hello|hey|tack(?: så mycket)?|thanks?(?: you)?|thx|ok(?:ej|ay)?|ja|nej|yes|no|bra|good|great|perfekt|perfect)[\s!.?,:)]*$/i;

// Strength by name, for models without a profile (a subscription's own model names).
// Trial integrations run only when the person picks them: Auto, fallbacks and teams never choose them on their own.
export const EXPLICIT_ONLY: ReadonlySet<string> = new Set(["command-a-plus-05-2026"]);
// Frontier models, dearer than everything else: Auto, the team and fallbacks offer them only for exceptionally complex
// work (complexity 5 of 5, which repeated failures also reach, or a task the advisor judged very hard), and only within
// the budget. A person can always choose
// one, and a role (Lead, specialist, reviewer) gets one when its own task is that hard.
export const FRONTIER_ONLY: ReadonlySet<string> = new Set(["claude-fable-5-2"]);
export const FRONTIER_SCORE = 3.5;

export function modelTier(model: string): RoutingNeed {
  const profile = profileOf(model);
  if (profile) return tierOfQuality(average(profile.quality));
  return word(model, "haiku|mini|nano|flash|lite|small|spark") ? "light" : word(model, "opus|pro|ultra|max|large|high") ? "strong" : "standard";
}

const average = (q: Record<string, number>) => Object.values(q).reduce((a, b) => a + b, 0) / Object.values(q).length;
const tierOfQuality = (q: number): RoutingNeed => (q >= 4.1 ? "strong" : q <= 3.3 ? "light" : "standard");

// A model's strength among those offered: its profile when it has one, else its name, else its place by price.
export function offeredModelTier(model: Pick<RoutingCandidate, "model" | "outputPrice">, offers: Pick<RoutingCandidate, "model" | "outputPrice">[]): RoutingNeed {
  if (profileOf(model.model)) return modelTier(model.model);
  const named = modelTier(model.model);
  if (named !== "standard") return named;
  const priced = [...offers].filter((offer) => typeof offer.outputPrice === "number").sort((a, b) => a.outputPrice! - b.outputPrice!);
  if (priced.length < 2) return named;
  const at = priced.findIndex((offer) => offer.model === model.model);
  return at === 0 ? "light" : at === priced.length - 1 ? "strong" : "standard";
}

// Engineering terms that contain "säkerhet" but are about strength calculations, not IT security.
const NOT_SECURITY = /(?<![a-zåäö])(?:säkerhets(?:faktor|marginal|klass|koefficient)[a-zåäö]*|safety (?:factor|margin)s?)(?![a-zåäö])/giu;

function taskTypeOf(text: string): RoutingTaskType {
  if (word(text.replace(NOT_SECURITY, " "), "security|privacy|authentication|authorization|encryption|compliance|säkerhet[a-zåäö]*|integritet[a-zåäö]*|autentisering[a-zåäö]*|kryptering[a-zåäö]*|behörighet[a-zåäö]*")) return "security";
  if (word(text, "database|sql|migration|schema|data|databas[a-zåäö]*|migrering[a-zåäö]*")) return "data";
  if (word(text, "test|tests|pytest|vitest|jest|verify|verification|testa|tester|testerna|testet|verifiera")) return "test";
  if (word(text, "design|layout|color|colour|button|spacing|css|style|designa|färg|knapp|layout|mellanrum") && !word(text, "bug|bugg|debug|error|exception|typeerror|api|function|funktion|typescript|javascript|python|compile|refactor|programmera|kod")) return "design";
  if (word(text, "build|develop|create|implement|utveckla|bygg|skapa") && word(text, "app|application|website|webapp|mobilapp")) return "code";
  if (word(text, "code|coding|bug|bugg[a-z]*|debug|stacktrace|typeerror|exception|error|function|script|api|compile|refactor|typescript|javascript|python|rust|kod|programmera|funktion|implement|```")) return "code";
  if (word(text, "build (a |an )?(web |desktop |mobile )?app|develop an app|bygg (en )?app|utveckla en app")) return "code";
  if (word(text, "calculate|compute|math|mathematics|proof|prove|equation|integral|derivative|probability|statistics|logic puzzle|analy[sz]e|analysis|räkna|räkna ut|beräkna|matematik|bevisa|bevis|ekvation|derivata|sannolikhet|statistik|analysera|analys")) return "analysis";
  // Compounds and inflections: "differentialekvationen", "härledningen", "sannolikhetsfördelning".
  if (within(text, TECHNICAL_STEMS) || stem(text, "härled|derive|bevis|prove") || NOTATION.test(text)) return "analysis";
  if (word(text, "research|investigate|compare|sources|undersök|jämför|källor")) return "research";
  if (word(text, "write|rewrite|draft|essay|email|summarize|translate|story|poem|plan|study|skriv|mejl|uppsats|sammanfatta|översätt|planera|studievecka|studera")) return "writing";
  if (!text.trim()) return "other";
  return "chat";
}

// Quality needed for a task's score: 0 (a quick question) needs 2.5, each point 0.8 more, at most 4.6.
// The least quality for a reply with a visual block (the block must be well-formed and right).
export const VISUAL_QUALITY = 3.7;
const qualityForScore = (score: number) => Math.min(4.6, 2.5 + 0.8 * Math.max(0, score));

// A message that leans on the conversation ("continue", "do the same for B", "why?") is judged with it; a message that
// stands on its own ("What is 7 · 8?") is judged by itself, so a quick question after hard work stays quick.
const LEANS_ON_CONTEXT = /\b(fortsätt|fortsatt|gör det|gör samma|samma sak|samma för|igen|ovan|ovanför|tidigare|förra|föregående|det där|detta|den här|det här|dessa|nästa steg|varför|hur då|och sen|sen då|continue|go on|do it|same for|the same|again|above|previous|earlier|that one|this one|these|those|next step|why|how so|and then)\b/i;
export function leansOnContext(message: string): boolean {
  const words = message.trim().split(/\s+/).filter(Boolean);
  return words.length <= 2 || LEANS_ON_CONTEXT.test(message);
}

export function assessTask(task: RoutingTask): RouteAssessment {
  const alone = task.message !== undefined && task.message.trim() !== "" && (!leansOnContext(task.message) || (task.qualityFirst && (SMALL_TALK.test(task.message) || routineArithmetic(task.message))));
  const text = alone ? task.message! : task.text ?? "";
  const lower = text.toLowerCase();
  const proof = task.surface === "chat" && (stem(task.message ?? text, "härled|derive|bevis|prove|visa att|show that") || word(task.message ?? text,"proof|proofs|derivation|derivations|demonstrate"));
  const taskType = proof ? "analysis" : taskTypeOf(text);
  const reasons: string[] = [];
  let score = 0;
  if (task.explicitNeed) {
    score = tierValue(task.explicitNeed) * 1.5;
    reasons.push(`${task.explicitNeed} work as asked`);
  } else {
    if (taskType === "security" || taskType === "data") { score += 2; reasons.push("high-impact security or data work"); }
    if (taskType === "test") { score += 1; reasons.push("verification work"); }
    if (taskType === "analysis") { score += 1; reasons.push("calculation or analysis"); }
    if (taskType === "writing" || taskType === "research") { score += 1; reasons.push("substantive writing or research"); }
    if (taskType === "analysis" && (word(lower, "proof|prove|bevisa|bevis|derive|härled|optimi[sz]e|optimera|step by step|steg för steg") || stem(lower, "härled|derive|deriv|bevis|prove|proof|visa att|show that"))) { score += 1; reasons.push("multi-step reasoning"); }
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
    // General signs of how much thinking the request asks for, in any subject (see the patterns above).
    const ask = task.message ?? text;
    const technical = within(ask, TECHNICAL_STEMS) || NOTATION.test(ask);
    const reasoning = stem(ask, REASONING_STEMS);
    if (reasoning && technical && !reasons.includes("multi-step reasoning")) { score += 1; reasons.push("multi-step reasoning"); }
    else if (technical && taskType !== "analysis") { score += 1; reasons.push("technical subject"); }
    if (THOROUGH.test(ask)) { score += 1; reasons.push("a complete, step-by-step answer asked for"); }
    if (parts(ask) >= 3) { score += 1; reasons.push("several questions or instructions"); }
    // Prompt size alone does not raise model strength.
  }
  if (proof && task.surface === "chat") { score = Math.max(score, 2.5); reasons.push("proof or derivation requires full reasoning"); }
  const retryLevel = Math.max(0, Math.min(3, Math.floor(task.retryLevel ?? 0)));
  if (retryLevel) { score += retryLevel; reasons.push(retryLevel === 1 ? "the last attempt did not hold up" : `${retryLevel} attempts did not hold up`); }
  const need: RoutingNeed = score <= 0 ? "light" : score >= 2 ? "strong" : "standard";
  // A visual the person asks to see needs a model that writes its block accurately: a little more than a quick answer.
  const visual = task.surface === "chat" && presentationNeed(task.message ?? text).length > 0;
  if (visual) reasons.push("a visual explanation helps");
  const requiredQuality = Math.max(qualityForScore(score), visual ? VISUAL_QUALITY : 0);
  return { need, taskType, score, requiredQuality, reasons, certainty: certaintyOf(task, score, reasons), complexity: complexityOf(score) };
}

// Sentences, questions and instructions in a request.
const parts = (text: string) => text.split(/[.?!;]+(?:\s|$)|\n+/).filter((part) => part.trim().split(/\s+/).length >= 3).length;
const complexityOf = (score: number) => Math.max(1, Math.min(5, Math.round(score) + 1));

// Clear: small talk, a short message with no sign of work, or three independent signs of hard work. Anything
// else is uncertain: the words alone do not settle it, and a cheap model may be asked (adviseAssessment).
function certaintyOf(task: RoutingTask, score: number, reasons: string[]): "clear" | "uncertain" {
  if (task.explicitNeed || task.surface !== "chat") return "clear";
  const ask = (task.message ?? task.text ?? "").trim();
  if (!ask || SMALL_TALK.test(ask)) return "clear";
  if (score >= 3 && reasons.length >= 3) return "clear";
  const words = ask.split(/\s+/).length;
  if (score <= 0 && words <= 8) return "clear";
  return "uncertain";
}

// Hybrid assessment: the rules settle clear cases; for an uncertain one a cheap model rates the complexity (1-5) and
// the rating sets the quality needed. It may raise the need as far as it judges, and lower it by at most one step
// below the rules (so one doubtful sign does not buy a dearer model, but the rules are never ignored outright).
// No advice (no advisor, an error, a timeout): the rules alone.
export function adviseAssessment(rules: RouteAssessment, advice: ComplexityAdvice | null): RouteAssessment {
  if (!advice || !Number.isFinite(advice.level)) return { ...rules, advice: null };
  const level = Math.max(1, Math.min(5, Math.round(advice.level)));
  // 1 → 0, 2 → 0.5, 3 → 1.5, 4 → 2.5, 5 → 3 (quality 2.5, 2.9, 3.7, 4.5, 4.6).
  const advised = [0, 0.5, 1.5, 2.5, 3][level - 1]!;
  const score = Math.max(advised, rules.score - 1, rules.reasons.includes("proof or derivation requires full reasoning") ? 2.5 : 0);
  const need: RoutingNeed = score <= 0 ? "light" : score >= 2 ? "strong" : "standard";
  const judged = `judged ${["trivial", "simple", "moderate", "hard", "very hard"][level - 1]} by a quick check`;
  return { ...rules, score, need, requiredQuality: Math.max(qualityForScore(score), rules.reasons.includes("a visual explanation helps") ? VISUAL_QUALITY : 0), reasons: [...rules.reasons, judged], complexity: rules.reasons.includes("proof or derivation requires full reasoning") ? Math.max(level, complexityOf(score)) : level, advice: { ...advice, level } };
}

// ---- Reasoning levels ------------------------------------------------------------------------------------------

// What a reasoning level adds to a model's expected quality (its profile is at medium), and how much more output it
// tends to write (the hidden reasoning is billed as output). Rough, and the same for every model.
const EFFORT_QUALITY: Record<string, number> = { none: -0.45, minimal: -0.35, low: -0.2, medium: 0, high: 0.2, xhigh: 0.32, max: 0.4 };
const EFFORT_OUTPUT: Record<string, number> = { none: 1, minimal: 1.1, low: 1.4, medium: 2, high: 3.5, xhigh: 6, max: 9 };
// Levels tried, from least to most. "max" only when the task needs more than xhigh gives.
export const EFFORT_ORDER = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

function effortOptions(candidate: RoutingCandidate): (string | null)[] {
  const offered = (candidate.efforts ?? []).filter((e) => EFFORT_ORDER.includes(e));
  if (!offered.length) return [null];
  return EFFORT_ORDER.filter((e) => offered.includes(e));
}

// ---- Expected quality and cost ---------------------------------------------------------------------------------

const TIER_QUALITY: Record<RoutingNeed, number> = { light: 2.9, standard: 3.8, strong: 4.4 };
// Relative cost for a model without a price (a subscription): what it uses up of the person's limits.
const TIER_COST: Record<RoutingNeed, number> = { light: 400, standard: 2000, strong: 8000 };
const OUTPUT_TOKENS: Record<RoutingTaskType, number> = { chat: 300, writing: 900, research: 900, analysis: 600, code: 1500, test: 1200, security: 1200, data: 1200, design: 900, other: 500 };

export interface ModelStats {
  samples: number;
  // Calls that worked, of all calls (technical).
  passRate: number;
  // Results that were checked, and the share of those that held up (quality).
  verifiedSamples: number;
  verifiedPassRate: number | null;
  qualityRejections: number;
  retries: number;
  averageCostMicros: number | null;
  averageElapsedMs: number | null;
}

function baseQuality(candidate: RoutingCandidate, assessment: RouteAssessment, task: RoutingTask): number {
  const profile = profileOf(candidate.model);
  if (profile) {
    let q = profile.quality[assessment.taskType];
    if (task.agentic) q = (q + profile.agentic) / 2;
    return q;
  }
  const tier = candidate.tier ?? modelTier(candidate.model);
  let q = TIER_QUALITY[tier];
  if (candidate.strengths?.length) q += candidate.strengths.includes(assessment.taskType) ? 0.3 : -0.1;
  return q;
}

// Verified outcomes move the estimate: a model whose results held up 75% of the time stays where its profile puts it;
// all held up adds up to 0.3; none held up takes away up to 1.5. Calls that did not work at all count as well, less.
function learned(stats: ModelStats | null): number {
  if (!stats) return 0;
  let adjust = 0;
  if (stats.verifiedSamples >= 3 && stats.verifiedPassRate !== null) adjust += Math.max(-1.5, Math.min(0.3, (stats.verifiedPassRate - 0.75) * 2));
  if (stats.samples >= 3) adjust += Math.max(-1.2, Math.min(0, (stats.passRate - 0.9) * 1.5));
  return adjust;
}

function estimatedCost(task: RoutingTask, assessment: RouteAssessment, candidate: RoutingCandidate, effort: string | null): { micros: number | null; relative: number } {
  const inputTokens = Math.max(300, Math.ceil((task.text?.length ?? 0) / 3));
  const outputTokens = Math.ceil((task.expectedOutputTokens ?? OUTPUT_TOKENS[assessment.taskType]) * (effort ? EFFORT_OUTPUT[effort] ?? 1 : 1));
  if (typeof candidate.inputPrice === "number" && typeof candidate.outputPrice === "number") {
    // Prices are USD per million tokens, so tokens times price is micro-dollars.
    const micros = Math.ceil(inputTokens * candidate.inputPrice + outputTokens * candidate.outputPrice);
    return { micros, relative: micros };
  }
  const tier = candidate.tier ?? modelTier(candidate.model);
  return { micros: null, relative: TIER_COST[tier] * (effort ? EFFORT_OUTPUT[effort] ?? 1 : 1) / 2 };
}

const SPEED_FACTOR = { fast: 0.97, medium: 1, slow: 1.05 } as const;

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
      const parsed = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as { version?: number; entries?: Partial<OutcomeAggregate>[] };
      if ((parsed.version !== 1 && parsed.version !== 2) || !Array.isArray(parsed.entries)) return;
      for (const item of parsed.entries.slice(-2000)) {
        if (typeof item.provider !== "string" || typeof item.model !== "string" || !Number.isFinite(item.calls) || typeof item.taskType !== "string" || typeof item.need !== "string") continue;
        // Version 1 counted a rejected result as a failed call; it had no verified count, so quality starts empty.
        const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);
        const entry: OutcomeAggregate = {
          provider: item.provider, model: item.model, taskType: item.taskType as RoutingTaskType, need: item.need as RoutingNeed,
          calls: n(item.calls), passed: n(item.passed), failed: n(item.failed), verified: n(item.verified), verifiedPassed: n(item.verifiedPassed),
          qualityRejected: n(item.qualityRejected), retryCount: n(item.retryCount), costMicros: n(item.costMicros), costSamples: n(item.costSamples),
          elapsedMs: n(item.elapsedMs), elapsedSamples: n(item.elapsedSamples), updatedAt: n(item.updatedAt),
        };
        this.aggregates.set(this.key(entry.provider, entry.model, entry.taskType, entry.need), entry);
      }
    } catch { /* a missing or invalid local metrics file never blocks routing */ }
  }

  private save(): void {
    if (!this.filePath) return;
    const temp = this.filePath + ".tmp";
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.writeFileSync(temp, JSON.stringify({ version: 2, entries: [...this.aggregates.values()] }), { encoding: "utf8", mode: 0o600 });
      fs.renameSync(temp, this.filePath);
    } catch {
      try { fs.rmSync(temp, { force: true }); } catch { /* best effort only */ }
    }
  }

  profile(provider: string, model: string, type: RoutingTaskType): ModelStats | null {
    const entries = [...this.aggregates.values()].filter((entry) => entry.provider === provider && entry.model === model && entry.taskType === type);
    const calls = entries.reduce((sum, entry) => sum + entry.calls, 0);
    if (!calls) return null;
    const sum = (k: keyof OutcomeAggregate) => entries.reduce((total, entry) => total + (entry[k] as number), 0);
    const costSamples = sum("costSamples");
    const elapsedSamples = sum("elapsedSamples");
    const verified = sum("verified");
    return {
      samples: calls,
      passRate: sum("passed") / calls,
      verifiedSamples: verified,
      verifiedPassRate: verified ? sum("verifiedPassed") / verified : null,
      qualityRejections: sum("qualityRejected"),
      retries: sum("retryCount"),
      averageCostMicros: costSamples ? sum("costMicros") / costSamples : null,
      averageElapsedMs: elapsedSamples ? sum("elapsedMs") / elapsedSamples : null,
    };
  }

  // Every model with outcomes, for a report.
  all(): (ModelStats & { provider: string; model: string; taskType: RoutingTaskType })[] {
    const seen = new Set<string>();
    const out: (ModelStats & { provider: string; model: string; taskType: RoutingTaskType })[] = [];
    for (const e of this.aggregates.values()) {
      const k = [e.provider, e.model, e.taskType].join("\u001f");
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ provider: e.provider, model: e.model, taskType: e.taskType, ...this.profile(e.provider, e.model, e.taskType)! });
    }
    return out;
  }

  record(outcome: RoutingOutcome): void {
    const assessment = assessTask(outcome.task);
    const key = this.key(outcome.provider, outcome.model, assessment.taskType, assessment.need);
    const entry = this.aggregates.get(key) ?? { provider: outcome.provider, model: outcome.model, taskType: assessment.taskType, need: assessment.need, calls: 0, passed: 0, failed: 0, verified: 0, verifiedPassed: 0, qualityRejected: 0, retryCount: 0, costMicros: 0, costSamples: 0, elapsedMs: 0, elapsedSamples: 0, updatedAt: this.now() };
    entry.calls += 1;
    if (outcome.passed) entry.passed += 1; else entry.failed += 1;
    const verified = outcome.verified ?? (outcome.qualityRejected ? false : null);
    if (verified !== null) {
      entry.verified += 1;
      if (verified) entry.verifiedPassed += 1; else entry.qualityRejected += 1;
    }
    entry.retryCount += Math.max(0, Math.floor(outcome.retryCount ?? 0));
    if (typeof outcome.costMicros === "number" && Number.isFinite(outcome.costMicros) && outcome.costMicros >= 0) { entry.costMicros += outcome.costMicros; entry.costSamples += 1; }
    if (typeof outcome.elapsedMs === "number" && Number.isFinite(outcome.elapsedMs) && outcome.elapsedMs >= 0) { entry.elapsedMs += outcome.elapsedMs; entry.elapsedSamples += 1; }
    entry.updatedAt = this.now();
    this.aggregates.delete(key);
    this.aggregates.set(key, entry);
    while (this.aggregates.size > 2000) this.aggregates.delete(this.aggregates.keys().next().value!);
    this.save();
  }
}

export interface ChooseOptions {
  // An assessment made already (adviseAssessment); otherwise the task is assessed by the rules.
  assessment?: RouteAssessment;
  // The most the call may cost (micro-dollars); a choice estimated above it is left out.
  budgetMicros?: number | null;
  avoid?: string[];
  requiredAbilities?: string[];
  // Never pick a reasoning level below this one (an escalation keeps the level it reached).
  minEffort?: string | null;
  // The customer's data rules forbid retention: models whose AI company must keep requests are left out.
  noRetention?: boolean;
}

export class IntelligentRouter {
  constructor(readonly telemetry = new RoutingTelemetry()) {}

  assess(task: RoutingTask): RouteAssessment { return assessTask(task); }

  // Every option with its expected quality and cost, best first (for choose and for a report).
  rank(task: RoutingTask, candidates: RoutingCandidate[], options: ChooseOptions = {}): (RoutingChoice & { rank: number })[] {
    const raw = options.assessment ?? assessTask(task);
    const routine = task.surface === "chat" && routineArithmetic(task.message ?? task.text ?? "") && raw.score < 2;
    // Exceptional: complexity 5 by the rules (repeated failures reach it), or the advisor judged it very hard (5 of 5).
    // The rules alone rate an easy proof as high as a hard one, so they never let a frontier model in on a first try.
    const frontier = raw.score >= FRONTIER_SCORE || raw.advice?.level === 5;
    const assessment = task.qualityFirst ? {
      ...raw,
      // Exceptional work asks for the best there is (4.9): a cheaper model still wins if it is expected to reach it.
      requiredQuality: Math.max(raw.requiredQuality, raw.score <= 0 || routine ? 3.1 : raw.score < 2 ? 3.7 : raw.score < 2.5 ? 4.3 : frontier ? 4.9 : 4.55),
    } : raw;
    const avoid = new Set(options.avoid ?? []);
    const required = new Set([...(task.requiredAbilities ?? []), ...(options.requiredAbilities ?? [])]);
    const reasoned = assessment.reasons.includes("proof or derivation requires full reasoning") || assessment.reasons.includes("a visual explanation helps");
    const minAt = Math.max(options.minEffort ? EFFORT_ORDER.indexOf(options.minEffort) : -1, reasoned ? EFFORT_ORDER.indexOf("medium") : -1,
      task.qualityFirst && assessment.score >= 2.5 ? EFFORT_ORDER.indexOf("high") : task.qualityFirst && assessment.score >= 2 ? EFFORT_ORDER.indexOf("medium") : -1);
    const viable = candidates.filter((candidate) => !avoid.has(candidate.model) && !EXPLICIT_ONLY.has(candidate.model) && (frontier || !FRONTIER_ONLY.has(candidate.model)) && !(options.noRetention && candidate.retentionDays) && [...required].every((ability) => (candidate.abilities ?? []).includes(ability)) && (candidate.quotaRemaining === undefined || candidate.quotaRemaining === null || candidate.quotaRemaining > 0));
    const options2: (RoutingChoice & { relative: number })[] = [];
    for (const candidate of viable) {
      const stats = this.telemetry.profile(candidate.provider, candidate.model, assessment.taskType);
      const base = baseQuality(candidate, assessment, task) + learned(stats) + ([...required].some((ability) => (candidate.preferredAbilities ?? []).includes(ability)) ? 0.3 : 0);
      for (const effort of effortOptions(candidate)) {
        if (effort && minAt >= 0 && EFFORT_ORDER.indexOf(effort) < minAt && (candidate.efforts ?? []).some((e) => EFFORT_ORDER.indexOf(e) >= minAt)) continue;
        // "max" only when nothing lower on this model is expected to be enough.
        const quality = Math.min(5, base + (effort ? EFFORT_QUALITY[effort] ?? 0 : 0));
        const cost = estimatedCost(task, assessment, candidate, effort);
        if (options.budgetMicros !== undefined && options.budgetMicros !== null && cost.micros !== null && cost.micros > options.budgetMicros) continue;
        // Limits used up and requests already running make a subscription model dearer to use now.
        const quota = candidate.quotaRemaining === null || candidate.quotaRemaining === undefined ? 1 : 1 + (100 - Math.max(0, Math.min(100, candidate.quotaRemaining))) / 25;
        const busy = 1 + Math.max(0, candidate.activeRequests ?? 0) * 0.5 + Math.max(0, candidate.requestsUsed ?? 0) * 0.05;
        const speed = SPEED_FACTOR[profileOf(candidate.model)?.speed ?? "medium"];
        options2.push({ ...assessment, provider: candidate.provider, model: candidate.model, effort, estimatedCostMicros: cost.micros, expectedQuality: Math.round(quality * 100) / 100, sufficient: quality >= assessment.requiredQuality - 1e-9, relative: (cost.relative === 0 ? 0.0001 * (effort ? EFFORT_OUTPUT[effort] ?? 1 : 1) : cost.relative) * quota * busy * speed });
      }
    }
    // Enough quality: the cheapest, where quality above what is needed lowers the cost a little (each 0.1 about 5%),
    // so near-equal costs go to the better model. Not enough anywhere: the most quality, then the cheapest.
    // Even free tokens consume latency and quota. For easy tasks, use the lowest sufficient effort on each model,
    // instead of rewarding extra hidden reasoning at zero price. For harder work keep the stronger quality floor.
    const value = (o: { relative: number; expectedQuality: number; requiredQuality: number }) => o.relative * Math.exp(-0.5 * Math.min(1, o.expectedQuality - o.requiredQuality));
    options2.sort((a, b) => {
      if (a.sufficient !== b.sufficient) return a.sufficient ? -1 : 1;
      if (a.sufficient) return value(a) - value(b) || b.expectedQuality - a.expectedQuality || a.model.localeCompare(b.model);
      return b.expectedQuality - a.expectedQuality || a.relative - b.relative || a.model.localeCompare(b.model);
    });
    return options2.map((option, rank) => {
      const choice: RoutingChoice & { relative?: number } = { ...option };
      delete choice.relative;
      return { ...choice, rank };
    });
  }

  choose(task: RoutingTask, candidates: RoutingCandidate[], options: ChooseOptions = {}): RoutingChoice | null {
    const best = this.rank(task, candidates, options)[0];
    if (!best) return null;
    return withoutRank(best);
  }

  record(outcome: RoutingOutcome): void { this.telemetry.record(outcome); }
}

// A short reason for a choice, for the person: "GPT-6 Luna (low reasoning): quick question; cheapest expected to be good enough".
// A ranked option as a plain choice.
export function withoutRank(option: RoutingChoice & { rank?: number }): RoutingChoice {
  const choice = { ...option };
  delete choice.rank;
  return choice;
}

export function explainChoice(choice: RoutingChoice): string {
  const name = profileOf(choice.model)?.name ?? choice.model;
  const level = choice.effort ? ` (${choice.effort} reasoning)` : "";
  const why = choice.reasons.length ? choice.reasons.join(", ") : `${choice.taskType} work`;
  return `${name}${level}: ${why}; ${choice.sufficient ? "the least costly model expected to do it well" : "the strongest available, though the task may need more"}.`;
}
