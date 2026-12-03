// Routing (AI & Billing, "How Orqestra chooses a model"): which of an AI's models, and how much thinking, a team
// request gets. Economy keeps light work on light models, Performance puts the strongest model on everything that
// writes or decides, Balanced sits between: a strong model for hard work (code, debugging, security) and a light one
// for simple work (text, research). A model the Manager chose for a task, or one the person set on the agent, always
// wins; routing only fills in where the agent runs on its AI's default. Pure, so it is unit-tested.

import type { PlanTask } from "./plan";
import type { CallKind } from "./usage-ledger";

export type RoutingMode = "economy" | "balanced" | "performance";
export const ROUTING_MODES: RoutingMode[] = ["economy", "balanced", "performance"];
export const isRoutingMode = (v: unknown): v is RoutingMode => ROUTING_MODES.includes(v as RoutingMode);

// One model an AI offers, with its thinking levels (Codex: low, medium, high, ...).
export interface ToolModel { id: string; efforts: string[] }

type Need = "light" | "standard" | "strong";

// Whole words only: "gemini" is not "mini".
const word = (names: string) => new RegExp(`(?:^|[^a-z])(?:${names})(?:[^a-z]|$)`, "i");
const LIGHT = word("haiku|mini|nano|flash|lite|small|spark");
const STRONG = word("opus|pro|ultra|max|large");
const HARD_ROLES = new Set(["Builder", "Debugger", "Architect", "Security Reviewer", "Code Reviewer"]);

export const modelTier = (id: string): Need => (LIGHT.test(id) ? "light" : STRONG.test(id) ? "strong" : "standard");

// Hard work: code, debugging, security, the architecture, reading the repository, or a text several AIs must agree on.
export const isHardTask = (task: Pick<PlanTask, "role"> & Partial<Pick<PlanTask, "discovery" | "panel">>): boolean =>
  HARD_ROLES.has(task.role) || Boolean(task.discovery) || Boolean(task.panel);

export function routingNeed(mode: RoutingMode, task: Parameters<typeof isHardTask>[0], kind: CallKind): Need {
  const hard = isHardTask(task);
  if (mode === "performance") return "strong";
  if (mode === "economy") return kind === "review" ? "light" : hard ? "standard" : "light";
  // Balanced: hard work and its review strong, simple work light, a simple task's review on the default.
  return hard ? "strong" : kind === "review" ? "standard" : "light";
}

const pickEffort = (efforts: string[], want: string[]): string | null => want.find((e) => efforts.includes(e)) ?? null;

// The model and thinking level for one request, or nulls to keep the AI's default.
export function routeModel(need: Need, models: ToolModel[]): { model: string | null; effort: string | null } {
  if (need === "standard" || !models.length) return { model: null, effort: null };
  const choices = models.filter((m) => m.id !== "default" && m.id !== "auto");
  const match = choices.find((m) => modelTier(m.id) === need) ?? null;
  const efforts = match?.efforts ?? models.find((m) => m.id === "default")?.efforts ?? [];
  const effort = need === "strong" ? pickEffort(efforts, ["high", "xhigh"]) : pickEffort(efforts, ["low", "minimal"]);
  return { model: match?.id ?? null, effort };
}
