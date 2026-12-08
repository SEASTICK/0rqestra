import { IntelligentRouter, modelTier, type RoutingNeed, type RoutingTask } from "../intelligent-routing";
import type { PlanTask } from "./plan";
import type { CallKind } from "./usage-ledger";

export type RoutingMode = "automatic" | "economy" | "balanced" | "performance";
export const ROUTING_MODES: RoutingMode[] = ["automatic", "economy", "balanced", "performance"];
export const isRoutingMode = (v: unknown): v is RoutingMode => ROUTING_MODES.includes(v as RoutingMode);
type RoutingTaskShape = Pick<PlanTask, "role"> & Partial<Pick<PlanTask, "discovery" | "panel" | "title" | "goal" | "deliverables" | "dependsOn" | "requires" | "review" | "handoff">>;

// Models offered by one connected subscription provider.
export interface ToolModel { id: string; efforts: string[] }
export type Need = RoutingNeed;
export { modelTier };

const shared = new IntelligentRouter();

function taskSignals(task: RoutingTaskShape, kind: CallKind, retryLevel = 0): RoutingTask {
  return {
    surface: "team",
    text: [task.title, task.goal, ...(task.deliverables ?? []), ...(task.handoff?.acceptance ?? []), task.handoff?.verify].filter(Boolean).join("\n"),
    role: task.role,
    ...(task.deliverables ? { deliverables: task.deliverables.length } : {}),
    ...(task.dependsOn ? { dependencies: task.dependsOn.length } : {}),
    acceptanceChecks: task.handoff?.acceptance?.length ?? 0,
    review: kind === "review" || Boolean(task.review?.length),
    discovery: Boolean(task.discovery),
    panel: Boolean(task.panel),
    requiredAbilities: task.requires ?? [],
    retryLevel,
  };
}

// Used only by the legacy, manually selected Dev modes. Automatic routing never uses role labels as complexity.
const HARD_ROLES = new Set(["Builder", "Debugger", "Architect", "Security Reviewer", "Code Reviewer"]);
export const isHardTask = (task: RoutingTaskShape): boolean => HARD_ROLES.has(task.role) || Boolean(task.discovery) || Boolean(task.panel);

export function routingNeed(mode: RoutingMode, task: RoutingTaskShape, kind: CallKind, retryLevel = 0): Need {
  if (mode === "automatic") return shared.assess(taskSignals(task, kind, retryLevel)).need;
  const hard = isHardTask(task);
  if (mode === "performance") return "strong";
  if (mode === "economy") return kind === "review" ? "light" : hard ? "standard" : "light";
  return hard ? "strong" : kind === "review" ? "standard" : "light";
}

// Fixed modes remain available in the Dev app. Automatic routing can also rank standard-tier models
// against task signals; legacy modes preserve their previous default-model behavior for standard work.
export function routeModel(need: Need, models: ToolModel[], router: IntelligentRouter = shared, task?: RoutingTask, provider = "team"): { model: string | null; effort: string | null } {
  if ((!task && need === "standard") || !models.length) return { model: null, effort: null };
  const choices = models.filter((m) => m.id !== "default" && m.id !== "auto" && (task ? true : modelTier(m.id) === need));
  if (!choices.length) return { model: null, effort: null };
  const routingTask: RoutingTask = { ...(task ?? { surface: "team" as const }), explicitNeed: need, ...(provider === "conn_orqestraai" ? { qualityFirst: true } : {}), requiredAbilities: [] };
  const choice = router.choose(routingTask, choices.map((m) => ({ provider, model: m.id, efforts: m.efforts, tier: modelTier(m.id) })));
  const picked = choices.find((m) => m.id === choice?.model);
  return picked ? { model: picked.id, effort: choice?.effort ?? null } : { model: null, effort: null };
}
