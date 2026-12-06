// Mandatory role-based delegation (Lightweight Manager, phase 3). The Manager says what a task needs (its
// capabilities, plan task "requires", and its reviews, "review"); plain code decides who may do it and who does it:
// capabilities and permissions are checked here, the choice follows the team's configured priority, and a task
// whose qualified agents are all busy waits in the runner's queue. No model call chooses an agent.
//
// Priority keeps its meaning (docs/tree-routing-and-permissions.md A7): it orders agents within a role. Across roles
// the agents whose role is the standard role for the work come first, then other agents that declare the capability.

// What an agent can do. The standard roles have them by default; any agent may declare more (a custom role, or a
// Reviewer that also does security reviews).
export const CAPABILITIES = ["code", "research", "review", "security-review", "test", "database", "debug", "plan"] as const;
export type Capability = (typeof CAPABILITIES)[number];
// What an agent may do with the project: read its files, change them, write reports (notes/), run checks.
export const PERMISSIONS = ["read", "write", "report", "run"] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const isCapability = (v: unknown): v is Capability => CAPABILITIES.includes(v as Capability);
export const isPermission = (v: unknown): v is Permission => PERMISSIONS.includes(v as Permission);

// The standard roles (and the earlier names that mean the same: a Builder is a Developer, a Code Reviewer a Reviewer).
export const ROLE_CAPABILITIES: Record<string, Capability[]> = {
  Developer: ["code"],
  Builder: ["code"],
  Debugger: ["debug"],
  Researcher: ["research"],
  Reviewer: ["review"],
  "Code Reviewer": ["review"],
  "Security Reviewer": ["security-review"],
  Tester: ["test"],
  Database: ["database"],
  Planner: ["plan"],
};
// The role a capability belongs to first (its agents are preferred for that work).
export const PRIMARY_ROLES: Record<Capability, string[]> = {
  code: ["Developer", "Builder"],
  research: ["Researcher"],
  review: ["Reviewer", "Code Reviewer"],
  "security-review": ["Security Reviewer"],
  test: ["Tester"],
  database: ["Database"],
  debug: ["Debugger"],
  plan: ["Planner"],
};
const WRITERS: Permission[] = ["read", "write", "report"];
const READERS: Permission[] = ["read", "report"];
export const ROLE_PERMISSIONS: Record<string, Permission[]> = {
  Developer: WRITERS, Builder: WRITERS, Debugger: WRITERS, Database: WRITERS, Tester: WRITERS,
  Researcher: READERS, Reviewer: READERS, "Code Reviewer": READERS, "Security Reviewer": READERS, Planner: READERS,
};

export interface Qualified {
  id: string;
  name: string;
  role: string;
  priority: number;
  tool?: string | null;
  ready?: boolean;
  capabilities?: string[];
  permissions?: string[];
}

// An agent's capabilities: its role's, plus what it declares. Permissions: what it declares, else its role's; a
// declared list replaces the role's, so a person can take a permission away (for example "write").
export function capabilitiesOf(a: Pick<Qualified, "role" | "capabilities">): Capability[] {
  return [...new Set([...(ROLE_CAPABILITIES[a.role] ?? []), ...(a.capabilities ?? []).filter(isCapability)])];
}
export function permissionsOf(a: Pick<Qualified, "role" | "permissions">): Permission[] {
  // A custom role that declares nothing keeps what every agent could do before phase 3 (read, change, report).
  return a.permissions ? [...new Set(a.permissions.filter(isPermission))] : [...(ROLE_PERMISSIONS[a.role] ?? WRITERS)];
}

// What a task needs. Capabilities: what the Manager asked for ("requires"), else its role's. Permissions follow from
// what it delivers: a project file to change needs "write"; only a report (notes/...) needs "report"; references or
// a direct request need "read" as well.
export interface TaskNeeds { capabilities: Capability[]; permissions: Permission[]; role: string }
export interface NeedsInput { role: string; requires?: string[]; playbookPermissions?: Permission[]; deliverables: string[]; open?: boolean; discovery?: boolean; handoff?: { references?: unknown[] } }
// A report: a note or a written text (.md, .txt), as opposed to a project file such as code.
export const isReport = (file: string) => /^notes\/|\.(md|markdown|txt)$/i.test(file.replace(/\\/g, "/"));
export function taskNeeds(task: NeedsInput): TaskNeeds {
  const capabilities = (task.requires?.length ? task.requires.filter(isCapability) : ROLE_CAPABILITIES[task.role] ?? []) as Capability[];
  const permissions = new Set<Permission>(task.playbookPermissions);
  if (task.open || task.deliverables.some((d) => !isReport(d))) permissions.add("write");
  else permissions.add("report");
  if (task.open || task.discovery || task.handoff?.references?.length) permissions.add("read");
  return { capabilities: [...new Set(capabilities)], permissions: [...permissions], role: task.role };
}

// Whether an agent may do the task: every capability and every permission it needs. A task with no known capability
// (a custom role the plan named) goes to agents of that role.
export function qualifies(agent: Qualified, needs: TaskNeeds): boolean {
  if (agent.role === "Manager") return false;
  const caps = capabilitiesOf(agent);
  const perms = permissionsOf(agent);
  const capable = needs.capabilities.length ? needs.capabilities.every((c) => caps.includes(c)) : agent.role === needs.role;
  return capable && needs.permissions.every((p) => perms.includes(p));
}

// The qualified agents in the order they are chosen: the standard role for the work first, then by configured
// priority (lower number first), then by name.
export function qualified<T extends Qualified>(agents: T[], needs: TaskNeeds): T[] {
  const primary = new Set([needs.role, ...needs.capabilities.flatMap((c) => PRIMARY_ROLES[c] ?? [])]);
  return agents.filter((a) => qualifies(a, needs)).sort((a, b) => Number(!primary.has(a.role)) - Number(!primary.has(b.role)) || a.priority - b.priority || a.name.localeCompare(b.name));
}

// What the team lacks for a task, in words for the person: the capability no agent has, or the permission the
// capable agents are missing.
export function missingText(agents: Qualified[], needs: TaskNeeds): string {
  const team = agents.filter((a) => a.role !== "Manager");
  const capable = team.filter((a) => (needs.capabilities.length ? needs.capabilities.every((c) => capabilitiesOf(a).includes(c)) : a.role === needs.role));
  if (!capable.length) return needs.capabilities.length ? `No agent in the team can do ${needs.capabilities.join(" + ")} work (a ${needs.role}, or an agent that declares ${needs.capabilities.length > 1 ? "these capabilities" : "the capability"}).` : `No agent in the team has the role ${needs.role}.`;
  const lacks = needs.permissions.filter((p) => !capable.some((a) => permissionsOf(a).includes(p)));
  return `${capable.map((a) => a.name).join(", ")} can do ${needs.capabilities.join(" + ") || needs.role} work but may not ${lacks.map((p) => (p === "write" ? "change project files" : p === "read" ? "read project files" : p === "report" ? "write reports" : "run checks")).join(" or ")}. Give one of them the permission, or add an agent that has it.`;
}

// One task per agent at a time. claim() takes a free agent at once; acquire() waits in line (first come, first
// served) until the agent is free. Releasing hands the agent to the next in line and wakes the scheduler.
export class AgentLocks {
  private readonly owners = new Map<string, Set<string>>();
  private readonly waiting = new Map<string, { owner: string; resolve: () => void }[]>();
  // capacity: how many tasks an agent may hold at once: one, or one per AI when the run has an AI pool (the pool
  // seats the agent's tasks on different AIs at the same time).
  constructor(private readonly onRelease: () => void = () => {}, private readonly capacity: (agentId: string) => number = () => 1) {}
  owner(agentId: string): string | undefined {
    return [...(this.owners.get(agentId) ?? [])][0];
  }
  holds(agentId: string, owner: string): boolean {
    return this.owners.get(agentId)?.has(owner) ?? false;
  }
  busy(agentId: string): boolean {
    return (this.owners.get(agentId)?.size ?? 0) >= this.capacity(agentId) || (this.waiting.get(agentId)?.length ?? 0) > 0;
  }
  claim(agentId: string, owner: string): boolean {
    if (this.holds(agentId, owner)) return true;
    if (this.busy(agentId)) return false;
    this.owners.set(agentId, new Set([...(this.owners.get(agentId) ?? []), owner]));
    return true;
  }
  acquire(agentId: string, owner: string): Promise<void> {
    if (this.claim(agentId, owner)) return Promise.resolve();
    return new Promise((resolve) => {
      const line = this.waiting.get(agentId) ?? [];
      line.push({ owner, resolve });
      this.waiting.set(agentId, line);
    });
  }
  release(agentId: string, owner: string): void {
    const held = this.owners.get(agentId);
    if (!held?.delete(owner)) return;
    if (!held.size) this.owners.delete(agentId);
    const next = this.waiting.get(agentId)?.shift();
    if (next) {
      this.owners.set(agentId, new Set([...(this.owners.get(agentId) ?? []), next.owner]));
      next.resolve();
    } else {
      // Phase 7.1: a task waiting for any of several agents (reviewers) takes this one, first come first served.
      const any = this.anyWaiting.find((w) => w.ids.includes(agentId));
      if (any && this.claim(agentId, any.owner)) { this.anyWaiting.splice(this.anyWaiting.indexOf(any), 1); any.resolve(agentId); }
    }
    this.onRelease();
  }
  // Phase 7.1: the first of these agents that is free, in the order given (the caller's deterministic preference), or
  // a wait for whichever of them is given back first. Resolves with the agent's id ("" when the run stopped).
  private readonly anyWaiting: { ids: string[]; owner: string; resolve: (id: string) => void }[] = [];
  acquireAny(ids: string[], owner: string): { now: string } | { wait: Promise<string> } {
    const free = ids.find((id) => this.claim(id, owner));
    if (free) return { now: free };
    return { wait: new Promise((resolve) => this.anyWaiting.push({ ids, owner, resolve })) };
  }
  // A stopped run: everyone waiting in line stops waiting (each sees the stop and ends without the agent).
  abort(): void {
    const lines = [...this.waiting.values()].flat();
    this.waiting.clear();
    for (const w of lines) w.resolve();
    for (const w of this.anyWaiting.splice(0)) w.resolve("");
    this.onRelease();
  }
  // Everything an owner holds or waits for (a stopped task), given back.
  releaseAll(owner: string): void {
    for (const [agent, line] of this.waiting) this.waiting.set(agent, line.filter((w) => w.owner !== owner));
    for (let i = this.anyWaiting.length - 1; i >= 0; i -= 1) if (this.anyWaiting[i]!.owner === owner) this.anyWaiting.splice(i, 1);
    for (const [agent, who] of [...this.owners]) if (who.has(owner)) this.release(agent, owner);
  }
}
