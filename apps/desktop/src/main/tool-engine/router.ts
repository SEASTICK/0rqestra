import { modelTier } from "../team/routing";
import type { ModelAbilities } from "./standard";

// Which model, and how much reasoning, one agent gets for its subtask. Only models that can use tools are chosen
// (an agent without tools cannot work in the folder). Hard work goes to a strong model with more reasoning, light
// work to a light, cheap one. Price, when known (Orqestra AI lists it), breaks ties and stands in for strength when
// the names say nothing. Pure, so it is unit-tested.

export interface OfferedModel {
  id: string;
  abilities: ModelAbilities;
  // USD per million output and input tokens, when known (for Orqestra AI: what the person is charged).
  outputPrice?: number | null;
  inputPrice?: number | null;
}

export type Need = "light" | "standard" | "strong";
export type Reasoning = "low" | "medium" | "high";

const RANK: Record<Need, number> = { light: 0, standard: 1, strong: 2 };

export function chooseModel(offered: OfferedModel[], need: Need, opts: { vision?: boolean; avoid?: string | string[] | null } = {}): { model: string; reasoning: Reasoning | null } | null {
  let usable = offered.filter((m) => m.abilities.tools && (!opts.vision || m.abilities.vision));
  if (!usable.length) return null;
  // A reviewer on another model than the ones that wrote the work, when there is one: a model tends to miss its own
  // mistakes.
  const avoid = new Set([opts.avoid ?? []].flat());
  if (usable.some((m) => !avoid.has(m.id))) usable = usable.filter((m) => !avoid.has(m.id));
  const priced = usable.filter((m) => typeof m.outputPrice === "number");
  const sorted = [...priced].sort((a, b) => a.outputPrice! - b.outputPrice!);
  // Strength by name, and where the names say nothing, by price (the cheapest light, the dearest strong).
  const tierOf = (m: OfferedModel): Need => {
    const byName = modelTier(m.id);
    if (byName !== "standard" || sorted.length < 2) return byName;
    const at = sorted.indexOf(m);
    if (at === 0) return "light";
    if (at === sorted.length - 1) return "strong";
    return "standard";
  };
  const score = (m: OfferedModel) => Math.abs(RANK[tierOf(m)] - RANK[need]) * 10 + (need === "strong" ? -(m.outputPrice ?? 0) / 1000 : (m.outputPrice ?? 0) / 1000);
  const best = [...usable].sort((a, b) => score(a) - score(b) || a.id.localeCompare(b.id))[0]!;
  const reasoning: Reasoning | null = best.abilities.reasoning ? (need === "strong" ? "high" : need === "standard" ? "medium" : "low") : null;
  return { model: best.id, reasoning };
}
