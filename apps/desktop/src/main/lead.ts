// The Lead: the model that leads a project's work for now (decisions in docs/orchestra-plan.md, "Dynamic lead").
//
// Orqestra is the conductor. It owns the project's state (history, decisions, files, budget, permissions) and chooses
// which model leads; the Lead plans, delegates and puts results together within that, as the project's Manager. No
// model holds the role for good: every available model can become Lead when the work suits it, and the role moves
// when the project moves into work another model is clearly better at, or when the Lead is no longer available.
//
// Continuity has a value too (context, consistency, the cost of a handover), so the Lead is kept while it is still
// expected to do the work well, unless another model is clearly better at it (SWITCH_MARGIN on the router's quality
// scale). A handover loses nothing: every call gets the project's state from Orqestra, never from a model's memory.
import type { IntelligentRouter, RouteAssessment, RoutingCandidate, RoutingChoice, RoutingTask } from "./intelligent-routing";
import { profileOf } from "./model-profiles";

export interface Lead {
  provider: string;
  model: string;
  effort: string | null;
  // The kind of work it was chosen or kept for last (the project's current phase).
  taskType: string;
  since: number;
}

export interface LeadDecision {
  choice: RoutingChoice;
  lead: Lead;
  // "chosen": the project had no Lead yet; "kept": the Lead goes on; "handover": another model takes over.
  change: "chosen" | "kept" | "handover";
  from: { provider: string; model: string } | null;
  why: string;
  // Whether this message is the Lead's kind of work (leadLevelWork): if not, a cheaper model may answer it.
  leadLevel: boolean;
}

// How much better (on the 1-5 quality scale) another model must be expected to do the work before the Lead is handed
// over while the current one is still good enough.
export const SWITCH_MARGIN = 0.3;
// Leading means planning and putting work together: at least the quality ordinary work needs.
export const LEAD_QUALITY = 3.5;

const nameOf = (model: string) => profileOf(model)?.name ?? model;

// Leading and doing are separate roles. Work that needs at least the Lead's quality (planning, putting work together,
// hard analysis) is the Lead's own; anything simpler goes to the cheapest model that is enough, and does not move the
// Lead or change the project's phase.
export const leadLevelWork = (assessment: Pick<RouteAssessment, "requiredQuality">) => assessment.requiredQuality >= LEAD_QUALITY - 1e-9;

export function chooseLead(router: IntelligentRouter, task: RoutingTask, candidates: RoutingCandidate[], current: Lead | null, now: number, assessed?: RouteAssessment): LeadDecision | null {
  const base = assessed ?? router.assess(task);
  const assessment: RouteAssessment = { ...base, requiredQuality: Math.max(base.requiredQuality, LEAD_QUALITY) };
  const all = router.rank(task, candidates, { assessment });
  if (!all.length) return null;
  const same = (o: { provider: string; model: string }, m: { provider: string; model: string }) => o.provider === m.provider && o.model === m.model;
  // How strong a model is at this work, compared at its medium level (or its only level), so a model with many
  // levels does not look stronger, or good enough to lead, only because its highest level is counted.
  const strength = (m: { provider: string; model: string }) => {
    const options = all.filter((o) => same(o, m));
    return (options.find((o) => o.effort === "medium") ?? options.find((o) => o.effort === null) ?? options.reduce((a, b) => (a.expectedQuality >= b.expectedQuality ? a : b))).expectedQuality;
  };
  // Only models strong enough to lead may lead; when none is, every available model may.
  const able = all.filter((o) => strength(o) >= LEAD_QUALITY - 1e-9);
  const ranked = (able.length ? able : all).map((o, rank) => ({ ...o, rank }));
  const best = ranked[0]!;
  const strip = (option: typeof best): RoutingChoice => { const c = { ...option } as RoutingChoice & { rank?: number }; delete c.rank; return c; };
  const lead = (choice: RoutingChoice, since: number): Lead => ({ provider: choice.provider, model: choice.model, effort: choice.effort, taskType: choice.taskType, since });
  const work = `${assessment.taskType} work`;
  const leadLevel = leadLevelWork(base);
  if (!current) {
    return { choice: strip(best), lead: lead(best, now), change: "chosen", leadLevel, from: null, why: `${nameOf(best.model)} leads: ${best.sufficient ? `the best fit for this ${work}` : `the strongest available for this ${work}`}.` };
  }
  const from = { provider: current.provider, model: current.model };
  // The current Lead's option for this work: the router's order, so its cheapest level that is enough (a change of
  // level is not a handover).
  const mine = ranked.find((o) => same(o, current));
  if (!mine) {
    return { choice: strip(best), lead: lead(best, now), change: "handover", leadLevel, from, why: `${nameOf(current.model)} is not available now, so ${nameOf(best.model)} takes over as Lead.` };
  }
  const kept = (why: string): LeadDecision => ({ choice: strip(mine), lead: { ...current, effort: mine.effort, taskType: mine.taskType }, change: "kept", leadLevel, from, why });
  // A simple step is not the Lead's work: the Lead and the project's phase stay as they are.
  if (!leadLevel) {
    return { choice: strip(mine), lead: { ...current }, change: "kept", leadLevel, from, why: `${nameOf(current.model)} stays Lead: this step is simple enough for a cheaper model, so leadership does not move.` };
  }
  const takeOver = (model: { provider: string; model: string }) => ranked.find((o) => same(o, model))!;
  // Every other model that can do this work well enough, strongest first (each at its first option in the router's order).
  const others = [...new Map(ranked.filter((o) => o.sufficient && !same(o, current)).map((o) => [`${o.provider}\u001f${o.model}`, o])).values()]
    .map((o) => ({ option: takeOver(o), strength: strength(o) }))
    .sort((a, b) => b.strength - a.strength || a.option.rank - b.option.rank);
  const stronger = others[0];
  const mineStrength = strength(current);
  if (!mine.sufficient) {
    if (!stronger) return kept(`${nameOf(current.model)} stays Lead: no model is clearly better for this ${work}.`);
    return { choice: strip(stronger.option), lead: lead(stronger.option, now), change: "handover", leadLevel, from, why: `${nameOf(stronger.option.model)} takes over as Lead: ${nameOf(current.model)} is not expected to be enough for this ${work}.` };
  }
  if (stronger && stronger.strength >= mineStrength + SWITCH_MARGIN - 1e-9) {
    return { choice: strip(stronger.option), lead: lead(stronger.option, now), change: "handover", leadLevel, from, why: `${nameOf(stronger.option.model)} takes over as Lead: it is clearly stronger at this ${work} (${stronger.strength.toFixed(1)} against ${mineStrength.toFixed(1)}).` };
  }
  return kept(`${nameOf(current.model)} stays Lead: it is still well suited to this ${work}, and a handover would cost context.`);
}

// A stored Lead from the window, checked (it is the window's copy of the project's state).
export function readLead(value: unknown): Lead | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (typeof v.provider !== "string" || typeof v.model !== "string" || !v.provider || !v.model || v.provider.length > 80 || v.model.length > 120) return null;
  return {
    provider: v.provider, model: v.model,
    effort: typeof v.effort === "string" && v.effort.length <= 20 ? v.effort : null,
    taskType: typeof v.taskType === "string" && v.taskType.length <= 20 ? v.taskType : "other",
    since: typeof v.since === "number" && Number.isFinite(v.since) ? v.since : 0,
  };
}
