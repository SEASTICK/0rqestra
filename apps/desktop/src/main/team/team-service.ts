import { isModeChoice, type ModeChoice } from "./team-mode";
import { resourceKey, sharedBook, sharedManagerDecisions, type SharedDocument, type SharedOrchestration } from "../teams/multiplayer/shared-orchestration";
import { taskKey } from "../teams/shared-tasks";
import { assessmentOf, memoryRef } from "./orchestration-context";
import { isVerified } from "./mission";
import { applyPlaybook, DECISION_CATEGORIES, decisionVersion, managerProtocol, type DecisionCategory, type ManagerPlaybook } from "./orchestration-context";
import { INDEX_FILE_LIMIT, type IndexSource } from "../workspace/resource-index";
import { workspaces } from "../workspace";
import { VirtualResources } from "../workspace/virtual-resources";
import { sharedLimits, usageLeftText } from "../providers/limits-store";
import { EFFORT_NAME, MODEL_NAME } from "../providers/process";
import { instructionsFor, parseSkillRefs, skillsFor } from "../capabilities/registry";
import { agentWithModelsOff, parseModelsOff, toolModelsWithModelsOff, type ModelsOff } from "../model-switches";
import type { ChatEvent, ChatHandle, TeamMember, Usage } from "../providers/types";
import { extractPlan, plannerPromptParts } from "./planner";
import { chooseOrchestrator, LEVEL_PROMPT, readLevel, type OrchestratorChoice, type PlanPhase } from "../orchestrator";
import { joinPrompt } from "./prompts";
import { listFiles } from "./workspace";
import { quickFixAgent, quickFixTriage } from "./quick-fix";
import { adapterOf, isConnectionId, isToolId, PROVIDER_IDS, type AdapterSet, type ProviderId, type ToolId } from "../providers/types";

// Model ids: a connection's may have a slash (hosted models) and never reach a command line.
type Prepared = { mode?: ModeChoice; playbook?: ManagerPlaybook; runId: string; projectId: string; plan: Plan; agents: TeamAgent[]; panelTools?: ProviderId[]; routing?: RoutingMode; toolModels?: ToolModels; spentCalls?: number; budget?: { maxMicros: number; spentMicros: number } };
const modelPattern = (tool: unknown) => (isConnectionId(tool) ? MODEL_ID : MODEL_NAME);
import { directPlan, missingProjectFiles, parsePlan, TEAM_ROLES, type Plan } from "./plan";
import { DEFAULT_LIMITS, needsOf, reviewerFor, TeamRun, withoutManager, type RunOptions, type TeamAgent, type TeamEvent } from "./runner";
import { isCapability, isPermission, missingText, qualified } from "./assignment";
import { knownReferences } from "./mission";
import { ProjectDecisions, type UserQuestion } from "./communication";
import { fileVersions } from "./workspace";
import { isRoutingMode, type RoutingMode, type ToolModel } from "./routing";
import { toolLabel, type TaskReason } from "./recovery";
import { MODEL_ID } from "../connections/openai-compatible";
import { pruneHistory, RunSnapshot, undoRun } from "./history";
import type { CheckpointStore, RunState } from "./checkpoint";
import { accessService } from "../access/registry";
import { cliGraph } from "./graph";
import type { ComplexityAdvice, IntelligentRouter, RoutingTask } from "../intelligent-routing";

// Graphify for discovery tasks, when it is installed and the project has a graph (graph.ts).
const CODE_GRAPH = cliGraph();

// Team runs between the window and the runner, free of Electron so it is unit-tested. The plan came
// from a model and the agents from the window, so both are validated here.

const ID = /^[A-Za-z0-9_-]{1,100}$/;
const ROLE = /^[A-Za-z][A-Za-z ]{0,39}$/;
export const MAX_AGENTS = 40;

export function parseAgents(value: unknown): TeamAgent[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_AGENTS) throw new Error("Invalid team.");
  return value.map((raw: unknown) => {
    const a = (raw ?? {}) as Record<string, unknown>;
    const model = a.model === null || a.model === undefined || a.model === "" || a.model === "default" ? null : a.model;
    const effort = a.effort === null || a.effort === undefined || a.effort === "" ? null : a.effort;
    if (typeof a.id !== "string" || !ID.test(a.id)) throw new Error("Invalid agent id.");
    if (typeof a.name !== "string" || !a.name.trim() || a.name.length > 48) throw new Error("Invalid agent name.");
    if (typeof a.role !== "string" || !ROLE.test(a.role) || a.role === "Manager") throw new Error("Invalid agent role.");
    if (!Number.isInteger(a.priority) || (a.priority as number) < 0 || (a.priority as number) > 9999) throw new Error("Invalid agent priority.");
    if (!isToolId(a.tool)) throw new Error("Invalid agent tool.");
    if (model !== null && (typeof model !== "string" || !modelPattern(a.tool).test(model))) throw new Error("Invalid agent model.");
    if (effort !== null && (typeof effort !== "string" || !EFFORT_NAME.test(effort))) throw new Error("Invalid agent effort.");
    const models = Array.isArray(a.models) ? a.models.filter((m): m is string => typeof m === "string" && modelPattern(a.tool).test(m)).slice(0, 16) : [];
    const toolName = isConnectionId(a.tool) && typeof a.toolName === "string" && a.toolName.trim() ? a.toolName.trim().slice(0, 48) : null;
    const refs = parseSkillRefs(a);
    const skills = skillsFor(refs.agentKey, refs.projectSkills);
    // Backup agents for a usage limit: ids of other agents in this team, in priority order.
    const backups = Array.isArray(a.backups) ? [...new Set(a.backups.filter((b): b is string => typeof b === "string" && ID.test(b) && b !== a.id))].slice(0, 8) : [];
    const backupMode = a.backupMode === "ask" ? "ask" : "auto";
    // A saved agent's custom instructions, from the profile store (never from the window), as they are now.
    const instructions = instructionsFor(refs.agentKey);
    // Phase 3 (assignment.ts): capabilities it declares beyond its role's, and its permissions (a declared list
    // replaces the role's); unknown words are dropped.
    const capabilities = Array.isArray(a.capabilities) ? [...new Set(a.capabilities.filter(isCapability))] : [];
    const permissions = Array.isArray(a.permissions) ? [...new Set(a.permissions.filter(isPermission))] : null;
    return { id: a.id, name: a.name.trim(), role: a.role, priority: a.priority as number, tool: a.tool as ToolId, ...(toolName ? { toolName } : {}), model: model as string | null, effort: effort as string | null, ...(models.length ? { models } : {}), ...refs, ...(skills.length ? { skills } : {}), ...(instructions ? { instructions } : {}), ...(backups.length ? { backups, backupMode } : {}), ...(a.ready === false ? { ready: false } : {}), ...(capabilities.length ? { capabilities } : {}), ...(permissions ? { permissions } : {}), ...(a.modelPinned === true && model ? { modelPinned: true } : {}) };
  });
}

export function parseTeamMembers(value: unknown): TeamMember[] {
  const raw = value ?? [];
  if (!Array.isArray(raw) || raw.length > MAX_AGENTS) throw new Error("Invalid team.");
  return raw.map((member: unknown) => {
    const m = member as Record<string, unknown> | null;
    if (!m || typeof m.name !== "string" || !m.name.trim() || m.name.length > 48 || typeof m.role !== "string" || !ROLE.test(m.role)) throw new Error("Invalid team.");
    const tool = isToolId(m.tool) ? m.tool : null;
    const model = typeof m.model === "string" && modelPattern(tool).test(m.model) ? m.model : null;
    const models = Array.isArray(m.models) ? m.models.filter((x): x is string => typeof x === "string" && modelPattern(tool).test(x)).slice(0, 16) : [];
    const refs = parseSkillRefs(m);
    const skills = skillsFor(refs.agentKey, refs.projectSkills);
    const capabilities = Array.isArray(m.capabilities) ? [...new Set(m.capabilities.filter(isCapability))] : [];
    const permissions = Array.isArray(m.permissions) ? [...new Set(m.permissions.filter(isPermission))] : null;
    const priority = Number.isInteger(m.priority) ? (m.priority as number) : null;
    return { name: m.name.trim(), role: m.role, ready: m.ready === true, ...(tool ? { tool } : {}), ...(model ? { model } : {}), ...(models.length ? { models } : {}), ...(models.length && m.levels === true ? { levels: true } : {}), ...refs, ...(skills.length ? { skills } : {}), ...(capabilities.length ? { capabilities } : {}), ...(permissions ? { permissions } : {}), ...(priority !== null ? { priority } : {}), ...(m.busy === true ? { busy: true } : {}) };
  });
}

// A task's model stays only when the agent that will do it has that model (its tool offers it).
function keepModel<T extends { model?: string }>(task: T, agent: TeamAgent | undefined): T {
  if (!task.model) return task;
  if (agent?.models?.includes(task.model)) return task;
  const rest = { ...task };
  delete rest.model;
  return rest;
}

// The Manager may name the agent for a task. A name that matches a working agent with the task's role
// becomes that task's first agent; any other name is dropped. A task without a (valid) name gets its agent when
// it starts (runner freeFirst, acceptance criteria AC-21): the role's highest-priority agent that is free then, so
// tasks that run at the same time go to different agents, and different AIs, instead of all to one.
export function assignAgents(plan: Plan, agents: TeamAgent[]): Plan {
  return {
    ...plan,
    tasks: plan.tasks.map((t) => {
      if (t.agentId && agents.some((a) => a.id === t.agentId)) return keepModel(t, agents.find((a) => a.id === t.agentId));
      if (!t.agent) return keepModel(t, agents.filter((a) => a.role === t.role).sort((a, b) => a.priority - b.priority)[0]);
      const match = agents.find((a) => a.role === t.role && a.name.toLowerCase() === t.agent!.toLowerCase());
      if (match) return keepModel({ ...t, agent: match.name, agentId: match.id }, match);
      const rest = { ...t };
      delete rest.agent;
      delete rest.why;
      return rest;
    }),
  };
}

export type TeamEmit = (runId: string, event: TeamEvent) => void;

// A run the window may still retry a task of: kept in memory after it finished, and rebuilt from its
// checkpoint after the app restarts (checkpoint.ts). emit: where its events go now.
interface KeptRun { mode?: ModeChoice; playbook?: ManagerPlaybook; projectId: string; run: TeamRun; plan: Plan; coordId: string; retries: number; emit: TeamEmit | null; panelTools?: ProviderId[]; routing?: RoutingMode; toolModels?: ToolModels; spentCalls?: number; budget?: { maxMicros: number; spentMicros: number } }
type ToolModels = Partial<Record<string, ToolModel[]>>;

// The models each signed-in AI offers (from its status), for routing: only names the command line accepts.
export function parseToolModels(raw: unknown): ToolModels {
  const out: ToolModels = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [tool, list] of Object.entries(raw as Record<string, unknown>)) {
    if (!isToolId(tool) || !Array.isArray(list)) continue;
    out[tool] = list.slice(0, 32).flatMap((m) => {
      const v = (m ?? {}) as Record<string, unknown>;
      if (typeof v.id !== "string" || !modelPattern(tool).test(v.id)) return [];
      const efforts = Array.isArray(v.efforts) ? v.efforts.filter((e): e is string => typeof e === "string" && EFFORT_NAME.test(e)).slice(0, 8) : [];
      return [{ id: v.id, efforts }];
    });
  }
  return out;
}
const KEEP_RUNS = 12;

// taskIds: several tasks at once (the ones an answer from the person was waiting for, phase 6); taskId is the first.
export type RetryPrepared = { kept: KeptRun; runId: string; taskId: string; taskIds?: string[]; agents: TeamAgent[]; coordId: string; scope: Plan; switchTo?: string };

export class TeamService {
  private runs = new Map<string, { projectId: string; run: TeamRun }>();
  private kept = new Map<string, KeptRun>();
  // Retries being checked or started, so a double click never starts two attempts.
  private retrying = new Set<string>();
  // The latest agents per project (launch, retry, and the window's changes during a run), phase 3.
  private readonly liveAgents = new Map<string, TeamAgent[]>();
  // Models turned off in each project (model-switches.ts), as the window last sent them. Every team the window sends is
  // read through it, so routing, the per-request model choice and backups never use a model that is off.
  private readonly modelsOff = new Map<string, ModelsOff>();
  private agentsIn(v: Record<string, unknown>, value: unknown = v.agents): TeamAgent[] {
    const projectId = typeof v.projectId === "string" ? v.projectId : "";
    if (v.modelsOff !== undefined && projectId) this.modelsOff.set(projectId, parseModelsOff(v.modelsOff));
    const off = this.modelsOff.get(projectId);
    return parseAgents(value).map((a) => agentWithModelsOff(a, off));
  }
  private planning = new Map<string, ChatHandle>();
  // How runs run the project's tests (test-check.ts); set by the app at start. Unset: tests are not run.
  private testRunner: RunOptions["tests"] | undefined;
  private checksFor: ((projectId: string) => RunOptions["checks"]) | undefined;
  private webFor: ((projectId: string) => RunOptions["webSearch"] | null) | undefined;

  constructor(
    private readonly adapters: AdapterSet,
    private readonly workspaceFor: (projectId: string) => string,
    private readonly cwd: () => string,
    // Sees every run's events, with the run's local project and plan (Teams briefs, phase 3).
    private readonly observe?: (info: { runId: string; localProjectId: string; plan: Plan }, event: TeamEvent) => void,
    // Teams: what teammates are doing in this project right now, for the Planner.
    private readonly teamNow: (projectId: string) => string | null = () => null,
    // Task checkpoints on this computer, so a backup agent or a restarted app continues a run.
    private readonly checkpoints: CheckpointStore | null = null,
    // Phase 6 (communication.ts): the person's decisions per project (pending questions and answers), on this computer.
    readonly decisions: ProjectDecisions = new ProjectDecisions(null),
    private readonly router?: IntelligentRouter,
    private readonly shared?: SharedOrchestration,
  ) {}

  useTests(tests: RunOptions["tests"]): void {
    this.testRunner = tests;
  }

  // Step 1: the project's own checks for each run (project-checks.ts chooseCheckRunner): Docker, else this computer when
  // the project turned local checks on, else none.
  useChecks(checksFor: (projectId: string) => RunOptions["checks"]): void {
    this.checksFor = checksFor;
  }

  // Web search for agents, per project: null unless the person allowed web search for it (web-research.ts teamWebSearch).
  useWebSearch(webFor: (projectId: string) => RunOptions["webSearch"] | null): void {
    this.webFor = webFor;
  }

  // Validates a start request without starting anything (so a reservation can be made first).
  preview(p: Prepared) {
    return new TeamRun({ plan: p.plan, agents: p.agents, adapters: this.adapters,
      projectId:p.projectId, reviewByRisk:true, mode:p.mode ?? "auto", ...(p.playbook ? {playbook:p.playbook} : {}),
      workspace: this.workspaceFor(p.projectId), cwd: this.cwd(), emit() {},
      usageLeft: () => sharedLimits.left(), pool: p.panelTools ?? [], panelTools: p.panelTools ?? [] }).preview();
  }

  prepare(raw: unknown): Prepared {
    const v = (raw ?? {}) as Record<string, unknown>;
    if (typeof v.runId !== "string" || !ID.test(v.runId)) throw new Error("Invalid run id.");
    if (typeof v.projectId !== "string" || !ID.test(v.projectId)) throw new Error("Invalid project id.");
    const agents = this.agentsIn(v);
    const approvedShared = sharedBook(this.shared?.view(v.projectId) ?? null);
    const playbook = approvedShared ?? this.decisions.playbook(v.projectId);
    const parsed = parsePlan(v.plan, [...new Set(agents.map((a) => a.role))]);
    const plan = assignAgents({ ...parsed, tasks: parsed.tasks.map((task) => ({
      ...applyPlaybook(task, playbook), ...(approvedShared ? { sharedPlaybookVersion: approvedShared.version } : {}),
    })) }, agents);
    // A handoff that refers to a project file that is not there is refused now, before anything
    // starts, instead of sending the task without it.
    const existing = listFiles(this.workspaceFor(v.projectId));
    const missing = missingProjectFiles(plan, existing);
    if (missing.length) {
      throw new Error(`The plan refers to files that are not in the project folder: ${missing.map((m) => `${m.file} (task ${m.taskId})`).join(", ")}. Add them, or ask the Manager for a new plan.`);
    }
    // Phase 6: project files a task's own text names but its handoff does not list become references, so the
    // specialist gets them with its mission instead of asking (only files that exist; never invented paths).
    for (const t of plan.tasks) {
      if (!t.handoff) continue;
      for (const file of knownReferences(plan, t, existing)) t.handoff.references.push({ file, why: "Named in the task.", full: false });
    }
    const runId = v.runId;
    const projectId = v.projectId;
    if (this.runs.has(runId)) throw new Error("This run already exists.");
    if ([...this.runs.values()].some((r) => r.projectId === projectId)) throw new Error("The team is already working in this project. Stop it or wait.");
    // The AIs that review a "panel" task: the tools connected with a subscription on this computer.
    const panelTools = Array.isArray(v.panelTools) ? [...new Set(v.panelTools.filter((t): t is ProviderId => PROVIDER_IDS.includes(t as ProviderId)))] : [];
    if (v.codexOnly === true) plan.codexOnly = true;
    plan.pool = panelTools.filter(t => (!plan.codexOnly || t === "codex") && !sharedLimits.limit(t));
    // AI & Billing: how Orqestra chooses a model for each request (routing.ts), and the models to choose from.
    const routing = isRoutingMode(v.routing) ? v.routing : null;
    const toolModels = routing ? toolModelsWithModelsOff(parseToolModels(v.toolModels), this.modelsOff.get(v.projectId as string)) : {};
    // A re-plan in a chain: the requests the chain's earlier runs used count against this run's budget too.
    const spentCalls = typeof v.spentCalls === "number" && Number.isInteger(v.spentCalls) && v.spentCalls > 0 ? Math.min(v.spentCalls, 10_000) : 0;
    if (spentCalls >= DEFAULT_LIMITS.maxCalls) throw new Error(`The ${DEFAULT_LIMITS.maxCalls} agent requests for this piece of work are used up.`);
    // The chain's cost budget (micro-dollars): what earlier rounds and re-plans spent counts (runner.ts budget).
    const b = (v.budget ?? null) as { maxMicros?: unknown; spentMicros?: unknown } | null;
    const budget = b && typeof b === "object" && typeof b.maxMicros === "number" && Number.isFinite(b.maxMicros) && b.maxMicros > 0 && b.maxMicros <= 100_000_000
      ? { maxMicros: Math.round(b.maxMicros), spentMicros: typeof b.spentMicros === "number" && Number.isFinite(b.spentMicros) && b.spentMicros > 0 ? Math.round(b.spentMicros) : 0 } : null;
    if (budget && budget.spentMicros >= budget.maxMicros) throw new Error(`The cost budget of $${(budget.maxMicros / 1_000_000).toFixed(2)} for this piece of work is used up.`);
    // Step 4: solo or team for this run, as the person chose under Settings (auto by default).
    const mode: ModeChoice = isModeChoice(v.mode) ? v.mode : "auto";
    return { mode, runId, projectId, playbook, plan, agents, ...(spentCalls ? { spentCalls } : {}), ...(budget ? { budget } : {}), ...(plan.pool.length ? { panelTools: plan.pool } : {}), ...(routing ? { routing, toolModels } : {}) };
  }

  // A request the user gives one agent directly, from its panel in the tree: a one-task plan for that agent.
  prepareDirect(raw: unknown): { runId: string; projectId: string; plan: Plan; agents: TeamAgent[] } {
    const v = (raw ?? {}) as Record<string, unknown>;
    if (typeof v.runId !== "string" || !ID.test(v.runId)) throw new Error("Invalid run id.");
    if (typeof v.projectId !== "string" || !ID.test(v.projectId)) throw new Error("Invalid project id.");
    const agents = this.agentsIn(v);
    const agent = agents.find((a) => a.id === v.agentId);
    if (!agent) throw new Error("This agent does not run on Claude Code, Codex, Gemini, Copilot or Kimi yet. Set its tool first.");
    // A quick fix (Settings → AI): no AI review, only when the rules call the request one small change for a Builder.
    const plan = directPlan(v.request, agent, v.quick === true && quickFixTriage(v.request) !== null && quickFixAgent([agent]) !== null);
    if (this.runs.has(v.runId)) throw new Error("This run already exists.");
    if ([...this.runs.values()].some((r) => r.projectId === v.projectId)) throw new Error("The team is already working in this project. Stop it or wait.");
    return { runId: v.runId, projectId: v.projectId, plan, agents };
  }

  // Step 5, quick fixes (quick-fix.ts): the Builder that takes this message straight away, or null when the Manager
  // should have it: the rules are not sure it is one small change, nothing is built yet, the team is already working in
  // the project, or no Builder is ready. Starts nothing; the window then asks for the run with prepareDirect.
  quickFix(raw: unknown): { agentId: string; name: string; reason: string } | null {
    const v = (raw ?? {}) as Record<string, unknown>;
    if (typeof v.projectId !== "string" || !ID.test(v.projectId)) throw new Error("Invalid project id.");
    const triage = quickFixTriage(v.text);
    if (!triage || [...this.runs.values()].some((r) => r.projectId === v.projectId)) return null;
    try {
      if (!listFiles(this.workspaceFor(v.projectId), 1).length) return null;
      const agent = quickFixAgent(this.agentsIn(v));
      return agent ? { agentId: agent.id, name: agent.name, reason: triage.reason } : null;
    } catch {
      return null;
    }
  }

  // Whether a team is at work in the project right now.
  working(projectId: string): boolean {
    return [...this.runs.values()].some((r) => r.projectId === projectId);
  }

  start(raw: unknown, emit: TeamEmit, writeGuard?: { authorize(paths: string[]): Promise<void> }): string {
    return this.launch(this.prepare(raw), emit, writeGuard);
  }

  launch(prepared: Prepared, emit: TeamEmit, writeGuard?: { authorize(paths: string[]): Promise<void> }): string {
    const { runId, projectId, plan, agents } = prepared;
    if (this.runs.has(runId)) throw new Error("This run already exists.");
    if ([...this.runs.values()].some((r) => r.projectId === projectId)) throw new Error("The team is already working in this project. Stop it or wait.");
    const workspace = this.workspaceFor(projectId);
    const kept: KeptRun = { ...(prepared.mode ? { mode: prepared.mode } : {}), projectId, run: null as unknown as TeamRun, plan, coordId: runId, retries: 0, emit, ...(prepared.playbook ? { playbook: prepared.playbook } : {}), ...(prepared.panelTools ? { panelTools: prepared.panelTools } : {}), ...(prepared.routing ? { routing: prepared.routing, toolModels: prepared.toolModels ?? {} } : {}), ...(prepared.spentCalls ? { spentCalls: prepared.spentCalls } : {}), ...(prepared.budget ? { budget: prepared.budget } : {}) };
    this.liveAgents.set(projectId, agents);
    const run = this.makeRun(runId, kept, agents, writeGuard);
    kept.run = run;
    this.keep(runId, kept);
    this.runs.set(runId, { projectId, run });
    void run.start().catch((error: unknown) => {
      emit(runId, { type: "run-finished", status: "failed", summary: error instanceof Error ? error.message : String(error), files: [], calls: 0, usage: { inputTokens: 0, outputTokens: 0 } });
      try {
        accessService()?.runEvent(projectId, runId, { type: "run-finished", status: "failed" });
      } catch {
        /* recording never affects the run */
      }
    }).finally(() => {
      this.runs.delete(runId);
      try {
        pruneHistory(workspace);
      } catch {
        /* old undo history that cannot be removed now is removed after a later run */
      }
    });
    return runId;
  }

  // A run with its events wired to the window, the run review, Teams, and its checkpoint on disk.
  private makeRun(runId: string, kept: KeptRun, agents: TeamAgent[], writeGuard?: { authorize(paths: string[]): Promise<void> }, restore?: RunState): TeamRun {
    const { projectId, plan } = kept;
    const workspace = this.workspaceFor(projectId);
    const snapshot = new RunSnapshot(workspace, runId, plan.goal);
    // Computer access: what this project's agents may read or run on this computer (checked at each use).
    const access = accessService();
    const computer = access?.gateFor(projectId, runId);
    const registry = workspaces();
    const location = registry?.resolver.resolve(projectId, "team-run");
    const virtualResources = access && location?.dir === workspace ? new VirtualResources(location, access) : undefined;
    const indexSources = registry && access && computer && location && virtualResources
      ? (agent: TeamAgent, metadataOnly = false): IndexSource[] => {
        const folders = computer.folders(agent.agentKey);
        if (!folders.length) return [];
        const sources: IndexSource[] = [];
        let locations;
        try { locations = registry.resolver.config(projectId).locations; } catch { return sources; }
        for (const registered of locations) {
          if (registered.kind !== "local" && !(registered.kind === "github" && !registered.linked)) continue;
          const local = registry.resolver.localPath(projectId, registered).path;
          const folder = folders.find((entry) => entry.path === local);
          if (!folder || folder.path === location.dir) continue;
          const grant = { folderId: folder.id, agentKey: agent.agentKey };
          const resources = new VirtualResources({
            ...location, purpose: "access", location: registered, dir: folder.path, source: "granted-folder",
          }, access, grant);
          sources.push({ id: registered.id, resources, paths: new Set(metadataOnly ? [] : access.grantedWorkspaceFiles(projectId, folder.path, grant, INDEX_FILE_LIMIT)) });
        }
        return sources;
      } : undefined;
    const store = this.checkpoints;
    const checkpoints = store ? { save: (state: RunState) => store.save({ version: 1, runId, projectId, plan, savedAt: new Date().toISOString(), ...state }) } : undefined;
    return new TeamRun({ runId, projectId, decisions: this.decisions, reviewByRisk: true, mode: kept.mode ?? "auto", ...(this.testRunner ? { tests: this.testRunner } : {}), checks: this.checksFor?.(projectId) ?? null, ...(this.webFor?.(projectId) ? { webSearch: this.webFor(projectId)! } : {}), playbook: kept.playbook ?? sharedBook(this.shared?.view(projectId) ?? null) ?? this.decisions.playbook(projectId),
      ...(this.shared ? { sharedContext: () => this.shared?.view(projectId) ?? null, refreshSharedContext: () => this.shared!.load(projectId) } : {}), ...(access && virtualResources ? { memory: (id) => access.missionMemory(id) } : {}), plan, agents, agentsNow: () => this.liveAgents.get(projectId) ?? agents, adapters: this.adapters, workspace, cwd: this.cwd(), snapshot, graph: CODE_GRAPH, usageLeft: () => sharedLimits.left(), ...(kept.spentCalls && !restore ? { spentCalls: kept.spentCalls } : {}), ...(kept.budget ? { budget: restore ? { maxMicros: kept.budget.maxMicros, spentMicros: 0 } : kept.budget } : {}), ...(kept.panelTools ? { panelTools: kept.panelTools, pool: kept.panelTools } : {}), ...(kept.routing ? { routing: kept.routing, toolModels: kept.toolModels ?? {} } : {}), ...(this.router ? { router: this.router } : {}), ...(writeGuard ? { writeGuard } : {}), ...(computer ? { computer } : {}), ...(virtualResources ? { virtualResources } : {}), ...(indexSources ? { indexSources } : {}), ...(checkpoints ? { checkpoints } : {}), ...(restore ? { restore } : {}), emit: (event) => {
      kept.emit?.(runId, event);
      // The run's review (Manager chat → Review changes) shows what the app saw: outcomes per task.
      try {
        accessService()?.runEvent(projectId, runId, event);
      } catch {
        /* recording never affects the run */
      }
      // What the agents write stays on this computer: it is shown in the window, never shared.
      if (event.type === "output") return;
      try {
        // A retry is coordinated (reservation, brief) under its own id; the window keeps the run's id.
        this.observe?.({ runId: kept.coordId, localProjectId: projectId, plan }, event);
      } catch {
        /* an observer never affects the run */
      }
    } });
  }

  // After a restart: the run rebuilt from its checkpoint (finished tasks keep their output).
  private restored(runId: string, projectId: string, agents: TeamAgent[]): KeptRun | null {
    const cp = this.checkpoints?.load(runId);
    if (!cp || cp.projectId !== projectId) return null;
    const kept: KeptRun = { projectId, run: null as unknown as TeamRun, plan: cp.plan, ...(cp.plan.pool ? {panelTools: cp.plan.pool} : {}), coordId: runId, retries: 0, emit: null };
    kept.run = this.makeRun(runId, kept, agents, undefined, cp);
    this.keep(runId, kept);
    return kept;
  }

  private keep(runId: string, entry: KeptRun): void {
    this.kept.delete(runId);
    this.kept.set(runId, entry);
    while (this.kept.size > KEEP_RUNS) this.kept.delete(this.kept.keys().next().value!);
  }

  // Validates a retry of one task of a finished run, without starting it. Throws with a message the
  // card shows; the caller then checks the tools and Teams reservations and calls launchRetry.
  suggestions(raw: unknown) {
    const v = (raw ?? {}) as Record<string, unknown>;
    if (typeof v.runId !== "string" || !ID.test(v.runId) || typeof v.projectId !== "string" || !ID.test(v.projectId)) return [];
    const agents = parseAgents(v.agents);
    const kept = this.kept.get(v.runId) ?? this.restored(v.runId, v.projectId, agents);
    if (!kept || kept.projectId !== v.projectId) return [];
    const task = kept.plan.tasks.find(t => t.id === v.taskId);
    return task ? kept.run.replacements(task, agents) : [];
  }

  prepareRetry(raw: unknown): RetryPrepared {
    const v = (raw ?? {}) as Record<string, unknown>;
    if (typeof v.runId !== "string" || !ID.test(v.runId)) throw new Error("Invalid run id.");
    if (typeof v.projectId !== "string" || !ID.test(v.projectId)) throw new Error("Invalid project id.");
    if (typeof v.taskId !== "string" || !ID.test(v.taskId)) throw new Error("Invalid task id.");
    const agentsNow = this.agentsIn(v);
    const kept = this.kept.get(v.runId) ?? this.restored(v.runId, v.projectId, agentsNow);
    if (!kept || kept.projectId !== v.projectId) throw new Error("This run's details are no longer on this computer (the app was restarted and no checkpoint was kept), so its task cannot be retried here. Ask the Manager to fix it instead.");
    if (this.retrying.has(v.runId) || kept.run.running) throw new Error("This task is already being retried.");
    if ([...this.runs.values()].some((r) => r.projectId === v.projectId)) throw new Error("The team is already working in this project. Stop it or wait.");
    const task = kept.plan.tasks.find((t) => t.id === v.taskId);
    if (!task) throw new Error("Unknown task.");
    if (!["failed", "blocked", "stopped"].includes(kept.run.statusOf(task.id) ?? "")) throw new Error("Only a task that failed or is blocked can be retried.");
    const agents = agentsNow;
    // Retry with a backup agent the card offered after a usage limit.
    const switchTo = typeof v.switchTo === "string" && ID.test(v.switchTo) ? v.switchTo : undefined;
    if (switchTo && !agents.some((a) => a.id === switchTo && kept.run.canReplace(task, a))) throw new Error("That backup agent is no longer in the team with this task's role.");
    this.retrying.add(v.runId);
    kept.retries += 1;
    // Coordinated under a new id: the earlier attempt's reservation and brief are final.
    const coordId = `${v.runId}-retry${kept.retries}`.slice(0, 100);
    const dependents = kept.plan.tasks.filter((t) => t.dependsOn.includes(task.id));
    const scope: Plan = { ...kept.plan, tasks: [task, ...dependents] };
    return { kept, runId: v.runId, taskId: task.id, agents, coordId, scope, ...(switchTo ? { switchTo } : {}) };
  }

  // Whether the tools the retried task needs are signed in, as a reason the card can act on.
  async retryReadiness(p: RetryPrepared): Promise<TaskReason | null> {
    const task = p.kept.plan.tasks.find((t) => t.id === p.taskId)!;
    // Retrying with a backup checks that backup's tool; otherwise the task's agents in priority order.
    const chosen = p.switchTo ? p.agents.filter((x) => x.id === p.switchTo) : [];
    // Phase 3: the agents qualified by capability and permission (assignment.ts), in the order they are chosen.
    const workers = chosen.length ? chosen : qualified(withoutManager(p.agents), needsOf(task));
    if (!workers.length) { const missing = missingText(withoutManager(p.agents), needsOf(task)); return { kind: "agent_missing", title: `No agent in the team may do this task. ${missing}`, detail: missing, role: task.role }; }
    const reviewer = p.kept.run.checkpointOf(task.id)?.pendingReview && p.switchTo ? null :
      reviewerFor(workers[0]!, p.agents, task.review?.[0] ?? "review", a => a.ready !== false &&
        (!p.kept.plan.codexOnly || a.tool === "codex") && !sharedLimits.limit(a.tool, a.model));
    const tools = [...new Set([workers[0]!.tool, ...(reviewer ? [reviewer.tool] : [])])];
    for (const tool of tools) {
      let ready = false;
      let problem: string;
      try {
        const adapter = isConnectionId(tool) ? this.adapters.connections?.adapter(tool) : this.adapters[tool];
        if (!adapter) throw new Error(isConnectionId(tool) ? "This AI connection was removed. Choose another under the agent's settings." : "This tool is not available in this version of Orqestra.");
        const status = await adapter.status();
        ready = status.installed && status.signedIn && status.subscription;
        problem = status.problem ?? (status.installed ? (status.signedIn ? "Not signed in with a subscription." : "Not signed in.") : "Not installed.");
      } catch (error) {
        problem = error instanceof Error ? error.message : String(error);
      }
      if (!ready) {
        const who = tool === workers[0]!.tool ? workers[0]! : reviewer!;
        return { kind: "signed_out", title: `${toolLabel(who)} is not ready for ${who.name}. Sign in, then retry.`, detail: problem, provider: tool, agentId: who.id, agentName: who.name };
      }
    }
    return null;
  }

  // Starts a prepared retry. Events go to the window under the run's own id, so its card updates.
  launchRetry(p: RetryPrepared, emit: TeamEmit, writeGuard?: { authorize(paths: string[]): Promise<void> }): void {
    const { kept, runId } = p;
    kept.coordId = p.coordId;
    kept.emit = emit;
    this.runs.set(runId, { projectId: kept.projectId, run: kept.run });
    this.liveAgents.set(kept.projectId, p.agents);
    void kept.run.retry(p.taskIds?.length ? p.taskIds : p.taskId, p.agents, writeGuard, p.switchTo ? { switchTo: p.switchTo } : {}).catch((error: unknown) => {
      emit(runId, { type: "run-finished", status: "failed", summary: error instanceof Error ? error.message : String(error), files: [], calls: 0, usage: { inputTokens: 0, outputTokens: 0 } });
    }).finally(() => {
      this.runs.delete(runId);
      this.retrying.delete(runId);
    });
  }

  // ---- Phase 6: the person's answers to specialists' questions (communication.ts) -------------------------------------

  // The questions still waiting for the person in a project (the window shows them again after a restart).
  questions(projectId: unknown): UserQuestion[] {
    if (typeof projectId !== "string" || !ID.test(projectId)) throw new Error("Invalid project id.");
    return this.decisions.pending(projectId);
  }

  // The person answered a question in the Manager chat. The answer is kept in the project's decisions and reaches every
  // task that asked it, by code: a running run tries them again at once; a finished one is resumed like a Retry of
  // those tasks (the caller checks tools and reservations, then launchRetry). A second answer to the same question
  // starts nothing.
  answer(raw: unknown): { status: "resumed"; ids: string[] } | { status: "already" | "nothing" } | { status: "retry"; prepared: RetryPrepared } {
    const v = (raw ?? {}) as Record<string, unknown>;
    if (typeof v.projectId !== "string" || !ID.test(v.projectId)) throw new Error("Invalid project id.");
    if (typeof v.key !== "string" || !/^[0-9a-f]{16}$/.test(v.key)) throw new Error("Unknown question.");
    if (typeof v.answer !== "string" || !v.answer.trim() || v.answer.length > 2000) throw new Error("The answer is empty or too long.");
    const projectId = v.projectId;
    const q = this.decisions.get(projectId, v.key);
    if (!q) throw new Error("Unknown question.");
    const refs = Object.keys(q.basis);
    const done = this.decisions.answer(projectId, v.key, v.answer.trim(), Object.fromEntries(fileVersions(this.workspaceFor(projectId), refs)));
    // A repeated answer never starts a second run: it only resumes tasks still waiting for it (none, once resumed).
    const repeat = !done?.fresh;
    const live = this.runs.get(q.runId);
    if (live && live.projectId === projectId && live.run.running) { const ids = live.run.answered(v.key); return repeat && !ids.length ? { status: "already" } : { status: "resumed", ids }; }
    // The team as the window has it now (sent with the answer, like a Retry); after a restart nothing else knows it.
    const sent = Array.isArray(v.agents) && v.agents.length ? this.agentsIn(v) : null;
    if (sent) this.liveAgents.set(projectId, sent);
    const agents = sent ?? this.liveAgents.get(projectId);
    const kept = this.kept.get(q.runId) ?? (agents ? this.restored(q.runId, projectId, agents) : null);
    if (!kept || kept.projectId !== projectId || !agents?.length) return { status: repeat ? "already" : "nothing" };
    const ids = kept.run.answered(v.key);
    if (!ids.length || this.retrying.has(q.runId) || kept.run.running) return { status: repeat ? "already" : "nothing" };
    if ([...this.runs.values()].some((r) => r.projectId === projectId)) return { status: "nothing" };
    this.retrying.add(q.runId);
    kept.retries += 1;
    const coordId = `${q.runId}-retry${kept.retries}`.slice(0, 100);
    const tasks = kept.plan.tasks.filter((t) => ids.includes(t.id) || t.dependsOn.some((d) => ids.includes(d)));
    return { status: "retry", prepared: { kept, runId: q.runId, taskId: ids[0]!, taskIds: ids, agents, coordId, scope: { ...kept.plan, tasks } } };
  }

  // The person's saved decisions in a project, and a change to one: a new answer (replace) or taking it back (revoke).
  decisionsOf(projectId: unknown): UserQuestion[] {
    if (typeof projectId !== "string" || !ID.test(projectId)) throw new Error("Invalid project id.");
    return this.decisions.decided(projectId);
  }
  changeDecision(raw: unknown): UserQuestion {
    const v = (raw ?? {}) as Record<string, unknown>;
    if (typeof v.projectId !== "string" || !ID.test(v.projectId)) throw new Error("Invalid project id.");
    if (typeof v.key !== "string" || !/^[0-9a-f]{16}$/.test(v.key)) throw new Error("Unknown decision.");
    if (v.action === "share" || v.action === "privatize") {
      const category = DECISION_CATEGORIES.find((candidate): candidate is DecisionCategory => candidate === v.category);
      const updated = this.decisions.share(v.projectId, v.key, v.action === "share", category);
      if (!updated) throw new Error("Only an answered decision can be shared within the project.");
      return updated;
    }
    if (v.action === "revoke") return this.decisions.revoke(v.projectId, v.key) ?? (() => { throw new Error("That decision is not in effect."); })();
    if (v.action !== "replace" || typeof v.answer !== "string" || !v.answer.trim() || v.answer.length > 2000) throw new Error("Give the new answer.");
    const q = this.decisions.get(v.projectId, v.key);
    const basis = q ? Object.fromEntries(fileVersions(this.workspaceFor(v.projectId), Object.keys(q.basis))) : {};
    return this.decisions.replace(v.projectId, v.key, v.answer.trim(), basis) ?? (() => { throw new Error("That question has not been answered yet."); })();
  }

  async projectOrchestration(projectId: unknown, reload = true) {
    if (typeof projectId !== "string" || !ID.test(projectId)) throw new Error("Invalid project id.");
    const shared = await (reload ? this.shared?.load(projectId) : this.shared?.view(projectId)) ?? null;
    return { shared, playbook: this.decisions.playbook(projectId), memory: accessService()?.memoryOverview(projectId, (key, version) => {
        const decision = this.decisions.get(projectId, key);
        return decision?.status === "answered" && decision.visibility === "project" && decisionVersion(decision) === version;
      }) ?? [],
      decisions: this.decisions.decided(projectId).slice(0, 30) };
  }

  async changeOrchestration(raw: unknown) {
    const v = (raw ?? {}) as Record<string, unknown>;
    if (typeof v.projectId !== "string" || !ID.test(v.projectId)) throw new Error("Invalid project id.");
    if (v.action === "playbook") this.decisions.updatePlaybook(v.projectId, v.version, v.rules);
    else if (v.action === "revoke-memory" && typeof v.ref === "string" && v.ref.length < 160) {
      if (!accessService()?.revokeMemory(v.projectId, v.ref)) throw new Error("That memory entry is no longer available.");
    } else return this.changeSharedOrchestration(v.projectId, v);
    return this.projectOrchestration(v.projectId, false);
  }

  private async changeSharedOrchestration(projectId: string, request: Record<string, unknown>) {
    const shared = this.shared;
    const context = shared?.view(projectId);
    if (!shared || !context || context.role === "viewer") throw new Error("Project editor access is required.");
    // The edit carries the version displayed before the person edited it, never a silently refreshed base.
    const expected = typeof request.base === "number" ? request.base : null;
    let key: string, document: SharedDocument | null;
    let tasks: string[] = [];
    let base = expected;
    if (request.action === "share-playbook" || request.action === "propose-playbook") {
      const proposed = request.action === "propose-playbook";
      key = proposed ? resourceKey("proposal", context.userId + ":" + String(expected)) : "vf7.playbook";
      const rules = this.decisions.playbook(projectId).rules;
      document = proposed ? { kind: "proposal", rules, base: expected } : { kind: "playbook", rules };
      if (proposed) base = typeof request.proposalBase === "number" ? request.proposalBase : null;
    } else if (request.action === "approve-proposal") {
      const proposal = context.resources.find((r) => r.key === request.key && r.version === request.version && r.document?.kind === "proposal");
      if (proposal?.document?.kind !== "proposal") throw new Error("Refresh the proposal before approving it.");
      key = "vf7.playbook";
      base = proposal.document.base ?? null;
      document = { kind: "playbook", rules: proposal.document.rules };
    } else if (request.action === "revoke-shared" && typeof request.key === "string") {
      key = request.key;
      document = null;
    } else if (request.action === "publish-decision" && typeof request.key === "string") {
      const q = this.decisions.get(projectId, request.key);
      if (q?.status !== "answered" || !q.answer) throw new Error("Only an answered decision can be shared.");
      const basis = Object.entries(q.basis);
      if (basis.some(([, version]) => !version) || !this.decisions.valid(projectId, q.key, (paths) => fileVersions(this.workspaceFor(projectId), paths))) {
        throw new Error("The decision references changed or unavailable files.");
      }
      key = resourceKey("decision", context.userId + ":" + q.key);
      document = { kind: "decision", title: q.question.slice(0, 160), summary: q.answer.slice(0, 400), category: q.category ?? "decision",
        sources: basis.map(([path, version]) => ({ path, version: version! })) };
    } else if (request.action === "publish-memory" || request.action === "publish-handoff" || request.action === "publish-assessment") {
      const access = accessService();
      const entry = access?.missionMemory(projectId).find((result) => memoryRef(result) === request.ref);
      const memory = entry?.memory;
      if (!entry || !memory || memory.revoked || !isVerified(entry)) throw new Error("A current independently verified result is required.");
      const sources = memory.sources.map(({ path, version }) => ({ path, version }));
      if (!sources.length || sources.some(({ path, version }) => {
        try {
          const workspace = this.workspaceFor(projectId);
          const file = access!.inspectWorkspaceFile(projectId, workspace, path);
          return access!.readWorkspaceFile(projectId, workspace, path, file.stamp, 1, version).version !== version;
        } catch { return true; }
      })) throw new Error("The files behind this result have changed.");
      const decisionDeps: Record<string, number> = { ...memory.sharedDecisionVersions };
      for (const [decision, version] of Object.entries(memory.decisionVersions ?? {})) {
        const q = this.decisions.get(projectId, decision);
        const remoteKey = resourceKey("decision", context.userId + ":" + decision);
        const remote = context.resources.find((r) => r.key === remoteKey && r.document?.kind === "decision");
        if (!q || q.status !== "answered" || decisionVersion(q) !== version || remote?.document?.kind !== "decision" ||
          remote.document.summary !== q.answer?.replace(/\s+/g, " ").trim().slice(0, 400)) {
          throw new Error("Share the current approved decisions behind this result first.");
        }
        decisionDeps[remoteKey] = remote.version;
      }
      const kind = request.action === "publish-handoff" ? "handoff" : request.action === "publish-assessment" ? "assessment" : "memory";
      if (kind === "handoff") {
        if (typeof request.target !== "string" || !request.target) throw new Error("Choose the dependent shared task first.");
        tasks = [request.target];
      }
      const runId = entry.missionId.split(":")[0]!;
      const template = assessmentOf({ id: entry.taskId, role: memory.role, title: memory.title, goal: memory.title,
        deliverables: entry.changed, dependsOn: [], requires: memory.capabilities });
      const sourceTask = memory.sharedTask ?? taskKey(runId, { id: entry.taskId });
      key = resourceKey(kind, context.userId + ":" + entry.missionId + ":" + entry.version + ":" + tasks.join(","));
      document = { kind, title: memory.title, category: memory.category, sources, sourceTask,
        assessment: { template: template.id, version: template.version, criteria: memory.criteria ?? [] }, decisions: decisionDeps };
    } else throw new Error("Unknown project context action.");
    await shared.save(projectId, key, base, document, tasks);
    return this.projectOrchestration(projectId, false);
  }

  // A retry that was refused before it started (tools not ready, reservation conflict).
  cancelRetry(p: RetryPrepared): void {
    this.retrying.delete(p.runId);
  }

  private safeTeamNow(projectId: string): string | null {
    try {
      return this.teamNow(projectId);
    } catch {
      return null;
    }
  }

  // The team as the window has it now (phase 3): a running project's queued tasks are checked against it before they
  // start, so a permission taken away (or an agent removed) while a task waited counts.
  updateAgents(raw: unknown): number {
    const v = (raw ?? {}) as Record<string, unknown>;
    if (typeof v.projectId !== "string" || !ID.test(v.projectId)) throw new Error("Invalid project id.");
    const agents = Array.isArray(v.agents) && v.agents.length === 0 ? [] : this.agentsIn(v);
    this.liveAgents.set(v.projectId, agents);
    // Phase 5: the change drives the queue. A running run checks its queued tasks again, and a task blocked because no
    // agent could do it (or none could work) is tried again when one can now. The same team sent twice does nothing.
    for (const r of this.runs.values()) if (r.projectId === v.projectId) r.run.agentsChanged();
    return agents.length;
  }

  // Asks the Planner for a plan from the Manager's brief. Resolves with a validated plan, or throws with a
  // message the window can show.
  // Orchestrator to orchestrator (orchestrator.ts): with an Auto Planner and the tool's models, a strong orchestrator takes
  // the brief and judges it, then plans itself or hands the planning to the top orchestrator. onPhase tells the window
  // each step (routing, planning, dispatching) so the tree can show it.
  async plan(raw: unknown, onPhase?: (phase: PlanPhase) => void): Promise<{ plan: Plan; summary: string; usage: Usage | null; tool: string; model: string | null; effort: string | null; elapsedMs: number; orchestration?: { first: string; planner: string; escalated: boolean; complexity: number; why: string; firstUsage: Usage | null } }> {
    const v = (raw ?? {}) as Record<string, unknown>;
    if (typeof v.requestId !== "string" || !ID.test(v.requestId)) throw new Error("Invalid request id.");
    if (typeof v.projectId !== "string" || !ID.test(v.projectId)) throw new Error("Invalid project id.");
    if (typeof v.brief !== "string" || !v.brief.trim() || v.brief.length > 6000) throw new Error("The brief is empty or too long.");
    const [planner] = this.agentsIn(v, [v.planner]);
    if (v.codexOnly === true && planner!.tool !== "codex") throw new Error("This continuation needs a Codex Planner.");
    if (isConnectionId(planner!.tool) && this.adapters.connections?.billing?.(planner!.tool) === "api" && !sharedLimits.allowMetered)
      throw new Error("Metered API is off. Turn it on in AI accounts.");
    if (sharedLimits.limit(planner!.tool, planner!.model)) throw new Error("The Planner is out of usage. Choose another available Planner.");
    if (planner!.role !== "Planner") throw new Error("The plan can only be made by a Planner.");
    const agents = this.agentsIn(v);
    const team = parseTeamMembers(v.team);
    if (this.planning.has(v.requestId)) throw new Error("This request is already running.");
    const requestId = v.requestId;
    const shared = await this.shared?.load(v.projectId) ?? null;
    const playbook = sharedBook(shared) ?? this.decisions.playbook(v.projectId);
    const protocol = [managerProtocol(playbook, this.decisions.decided(v.projectId), v.brief, agents.map(({ role }) => role)),
      sharedManagerDecisions(shared, v.brief)].filter(Boolean).join("\n");
    const startedAt = Date.now();
    const adapter = adapterOf(this.adapters, planner!.tool);
    const phase = (p: PlanPhase) => { try { onPhase?.(p); } catch { /* the window's view never stops planning */ } };
    const orchestration = await this.orchestrate(v, planner!, adapter, requestId, phase);
    if (orchestration) Object.assign(planner!, { model: orchestration.planner.model, effort: orchestration.planner.effort });
    phase({ phase: "planning", requestId, model: planner!.model ?? null, tool: planner!.tool });
    const parts = plannerPromptParts(v.brief.trim(), planner!, team, listFiles(this.workspaceFor(v.projectId)), this.safeTeamNow(v.projectId), usageLeftText(sharedLimits.left()));
    const text = [parts.text, protocol].filter(Boolean).join("\n\n");
    // The Planner's fixed rules and format apart when the adapter takes them so (its prompt cache), else first in the text.
    const handle = adapter.chat({ provider: planner!.tool, model: planner!.model, effort: planner!.effort, history: [], text: adapter.takesStable ? text : joinPrompt({ stable: parts.stable, text }), ...(adapter.takesStable ? { stable: parts.stable } : {}), cwd: this.cwd(), raw: true });
    this.planning.set(requestId, handle);
    let last: ChatEvent | null = null;
    try {
      for await (const event of handle.events) last = event;
    } finally {
      this.planning.delete(requestId);
    }
    if (last?.type === "cancelled") throw new Error("Planning was stopped.");
    if (last?.type === "failed") throw new Error(`${planner!.name}: ${last.message}`);
    if (last?.type !== "completed") throw new Error(`${planner!.name} gave no answer.`);
    const { summary, value } = extractPlan(last.text);
    // The Planner's usage, so the run can show what planning cost (Stage 3).
    // The Planner may choose the team for the work: its roles are allowed, the window creates those agents before the start.
    // Who planned, with what, and for how long: shown with the run's models (reply details).
    const plan = assignAgents(parsePlan(value, [...new Set([...agents.map((a) => a.role), ...TEAM_ROLES])]), agents);
    phase({ phase: "dispatching", requestId, model: planner!.model ?? null, tool: planner!.tool, tasks: plan.tasks.map((t) => ({ id: t.id, role: t.role, agentId: t.agentId ?? null })) });
    return { plan, summary, usage: last.usage ?? null, tool: planner!.tool, model: planner!.model ?? null, effort: planner!.effort ?? null, elapsedMs: Date.now() - startedAt,
      ...(orchestration ? { orchestration: { first: orchestration.first.model, planner: orchestration.planner.model, escalated: orchestration.escalated, complexity: orchestration.complexity, why: orchestration.why, firstUsage: orchestration.firstUsage } } : {}) };
  }

  // Step 1 and 2 of orchestrator to orchestrator, only for an Auto Planner whose tool's models the window sent. The first
  // orchestrator rates the brief in one short request on the Planner's own tool (one line back), before the plan.
  // firstUsage: what the first orchestrator's one-line rating used (the benchmark counts it with the plan).
  private async orchestrate(v: Record<string, unknown>, planner: TeamAgent, adapter: ReturnType<typeof adapterOf>, requestId: string, phase: (p: PlanPhase) => void): Promise<(OrchestratorChoice & { firstUsage: Usage | null }) | null> {
    if (!this.router || (planner.model && planner.model !== "auto" && planner.model !== "default")) return null;
    const models = parseToolModels(v.toolModels)[planner.tool] ?? [];
    if (!models.length) return null;
    const candidates = models.map((m) => ({ provider: planner.tool, model: m.id, efforts: m.efforts }));
    const task: RoutingTask = { surface: "team", text: String(v.brief), discovery: true };
    const top = Array.isArray(v.topOrchestrators) ? v.topOrchestrators.filter((m): m is string => typeof m === "string" && m.length <= 120).slice(0, 4) : [];
    const firstOnly = chooseOrchestrator(this.router, task, candidates, { top });
    if (!firstOnly) return null;
    phase({ phase: "routing", requestId, from: "user", model: firstOnly.first.model, tool: planner.tool });
    let advice: ComplexityAdvice | null;
    let firstUsage: Usage | null;
    {
      const h = adapter.chat({ provider: planner.tool, model: firstOnly.first.model, effort: firstOnly.first.effort, history: [], text: `${LEVEL_PROMPT}\n\nThe work:\n${String(v.brief).slice(0, 4000)}`, cwd: this.cwd(), raw: true });
      this.planning.set(requestId, h);
      let answer: ChatEvent | null = null;
      try {
        for await (const event of h.events) answer = event;
      } finally {
        this.planning.delete(requestId);
      }
      if (answer?.type === "cancelled") throw new Error("Planning was stopped.");
      advice = answer?.type === "completed" ? readLevel(answer.text) : null;
      firstUsage = answer?.type === "completed" ? answer.usage ?? null : null;
    }
    const choice = chooseOrchestrator(this.router, task, candidates, { top, advice });
    if (choice?.escalated) phase({ phase: "routing", requestId, from: choice.first.model, model: choice.planner.model, tool: planner.tool, handover: true, why: choice.why });
    return choice ? { ...choice, firstUsage } : null;
  }

  stopPlan(requestId: unknown): boolean {
    if (typeof requestId !== "string") return false;
    const handle = this.planning.get(requestId);
    if (!handle) return false;
    handle.stop();
    return true;
  }

  // Undo: puts back the files a finished run changed (history.ts). Not while the team works in the project.
  undo(raw: unknown): { restored: string[]; removed: string[] } {
    const v = (raw ?? {}) as Record<string, unknown>;
    if (typeof v.runId !== "string" || !ID.test(v.runId)) throw new Error("Invalid run id.");
    if (typeof v.projectId !== "string" || !ID.test(v.projectId)) throw new Error("Invalid project id.");
    const projectId = v.projectId;
    if ([...this.runs.values()].some((r) => r.projectId === projectId)) throw new Error("The team is working in this project. Undo when it is done.");
    const undone = undoRun(this.workspaceFor(projectId), v.runId);
    // The run's files are back as they were, so none of them waits to be applied any more.
    accessService()?.dismissRun(projectId, v.runId);
    return undone;
  }

  // Pause or resume a running run (§4.3). Returns false when the run is not running here.
  pause(runId: unknown, paused: unknown): boolean {
    if (typeof runId !== "string" || typeof paused !== "boolean") return false;
    const entry = this.runs.get(runId);
    if (!entry) return false;
    return paused ? entry.run.pause() : entry.run.resume();
  }

  stop(runId: unknown): boolean {
    if (typeof runId !== "string") return false;
    const entry = this.runs.get(runId);
    if (!entry) return false;
    entry.run.stop();
    return true;
  }

  // Stops every run in a project (before it is removed or unlinked). Each run releases its Teams
  // reservations as it ends. Returns how many were running.
  stopProject(projectId: unknown): number {
    if (typeof projectId !== "string") return 0;
    let count = 0;
    for (const entry of this.runs.values()) {
      if (entry.projectId !== projectId) continue;
      entry.run.stop();
      count += 1;
    }
    return count;
  }

  stopAll(): void {
    for (const entry of this.runs.values()) entry.run.stop();
    for (const handle of this.planning.values()) handle.stop();
  }
}
