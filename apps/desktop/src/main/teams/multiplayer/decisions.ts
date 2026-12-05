// Shared project decisions (Lightweight Manager phase 8.10). The app's model of the shared_decisions table
// (migration …_multiplayer_coordination.sql enforces the same rules in the database) plus the rules for using them.
//
// Private decisions (phase 6, ProjectDecisions on this computer) stay private. A decision becomes shared only when its
// person shares it, and only one that concerns shared tasks. A shared decision has versions: a new version names the
// one it replaces, so an answer written without knowing the newer one is a conflict, never an overwrite. Only the person
// who recorded it, or the project's owner, may revoke it; a revoked or superseded decision is never given to an agent
// again. A decision based on files that changed since is stale and is asked again. A real conflict goes to the people
// who recorded the two answers (the decision is theirs), or to the responsible team's Manager when it is about planning
// (phase 6's routing).

import { routeQuestion, type UserQuestion } from "../../team/communication";

export interface SharedDecision {
  key: string;
  version: number;
  topic: string;
  answer: string;
  taskKeys: string[];
  status: "active" | "superseded" | "revoked";
  approvedBy: string;
  approvedByName: string;
  // Repository files the decision was based on, with their versions then.
  basis: Record<string, string | null>;
}

export type Recorded =
  | { status: "recorded"; decision: SharedDecision }
  | { status: "conflict"; active: SharedDecision | null; escalate: { to: string[]; route: "people" | "manager" } };

export class SharedDecisionBook {
  private readonly all: SharedDecision[] = [];
  constructor(private readonly ownerOf: () => string) {}

  active(key: string): SharedDecision | null {
    return this.all.find((d) => d.key === key && d.status === "active") ?? null;
  }

  record(by: { id: string; name: string; role: "owner" | "member" | "viewer" }, d: { key: string; topic: string; answer: string; taskKeys: string[]; basis?: Record<string, string | null> }, base: number | null): Recorded {
    if (by.role === "viewer") throw new Error("project_read_only");
    const active = this.active(d.key);
    if ((active?.version ?? null) !== base) {
      const to = [...new Set([active?.approvedBy, by.id].filter((x): x is string => !!x))].sort();
      return { status: "conflict", active, escalate: { to, route: routeQuestion(d.topic, []) === "manager" ? "manager" : "people" } };
    }
    if (active) active.status = "superseded";
    const version = Math.max(0, ...this.all.filter((x) => x.key === d.key).map((x) => x.version)) + 1;
    const decision: SharedDecision = { key: d.key, version, topic: d.topic, answer: d.answer, taskKeys: [...d.taskKeys], status: "active", approvedBy: by.id, approvedByName: by.name, basis: { ...(d.basis ?? {}) } };
    this.all.push(decision);
    return { status: "recorded", decision };
  }

  revoke(by: { id: string; role: "owner" | "member" | "viewer" }, key: string, version: number): "revoked" | "not_active" {
    const d = this.all.find((x) => x.key === key && x.version === version);
    if (!d) throw new Error("unknown_decision");
    if (by.role === "viewer") throw new Error("project_read_only");
    if (d.status !== "active") return "not_active";
    if (d.approvedBy !== by.id && by.id !== this.ownerOf()) throw new Error("not_decision_owner");
    d.status = "revoked";
    return "revoked";
  }

  // The decisions an agent of this task may rely on now: active, about the project or this task, and not stale.
  usableFor(taskKey: string | null, current: (path: string) => string | null): SharedDecision[] {
    return this.all.filter((d) => d.status === "active" && (d.taskKeys.length === 0 || (taskKey !== null && d.taskKeys.includes(taskKey))) && !isStale(d, current));
  }
}

export function isStale(d: Pick<SharedDecision, "basis">, current: (path: string) => string | null): boolean {
  return Object.entries(d.basis).some(([p, v]) => current(p) !== v);
}

// Whether a private (phase 6) decision may be shared: the person chose to, it is answered and still valid, and it is
// about shared tasks. The question's askers and local details are not shared, only the topic, answer and basis.
export function shareable(q: UserQuestion, chosenByPerson: boolean, sharedTaskKeys: string[]): { key: string; topic: string; answer: string; taskKeys: string[]; basis: Record<string, string | null> } | null {
  if (!chosenByPerson || q.status !== "answered" || !q.answer) return null;
  if (!sharedTaskKeys.length) return null;
  return { key: `q-${q.key}`, topic: q.question.slice(0, 200), answer: q.answer.slice(0, 600), taskKeys: [...sharedTaskKeys].sort(), basis: { ...q.basis } };
}
