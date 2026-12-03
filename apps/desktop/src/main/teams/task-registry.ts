// Live Sync phase 3 (Manager Bridge): the shared task register and the overlap check made before a
// Manager's plan is assigned.
//
// When a plan is shown in a linked project, the app registers its tasks as "planned" in Supabase
// (register_planned_work): task id, title, the repository-relative files and folders each task
// delivers, and its work areas. The answer is turned into one structured decision for the plan card:
//   blocked  a teammate has reserved one of the files right now: assignment waits (or the plan changes)
//   warn     a file or a work area overlaps another planned or active task: shown with that task and its
//            owner, so the Managers can split the work; Start is still allowed
//   clear    nothing overlaps
//   unavailable / not_allowed  coordination cannot be confirmed (or the account may only view)
// Start itself still goes through acquire_reservation (reservations.ts), the one atomic gate: of two
// Managers starting the same files at the same moment exactly one gets them.
//
// Work areas are derived by rules, with no AI call: the product a task builds ("product:<name>") and the
// folder of each file two levels deep or more ("folder:src/auth"). Only coordination metadata leaves
// the computer: never prompts, chat, file contents or local paths.

import { shortText } from "./briefs";
import { normalizeRepoPath, type Conflict, type Rpc } from "./reservations";

export interface RegistryTask {
  id: string;
  title: string;
  paths: string[];
  areas: string[];
}

export interface OverlapWarning {
  kind: "file" | "area";
  taskId: string;
  taskTitle: string;
  other: { name: string; title: string; status: string; runId: string; taskId: string; yours: boolean };
  overlaps: { yours: string; theirs: string }[];
}

export interface Blocker extends Conflict {
  // The plan's tasks that need the reserved files.
  tasks: { id: string; title: string }[];
}

// What the plan card shows and offers. advice: start (nothing in the way), review (a person should look
// at the overlaps before starting), wait (a teammate holds files: start when they are free), replan
// (ask the Manager to plan around them).
export type PlanCheck =
  | { kind: "solo" }
  | { kind: "clear"; advice: ["start"]; checkedAt: string }
  | { kind: "warn"; advice: ["review", "replan"]; warnings: OverlapWarning[]; message: string; checkedAt: string }
  | { kind: "blocked"; advice: ["wait", "replan"]; blocking: Blocker[]; warnings: OverlapWarning[]; message: string; checkedAt: string }
  | { kind: "unavailable"; advice: ["wait"]; message: string }
  | { kind: "not_allowed"; message: string };

const TASK_ID = /^[A-Za-z0-9_-]{1,40}$/;
const RUN_ID = /^[A-Za-z0-9_-]{1,100}$/;
const AREA = /^[a-z0-9][a-z0-9 _./:-]{0,79}$/;
const MAX_TASKS = 20;
const MAX_PATHS = 50;
const MAX_AREAS = 12;

const area = (s: string): string | null => {
  const a = s.toLowerCase().replace(/\s+/g, " ").trim().slice(0, 80);
  return AREA.test(a) ? a : null;
};

// The folder a file belongs to, as a work area, when it is specific enough (two segments or more):
// src/auth/session.ts → folder:src/auth; a folder path is its own area; src/main.ts gives none.
export function folderArea(path: string): string | null {
  const p = path.replace(/\/+$/, "");
  const parts = p.split("/");
  const dir = path.endsWith("/") ? parts : parts.slice(0, -1);
  return dir.length >= 2 ? area(`folder:${dir.join("/")}`) : null;
}

// The plan's tasks as register entries. The plan comes from the window, so every field is checked here;
// anything unusable is left out rather than sent.
export function registryTasks(plan: unknown): RegistryTask[] {
  const p = (plan ?? {}) as { tasks?: unknown; products?: unknown };
  const products = new Map<string, string>();
  for (const prod of Array.isArray(p.products) ? p.products : []) {
    const x = prod as { id?: unknown; name?: unknown };
    if (typeof x.id === "string") products.set(x.id, typeof x.name === "string" && x.name.trim() ? x.name : x.id);
  }
  const out: RegistryTask[] = [];
  for (const raw of Array.isArray(p.tasks) ? p.tasks.slice(0, MAX_TASKS) : []) {
    const t = raw as { id?: unknown; title?: unknown; deliverables?: unknown; product?: unknown; open?: unknown };
    if (typeof t.id !== "string" || !TASK_ID.test(t.id) || out.some((o) => o.id === t.id)) continue;
    const paths = [...new Set((Array.isArray(t.deliverables) ? t.deliverables : []).map((d) => (typeof d === "string" ? normalizeRepoPath(d) : null)).filter((d): d is string => d !== null))].slice(0, MAX_PATHS);
    const areas = new Set<string>();
    if (typeof t.product === "string") {
      const a = area(`product:${products.get(t.product) ?? t.product}`);
      if (a) areas.add(a);
    }
    for (const path of paths) {
      const a = folderArea(path);
      if (a) areas.add(a);
    }
    out.push({
      id: t.id,
      title: t.open === true ? "Direct request" : shortText(visible(t.title), 160) || "Task",
      paths,
      areas: [...areas].slice(0, MAX_AREAS),
    });
  }
  return out;
}

// One line of text without control characters.
function visible(text: unknown): string {
  return [...String(text ?? "")].map((c) => (c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 ? " " : c)).join("");
}

const STATUS_WORD: Record<string, string> = { planned: "planned", waiting: "waiting", active: "working" };

function parseWarnings(raw: unknown, tasks: RegistryTask[]): OverlapWarning[] {
  return (Array.isArray(raw) ? raw : []).flatMap((w: Record<string, unknown>) => {
    const other = (w.other ?? {}) as Record<string, unknown>;
    const kind = w.kind === "area" ? "area" : w.kind === "file" ? "file" : null;
    if (!kind || typeof w.task_id !== "string") return [];
    return [{
      kind,
      taskId: w.task_id,
      taskTitle: tasks.find((t) => t.id === w.task_id)?.title ?? w.task_id,
      other: { name: String(other.name ?? "A teammate"), title: String(other.title ?? ""), status: String(other.status ?? ""), runId: String(other.run_id ?? ""), taskId: String(other.task_id ?? ""), yours: other.yours === true },
      overlaps: Array.isArray(w.overlaps) ? (w.overlaps as { yours: string; theirs: string }[]).slice(0, 20) : [],
    }];
  });
}

function parseBlockers(raw: unknown, tasks: RegistryTask[]): Blocker[] {
  return (Array.isArray(raw) ? raw : []).map((c: Record<string, unknown>) => {
    const overlaps = Array.isArray(c.overlaps) ? (c.overlaps as { yours: string; theirs: string }[]) : [];
    const mine = new Set(overlaps.map((o) => o.yours.toLowerCase()));
    return {
      name: String(c.name ?? "A teammate"),
      task: String(c.task ?? ""),
      branch: typeof c.branch === "string" ? c.branch : null,
      overlaps,
      tasks: tasks.filter((t) => t.paths.some((p) => mine.has(p.toLowerCase()))).map((t) => ({ id: t.id, title: t.title })),
    };
  });
}

const uniq = (xs: string[]) => [...new Set(xs)];
const whose = (o: OverlapWarning["other"]) => (o.yours ? "your own" : `${o.name}'s`);

// One readable line per overlap, for the card and for a replan request to the Manager.
export function warningText(w: OverlapWarning): string {
  const what = w.kind === "file" ? `the file${w.overlaps.length === 1 ? "" : "s"} ${uniq(w.overlaps.map((o) => o.theirs)).join(", ")}` : `the work area ${uniq(w.overlaps.map((o) => o.theirs.replace(/^(folder|product):/, ""))).join(", ")}`;
  return `“${w.taskTitle}” shares ${what} with ${whose(w.other)} ${STATUS_WORD[w.other.status] ?? w.other.status} task “${w.other.title || "a task"}”.`;
}

export function blockerText(b: Blocker): string {
  return `${uniq(b.overlaps.map((o) => o.theirs)).join(", ")} ${b.overlaps.length === 1 ? "is" : "are"} reserved by ${b.name} for “${b.task || "a team run"}”${b.branch ? ` (branch ${b.branch})` : ""}${b.tasks.length ? `, needed by ${b.tasks.map((t) => `“${t.title}”`).join(", ")}` : ""}.`;
}

export interface RegistryDeps {
  rpc: Rpc;
  linkFor: (localProjectId: string) => { sharedProjectId: string; userId: string } | null;
  now?: () => number;
}

export class TaskRegistryClient {
  // The newest plan registered per local project, so an older, never-started plan leaves the register
  // when the Manager makes a new one.
  private latest = new Map<string, { sharedProjectId: string; runId: string }>();
  private started = new Set<string>();
  private readonly now: () => number;

  constructor(private readonly deps: RegistryDeps) {
    this.now = deps.now ?? Date.now;
  }

  async checkPlan(info: { runId: string; localProjectId: string; plan: unknown }): Promise<PlanCheck> {
    const link = this.deps.linkFor(info.localProjectId);
    if (!link) return { kind: "solo" };
    if (!RUN_ID.test(info.runId)) throw new Error("Invalid run id.");
    const tasks = registryTasks(info.plan);
    if (!tasks.length) return { kind: "not_allowed", message: "This plan has no tasks to coordinate." };
    let r: { blocking?: unknown; warnings?: unknown; server_now?: string };
    try {
      r = (await this.deps.rpc("register_planned_work", { p_project_id: link.sharedProjectId, p_run_id: info.runId, p_tasks: tasks })) as typeof r;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/view this project|editor access/i.test(message)) return { kind: "not_allowed", message };
      return { kind: "unavailable", advice: ["wait"], message: `Coordination with your team is unavailable right now (${message}). Start waits until your team's server confirms the files are yours, so nothing can overlap a teammate's work.` };
    }
    const previous = this.latest.get(info.localProjectId);
    this.latest.set(info.localProjectId, { sharedProjectId: link.sharedProjectId, runId: info.runId });
    if (previous && previous.runId !== info.runId && !this.started.has(previous.runId)) void this.setStatus(previous.sharedProjectId, previous.runId, "stopped");
    const checkedAt = r.server_now ?? new Date(this.now()).toISOString();
    const warnings = parseWarnings(r.warnings, tasks);
    const blocking = parseBlockers(r.blocking, tasks);
    if (blocking.length) {
      return { kind: "blocked", advice: ["wait", "replan"], blocking, warnings, checkedAt, message: `Assignment waits: ${blocking.map(blockerText).join(" ")} Start when the files are free, or ask the Manager to plan around them.` };
    }
    if (warnings.length) {
      return { kind: "warn", advice: ["review", "replan"], warnings, checkedAt, message: `Possible overlap: ${warnings.map(warningText).join(" ")} Review it before you start, or ask the Manager to split the work.` };
    }
    return { kind: "clear", advice: ["start"], checkedAt };
  }

  // Best effort: the register also follows the reservation (granted, renewed, released, expired).
  async setStatus(sharedProjectId: string, runId: string, status: "waiting" | "done" | "failed" | "stopped"): Promise<boolean> {
    try {
      await this.deps.rpc("set_registry_status", { p_project_id: sharedProjectId, p_run_id: runId, p_status: status, p_task_ids: null });
      return true;
    } catch {
      return false;
    }
  }

  async setStatusFor(localProjectId: string, runId: string, status: "waiting" | "done" | "failed" | "stopped"): Promise<boolean> {
    const link = this.deps.linkFor(localProjectId);
    if (!link) return false;
    if (status !== "waiting") this.started.add(runId);
    return this.setStatus(link.sharedProjectId, runId, status);
  }

  markStarted(runId: string): void {
    this.started.add(runId);
  }
}
