import { createHash } from "node:crypto";
import { capabilitiesOf, permissionsOf, type Qualified } from "./assignment";
import type { ReasonKind, TaskReason } from "./recovery";

// Deterministic orchestration (Lightweight Manager, phase 5). The runner handles routine transitions in code: the
// queue, agent availability, dependencies, file reservations, retries and budgets, and backups after a usage limit.
// The Manager is called only at a decision point: a blocker the configured rules cannot settle (re-planning,
// re-prioritising or coordinating). This file holds those rules, so they can be read and tested in one place:
//
// - which blockers are routine (the runner settles them), which need the person, and which need a Manager decision;
// - when a failure may lead to another attempt;
// - a fingerprint per unresolved blocker, so the same blocker never asks the Manager twice, while new information
//   (a changed team, other findings, another teammate's reservation) or the person's own request does.
//
// No model call is made here.

// Who settles a blocker: the runner on its own (it waits and tries again when the relevant status changes), the
// person (sign in, choose a backup, give more budget), or the Manager (a decision the rules do not cover).
export type Disposition = "routine" | "user" | "manager";

export function blockerDisposition(reason: Pick<TaskReason, "kind" | "conflicts" | "backup">): Disposition {
  switch (reason.kind) {
    // Settled by code: an earlier task must pass first; a file changed meanwhile is redone on the new version.
    case "dependency":
    case "stale_version":
      return "routine";
    // Only the person can do it: sign a tool in, pick the backup the app offered, give the run more requests, or
    // choose another model. user_input: the person answers in the Manager chat, without a model call (communication.ts).
    case "signed_out":
    case "usage_limit":
    case "limit":
    case "model_unavailable":
    case "unknown":
    case "user_input":
      return "user";
    // A Manager decision: no agent in the team may do the task (the plan has to change, or the person adds one); a
    // question no earlier task, file or earlier answer could settle; the reviewers did not approve after every attempt
    // (the task, its requirements or the team must change).
    case "agent_missing":
    case "needs_context":
    case "review_rejected":
    case "handoff_refused":
    case "interface_changed":
      return "manager";
    // A teammate's team holds the files: the work has to be planned around theirs. Lost coordination (no teammate
    // named) is the connection, which the person checks.
    case "reservation":
      return reason.conflicts?.length ? "manager" : "user";
    default:
      return "user";
  }
}

// What the Manager is asked to decide, per kind, in one sentence.
const DECISION: Partial<Record<ReasonKind, string>> = {
  agent_missing: "Re-plan this task for an agent the team has, or ask the user to add or change an agent. The files a task delivers decide the work it needs (.sql files and migrations/ are database work, code files are code work), so another role alone does not help; never do the work yourself.",
  needs_context: "Answer what the task needs, or decide it, so the specialist can continue; ask the user only what you cannot decide.",
  review_rejected: "Decide how to continue: change the task or its requirements, give it to another specialist (for example a Debugger), or ask the user.",
  reservation: "Re-plan this task around the teammate's work (other files, or later), or ask the user to coordinate.",
  interface_changed: "Decide whether the finished task must be redone on the changed interface (a plan with only that task), or whether it still holds.",
  handoff_refused: "Decide whether this follow-up belongs in the plan (a plan with only that task), or leave it; nothing was started.",
};

// One unresolved blocker the Manager is asked about. key: its fingerprint (same blocker, same information → same key).
export interface DecisionRequest {
  key: string;
  taskId: string;
  title: string;
  role: string;
  kind: ReasonKind;
  blocker: string;
  detail: string;
  decision: string;
  // Tasks that wait for this one (directly or through others): they continue once it is settled.
  waiting: string[];
  // What the runner already tried (phase 6): attempts, agents, backups, review rounds.
  tried?: string[];
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").replace(/\b(attempt|attempts|after) \d+\b/g, "").trim();

// The team as far as assignment is concerned: who may do what and who can work. A change here is new information
// for an "agent_missing" blocker (an agent added, a permission given back).
export function teamSignature(agents: (Qualified & { tool?: string | null })[]): string {
  return agents
    .filter((a) => a.role !== "Manager")
    .map((a) => `${a.id}:${a.role}:${capabilitiesOf(a).sort().join("+")}:${permissionsOf(a).sort().join("+")}:${a.ready === false ? "off" : "on"}:${a.tool ?? ""}`)
    .sort()
    .join("|");
}

// The fingerprint of one blocker: the task, its kind and the facts that matter for the decision. Wording that only
// counts (attempt numbers) is left out, so repeated status updates for the same blocker give the same key.
export function blockerKey(taskId: string, reason: TaskReason, team = ""): string {
  const facts = (() => {
    switch (reason.kind) {
      case "agent_missing": return [norm(reason.detail), team];
      case "needs_context": return (reason.needs?.length ? reason.needs : [reason.detail]).map(norm).sort();
      case "review_rejected": return (reason.findings?.length ? reason.findings : [reason.detail]).map(norm).sort();
      case "reservation": return (reason.conflicts ?? []).map((c) => `${c.name}:${c.overlaps.map((o) => o.theirs).sort().join(",")}`).sort();
      default: return [norm(reason.detail)];
    }
  })();
  return createHash("sha256").update([taskId, reason.kind, ...facts].join("\n")).digest("hex").slice(0, 16);
}

// A decision point for a blocked or failed task, or null when the rules settle it (routine) or only the person can.
export function decisionFor(task: { id: string; title: string; role: string }, reason: TaskReason, waiting: string[], team = "", tried: string[] = []): DecisionRequest | null {
  if (blockerDisposition(reason) !== "manager") return null;
  return {
    key: blockerKey(task.id, reason, team), taskId: task.id, title: task.title, role: task.role, kind: reason.kind,
    blocker: clip(reason.title, 300), detail: clip(reason.detail, 600), decision: DECISION[reason.kind] ?? "Decide how the team continues.", waiting,
    ...(tried.length ? { tried } : {}),
  };
}

// The decisions of one run. A key is raised once: the same unresolved blocker, also after a retry, a reconnect or a
// restart (the keys are saved with the run's checkpoint), never asks the Manager again. A blocker with new
// information has a new key. ask() is the person's own request for a new decision, which always counts.
export class DecisionLog {
  private readonly raised: Set<string>;
  private readonly open = new Map<string, DecisionRequest>();
  // Raised for the first time and not yet reported to the window (so the Manager has not been asked about it).
  private readonly fresh = new Set<string>();
  // Repeated events for a blocker that was already raised (kept for the measurements and the tests).
  repeats = 0;
  constructor(raised: string[] = []) {
    this.raised = new Set(raised);
  }
  // True when this is a new decision point (the Manager is asked); false for a repeat.
  raise(request: DecisionRequest): boolean {
    // A refused follow-up belongs to a finished task: kept apart from that task's own blocker.
    this.open.set(request.kind === "handoff_refused" ? `${request.taskId}#${request.key}` : request.taskId, request);
    if (this.raised.has(request.key)) { this.repeats += 1; return false; }
    this.raised.add(request.key);
    this.fresh.add(request.key);
    return true;
  }
  // The task moved on (it works again, or finished): its decision is no longer open.
  settle(taskId: string): void {
    this.open.delete(taskId);
  }
  // The person asks the Manager again about this blocker.
  ask(key: string): void {
    this.raised.delete(key);
  }
  has(key: string): boolean {
    return this.raised.has(key);
  }
  pending(): DecisionRequest[] {
    return [...this.open.values()];
  }
  // The open decisions for the run's end, each marked fresh once: a later report (after a retry with the same
  // blocker) has it as known, so the window does not ask the Manager again.
  report(): (DecisionRequest & { fresh: boolean })[] {
    const out = this.pending().map((d) => ({ ...d, fresh: this.fresh.has(d.key) }));
    this.fresh.clear();
    return out;
  }
  keys(): string[] {
    return [...this.raised];
  }
}

// What a failed request may lead to, decided in code before any new attempt.
// - "switch": the provider's usage limit; a configured backup that qualifies continues (never on a busy agent).
// - "next-agent": the tool cannot work (not installed, signed out, no subscription); asking it again cannot help.
// - "stop": the run was stopped or its request budget is spent; nothing more starts.
// - "retry": anything else (an error, a refused delivery, a rejected review, a file changed meanwhile), within the
//   attempts and the budget.
export type FailureAction = "switch" | "next-agent" | "stop" | "retry";
export function failureAction(error: { reason?: string; message?: string } | null, stopped: boolean): FailureAction {
  if (stopped) return "stop";
  if (error && /limit of \d+ agent requests/.test(error.message ?? "")) return "stop";
  if (error?.reason === "usage_limit") return "switch";
  if (error && ["not_installed", "not_signed_in", "not_subscription"].includes(error.reason ?? "")) return "next-agent";
  return "retry";
}

// Before another attempt: the task must still be running, the budget must cover a request, and the agent must still
// be in the team with the capability and permission the task needs (a revoke in the tree counts at once).
export function mayAttempt(o: { attempt: number; maxAttempts: number; callsLeft: number; stopped: boolean; qualified: boolean }): { ok: true } | { ok: false; why: "stopped" | "attempts" | "budget" | "permission" } {
  if (o.stopped) return { ok: false, why: "stopped" };
  if (o.attempt > o.maxAttempts) return { ok: false, why: "attempts" };
  if (o.callsLeft <= 0) return { ok: false, why: "budget" };
  if (!o.qualified) return { ok: false, why: "permission" };
  return { ok: true };
}
