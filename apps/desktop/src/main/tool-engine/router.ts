import { IntelligentRouter, offeredModelTier, type RoutingNeed, type RoutingTask } from "../intelligent-routing";
import type { ModelAbilities } from "./standard";

export interface OfferedModel {
  id: string;
  abilities: ModelAbilities;
  // USD per million output and input tokens, when known (Orqestra AI reports the actual charged amount).
  outputPrice?: number | null;
  inputPrice?: number | null;
}

export type Need = RoutingNeed;
export type Reasoning = "low" | "medium" | "high";
const shared = new IntelligentRouter();

export function chooseModel(
  offered: OfferedModel[],
  need: Need,
  opts: { vision?: boolean; avoid?: string | string[] | null; router?: IntelligentRouter; task?: RoutingTask; budgetMicros?: number | null; retryLevel?: number } = {},
): { model: string; reasoning: Reasoning | null } | null {
  let usable = offered.filter((model) => model.abilities.tools && (!opts.vision || model.abilities.vision));
  if (!usable.length) return null;
  const avoid = new Set([opts.avoid ?? []].flat());
  const hasAlternative = usable.some((model) => !avoid.has(model.id));
  if (hasAlternative) usable = usable.filter((model) => !avoid.has(model.id));
  const candidates = usable.map((model) => ({
    provider: "tool-engine", model: model.id, tier: offeredModelTier({ model: model.id, outputPrice: model.outputPrice ?? null }, usable.map((offer) => ({ model: offer.id, outputPrice: offer.outputPrice ?? null }))),
    abilities: ["tools", ...(model.abilities.vision ? ["vision"] : []), ...(model.abilities.reasoning ? ["reasoning"] : [])],
    efforts: model.abilities.reasoning ? ["low", "medium", "high", "xhigh"] : [],
    inputPrice: model.inputPrice ?? null, outputPrice: model.outputPrice ?? null,
  }));
  const task: RoutingTask = { surface: "tool-engine", ...(opts.task ?? {}), explicitNeed: need, retryLevel: opts.retryLevel ?? opts.task?.retryLevel ?? 0 };
  const choice = (opts.router ?? shared).choose(task, candidates, { ...(opts.budgetMicros === undefined ? {} : { budgetMicros: opts.budgetMicros }), avoid: hasAlternative ? [...avoid] : [], requiredAbilities: ["tools", ...(opts.vision ? ["vision"] : [])] });
  if (!choice) return null;
  const selected = usable.find((model) => model.id === choice.model)!;
  const reasoning: Reasoning | null = selected.abilities.reasoning ? choice.effort === "low" || choice.effort === "minimal" ? "low" : choice.effort ? "high" : null : null;
  return { model: selected.id, reasoning };
}
