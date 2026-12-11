// Which model, and how much reasoning, one Tool Engine agent gets: the shared router (../intelligent-routing.ts)
// chooses among the models that can use tools, from what the gateway says each can do, takes and costs. The level it
// picks is sent as it is (medium stays medium).

import { assessTask, EFFORT_ORDER, IntelligentRouter, withoutRank, type RoutingChoice, type RoutingNeed, type RoutingTask } from "../intelligent-routing";
import type { ModelAbilities } from "./standard";
import { upstreamFamily } from "../quality-policy";

export interface OfferedModel {
  id: string;
  abilities: ModelAbilities;
  // USD per million output and input tokens, when known (for Orqestra AI: what the person is charged).
  outputPrice?: number | null;
  inputPrice?: number | null;
}

export type Need = RoutingNeed;
// A reasoning level, as the model's own list names it (low, medium, high, xhigh, ...).
export type Reasoning = string;
const shared = new IntelligentRouter();

// The levels a model takes: its own list from the gateway; a model that reasons but lists none takes the three
// every reasoning model takes.
export const effortsOf = (m: OfferedModel): string[] => (m.abilities.reasoning ? (m.abilities.efforts?.length ? m.abilities.efforts : ["low", "medium", "high"]) : []);

export function chooseModel(
  offered: OfferedModel[],
  need: Need,
  opts: { qualityFirst?: boolean; avoidFamilies?: string[]; vision?: boolean; pdf?: boolean; avoid?: string | string[] | null; router?: IntelligentRouter; task?: RoutingTask; budgetMicros?: number | null; retryLevel?: number; minEffort?: string | null; escalateFrom?: { model: string; effort: string | null } } = {},
): { model: string; reasoning: Reasoning | null; choice: RoutingChoice } | null {
  let usable = offered.filter((model) => model.abilities.tools && (!opts.vision || model.abilities.vision) && (!opts.pdf || model.abilities.pdf));
  if (opts.avoidFamilies?.length) usable = usable.filter(m => !opts.avoidFamilies!.includes(upstreamFamily(m.id)));
  if (!usable.length) return null;
  // A reviewer on another model than the ones that wrote the work, when there is one: a model tends to miss its own
  // mistakes.
  const avoid = new Set([opts.avoid ?? []].flat());
  if (usable.some((model) => !avoid.has(model.id))) usable = usable.filter((model) => !avoid.has(model.id));
  const candidates = usable.map((model) => ({
    provider: "orqestra-ai", model: model.id,
    abilities: ["tools", ...(model.abilities.vision ? ["vision"] : []), ...(model.abilities.pdf ? ["pdf"] : [])],
    efforts: effortsOf(model),
    inputPrice: model.inputPrice ?? null, outputPrice: model.outputPrice ?? null,
    ...(model.abilities.retentionDays ? { retentionDays: model.abilities.retentionDays } : {}),
  }));
  // With a task, the task decides, but never below the need the caller asked for; without one, the need alone.
  const retryLevel = opts.retryLevel ?? opts.task?.retryLevel ?? 0;
  const own: RoutingTask = { surface: "tool-engine", agentic: true, ...(opts.task ?? {}), retryLevel, ...(opts.qualityFirst ? { qualityFirst: true } : {}) };
  const asked: RoutingTask = { ...own, explicitNeed: need };
  // The asked need is a floor only when it is a higher tier than the task's own assessment (a lead asking for strong
  // work); the same tier keeps the task's own, finer score.
  const rank = { light: 0, standard: 1, strong: 2 } as const;
  const task = opts.task && rank[need] <= rank[assessTask(own).need] ? own : asked;
  const router = opts.router ?? shared;
  const options = { ...(opts.budgetMicros === undefined ? {} : { budgetMicros: opts.budgetMicros }), ...(opts.minEffort ? { minEffort: opts.minEffort } : {}) };
  let choice: RoutingChoice | null;
  if (opts.escalateFrom) {
    // An escalation must change something: another model, or the same model reasoning more than it did.
    const from = opts.escalateFrom;
    const at = (e: string | null) => (e ? EFFORT_ORDER.indexOf(e) : -1);
    const ranked = router.rank(task, candidates, options).filter((o) => o.model !== from.model || at(o.effort) > at(from.effort));
    choice = ranked[0] ? withoutRank(ranked[0]) : null;
  } else {
    choice = router.choose(task, candidates, options);
  }
  if (!choice) return null;
  return { model: choice.model, reasoning: choice.effort, choice };
}
