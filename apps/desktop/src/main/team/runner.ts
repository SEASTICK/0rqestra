import type { ComputerGate } from "../access/access-service";
import { adapterOf, isConnectionId, type AdapterSet, type ChatEvent, type ProviderId, type ToolId, type Usage } from "../providers/types";
import { ancestors, safeRelativePath, type Plan, type PlanTask } from "./plan";
import { deliveryProblems, parseFiles, parseReview, reviewPrompt, workerPrompt, type AgentRef, type LoadedSkill } from "./prompts";
import { loadSkill } from "../capabilities/registry";
import { resolveHandoff, type ResolvedHandoff, type TaskOutput } from "./handoff";
import { followUpPrompt, needKey, parseAnswer, researchedFiles, resolveNeed } from "./context-request";
import { completeBrief, parseBrief, parseNeeds, type ContextNeed, type ReturnBrief } from "./return-brief";
import { routeModel, routingNeed, type RoutingMode, type ToolModel } from "./routing";
import { IntelligentRouter, modelTier, type RoutingCandidate, type RoutingOutcome, type RoutingTask } from "../intelligent-routing";
import { UsageLedger, type CallKind, type UsageEntry, type UsageTotals } from "./usage-ledger";
import { AgentLocks, capabilitiesOf, missingText, permissionsOf, qualified, qualifies, taskNeeds, type Capability, type TaskNeeds } from "./assignment";
import { outputProblems, unifiedDiff } from "./diff";
import { applyAnswerEdits } from "./edits";
import { fileVersions, listFiles, readFiles, writeFiles } from "./workspace";
import { isStuck, ProviderFailure, providerReason, TOOL_NAME, toolLabel, type ReservationConflict, type TaskReason } from "./recovery";
import { checkpointPrompt, makeCheckpoint, type CheckpointStep, type RunState, type TaskCheckpoint } from "./checkpoint";
import { codeFiles, fileReader, graphExcerpts, graphInstructions, graphQuestion, isDiscovery, isGraphSkill, relatedTests, wantsGraph, wantsTests, type GraphProvider, type GraphStatus } from "./graph";
import { SKIP } from "../access/folder-info";

// Runs an approved plan with the agents in the tree. Plain code, no AI: the order, the limits, the
// retries and the choice of agent are decided here (docs/backend-plan.md, phase 3).

export interface TeamAgent extends AgentRef {
  priority: number;
  tool: ToolId;
  // The connection's name (Add AI), for messages about an agent that runs on one.
  toolName?: string;
  model: string | null;
  effort: string | null;
  // The models its tool offers, so a task can ask for a stronger or lighter one (Plan task "model").
  models?: string[];
  // Skills (Capabilities): the agent's permanent key, the project's skills that are on for it, and
  // what it may use (filled in by the main process from the skill store; short descriptions only).
  agentKey?: string;
  projectSkills?: string[];
  skills?: { id: string; name: string; description: string }[];
  // Backup agents (ids, in priority order) that continue this agent's task when its provider's usage
  // limit is reached; "auto" switches at once, "ask" pauses the task with the backup offered.
  backups?: string[];
  backupMode?: "auto" | "ask";
  // False when the app knows this agent's tool is not ready (not installed or signed out).
  ready?: boolean;
  // Phase 3 (assignment.ts): capabilities it declares beyond its role's, and its permissions (replacing the role's).
  capabilities?: string[];
  permissions?: string[];
}

export type TaskStatus = "waiting" | "queued" | "working" | "waiting_context" | "reviewing" | "done" | "unverified" | "failed" | "blocked" | "stopped";

// Rounds of context requests one task may make before it is shown as blocked (Stage 2).
export const MAX_CONTEXT_ROUNDS = 2;
// A discovery task searches and reads line ranges, so it gets a few more rounds (each round is one model call).
export const DISCOVERY_ROUNDS = 4;
export const FINAL_TURN = "No more requests: answer now with the files this task delivers, from what you found. Mark what you could not check in your brief as unresolved.";
export const MAX_COMPUTER_ROUNDS = 8;
// "<granted folder id>/path": folder ids are made by main/access (newId("f")).
const GRANTED_REF = /^f[0-9a-z]{6,}(\/|$)/i;

export type TeamEvent =
  | { type: "run-started"; tasks: { id: string; title: string; role: string; agentId: string; agentName: string; deliverables: string[] }[] }
  // reason: why a failed or blocked task stopped, and what helps next (recovery.ts).
  | { type: "task"; taskId: string; status: TaskStatus; agentId: string | null; attempt: number; note?: string; reason?: TaskReason; tool?: ToolId }
  // Retry: the run continues with these tasks again (and the ones waiting for them).
  | { type: "run-resumed"; taskIds: string[] }
  | { type: "review"; taskId: string; reviewerId: string; approved: boolean; problems: string[] }
  | { type: "files"; taskId: string; files: { path: string; bytes: number }[] }
  | { type: "brief"; taskId: string; brief: ReturnBrief }
  // Which skills an agent got for a task (Capabilities), and the ones named that it does not have.
  | { type: "skills"; taskId: string; agentId: string; kind: "work" | "review"; loaded: { id: string; name: string }[]; refused: string[] }
  // The code graph for a discovery task (graph.ts): used, or why not; never raw graph output.
  | { type: "graph"; taskId: string; status: GraphStatus; files: string[]; refreshed: boolean; ms: number; note: string }
  | { type: "usage"; entry: UsageEntry }
  // A backup agent took over a task after the provider's usage limit (from the last checkpoint).
  | { type: "switch"; taskId: string; fromId: string; fromName: string; fromTool: ToolId; toId: string; toName: string; toTool: ToolId; reason: string; resetsAt: number | null; step: CheckpointStep }
  // What an agent writes, while it writes (done: false, the latest part) and when it is done (the whole
  // answer, cut to OUTPUT_CHARS). Shown when the user opens the agent in the tree.
  | { type: "output"; taskId: string; agentId: string; kind: "work" | "review"; attempt: number; text: string; done: boolean; failed?: string; tool?: ToolId }
  // usage: token sums over the requests that reported them; totals: the full breakdown (Stage 3).
  | { type: "run-finished"; status: "done" | "failed" | "stopped"; summary: string; files: { path: string; bytes: number }[]; calls: number; usage: { inputTokens: number; outputTokens: number }; totals?: UsageTotals };

export interface Limits {
  maxCalls: number;
  maxAttempts: number;
  maxParallel: number;
  contextChars: number;
}

// Decision A5: 25 launches per request (retries and reviews count) and 2 retries per task.
export const OUTPUT_CHARS = 12_000;
export const OUTPUT_EVERY_MS = 400;

export const DEFAULT_LIMITS: Limits = { maxCalls: 25, maxAttempts: 3, maxParallel: 4, contextChars: 60_000 };
// A panel task: more rounds, and room for every reviewer's request in each of them.
export const PANEL_ROUNDS = 4;

export interface RunOptions {
  plan: Plan;
  agents: TeamAgent[];
  adapters: AdapterSet;
  workspace: string;
  cwd: string;
  emit: (event: TeamEvent) => void;
  limits?: Partial<Limits>;
  // Coordinated runs (Teams phase 5): every write is authorised against the run's reservation
  // first. A refusal stops the run's writing; nothing is written without it.
  // taskId: which task writes (its shared-task claim must still be held, phase 5).
  writeGuard?: { authorize(paths: string[], taskId?: string): Promise<void> };
  // Keeps the files as they were before this run first writes them, for Undo (history.ts).
  snapshot?: { before(paths: string[]): void };
  // Reads a skill's full instructions (Capabilities); the app's skill store by default.
  loadSkill?: (id: string) => { name: string; instructions: string } | null;
  // Computer access (main/access): reading granted folders and running approved checks, per agent.
  computer?: ComputerGate;
  // Checkpoints (checkpoint.ts): saved after each step and before an agent switch, on this computer.
  checkpoints?: { save(state: RunState): void };
  // A run saved before the app restarted: finished tasks keep their output, the others continue
  // from their checkpoints when retried.
  restore?: RunState;
  // Repository navigation with Graphify for discovery tasks (graph.ts). Absent: never used.
  graph?: GraphProvider | null;
  // How much each tool's subscription has left (percent), so a task starts on the agent with room.
  usageLeft?: () => Partial<Record<ProviderId, number>>;
  // The AIs that review a "panel" task together: the tools connected with a subscription.
  panelTools?: ProviderId[];
  // The shared AI pool: the signed-in AIs every agent may run on. An agent in the tree is a job (role, name,
  // skills); the AI that does it is chosen each time it is asked (seat()). Absent or one AI: each agent keeps its own.
  pool?: ProviderId[];
  // AI & Billing: how a model is chosen per request (routing.ts), from the models each AI offers. Absent: defaults.
  routing?: RoutingMode;
  toolModels?: Partial<Record<string, ToolModel[]>>;
  router?: IntelligentRouter;
  // The team as it is now (the window sends changes during a run): a queued task is checked against it again right
  // before it starts, so a permission taken away while it waited counts (phase 3).
  agentsNow?: () => TeamAgent[];
}

// The agents a run may give work to: everyone but the Manager (strict Manager role).
export const withoutManager = (agents: TeamAgent[]): TeamAgent[] => agents.filter((a) => a.role !== "Manager");

const byPriority = (a: TeamAgent, b: TeamAgent) => a.priority - b.priority || a.name.localeCompare(b.name);

export function agentsFor(role: string, agents: TeamAgent[]): TeamAgent[] {
  return agents.filter((a) => a.role === role).sort(byPriority);
}

// A reviewer for a worker: a review role, preferably on another tool, since a model that checks its
// own provider's work tends to miss the same mistakes.
// Phase 3: the reviewer must have the review's capability ("review" for a code review, "security-review" for a
// security review), whatever its role is called; a Security Reviewer is not given an ordinary code review, nor a Code
// Reviewer a security review, unless it declares that capability. Among those that qualify, another tool than the
// author's is preferred (as before), then the standard role, then the configured priority.
export function reviewerFor(worker: TeamAgent, agents: TeamAgent[], kind: Capability = "review", usable: (a: TeamAgent) => boolean = () => true): TeamAgent | null {
  const reviewers = qualified(agents.filter((a) => a.id !== worker.id && usable(a)), { capabilities: [kind], permissions: [], role: kind === "security-review" ? "Security Reviewer" : "Reviewer" });
  return reviewers.find((r) => r.tool !== worker.tool) ?? reviewers[0] ?? null;
}

// Tasks no agent in the team may do (capability and permission, assignment.ts), with what is missing.
export function unassignable(plan: Plan, agents: TeamAgent[]): { task: PlanTask; missing: string }[] {
  const team = withoutManager(agents);
  return plan.tasks.filter((t) => !qualified(team, needsOf(t)).length).map((task) => ({ task, missing: missingText(team, needsOf(task)) }));
}
export function missingRoles(plan: Plan, agents: TeamAgent[]): string[] {
  return [...new Set(unassignable(plan, agents).map((u) => u.task.role))];
}
// A direct request (task.open) goes to the agent the person asked: it needs that agent's role and may read; whether
// it may change files is checked when it delivers them.
export function needsOf(task: PlanTask): TaskNeeds {
  if (task.open) return { capabilities: [], permissions: ["read"], role: task.role };
  return taskNeeds(task);
}

class Stopped extends Error {}

export class TeamRun {
  // One task per agent at a time (phase 3): a task whose qualified agents are all busy waits in line.
  private wakeUp: (() => void) | null = null;
  private readonly locks = new AgentLocks(() => { const w = this.wakeUp; this.wakeUp = null; w?.(); }, (id) => (this.pooled(this.o.agents.find((a) => a.id === id)) ? this.o.pool!.length : 1));
  private readonly holder = new Map<string, string>();
  private readonly limits: Limits;
  private calls = 0;
  private readonly ledger = new UsageLedger();
  private stopped = false;
  private readonly active = new Set<{ stop(): void }>();
  private readonly status = new Map<string, TaskStatus>();
  private readonly written = new Map<string, { path: string; bytes: number }>();
  // What each finished task produced, for the handoffs of the tasks after it.
  private readonly outputs = new Map<string, TaskOutput>();
  // What tasks need from the user or the Manager, and requests that were refused (Stage 2).
  private readonly escalations: string[] = [];
  // The code map a discovery task's worker gets (graph.ts), by task.
  private readonly graphNotes = new Map<string, LoadedSkill>();
  private readonly graphFound = new Map<string, { path: string; content: string }[]>();
  private readonly notices: string[] = [];
  // Why a task is blocked or stopped: its own problem, an earlier task it needs, or the run halting.
  private readonly cause = new Map<string, "own" | "dependency" | "halted">();
  // A failed task's last findings and submitted files, so a retry fixes them instead of starting over.
  private readonly carry = new Map<string, { problems: string[]; files: { path: string; content: string }[] }>();
  // Universal Workspace phase 5: the version of each file a task may write, as its agent first saw it
  // (updated after the task's own writes). Publishing checks the files still have these versions, so an
  // answer never replaces a newer change made meanwhile by another agent, a teammate's sync or an editor.
  private readonly seen = new Map<string, Map<string, string | null>>();
  private callLimit: number;
  private active_ = false;
  private readonly o: RunOptions;
  // Each task's checkpoint (the last finished step), saved with the run's state.
  private readonly checkpoints = new Map<string, TaskCheckpoint>();
  // Tools whose usage limit was reported in this run (one account per tool on this computer), with
  // the reset time when the provider gave one. Backups on the same tool are skipped.
  private readonly exhausted = new Map<ToolId, number | null>();
  // An agent the user chose to continue a task with (Retry with a backup).
  private readonly pin = new Map<string, string>();
  // Which agent each running task is with now, so a task the plan spread to a busy agent starts on an idle one.
  private readonly workingOn = new Map<string, string>();
  // Tasks restored after a restart that continue from their checkpoint.
  private readonly resumed = new Set<string>();
  // The AI pool: requests going on per AI right now, requests per AI in this run, AIs that cannot work in this
  // run (signed out, no plan), and the AI each task works on now.
  private readonly load = new Map<string, number>();
  private readonly used = new Map<string, number>();
  private readonly out = new Set<string>();
  private readonly toolNow = new Map<string, ToolId>();
  private readonly pendingRoutingOutcomes = new Map<string, RoutingOutcome[]>();

  constructor(options: RunOptions) {
    // Strict Manager role (manager-role.ts): the Manager is never a worker, reviewer or backup, also when an agent
    // list reaches the runner some other way (a restored run, a retry, a backup chain).
    this.o = { ...options, agents: withoutManager(options.agents) };
    this.limits = { ...DEFAULT_LIMITS, ...options.limits };
    // A panel task asks every connected AI each round: give the run room for those requests.
    const panelTasks = options.plan.tasks.filter((t) => t.panel).length;
    if (panelTasks && !options.limits?.maxCalls) this.limits.maxCalls += panelTasks * PANEL_ROUNDS * Math.max(1, options.panelTools?.length ?? 1);
    // More AIs in the pool: more tasks side by side (up to 8), unless the caller set the limit.
    const pool = options.pool?.length ?? 0;
    if (pool > 1 && !options.limits?.maxParallel) this.limits.maxParallel = Math.max(this.limits.maxParallel, Math.min(8, pool));
    this.callLimit = this.limits.maxCalls;
    if (options.restore) this.restoreFrom(options.restore);
  }

  // After a restart: finished tasks stay finished with their output (they never run again); a task
  // that was working when the app closed is stopped, and continues from its checkpoint on Retry,
  // with its last valid files and findings. Partial answers were never saved, so they are not used.
  private restoreFrom(r: RunState): void {
    for (const t of this.o.plan.tasks) {
      const s = r.status[t.id];
      const status: TaskStatus = s === "done" || s === "unverified" || s === "failed" || s === "blocked" ? s : "stopped";
      this.status.set(t.id, status);
      this.cause.set(t.id, status === "stopped" ? "halted" : "own");
      const out = r.outputs[t.id];
      if (out && (status === "done" || status === "unverified")) this.outputs.set(t.id, out);
      const cp = r.tasks[t.id];
      if (cp) this.checkpoints.set(t.id, cp);
      if (cp && status !== "done" && status !== "unverified") {
        this.resumed.add(t.id);
        const files = readFiles(this.o.workspace, cp.files, Number.MAX_SAFE_INTEGER).map((f) => ({ path: f.path, content: f.content }));
        this.carry.set(t.id, { problems: cp.findings, files });
      }
    }
    for (const w of r.written) this.written.set(w.path.toLowerCase(), w);
  }

  private persist(): void {
    if (!this.o.checkpoints) return;
    try {
      this.o.checkpoints.save({
        status: Object.fromEntries(this.status),
        outputs: Object.fromEntries([...this.outputs].map(([id, o]) => [id, { title: o.title, role: o.role, summary: o.summary, files: o.files, ...(o.brief ? { brief: o.brief } : {}) }])),
        tasks: Object.fromEntries(this.checkpoints),
        written: [...this.written.values()],
      });
    } catch {
      /* a checkpoint that cannot be written never stops the run */
    }
  }

  private checkpoint(task: PlanTask, patch: Partial<TaskCheckpoint>): TaskCheckpoint {
    const cp = makeCheckpoint(task, patch, this.checkpoints.get(task.id));
    this.checkpoints.set(task.id, cp);
    this.persist();
    return cp;
  }

  // The task's checkpoint, for tests and the run card.
  checkpointOf(taskId: string): TaskCheckpoint | undefined {
    return this.checkpoints.get(taskId);
  }

  get running(): boolean {
    return this.active_;
  }

  // The task's status now (tests and the retry checks).
  statusOf(taskId: string): TaskStatus | undefined {
    return this.status.get(taskId);
  }

  stop(): void {
    this.stopped = true;
    for (const handle of this.active) handle.stop();
    // Tasks waiting in line for an agent stop waiting (they see the stop and end).
    this.locks.abort();
  }

  private set(task: PlanTask, status: TaskStatus, agentId: string | null, attempt: number, note?: string, reason?: TaskReason, cause: "own" | "dependency" | "halted" = "own"): void {
    this.status.set(task.id, status);
    this.cause.set(task.id, cause);
    const tool = agentId && ["working", "done", "unverified"].includes(status) ? this.toolNow.get(task.id) : undefined;
    this.o.emit({ type: "task", taskId: task.id, status, agentId, attempt, ...(note ? { note } : {}), ...(reason ? { reason } : {}), ...(tool ? { tool } : {}) });
    this.persist();
  }

  // One request to one agent. Returns the full text, or throws with a message for the next attempt.
  // Every request is recorded once in the usage ledger (Stage 3), also when it fails or is stopped:
  // only the final event of a reply counts, so streamed updates never add up twice.
  private async ask(agent: TeamAgent, prompt: string, meta: { taskId: string; kind: CallKind; attempt: number; model?: string | undefined }): Promise<string> {
    if (this.stopped) throw new Stopped();
    if (this.calls >= this.callLimit) throw new Error(`The limit of ${this.limits.maxCalls} agent requests for this run is reached.`);
    this.calls += 1;
    const seq = this.ledger.open();
    // The task's model when the Manager chose one and this agent's tool offers it; else the agent's own.
    const managerChose = Boolean(meta.model && agent.models?.includes(meta.model));
    let model = managerChose ? meta.model! : agent.model;
    let effort = agent.effort;
    // Routing fills in where the agent runs on its AI's default model (a model set by the person always wins).
    const planTask = this.o.plan.tasks.find((t) => t.id === meta.taskId);
    const task = this.o.routing && !managerChose && (!agent.model || agent.model === "default") ? planTask : undefined;
    if (task && this.o.routing) {
      const offered = this.o.toolModels?.[agent.tool] ?? [];
      const retryLevel = Math.max(0, meta.attempt - 1);
      const need = routingNeed(this.o.routing, task, meta.kind, retryLevel);
      const routeSignals: RoutingTask = { surface: "team", text: [task.title, task.goal, ...task.deliverables, ...(task.handoff?.acceptance ?? []), task.handoff?.verify].filter(Boolean).join("\n"), role: task.role, deliverables: task.deliverables.length, dependencies: task.dependsOn.length, acceptanceChecks: task.handoff?.acceptance.length ?? 0, review: meta.kind === "review" || Boolean(task.review?.length), discovery: Boolean(task.discovery), panel: Boolean(task.panel), requiredAbilities: task.requires ?? [], retryLevel };
      const routed = routeModel(need, offered, this.o.router, this.o.routing === "automatic" ? routeSignals : undefined, agent.tool);
      if (routed.model) {
        model = routed.model;
        const efforts = offered.find((m) => m.id === routed.model)?.efforts ?? [];
        effort = routed.effort ?? (effort && efforts.includes(effort) ? effort : null);
      } else if (routed.effort && !effort) effort = routed.effort;
    }
    const handle = adapterOf(this.o.adapters, agent.tool).chat({ provider: agent.tool, model, effort, history: [], text: prompt, cwd: this.o.cwd, raw: true });
    this.active.add(handle);
    let last: ChatEvent | null = null;
    let text = "";
    let sentAt = 0;
    const startedAt = Date.now();
    const output = (done: boolean, failed?: string) => this.o.emit({ type: "output", taskId: meta.taskId, agentId: agent.id, tool: agent.tool, kind: meta.kind === "review" ? "review" : "work", attempt: meta.attempt, done,
      text: done ? text.slice(0, OUTPUT_CHARS) : text.slice(-OUTPUT_CHARS), ...(failed ? { failed: failed.slice(0, 500) } : {}) });
    // At once, so the window shows the agent as thinking from the moment it got the task.
    output(false);
    // Counted at once (before anything is awaited), so a task starting right after sees this AI as busy.
    this.load.set(agent.tool, (this.load.get(agent.tool) ?? 0) + 1);
    this.used.set(agent.tool, (this.used.get(agent.tool) ?? 0) + 1);
    try {
      for await (const event of handle.events) {
        last = event;
        if (event.type === "delta") {
          text += event.text;
          if (Date.now() - sentAt >= OUTPUT_EVERY_MS) { sentAt = Date.now(); output(false); }
        }
      }
    } finally {
      this.load.set(agent.tool, Math.max(0, (this.load.get(agent.tool) ?? 1) - 1));
      this.active.delete(handle);
      const usage: Usage | null = last?.type === "completed" ? last.usage : null;
      const outcome = last?.type === "completed" ? "completed" : last?.type === "cancelled" || this.stopped ? "cancelled" : "failed";
      const entry = this.ledger.record(seq, { ...meta, agentId: agent.id, agentName: agent.name, role: agent.role, tool: agent.tool, model, outcome }, usage);
      if (entry) this.o.emit({ type: "usage", entry });
      try {
        const routingOutcome: RoutingOutcome = {
          provider: agent.tool, model: model ?? "default",
          task: { surface: "team", text: planTask ? [planTask.title, planTask.goal, ...planTask.deliverables, ...(planTask.handoff?.acceptance ?? []), planTask.handoff?.verify].filter(Boolean).join("\n") : prompt, ...(planTask ? { role: planTask.role, deliverables: planTask.deliverables.length, dependencies: planTask.dependsOn.length } : {}), acceptanceChecks: planTask?.handoff?.acceptance.length ?? 0, review: meta.kind === "review" || Boolean(planTask?.review?.length), discovery: Boolean(planTask?.discovery), panel: Boolean(planTask?.panel), retryLevel: Math.max(0, meta.attempt - 1) },
          // A provider error or a stop is a technical failure, not a verdict on quality.
          passed: outcome === "completed", verified: null, retryCount: Math.max(0, meta.attempt - 1), costMicros: usage?.chargedMicros ?? null, elapsedMs: Date.now() - startedAt,
        };
        if (this.o.router && meta.kind === "worker" && outcome === "completed") {
          const key = `${meta.taskId}:${meta.attempt}`;
          this.pendingRoutingOutcomes.set(key, [...(this.pendingRoutingOutcomes.get(key) ?? []), routingOutcome]);
        } else this.o.router?.record(routingOutcome);
      } catch { /* routing telemetry must never affect a run */ }
    }
    if (last?.type === "completed") text = last.text || text;
    output(true, last?.type === "failed" ? last.message : last?.type === "completed" ? undefined : this.stopped || last?.type === "cancelled" ? "Stopped." : "No answer.");
    if (this.stopped || last?.type === "cancelled") throw new Stopped();
    if (last?.type === "failed") throw new ProviderFailure(`${agent.name}: ${last.message}`, last.reason, agent.tool, agent.id, agent.name, model, last.resetsAt ?? null);
    if (last?.type !== "completed") throw new Error(`${agent.name} gave no answer.`);
    return last.text;
  }

  // A worker's answer came back (technical success); what the checks and reviewers then said is its verified quality:
  // true approved, false rejected, null not checked.
  private finishWorkerRouting(taskId: string, attempt: number, verified: boolean | null): void {
    const key = `${taskId}:${attempt}`;
    const pending = this.pendingRoutingOutcomes.get(key) ?? [];
    this.pendingRoutingOutcomes.delete(key);
    for (const outcome of pending) {
      try { this.o.router?.record({ ...outcome, passed: true, verified }); } catch { /* best-effort telemetry */ }
    }
  }

  // The team as it is now, never with the Manager (phase 2) and never anyone else after a change (phase 3).
  private team(): TeamAgent[] {
    return withoutManager(this.o.agentsNow?.() ?? this.o.agents);
  }

  // Who may do a task, in the order they are chosen (assignment.ts): qualified by capability and permission, the
  // agent the person or the Manager named first, the usage-spread rule kept (balanceWorkers).
  private candidates(task: PlanTask): TeamAgent[] {
    const list = qualified(this.team(), needsOf(task));
    const named = task.agentId ? list.find((a) => a.id === task.agentId) : task.agent ? list.find((a) => a.name.toLowerCase() === task.agent!.toLowerCase()) : undefined;
    const ordered = named ? [named, ...list.filter((a) => a !== named)] : list;
    const balanced = balanceWorkers(ordered, this.o.usageLeft?.() ?? {});
    if (balanced.note) this.notices.push(`Task ${task.id}: ${balanced.note}`);
    return balanced.workers;
  }

  // Assignment, checked when a task may start (also after it waited in the queue): a free qualified agent; or the
  // queue, when every qualified agent that can work is busy; or the person's decision, when no agent qualifies or
  // none of them can work. The agent the person chose on Retry, or a named agent, is waited for when busy.
  private assign(task: PlanTask): { agent: TeamAgent; workers: TeamAgent[] } | { queued: string } | { missing: string; unavailable: boolean } {
    const workers = this.candidates(task);
    if (!workers.length) return { missing: missingText(this.team(), needsOf(task)), unavailable: false };
    const able = workers.filter((a) => a.ready !== false && !this.exhausted.has(a.tool));
    if (!able.length) return { missing: `${workers.map((a) => a.name).join(", ")} can do this work but cannot work now (signed out, or out of usage). Sign one in, wait for its limit to reset, or add an agent.`, unavailable: true };
    const pinned = this.pin.get(task.id);
    const wanted = pinned ? able.find((a) => a.id === pinned) : task.agentId || task.agent ? able[0] : undefined;
    const keep = wanted && (wanted.id === task.agentId || wanted.name.toLowerCase() === task.agent?.toLowerCase() || wanted.id === pinned);
    const choices = keep ? [wanted!] : able;
    const free = choices.find((a) => this.locks.claim(a.id, task.id));
    if (!free) {
      const busy = choices.map((a) => `${a.name}${this.locks.owner(a.id) ? ` (on ${this.locks.owner(a.id)})` : ""}`).join(", ");
      return { queued: `Queued: waiting for ${busy} to be free.` };
    }
    this.holder.set(task.id, free.id);
    return { agent: free, workers: [free, ...workers.filter((a) => a !== free)] };
  }

  private release(task: PlanTask): void {
    const id = this.holder.get(task.id);
    if (id) this.locks.release(id, task.id);
    this.holder.delete(task.id);
  }

  // The agent for the next attempt: it holds that agent while it works. When the one it wants is busy it waits in
  // line, shown as queued, and starts once it gets it.
  private async hold(task: PlanTask, agent: TeamAgent, attempt: number): Promise<TeamAgent> {
    const current = this.holder.get(task.id);
    if (current === agent.id) return agent;
    if (!this.locks.claim(agent.id, task.id)) {
      this.set(task, "queued", agent.id, attempt, `Queued: waiting for ${agent.name} to be free.`);
      await this.locks.acquire(agent.id, task.id);
      if (this.stopped) { this.locks.release(agent.id, task.id); throw new Stopped(); }
    }
    if (current) this.locks.release(current, task.id);
    this.holder.set(task.id, agent.id);
    return agent;
  }

  private async runTask(task: PlanTask, assigned: { agent: TeamAgent; workers: TeamAgent[] }): Promise<void> {
    const { plan, workspace } = this.o;
    const agents = this.team();
    const workers = assigned.workers;
    this.workingOn.set(task.id, assigned.agent.id);
    // A direct request (no plan, no handoff) may touch any file, so its agent reads the project (up to the limit).
    const existing = task.open ? listFiles(workspace) : [];
    // Gemini, Copilot and Kimi take the prompt on the command line, which holds less: an agent that may do this task on
    // one of them gets less of the project in its first prompt (the rest when it asks, like any agent).
    const tries = task.panel ? Math.max(this.limits.maxAttempts, PANEL_ROUNDS) : this.limits.maxAttempts;
    const budget = contextBudget([...workers.slice(0, tries), ...(this.pooled(workers[0]) ? (this.o.pool ?? []).map((tool) => ({ tool })) : [])], this.limits.contextChars);
    const openContext = task.open ? readFiles(workspace, existing, budget) : [];
    // The handoff, with its references resolved now that the tasks before it have finished. A
    // reference that cannot be resolved stops the task here: no agent is asked without it.
    // A discovery task may get files from the code graph as references first (no model call).
    await this.useGraph(task, workers[0]);
    const resolved = resolveHandoff(plan, task, workspace, this.outputs, budget);
    this.addGraphSource(task, resolved);
    this.addResearchedFiles(task, resolved);
    if (resolved.problems.length) {
      this.set(task, "blocked", null, 0, `Missing context: ${resolved.problems.join(" ")}`, { kind: "needs_context", title: "This task is missing context it needs before an agent can start.", detail: resolved.problems.join(" "), needs: resolved.problems, role: task.role });
      return;
    }
    // Context requests (Stage 2): answered once each, in a bounded number of rounds.
    const asked = new Set<string>();
    let rounds = 0;
    // A retry of this task starts from the last findings and the last submitted files.
    const carried = this.carry.get(task.id);
    this.carry.delete(task.id);
    let problems: string[] = carried?.problems ?? [];
    // The latest submitted version: a retry fixes it instead of starting over (Stage 3).
    let current: { path: string; content: string }[] = carried?.files ?? [];
    // Why the last attempt did not pass, for the card if this task fails.
    let lastReason: TaskReason | null = null;
    const stuck = new Set<string>();
    const started = this.checkpoints.get(task.id);
    if (!started) this.checkpoint(task, { step: "started", pending: [task.open ? "Answer the request or change the files it needs" : `Deliver ${task.deliverables.join(", ")}`, "Pass review"] });
    // The agent that continues this task: a backup after a usage limit, or the one the user chose on Retry.
    const chosen = this.pin.get(task.id);
    this.pin.delete(task.id);
    let pinned: TeamAgent | null = chosen ? agents.find((a) => a.id === chosen && a.role === task.role) ?? null : null;
    // A task continued from a checkpoint (after a switch or a restart) gets it with its handoff.
    let resumeNote: string | null = this.resumed.has(task.id) || pinned ? checkpointPrompt(this.checkpoints.get(task.id)!) : null;
    this.resumed.delete(task.id);
    // Agents this task already went to after a usage limit, so it never switches back and forth.
    const tried = new Set<string>();
    const primary = workers[0]!;
    const maxAttempts = task.panel ? Math.max(this.limits.maxAttempts, PANEL_ROUNDS) : this.limits.maxAttempts;
    // What the agent sees now is the version its answer is based on.
    if (!this.seen.has(task.id)) this.seen.set(task.id, fileVersions(workspace, task.open ? existing : [...task.deliverables, ...(task.extra ?? [])]));
    // The AI of the last attempt: a retry goes to another AI when the pool has one, for a fresh look.
    let lastTool: string | null = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      // A retry goes to the next agent with the same role, if there is one (escalation by priority).
      // A retry goes to the next qualified agent when it is free (escalation by priority); otherwise the same agent
      // continues. The agent is held while it works, so no other task uses it at the same time (phase 3).
      const rotated = pinned ?? workers[(attempt - 1) % workers.length]!;
      const next = pinned || attempt === 1 || !this.locks.busy(rotated.id) || this.locks.holds(rotated.id, task.id) ? rotated : agents.find((a) => a.id === (this.holder.get(task.id) ?? primary.id)) ?? primary;
      const worker = this.seat(await this.hold(task, next, attempt), attempt > 1 && lastTool ? [lastTool] : [], task, attempt);
      lastTool = worker.tool;
      this.toolNow.set(task.id, worker.tool);
      this.workingOn.set(task.id, worker.id);
      tried.add(worker.id);
      // Its tool's usage limit was already reported in this run: switch without spending a request.
      if (this.exhausted.has(worker.tool)) {
        const next = this.onUsageLimit(task, primary, worker, tried, problems, current, attempt, this.exhausted.get(worker.tool) ?? null, `${toolLabel(worker)} reached its usage limit earlier in this run`);
        if (!next) return;
        pinned = next.agent;
        resumeNote = next.note;
        attempt -= 1;
        continue;
      }
      this.set(task, "working", worker.id, attempt, problems.length ? `Fixing: ${problems[0]}` : undefined);
      let text: string;
      try {
        if (attempt > 1) this.ledger.retries += 1;
        const prompt = withComputer(workerPrompt(plan, task, worker, resolved, problems, problems.length || resumeNote ? current : [], { context: openContext, files: existing }, this.skills(task, worker, "work")), this.o.computer?.describe(worker.agentKey));
        text = await this.ask(worker, resumeNote ? `${prompt}\n\n${resumeNote}` : prompt, { taskId: task.id, kind: "worker", attempt, model: task.model });
      } catch (error) {
        if (error instanceof Stopped) throw error;
        if (/limit of \d+ agent requests/.test((error as Error).message)) throw error;
        // The provider's usage limit: a configured backup continues from the checkpoint. Whatever the
        // agent wrote before it stopped is unfinished and is not used.
        if (error instanceof ProviderFailure && error.reason === "usage_limit") {
          this.exhausted.set(error.provider, error.resetsAt);
          // With the AI pool, another free AI continues the task at once (not a failed attempt).
          if (this.pooled(worker) && this.poolLeft()) {
            this.notices.push(`${toolLabel(worker)} reached its usage limit during ${task.title}; another AI in the pool continued.`);
            attempt -= 1;
            continue;
          }
          const next = this.onUsageLimit(task, primary, worker, tried, problems, current, attempt, error.resetsAt, `${toolLabel(worker)} reached its usage limit`, error);
          if (!next) return;
          pinned = next.agent;
          resumeNote = next.note;
          attempt -= 1;
          continue;
        }
        problems = [(error as Error).message];
        lastReason = error instanceof ProviderFailure ? providerReason(error) : { kind: "unknown", title: `${worker.name} did not answer.`, detail: (error as Error).message, agentId: worker.id, agentName: worker.name };
        // Signed out or out of usage: asking the same tool again cannot help.
        if (isStuck(error)) {
          // With the AI pool: this AI sits out the rest of the run and another one takes the task (not a failed attempt).
          if (this.pooled(worker)) {
            this.out.add(worker.tool);
            if (this.poolLeft()) {
              this.notices.push(`${toolLabel(worker)} could not work (${lastReason.title.replace(/[.\s]+$/, "")}); the other AIs in the pool continued.`);
              attempt -= 1;
              continue;
            }
          }
          stuck.add(worker.id);
          if (workers.every((w) => stuck.has(w.id))) {
            this.carry.set(task.id, { problems: [], files: current });
            this.set(task, "failed", worker.id, attempt, lastReason.title, lastReason);
            return;
          }
        }
        continue;
      }
      const needs = parseNeeds(text);
      if (needs.length) {
        this.finishWorkerRouting(task.id, attempt, null);
        rounds += 1;
        const blocker = await this.answerNeeds(task, worker, needs, asked, resolved, rounds);
        if (blocker) {
          const asks = blocker.replace(/^Needs the Manager or you: /, "");
          this.set(task, "blocked", worker.id, attempt, blocker, { kind: "needs_context", title: `${worker.name} needs something from the Manager or you before it can continue.`, detail: blocker, needs: [asks], agentId: worker.id, agentName: worker.name, role: task.role });
          return;
        }
        // Asking for context is not a failed attempt.
        attempt -= 1;
        problems = [];
        continue;
      }
      const { summary, files: whole, edits } = parseFiles(text);
      // Edit blocks apply, in code, to the last submitted version of a file, else the project file (edits.ts).
      const allowed = task.open ? [] : [...task.deliverables, ...(task.extra ?? [])];
      const patched = applyAnswerEdits(edits, (p) => {
        const key = p.replace(/\\/g, "/").toLowerCase();
        const mine = current.find((f) => f.path.toLowerCase() === key);
        if (mine) return mine.content;
        const name = task.open ? safeRelativePath(p) : allowed.find((d) => d.toLowerCase() === key);
        return name ? readFiles(workspace, [name], Number.MAX_SAFE_INTEGER)[0]?.content ?? null : null;
      });
      const files = [...whole, ...patched.files];
      // A direct request may only change files when its agent may (phase 3 permissions).
      if (task.open && files.length && !permissionsOf(worker).includes("write")) patched.problems.push(`${worker.name} may not change project files; answer in text, or give ${worker.name} the permission to change files.`);
      // Deterministic checks first (missing or extra files, empty files, broken JSON or JavaScript):
      // a reviewer is only asked about output that passes them.
      const delivery = [...patched.problems, ...deliveryProblems(task, files)];
      // A direct request answered without files: nothing to write or review.
      if (!delivery.length && task.open && !files.length) {
        this.finishWorkerRouting(task.id, attempt, null);
        this.set(task, "done", worker.id, attempt, "Answered without changing files.");
        return;
      }
      const outgoing = delivery.length ? [] : task.open
        ? files.map((f) => ({ path: safeRelativePath(f.path)!, content: f.content }))
        : files.map((f) => ({ path: [...task.deliverables, ...(task.extra ?? [])].find((d) => d.toLowerCase() === f.path.replace(/\\/g, "/").toLowerCase())!, content: f.content }));
      const invalid = delivery.length ? [] : outputProblems(outgoing);
      if (delivery.length || invalid.length) {
        this.finishWorkerRouting(task.id, attempt, false);
        problems = [...delivery, ...invalid];
        lastReason = { kind: "review_rejected", title: "The delivered files did not pass the app's checks.", detail: problems.join(" "), findings: problems, reviewer: "The app's checks", agentId: worker.id, agentName: worker.name };
        if (outgoing.length) current = outgoing;
        this.checkpoint(task, { findings: problems, agentId: worker.id, agentName: worker.name, attempt });
        continue;
      }
      // What the files were before this answer, so the reviewer can read the change.
      const previous = new Map(readFiles(workspace, outgoing.map((f) => f.path), Number.MAX_SAFE_INTEGER).map((f) => [f.path.toLowerCase(), f.content]));
      if (this.o.writeGuard) {
        try {
          await this.o.writeGuard.authorize(outgoing.map((f) => f.path), task.id);
        } catch (error) {
          if (error instanceof Stopped) throw error;
          this.finishWorkerRouting(task.id, attempt, null);
          // A teammate's reservation (or lost coordination): nothing is written; the answer is kept for a retry.
          const conflicts = ((error as { conflicts?: ReservationConflict[] }).conflicts ?? []);
          this.carry.set(task.id, { problems: [], files: outgoing });
          this.notices.push(`${task.title}: ${(error as Error).message}`);
          this.set(task, "blocked", worker.id, attempt, (error as Error).message, {
            kind: "reservation", title: conflicts.length ? `${conflicts.map((c) => c.name).join(", ")} reserved files this task writes, so nothing was written.` : "Your team's reservation for these files could not be confirmed, so nothing was written.",
            detail: (error as Error).message, conflicts, agentId: worker.id, agentName: worker.name,
          });
          return;
        }
        if (this.stopped) throw new Stopped();
      }
      // Right before publishing: every file must still be the version the agent saw. A file that changed
      // meanwhile is not overwritten; the task stops so it can be redone on the newer version.
      const seen = this.seen.get(task.id)!;
      const now = fileVersions(workspace, outgoing.map((f) => f.path));
      const changed = outgoing.map((f) => f.path).filter((p) => seen.has(p.toLowerCase()) && seen.get(p.toLowerCase()) !== now.get(p.toLowerCase()));
      if (changed.length) {
        this.finishWorkerRouting(task.id, attempt, null);
        this.seen.delete(task.id);
        const message = `${changed.join(", ")} changed after ${worker.name} read ${changed.length === 1 ? "it" : "them"} (another agent, a teammate's sync or an editor), so this answer was not written over the newer version. Retry to redo the task on the current files.`;
        this.notices.push(`${task.title}: ${message}`);
        this.set(task, "blocked", worker.id, attempt, message, { kind: "stale_version", title: `${changed.join(", ")} changed while the agent worked, so nothing was written.`, detail: message, agentId: worker.id, agentName: worker.name });
        return;
      }
      this.o.snapshot?.before(outgoing.map((f) => f.path));
      const saved = writeFiles(workspace, outgoing);
      for (const [p, v] of fileVersions(workspace, outgoing.map((f) => f.path))) seen.set(p, v);
      current = outgoing;
      const changes = outgoing.map((f) => {
        const before = previous.get(f.path.toLowerCase());
        return { path: f.path, content: f.content, diff: before === undefined ? null : unifiedDiff(f.path, before, f.content), isNew: before === undefined };
      });
      for (const f of saved) this.written.set(f.path.toLowerCase(), f);
      this.o.emit({ type: "files", taskId: task.id, files: saved });
      this.o.computer?.delivered(task.id, worker.agentKey, worker.name, saved.map((f) => f.path));
      const observed = [`Delivered ${saved.map((f) => f.path).join(", ")}: the expected files, none empty, no others.`];
      const brief = completeBrief(parseBrief(text, task.id, plan.tasks.map((t) => t.id)), task.id, summary, saved.map((f) => f.path), observed);
      this.outputs.set(task.id, { title: task.title, role: task.role, summary: brief.summary, files: saved.map((f) => f.path), brief });
      // A panel has one reviewer per AI; the usual reviewer takes a free AI from the pool other than the author's.
      // Every task is reviewed, test tasks too (phase 3); a review's author is never its own reviewer.
      const chosen = this.reviewersFor(task, worker);
      const panel = chosen.reviewers.map((r) => (task.panel ? r : this.seat(r, [worker.tool], task, attempt)));
      const reviewNext = panel.length > 0;
      const before = this.checkpoints.get(task.id);
      this.checkpoint(task, {
        step: "delivered", agentId: worker.id, agentName: worker.name, attempt, files: saved.map((f) => f.path), summary: brief.summary,
        decisions: [...(before?.decisions ?? []), ...brief.decisions],
        completed: [...(before?.completed ?? []), `Delivered ${saved.map((f) => f.path).join(", ")} (attempt ${attempt}, ${worker.name}); the app's checks passed.`],
        pending: reviewNext ? ["Pass review"] : [], findings: [],
      });

      if (!panel.length) {
        this.finishWorkerRouting(task.id, attempt, null);
        this.keepBrief(task, brief);
        this.set(task, "unverified", worker.id, attempt, chosen.missing.length ? `No agent in the team can do the ${chosen.missing.join(" and ")} this task needs, so it was not checked.` : "No reviewer in the tree, so this was not checked.");
        return;
      }
      // The author's agent is free while the reviewers work; a fix waits for it again (no task holds two agents).
      this.release(task);
      const checks = [
        `Delivery check passed: ${outgoing.map((f) => f.path).join(", ")} delivered, none empty${task.open ? "" : ", no other files"}.`,
        ...(patched.applied.length ? [`Edits applied by the app to ${patched.applied.join(", ")}: only the SEARCH/REPLACE pairs changed, the rest of each file is unchanged.`] : []),
        ...(outgoing.some((f) => /\.(json|c?js)$/i.test(f.path)) ? ["Syntax check passed for the JSON and JavaScript files (compiled, not run)."] : []),
        ...(attempt > 1 ? [`This is attempt ${attempt}; the problems found last time were sent to the author.`] : []),
        ...(panel.length > 1 ? [`${panel.length} reviewers (${panel.map((r) => TOOL_NAME[r.tool] ?? r.tool).join(", ")}) review this at the same time; the author gets all your points together. Approve only when you would hand this in as it is.`] : []),
        "No code was run: agents cannot run tools in this version, so any test results in the author's brief are agent-reported.",
      ];
      this.set(task, "reviewing", panel[0]!.id, attempt, panel.length > 1 ? `Reviewed at the same time by ${panel.map((r) => r.name).join(", ")}` : undefined);
      // Every reviewer at once. A reviewer that fails (a limit, an error) is noted, not waited for.
      const results = await Promise.all(panel.map(async (reviewer) => {
        try {
          // The reviewer reviews one task at a time: it waits in line when busy, and is given back afterwards.
          await this.locks.acquire(reviewer.id, `${task.id}:review`);
          if (this.stopped) { this.locks.release(reviewer.id, `${task.id}:review`); throw new Stopped(); }
          try {
          const reviewBase = withComputer(reviewPrompt(plan, task, reviewer, worker, changes, resolved, checks, brief, this.skills(task, reviewer, "review"), chosen.kinds.get(reviewer.id) ?? ["review"]), this.o.computer?.describe(reviewer.agentKey));
          let reviewText = await this.ask(reviewer, reviewBase, { taskId: task.id, kind: "review", attempt });
          // A reviewer with computer access may read the checkout or run an approved check, then review.
          for (let round = 0; round < 2 && this.o.computer; round += 1) {
            const wants = parseNeeds(reviewText).filter((n) => n.kind === "computer" || n.kind === "check" || n.kind === "search");
            if (!wants.length) break;
            const answers: string[] = [];
            for (const need of wants) answers.push(await this.computerNeed(task, reviewer, need));
            reviewText = await this.ask(reviewer, `${reviewBase}\n\n## What you asked for\n${answers.join("\n\n")}\n\nNow give your review.`, { taskId: task.id, kind: "review", attempt });
          }
          return { reviewer, review: parseReview(reviewText), error: null as Error | null };
          } finally { this.locks.release(reviewer.id, `${task.id}:review`); }
        } catch (error) {
          if (error instanceof Stopped) throw error;
          return { reviewer, review: null, error: error as Error };
        }
      }));
      const budget = results.find((r) => r.error && /limit of \d+ agent requests/.test(r.error.message));
      if (budget) throw budget.error!;
      const answered = results.filter((r) => r.review);
      if (!answered.length) {
        this.finishWorkerRouting(task.id, attempt, null);
        problems = results.map((r) => `${r.reviewer.name}: ${r.error?.message ?? "no review"}`);
        continue;
      }
      for (const r of answered) this.o.emit({ type: "review", taskId: task.id, reviewerId: r.reviewer.id, approved: r.review!.approved, problems: r.review!.problems });
      const approvedBy = answered.filter((r) => r.review!.approved).map((r) => r.reviewer);
      // Approved when every reviewer that answered approves.
      if (approvedBy.length === answered.length) {
        this.finishWorkerRouting(task.id, attempt, true);
        const names = approvedBy.map((r) => r.name).join(", ");
        const missed = results.filter((r) => !r.review).map((r) => `${r.reviewer.name} (${r.error?.message ?? "no answer"})`);
        const reviewed = { ...brief, verified: [{ text: `Reviewed and approved by ${approvedBy.map((r) => `${r.name} (${r.role})`).join(", ")}.`, source: "runner" as const }, ...brief.verified] };
        this.outputs.set(task.id, { ...this.outputs.get(task.id)!, brief: reviewed });
        this.keepBrief(task, reviewed);
        if (missed.length) this.notices.push(`Task ${task.id}: not reviewed by ${missed.join(", ")}.`);
        this.checkpoint(task, { step: "reviewed", completed: [...(this.checkpoints.get(task.id)?.completed ?? []), `Approved by ${names}.`], pending: [], findings: [] });
        const one = approvedBy[0]!;
        if (chosen.missing.length) {
          this.set(task, "unverified", worker.id, attempt, `Approved by ${names}, but no agent in the team can do the ${chosen.missing.join(" and ")} this task needs.`);
          return;
        }
        this.set(task, "done", worker.id, attempt, approvedBy.length > 1 ? `Approved by all ${approvedBy.length} reviewers: ${names}.` : `Approved by ${one.name}${one.tool === worker.tool ? " (same tool as the author)" : ""}.`);
        return;
      }
      const against = answered.filter((r) => !r.review!.approved);
      this.finishWorkerRouting(task.id, attempt, false);
      problems = against.flatMap((r) => (r.review!.problems.length ? r.review!.problems : ["Not approved."]).map((p) => (panel.length > 1 ? `${r.reviewer.name}: ${p}` : p)));
      this.checkpoint(task, { findings: problems, pending: ["Fix the review findings", "Pass review"] });
      const who = against.map((r) => r.reviewer.name).join(", ");
      lastReason = { kind: "review_rejected", title: `${who} did not approve the work after ${attempt} attempt${attempt === 1 ? "" : "s"}.`, detail: problems.join(" ") || "Not approved.", findings: problems, reviewer: who, agentId: worker.id, agentName: worker.name };
    }
    this.carry.set(task.id, { problems, files: current });
    this.set(task, "failed", null, maxAttempts, problems[0] ?? "Not approved.", lastReason ?? { kind: "unknown", title: "The task did not pass.", detail: problems.join(" ") || "Not approved." });
  }

  // A usage limit on a task's agent. Only the backups configured for the task's primary agent are
  // considered, in their order, skipping any already tried, any on a tool whose limit was reported in
  // this run (same account) and any the app knows is not ready. The checkpoint is saved first. Returns
  // the backup to continue with (auto), or null when the task paused (ask) or failed (no backup).
  private onUsageLimit(task: PlanTask, primary: TeamAgent, worker: TeamAgent, tried: Set<string>, problems: string[], current: { path: string; content: string }[], attempt: number, resetsAt: number | null, why: string, error?: ProviderFailure): { agent: TeamAgent; note: string } | null {
    const agents = this.team();
    // A backup must meet the same requirements as the task (capability and permission, phase 3) besides the rule it
    // always had (same role); when to use one is unchanged: after a usage limit, in the order the person set.
    const configured = (primary.backups ?? []).map((id) => agents.find((a) => a.id === id)).filter((a): a is TeamAgent => Boolean(a) && a!.role === task.role && a!.id !== primary.id && qualifies(a!, needsOf(task)));
    const skipped: string[] = [];
    let next: TeamAgent | null = null;
    for (const b of configured) {
      if (tried.has(b.id)) continue;
      if (this.exhausted.has(b.tool)) { skipped.push(`${b.name} uses ${toolLabel(b)}, which reached its limit too (same account)`); continue; }
      if (b.ready === false) { skipped.push(`${b.name} is not ready (${toolLabel(b)} is not installed or signed out)`); continue; }
      if (this.locks.busy(b.id) && !this.locks.holds(b.id, task.id)) { skipped.push(`${b.name} is busy with another task`); continue; }
      next = b;
      break;
    }
    const base = providerReason(error ?? new ProviderFailure(why, "usage_limit", worker.tool, worker.id, worker.name, worker.model, resetsAt));
    this.carry.set(task.id, { problems, files: current });
    const sw = next ? { fromId: worker.id, fromName: worker.name, toId: next.id, toName: next.name, reason: `${why}`, at: new Date().toISOString() } : null;
    const prev = this.checkpoints.get(task.id);
    const cp = this.checkpoint(task, { step: "switching", ...(sw ? { switches: [...(prev?.switches ?? []), sw] } : {}), findings: problems, files: current.map((f) => f.path).length ? current.map((f) => f.path) : prev?.files ?? [] });
    const resets = resetsAt ? { resetsAt } : {};
    if (next && (primary.backupMode ?? "auto") === "auto") {
      this.o.emit({ type: "switch", taskId: task.id, fromId: worker.id, fromName: worker.name, fromTool: worker.tool, toId: next.id, toName: next.name, toTool: next.tool, reason: why, resetsAt, step: prev?.step === "switching" ? "started" : prev?.step ?? "started" });
      this.set(task, "working", next.id, attempt, `${toolLabel(worker)} reached its usage limit. ${next.name} resumed from the last checkpoint.`);
      return { agent: next, note: checkpointPrompt(cp) };
    }
    if (next) {
      this.set(task, "blocked", worker.id, attempt, `${toolLabel(worker)} reached its usage limit. ${next.name} can continue from the last checkpoint.`, {
        ...base, ...resets, kind: "usage_limit", title: `${toolLabel(worker)} reached its usage limit. ${next.name} can continue from the last checkpoint when you switch.`, backup: { id: next.id, name: next.name, tool: next.tool },
      });
      return null;
    }
    const detail = [base.detail, configured.length ? "" : "No backup agents are set for this agent.", ...skipped].filter(Boolean).join(" ");
    this.set(task, "failed", worker.id, attempt, `${toolLabel(worker)} reached its usage limit and no backup agent can continue.`, {
      ...base, ...resets, kind: "usage_limit", detail, title: configured.length ? `${toolLabel(worker)} reached its usage limit, and none of ${primary.name}'s backup agents can continue.` : `${toolLabel(worker)} reached its usage limit, and ${primary.name} has no backup agents.`,
    });
    return null;
  }

  // The skills a task's handoff names that this agent has: their full instructions, loaded now. A
  // named skill the agent does not have is not loaded (an agent can only use its own skills), and
  // the run details show both.
  // Discovery (graph.ts isDiscovery): the agent finds the code itself, read-only. With a checkout the user
  // granted it (main/access), it searches and reads line ranges through the access gate, which checks the
  // permission, the folder and the exclusions at each use and records it. Without one, it may ask for any
  // team-workspace file. With the code graph (agent has the Graphify skill, a graph exists), it also gets a
  // short map and excerpts of where to look; only its worker gets the map, the reviewer gets the excerpts.
  private async useGraph(task: PlanTask, agent: TeamAgent | undefined): Promise<void> {
    const graphWanted = Boolean(this.o.graph && agent && task.handoff && wantsGraph(task, agent.skills ?? []));
    if (!isDiscovery(task) && !graphWanted) return;
    task.discovery = true;
    const gate = this.o.computer;
    const folder = agent && gate ? gate.folders(agent.agentKey)[0] : undefined;
    const root = folder?.path ?? this.o.workspace;
    const prefix = folder ? `${folder.id}/` : "";
    const read = folder && gate && agent
      ? (rel: string) => { const r = gate.read(agent.agentKey, agent.name, `${folder.id}/${rel}`); return r.ok ? r.content.replace(/^--- [^\n]* ---\n/, "") : null; }
      : fileReader(root);
    const howTo = folder
      ? `Find the code yourself in the checkout (folder ${folder.id}): search with a need of kind "search" (a symbol, a word or part of a file name), then read only the lines you need with kind "computer" and ref "${folder.id}/<path>#L<from>-<to>". Put several needs in one answer. In your brief, cite each finding as path, symbol and line range, for example "${folder.id}/team/plan.ts#L40-60 parsePlan".`
      : `You may ask for any of these project files (read-only) with <orqestra-need> kind "file". Ask once, for all you need:\n${listFiles(this.o.workspace).join(", ")}`;
    this.graphNotes.set(task.id, { id: "discovery", name: "Finding the code", instructions: howTo });
    if (!graphWanted) return;
    const ctx = await this.o.graph!.context(root, graphQuestion(task), { wantTests: wantsTests(task) })
      .catch((error: unknown) => ({ status: "unavailable" as const, files: [], lines: [], refreshed: false, ms: 0, note: `Graphify could not answer (${String((error as Error)?.message ?? error).slice(0, 120)}).` }));
    this.o.emit({ type: "graph", taskId: task.id, status: ctx.status, files: ctx.files, refreshed: ctx.refreshed, ms: ctx.ms, note: ctx.note });
    if (ctx.status !== "used" || !ctx.files.length) return;
    const tests = relatedTests(read, ctx.files, codeFiles(root, SKIP));
    this.graphFound.set(task.id, [...graphExcerpts(read, ctx.files, ctx.spots ?? []), ...tests].map((e) => ({ path: `${prefix}${e.path}`, content: e.content })));
    const lines = [...ctx.lines, ...tests.map((t) => `- ${t.path}: tests that import the files above`)].map((l) => l.replace(/^- /, `- ${prefix}`));
    this.graphNotes.set(task.id, { id: "graphify-map", name: "Code map (Graphify)", instructions: `${graphInstructions({ ...ctx, lines })}\n\n${howTo}` });
  }

  // The graph's excerpts go in as source the agent works from, so the reviewer gets the same lines as evidence.
  private addGraphSource(task: PlanTask, resolved: ResolvedHandoff): void {
    for (const e of this.graphFound.get(task.id) ?? []) {
      if (resolved.attachments.some((a) => a.path.toLowerCase() === e.path.toLowerCase())) continue;
      resolved.attachments.push({ path: e.path, content: e.content, source: "an excerpt the code graph found", why: "Where the code graph points; verify it", full: false });
    }
  }

  // Files approved research before this task names beyond its deliverables: it may read (on request) and change
  // them, and delivers only those it changes. Told once, in the handoff; the reviewer reviews them like the rest.
  private addResearchedFiles(task: PlanTask, resolved: ResolvedHandoff): void {
    if (task.open || task.discovery) return;
    const { plan, workspace } = this.o;
    const research = ancestors(plan, task).filter((t) => t.discovery && this.outputs.has(t.id));
    if (!research.length) return;
    const text = readFiles(workspace, research.flatMap((t) => this.outputs.get(t.id)!.files), Number.MAX_SAFE_INTEGER).map((f) => f.content).join("\n");
    const extra = researchedFiles(text, listFiles(workspace), plan, task);
    if (!extra.length) return;
    task.extra = extra;
    this.notices.push(`Task ${task.id} may also change ${extra.join(", ")}: named by the approved research (${research.map((t) => t.id).join(", ")}).`);
    resolved.provided.push(`The approved research (${research.map((t) => t.id).join(", ")}) also names these existing files. You may change any of them if the change needs it; deliver only the ones you change (as an edit block). Ask for their content with kind "file": ${extra.join(", ")}`);
  }

  // Whether an agent runs on the AI pool: a pool of two or more AIs, and the agent not on an Add AI connection
  // (an API key the person chose for it, billed per use, stays with that agent).
  private pooled(agent: TeamAgent | undefined): boolean {
    return Boolean(agent) && (this.o.pool?.length ?? 0) > 1 && !isConnectionId(agent!.tool);
  }

  private poolLeft(): boolean {
    return (this.o.pool ?? []).some((t) => !this.exhausted.has(t) && !this.out.has(t));
  }

  // The AI an agent works on for this request (see RunOptions.pool).
  private seat(agent: TeamAgent, avoid: string[] = [], task?: PlanTask, attempt = 1): TeamAgent {
    if (!this.pooled(agent)) return agent;
    if (this.o.routing === "automatic" && task && this.o.router) {
      const left = this.o.usageLeft?.() ?? {};
      const candidates = (this.o.pool ?? []).filter((tool) => !avoid.includes(tool) && !this.exhausted.has(tool as ToolId) && !this.out.has(tool)).flatMap((tool) => {
        const models = this.o.toolModels?.[tool] ?? [];
        const available = models.filter((model) => model.id !== "auto" && model.id !== "default");
        const strengths: NonNullable<RoutingCandidate["strengths"]> = tool === "codex" ? ["code", "test", "security", "data"] : tool === "claude" ? ["chat", "writing", "research", "design", "security"] : tool === "gemini" ? ["chat", "research"] : ["chat"];
        return (available.length ? available : [{ id: "default", efforts: [] }]).map((model) => ({
          provider: tool, model: model.id, efforts: model.efforts, tier: model.id === "default" ? "standard" as const : modelTier(model.id),
          quotaRemaining: left[tool as ProviderId] ?? null,
          activeRequests: this.load.get(tool) ?? 0,
          requestsUsed: this.used.get(tool) ?? 0,
          strengths,
        }));
      });
      const need = routingNeed("automatic", task, "worker", Math.max(0, attempt - 1));
      const choice = this.o.router.choose({ surface: "team", text: [task.title, task.goal, ...task.deliverables].join("\n"), deliverables: task.deliverables.length, dependencies: task.dependsOn.length, acceptanceChecks: task.handoff?.acceptance.length ?? 0, review: Boolean(task.review?.length), discovery: Boolean(task.discovery), panel: Boolean(task.panel), retryLevel: Math.max(0, attempt - 1), explicitNeed: need }, candidates, { avoid });
      if (choice) return { ...agent, tool: choice.provider as ToolId, model: choice.model === "default" ? null : choice.model, effort: choice.effort, models: [], ready: true };
    }
    const tool = pickAI(this.o.pool!, { preferred: agent.tool, avoid, load: this.load, used: this.used, unavailable: (t) => this.exhausted.has(t as ToolId) || this.out.has(t) });
    if (!tool || tool === agent.tool) return agent;
    // Another AI: its own default model and effort (the agent's are for its own AI).
    return { ...agent, tool, model: null, effort: null, models: [], ready: true };
  }

  // Who reviews a task: the tree's reviewer, and for a panel task one reviewer per connected AI, so Claude,
  // Codex and Gemini all read it at once. An AI with no agent in the tree reviews as "<AI> reviewer".
  private reviewersFor(task: PlanTask, worker: TeamAgent): { reviewers: TeamAgent[]; kinds: Map<string, Capability[]>; missing: string[] } {
    const agents = this.team();
    const usable = (a: TeamAgent) => a.ready !== false && !this.exhausted.has(a.tool);
    const wanted: Capability[] = task.review?.length ? task.review : ["review"];
    const kinds = new Map<string, Capability[]>();
    const missing: string[] = [];
    const reviewers: TeamAgent[] = [];
    // One reviewer per kind of review, by capability; an agent with several review capabilities covers them at once.
    for (const kind of wanted) {
      const covering = reviewers.find((r) => capabilitiesOf(r).includes(kind));
      const r = covering ?? reviewerFor(worker, agents, kind, usable);
      if (!r) { missing.push(kind === "security-review" ? "security review" : "code review"); continue; }
      if (!covering) reviewers.push(r);
      kinds.set(r.id, [...(kinds.get(r.id) ?? []), kind]);
    }
    if (!task.panel) return { reviewers, kinds, missing };
    // A panel task: one reviewer per connected AI (Claude, Codex, Gemini), each with the review capability when the
    // tree has one on that AI. An AI with no such agent reviews as "<AI> reviewer".
    const usual = reviewers[0] ?? null;
    const tools = [...new Set([...(this.o.panelTools ?? []), ...(usual ? [usual.tool] : [])])];
    const panel: TeamAgent[] = [];
    for (const tool of tools) {
      const own = (usual && usual.tool === tool ? usual : null)
        ?? agents.filter((a) => a.tool === tool && a.id !== worker.id && capabilitiesOf(a).includes("review")).sort(byPriority)[0]
        ?? agents.filter((a) => a.tool === tool && a.id !== worker.id).sort(byPriority)[0];
      panel.push(own ?? { id: `panel-${tool}`, name: `${TOOL_NAME[tool] ?? tool} reviewer`, role: "Reviewer", priority: 9, tool, model: null, effort: null } as TeamAgent);
    }
    for (const r of panel) if (!kinds.has(r.id)) kinds.set(r.id, ["review"]);
    return { reviewers: panel.length ? panel : reviewers, kinds, missing };
  }

  private skills(task: PlanTask, agent: TeamAgent, kind: "work" | "review"): LoadedSkill[] {
    const note = kind === "work" ? this.graphNotes.get(task.id) : undefined;
    const wanted = task.handoff?.skills ?? [];
    if (!wanted.length && !note) return [];
    const own = agent.skills ?? [];
    const allowed = new Set(own.map((s) => s.id));
    const load = this.o.loadSkill ?? loadSkill;
    const loaded: LoadedSkill[] = note ? [note] : [];
    const refused: string[] = [];
    for (const id of wanted) {
      // Graphify's own instructions are for agents that run commands; the runner queries the graph instead.
      if (own.some((s) => s.id === id && isGraphSkill(s))) continue;
      const s = allowed.has(id) ? load(id) : null;
      if (s) loaded.push({ id, ...s });
      else refused.push(id);
    }
    this.o.emit({ type: "skills", taskId: task.id, agentId: agent.id, kind, loaded: loaded.map((s) => ({ id: s.id, name: s.name })), refused });
    return loaded;
  }

  // The brief goes to the window (the run card, and the Manager's next turn) and to later tasks.
  private keepBrief(task: PlanTask, brief: ReturnBrief): void {
    this.o.emit({ type: "brief", taskId: task.id, brief });
  }

  // Answers an agent's requests for context. Returns why the task cannot continue, or null when
  // everything was answered (or refused) and the agent can go on.
  private async answerNeeds(task: PlanTask, worker: TeamAgent, needs: ContextNeed[], asked: Set<string>, resolved: ResolvedHandoff, round: number): Promise<string | null> {
    const { plan, agents, workspace } = this.o;
    const waiting = needs.map((n) => n.ref).join("; ");
    this.ledger.contextRequests += needs.length;
    this.set(task, "waiting_context", worker.id, 0, `Waiting for context: ${waiting}`);
    // Reading a real codebase takes more looks than asking an earlier task.
    // A task with many source files gets more rounds: they are handed over in batches of up to six.
    const batches = Math.ceil(Math.max(0, (task.handoff?.references.length ?? 0) - 6) / 6);
    const maxRounds = task.discovery ? Math.max(DISCOVERY_ROUNDS, MAX_CONTEXT_ROUNDS + batches) : Math.max(this.o.computer ? MAX_COMPUTER_ROUNDS : MAX_CONTEXT_ROUNDS, MAX_CONTEXT_ROUNDS + batches);
    // Discovery can always ask for one more file: after its last round it gets one turn to answer with what
    // it found, its gaps listed as unresolved, before the task escalates (item 5 benchmark, task D, round 6).
    if (task.discovery && round === maxRounds + 1) {
      resolved.provided.push(`${FINAL_TURN} Not given: ${waiting}.`);
      return null;
    }
    if (round > maxRounds) {
      return this.escalate(task, `Still missing after ${maxRounds} rounds of questions: ${waiting}`);
    }
    const briefs = new Map([...this.outputs].flatMap(([id, out]) => (out.brief ? [[id, out.brief] as const] : [])));
    const blockers: string[] = [];
    for (const need of needs) {
      const key = needKey(need);
      if (asked.has(key)) {
        resolved.provided.push(`You asked again for ${need.ref}; it was answered above. Continue with what you have.`);
        continue;
      }
      asked.add(key);
      if (need.kind === "computer" || need.kind === "check" || need.kind === "search") {
        resolved.provided.push(await this.computerNeed(task, worker, need));
        continue;
      }
      // A file asked for inside a granted folder ("<folder id>/path") is a computer read, whatever kind
      // the agent wrote: agents often call it a file.
      if (this.o.computer && need.kind === "file" && GRANTED_REF.test(need.ref)) {
        resolved.provided.push(await this.computerNeed(task, worker, { ...need, kind: "computer" }));
        continue;
      }
      const r = resolveNeed(plan, task, need, workspace, briefs, contextBudget([worker], this.limits.contextChars));
      if (r.kind === "provided") resolved.provided.push(`You asked for ${r.label}${need.why ? ` (${need.why})` : ""}:\n${r.content}`);
      else if (r.kind === "refused") {
        resolved.provided.push(`Not given: ${r.message}${need.kind === "question" || need.kind === "finding" ? " Do not ask this again: decide it yourself with the facts you have, state your assumption under \"unresolved\" in your brief, and deliver." : ""}`);
        this.notices.push(`Task ${task.id} asked for something outside its scope: ${r.message}`);
      } else if (r.kind === "escalate" && this.o.computer && need.kind !== "decision") {
        // With computer access the agent can look it up itself instead of waiting for the user.
        resolved.provided.push(`Not given: ${r.message}. No earlier task has it. Find it yourself: list and read the granted folders with needs of kind "computer", then continue.`);
      } else if (r.kind === "escalate") blockers.push(r.message);
      else {
        // The earlier task's agent answers the one question, from its own task and brief.
        const from = plan.tasks.find((t) => t.id === r.taskId)!;
        const answerer = agentsFor(from.role, agents)[0];
        if (!answerer) {
          blockers.push(`Task ${from.id} would know (${need.ref}), but no agent has its role.`);
          continue;
        }
        const reply = parseAnswer(await this.ask(answerer, followUpPrompt(plan, from, briefs.get(from.id), task, r.question), { taskId: task.id, kind: "follow-up", attempt: 0 }));
        if (reply) resolved.provided.push(`You asked task ${from.id} (${from.title}): ${need.ref}\nAnswer from ${answerer.name}: ${reply}`);
        else blockers.push(`Task ${from.id} could not answer: ${need.ref}`);
      }
    }
    if (blockers.length) return this.escalate(task, blockers.join(" "));
    if (task.discovery && round === maxRounds) resolved.provided.push(`That was your last round of requests. ${FINAL_TURN}`);
    return null;
  }

  // A read of a granted folder or an approved check. Without access it is refused and noted; the
  // permission is checked by main/access at this moment, so a revoke during the run applies at once.
  private async computerNeed(task: PlanTask, agent: TeamAgent, need: ContextNeed): Promise<string> {
    const gate = this.o.computer;
    const r = !gate ? { ok: false as const, message: "No computer access in this project." }
      : need.kind === "check" ? await gate.check(agent.agentKey, agent.name, need.ref)
      : need.kind === "search" ? gate.search(agent.agentKey, agent.name, need.ref)
      : gate.read(agent.agentKey, agent.name, need.ref);
    if (this.stopped) throw new Stopped();
    if (r.ok) return `You asked for ${r.label}${need.why ? ` (${need.why})` : ""}:\n${r.content}`;
    this.notices.push(`Task ${task.id}: ${r.message}`);
    return `Not given: ${r.message}`;
  }

  // Shown in the run card and the Manager chat: what the task needs from the user or the Manager.
  private escalate(task: PlanTask, message: string): string {
    this.escalations.push(`${task.id} (${task.title}): ${message}`);
    return `Needs the Manager or you: ${message}`;
  }

  async start(): Promise<void> {
    const { plan, emit } = this.o;
    const agents = this.team();
    const assignments = plan.tasks.map((t) => {
      const agent = this.candidates(t)[0];
      return { id: t.id, title: t.title, role: t.role, agentId: agent?.id ?? "", agentName: agent?.name ?? "", deliverables: t.deliverables };
    });
    emit({ type: "run-started", tasks: assignments });
    // No qualified agent for a task (capability or permission, phase 3): nothing starts, and the person decides (add
    // or change an agent, then Retry). The Manager never does the work instead.
    const lacking = unassignable(plan, agents);
    if (lacking.length) {
      for (const t of plan.tasks) {
        const gap = lacking.find((u) => u.task.id === t.id);
        if (gap) this.set(t, "blocked", null, 0, gap.missing, { kind: "agent_missing", title: `No agent in the team may do this task (${t.title}). ${gap.missing}`, detail: gap.missing, role: t.role });
        else this.set(t, "blocked", null, 0, "Not started: the team is missing agents.", { kind: "dependency", title: "Not started: the team is missing agents for other tasks.", detail: lacking.map((u) => u.missing).join(" "), after: [] }, "halted");
      }
      return this.finish("failed", `No agent in the team may do: ${lacking.map((u) => `${u.task.title} (${u.missing.replace(/\.$/, "")})`).join("; ")}. Add or change an agent, then Retry.`);
    }
    for (const t of plan.tasks) this.set(t, "waiting", null, 0);
    await this.schedule();
  }

  // Retry (run card): runs one failed or blocked task again, with the agents as they are now, and
  // then the tasks that were waiting for it. Finished tasks keep their output and never run again.
  async retry(taskId: string, agents: TeamAgent[], writeGuard?: { authorize(paths: string[]): Promise<void> }, options: { switchTo?: string } = {}): Promise<void> {
    const { plan } = this.o;
    if (this.active_) throw new Error("The team is still working on this run.");
    const task = plan.tasks.find((t) => t.id === taskId);
    if (!task) throw new Error("Unknown task.");
    if (!["failed", "blocked", "stopped"].includes(this.status.get(taskId) ?? "")) throw new Error("Only a task that failed or is blocked can be retried.");
    const lacking = unassignable({ ...plan, tasks: [task] }, agents);
    if (lacking.length) throw new Error(lacking[0]!.missing);
    if (options.switchTo) {
      const to = withoutManager(agents).find((a) => a.id === options.switchTo);
      if (!to || to.role !== task.role || !qualifies(to, needsOf(task))) throw new Error("That backup agent does not have this task's role, capability or permission.");
      this.pin.set(taskId, to.id);
      this.resumed.add(taskId);
    }
    this.o.agents = withoutManager(agents);
    // A retry asks the tools again: a usage limit may have reset since.
    this.exhausted.clear();
    if (writeGuard) this.o.writeGuard = writeGuard;
    else delete this.o.writeGuard;
    this.stopped = false;
    // A fresh request budget for the retry; usage keeps adding up for the whole run.
    this.callLimit = this.calls + this.limits.maxCalls;
    // The task, and every task that waited for it (directly or through others) or never started
    // because the run halted. Tasks blocked for their own reasons stay as they are.
    const again = new Set([taskId]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const t of plan.tasks) {
        if (again.has(t.id)) continue;
        const s = this.status.get(t.id);
        const cause = this.cause.get(t.id);
        if (!["blocked", "stopped", "waiting"].includes(s ?? "") || cause === "own") continue;
        if (cause === "halted" || s === "stopped" || t.dependsOn.some((d) => again.has(d))) { again.add(t.id); grew = true; }
      }
    }
    for (let i = this.escalations.length - 1; i >= 0; i -= 1) if ([...again].some((id) => this.escalations[i]!.startsWith(`${id} (`))) this.escalations.splice(i, 1);
    this.notices.length = 0;
    this.o.emit({ type: "run-resumed", taskIds: [...again] });
    for (const t of plan.tasks) if (again.has(t.id)) this.set(t, "waiting", null, 0);
    await this.schedule();
  }

  private async schedule(): Promise<void> {
    const { plan } = this.o;
    this.active_ = true;
    const running = new Map<string, Promise<void>>();
    let failure: string | null = null;
    try {
      while (true) {
        const finished = (id: string) => ["done", "unverified"].includes(this.status.get(id) ?? "");
        for (const t of plan.tasks) {
          const failedDeps = t.dependsOn.filter((d) => ["failed", "blocked", "stopped"].includes(this.status.get(d) ?? ""));
          if (!this.stopped && ["waiting", "queued"].includes(this.status.get(t.id) ?? "") && failedDeps.length) {
            const names = failedDeps.map((d) => plan.tasks.find((x) => x.id === d)?.title ?? d);
            this.set(t, "blocked", null, 0, "An earlier task it needs did not finish.", { kind: "dependency", title: `Waiting for ${names.join(", ")} to pass. Retry that task first.`, detail: `Depends on ${failedDeps.join(", ")}.`, after: failedDeps }, "dependency");
          }
        }
        if (!this.stopped && !failure) {
          for (const t of plan.tasks) {
            if (running.size >= this.limits.maxParallel) break;
            const state = this.status.get(t.id);
            if ((state !== "waiting" && state !== "queued") || running.has(t.id) || !t.dependsOn.every(finished)) continue;
            // Assignment, checked again right before the start (phase 3): a free qualified agent, else the queue, else
            // the person's decision. No model is asked who should do it, and the Manager is never woken for it.
            const pick = this.assign(t);
            if ("queued" in pick) {
              if (state !== "queued") this.set(t, "queued", null, 0, pick.queued);
              continue;
            }
            if ("missing" in pick) {
              this.set(t, "blocked", null, 0, pick.missing, { kind: pick.unavailable ? "signed_out" : "agent_missing", title: pick.unavailable ? pick.missing : `No agent in the team may do this task now. ${pick.missing}`, detail: pick.missing, role: t.role });
              continue;
            }
            const job = this.runTask(t, pick).catch((error: unknown) => {
              if (error instanceof Stopped) this.set(t, "stopped", null, 0);
              else {
                failure = (error as Error).message;
                const limit = /limit of \d+ agent requests/.test(failure);
                this.set(t, "failed", null, 0, failure, limit
                  ? { kind: "limit", title: "The run reached its limit of agent requests before this task passed.", detail: failure }
                  : { kind: "unknown", title: "The task stopped with an error the app did not expect.", detail: failure });
              }
            }).finally(() => { running.delete(t.id); this.workingOn.delete(t.id); this.release(t); this.locks.releaseAll(`${t.id}:review`); });
            running.set(t.id, job);
          }
        }
        if (running.size === 0) break;
        // Wake when a task ends or an agent is given back (a queued task may start then).
        await Promise.race([...running.values(), new Promise<void>((resolve) => { this.wakeUp = resolve; })]);
      }
      for (const t of plan.tasks) {
        if (this.status.get(t.id) === "waiting" || this.status.get(t.id) === "queued") {
          if (this.stopped) this.set(t, "stopped", null, 0, undefined, undefined, "halted");
          else this.set(t, "blocked", null, 0, failure ?? undefined, { kind: "dependency", title: "Not started: the run stopped before this task.", detail: failure ?? "The run stopped.", after: [] }, "halted");
        }
      }
    } finally {
      this.active_ = false;
    }
    if (this.stopped) return this.finish("stopped", "Stopped. Files already written stay in the project folder.");
    const all = plan.tasks.map((t) => this.status.get(t.id));
    const ok = all.every((s) => s === "done" || s === "unverified");
    const done = all.filter((s) => s === "done").length;
    const unverified = all.filter((s) => s === "unverified").length;
    const parts = [`${done + unverified} of ${plan.tasks.length} tasks finished`];
    if (unverified) parts.push(`${unverified} not reviewed`);
    if (failure) parts.push(String(failure).replace(/[.\s]+$/, ""));
    if (this.escalations.length) parts.push(`Needs the Manager or you: ${this.escalations.join("; ").replace(/[.\s]+$/, "")}`);
    if (this.notices.length) parts.push(this.notices.join(" ").replace(/[.\s]+$/, ""));
    return this.finish(ok ? "done" : "failed", `${parts.join(". ")}.`);
  }

  private finish(status: "done" | "failed" | "stopped", summary: string): void {
    const totals = this.ledger.totals();
    this.o.emit({ type: "run-finished", status, summary, files: [...this.written.values()], calls: this.calls, usage: { inputTokens: totals.inputTokens, outputTokens: totals.outputTokens }, totals });
  }
}

// The agent's computer access, after its prompt (nothing when it has none in this project).
function withComputer(prompt: string, access: string | null | undefined): string {
  return access ? `${prompt}\n\n${access}` : prompt;
}

// The agent a task starts on, given how much each tool has left: the first agent keeps the task unless
// its tool has under 25% left and another agent with the same role has at least 30 points more.
// Same-role selection (acceptance criteria AC-21): a task starts on the highest-priority agent of its role that is
// free right now, so tasks that run at the same time go to different agents (and AIs). When every one is busy it
// stays with the first. A task the Manager or the user gave to one agent keeps that agent.
export function freeFirst(workers: TeamAgent[], task: PlanTask, busy: Set<string>, exhausted: Map<string, unknown>): TeamAgent[] {
  const first = workers[0];
  if (!first || task.agent || task.open || !busy.has(first.id)) return workers;
  const free = workers.find((w) => !busy.has(w.id) && w.ready !== false && !exhausted.has(w.tool));
  return free ? [free, ...workers.filter((w) => w.id !== free.id)] : workers;
}

// The AI for the next request from the pool: one that can work, not one to avoid (the author's AI for a review, the
// last attempt's AI for a retry) when another can, then the one with the fewest requests going on now, then the one
// used least in this run, then the agent's own AI, then the pool's order. Null when no AI in the pool can work.
export function pickAI(pool: readonly ProviderId[], o: { preferred: string; avoid: string[]; load: Map<string, number>; used: Map<string, number>; unavailable: (tool: string) => boolean }): ProviderId | null {
  const can = pool.filter((t) => !o.unavailable(t));
  if (!can.length) return null;
  const key = (t: ProviderId) => [o.avoid.includes(t) ? 1 : 0, o.load.get(t) ?? 0, o.used.get(t) ?? 0, t === o.preferred ? 0 : 1, pool.indexOf(t)];
  return [...can].sort((a, b) => {
    const x = key(a), y = key(b);
    for (let i = 0; i < x.length; i += 1) if (x[i] !== y[i]) return x[i]! - y[i]!;
    return 0;
  })[0]!;
}

// Tools that take the prompt on the command line (about 24 000 characters on Windows) instead of on stdin.
export const SHORT_PROMPT_TOOLS = new Set(["gemini", "copilot", "kimi"]);
export const SHORT_CONTEXT_CHARS = 14_000;
export function contextBudget(workers: { tool: string }[], full: number): number {
  return workers.some((w) => SHORT_PROMPT_TOOLS.has(w.tool)) ? Math.min(full, SHORT_CONTEXT_CHARS) : full;
}

export function balanceWorkers(workers: TeamAgent[], left: Partial<Record<string, number>>): { workers: TeamAgent[]; note: string | null } {
  const first = workers[0];
  if (!first || workers.length < 2) return { workers, note: null };
  const mine = left[first.tool];
  if (typeof mine !== "number" || mine >= 25) return { workers, note: null };
  const better = workers.slice(1).map((w) => ({ w, v: left[w.tool] })).filter((x): x is { w: TeamAgent; v: number } => typeof x.v === "number" && x.v >= mine + 30).sort((a, b) => b.v - a.v)[0];
  if (!better) return { workers, note: null };
  const name = (t: string) => TOOL_NAME[t] ?? t;
  return {
    workers: [better.w, ...workers.filter((w) => w.id !== better.w.id)],
    note: `${better.w.name} took it instead of ${first.name}: ${name(first.tool)} has ${mine}% left, ${name(better.w.tool)} ${better.v}%.`,
  };
}
