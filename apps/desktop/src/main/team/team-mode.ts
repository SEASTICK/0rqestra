// Step 4: the team size fits the task. Before a run starts, the shape of the job decides between solo mode (one builder,
// its own checks, one review at the end: the shape of one Claude Code agent plus a reviewer) and a team (builders side by
// side, each part reviewed, a shared contract first). The person can choose per run: always solo, always a team, or auto.
import type { Plan, PlanTask } from "./plan";

export type TeamMode = "solo" | "team";
export type ModeChoice = "auto" | TeamMode;
export interface JobShape { tasks: number; parts: number; crossDependencies: number; files: number }
export interface ModeDecision { mode: TeamMode; why: string; source: "auto" | "you"; shape: JobShape }

// A job needs this many largely independent parts before working side by side pays for its coordination (planning the
// contract, reviewing each part, lining the parts up): measured on the padel benchmark, where one builder was faster.
export const TEAM_MIN_PARTS = 3;

// Glue: docs and project config (README, package.json, tsconfig), which tie every part together without being one.
const GLUE = /(^|\/)(readme|license|changelog|contributing)(\.[a-z]+)?$|\.(md|markdown|txt)$|(^|\/)(package(-lock)?\.json|tsconfig(\.[\w-]+)?\.json|\.gitignore|\.env\.example)$/i;
const isGlue = (t: PlanTask) => t.deliverables.length > 0 && t.deliverables.every((d) => GLUE.test(d));
// Tests check another part; they are not a part of the product of their own (a padel test task that only follows the
// spec's API runs alongside, but it does not make the job one part bigger).
const TEST = /(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)test_[^/]*\.py$|_test\.(py|go)$/i;
const isTestOnly = (t: PlanTask) => t.deliverables.length > 0 && t.deliverables.every((d) => TEST.test(d) || GLUE.test(d));

export function isModeChoice(value: unknown): value is ModeChoice {
  return value === "auto" || value === "solo" || value === "team";
}

// Parts: groups of tasks that depend on each other (directly or through others), leaving out the glue tasks and the
// tasks that only write tests.
// Cross-dependencies: dependencies between two non-glue tasks.
export function jobShape(plan: Plan): JobShape {
  const work = plan.tasks.filter((t) => !isGlue(t) && !isTestOnly(t));
  const ids = new Set(work.map((t) => t.id));
  const parent = new Map(work.map((t) => [t.id, t.id]));
  const find = (id: string): string => { let p = id; while (parent.get(p) !== p) p = parent.get(p)!; parent.set(id, p); return p; };
  let crossDependencies = 0;
  for (const t of work) for (const d of t.dependsOn) {
    if (!ids.has(d)) continue;
    crossDependencies += 1;
    parent.set(find(t.id), find(d));
  }
  const parts = new Set(work.map((t) => find(t.id))).size;
  const files = new Set(plan.tasks.flatMap((t) => t.deliverables.map((d) => d.toLowerCase()))).size;
  return { tasks: plan.tasks.length, parts, crossDependencies, files };
}

export function chooseMode(plan: Plan, choice: ModeChoice = "auto"): ModeDecision {
  const shape = jobShape(plan);
  if (choice === "solo") return { mode: "solo", why: "You chose one builder for this run.", source: "you", shape };
  if (choice === "team") return { mode: "team", why: "You chose a team for this run.", source: "you", shape };
  if (shape.parts >= TEAM_MIN_PARTS) {
    return { mode: "team", why: `${shape.parts} largely independent parts: a team, side by side.`, source: "auto", shape };
  }
  return { mode: "solo", why: shape.parts <= 1 && shape.tasks > 1 ? "Small, connected job: one builder." : `Small job (${shape.parts} part${shape.parts === 1 ? "" : "s"}): one builder.`, source: "auto", shape };
}

// Solo mode runs the tasks one after another in the plan's order (each after the one before, so nothing is guessed).
export function chainInOrder(plan: Plan): void {
  const done = new Set<string>();
  const order: PlanTask[] = [];
  while (order.length < plan.tasks.length) {
    const next = plan.tasks.find((t) => !done.has(t.id) && t.dependsOn.every((d) => done.has(d)));
    if (!next) return; // a circle: parsePlan refuses those; leave the plan as it is
    order.push(next);
    done.add(next.id);
  }
  for (let i = 1; i < order.length; i++) if (!order[i]!.dependsOn.includes(order[i - 1]!.id)) order[i]!.dependsOn.push(order[i - 1]!.id);
}
