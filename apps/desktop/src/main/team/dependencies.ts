// Dependencies the engine adds itself, whatever the plan says (benchmark quality run, B-3: the plan ran the server task
// next to the database task it calls, the two named the cancel function differently and the app did not start).
// A task whose own text (goal or handoff) names a file another task writes waits for that task, unless the plan pins
// that file's exported signatures in a shared contract, which every task receives (prompts.ts) and must follow.
import type { Plan, PlanTask } from "./plan";

export interface Contract { file: string; exports: string[] }
export interface AddedDependency { taskId: string; dependsOn: string; file: string; reason: string }
export interface SkippedDependency { taskId: string; on: string; file: string; reason: string }

const PATH_IN_TEXT = /[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\.[A-Za-z][A-Za-z0-9]{0,5}\b/g;
const key = (f: string) => f.replace(/^\.\//, "").replace(/\\/g, "/").toLowerCase();

// A contract pins a file when it lists at least one export and every export is a signature (a name with its parameters).
export function pinnedFiles(contracts: Contract[] | undefined): Set<string> {
  return new Set((contracts ?? []).filter((c) => c.exports.length && c.exports.every((e) => /^[A-Za-z_$][\w$]*\s*(<[^>]*>)?\s*\(/.test(e.trim()))).map((c) => key(c.file)));
}

// The files a task's own words name: its goal and its handoff (not the plan's goal, which names every file).
export function filesNamed(task: PlanTask): string[] {
  const h = task.handoff;
  const text = [task.goal, h?.deliverable ?? "", ...(h?.decisions ?? []), ...(h?.findings ?? []), ...(h?.rules ?? []), ...(h?.acceptance ?? []), h?.verify ?? ""].join("\n");
  const own = new Set(task.deliverables.map(key));
  const out = new Map<string, string>();
  for (const [m] of text.matchAll(PATH_IN_TEXT)) {
    const file = m.replace(/^\.\//, "");
    if (/^\d/.test(file) || own.has(key(file))) continue;
    out.set(key(file), file);
  }
  return [...out.values()];
}

function dependsOnTransitively(plan: Plan, from: PlanTask, target: string, seen = new Set<string>()): boolean {
  for (const d of from.dependsOn) {
    if (d === target) return true;
    if (seen.has(d)) continue;
    seen.add(d);
    const t = plan.tasks.find((x) => x.id === d);
    if (t && dependsOnTransitively(plan, t, target, seen)) return true;
  }
  return false;
}

// Adds the missing dependencies to the plan (in place) and says what it added and what it left out, with the reason.
export function enforceDependencies(plan: Plan): { added: AddedDependency[]; skipped: SkippedDependency[] } {
  const owners = new Map<string, PlanTask>();
  for (const t of plan.tasks) for (const d of t.deliverables) if (!owners.has(key(d))) owners.set(key(d), t);
  const pinned = pinnedFiles(plan.contracts);
  const added: AddedDependency[] = [];
  const skipped: SkippedDependency[] = [];
  for (const task of plan.tasks) {
    for (const file of filesNamed(task)) {
      const owner = owners.get(key(file));
      if (!owner || owner.id === task.id || dependsOnTransitively(plan, task, owner.id)) continue;
      if (pinned.has(key(file))) { skipped.push({ taskId: task.id, on: owner.id, file, reason: `the plan's shared contract pins the signatures of ${file}` }); continue; }
      if (dependsOnTransitively(plan, owner, task.id)) { skipped.push({ taskId: task.id, on: owner.id, file, reason: `task ${owner.id} already waits for task ${task.id}, so waiting the other way would make a circle` }); continue; }
      task.dependsOn.push(owner.id);
      added.push({ taskId: task.id, dependsOn: owner.id, file, reason: `task ${task.id} names ${file}, which task ${owner.id} writes, and no shared contract pins its signatures` });
    }
  }
  return { added, skipped };
}

// Reads the plan's "contracts": [{ "file": "src/x.ts", "exports": ["name(a: T): R", ...] }]; anything else is dropped.
export function parseContracts(value: unknown): Contract[] {
  if (!Array.isArray(value)) return [];
  const out: Contract[] = [];
  for (const raw of value.slice(0, 12)) {
    const c = (raw ?? {}) as Record<string, unknown>;
    const file = typeof c.file === "string" ? c.file.trim().replace(/^\.\//, "") : "";
    if (!file || file.length > 200 || file.includes("..") || /^[\\/]|^[A-Za-z]:/.test(file)) continue;
    const exports = Array.isArray(c.exports) ? c.exports.filter((e): e is string => typeof e === "string" && e.trim().length > 0 && e.length <= 300).map((e) => e.trim()).slice(0, 30) : [];
    if (exports.length) out.push({ file, exports });
  }
  return out;
}

// The contract as every task sees it.
export function contractText(contracts: Contract[] | undefined): string {
  if (!contracts?.length) return "";
  return ["SHARED CONTRACT (every task follows it exactly: these files export exactly these functions, with these parameters and results):",
    ...contracts.map((c) => `- ${c.file}: ${c.exports.join("; ")}`)].join("\n");
}
