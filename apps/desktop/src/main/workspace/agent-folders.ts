import { RESOURCE_INDEX } from "./resource-index";
import { isProviderId } from "../providers/types";
import { capabilitiesOf, permissionsOf, qualified, type Qualified, type TaskNeeds } from "../team/assignment";

interface Member extends Qualified { backups?: string[] }

interface LiveRoleState {
  projectId: string | null;
  assignment(id: string): string | null;
  unavailable(member: Member): boolean;
}

// A projection of the current run's project roster. The same qualification and backup policy
// drives assignment and its observed eligibility, with queue, pinning and balancing left to TeamRun.
export class RoleIndex<T extends Member> {
  constructor(private readonly members: T[], private readonly live: LiveRoleState) {}

  candidates(task: { agentId?: string }, needs: TaskNeeds, usable: (member: T) => boolean = () => true): T[] {
    const all = qualified(this.members, needs).filter(usable);
    return all.filter((agent) => agent.id === task.agentId || !all.some((primary) =>
      primary.id !== agent.id && primary.backups?.includes(agent.id) && !this.live.unavailable(primary)));
  }

  private describe(agent: T) {
    const assignment = this.live.assignment(agent.id);
    const permissions = agent.role === "Manager" ? [] : permissionsOf(agent);
    return {
      id: agent.id, name: agent.name, role: agent.role,
      projectId: this.live.projectId, capabilities: capabilitiesOf(agent), permissions,
      provider: isProviderId(agent.tool) ? agent.tool : agent.tool ? "configured-provider" : null,
      available: agent.ready !== false && !this.live.unavailable(agent) && !assignment,
      assignment, priority: agent.priority,
      backupFor: this.members.filter((member) => member.backups?.includes(agent.id)).map((member) => member.id),
      projectResources: permissions.includes("read") && assignment ? "current-assignment" : "none",
    };
  }

  read(ref: string, context: { taskId: string; eligible: string[]; requesterCapabilities?: { skills: string[]; availableTools: string[] } }): unknown {
    if (ref === "/orchestration" || ref === "/orchestration/index") {
      return { projectId: this.live.projectId, taskId: context.taskId, eligibleAgentIds: context.eligible, ...(context.requesterCapabilities ? { requesterCapabilities: context.requesterCapabilities } : {}),
        resources: ["/orchestration/roles", "/orchestration/capabilities", "/orchestration/agents"] };
    }
    if (ref === "/orchestration/roles") return [...new Set(this.members.map((member) => member.role))].sort();
    if (ref === "/orchestration/capabilities") return [...new Set(this.members.flatMap(capabilitiesOf))].sort();
    if (ref === "/orchestration/agents") return this.members.slice(0, 12).map((member) => this.describe(member));
    const prefix = "/orchestration/agents/";
    const member = ref.startsWith(prefix) ? this.members.find((agent) => agent.id === ref.slice(prefix.length)) : undefined;
    return member ? this.describe(member) : null;
  }
}

export const ORCHESTRATION = "/orchestration";
export const PROJECT_VIEW = "/project";
const folders = [PROJECT_VIEW, "/index", ORCHESTRATION, "/tools", "/skills", "/resources", "/context", "/tasks", "/shared", "/memory"];
export function normalizeFolderRef(ref: string): string {
  if (ref.startsWith(`${PROJECT_VIEW}/`)) return `${RESOURCE_INDEX}app/${ref.slice(PROJECT_VIEW.length + 1)}`;
  return ref === ORCHESTRATION ? `${ORCHESTRATION}/index` : ref;
}

export const isAgentFolderRef =(ref: string) => folders.some((folder) => ref === folder || ref.startsWith(`${folder}/`));

interface AgentView {
  actor: Qualified;
  task: { id: string; title: string; role: string; status: string; dependsOn: string[] };
  context: { goal: string; acceptance: string[]; verify?: string; assessment?: string; handoff?: string };
  listProject?: () => unknown;
  listResources?: () => unknown;
  skills: { id: string; name: string }[];
  tools: { id: string; label: string }[];
  shared: { taskId: string; topic: string }[];
  orchestration: (path: string) => unknown;
}

export function readAgentFolder(ref: string, view: AgentView): unknown {
  if (view.actor.role === "Manager") return null;
  const permissions = permissionsOf(view.actor);
  const mayRead = permissions.includes("read");
  const mayRun = permissions.includes("run");
  if (ref === "/context") return {
    ...view.context,
    resources: ["/tasks", "/orchestration/index", ...(mayRead && view.listProject ? ["/project", "/index", "/resources"] : []),
      ...(mayRun && view.tools.length ? ["/tools"] : []), ...(view.skills.length ? ["/skills"] : []), ...(view.shared.length ? ["/shared"] : [])],
  };
  if (ref === "/tasks" || ref === `/tasks/${view.task.id}`) return view.task;
  if (ref === "/project" && mayRead) return view.listProject?.() ?? null;
  if (ref === "/resources" && mayRead) return view.listResources?.() ?? null;
  if (ref === "/index" && view.listProject && mayRead) {
    return { search: "/index/path:<term>, /index/text:<term>, /index/symbol:<name>, /index/deps:<file>, /index/tests:<file>",
      read: "/index/<workspace-id>/<path>#L1-10" };
  }
  if (ref === "/skills" && view.skills.length) return view.skills;
  if (ref === "/tools" && view.tools.length && mayRun) return view.tools;
  if (ref === "/shared" && view.shared.length) return view.shared;
  if (ref === ORCHESTRATION || ref.startsWith(`${ORCHESTRATION}/`)) return view.orchestration(ref);
  return null;
}
