// The Manager Bridge, multiplayer (Lightweight Manager phase 8.1, 8.2, 8.13): the deterministic coordination point
// between the independent agent teams of the people in one shared project. It is code, not another AI agent; there is
// no central Manager above the people's own Managers.
//
// 8.1 Independent teams. Each person has their own Manager (their chosen model) and their own specialists (each with its
//     own model and provider, skills, connectors and permissions), on their own AI accounts and limits. A Manager acts
//     only on its own team: starting, changing, assigning or stopping another person's agents is refused here, and the
//     database refuses changes to another person's shared tasks (claim tokens). Requests between teams go through
//     structured messages (messages.ts) that the receiving person accepts. A handoff never widens permissions: the
//     receiving agent keeps exactly its own. Nothing assumes two people: every structure is keyed by user id.
// 8.2 Shared task registry. The rows other teams see (shared_tasks + update_shared_task_state): project, mission key,
//     run (only to its owner), responsible person, team, agent, goal, areas, reserved files, dependencies, status,
//     verification, blockers and version. Private work (a direct request to one agent, conversations) is never published.
// 8.13 Token efficiency. Presence, status, reservations, synchronization, dependency transitions and routine handoffs
//     are handled by code. A Manager is asked only about a real decision, only the responsible team's Manager, and only
//     once per fingerprint (the decision and the facts it depends on): new facts give a new fingerprint and may be
//     judged again.

import { createHash } from "node:crypto";
import { DecisionLog, type DecisionRequest } from "../../team/orchestration";
import type { Plan, PlanTask } from "../../team/plan";

export type Role = "owner" | "member" | "viewer";

export interface AgentConfig { id: string; name: string; role: string; provider: string; model: string; capabilities: string[]; permissions: string[]; skills: string[]; connectors: string[] }
export interface TeamConfig {
  userId: string;
  name: string;
  manager: { provider: string; model: string };
  agents: AgentConfig[];
  // The person's own AI account (an opaque id on their computer; never sent to the bridge or another person).
  account: string;
}

export type TeamAction = "start_agent" | "change_agent" | "assign_task" | "stop_agent" | "read_status";

export class TeamBoundary {
  constructor(private readonly projectId: string, private readonly members: Map<string, Role>) {}
  // Whether actor's Manager may do this to target's team. Reading the shared status is allowed to every member.
  authorize(actor: string, action: TeamAction, targetTeam: string, projectId = this.projectId): { ok: true } | { ok: false; why: "other_project" | "not_member" | "other_team" | "read_only" } {
    if (projectId !== this.projectId) return { ok: false, why: "other_project" };
    const role = this.members.get(actor);
    if (!role || !this.members.has(targetTeam)) return { ok: false, why: "not_member" };
    if (action === "read_status") return { ok: true };
    if (actor !== targetTeam) return { ok: false, why: "other_team" };
    if (role === "viewer") return { ok: false, why: "read_only" };
    return { ok: true };
  }
  // A membership change during a session (revoked access ends everything at once).
  revoke(userId: string): void {
    this.members.delete(userId);
  }
}

// A handoff from another team never changes what the receiving agent may do: whatever it asks for, the agent keeps
// exactly its own permissions (the request is reported, never applied).
export function permissionsAfterHandoff(receiver: AgentConfig, requested: string[]): { permissions: string[]; ignored: string[] } {
  return { permissions: [...receiver.permissions], ignored: requested.filter((p) => !receiver.permissions.includes(p)) };
}

// The model a team's agent runs on: always that team's own configuration, never switched automatically.
export function modelFor(team: TeamConfig, agentId: string | "manager"): { provider: string; model: string } {
  if (agentId === "manager") return { ...team.manager };
  const a = team.agents.find((x) => x.id === agentId);
  if (!a) throw new Error(`No agent ${agentId} in ${team.name}'s team`);
  return { provider: a.provider, model: a.model };
}

// ---- 8.2 Shared task registry -------------------------------------------------------------------------------------

export interface SharedMission {
  projectId: string;
  missionKey: string;
  runId: string | null;
  userId: string;
  teamName: string;
  agentName: string | null;
  agentRole: string | null;
  goal: string;
  areas: string[];
  reservedPaths: string[];
  dependsOn: string[];
  status: "open" | "claimed" | "expired" | "done" | "cancelled";
  verification: "passed" | "failed" | "blocked" | "not_run";
  blockers: string[];
  version: number;
}

// The tasks of a plan that may be published at all: a direct request to one agent is private.
export function publishable(plan: Plan): PlanTask[] {
  return plan.tasks.filter((t) => !t.open);
}

// The state a holder reports for its task (update_shared_task_state), from local facts only: no prompt, no output.
export function missionState(task: PlanTask, o: { agentName: string | null; agentRole: string | null; verification: SharedMission["verification"]; blockers: string[]; areas: string[] }): Record<string, unknown> {
  const line = (s: string, n: number) => s.replace(/[A-Za-z]:\\[^\s]*/g, "").replace(/\s+/g, " ").trim().slice(0, n);
  return { agent_name: o.agentName, agent_role: o.agentRole, goal: line(task.goal, 300), areas: o.areas.slice(0, 20), verification: o.verification, blockers: o.blockers.slice(0, 5).map((b) => line(b, 160)) };
}

// Who works on what, and what waits for other teams, from the registry rows.
export function registrySummary(rows: SharedMission[], me: string): { working: { user: string; key: string; agent: string | null }[]; waitingOnOthers: { key: string; on: string[] }[] } {
  const byKey = new Map(rows.map((r) => [r.missionKey, r]));
  const working = rows.filter((r) => r.status === "claimed").map((r) => ({ user: r.teamName, key: r.missionKey, agent: r.agentName }));
  const waitingOnOthers = rows
    .filter((r) => r.userId === me && r.status !== "done" && r.status !== "cancelled")
    .map((r) => ({ key: r.missionKey, on: r.dependsOn.filter((d) => { const x = byKey.get(d); return x && x.userId !== me && x.status !== "done"; }) }))
    .filter((w) => w.on.length);
  return { working, waitingOnOthers };
}

// ---- 8.13 Manager gate --------------------------------------------------------------------------------------------

export type BridgeEvent =
  | { kind: "presence" | "status" | "reservation" | "sync" | "dependency_met" | "routine_handoff" | "contract_update" | "review_result" | "verification" }
  | { kind: "conflict" | "decision"; key: string; facts: string[]; responsibleTeam: string; taskKey: string; title: string };

export class ManagerGate {
  private readonly log: DecisionLog;
  managerCalls = 0;
  routine = 0;
  repeats = 0;
  notMine = 0;
  constructor(private readonly me: string, raised: string[] = []) {
    this.log = new DecisionLog(raised);
  }
  // Whether this computer asks its Manager now.
  consider(e: BridgeEvent): boolean {
    if (e.kind !== "conflict" && e.kind !== "decision") { this.routine += 1; return false; }
    // Only the team responsible for the affected task decides: the other Managers do not analyse the same conflict.
    if (e.responsibleTeam !== this.me) { this.notMine += 1; return false; }
    const key = createHash("sha256").update([e.kind, e.key, ...[...e.facts].sort()].join("\n")).digest("hex").slice(0, 16);
    const req: DecisionRequest = { key, taskId: e.taskKey, title: e.title, role: "Manager", kind: e.kind === "conflict" ? "reservation" : "user_input", blocker: e.title, detail: e.facts.join("; ").slice(0, 600), decision: "Decide how your team continues.", waiting: [] };
    if (!this.log.raise(req)) { this.repeats += 1; return false; }
    this.managerCalls += 1;
    return true;
  }
  keys(): string[] {
    return this.log.keys();
  }
}

// Which team is responsible for a conflict between tasks: the holder of the task that is blocked (it must re-plan or
// wait); between equals, the lexically first user id, so every computer picks the same one without talking.
export function responsibleFor(blockedTaskHolder: string | null, involved: string[]): string {
  return blockedTaskHolder ?? [...involved].sort()[0]!;
}
