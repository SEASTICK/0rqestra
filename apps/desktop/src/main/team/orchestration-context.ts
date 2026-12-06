import { capabilitiesOf, isCapability, isPermission, permissionsOf, type Capability, type Permission, type Qualified } from "./assignment";
import type { UserQuestion } from "./communication";
import { isVerified, type MissionResult } from "./mission";
import { requiredCapabilities, type PlanTask } from "./plan";

const templates = {
  developer: ["Implement within the existing architecture.", "Check relevant tests and regressions."],
  reviewer: ["Check correctness, regressions and security in the evidence.", "Use independent judgment."],
  database: ["Check schema, migration compatibility and data integrity.", "Check required access and validation."],
  ui: ["Check layout, responsiveness, consistency and functionality."],
  researcher: ["Check source quality, accuracy, relevance and completeness."],
  custom: ["Check the required capabilities and task acceptance criteria."],
} as const;

type Category = keyof typeof templates;
export const ASSESSMENT_VERSION = 1;
export const PLAYBOOK_REF = "/orchestration/playbook";
export const ASSESSMENT_REF = "/orchestration/assessments";
export const WORKFLOW_REF = "/orchestration/workflows";
export const DISTRIBUTION_REF = "/orchestration/distribution";
export const MEMORY_REF = "/memory";
export const DECISIONS_REF = "/shared/decisions";

const workflows = {
  assignment: "Match role and capabilities with current project permissions; use the existing priority, queue and backup policy.",
  dependencies: "Wait for required dependencies and respect resource reservations.",
  review: "Review independently; return failed work to an eligible specialist.",
  escalation: "Ask the person for missing input; route planning ambiguity and conflicts to the Manager.",
  completion: "Record the existing mission result; continue independent work if another task is blocked.",
} as const;

interface Rule {
  role: string;
  capabilities: Capability[];
  permissions: Permission[];
  review: ("review" | "security-review")[];
  instructions: string;
}

export interface ManagerPlaybook { version: number; rules: Rule[] }
export const DEFAULT_PLAYBOOK: ManagerPlaybook = { version: 1, rules: [] };

export function parsePlaybook(value: unknown): Rule[] {
  if (!Array.isArray(value) || value.length > 12) throw new Error("Provide up to 12 playbook rules.");
  return value.map((raw: unknown) => {
    if (!raw || typeof raw !== "object") throw new Error("Invalid playbook rule.");
    const rule = raw as Record<string, unknown>;
    if (typeof rule.role !== "string" || !/^(\*|[A-Za-z][A-Za-z ]{0,39})$/.test(rule.role) || /^manager$/i.test(rule.role)) {
      throw new Error("A playbook rule needs a specialist role or *.");
    }
    const items = <T>(key: string, valid: (item: unknown) => item is T): T[] => {
      const field = rule[key];
      if (field === undefined) return [];
      if (!Array.isArray(field) || !field.every(valid)) throw new Error("Invalid playbook " + key + ".");
      return [...new Set(field)];
    };
    if (rule.instructions !== undefined && (typeof rule.instructions !== "string" || rule.instructions.length > 180)) {
      throw new Error("Playbook instructions must be at most 180 characters.");
    }
    return {
      role: rule.role, capabilities: items("capabilities", isCapability).filter((capability) => {
        if (capability === "plan") throw new Error("The playbook cannot delegate Manager planning.");
        return true;
      }),
      permissions: items("permissions", isPermission),
      review: items("review", (item): item is Rule["review"][number] => item === "review" || item === "security-review"),
      instructions: brief(typeof rule.instructions === "string" ? rule.instructions : "", 180),
    };
  });
}

const brief = (text: string, max: number) => text.replace(/\s+/g, " ").trim().slice(0, max);
const matchingRules = (task: PlanTask, book: ManagerPlaybook) => book.rules.filter(({ role }) => role === "*" || role.toLowerCase() === task.role.toLowerCase());

export function applyPlaybook(task: PlanTask, book: ManagerPlaybook): PlanTask {
  if (task.open) return task;
  const rules = matchingRules(task, book);
  if (!rules.length) return task;
  const requires = [...new Set([...requiredCapabilities(task.role, task.requires, task.deliverables), ...(task.requires ?? []), ...rules.flatMap((rule) => rule.capabilities)])];
  const review = [...new Set(["review" as const, ...(task.review ?? []), ...rules.flatMap((rule) => rule.review)])];
  const permissions = [...new Set(rules.flatMap((rule) => rule.permissions))];
  return { ...task, ...(requires.length ? { requires } : {}), review, playbookPermissions: permissions };
}

export function assessmentOf(task: PlanTask, agent?: Qualified, reviewing = false) {
  const caps = new Set([...(task.requires ?? []), ...(agent ? capabilitiesOf(agent) : [])]);
  const category: Category = reviewing || caps.has("review") || caps.has("security-review") ? "reviewer"
    : caps.has("database") ? "database" : /^(ui|frontend|front end)( agent| developer)?$/i.test(task.role) ? "ui"
    : caps.has("research") ? "researcher" : caps.has("code") || caps.has("test") || caps.has("debug") ? "developer" : "custom";
  return {
    id: category, ref: ASSESSMENT_REF + "/" + category, version: ASSESSMENT_VERSION, criteria: templates[category],
    ...(category === "custom" && caps.size ? { capabilities: [...caps] } : {}),
  };
}

export function taskAssessment(task: PlanTask, result?: MissionResult, agent?: Qualified, reviewing = false) {
  const template = assessmentOf(task, agent, reviewing);
  return {
    taskId: task.id, template, acceptance: task.handoff?.acceptance ?? [],
    resources: [...new Set([...task.deliverables, ...(task.handoff?.references ?? []).flatMap(({ file }) => file ? [file] : [])])]
      .map((file) => "/index/app/" + file),
    required: { review: task.review?.length ? task.review : ["review"], ...(task.handoff?.verify ? { verify: task.handoff.verify } : {}) },
    evidence: result?.verification ?? [],
    status: !result ? "not_run" : isVerified(result) ? "passed" : result.status === "failed" || result.verification.some(({ state }) => state === "failed") ? "failed"
      : result.status === "blocked" || result.verification.some(({ state }) => state === "blocked") ? "blocked" : "not_run",
  };
}

export function orchestrationResource(ref: string, task: PlanTask, book: ManagerPlaybook, result: MissionResult | undefined, agent: Qualified, reviewing: boolean) {
  const template = assessmentOf(task, agent, reviewing);
  const assessment = "/tasks/" + task.id + "/assessment";
  if (ref === PLAYBOOK_REF) return {
    version: book.version, role: task.role,
    rules: matchingRules(task, book), resources: [WORKFLOW_REF, DISTRIBUTION_REF],
  };
  if (ref === WORKFLOW_REF) return workflows;
  if (ref === DISTRIBUTION_REF) return {
    taskId: task.id, capabilities: task.requires ?? [], permissions: task.playbookPermissions ?? [],
    dependsOn: task.dependsOn, policy: workflows.assignment,
  };
  if (ref === ASSESSMENT_REF) return { resources: [template.ref, assessment] };
  if (ref === template.ref) return template;
  if (ref === assessment) {
    const view = taskAssessment(task, result, agent, reviewing);
    return permissionsOf(agent).includes("read") ? view : { ...view, resources: [] };
  }
  return undefined;
}

export const DECISION_CATEGORIES = ["decision", "api", "database", "finding", "convention", "limitation", "bug", "pattern"] as const;
export type DecisionCategory = (typeof DECISION_CATEGORIES)[number];

export interface MemorySource { path: string; version: string; stamp: string }
export interface MemoryEvidence {
  projectId: string;
  category: "solution" | "api" | "database" | "finding" | "convention" | "limitation" | "bug" | "pattern";
  title: string;
  role: string;
  capabilities: Capability[];
  sources: MemorySource[];
  criteria?: string[];
  decisionVersions?: Record<string, number>;
  sharedDecisionVersions?: Record<string, number>;
  sharedTask?: string;
  at: string;
  visibility: "project";
  revoked?: boolean;
}

export const memoryRef = (result: MissionResult) => MEMORY_REF + "/" + result.missionId + ":" + result.version;
const COMMON_WORDS = new Set("about from have into needs should that their them there this with would".split(" "));
const tokens = (s: string) => new Set((s.toLowerCase().match(/[\p{L}\d]{4,}/gu) ?? []).filter((word) => !COMMON_WORDS.has(word)));
function overlap(a: Set<string>, b: string): number {
  return [...tokens(b)].filter((word) => a.has(word)).length;
}

export function relevantDecisions(decisions: UserQuestion[], query: string, inScope: (decision: UserQuestion) => boolean, limit = 2): UserQuestion[] {
  const terms = tokens(query);
  return decisions.filter((decision) => decision.visibility === "project" && decision.status === "answered" && decision.answer)
    .map((decision) => ({ decision, score: overlap(terms, decision.question) }))
    .filter(({ score }) => score > 0).sort((a, b) => b.score - a.score)
    .map(({ decision }) => decision).filter(inScope).slice(0, limit);
}

export const decisionVersion = (q: UserQuestion) => (q.revision ?? 0) + 1;
export const decisionRef = (key: string) => DECISIONS_REF + "/" + key;
export function decisionView(q: UserQuestion, refs = true) {
  return {
    ref: decisionRef(q.key), title: brief(q.question, 100), summary: brief(q.answer ?? "", 160), version: decisionVersion(q),
    scope: "project", category: q.category ?? "decision", approval: q.status === "answered" ? "approved" : q.status === "revoked" ? "revoked" : "proposed",
    ...(refs ? { resources: Object.keys(q.basis).map((file) => "/index/app/" + file),
      sourceTasks: [...new Set(q.askers.map(({ taskId }) => taskId))].slice(0, 4) } : {}),
  };
}

export function memoryMatch(result: MissionResult, task: PlanTask, agent: Qualified, paths: ReadonlySet<string>): number {
  const entry = result.memory;
  if (!entry || entry.revoked || !entry.sources.length || !entry.sources.every(({ path }) => paths.has(path))) return 0;
  const matches = entry.sources.filter(({ path }) => task.deliverables.includes(path) || task.handoff?.references.some(({ file }) => file === path)).length;
  if (!matches) return 0;
  return matches * 20 + overlap(tokens(task.title + " " + task.goal), entry.title) + Number(entry.capabilities.some((capability) => capabilitiesOf(agent).includes(capability)));
}

export function managerProtocol(book: ManagerPlaybook, decisions: UserQuestion[], request: string, roles: string[]): string {
  const lower = request.toLowerCase();
  const match = book.rules.filter(({ role }) => role === "*" || roles.some((name) => name.toLowerCase() === role.toLowerCase()) &&
    (lower.includes(role.toLowerCase()) || /database|schema|migration|sql/i.test(request) && /^database$/i.test(role)
      || /build|implement|fix|code/i.test(request) && /^(developer|builder)$/i.test(role))).slice(0, 3);
  const approved = relevantDecisions(decisions, request, (q) => Object.keys(q.basis).length === 0)
    .map((q) => decisionView(q, false));
  const rules = match.map(({ role, capabilities, permissions, review }) => ({ role, capabilities, permissions, review }));
  return rules.length || approved.length ? "Project coordination metadata " + JSON.stringify({ playbook: PLAYBOOK_REF, version: book.version, rules, approved }).slice(0, 1000) : "";
}

export function specialistProtocol(task: PlanTask, book: ManagerPlaybook, agent: Qualified, reviewing: boolean) {
  const template = assessmentOf(task, agent, reviewing);
  const rules = matchingRules(task, book).map(({ instructions }) => instructions).filter(Boolean).slice(0, 2);
  const normalized = (text: string) => text.toLowerCase().replace(/[^\p{L}\d]+/gu, " ").trim();
  const already = new Set((task.handoff?.acceptance ?? []).map(normalized));
  const criteria = template.criteria.filter((criterion) => !already.has(normalized(criterion)));
  return {
    playbook: [...new Set(rules)].filter((rule) => !already.has(normalized(rule))),
    assessment: template.ref + " v" + template.version + (criteria.length ? " — " + criteria.join(" ") : ""),
  };
}
