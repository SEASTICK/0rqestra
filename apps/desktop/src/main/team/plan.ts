import { enforceDependencies, parseContracts, type AddedDependency, type Contract } from "./dependencies";
import { isCapability, isReport, ROLE_CAPABILITIES, type Capability, type Permission } from "./assignment";

// A plan from the Manager: tasks for the roles in the tree, their order, and the files each one
// delivers. Everything here comes from a model and then from the window, so it is validated before
// anything runs.

export const MAX_TASKS = 8;
export const MAX_FILES_PER_TASK = 8;
export const REVIEW_ROLES = ["Code Reviewer", "Security Reviewer", "Reviewer", "Tester"];
const TASK_ID = /^[A-Za-z0-9_-]{1,24}$/;
const ROLE = /^[A-Za-z][A-Za-z ]{0,39}$/;
const SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/;

// What the agent doing a task is handed (Stage 1 of task-specific handoffs). The Manager (or the
// Planner) fills it in as part of the plan, with no extra model call; the runner resolves the
// references once the tasks they come from have finished.
export interface Reference {
  // A file: a dependency's deliverable, the task's own file, or a file already in the project.
  file?: string;
  // Or an earlier task whose result (summary and files) the agent needs.
  task?: string;
  why: string;
  // The whole file, when the job needs all of it; otherwise a short excerpt.
  full: boolean;
}

export interface Handoff {
  deliverable: string;
  decisions: string[];
  rules: string[];
  findings: string[];
  references: Reference[];
  acceptance: string[];
  verify: string;
  // Skills the task needs (ids); loaded only for an agent that has them (Capabilities).
  skills?: string[];
  reviewSkills?: string[];
  requiredSkills?: string[];
  tools?: string[];
}

export interface PlanTask {
  // Set by the runner, never by a plan: a discovery task (graph.ts isDiscovery) may read any project file on request.
  discovery?: boolean;
  // Set by the runner, never by a plan: existing files an approved discovery task before this one names, which
  // this task may also read and change (it delivers only those it changes). See context-request.ts researchedFiles.
  extra?: string[];
  id: string;
  title: string;
  role: string;
  goal: string;
  dependsOn: string[];
  deliverables: string[];
  // Missing on plans made before handoffs existed; the runner then builds one from the task.
  handoff?: Handoff;
  // The product this task builds (one of Plan.products), when it builds one.
  product?: string;
  // A request the user gave one agent directly (see directPlan): the agent sees the project's files and
  // chooses which files to change, or only answers; `agentId` is that agent.
  open?: boolean;
  agentId?: string;
  // The agent the Manager (or Planner) chose for this task, by name, and in a few words why.
  agent?: string;
  why?: string;
  // The model the Manager chose for this task (stronger for hard work, lighter for simple work).
  model?: string;
  // Reviewed by every connected AI at once (Claude, Codex, Gemini); the author fixes all their points
  // together, round after round, until all of them approve. For written work several AIs should agree on.
  panel?: boolean;
  // Universal Workspace phase 5 (linked projects): the teammate's shared task this task takes on (its
  // key), and shared tasks of teammates that must be done before this one starts. Coordination only:
  // the app claims them before the run starts (teams/shared-tasks.ts).
  shared?: string;
  needs?: string[];
  // Phase 3 (assignment.ts): what the work needs (capabilities), set by the Manager or derived from the role and the
  // files, and which reviews it must pass ("review", "security-review"; default a code review). The runner chooses a
  // qualified agent for each in code.
  requires?: Capability[];
  // Main-only project policy. Incoming model plans cannot set this field.
  playbookPermissions?: Permission[];
  sharedPlaybookVersion?: number;
  coordinationDeferred?: string;
  review?: Capability[];
  // Phase 6 (mission.ts): set by the runner, never by a plan: the follow-up a specialist proposed after this task's
  // origin passed review, with the result version it builds on and its de-duplication key.
  origin?: { missionId: string; taskId: string; version: number; key: string; by: string; why: string };
}

// Something the user can see, such as a web page: it becomes a node in the tree as soon as the run starts.
export interface PlanProduct {
  id: string;
  name: string;
  folder: string;
  kind?: "document";
}

export interface Plan {
  goal: string;
  tasks: PlanTask[];
  // Project rules every agent must follow.
  rules?: string[];
  products?: PlanProduct[];
  // The team this work needs, chosen by the Manager or the Planner; the window creates the missing agents.
  team?: { role: string; name: string; why?: string }[];
  // Shared interfaces the plan pins (dependencies.ts): tasks that use a pinned file may run next to the task writing it.
  contracts?: Contract[];
  // Set by the engine, never by a plan: the dependencies it added because a task names a file another task writes.
  addedDependencies?: AddedDependency[];
}

export const TEAM_ROLES = ["Developer", "Researcher", "Reviewer", "Database", "Builder", "Tester", "Debugger", "Code Reviewer", "Security Reviewer"];
const TEAM_NAME = /^[\p{L}\p{N}][\p{L}\p{N} ,.'&-]{0,47}$/u;

export const MAX_TEAM = 8;

export function parseTeam(value: unknown): { role: string; name: string; why?: string }[] {
  if (!Array.isArray(value)) return [];
  const out: { role: string; name: string; why?: string }[] = [];
  for (const raw of value.slice(0, 12)) {
    const a = (raw ?? {}) as Record<string, unknown>;
    const role = typeof a.role === "string" ? a.role.trim() : "";
    const name = typeof a.name === "string" ? a.name.replace(/\s+/g, " ").trim().slice(0, 48) : "";
    const why = typeof a.why === "string" ? a.why.replace(/\s+/g, " ").trim().slice(0, 120) : "";
    if (!TEAM_ROLES.includes(role) || !TEAM_NAME.test(name) || out.some((o) => o.name.toLowerCase() === name.toLowerCase())) continue;
    out.push({ role, name, ...(why ? { why } : {}) });
  }
  return out.slice(0, MAX_TEAM);
}

export const MAX_PRODUCTS = 6;
const PRODUCT_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;

function parseProducts(value: unknown): PlanProduct[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > MAX_PRODUCTS) throw new Error(`A plan can name at most ${MAX_PRODUCTS} products.`);
  const products = value.map((raw: unknown, index: number) => {
    const p = (raw ?? {}) as Record<string, unknown>;
    const id = typeof p.id === "string" ? p.id.trim().toLowerCase() : "";
    const name = str(p.name, 60);
    const folder = p.folder === undefined || p.folder === null || p.folder === "" || p.folder === "." ? "" : safeRelativePath(p.folder);
    if (!PRODUCT_ID.test(id) || !name || folder === null) throw new Error(`Product ${index + 1} needs an id, a name and a plain folder name.`);
    // "document": a written report the app shows as a page and saves as Word.
    return { id, name, folder, ...(p.kind === "document" ? { kind: "document" as const } : {}) };
  });
  if (new Set(products.map((p) => p.id)).size !== products.length) throw new Error("Two products have the same id.");
  if (new Set(products.map((p) => p.folder.toLowerCase())).size !== products.length) throw new Error("Two products use the same folder.");
  return products;
}

export const MAX_HANDOFF_ITEMS = 10;
// Many source files are fine: what does not fit in the first prompt is given in steps, when the agent asks for it.
export const MAX_REFERENCES = 60;
// A plan is never thrown away for an over-eager handoff: too many references or list items are cut to the
// limit (the first ones stay), items that cannot be used are left out, and over-long text is shortened.

// A safe relative file path inside the project folder: plain segments, no "..", no absolute paths,
// no drive letters, no hidden files. Returns the normalised path or null.
export function safeRelativePath(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 200) return null;
  const parts = value.replace(/\\/g, "/").split("/");
  if (parts.length > 6 || parts.some((p) => !SEGMENT.test(p) || p === "." || p === "..")) return null;
  return parts.join("/");
}

// Planners often write a file the way they saw it: "./x", "/x", "<granted folder id>/x" or a full path.
// Each is turned into the plain relative name it means; what cannot be one is left out. A task left with
// no file at all (a review or a report) writes its findings to notes/<task id>.md, so one odd name never
// throws away the whole plan.
const BINARY_DOCUMENT = /\.(docx?|odt|rtf|pdf)$/i;

export function repairDeliverables(raw: unknown, taskId: string, toMarkdown = true): string[] {
  const out: string[] = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    if (typeof item !== "string") continue;
    let v = item.trim().replace(/\\/g, "/").replace(/^[A-Za-z]:\//, "/");
    v = v.replace(/^(\.\/)+/, "").replace(/^\/+/, "").replace(/^f[0-9a-z]{6,}\//i, "").replace(/\/+$/, "");
    // The agents write text: a Word, PDF or OpenDocument file named as a deliverable is written as Markdown
    // (the app saves a report as Word from it).
    const safe = safeRelativePath(toMarkdown ? v.replace(BINARY_DOCUMENT, ".md") : v);
    if (safe && !out.includes(safe)) out.push(safe);
  }
  return out.length ? out.slice(0, MAX_FILES_PER_TASK) : [`notes/${taskId}.md`];
}

const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() && v.length <= max ? v.trim() : null);

function list(v: unknown, what: string, max = 600): string[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new Error(`${what} must be a list.`);
  return v.flatMap((item) => {
    const text = typeof item === "string" ? item.trim().slice(0, max) : "";
    return text ? [text] : [];
  }).slice(0, MAX_HANDOFF_ITEMS);
}

function parseHandoff(raw: unknown, id: string): Handoff | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error(`Task ${id} has an unreadable handoff.`);
  const h = raw as Record<string, unknown>;
  const rawRefs = h.references ?? [];
  if (!Array.isArray(rawRefs)) throw new Error(`Task ${id}'s references must be a list.`);
  const skills = Array.isArray(h.skills) ? [...new Set(h.skills.filter((s): s is string => typeof s === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(s)))].slice(0, 6) : [];
  const requiredSkills = Array.isArray(h.requiredSkills) ? [...new Set(h.requiredSkills.filter((s): s is string => typeof s === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(s)))].slice(0, 6) : [];
  const reviewSkills = Array.isArray(h.reviewSkills) ? [...new Set(h.reviewSkills.filter((s): s is string => typeof s === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(s)))].slice(0, 6) : [];
  const tools = Array.isArray(h.tools) ? [...new Set(h.tools.filter((ref): ref is string => typeof ref === "string" &&
    /^\/(?:tools|resources\/connectors)\/[a-zA-Z0-9_-]{1,80}$/.test(ref)))].slice(0, 6) : [];
  const references = rawRefs.flatMap((r: unknown): Reference[] => {
    const v = (r ?? {}) as Record<string, unknown>;
    const why = typeof v.why === "string" ? v.why.trim().slice(0, 400) : "";
    if (v.task !== undefined) {
      return typeof v.task === "string" && TASK_ID.test(v.task) && v.file === undefined ? [{ task: v.task, why, full: v.full === true }] : [];
    }
    // A file named the way the planner saw it ("./x", "<folder id>/x") is turned into the plain name it means.
    const file = repairDeliverables([v.file], "x", false)[0];
    return file && !/^notes\/x\.md$/.test(file) ? [{ file, why, full: v.full === true }] : [];
  }).slice(0, MAX_REFERENCES);
  return {
    deliverable: str(h.deliverable, 600) ?? "",
    decisions: list(h.decisions, `Task ${id}'s decisions`),
    rules: list(h.rules, `Task ${id}'s rules`),
    findings: list(h.findings, `Task ${id}'s findings`, 2000),
    references,
    acceptance: list(h.acceptance, `Task ${id}'s acceptance criteria`),
    verify: str(h.verify, 600) ?? "",
    ...(skills.length ? { skills } : {}),
    ...(reviewSkills.length ? { reviewSkills } : {}),
    ...(requiredSkills.length ? { requiredSkills } : {}),
    ...(tools.length ? { tools } : {}),
  };
}

// The tasks a task depends on, directly or through others.
export function ancestors(plan: Plan, task: PlanTask): PlanTask[] {
  const seen = new Set<string>();
  const walk = (t: PlanTask) => {
    for (const d of t.dependsOn) {
      if (seen.has(d)) continue;
      seen.add(d);
      const dep = plan.tasks.find((x) => x.id === d);
      if (dep) walk(dep);
    }
  };
  walk(task);
  return plan.tasks.filter((t) => seen.has(t.id));
}

// Where a referenced file comes from: a task's deliverable (with the owning task), or the project.
export function fileOwner(plan: Plan, file: string): PlanTask | null {
  const key = file.toLowerCase();
  return plan.tasks.find((t) => t.deliverables.some((d) => d.toLowerCase() === key)) ?? null;
}

// What a task needs, checked against what it delivers so the work goes to the right specialist whatever its size:
// a database file (.sql, migrations/) needs "database"; another code file needs "code" unless the task already
// needs test, debug or database work. A research or review task that writes only notes keeps what it asked for.
export const CODE_FILE = /\.(js|mjs|cjs|ts|tsx|jsx|py|html?|css|scss|json|java|kt|go|rs|cs|php|rb|swift|c|cpp|h|sh|ps1|vue|svelte)$/i;
export const DB_FILE = /\.sql$|(^|\/)migrations?\//i;
export function requiredCapabilities(role: string, requires: unknown, deliverables: string[]): Capability[] {
  const asked = Array.isArray(requires) ? requires.filter(isCapability).slice(0, 4) : [];
  const caps = new Set<Capability>(asked.length ? asked : ROLE_CAPABILITIES[role] ?? []);
  const files = deliverables.filter((d) => !isReport(d));
  // Only database files and no capability asked for: database work, whatever role the plan named.
  if (!asked.length && files.length && files.every((f) => DB_FILE.test(f))) return ["database"];
  if (files.some((f) => DB_FILE.test(f))) caps.add("database");
  // The comment above already says it: a Database, Tester or Debugger task writes the code its work needs, so it does
  // not also need "code" (no standard role has both, and such a task could never start).
  if (files.some((f) => CODE_FILE.test(f) && !DB_FILE.test(f)) && !["code", "test", "debug", "database"].some((c) => caps.has(c as Capability))) caps.add("code");
  return [...caps];
}

const SHARED_KEY = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/;

// The phase 5 fields, kept only when well-formed (a plan with a malformed key still runs, uncoordinated by it).
function sharedFields(t: Record<string, unknown>): { shared?: string; needs?: string[] } {
  const out: { shared?: string; needs?: string[] } = {};
  if (typeof t.shared === "string" && SHARED_KEY.test(t.shared)) out.shared = t.shared;
  const needs = Array.isArray(t.needs) ? [...new Set(t.needs.filter((k): k is string => typeof k === "string" && SHARED_KEY.test(k)))].slice(0, 10) : [];
  if (needs.length) out.needs = needs;
  return out;
}

export function parsePlan(value: unknown, roles: string[]): Plan {
  if (!value || typeof value !== "object") throw new Error("The plan is not readable.");
  const v = value as Record<string, unknown>;
  const goal = str(v.goal, 1000);
  if (!goal) throw new Error("The plan has no goal.");
  if (!Array.isArray(v.tasks) || v.tasks.length < 1 || v.tasks.length > MAX_TASKS) throw new Error(`A plan needs 1 to ${MAX_TASKS} tasks.`);
  const products = parseProducts(v.products);
  const productIds = new Set(products.map((p) => p.id));
  const owners = new Map<string, string>();
  const tasks: PlanTask[] = v.tasks.map((raw: unknown, index: number) => {
    const t = (raw ?? {}) as Record<string, unknown>;
    const id = typeof t.id === "string" && TASK_ID.test(t.id) ? t.id : null;
    const title = str(t.title, 160);
    const role = typeof t.role === "string" && ROLE.test(t.role) ? t.role : null;
    const taskGoal = str(t.goal, 3000);
    if (!id || !title || !role || !taskGoal) throw new Error(`Task ${index + 1} is incomplete.`);
    // Strict Manager role (manager-role.ts): the Manager plans and delegates; it never takes a task itself.
    if (role === "Manager") throw new Error(`Task ${id} is given to the Manager, which only plans and delegates. Give it to an agent in the team.`);
    if (!roles.includes(role)) throw new Error(`Task ${id} needs the role ${role}, which no agent in the tree has.`);
    const dependsOn = Array.isArray(t.dependsOn) ? t.dependsOn : [];
    if (!dependsOn.every((d) => typeof d === "string" && TASK_ID.test(d))) throw new Error(`Task ${id} has an invalid dependency.`);
    const deliverables = repairDeliverables(t.deliverables, id);
    if (deliverables.length < 1 || deliverables.length > MAX_FILES_PER_TASK) {
      throw new Error(`Task ${id} must deliver 1 to ${MAX_FILES_PER_TASK} files with plain relative names.`);
    }
    // A file two tasks both deliver stays with the first; the later task writes its own notes file instead.
    for (const [i, file] of (deliverables as string[]).entries()) {
      const key = file.toLowerCase();
      if (owners.has(key)) {
        (deliverables as string[])[i] = `notes/${id}-${i + 1}.md`;
        owners.set((deliverables as string[])[i]!.toLowerCase(), id);
      } else owners.set(key, id);
    }
    const handoff = parseHandoff(t.handoff, id);
    const product = typeof t.product === "string" && t.product.trim() ? t.product.trim().toLowerCase() : null;
    // A product the plan does not name is left off the task (the task still runs).
    const knownProduct = product !== null && productIds.has(product) ? product : null;
    const agent = str(t.agent, 48);
    const model = typeof t.model === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(t.model) ? t.model : null;
    const why = str(t.why, 160);
    const requires = requiredCapabilities(role, t.requires, deliverables as string[]);
    const review = Array.isArray(t.review) ? [...new Set(t.review.filter((c): c is Capability => c === "review" || c === "security-review"))] : [];
    return { ...(requires.length ? { requires } : {}), ...(review.length ? { review } : {}), id, title, role, goal: taskGoal, dependsOn: dependsOn as string[], deliverables: deliverables as string[], ...(agent ? { agent } : {}), ...(why ? { why } : {}), ...(model ? { model } : {}), ...(knownProduct ? { product: knownProduct } : {}), ...(handoff ? { handoff } : {}), ...(t.panel === true ? { panel: true } : {}), ...sharedFields(t) };
  });
  const ids = new Set(tasks.map((t) => t.id));
  if (ids.size !== tasks.length) throw new Error("Two tasks have the same id.");
  for (const t of tasks) {
    for (const d of t.dependsOn) if (!ids.has(d) || d === t.id) throw new Error(`Task ${t.id} depends on ${d}, which is not another task in the plan.`);
  }
  // No cycles: repeatedly take tasks whose dependencies are all taken.
  const done = new Set<string>();
  while (done.size < tasks.length) {
    const next = tasks.filter((t) => !done.has(t.id) && t.dependsOn.every((d) => done.has(d)));
    if (!next.length) throw new Error("The tasks depend on each other in a circle.");
    for (const t of next) done.add(t.id);
  }
  const rules = list(v.rules, "The plan's rules", 400);
  const team = parseTeam(v.team);
  const contracts = parseContracts(v.contracts);
  const plan: Plan = { goal, tasks, products, ...(rules.length ? { rules } : {}), ...(team.length ? { team } : {}), ...(contracts.length ? { contracts } : {}) };
  // References stay inside the task's scope: an earlier task it depends on, its own files, or a file
  // already in the project (checked against the folder before the run starts).
  // A reference to what another task makes means waiting for that task: the dependency is added. When that
  // would make a circle (the other task needs this one), the reference is dropped instead. Either way the
  // plan stands. A Word or PDF name for a file a task writes as Markdown is read as that Markdown file.
  for (const t of tasks) {
    const refs = t.handoff?.references;
    if (!refs?.length) continue;
    const kept = refs.filter((ref) => {
      if (!ref.file && !ref.task) return false;
      if (ref.file && BINARY_DOCUMENT.test(ref.file) && !fileOwner(plan, ref.file)) {
        const md = ref.file.replace(BINARY_DOCUMENT, ".md");
        if (fileOwner(plan, md)) ref.file = md;
      }
      const other = ref.task ? tasks.find((x) => x.id === ref.task) : ref.file ? fileOwner(plan, ref.file) : null;
      if (!other || other.id === t.id) return Boolean(ref.file) || false;
      if (ancestors(plan, t).some((a) => a.id === other.id)) return true;
      if (ancestors(plan, other).some((a) => a.id === t.id)) return false;
      t.dependsOn.push(other.id);
      return true;
    });
    t.handoff!.references = kept;
  }
  // Whatever the plan says: a task that names a file another task writes waits for it (unless a contract pins it).
  const { added } = enforceDependencies(plan);
  if (added.length) plan.addedDependencies = added;
  return plan;
}

// Files a plan refers to that must already be in the project folder (no task delivers them), and
// that are not there. Checked before anything starts, so nothing is launched without them.
export function missingProjectFiles(plan: Plan, existing: string[]): { taskId: string; file: string }[] {
  const have = new Set(existing.map((f) => f.toLowerCase()));
  const missing: { taskId: string; file: string }[] = [];
  for (const t of plan.tasks) {
    for (const ref of t.handoff?.references ?? []) {
      if (ref.file && !fileOwner(plan, ref.file) && !have.has(ref.file.toLowerCase())) missing.push({ taskId: t.id, file: ref.file });
    }
  }
  return missing;
}

export const MAX_DIRECT_CHARS = 4000;
export const MAX_OPEN_FILES = 8;

// A one-task plan for a request the user gave one agent directly, from the agent's panel in the tree.
export function directPlan(request: unknown, agent: { id: string; name: string; role: string }): Plan {
  const text = str(request, MAX_DIRECT_CHARS);
  if (!text) throw new Error(`Write what ${agent.name} should do (at most ${MAX_DIRECT_CHARS} characters).`);
  const short = text.replace(/\s+/g, " ");
  return {
    goal: short.length > 160 ? `${short.slice(0, 157)}…` : short,
    tasks: [{ id: "t1", title: short.length > 80 ? `${short.slice(0, 77)}…` : short, role: agent.role, goal: text, dependsOn: [], deliverables: [], open: true, agentId: agent.id }],
    products: [],
  };
}
