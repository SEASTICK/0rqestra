import { chainInOrder, chooseMode, type ModeChoice, type ModeDecision } from "./team-mode";
import { createHash, randomUUID } from "node:crypto";
import { availableChecks, errorsIn, isCheckId, type CheckId, type CheckOutcome, type CheckRunner } from "./project-checks";
import { enforceDependencies } from "./dependencies";
import { relevantShared, sharedBook, type SharedContext } from "../teams/multiplayer/shared-orchestration";
import { taskKey } from "../teams/shared-tasks";
import { applyPlaybook, assessmentOf, decisionRef, decisionVersion, decisionView, DECISIONS_REF, DISTRIBUTION_REF, MEMORY_REF, memoryMatch, memoryRef, orchestrationResource, PLAYBOOK_REF, ASSESSMENT_REF, relevantDecisions, specialistProtocol, WORKFLOW_REF, type ManagerPlaybook, type MemorySource } from "./orchestration-context";
import { catalogFor, FIXED_CHECK_SCHEMA, searchCapabilities, type CapabilityEntry, type CapabilityScope } from "../capabilities/tool-catalog";
import { WORKSPACE_FILES } from "../workspace/virtual-resources";
import { isAgentFolderRef, normalizeFolderRef, PROJECT_VIEW, readAgentFolder, RoleIndex } from "../workspace/agent-folders";
import { formatIndexHits, indexableWorkspaceFiles, RESOURCE_INDEX, ResourceIndex, type IndexSource } from "../workspace/resource-index";
import type { VirtualResources } from "../workspace/virtual-resources";
import type { ComputerGate } from "../access/access-service";
import { adapterOf, isConnectionId, type AdapterSet, type ChatEvent, type ProviderAdapter, type ProviderId, type ToolId, type Usage } from "../providers/types";
import { ancestors, CODE_FILE, DB_FILE, fileOwner, safeRelativePath, type Plan, type PlanTask } from "./plan";
import { blamedFiles, countResults, findSuites, runTests, type TestDocker, type TestResult, type TestSuite } from "./test-check";
import { deliveryProblems, joinPrompt, parseFiles, parseReview, reviewPromptParts, workerPromptParts, type AgentRef, type LoadedSkill, type PromptParts } from "./prompts";
import { loadSkill, skillsFor, skillStore, type SkillSummary } from "../capabilities/registry";
import { resolveHandoff, type ResolvedHandoff, type TaskOutput } from "./handoff";
import { discoverableWorkspaceFiles, followUpPrompt, needKey, parseAnswer, readablePaths, researchedFiles, resolveNeed } from "./context-request";
import { completeBrief, parseBrief, parseNeeds, type ContextNeed, type ReturnBrief } from "./return-brief";
import { routeModel, routingNeed, type RoutingMode, type ToolModel } from "./routing";
import { IntelligentRouter, modelTier, type RoutingCandidate, type RoutingOutcome, type RoutingTask } from "../intelligent-routing";
import { UsageLedger, type CallKind, type UsageEntry, type UsageTotals } from "./usage-ledger";
import { AgentLocks, capabilitiesOf, missingText, permissionsOf, qualified, qualifies, taskNeeds, type Capability, type TaskNeeds } from "./assignment";
import { outputProblems, unifiedDiff } from "./diff";
import { applyAnswerEdits } from "./edits";
import { fileVersion, fileVersions, listFiles, readFiles, writeFiles } from "./workspace";
import { isStuck, ProviderFailure, providerReason, TOOL_NAME, toolLabel, type ReservationConflict, type TaskReason } from "./recovery";
import { checkpointPrompt, makeCheckpoint, type CheckpointStep, type RunState, type TaskCheckpoint } from "./checkpoint";
import { codeFiles, fileReader, graphExcerpts, graphInstructions, graphQuestion, isDiscovery, isGraphSkill, relatedTests, wantsGraph, wantsTests, type GraphProvider, type GraphStatus } from "./graph";
import { SKIP } from "../access/folder-info";
import { DecisionLog, decisionFor, failureAction, mayAttempt, teamSignature, type DecisionRequest } from "./orchestration";
import { admitShare, fromShares, INTERFACE_TOPICS, optionsFromText, parseShares, withoutOptions, questionKey, routeQuestion, shareFormat, sharesText, type ProjectDecisions, type Share, type ShareProposal, type UserQuestion } from "./communication";
import { readableFiles } from "./context-request";
import { accessFingerprint, clashWith, CONCURRENCY_ERROR, ContextMemo, FileClaims, integrationCheck, isCode, ProviderGate, readSet, sectionSizes, writeSet, type IntegrationResult, type PromptSection } from "./execution";
import { applyEdits } from "./edits";
import { changesText, skillsText } from "./prompts";
import { answerReviewerNeed, bottlenecks, reviewLevel, SLOW_FIRST_OUTPUT_MS, type Bottleneck, type ReviewLevel, type ReviewStats } from "./review";
import { attachmentHeader, handoffText } from "./handoff";
import { admitFollowUp, buildResult, isVerified, followUpFormat, missionHeader, missionIdOf, missionOf, parseFollowUps, validateMission, verificationLine, type FollowUpProposal, type MissionResult } from "./mission";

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
const INDEX_EVIDENCE_REFUSED = "Indexed workspace evidence is no longer available to this agent at the observed version.";
const GRANTED_REF = /^f[0-9a-z]{6,}(\/|$)/i;

export type TeamEvent =
  | { type: "check"; check: string; ok: boolean; note: string; mode: "docker" | "local" }
  | { type: "mode"; mode: "solo" | "team"; why: string; source: "auto" | "you"; shape: { tasks: number; parts: number; crossDependencies: number; files: number } }
  | { type: "dependency-added"; taskId: string; dependsOn: string; file: string; reason: string }
  | { type: "run-started"; tasks: { id: string; title: string; role: string; agentId: string; agentName: string; deliverables: string[] }[] }
  // reason: why a failed or blocked task stopped, and what helps next (recovery.ts).
  | { type: "task"; taskId: string; status: TaskStatus; agentId: string | null; attempt: number; note?: string; reason?: TaskReason; tool?: ToolId; agentName?: string; agentRole?: string }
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
  // Phase 5 (orchestration.ts): a blocker the rules cannot settle, raised once per fingerprint; the Manager is asked
  // about it with the compact context (the window sends it when the run has nothing else it can do).
  | { type: "decision"; decision: DecisionRequest }
  // Phase 6 (mission.ts): a task's compact result (status, summary, changed files, what was verified, blockers), and
  // a follow-up task a specialist proposed that the approved workflow admitted.
  | { type: "result"; result: MissionResult & { line: string } }
  // Phase 6 (communication.ts): a question for the person (fresh: a new card), and what a specialist shared with tasks.
  | { type: "question"; question: UserQuestion; fresh: boolean }
  | { type: "share"; share: Share }
  | { type: "task-added"; task: { id: string; title: string; role: string; deliverables: string[]; dependsOn: string[]; origin: { taskId: string; version: number; by: string; why: string } } }
  // A backup agent took over a task after the provider's usage limit (from the last checkpoint).
  | { type: "switch"; taskId: string; fromId: string; fromName: string; fromTool: ToolId; toId: string; toName: string; toTool: ToolId; reason: string; resetsAt: number | null; step: CheckpointStep }
  // What an agent writes, while it writes (done: false, the latest part) and when it is done (the whole
  // answer, cut to OUTPUT_CHARS). Shown when the user opens the agent in the tree.
  // model and effort: what this call really ran on (after routing), for the orchestra view.
  | { type: "output"; taskId: string; agentId: string; kind: "work" | "review"; attempt: number; text: string; done: boolean; failed?: string; tool?: ToolId; model?: string | null; effort?: string | null }
  // usage: token sums over the requests that reported them; totals: the full breakdown (Stage 3).
  // decisions: the open decision points (fresh: raised for the first time, so the Manager has not been asked yet).
  // starts: how often tasks were started, for the measurements (a duplicate is a task started while it ran).
  // Pause (unified-conversation-plan §4.3): no new agent request starts while paused; requests already running finish.
  | { type: "paused"; paused: boolean }
  | { type: "run-finished"; status: "done" | "failed" | "stopped"; summary: string; files: { path: string; bytes: number }[]; calls: number; usage: { inputTokens: number; outputTokens: number }; totals?: UsageTotals; decisions?: (DecisionRequest & { fresh: boolean })[]; starts?: { tasks: number; attempts: number; duplicates: number; repeatedDecisions: number }; integration?: IntegrationResult; parallel?: ParallelStats; reviews?: ReviewStats & { contextRequests: number }; capacity?: Bottleneck[]; slowCalls?: number }
  // Phase 7 (execution.ts): the run's changes checked together (imports between files), after parallel work.
  | { type: "integration"; result: IntegrationResult }
  // The project's own tests, run by the app in a locked container (test-check.ts). running: they have started.
  | { type: "tests"; running?: boolean; result?: TestResult }
  // Phase 7.1: a provider request with no output yet after slowMs (started: the provider's process is alive and began the
  // reply), reported once per request; nothing about the request changes.
  | { type: "slow"; taskId: string; agentId: string; agentName: string; tool: ToolId; model: string | null; kind: "work" | "review"; afterMs: number; started: boolean };

// Phase 7: how the run used parallel work, for the run card and the measurements.
export interface ParallelStats { peakTasks: number; providerWaits: number; providerWaitMs: number; claimWaits: number; clashes: number; rebased: number; contextReused: number; contextDropped: number; integrationRedos: number }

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
  // Requests that earlier runs of the same chain already used (an automatic re-plan continues the work): the chain
  // shares one request budget, so a re-plan never starts with a fresh one.
  spentCalls?: number;
  // The chain's cost budget in micro-dollars (what Orqestra AI charged), and what earlier runs and re-plans of the chain
  // already spent: the work, its reviews, its re-plans and its tests share one budget. null or absent: no cost cap.
  budget?: { maxMicros: number; spentMicros: number } | null;
  // Coordinated runs (Teams phase 5): every write is authorised against the run's reservation
  // first. A refusal stops the run's writing; nothing is written without it.
  // taskId: which task writes (its shared-task claim must still be held, phase 5).
  writeGuard?: { authorize(paths: string[], taskId?: string): Promise<void> };
  // Runs the project's tests in a locked container once the work passes its other checks (test-check.ts). Without it,
  // or without Docker, tests are not run and the run says so.
  tests?: { docker: TestDocker | null; extraInstall?: string[] };
  // Step 1: the project's own checks (install, type check, tests) for authors before review and for the test check at
  // the end (project-checks.ts). Null or missing: nothing runs, as before.
  checks?: CheckRunner | null;
  // Step 2: one continuing conversation per agent (on by default for adapters that keep one; false: every request cold).
  sessions?: boolean;
  // Step 4: solo or team for this run (team-mode.ts chooseMode). Not set: a team, as before.
  mode?: ModeChoice;
  // Keeps the files as they were before this run first writes them, for Undo (history.ts).
  snapshot?: { before(paths: string[]): void };
  // Reads a skill's full instructions (Capabilities); the app's skill store by default.
  loadSkill?: (id: string) => { name: string; instructions: string } | null;
  // Computer access (main/access): reading granted folders and running approved checks, per agent.
  computer?: ComputerGate;
  virtualResources?: VirtualResources;
  indexSources?: (agent: TeamAgent, metadataOnly?: boolean) => IndexSource[];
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
  // The run's id, for the missions' stable ids (phase 6). Absent in tests: "run".
  runId?: string;
  // Phase 6 (communication.ts): the project, and its decisions (pending questions to the person and answers). Absent:
  // questions to the person go to the Manager as before, and nothing is reused.
  projectId?: string;
  decisions?: ProjectDecisions;
  playbook?: ManagerPlaybook;
  sharedContext?: () => SharedContext | null;
  refreshSharedContext?: () => Promise<SharedContext | null>;
  memory?: (projectId: string) => MissionResult[];
  // Phase 7 (execution.ts): how many requests each provider takes from this run at once (defaults per tool).
  providerLimits?: Partial<Record<string, number>>;
  // Phase 7.1 (review.ts): after how long without output a provider request is reported as slow.
  slowMs?: number;
  // Review matched to risk (review.ts reviewLevel): none for docs, styling and config, one reviewer for code, two for
  // server, database, sign-in, file, network or secret work and for work a review rejected before. The app turns it on
  // for every run (team-service.ts); without it every task is reviewed, as before.
  reviewByRisk?: boolean;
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

// The delivered files that pass the delivery check on their own (asked for, not empty, readable), stored in partial by
// their lower-case path; returns the names now kept. Used when the answer as a whole failed, for example a file missing.
export function keepWholeFiles(task: PlanTask, files: { path: string; content: string }[], partial: Map<string, { path: string; content: string }>): string[] {
  const wanted = [...task.deliverables, ...(task.extra ?? [])];
  for (const f of files) {
    const name = wanted.find((d) => d.toLowerCase() === f.path.replace(/\\/g, "/").toLowerCase());
    if (!name || files.filter((g) => g.path.replace(/\\/g, "/").toLowerCase() === name.toLowerCase()).length > 1) continue;
    if (deliveryProblems({ ...task, deliverables: [name], extra: [] }, [f]).length) continue;
    partial.set(name.toLowerCase(), { path: name, content: f.content });
  }
  return [...partial.values()].map((f) => f.path);
}

// Tasks no agent in the team may do (capability and permission, assignment.ts), with what is missing.
export function unassignable(plan: Plan, agents: TeamAgent[]): { task: PlanTask; missing: string }[] {
  const team = withoutManager(agents);
  return plan.tasks.filter((t) => !qualified(team, needsOf(t)).length).map((task) => ({ task, missing: missingText(team, needsOf(task)) }));
}
// Before a run starts, a task no agent in the team qualifies for, because it needs capabilities that no single agent
// has together (for example code and database), is split into one part per capability, in order, each part with the
// files that belong to that capability. Each part needs only its own capability, so every limit the person set on an
// agent still holds: nothing is relaxed, and no agent gets work its role does not allow. Permissions are never changed.
// A task is split only when every part has a qualified agent; otherwise it stays as it is and is blocked with its
// reason (the window then sets up the agent that is missing). Each split is returned in words for the run card.
const TEST_FILE = /(^|\/)(tests?|__tests__)\/|(^|\/)test_[^/]*$|\.(test|spec)\.[a-z]+$/i;
const PART_ORDER: Capability[] = ["research", "database", "code", "test", "debug", "review", "security-review"];
function filesFor(cap: Capability, files: string[]): string[] {
  if (cap === "database") return files.filter((f) => DB_FILE.test(f));
  if (cap === "test") return files.filter((f) => TEST_FILE.test(f) && !DB_FILE.test(f));
  if (cap === "code") return files.filter((f) => CODE_FILE.test(f) && !DB_FILE.test(f) && !TEST_FILE.test(f));
  return [];
}
export function splitForTeam(plan: Plan, agents: TeamAgent[]): { plan: Plan; adjusted: string[] } {
  const team = withoutManager(agents);
  const adjusted: string[] = [];
  const lastPart = new Map<string, string>();
  const ids = new Set(plan.tasks.map((t) => t.id));
  const out: PlanTask[] = [];
  for (const t of plan.tasks) {
    const needs = needsOf(t);
    if (t.open || needs.capabilities.length < 2 || qualified(team, needs).length) { out.push(t); continue; }
    const caps = [...needs.capabilities].sort((x, y) => PART_ORDER.indexOf(x) - PART_ORDER.indexOf(y));
    // Files that belong to no capability's part (a report, an image) go with the first part.
    const claimed = new Set(caps.flatMap((c) => filesFor(c, t.deliverables)));
    const rest = t.deliverables.filter((f) => !claimed.has(f));
    const parts = caps.map((cap, i) => {
      let id = `${t.id.slice(0, 19)}-${cap.slice(0, 4)}`;
      for (let n = 2; ids.has(id); n += 1) id = `${t.id.slice(0, 17)}-${cap.slice(0, 4)}${n}`;
      ids.add(id);
      const deliverables = [...filesFor(cap, t.deliverables), ...(i === 0 ? rest : [])];
      return { ...t, id, title: `${t.title} (${cap})`.slice(0, 160), requires: [cap], deliverables, dependsOn: i === 0 ? [...t.dependsOn] : [] as string[], goal: `${t.goal}\nThis part: the ${cap} work${deliverables.length ? ` (${deliverables.join(", ")})` : ""}. The other parts of this task are done by other agents.`.slice(0, 3000) } as PlanTask;
    });
    const who = parts.map((p) => qualified(team, needsOf(p))[0]);
    if (who.some((w) => !w)) { out.push(t); continue; }
    parts.forEach((p, i) => { if (i) p.dependsOn = [parts[i - 1]!.id]; });
    lastPart.set(t.id, parts[parts.length - 1]!.id);
    adjusted.push(`${t.title}: split into ${parts.map((p, i) => `${caps[i]} (${who[i]!.name})`).join(", then ")}`);
    out.push(...parts);
  }
  if (!adjusted.length) return { plan, adjusted };
  // Work that waited for a split task now waits for its last part.
  const tasks = out.map((t) => (t.dependsOn.some((d) => lastPart.has(d)) ? { ...t, dependsOn: t.dependsOn.map((d) => lastPart.get(d) ?? d) } : t));
  return { plan: { ...plan, tasks }, adjusted };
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
// answerNeeds: the task waits for the person's answer (phase 6), not for the Manager.
const USER_INPUT = "orqestra:user-input";
// Solo mode: rounds of the one review of the whole job before its tasks fail.
export const MAX_FINAL_ROUNDS = 2;
// Step 2: an agent's conversation is started afresh past this much prompt text (about 60k tokens), and at most this much
// of shared project documents goes into every prompt's fixed part.
export const SESSION_MAX_CHARS = 240_000;
export const SHARED_DOC_CHARS = 40_000;
// A task's own failing checks send it back at most this often before review; after that the reviewer sees the result.
export const MAX_SELF_FIXES = 2;
// answerNeeds: the task asked for a file another, unfinished task writes; it now waits for that task (see waitForOwners).
const WAIT_FOR_OWNER = "orqestra:wait-for-owner";
// Requests left at which a pending integration-check fix starts before any other task (a fix and its review).
export const FIX_FIRST_RESERVE = 6;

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
  // What this run's requests cost (Orqestra AI's charge; subscriptions report none).
  private micros = 0;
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
  // Phase 5: why each blocked task waits (its reason's kind), so a change in the team re-opens exactly the tasks it can
  // help; the decision points raised in this run (saved with its checkpoint); tasks inside runTask now, and counters.
  private readonly reasonOf = new Map<string, TaskReason["kind"]>();
  private decisions = new DecisionLog();
  private readonly inTask = new Set<string>();
  private teamDirty = false;
  private lastTeam = "";
  private begun = false;
  private readonly startsOf = new Map<string, number>();
  private attemptsStarted = 0;
  private duplicateStarts = 0;
  // Phase 6 (mission.ts): per task, how many times it delivered files (its result version), what the app and the
  // reviewers verified (passed, failed, or not run), every earlier review's findings (for the next reviewer), the
  // approved answer (for follow-up proposals), and the compact result. Follow-ups created in this run, by key.
  private readonly versions = new Map<string, number>();
  private readonly passedChecks = new Map<string, string[]>();
  private readonly failedChecks = new Map<string, string[]>();
  private readonly approvedBy = new Map<string, string[]>();
  private readonly rejected = new Map<string, string[]>();
  // Reviews don't block the next task: a task whose files are written and pass the app's checks counts as ready for its
  // dependents while its review runs. It is only done when the review approves; the run waits for every review.
  private readonly provisional = new Set<string>();
  // A dependent that finished on a version that later changed (a rejected review was fixed): it checks its own work
  // against the change, once it is no longer running. taskId -> what changed and why.
  private readonly recheck = new Map<string, string[]>();
  // Tasks re-checking after a change, with the status they had: unchanged files keep that status without a review.
  private readonly rechecking = new Map<string, TaskStatus>();
  // Tasks started while a task they build on was still under review: if that review never passes, their result rests on
  // rejected work and they are reported as waiting for it (blocked by the dependency), whatever their own outcome.
  private readonly startedOnProvisional = new Set<string>();
  private readonly missingReviews = new Map<string, string[]>();
  private readonly checksRun = new Map<string, { label: string; ok: boolean }[]>();
  private readonly reviewNotes = new Map<string, string[]>();
  private readonly results = new Map<string, MissionResult>();
  private readonly reviewBasis = new Map<string, MemorySource[]>();
  private readonly usedDecisions = new Map<string, Map<string, number>>();
  private readonly usedSharedDecisions = new Map<string, Map<string, number>>();
  private readonly followUpKeys = new Set<string>();
  private readonly followUpsOf = new Map<string, string[]>();
  // Phase 6 (communication.ts): what specialists shared with which tasks (read with their next request), and the
  // questions to the person each task asked (their keys), saved with the run.
  private readonly board: Share[] = [];
  private readonly asksOf = new Map<string, string[]>();
  private readonly pendingAsks = new Map<string, UserQuestion[]>();
  // Tasks redone once on a changed shared interface in this run (phase 6).
  private readonly interfaceRedone = new Set<string>();
  // Questions a task was told to look up in the granted folders itself (phase 6): asked again, they go to the person.
  private readonly lookedUp = new Map<string, Set<string>>();
  // Phase 7 (execution.ts): the files each running task holds; requests per provider at once; context a restarted task
  // may reuse; the versions of the files each task builds on (not writes), so a change made meanwhile by a parallel
  // task is noticed before writing; the tasks that wrote code (the integration check), and its result.
  private readonly claims = new FileClaims();
  private readonly gate: ProviderGate;
  private readonly memo = new ContextMemo();
  private readonly resourceIndex = new ResourceIndex();
  private readonly readSeen = new Map<string, Map<string, string | null>>();
  private readonly codeWriters = new Map<string, string>();
  private readonly writerOf = new Map<string, string>();
  private integrationDirty = false;
  private testsDirty = false;
  private tests: TestResult | null = null;
  private readonly testsRedone = new Set<string>();
  private integration: IntegrationResult | null = null;
  private readonly integrationRedone = new Set<string>();
  private readonly clashNote = new Map<string, string>();
  // Step 4: the run's mode (solo or team) and, in solo mode, its builder and the one review of the whole job.
  private mode: ModeDecision | null = null;
  private soloAgent: string | null = null;
  private readonly soloPending = new Set<string>();
  private readonly holderOf = new Map<string, string>();
  private finalDirty = false;
  private finalRounds = 0;
  private finalNotes: string[] = [];
  private readonly finalSeen = new Map<string, string>();
  // Step 3: who rejected a task's last reviewed version (and for which kinds of review), that version, and the tasks the
  // app itself sent back to line up with the project (a small follow-up).
  private readonly rejectedBy = new Map<string, string[]>();
  private readonly rejectedKinds = new Map<string, Capability[]>();
  private readonly reviewedFiles = new Map<string, { path: string; content: string }[]>();
  private readonly followUpRedo = new Set<string>();
  // Step 2: the agents' conversations (sessionFor) and the shared documents (sharedDocs).
  private readonly sessions = new Map<string, { id: string; tool: ToolId; turns: number; chars: number; busy: boolean }>();
  private shared: { path: string; content: string }[] | null = null;
  private sharedStamp = "";
  // Step 1: how often each task was sent back by its own check before review, and one check at a time (one workspace).
  private readonly selfFixes = new Map<string, number>();
  private checkQueue: Promise<unknown> = Promise.resolve();
  private installedFor: string | null = null;
  // Why a task waits for a task it asked a file from (answerNeeds), shown on the task.
  private readonly waitNote = new Map<string, string>();
  // Integration-check fixes not started yet: near the request limit they start before any other task (schedule).
  private readonly integrationPending = new Set<string>();
  // Phase 7.1 (review.ts): the review queue (waits, time waited and spent, the longest queue), the reviewers that took a
  // review, and the provider requests that were slow to answer.
  private readonly reviewStats: ReviewStats & { contextRequests: number } = { reviews: 0, waits: 0, waitMs: 0, execMs: 0, maxQueue: 0, reviewers: 0, peakAuthors: 0, securityWaitMs: 0, contextRequests: 0 };
  private reviewQueue = 0;
  private readonly reviewersSeen = new Set<string>();
  // The reviewers that took a code review (the review-capacity notice counts these, not the security reviewer).
  private readonly codeReviewersSeen = new Set<string>();
  private slowCalls = 0;
  private readonly blockedChecks = new Map<string, string[]>();
  private readonly stats: ParallelStats = { peakTasks: 0, providerWaits: 0, providerWaitMs: 0, claimWaits: 0, clashes: 0, rebased: 0, contextReused: 0, contextDropped: 0, integrationRedos: 0 };
  private readonly pendingRoutingOutcomes = new Map<string, RoutingOutcome[]>();

  constructor(options: RunOptions) {
    // Strict Manager role (manager-role.ts): the Manager is never a worker, reviewer or backup, also when an agent
    // list reaches the runner some other way (a restored run, a retry, a backup chain).
    const playbook = options.playbook;
    if (playbook?.rules.length) options.plan.tasks = options.plan.tasks.map((task) => applyPlaybook(task, playbook));
    this.o = { ...options, agents: withoutManager(options.agents) };
    this.limits = { ...DEFAULT_LIMITS, ...options.limits };
    // A panel task asks every connected AI each round: give the run room for those requests.
    const panelTasks = options.plan.tasks.filter((t) => t.panel).length;
    if (panelTasks && !options.limits?.maxCalls) this.limits.maxCalls += panelTasks * PANEL_ROUNDS * Math.max(1, options.panelTools?.length ?? 1);
    // More AIs in the pool: more tasks side by side (up to 8), unless the caller set the limit.
    const pool = options.pool?.length ?? 0;
    if (pool > 1 && !options.limits?.maxParallel) this.limits.maxParallel = Math.max(this.limits.maxParallel, Math.min(8, pool));
    this.callLimit = Math.max(0, this.limits.maxCalls - Math.max(0, Math.floor(options.spentCalls ?? 0)));
    this.gate = new ProviderGate(options.providerLimits ?? {});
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
    // Why the blocked tasks wait (a task blocked because an earlier one did not pass is retried with it), and the
    // decision points already raised: the Manager is not asked again about them after a restart.
    for (const [id, c] of Object.entries(r.causes ?? {})) if (this.status.get(id) === "blocked" && (c === "dependency" || c === "halted" || c === "own")) this.cause.set(id, c);
    for (const [id, k] of Object.entries(r.reasons ?? {})) this.reasonOf.set(id, k as TaskReason["kind"]);
    this.decisions = new DecisionLog(r.decisions ?? []);
    for (const [id, v] of Object.entries(r.versions ?? {})) this.versions.set(id, v);
    for (const k of r.followUps ?? []) this.followUpKeys.add(k);
    for (const s of r.shares ?? []) this.board.push(s as Share);
    for (const [id, keys] of Object.entries(r.asks ?? {})) this.asksOf.set(id, keys);
  }

  private persist(): void {
    if (!this.o.checkpoints) return;
    try {
      this.o.checkpoints.save({
        status: Object.fromEntries(this.status),
        outputs: Object.fromEntries([...this.outputs].map(([id, o]) => [id, { title: o.title, role: o.role, summary: o.summary, files: o.files, ...(o.brief ? { brief: o.brief } : {}) }])),
        tasks: Object.fromEntries(this.checkpoints),
        written: [...this.written.values()],
        causes: Object.fromEntries(this.cause),
        reasons: Object.fromEntries(this.reasonOf),
        decisions: this.decisions.keys(),
        versions: Object.fromEntries(this.versions),
        followUps: [...this.followUpKeys],
        shares: this.board,
        asks: Object.fromEntries(this.asksOf),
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

  // Pause: requests already running finish (their work is kept), and no new request starts until Resume or Stop. Parallel
  // tasks all wait at the same place (ask), before they take a provider slot, so a paused run holds no slot.
  private pausedNow: { wait: Promise<void>; release: () => void } | null = null;
  get paused(): boolean {
    return this.pausedNow !== null;
  }
  pause(): boolean {
    if (this.stopped || this.pausedNow) return false;
    let release = () => {};
    const wait = new Promise<void>((resolve) => { release = resolve; });
    this.pausedNow = { wait, release };
    this.o.emit({ type: "paused", paused: true });
    return true;
  }
  resume(): boolean {
    const p = this.pausedNow;
    if (!p) return false;
    this.pausedNow = null;
    p.release();
    if (!this.stopped) this.o.emit({ type: "paused", paused: false });
    return true;
  }

  stop(): void {
    this.stopped = true;
    // A paused run stops too: the waiting requests see the stop and end.
    this.resume();
    for (const handle of this.active) handle.stop();
    // Tasks waiting in line for an agent stop waiting (they see the stop and end).
    this.locks.abort();
    this.claims.abort();
    this.gate.abort();
  }

  private set(task: PlanTask, status: TaskStatus, agentId: string | null, attempt: number, note?: string, reason?: TaskReason, cause: "own" | "dependency" | "halted" = "own"): void {
    this.status.set(task.id, status);
    // Ready for dependents only while its delivered version is being reviewed; a fix, a failure or Stop ends that.
    if (status !== "reviewing") this.provisional.delete(task.id);
    this.cause.set(task.id, cause);
    if (reason && (status === "blocked" || status === "failed")) this.reasonOf.set(task.id, reason.kind);
    else this.reasonOf.delete(task.id);
    const tool = agentId && ["working", "done", "unverified"].includes(status) ? this.toolNow.get(task.id) : undefined;
    const actor = agentId ? this.team().find((member) => member.id === agentId) : undefined;
    this.o.emit({ type: "task", taskId: task.id, status, agentId, attempt, ...(actor ? { agentName: actor.name, agentRole: actor.role } : {}), ...(note ? { note } : {}), ...(reason ? { reason } : {}), ...(tool ? { tool } : {}) });
    // A decision point (orchestration.ts): only for a task's own blocker the rules cannot settle, once per fingerprint.
    // Everything else (queue, dependency, retry, backup, a changed file) is routine and never reaches the Manager.
    if (["done", "unverified", "failed", "blocked"].includes(status)) this.publishResult(task, status, note, reason);
    const decision = reason && cause === "own" && (status === "blocked" || status === "failed") ? decisionFor(task, reason, this.waitingFor(task.id), reason.kind === "agent_missing" ? teamSignature(this.team()) : "", this.triedFor(task, reason)) : null;
    if (decision) {
      if (this.decisions.raise(decision)) this.o.emit({ type: "decision", decision });
    } else this.decisions.settle(task.id);
    this.persist();
  }

  // Phase 6: the task's compact result, from what the runner saw (mission.ts buildResult). Sent to the window (the run
  // card, the Manager's compact status) and to the run's log; never the agents' full answers.
  private publishResult(task: PlanTask, status: string, note?: string, reason?: TaskReason): void {
    const out = this.outputs.get(task.id);
    const changed = ["done", "unverified"].includes(status) ? out?.files ?? [] : [];
    const result = buildResult({
      missionId: missionIdOf(this.o.runId ?? "run", task.id), taskId: task.id, version: this.versions.get(task.id) ?? 0, status,
      summary: (["done", "unverified"].includes(status) ? out?.brief?.summary ?? out?.summary : undefined) ?? reason?.title ?? note ?? status,
      changed, appChecks: this.passedChecks.get(task.id) ?? [], failedChecks: this.failedChecks.get(task.id) ?? [],
      approvedBy: this.approvedBy.get(task.id) ?? [], rejected: status === "failed" || status === "blocked" ? this.rejected.get(task.id) ?? [] : [],
      missingReviews: this.missingReviews.get(task.id) ?? [], checksRun: this.checksRun.get(task.id) ?? [], brief: out?.brief,
      blockers: reason && (status === "failed" || status === "blocked") ? [reason.title] : [], followUps: this.followUpsOf.get(task.id) ?? [],
      blockedChecks: this.blockedChecks.get(task.id) ?? [],
    });
    const sources = this.reviewBasis.get(task.id);
    const decisionVersions = Object.fromEntries(this.usedDecisions.get(task.id) ?? []);
    if (!task.open && this.o.projectId && this.o.memory && sources?.length && isVerified(result) && this.decisionsCurrent(decisionVersions)) {
      const category = assessmentOf(task).id;
      result.memory = {
        projectId: this.o.projectId, title: task.title, role: task.role, capabilities: task.requires ?? [],
        category: category === "database" ? "database" : category === "researcher" ? "finding" : "solution",
        sources, criteria: task.handoff?.acceptance.slice(0, 2).map((criterion) => criterion.slice(0, 120)) ?? [],
        decisionVersions, sharedDecisionVersions: Object.fromEntries(this.usedSharedDecisions.get(task.id) ?? []),
        ...(this.o.sharedContext?.() && this.o.runId ? { sharedTask: taskKey(this.o.runId, task) } : {}), at: new Date().toISOString(), visibility: "project",
      };
    }
    this.results.set(task.id, result);
    this.o.emit({ type: "result", result: { ...result, line: verificationLine(result.verification) } });
  }

  // What was already tried for a blocked task, for the Manager's decision (phase 6): attempts, agents, backups,
  // earlier review rounds. From the checkpoint and the runner's own records, in a few short lines.
  private triedFor(task: PlanTask, reason: TaskReason): string[] {
    const cp = this.checkpoints.get(task.id);
    const out: string[] = [];
    if (cp?.attempt) out.push(`${cp.attempt} attempt${cp.attempt === 1 ? "" : "s"}${cp.agentName ? `, last by ${cp.agentName}` : ""}`);
    for (const sw of cp?.switches ?? []) out.push(`${sw.fromName} → ${sw.toName} (${sw.reason})`);
    const notes = this.reviewNotes.get(task.id) ?? [];
    if (notes.length) out.push(`${notes.length} review round${notes.length === 1 ? "" : "s"} with findings sent to the author`);
    if (reason.kind === "agent_missing") out.push("Checked every agent in the team for the capability and permission");
    if (reason.kind === "needs_context") out.push("The app answered what the plan, earlier tasks and the project files hold");
    return out.slice(0, 5);
  }

  // Follow-up proposals of an approved task (phase 6): each checked in code (mission.ts admitFollowUp). An admitted one
  // becomes a task after its origin, and goes through assignment, the queue, reservations, the budget and review like
  // any task. Public for the tests (a delivery received twice).
  receiveFollowUps(taskId: string, proposals: FollowUpProposal[], version: number, by: string): void {
    const origin = this.o.plan.tasks.find((t) => t.id === taskId);
    if (!origin || this.stopped) return;
    for (const proposal of proposals) {
      const a = admitFollowUp({ plan: this.o.plan, origin, originStatus: this.status.get(taskId) ?? "waiting", version, current: this.versions.get(taskId) ?? 0, proposal, runId: this.o.runId ?? "run", by, seen: this.followUpKeys, created: this.followUpKeys.size });
      if (a.kind === "duplicate") { this.notices.push(`Task ${taskId}: the same follow-up was proposed again; it was added once.`); continue; }
      if (a.kind === "stale") { this.notices.push(`Task ${taskId}: a follow-up was not used. ${a.why}`); continue; }
      if (a.kind === "refused") {
        this.notices.push(`Task ${taskId}: a follow-up was not added. ${a.why}`);
        if (a.escalate) {
          const reason: TaskReason = { kind: "handoff_refused", title: `${by} proposed a follow-up outside the approved workflow: ${proposal.title} (${proposal.to}).`, detail: a.why, needs: [proposal.title] };
          const d = decisionFor(origin, reason, [], "", [`${by} finished task ${taskId}; the app checked the proposal against the approved workflow`]);
          if (d && this.decisions.raise(d)) this.o.emit({ type: "decision", decision: d });
        }
        continue;
      }
      const added = this.o.playbook ? applyPlaybook(a.task, this.o.playbook) : a.task;
      this.o.plan.tasks.push(added);
      this.followUpKeys.add(a.key);
      this.followUpsOf.set(taskId, [...(this.followUpsOf.get(taskId) ?? []), a.task.id]);
      this.o.emit({ type: "task-added", task: { id: a.task.id, title: a.task.title, role: a.task.role, deliverables: a.task.deliverables, dependsOn: a.task.dependsOn, origin: { taskId, version, by, why: a.task.origin!.why } } });
      this.set(added, "waiting", null, 0, `Follow-up proposed by ${by} after task ${taskId}.`);
      const r = this.results.get(taskId);
      if (r) { const next = { ...r, followUps: this.followUpsOf.get(taskId)! }; this.results.set(taskId, next); this.o.emit({ type: "result", result: { ...next, line: verificationLine(next.verification) } }); }
    }
  }

  // ---- Phase 6: communication between specialists, and with the person (communication.ts) ----------------------

  // What this task reads with its next request: the person's answers to the questions it asked, and what other
  // specialists shared with it. Recorded by code; nothing here starts a request.
  private addCommunication(task: PlanTask, resolved: ResolvedHandoff): void {
    const { decisions, projectId } = this.o;
    for (const key of this.asksOf.get(task.id) ?? []) {
      const q = decisions && projectId ? decisions.get(projectId, key) : undefined;
      if (q?.status === "answered") resolved.provided.push(`You asked the user: ${q.question}
The user answered: ${q.answer}`);
    }
    const text = sharesText(this.board.filter((s) => s.to.includes(task.id)));
    if (text) resolved.provided.push(text);
  }

  // The shares a task may see when it asks for a detail: those sent to it, and those about files it may read.
  private visibleShares(task: PlanTask): Share[] {
    const readable = readableFiles(this.o.plan, task);
    return this.board.filter((s) => s.to.includes(task.id) || s.files.some((f) => readable.has(f.toLowerCase())));
  }

  // Questions to the person: one per question (several agents asking the same get one card), each with its mission,
  // agent, reason, blocker and options. Shown in the Manager chat by the window, without a model call.
  private askUser(task: PlanTask, worker: TeamAgent, needs: ContextNeed[]): void {
    const { decisions, projectId, workspace } = this.o;
    if (!decisions || !projectId) return;
    const refs = (task.handoff?.references ?? []).flatMap((r) => (r.file ? [r.file] : []));
    const versions = Object.fromEntries(fileVersions(workspace, refs));
    const out: UserQuestion[] = [];
    for (const need of needs) {
      const options = need.options ?? [];
      const key = questionKey(need.ref, options);
      const r = decisions.ask({ key, projectId, runId: this.o.runId ?? "run", question: need.ref, why: need.why, blocker: `Task ${task.id} (${task.title}) cannot continue without it.`, options, route: "simple", basis: versions, asker: { taskId: task.id, missionId: missionIdOf(this.o.runId ?? "run", task.id), agentId: worker.id, agentName: worker.name } });
      // The card's key: a merged card keeps the key it was first asked with (phase 7).
      this.asksOf.set(task.id, [...new Set([...(this.asksOf.get(task.id) ?? []), r.question.key])]);
      out.push(r.question);
      // A new card, or a new asker on a pending one (the window adds the asker to the same card).
      this.o.emit({ type: "question", question: r.question, fresh: r.fresh });
    }
    this.pendingAsks.set(task.id, out);
  }

  // The person answered (TeamService.answer): the tasks that asked it and wait now are tried again, with the answer
  // in their context. Only while the run works; otherwise the service resumes them with a retry. Returns their ids.
  answered(key: string): string[] {
    const back = this.o.plan.tasks.filter((t) => (this.asksOf.get(t.id) ?? []).includes(key) && this.status.get(t.id) === "blocked" && this.reasonOf.get(t.id) === "user_input");
    if (!this.active_) return back.map((t) => t.id);
    for (const t of back) this.set(t, "waiting", null, 0, "The user answered: trying again.");
    for (const t of this.o.plan.tasks) if (this.status.get(t.id) === "blocked" && this.cause.get(t.id) === "dependency" && t.dependsOn.some((d) => back.some((b) => b.id === d))) this.set(t, "waiting", null, 0);
    const w = this.wakeUp; this.wakeUp = null; w?.();
    return back.map((t) => t.id);
  }

  // Shares of an approved task: checked (only about files it delivered or could read; only to tasks of this plan that
  // need it), recorded once, and read by the recipients with their next request. A finished recipient whose shared
  // interface changed is a decision point (phase 5): the rules do not redo finished work on their own.
  receiveShares(taskId: string, proposals: ShareProposal[], version: number, by: string): Share[] {
    const from = this.o.plan.tasks.find((t) => t.id === taskId);
    if (!from) return [];
    const readable = new Set([...readableFiles(this.o.plan, from), ...listFiles(this.o.workspace).map((f) => f.toLowerCase())]);
    const added: Share[] = [];
    for (const p of proposals) {
      const a = admitShare(this.o.plan, from, p, readable, version, by);
      if ("refused" in a) { this.notices.push(`Task ${taskId}: a share was not passed on. ${a.refused}`); continue; }
      if (this.board.some((s) => s.key === a.share.key)) continue;
      this.board.push(a.share);
      added.push(a.share);
      this.o.emit({ type: "share", share: a.share });
      if (!INTERFACE_TOPICS.includes(a.share.topic)) continue;
      for (const id of a.share.to) {
        const t = this.o.plan.tasks.find((x) => x.id === id);
        if (!t || !["done", "unverified"].includes(this.status.get(id) ?? "")) continue;
        // Routine when the rules cover it: while the run works, a finished task is redone once on the changed interface
        // (like a file changed under it, phase 5), within the request budget and through review again. Otherwise, or a
        // second time, it is a decision.
        if (this.active_ && !this.interfaceRedone.has(id) && !this.outOfBudget()) {
          this.interfaceRedone.add(id);
          this.carry.set(id, { problems: [`${by} changed ${a.share.title} (${a.share.topic}) after this task finished: ${a.share.content.replace(/[.\s]+$/, "")}. Update your files to it.`], files: [] });
          this.set(t, "waiting", null, 0, `${a.share.title} changed: redoing on the new version.`);
          continue;
        }
        const reason: TaskReason = { kind: "interface_changed", title: `${by} changed ${a.share.title} (${a.share.topic}) after task ${id} finished.`, detail: a.share.content.slice(0, 400), needs: [a.share.title] };
        const d = decisionFor(t, reason, this.waitingFor(id), "", [`Task ${id} finished on the earlier version; task ${taskId} shared the change`]);
        if (d && this.decisions.raise(d)) this.o.emit({ type: "decision", decision: d });
      }
    }
    if (added.length) this.persist();
    return added;
  }

  // The tasks that wait for this one, directly or through others.
  private waitingFor(taskId: string): string[] {
    const out = new Set<string>();
    let grew = true;
    while (grew) {
      grew = false;
      for (const t of this.o.plan.tasks) if (!out.has(t.id) && t.dependsOn.some((d) => d === taskId || out.has(d))) { out.add(t.id); grew = true; }
    }
    return [...out];
  }

  // The team changed (the window sent it, phase 3): wake the scheduler so queued tasks are checked against it, and a
  // task blocked because no agent could do it, or none could work, is tried again when one can now. Repeated or
  // identical updates do nothing. No model is asked, and nothing starts when the run is not working.
  agentsChanged(): boolean {
    const sig = teamSignature(this.team());
    if (sig === this.lastTeam) return false;
    this.lastTeam = sig;
    if (!this.active_) return false;
    this.teamDirty = true;
    const w = this.wakeUp; this.wakeUp = null; w?.();
    return true;
  }

  // Re-opens the tasks a team change can help (see agentsChanged): only when a qualified agent can work now, together
  // with the tasks that were blocked waiting for them. Others keep their blocker (and their decision point).
  private reopenForTeam(): void {
    this.teamDirty = false;
    const back = new Set<string>();
    for (const t of this.o.plan.tasks) {
      if (this.status.get(t.id) !== "blocked" || this.cause.get(t.id) !== "own") continue;
      const kind = this.reasonOf.get(t.id);
      if (kind !== "agent_missing" && kind !== "signed_out") continue;
      const workers = this.candidates(t);
      if (!workers.some((a) => a.ready !== false && !this.exhausted.has(a.tool))) continue;
      back.add(t.id);
    }
    if (!back.size) return;
    // The tasks blocked waiting for those, directly or through others.
    let grew = true;
    while (grew) {
      grew = false;
      for (const t of this.o.plan.tasks) if (!back.has(t.id) && this.status.get(t.id) === "blocked" && this.cause.get(t.id) === "dependency" && t.dependsOn.some((d) => back.has(d))) { back.add(t.id); grew = true; }
    }
    for (const t of this.o.plan.tasks) if (back.has(t.id)) this.set(t, "waiting", null, 0, "The team changed: trying again.");
  }

  // The chain's budget: its requests (callLimit) and, through Orqestra AI, its cost (options.budget).
  private outOfBudget(): boolean {
    const b = this.o.budget;
    return this.calls >= this.callLimit || Boolean(b && b.spentMicros + this.micros >= b.maxMicros);
  }

  private budgetMessage(): string {
    const b = this.o.budget;
    if (this.calls < this.callLimit && b) return `The cost budget of $${(b.maxMicros / 1_000_000).toFixed(2)} for this piece of work is used up ($${((b.spentMicros + this.micros) / 1_000_000).toFixed(2)} spent, including earlier rounds, re-plans and reviews).`;
    return `The limit of ${this.limits.maxCalls} agent requests for this run is reached.`;
  }

  // One request to one agent. Returns the full text, or throws with a message for the next attempt.
  // Every request is recorded once in the usage ledger (Stage 3), also when it fails or is stopped:
  // only the final event of a reply counts, so streamed updates never add up twice.
  private async ask(agent: TeamAgent, prompt: string | PromptParts, meta: { taskId: string; kind: CallKind; attempt: number; model?: string | undefined; sections?: Record<string, number> | undefined; queueMs?: number }): Promise<string> {
    if (this.stopped) throw new Stopped();
    while (this.pausedNow && !this.stopped) await this.pausedNow.wait;
    if (this.stopped) throw new Stopped();
    if (this.outOfBudget()) throw new Error(this.budgetMessage());
    // Phase 7: the provider's limit of requests at once (execution.ts ProviderGate); the request waits for a place.
    // Free: taken at once, so the AI pool's load is counted before anything is awaited (a task starting right after
    // sees this AI as busy).
    let queueMs = 0;
    if (!this.gate.tryAcquire(agent.tool)) {
      const waited = await this.gate.acquire(agent.tool);
      queueMs = waited;
      this.stats.providerWaits += 1;
      this.stats.providerWaitMs += waited;
      if (this.stopped) { this.gate.release(agent.tool); throw new Stopped(); }
      if (this.outOfBudget()) { this.gate.release(agent.tool); throw new Error(this.budgetMessage()); }
    }
    try {
      return await this.askNow(agent, prompt, { ...meta, queueMs });
    } finally {
      this.gate.release(agent.tool);
    }
  }

  private async askNow(agent: TeamAgent, input: string | PromptParts, meta: { taskId: string; kind: CallKind; attempt: number; model?: string | undefined; sections?: Record<string, number> | undefined; queueMs?: number }): Promise<string> {
    // The fixed part first, so the provider's prompt cache can reuse it (prompts.ts PromptParts).
    const stable = typeof input === "string" ? "" : input.stable;
    let prompt = typeof input === "string" ? input : input.text;
    // The task's model when the Manager chose one and this agent's tool offers it; else the agent's own.
    const managerChose = Boolean(meta.model && agent.models?.includes(meta.model));
    let model = managerChose ? meta.model! : agent.model;
    let effort = agent.effort;
    // Routing fills in where the agent runs on its AI's default model (a model set by the person always wins).
    const planTask = this.o.plan.tasks.find((t) => t.id === meta.taskId);
    const task = this.o.routing && !managerChose && (!agent.model || agent.model === "default" || agent.model === "auto") ? planTask : undefined;
    if (task && this.o.routing) {
      const offered = this.o.toolModels?.[agent.tool] ?? [];
      const retryLevel = Math.max(0, meta.attempt - 1);
      const need = routingNeed(this.o.routing, task, meta.kind, retryLevel);
      const routeSignals: RoutingTask = { surface: "team", text: [task.title, task.goal, ...task.deliverables, ...(task.handoff?.acceptance ?? []), task.handoff?.verify].filter(Boolean).join("\n"), role: task.role, deliverables: task.deliverables.length, dependencies: task.dependsOn.length, acceptanceChecks: task.handoff?.acceptance.length ?? 0, review: meta.kind === "review", discovery: Boolean(task.discovery), panel: Boolean(task.panel), retryLevel };
      const routed = routeModel(need, offered, this.o.router, this.o.routing === "automatic" ? routeSignals : undefined, agent.tool);
      if (routed.model) {
        model = routed.model;
        const efforts = offered.find((m) => m.id === routed.model)?.efforts ?? [];
        effort = routed.effort ?? (effort && efforts.includes(effort) ? effort : null);
      } else if (routed.effort && !effort) effort = routed.effort;
    }
    if (this.o.playbook && planTask && !planTask.open && (meta.kind === "worker" || meta.kind === "review")) {
      if (this.o.sharedContext?.()?.resources.some(({ document }) => document && document.kind !== "playbook" && document.kind !== "proposal")) {
        await this.o.refreshSharedContext?.();
        if (this.stopped) throw new Stopped();
      }
      const current = this.team().find((member) => member.id === agent.id);
      const panelSeat = meta.kind === "review" && planTask.panel && agent.id === "panel-" + agent.tool &&
        this.o.panelTools?.includes(agent.tool as ProviderId) && !this.o.agents.some(({ id }) => id === agent.id);
      if (!current && !panelSeat) throw new Error("The agent is no longer in this project's team.");
      if (meta.kind === "worker" && (!current || !qualifies(current, needsOf(planTask)))) throw new Error("The agent no longer meets this task's requirements.");
      if (meta.kind === "review" && current && this.o.virtualResources && !this.mayReadWorkspace(current)) {
        throw new Error("The reviewer no longer has read permission for the workspace files.");
      }
      const extra = current ? this.orchestrationPrompt(planTask, current, meta.kind === "review")
        : "Assessment " + specialistProtocol(planTask, this.o.playbook, agent, true).assessment;
      if (extra) {
        prompt += "\n\n" + extra;
        meta.sections = { ...meta.sections, orchestration: extra.length + 2 };
      }
    }
    const adapter = adapterOf(this.o.adapters, agent.tool);
    // An adapter that takes the fixed part apart (Claude Code: its cached system prompt) gets it so; any other gets the
    // whole prompt as one text with the fixed part first.
    const apart = Boolean(stable && adapter.takesStable);
    const session = this.sessionFor(agent, meta.kind, adapter, stable, prompt.length);
    const handle = adapter.chat({ provider: agent.tool, model, effort, history: [], text: apart ? prompt : joinPrompt({ stable, text: prompt }), ...(apart ? { stable } : {}), ...(session ? { session: { id: session.id, resume: session.resume } } : {}), cwd: this.o.cwd, raw: true });
    this.calls += 1;
    const seq = this.ledger.open();
    this.active.add(handle);
    let last: ChatEvent | null = null;
    let text = "";
    let sentAt = 0;
    const startedAt = Date.now();
    const output = (done: boolean, failed?: string) => this.o.emit({ type: "output", taskId: meta.taskId, agentId: agent.id, tool: agent.tool, model: model ?? null, effort: effort ?? null, kind: meta.kind === "review" ? "review" : "work", attempt: meta.attempt, done,
      text: done ? text.slice(0, OUTPUT_CHARS) : text.slice(-OUTPUT_CHARS), ...(failed ? { failed: failed.slice(0, 500) } : {}) });
    // At once, so the window shows the agent as thinking from the moment it got the task.
    output(false);
    // Counted at once (before anything is awaited), so a task starting right after sees this AI as busy.
    this.load.set(agent.tool, (this.load.get(agent.tool) ?? 0) + 1);
    this.used.set(agent.tool, (this.used.get(agent.tool) ?? 0) + 1);
    // Phase 7.1: provider timing. A request with no output after slowMs is reported once as slow (still working when
    // the provider started the reply); the adapter's own time limit still decides when it is stuck. Nothing is retried.
    const sentAtMs = Date.now();
    let firstOutputMs: number | null = null;
    let began = false;
    const slowTimer = setTimeout(() => {
      if (firstOutputMs !== null || this.stopped) return;
      this.slowCalls += 1;
      this.o.emit({ type: "slow", taskId: meta.taskId, agentId: agent.id, agentName: agent.name, tool: agent.tool, model, kind: meta.kind === "review" ? "review" : "work", afterMs: Date.now() - sentAtMs, started: began });
    }, this.o.slowMs ?? SLOW_FIRST_OUTPUT_MS);
    try {
      for await (const event of handle.events) {
        last = event;
        if (event.type === "started") began = true;
        if (event.type === "delta") {
          if (firstOutputMs === null) firstOutputMs = Date.now() - sentAtMs;
          text += event.text;
          if (Date.now() - sentAt >= OUTPUT_EVERY_MS) { sentAt = Date.now(); output(false); }
        }
      }
    } finally {
      clearTimeout(slowTimer);
      if (session) this.sessionDone(session.key, last?.type === "completed", prompt.length + (last?.type === "completed" ? last.text.length : 0));
      this.load.set(agent.tool, Math.max(0, (this.load.get(agent.tool) ?? 1) - 1));
      this.active.delete(handle);
      const usage: Usage | null = last?.type === "completed" ? last.usage : null;
      const outcome = last?.type === "completed" ? "completed" : last?.type === "cancelled" || this.stopped ? "cancelled" : "failed";
      const { sections, model: _asked, queueMs, ...rest } = meta;
      void _asked;
      const timing = { queueMs: queueMs ?? 0, firstOutputMs: firstOutputMs ?? (last?.type === "completed" ? Date.now() - sentAtMs : null), durationMs: Date.now() - sentAtMs };
      const entry = this.ledger.record(seq, { ...rest, agentId: agent.id, agentName: agent.name, role: agent.role, tool: agent.tool, model, effort: effort ?? null, outcome, promptChars: prompt.length + (stable ? stable.length + 2 : 0), ...(sections ? { sections } : {}), timing }, usage);
      if (entry) this.o.emit({ type: "usage", entry });
      if (usage?.chargedMicros && usage.chargedMicros > 0) this.micros += usage.chargedMicros;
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
  private mayReadWorkspace(agent: TeamAgent): boolean {
    const current = this.team().find((member) => member.id === agent.id);
    return Boolean(current && permissionsOf(current).includes("read"));
  }

  private team(): TeamAgent[] {
    return withoutManager(this.o.agentsNow?.() ?? this.o.agents);
  }

  // Who may do a task, in the order they are chosen (assignment.ts): qualified by capability and permission, the
  // agent the person or the Manager named first, the usage-spread rule kept (balanceWorkers).
  private roleIndex(): RoleIndex<TeamAgent> {
    return new RoleIndex(this.team(), {
      projectId: this.o.projectId ?? null,
      assignment: (id) => this.locks.owner(id)?.replace(/:review$/, "") ?? null,
      unavailable: (agent) => this.exhausted.has(agent.tool as ToolId) ||
        (agent.ready === false && this.team().some((member) => member.id === agent.id && member.backupMode === "auto")),
    });
  }

  private candidates(task: PlanTask): TeamAgent[] {
    const list = this.roleIndex().candidates(task, needsOf(task), (agent) => this.matchesTaskCapabilities(task, agent));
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
    if (!workers.length) return { missing: missingText(this.team(), needsOf(task)) ||
      "No qualified agent has the skills or tools required by this task.", unavailable: false };
    const able = workers.filter((a) => a.ready !== false && !this.exhausted.has(a.tool));
    if (!able.length) return { missing: `${workers.map((a) => a.name).join(", ")} can do this work but cannot work now (signed out, or out of usage). Sign one in, wait for its limit to reset, or add an agent.`, unavailable: true };
    // Step 4, solo mode: the one builder takes every task it qualifies for.
    if (this.mode?.mode === "solo") {
      const solo = this.soloAgent ? able.find((a) => a.id === this.soloAgent) : undefined;
      if (solo) {
        if (!this.locks.claim(solo.id, task.id)) return { queued: `Queued: waiting for ${solo.name}, the run's one builder.` };
        this.holder.set(task.id, solo.id);
        this.holderOf.set(task.id, solo.id);
        return { agent: solo, workers: [solo, ...workers.filter((a) => a !== solo)] };
      }
    }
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
    this.holderOf.set(task.id, free.id);
    if (this.mode?.mode === "solo" && !this.soloAgent) this.soloAgent = free.id;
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
    // One start per task at a time (phase 5): a second start of a task that is already running (a repeated event, two
    // assignments at once) is counted and dropped, never run.
    if (this.inTask.has(task.id)) { this.duplicateStarts += 1; return; }
    this.inTask.add(task.id);
    this.startsOf.set(task.id, (this.startsOf.get(task.id) ?? 0) + 1);
    try {
      await this.runTaskOnce(task, assigned);
    } finally {
      this.inTask.delete(task.id);
    }
  }

  private async runTaskOnce(task: PlanTask, assigned: { agent: TeamAgent; workers: TeamAgent[] }): Promise<void> {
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
    const handoffBudget = budget;
    // The handoff, with its references resolved now that the tasks before it have finished. A
    // reference that cannot be resolved stops the task here: no agent is asked without it.
    // A discovery task may get files from the code graph as references first (no model call).
    await this.useGraph(task, workers[0]);
    let resolved = resolveHandoff(plan, task, workspace, this.outputs, budget, this.o.virtualResources, this.mayReadWorkspace(assigned.agent));
    this.addGraphSource(task, resolved);
    this.addResearchedFiles(task, resolved);
    this.addCommunication(task, resolved);
    // Phase 7: the files this task asked for in an earlier start (a retry, a resume after an answer, a redo), reused
    // while they are unchanged and the agent's access is the same; and the versions of what it builds on.
    this.reuseContext(task, assigned.agent, resolved);
    this.noteReads(task, resolved);
    if (resolved.problems.length) {
      this.set(task, "blocked", null, 0, `Missing context: ${resolved.problems.join(" ")}`, { kind: "needs_context", title: "This task is missing context it needs before an agent can start.", detail: resolved.problems.join(" "), needs: resolved.problems, role: task.role });
      return;
    }
    // Phase 5: the files this task writes must be confirmed for this run (the team's reservation and the task's shared
    // claim) before an agent is asked, so no request is spent on work that could not be written. The same check runs
    // again right before writing. Solo projects have no guard.
    const writes = task.open ? [] : [...task.deliverables, ...(task.extra ?? [])];
    if (this.o.writeGuard && writes.length) {
      try {
        await this.o.writeGuard.authorize(writes, task.id);
      } catch (error) {
        if (error instanceof Stopped) throw error;
        const conflicts = ((error as { conflicts?: ReservationConflict[] }).conflicts ?? []);
        this.notices.push(`${task.title}: ${(error as Error).message}`);
        this.set(task, "blocked", null, 0, (error as Error).message, {
          kind: "reservation", title: conflicts.length ? `${conflicts.map((c) => c.name).join(", ")} reserved files this task writes, so it did not start.` : "Your team's reservation for these files could not be confirmed, so the task did not start.",
          detail: (error as Error).message, conflicts,
        });
        return;
      }
      if (this.stopped) throw new Stopped();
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
    // Files an earlier answer delivered whole and correct while others were missing (an answer cut off at the model's
    // output limit, seen with three web files in the Commercial padel test): kept, so the retry only adds what is missing.
    const partial = new Map<string, { path: string; content: string }>();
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
    if (!this.seen.has(task.id)) {
      const targets = task.open ? existing : [...task.deliverables, ...(task.extra ?? [])];
      const verified = new Map(resolved.attachments.flatMap((attachment) => attachment.version
        ? [[attachment.path, attachment.version] as const] : []));
      const versions = fileVersions(workspace, targets.filter((file) => !verified.has(file)));
      for (const file of targets) {
        const version = verified.get(file);
        if (version) versions.set(file.toLowerCase(), version);
      }
      this.seen.set(task.id, versions);
    }
    // The AI of the last attempt: a retry goes to another AI when the pool has one, for a fresh look.
    let lastTool: string | null = null;
    let rebasedNote: string | null;
    let concurrencyRetries = 0;
    let continuations = 0;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      rebasedNote = null;
      // A retry goes to the next agent with the same role, if there is one (escalation by priority).
      // A retry goes to the next qualified agent when it is free (escalation by priority); otherwise the same agent
      // continues. The agent is held while it works, so no other task uses it at the same time (phase 3).
      const rotated = pinned ?? workers[(attempt - 1) % workers.length]!;
      let next = pinned || attempt === 1 || !this.locks.busy(rotated.id) || this.locks.holds(rotated.id, task.id) ? rotated : agents.find((a) => a.id === (this.holder.get(task.id) ?? primary.id)) ?? primary;
      // Before every attempt (phase 5): the run still works, the budget covers a request, and the agent is still in the
      // team as it is now with the capability and permission the task needs. One that lost them is replaced by another
      // qualified agent; with none, only this task (and the ones waiting for it) is blocked.
      if (attempt > 1 || pinned) {
        const now = this.team();
        const fit = (a: TeamAgent) => { const cur = now.find((x) => x.id === a.id); return cur && cur.ready !== false && qualifies(cur, needsOf(task)) && this.matchesTaskCapabilities(task, cur) ? cur : null; };
        const replacement = fit(next) ?? workers.map(fit).find((a): a is TeamAgent => Boolean(a)) ?? null;
        const check = mayAttempt({ attempt, maxAttempts, callsLeft: this.outOfBudget() ? 0 : this.callLimit - this.calls, stopped: this.stopped, qualified: Boolean(replacement) });
        if (!check.ok && check.why === "stopped") throw new Stopped();
        if (!check.ok && check.why === "budget") throw new Error(this.budgetMessage());
        if (!check.ok && check.why === "permission") {
          const missing = missingText(now, needsOf(task)) || "A required skill or tool is unavailable to the qualified agents.";
          this.carry.set(task.id, { problems, files: current });
          this.set(task, "blocked", null, attempt, missing, { kind: "agent_missing", title: `No agent in the team may do this task now. ${missing}`, detail: missing, role: task.role });
          return;
        }
        next = replacement!;
      }
      const held = await this.hold(task, next, attempt);
      const worker: TeamAgent = task.handoff?.tools?.length ? held : this.seat(held, attempt > 1 && lastTool ? [lastTool] : [], task, attempt);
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
      this.attemptsStarted += 1;
      this.set(task, "working", worker.id, attempt, problems.length ? `Fixing: ${problems[0]}` : undefined);
      let text: string;
      try {
        if (attempt > 1) this.ledger.retries += 1;
        // Phase 6: only what this mission needs beyond its handoff (nothing for a plain mission; see missionHeader).
        const extra = [missionHeader(missionOf(plan, task, this.o.runId ?? "run"), resolved.earlier.length > 0 || resolved.provided.length > 0), followUpFormat(task, plan, this.team()), shareFormat(plan, task), this.checksHint()].filter(Boolean).join("\n");
        const workSkills = this.skills(task, worker, "work");
        const sent = problems.length || resumeNote ? current : [];
        const workerContext = this.indexHandoff(worker, resolved, workSkills);
        const indexed = [this.resourceHint(task, worker, workerContext),
          this.capabilityHint(task, worker, workSkills.length > 0),
        ].filter(Boolean).join("\n");
        const workParts = workerPromptParts(plan, task, worker, { ...workerContext, shared: this.sharedDocs() }, problems, sent, { context: openContext, files: existing }, workSkills);
        const base = withComputer(workParts.text, this.o.computer?.describe(worker.agentKey));
        const prompt = extra ? `${base}\n\n${extra}` : base;
        const full = resumeNote ? `${prompt}\n\n${resumeNote}` : prompt;
        const fixed = workParts.stable ? workParts.stable.length + 2 : 0;
        if ((resolved.virtualReads || resolved.attachments.some((a) => a.version)) && !this.mayReadWorkspace(worker)) {
          throw new Error("The agent no longer has read permission for the workspace files.");
        }
        text = await this.ask(worker, { stable: workParts.stable, text: indexed ? `${full}\n\n${indexed}` : full }, { taskId: task.id, kind: "worker", attempt, model: task.model, sections: workSections(fixed + full.length + (indexed ? indexed.length + 2 : 0), plan, task, workerContext, { skills: workSkills, problems, current: sent, open: openContext, resume: resumeNote, extra }) });
      } catch (error) {
        if (error instanceof Stopped) throw error;
        // Phase 7: the provider refused the request for having too many at once. One fewer at once with that provider
        // for the rest of the run, and the same attempt again (twice at most per task); not a failed attempt.
        if (error instanceof ProviderFailure && error.reason === "provider_error" && CONCURRENCY_ERROR.test(error.message) && concurrencyRetries < 2) {
          concurrencyRetries += 1;
          const n = this.gate.lower(worker.tool);
          this.notices.push(`${toolLabel(worker)} refused a request for having too many at once; this run now sends it at most ${n} at a time.`);
          attempt -= 1;
          continue;
        }
        // What the failure may lead to is decided in code (orchestration.ts failureAction).
        const action = failureAction(error instanceof ProviderFailure ? error : { message: (error as Error).message }, this.stopped);
        if (action === "stop") throw error;
        // The provider's usage limit: a configured backup continues from the checkpoint. Whatever the
        // agent wrote before it stopped is unfinished and is not used.
        if (error instanceof ProviderFailure && action === "switch") {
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
        if (action === "next-agent" && isStuck(error)) {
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
        if (blocker === WAIT_FOR_OWNER) {
          // Not a failed attempt: the task waits for the task that writes what it asked for, then starts again.
          this.set(task, "waiting", null, attempt - 1, this.waitNote.get(task.id));
          return;
        }
        if (blocker === USER_INPUT) {
          // Phase 6: a question for the person, shown in the Manager chat without a model call. Only this task (and the
          // ones waiting for it) waits; its answer reaches it by code.
          const qs = this.pendingAsks.get(task.id) ?? [];
          this.pendingAsks.delete(task.id);
          this.set(task, "blocked", worker.id, attempt, `Waiting for your answer: ${qs.map((q) => q.question).join(" ")}`, { kind: "user_input", title: `${worker.name} asks you: ${qs.map((q) => q.question).join(" ")}`, detail: qs.map((q) => `${q.question}${q.why ? ` (${q.why})` : ""}`).join(" "), needs: qs.map((q) => q.question), agentId: worker.id, agentName: worker.name, role: task.role });
          return;
        }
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
      const delivered = [...whole, ...patched.files];
      const files = task.open ? delivered : [...delivered, ...[...partial.entries()].filter(([key]) => !delivered.some((f) => f.path.replace(/\\/g, "/").toLowerCase() === key)).map(([, f]) => f)];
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
        const keptBefore = partial.size;
        const kept = task.open || !delivery.length ? [] : keepWholeFiles(task, files, partial);
        if (kept.length) problems.push(`Received and kept: ${kept.join(", ")}. Deliver only the missing files now, each whole; do not send the kept files again.`);
        // An answer that delivered new whole files and only left others out (cut off at the output limit, or split on
        // purpose) is a part of the delivery, not a failed attempt: the same agent continues, at most once per file.
        if (partial.size > keptBefore && delivery.every((p) => / is missing\.$/.test(p)) && continuations < task.deliverables.length && !this.outOfBudget() && !this.stopped) {
          continuations += 1;
          this.finishWorkerRouting(task.id, attempt, null);
          this.checkpoint(task, { findings: problems, agentId: worker.id, agentName: worker.name, attempt });
          if (outgoing.length) current = outgoing;
          attempt -= 1;
          continue;
        }
        this.failedChecks.set(task.id, problems.map((p) => `The app's delivery check: ${p}`));
        lastReason = { kind: "review_rejected", title: "The delivered files did not pass the app's checks.", detail: problems.join(" "), findings: problems, reviewer: "The app's checks", agentId: worker.id, agentName: worker.name };
        if (outgoing.length) current = outgoing;
        this.checkpoint(task, { findings: problems, agentId: worker.id, agentName: worker.name, attempt });
        continue;
      }
      // What the files were before this answer, so the reviewer can read the change.
      const previous = new Map(readFiles(workspace, outgoing.map((f) => f.path), Number.MAX_SAFE_INTEGER).map((f) => [f.path.toLowerCase(), f.content]));
      // A re-check after a dependency changed that found nothing to change: the files are exactly the reviewed ones, so
      // the task keeps the status it had, without another review.
      const recheckOf = this.rechecking.get(task.id);
      this.rechecking.delete(task.id);
      if (recheckOf && outgoing.length && outgoing.every((f) => previous.get(f.path.toLowerCase()) === f.content)) {
        this.finishWorkerRouting(task.id, attempt, true);
        this.set(task, recheckOf, worker.id, attempt, "Re-checked after a task it builds on changed: nothing to change.");
        return;
      }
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
      // Phase 7: a file this task was given while it ran (approved research named it) that another running task holds:
      // wait for that task to finish first, then the version check below sees its change.
      const unclaimed = outgoing.map((f) => f.path).filter((p) => this.claims.holder(p) !== task.id);
      if (unclaimed.length) {
        const holders = [...new Set(unclaimed.map((p) => this.claims.holder(p)).filter(Boolean))];
        if (holders.length) { this.stats.claimWaits += 1; this.notices.push(`${task.title}: waited for task ${holders.join(", ")} to finish ${unclaimed.join(", ")} before writing.`); }
        await this.claims.whenFree(task.id, unclaimed);
        if (this.stopped) throw new Stopped();
      }
      // Right before publishing: every file must still be the version the agent saw. A file that changed
      // meanwhile is not overwritten; the task stops so it can be redone on the newer version.
      const seen = this.seen.get(task.id)!;
      const reads = this.readSeen.get(task.id) ?? new Map<string, string | null>();
      const targets = new Set(outgoing.map(({ path }) => path));
      const now = fileVersions(workspace, [...targets]);
      const cachedReads = fileVersions(workspace, [...reads.keys()].filter((file) => !targets.has(file)));
      let changed = outgoing.map((f) => f.path).filter((p) => seen.has(p.toLowerCase()) && seen.get(p.toLowerCase()) !== now.get(p.toLowerCase()));
      // Phase 7: a file this task builds on (a reference, an import) that changed while it worked: its answer may rest on
      // the old version (a functional dependency between different files), so it is redone like a changed own file.
      const changedReads = [...reads].filter(([p, v]) => (targets.has(p) ? now : cachedReads).get(p.toLowerCase()) !== v).map(([p]) => p);
      // Phase 7: changes given as edit blocks are applied again to the newer version; when every one still applies, the
      // two changes are compatible and are integrated here, in code. Otherwise the specialist redoes it (below).
      if (changed.length && !changedReads.length) {
        const bodies = new Map(edits.map((e) => [e.path.replace(/\\/g, "/").toLowerCase(), e.body]));
        const rebased = changed.map((p) => {
          const body = bodies.get(p.toLowerCase());
          const base = body === undefined ? null : readFiles(workspace, [p], Number.MAX_SAFE_INTEGER)[0]?.content ?? null;
          const r = body === undefined || base === null ? null : applyEdits(p, base, body);
          return r && "content" in r ? { path: p, base: base!, content: r.content } : null;
        });
        if (rebased.every(Boolean)) {
          for (const r of rebased as { path: string; base: string; content: string }[]) {
            const f = outgoing.find((o) => o.path === r.path)!;
            f.content = r.content;
            previous.set(r.path.toLowerCase(), r.base);
            seen.set(r.path.toLowerCase(), now.get(r.path.toLowerCase()) ?? null);
          }
          const by = [...new Set(changed.map((p) => this.writerOf.get(p.toLowerCase())).filter(Boolean))];
          this.stats.rebased += 1;
          this.notices.push(`${task.title}: ${changed.join(", ")} changed meanwhile${by.length ? ` (task ${by.join(", ")})` : ""}; the edits still applied, so they were integrated on the newer version.`);
          rebasedNote = `Integrated on the newer version of ${changed.join(", ")}${by.length ? ` (changed by task ${by.join(", ")})` : ""}: every edit still applied`;
          changed = [];
        }
      }
      if (changedReads.length && !changed.length) changed = changedReads;
      if (changed.length) {
        this.finishWorkerRouting(task.id, attempt, null);
        // Routine (phase 5): the task is redone on the current files as its next attempt, with the handoff read again;
        // the answer based on the old version is not used. Only when no attempt is left does it wait for the person.
        this.seen.set(task.id, fileVersions(workspace, task.open ? listFiles(workspace) : [...task.deliverables, ...(task.extra ?? [])]));
        const message = `${changed.join(", ")} changed after ${worker.name} read ${changed.length === 1 ? "it" : "them"} (another agent, a teammate's sync or an editor), so this answer was not written over the newer version.`;
        this.notices.push(`${task.title}: ${message}`);
        lastReason = { kind: "stale_version", title: `${changed.join(", ")} changed while the agent worked, so nothing was written.`, detail: message, agentId: worker.id, agentName: worker.name };
        if (attempt < maxAttempts) {
          resolved = resolveHandoff(plan, task, workspace, this.outputs, handoffBudget, this.o.virtualResources, this.mayReadWorkspace(worker));
          this.addGraphSource(task, resolved);
          this.addResearchedFiles(task, resolved);
          this.addCommunication(task, resolved);
          this.noteReads(task, resolved);
          // The re-read handoff no longer holds earlier answers: the agent may ask again (and gets the current version).
          asked.clear();
          problems = [`${message} Redo the task on the current version of ${changed.join(", ")}.`];
          current = [];
          continue;
        }
        this.set(task, "blocked", worker.id, attempt, `${message} Retry to redo the task on the current files.`, lastReason);
        return;
      }
      if (!this.matchesTaskCapabilities(task, worker)) {
        this.set(task, "blocked", worker.id, attempt, "A required skill or tool is no longer available for this task.");
        return;
      }
      this.o.snapshot?.before(outgoing.map((f) => f.path));
      const saved = writeFiles(workspace, outgoing);
      this.versions.set(task.id, (this.versions.get(task.id) ?? 0) + 1);
      this.failedChecks.delete(task.id);
      const approvedText = text;
      for (const [p, v] of fileVersions(workspace, outgoing.map((f) => f.path))) seen.set(p, v);
      current = outgoing;
      const changes = outgoing.map((f) => {
        const before = previous.get(f.path.toLowerCase());
        return { path: f.path, content: f.content, diff: before === undefined ? null : unifiedDiff(f.path, before, f.content), isNew: before === undefined };
      });
      for (const f of saved) {
        this.written.set(f.path.toLowerCase(), f);
        this.writerOf.set(f.path.toLowerCase(), task.id);
        this.testsDirty = true;
        if (isCode(f.path)) { this.codeWriters.set(f.path.toLowerCase(), task.id); this.integrationDirty = true; }
      }
      this.o.emit({ type: "files", taskId: task.id, files: saved });
      // Step 1: the author's own check before review. With the project's checks available (Docker, or local checks the
      // project turned on), the app runs the type check (and the tests, when this task writes tests) on what was just
      // delivered; errors in this task's own files go back to it as its next attempt, before any reviewer reads it.
      const own = await this.selfCheck(task, saved.map((f) => f.path));
      if (own.failed.length && (this.selfFixes.get(task.id) ?? 0) < MAX_SELF_FIXES && attempt < maxAttempts && !this.outOfBudget()) {
        this.selfFixes.set(task.id, (this.selfFixes.get(task.id) ?? 0) + 1);
        this.finishWorkerRouting(task.id, attempt, null);
        problems = [`The project's checks fail on your files (run by the app on what you delivered):\n${own.failed.join("\n\n")}`, "Fix your files so these checks pass; keep the rest as it is."];
        this.set(task, "working", worker.id, attempt, `Fixing before review: ${own.notes.join(", ")}`);
        continue;
      }
      this.o.computer?.delivered(task.id, worker.agentKey, worker.name, saved.map((f) => f.path));
      const observed = [`Delivered ${saved.map((f) => f.path).join(", ")}: the expected files, none empty, no others.`];
      const brief = completeBrief(parseBrief(text, task.id, plan.tasks.map((t) => t.id)), task.id, summary, saved.map((f) => f.path), observed);
      this.outputs.set(task.id, { title: task.title, role: task.role, summary: brief.summary, files: saved.map((f) => f.path), brief });
      // Dependents that finished on the version this one replaces check their work against it (a fixed review).
      this.markStaleDependents(task, saved.map((f) => f.path), problems);
      // Review matched to risk (fix 5): how many reviewers this version needs, from its files, the plan and earlier
      // rejections. A direct request and a panel task keep their reviews.
      const lastReviewed = this.reviewedFiles.get(task.id);
      const followUp = this.followUpRedo.has(task.id);
      this.followUpRedo.delete(task.id);
      const rejectedBefore = (this.rejectedBy.get(task.id)?.length ?? 0) > 0 || (this.reviewNotes.get(task.id)?.length ?? 0) > 0;
      const risk = task.open || task.panel || !this.o.reviewByRisk ? null : reviewLevel({ files: outgoing, planned: task.review ?? [], rejectedBefore, ...(lastReviewed ? { previous: lastReviewed } : {}), followUp });
      if (risk?.level === 0) {
        this.finishWorkerRouting(task.id, attempt, true);
        this.keepBrief(task, brief);
        this.checkpoint(task, { step: "reviewed", agentId: worker.id, agentName: worker.name, attempt, files: saved.map((f) => f.path), summary: brief.summary, completed: [...(this.checkpoints.get(task.id)?.completed ?? []), `Delivered ${saved.map((f) => f.path).join(", ")}; no review needed (${risk.why}).`], pending: [], findings: [] });
        this.passedChecks.set(task.id, [`Delivery check: ${saved.map((f) => f.path).join(", ")} delivered, none empty`, ...(outgoing.some((f) => /\.(json|c?js)$/i.test(f.path)) ? ["Syntax check of the JSON and JavaScript files (compiled, not run)"] : [])]);
        this.set(task, "done", worker.id, attempt, `No review needed: ${risk.why}. The app's delivery check passed.`);
        const shares = parseShares(text);
        if (shares.length) this.receiveShares(task.id, shares, this.versions.get(task.id) ?? 0, worker.name);
        const proposals = parseFollowUps(text);
        if (proposals.length) this.receiveFollowUps(task.id, proposals, this.versions.get(task.id) ?? 0, worker.name);
        return;
      }
      // Step 4, solo mode: one builder, its own checks, and one review of the whole job at the end (finalReview). Until
      // then the task is delivered with its review pending (the next task builds on it), never done.
      if (this.mode?.mode === "solo") {
        this.finishWorkerRouting(task.id, attempt, null);
        this.keepBrief(task, brief);
        this.release(task);
        this.passedChecks.set(task.id, [`Delivery check: ${saved.map((f) => f.path).join(", ")} delivered, none empty`, ...(rebasedNote ? [rebasedNote] : [])]);
        this.soloPending.add(task.id);
        this.finalDirty = true;
        this.set(task, "reviewing", worker.id, attempt, "Delivered; one review at the end checks the whole job");
        this.provisional.add(task.id);
        { const w = this.wakeUp; this.wakeUp = null; w?.(); }
        return;
      }
      // A panel has one reviewer per AI; the usual reviewer takes a free AI from the pool other than the author's.
      // A review's author is never its own reviewer.
      // Step 3: a fix goes back only to the reviewer(s) who rejected it, when they can still review; else as usual.
      const rechecking = risk?.recheck ? (this.rejectedBy.get(task.id) ?? []).map((id) => this.team().find((a) => a.id === id && a.ready !== false && !this.exhausted.has(a.tool) && a.id !== worker.id)).filter((a): a is TeamAgent => Boolean(a)) : [];
      const chosen = rechecking.length
        ? { reviewers: rechecking, kinds: new Map(rechecking.map((r) => [r.id, this.rejectedKinds.get(`${task.id}:${r.id}`) ?? (["review"] as Capability[])])), missing: [] as string[], options: new Map<string, TeamAgent[]>() }
        : this.reviewersFor(task, worker, risk?.level ?? null);
      // Phase 7.1: the planned reviewer per kind of review; the agent that actually reviews is the first free one among
      // the qualified reviewers for that kind (chosen.options), picked when the review starts.
      const panel = chosen.reviewers;
      const reviewNext = panel.length > 0;
      const before = this.checkpoints.get(task.id);
      this.checkpoint(task, {
        step: "delivered", agentId: worker.id, agentName: worker.name, attempt, files: saved.map((f) => f.path), summary: brief.summary,
        decisions: [...(before?.decisions ?? []), ...brief.decisions],
        completed: [...(before?.completed ?? []), `Delivered ${saved.map((f) => f.path).join(", ")} (attempt ${attempt}, ${worker.name}); the app's checks passed.`],
        pending: reviewNext ? ["Pass review"] : [], findings: [],
      });

      this.missingReviews.set(task.id, chosen.missing.map((k) => `${k[0]!.toUpperCase()}${k.slice(1)}`));
      this.passedChecks.set(task.id, [
        `Delivery check: ${saved.map((f) => f.path).join(", ")} delivered, none empty`,
        ...(outgoing.some((f) => /\.(json|c?js)$/i.test(f.path)) ? ["Syntax check of the JSON and JavaScript files (compiled, not run)"] : []),
        ...(rebasedNote ? [rebasedNote] : []),
      ]);
      this.blockedChecks.delete(task.id);
      // Phase 7.1: an earlier approval never carries over to new code; this version is reviewed again.
      this.approvedBy.delete(task.id);
      this.reviewBasis.delete(task.id);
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
        ...(own.ran.length ? [`The app ran the project's checks on this version (${this.o.checks?.mode === "local" ? "on this computer" : "in a locked container"}): ${own.notes.join(", ")}.`] : ["No code was run: agents cannot run tools in this version, so any test results in the author's brief are agent-reported."]),
      ];
      // Delivered, review pending: the tasks that build on it may start now; it is done only when the review approves.
      const waitingOnThis = plan.tasks.filter((t) => t.dependsOn.includes(task.id)).length;
      this.set(task, "reviewing", panel[0]!.id, attempt, [panel.length > 1 ? `Reviewed at the same time by ${panel.map((r) => r.name).join(", ")}` : "", waitingOnThis ? "Delivered, review pending: the tasks that build on it have started" : ""].filter(Boolean).join(". ") || undefined);
      this.provisional.add(task.id);
      { const w = this.wakeUp; this.wakeUp = null; w?.(); }
      // Every reviewer at once. A reviewer that fails (a limit, an error) is noted, not waited for.
      // Phase 7.1: the reviewer keeps the full context (phase 7). A compact context was measured in an A/B test and gave no
      // proven benefit (docs/manager-fas7-1-reviewer-optimization-performance.md), so it was not kept.
      const reviewResolved = resolved;
      const results = await Promise.all(panel.map(async (planned) => {
        const slotKinds = chosen.kinds.get(planned.id) ?? (["review"] as Capability[]);
        let reviewer: TeamAgent = planned;
        try {
          // Phase 7.1: a reviewer reviews one task at a time. The review goes to the first free reviewer that may do this
          // kind of review (in the team's order), or waits for whichever of them is given back first.
          const owner = `${task.id}:review`;
          const options = task.panel ? [planned] : (chosen.options.get(planned.id) ?? [planned]);
          const got = this.locks.acquireAny(options.map((o) => o.id), owner);
          let id: string;
          if ("now" in got) id = got.now;
          else {
            const at = Date.now();
            this.reviewStats.waits += 1;
            this.reviewStats.maxQueue = Math.max(this.reviewStats.maxQueue, ++this.reviewQueue);
            this.reviewStats.peakAuthors = Math.max(this.reviewStats.peakAuthors, [...this.status.values()].filter((x) => x === "working" || x === "waiting_context").length + 1);
            this.set(task, "reviewing", planned.id, attempt, `Review queued: waiting for ${options.map((o) => o.name).join(" or ")} to be free.`);
            try { id = await got.wait; } finally { this.reviewQueue -= 1; }
            const waited = Date.now() - at;
            this.reviewStats.waitMs += waited;
            if (slotKinds.includes("security-review")) this.reviewStats.securityWaitMs += waited;
          }
          if (this.stopped || !id) { if (id) this.locks.release(id, owner); throw new Stopped(); }
          const base = options.find((o) => o.id === id) ?? planned;
          reviewer = task.panel ? base : this.seat(base, [worker.tool], task, attempt);
          // A review that waited in the queue is active now: the card shows who reviews, without the queue note.
          if (!("now" in got) && panel.length === 1) this.set(task, "reviewing", base.id, attempt);
          this.reviewersSeen.add(base.id);
          if (slotKinds.includes("review")) this.codeReviewersSeen.add(base.id);
          this.reviewStats.reviews += 1;
          const started = Date.now();
          try {
          const verifyReviewSources = (record = false) => {
            const resources = this.o.virtualResources;
            const canRecord = record && this.o.memory && resources && !task.open && this.mayReadWorkspace(reviewer) &&
              !reviewResolved.indexNotes?.some(({ workspaceId }) => workspaceId !== "app") &&
              !reviewResolved.attachments.some(({ path }) => GRANTED_REF.test(path)) &&
              !reviewResolved.externalEvidence;
            if (!canRecord && !reviewResolved.virtualReads && !reviewResolved.attachments.some((a) => a.version)) return;
            if (!this.mayReadWorkspace(reviewer)) throw new Error("The reviewer no longer has read permission for the workspace files.");
            const reviewVersions = new Map(this.readSeen.get(task.id));
            for (const change of changes) reviewVersions.set(change.path, fileVersion(Buffer.from(change.content)));
            const paths = new Set(reviewVersions.keys());
            const before = canRecord ? this.workspaceStamps(paths) : undefined;
            const currentVersions = fileVersions(workspace, [...paths]);
            if ([...reviewVersions].some(([file, version]) => currentVersions.get(file.toLowerCase()) !== version)) {
              throw new Error("Workspace files changed while the review was queued. Rebuild the handoff before reviewing.");
            }
            if (before && paths.size <= 16) {
              const after = this.workspaceStamps(paths);
              const basis = [...paths].flatMap((path) => {
                const stamp = after.get(path);
                const version = currentVersions.get(path.toLowerCase());
                return stamp && stamp === before.get(path) && version ? [{ path, version, stamp }] : [];
              });
              if (basis.length === paths.size) this.reviewBasis.set(task.id, basis);
              else this.reviewBasis.delete(task.id);
            }
          };
          verifyReviewSources();
          const reviewSkills = this.skills(task, reviewer, "review");
          const reviewContext = this.indexHandoff(reviewer, reviewResolved, reviewSkills);
          const reviewParts = reviewPromptParts(plan, task, reviewer, worker, changes, { ...reviewContext, shared: this.sharedDocs() }, checks, brief, reviewSkills, slotKinds, this.reviewNotes.get(task.id) ?? [], this.checksRun.get(task.id) ?? [], rechecking.length > 0);
          const reviewBase = withComputer(reviewParts.text, this.o.computer?.describe(reviewer.agentKey));
          const reviewerHints = [this.resourceHint(task, reviewer, reviewContext, true),
            this.capabilityHint(task, reviewer),
          ].filter(Boolean).join("\n");
          const reviewerPromptText = reviewerHints ? `${reviewBase}\n\n${reviewerHints}` : reviewBase;
          const folderReplies: ResolvedHandoff[] = [];
          let reviewText = await this.ask(reviewer, { stable: reviewParts.stable, text: reviewerPromptText }, { taskId: task.id, kind: "review", attempt, sections: reviewSections(reviewParts.stable.length + 2 + reviewerPromptText.length, plan, task, reviewContext, changes, checks, this.reviewNotes.get(task.id) ?? []) });
          // A reviewer with computer access may read the checkout or run an approved check, then review. Any reviewer that
          // asks for a file of the task, or an item the author was given (#n), gets it in code (phase 7.1), within the task.
          for (let round = 0; round < 2; round += 1) {
            const wants = parseNeeds(reviewText).filter((n) => (n.kind === "check" && n.ref.startsWith("/tools/")) || (this.o.virtualResources && n.kind === "search" && n.ref.startsWith(RESOURCE_INDEX)) || (this.o.computer && (n.kind === "computer" || n.kind === "check" || n.kind === "search")) || n.kind === "file");
            if (!wants.length) break;
            this.ledger.contextRequests += wants.length;
            this.reviewStats.contextRequests += wants.length;
            const answers: string[] = [];
            const currentFolderReplies: ResolvedHandoff[] = [];
            const folderKeys = new Set<string>();
            for (const need of wants) {
              if (!task.open) {
                const capabilityReply: ResolvedHandoff = { handoff: reviewResolved.handoff, attachments: [], earlier: [], problems: [], provided: [], dependents: [] };
                if (await this.answerCapabilityNeed(task, reviewer, need, capabilityReply)) {
                  if (capabilityReply.externalEvidence) reviewResolved.externalEvidence = true;
                  folderReplies.push(capabilityReply);
                  currentFolderReplies.push(capabilityReply);
                  continue;
                }
              }
              if (this.o.virtualResources && !task.open && (need.kind === "search" || need.kind === "file") && isAgentFolderRef(need.ref)) {
                const key = needKey({ ...need, ref: normalizeFolderRef(need.ref) });
                if (folderKeys.has(key)) continue;
                folderKeys.add(key);
                const reply: ResolvedHandoff = { handoff: reviewResolved.handoff, attachments: [], earlier: [], problems: [], provided: [], dependents: [] };
                if (need.kind === "search" && need.ref.startsWith(RESOURCE_INDEX)) this.giveIndexResult(task, reviewer, need, reply, true);
                else this.giveFolderResult(task, reviewer, need, reply, true);
                if (reply.virtualReads) reviewResolved.virtualReads = true;
                folderReplies.push(reply);
                currentFolderReplies.push(reply);
              } else {
                if (need.kind === "computer" || need.kind === "search" || GRANTED_REF.test(need.ref)) reviewResolved.externalEvidence = true;
                answers.push(need.kind === "file" && !(this.o.computer && GRANTED_REF.test(need.ref)) ? answerReviewerNeed(need.ref, reviewContext.provided, (p) => this.reviewReadable(task, p)) : await this.computerNeed(task, reviewer, need.kind === "file" ? { ...need, kind: "computer" } : need));
              }
            }
            if (this.indexHandoff(reviewer, reviewResolved, reviewSkills).provided.length !== reviewContext.provided.length) throw new Error(INDEX_EVIDENCE_REFUSED);
            for (const reply of currentFolderReplies) answers.push(...this.indexHandoff(reviewer, reply, reviewSkills).provided);
            reviewText = await this.ask(reviewer, { stable: reviewParts.stable, text: `${reviewerPromptText}\n\n## What you asked for\n${answers.join("\n\n")}\n\nNow give your review.` }, { taskId: task.id, kind: "review", attempt });
          }
          verifyReviewSources(true);
          this.indexHandoff(reviewer, reviewResolved);
          for (const reply of folderReplies) this.indexHandoff(reviewer, reply);
          return { reviewer, kinds: slotKinds, review: parseReview(reviewText), error: null as Error | null };
          } finally { this.reviewStats.execMs += Date.now() - started; this.locks.release(base.id, owner); }
        } catch (error) {
          if (error instanceof Stopped) throw error;
          return { reviewer, kinds: slotKinds, review: null, error: error as Error };
        }
      }));
      const budget = results.find((r) => r.error && /limit of \d+ agent requests/.test(r.error.message));
      if (budget) throw budget.error!;
      const answered = results.filter((r) => r.review);
      if (!answered.length) {
        this.finishWorkerRouting(task.id, attempt, null);
        if (results.some((r) => r.error?.message === INDEX_EVIDENCE_REFUSED)) {
          this.keepBrief(task, brief);
          this.set(task, "unverified", worker.id, attempt, INDEX_EVIDENCE_REFUSED);
          return;
        }
        problems = results.map((r) => `${r.reviewer.name}: ${r.error?.message ?? "no review"}`);
        if (reviewResolved.virtualReads || reviewResolved.attachments.some((a) => a.version)) {
          resolved = resolveHandoff(plan, task, workspace, this.outputs, handoffBudget, this.o.virtualResources, this.mayReadWorkspace(worker));
          if (resolved.problems.length) {
            this.set(task, "blocked", worker.id, attempt, resolved.problems.join(" "));
            return;
          }
          this.addGraphSource(task, resolved);
          this.addResearchedFiles(task, resolved);
          this.addCommunication(task, resolved);
          this.noteReads(task, resolved);
          asked.clear();
        }
        continue;
      }
      for (const r of answered) this.o.emit({ type: "review", taskId: task.id, reviewerId: r.reviewer.id, approved: r.review!.approved, problems: r.review!.problems });
      const approvedBy = answered.filter((r) => r.review!.approved).map((r) => r.reviewer);
      // Phase 7: every kind of review the task needs must have an answer. A security review whose reviewer did not
      // answer is not covered by an approving code review: the task is approved but not verified (the check is blocked).
      // A re-check covers the kinds of review that rejected the last version; the others approved it already.
      const wantedKinds = (rechecking.length ? [...new Set([...chosen.kinds.values()].flat())] : task.review?.length ? task.review : (["review"] as Capability[])).filter((k) => !chosen.missing.includes(k === "security-review" ? "security review" : "code review"));
      const covered = new Set(answered.flatMap((r) => r.kinds));
      const uncovered = wantedKinds.filter((k) => !covered.has(k));
      if (approvedBy.length === answered.length && uncovered.length) {
        const missedBy = results.filter((r) => !r.review).map((r) => `${r.reviewer.name}: ${(r.error?.message ?? "no answer").slice(0, 120)}`).join("; ");
        const labels = uncovered.map((k) => (k === "security-review" ? "Security review" : "Code review"));
        this.blockedChecks.set(task.id, labels.map((l) => `${l} could not run (${missedBy || "no answer"})`));
        this.approvedBy.set(task.id, approvedBy.map((r) => r.name));
        this.keepBrief(task, brief);
        this.set(task, "unverified", worker.id, attempt, `Approved by ${approvedBy.map((r) => r.name).join(", ")}, but the ${labels.join(" and ").toLowerCase()} could not run, so this is not verified. Retry to run it.`);
        return;
      }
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
        this.approvedBy.set(task.id, approvedBy.map((r) => r.name));
        this.rejected.delete(task.id);
        this.rejectedBy.delete(task.id);
        this.reviewedFiles.set(task.id, outgoing.map((f) => ({ path: f.path, content: f.content })));
        if (chosen.missing.length) {
          this.set(task, "unverified", worker.id, attempt, `Approved by ${names}, but no agent in the team can do the ${chosen.missing.join(" and ")} this task needs.`);
          return;
        }
        this.set(task, "done", worker.id, attempt, approvedBy.length > 1 ? `Approved by all ${approvedBy.length} reviewers: ${names}.` : `Approved by ${one.name}${one.tool === worker.tool ? " (same tool as the author)" : ""}.`);
        // Follow-ups only from approved work, with the version they build on (phase 6).
        const shares = parseShares(approvedText);
        if (shares.length) this.receiveShares(task.id, shares, this.versions.get(task.id) ?? 0, worker.name);
        const proposals = parseFollowUps(approvedText);
        if (proposals.length) this.receiveFollowUps(task.id, proposals, this.versions.get(task.id) ?? 0, worker.name);
        return;
      }
      const against = answered.filter((r) => !r.review!.approved);
      this.finishWorkerRouting(task.id, attempt, false);
      problems = against.flatMap((r) => (r.review!.problems.length ? r.review!.problems : ["Not approved."]).map((p) => (panel.length > 1 ? `${r.reviewer.name}: ${p}` : p)));
      this.rejected.set(task.id, problems);
      // Step 3: who rejected this version, and the version they saw, so the fix is re-checked by them from the diff.
      this.rejectedBy.set(task.id, against.map((r) => r.reviewer.id));
      for (const r of against) this.rejectedKinds.set(`${task.id}:${r.reviewer.id}`, chosen.kinds.get(r.reviewer.id) ?? ["review"]);
      this.reviewedFiles.set(task.id, outgoing.map((f) => ({ path: f.path, content: f.content })));
      this.reviewNotes.set(task.id, [...(this.reviewNotes.get(task.id) ?? []), ...problems.map((p) => `Attempt ${attempt} (${against.map((r) => r.reviewer.name).join(", ")}): ${p}`)].slice(-12));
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
    const configured = (primary.backups ?? []).map((id) => agents.find((a) => a.id === id)).filter((a): a is TeamAgent => Boolean(a) && a!.role === task.role && a!.id !== primary.id && qualifies(a!, needsOf(task)) && this.matchesTaskCapabilities(task, a!));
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

  // Phase 7 (execution.ts ContextMemo): earlier answers to this task's file requests, still valid for this agent's access.
  private reuseContext(task: PlanTask, agent: TeamAgent, resolved: ResolvedHandoff): void {
    if (!this.memo.size(task.id)) return;
    const access = accessFingerprint(agent, this.o.computer?.describe(agent.agentKey));
    const { reused, dropped } = this.memo.take(task.id, access, (paths) => fileVersions(this.o.workspace, paths));
    this.stats.contextReused += reused.length;
    this.stats.contextDropped += dropped;
    for (const e of reused) if (!resolved.provided.includes(e.text)) resolved.provided.push(`${e.text}\n(Given to this task earlier in this run; the file has not changed since.)`);
  }

  // Phase 7: the versions of the project files this task builds on but does not write (its references and the files it
  // was given), checked again right before it writes (a parallel task's change to them means redo, not overwrite).
  private noteReads(task: PlanTask, resolved: ResolvedHandoff): void {
    if (task.open) return;
    const writes = new Set(writeSet(task));
    const sources = resolved.attachments.filter((a) => !writes.has(a.path.toLowerCase()) && !GRANTED_REF.test(a.path));
    const fallback = fileVersions(this.o.workspace, sources.filter((a) => !a.version).map((a) => a.path));
    this.readSeen.set(task.id, new Map(sources.map((a) => [a.path, a.version ?? fallback.get(a.path.toLowerCase()) ?? null])));
  }

  // Phase 7: why a task may not start next to the running ones (execution.ts clashWith), or null.
  private clash(task: PlanTask, running: Iterable<string>, files: Set<string>): { taskId: string; file: string; kind: "file" | "dependency" } | null {
    const read = (p: string) => readFiles(this.o.workspace, [p], Number.MAX_SAFE_INTEGER)[0]?.content ?? null;
    const shape = (t: PlanTask) => ({ id: t.id, writes: [...new Set([...writeSet(t), ...this.claims.held(t.id)])], reads: readSet(t, read, files) });
    const others = [...running].map((id) => this.o.plan.tasks.find((t) => t.id === id)).filter((t): t is PlanTask => Boolean(t)).map(shape);
    if (!others.length) return null;
    const me = shape(task);
    // A task whose files are written and under review may be read: only writing the same file waits. If its review
    // rejects, the fix changes the files and a dependent that read them redoes or re-checks its work (version checks).
    const inReview = others.filter((o) => this.provisional.has(o.id));
    for (const o of inReview) { const same = me.writes.find((f) => o.writes.includes(f)); if (same) return { taskId: o.id, file: same, kind: "file" }; }
    return clashWith(me, others.filter((o) => !this.provisional.has(o.id)));
  }

  // After a task wrote a new version: every dependent that already finished on an older version of a file it read is
  // told what changed and why, and checks its own work against it (recheck). A dependent still working sees the change
  // in the version check before it writes, and redoes its answer then.
  private markStaleDependents(task: PlanTask, written: string[], why: string[]): void {
    const now = fileVersions(this.o.workspace, written);
    for (const t of this.o.plan.tasks) {
      if (!t.dependsOn.includes(task.id)) continue;
      const state = this.status.get(t.id);
      if (!["reviewing", "done", "unverified"].includes(state ?? "")) continue;
      const reads = this.readSeen.get(t.id);
      const touched = written.filter((p) => reads?.has(p) && reads.get(p) !== now.get(p.toLowerCase()));
      if (!touched.length) continue;
      const note = `Task "${task.title}" changed ${touched.join(", ")} after you used ${touched.length === 1 ? "it" : "them"}${why.length ? `, because a review found: ${why.slice(0, 4).join("; ")}` : ""}. Check your files against the new version and change only what this affects. If nothing you wrote depends on the change, deliver your files unchanged.`;
      this.recheck.set(t.id, [...(this.recheck.get(t.id) ?? []), note]);
      this.notices.push(`${t.title}: re-checked after ${task.title} changed ${touched.join(", ")}.`);
      const version = this.versions.get(task.id) ?? 0;
      this.o.emit({ type: "share", share: { key: `recheck-${task.id}-${t.id}-${version}`, from: task.id, fromAgent: task.title.slice(0, 48), to: [t.id], topic: "note", title: `${task.title} changed after review`.slice(0, 100), content: note.slice(0, 1200), files: touched, version } });
    }
  }

  // Dependents marked for a re-check start again once they are not running: with the change as their problem, and their
  // own files as the version to check. Returns true when one was reopened.
  private reopenRechecks(running: Map<string, Promise<void>>): boolean {
    let reopened = false;
    for (const [id, notes] of [...this.recheck]) {
      if (running.has(id)) continue;
      const t = this.o.plan.tasks.find((x) => x.id === id);
      const state = this.status.get(id);
      this.recheck.delete(id);
      if (!t || (state !== "done" && state !== "unverified")) continue;
      const files = readFiles(this.o.workspace, [...t.deliverables, ...(t.extra ?? [])], Number.MAX_SAFE_INTEGER).map((f) => ({ path: f.path, content: f.content }));
      this.carry.set(id, { problems: notes, files });
      this.rechecking.set(id, state);
      this.set(t, "waiting", null, 0, `Re-checking: ${notes[0]!.slice(0, 200)}`);
      reopened = true;
    }
    return reopened;
  }

  // Phase 7: the run's code changes checked together (execution.ts integrationCheck), once the run has nothing running.
  // A problem goes back to the task that should fix it (once per task, within the budget, and reviewed again); with no
  // redo left the task fails with the problem. Returns true when a task was reopened.
  // The project's tests, run by the app (test-check.ts) after the run's tasks passed. A failing test sends the tasks
  // whose files the output names (else the ones that wrote the tests) back once, with the output; then the tests run
  // again. Returns true when a task was sent back.
  private async checkTests(): Promise<boolean> {
    this.testsDirty = false;
    if (!this.o.tests && !this.o.checks) return false;
    const { workspace, plan } = this.o;
    const files = listFiles(workspace, 2000);
    const suites = findSuites(files, (p) => readFiles(workspace, [p], 200_000)[0]?.content ?? null);
    if (!suites.length) return false;
    this.o.emit({ type: "tests", running: true });
    // Without Docker, the same runner the authors use (step 1) when the project turned local checks on; else not run.
    const local = this.o.checks?.mode === "local" && !this.o.tests?.docker?.available() && availableChecks(workspace).includes("test");
    const result = local ? await this.localTests(suites) : await runTests(this.o.tests?.docker ?? null, workspace, suites, this.o.tests?.extraInstall ?? []);
    this.tests = result;
    this.o.emit({ type: "tests", result });
    const label = `The project's tests, run by the app ${local ? "on this computer (local checks on)" : "in a locked container without network"}: ${result.note}`.slice(0, 300);
    const touched = [...new Set([...this.writerOf.values()])];
    if (result.state !== "failed") {
      for (const id of touched) {
        const t = plan.tasks.find((x) => x.id === id);
        const status = this.status.get(id) ?? "";
        if (!t || !["done", "unverified"].includes(status)) continue;
        if (result.state === "passed") this.passedChecks.set(id, [...(this.passedChecks.get(id) ?? []).filter((c) => !c.startsWith("The project's tests")), label]);
        else this.blockedChecks.set(id, [...(this.blockedChecks.get(id) ?? []).filter((c) => !c.startsWith("The project's tests")), label]);
        this.publishResult(t, status);
      }
      return false;
    }
    const written = [...this.writerOf.keys()];
    const blamed = blamedFiles(result, written).map((f) => this.writerOf.get(f.toLowerCase())!).filter(Boolean);
    const testWriters = result.suites.filter((s) => s.state === "failed").flatMap((s) => s.files).map((f) => this.writerOf.get(f.toLowerCase())).filter((x): x is string => Boolean(x));
    const owners = [...new Set(blamed.length ? blamed : testWriters.length ? testWriters : [...this.codeWriters.values()])];
    const output = result.suites.filter((s) => s.state === "failed").map((s) => `${s.root || "project"}:\n${s.output.slice(-1800)}`).join("\n\n");
    let reopened = false;
    for (const id of owners) {
      const t = plan.tasks.find((x) => x.id === id);
      if (!t || !["done", "unverified"].includes(this.status.get(id) ?? "")) continue;
      const problems = [`The project's tests fail when the app runs them (${result.note}). Output:\n${output}`, "Fix your files so the tests pass. Change a test only if it is yours and it is wrong; keep the rest as it is."];
      this.failedChecks.set(id, problems.slice(0, 1));
      if (this.active_ && !this.testsRedone.has(id) && !this.outOfBudget() && !this.stopped) {
        this.testsRedone.add(id);
        this.followUpRedo.add(id);
        if (!this.reviewedFiles.has(id)) this.reviewedFiles.set(id, readFiles(workspace, this.outputs.get(id)?.files ?? [], Number.MAX_SAFE_INTEGER).map((f) => ({ path: f.path, content: f.content })));
        const files = readFiles(workspace, this.outputs.get(id)?.files ?? [], Number.MAX_SAFE_INTEGER).map((f) => ({ path: f.path, content: f.content }));
        this.carry.set(id, { problems, files });
        this.set(t, "waiting", null, 0, `The project's tests fail: ${result.note}`.slice(0, 300));
        reopened = true;
        continue;
      }
      // No redo left: the task does not pass. A failing test is never shown as finished.
      this.set(t, "failed", null, 0, `The project's tests fail: ${result.note}`.slice(0, 300), { kind: "review_rejected", title: "The project's tests fail when the app runs them.", detail: output.slice(-1500), findings: [result.note.slice(0, 300)], reviewer: "The project's tests" });
    }
    return reopened;
  }

  private integrate(): boolean {
    this.integrationDirty = false;
    const { workspace, plan } = this.o;
    const files = listFiles(workspace, 2000);
    const real = new Map(files.map((f) => [f.toLowerCase(), f]));
    const read = (p: string) => readFiles(workspace, [real.get(p.toLowerCase()) ?? p], Number.MAX_SAFE_INTEGER)[0]?.content ?? null;
    let result = integrationCheck({ files, read, written: this.codeWriters });
    const notPassed = plan.tasks.filter((t) => ["failed", "blocked", "stopped"].includes(this.status.get(t.id) ?? "") && writeSet(t).some(isCode));
    if (result.state !== "failed" && notPassed.length && result.state !== "not_run") result = { ...result, state: "blocked", note: `${result.note} Task ${notPassed.map((t) => t.id).join(", ")} did not pass, so the combined result cannot be verified yet.` };
    this.integration = result;
    this.o.emit({ type: "integration", result });
    const writers = [...new Set(this.codeWriters.values())];
    const owners = new Map<string, string[]>();
    for (const p of result.problems) {
      if (p.owner) owners.set(p.owner, [...(owners.get(p.owner) ?? []), p.text]);
      else this.notices.push(`Integration check: ${p.text}`);
    }
    let reopened = false;
    for (const id of writers) {
      const t = plan.tasks.find((x) => x.id === id);
      if (!t) continue;
      const status = this.status.get(id) ?? "";
      if (!["done", "unverified"].includes(status)) continue;
      const mine = owners.get(id);
      const label = `Integration check of the run's files together (${result.checked} import${result.checked === 1 ? "" : "s"})`;
      const keep = (this.passedChecks.get(id) ?? []).filter((c) => !c.startsWith("Integration check"));
      this.blockedChecks.set(id, (this.blockedChecks.get(id) ?? []).filter((c) => !c.startsWith("Integration check")));
      if (!mine) {
        if (result.state === "passed") this.passedChecks.set(id, [...keep, label]);
        if (result.state === "blocked") this.blockedChecks.set(id, [...(this.blockedChecks.get(id) ?? []), `Integration check: ${result.note}`.slice(0, 200)]);
        if (result.state === "passed" || result.state === "blocked") this.publishResult(t, status);
        continue;
      }
      this.passedChecks.set(id, keep);
      const problems = mine.map((m) => `The app's integration check: ${m}`);
      if (this.active_ && !this.integrationRedone.has(id) && !this.outOfBudget() && !this.stopped) {
        this.integrationRedone.add(id);
        this.followUpRedo.add(id);
        if (!this.reviewedFiles.has(id)) this.reviewedFiles.set(id, readFiles(workspace, this.outputs.get(id)?.files ?? [], Number.MAX_SAFE_INTEGER).map((f) => ({ path: f.path, content: f.content })));
        this.integrationPending.add(id);
        this.stats.integrationRedos += 1;
        const files = readFiles(workspace, this.outputs.get(id)?.files ?? [], Number.MAX_SAFE_INTEGER).map((f) => ({ path: f.path, content: f.content }));
        this.carry.set(id, { problems: [...problems, "Fix it in your files so they fit the project's other files; keep the rest as it is."], files });
        this.failedChecks.set(id, problems);
        this.set(t, "waiting", null, 0, `The integration check found a problem: ${mine[0]}`);
        reopened = true;
        continue;
      }
      this.failedChecks.set(id, problems);
      this.set(t, "failed", null, 0, mine[0], { kind: "review_rejected", title: "The app's integration check found that this task's files do not fit the project's other files.", detail: mine.join(" "), findings: mine, reviewer: "The app's integration check" });
    }
    return reopened;
  }

  // Phase 7.1: a file a reviewer may read on request (compact context): the task's own files and the files its handoff
  // makes readable, as they are now in the project; nothing else.
  private reviewReadable(task: PlanTask, ref: string): string | null {
    const key = ref.replace(/\\/g, "/").toLowerCase();
    const allowed = new Set([...readableFiles(this.o.plan, task), ...writeSet(task)].map((f) => f.toLowerCase()));
    if (!allowed.has(key)) return null;
    const real = listFiles(this.o.workspace, 2000).find((f) => f.toLowerCase() === key);
    return real ? readFiles(this.o.workspace, [real], this.limits.contextChars)[0]?.content ?? null : null;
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
  private reviewersFor(task: PlanTask, worker: TeamAgent, level: ReviewLevel | null = null): { reviewers: TeamAgent[]; kinds: Map<string, Capability[]>; missing: string[]; options: Map<string, TeamAgent[]> } {
    const agents = this.team();
    const reviewSkills = task.handoff?.reviewSkills ?? [];
    const usable = (a: TeamAgent) => a.ready !== false && !this.exhausted.has(a.tool) &&
      (!this.o.playbook || !this.o.virtualResources || this.mayReadWorkspace(a)) &&
      reviewSkills.every((id) => this.liveSkills(a).some((skill) => skill.id === id));
    const planned: Capability[] = task.review?.length ? task.review : ["review"];
    // One reviewer: the code review only (a security review is planned, or the files call for one, at level 2).
    const wanted: Capability[] = level === 1 ? (planned.includes("review") ? ["review"] : planned.slice(0, 1)) : planned;
    const kinds = new Map<string, Capability[]>();
    const missing: string[] = [];
    const reviewers: TeamAgent[] = [];
    // One reviewer per kind of review, by capability; an agent with several review capabilities covers them at once.
    // A configured backup reviewer only after its primary's usage limit (phase 5 rule, phase 7.1 for reviews too): also
    // when the backup is on another tool than the author's, the primary reviews while it can.
    const reserve = (a: TeamAgent) => agents.some((p) => p.id !== a.id && (p.backups ?? []).includes(a.id) && !this.exhausted.has(p.tool));
    for (const kind of wanted) {
      const covering = reviewers.find((r) => capabilitiesOf(r).includes(kind));
      const r = covering ?? reviewerFor(worker, agents, kind, (a) => usable(a) && !reserve(a)) ?? reviewerFor(worker, agents, kind, usable);
      if (!r) { missing.push(kind === "security-review" ? "security review" : "code review"); continue; }
      if (!covering) reviewers.push(r);
      kinds.set(r.id, [...(kinds.get(r.id) ?? []), kind]);
    }
    // Two reviewers at level 2: a second, independent review by another agent that may review (another tool when there
    // is one) when the planned kinds gave only one.
    if (level === 2 && reviewers.length === 1) {
      const first = reviewers[0]!;
      const second = agents.filter((a) => a.id !== worker.id && a.id !== first.id && usable(a) && !reserve(a) && capabilitiesOf(a).some((k) => k === "review" || k === "security-review"))
        .sort((a, b) => Number(a.tool === worker.tool) - Number(b.tool === worker.tool) || Number(a.tool === first.tool) - Number(b.tool === first.tool) || byPriority(a, b))[0];
      if (second) { reviewers.push(second); kinds.set(second.id, capabilitiesOf(second).includes("review") ? ["review"] : ["security-review"]); }
    }
    // Phase 7.1: every qualified reviewer for a slot's kinds, in the order reviewerFor prefers (another tool than the
    // author's, the standard role, the configured priority). Never the author, never a reviewer that has a slot of its
    // own in this task (no duplicate review), and a configured backup only after its primary's usage limit.
    const options = new Map<string, TeamAgent[]>();
    for (const r of reviewers) {
      const need = kinds.get(r.id) ?? [];
      const others = new Set(reviewers.filter((x) => x.id !== r.id).map((x) => x.id));
      const list = qualified(agents.filter((a) => a.id !== worker.id && usable(a) && !others.has(a.id) && !reserve(a) && need.every((k) => capabilitiesOf(a).includes(k))), { capabilities: need, permissions: [], role: need.includes("security-review") ? "Security Reviewer" : "Reviewer" });
      const ordered = [...list.filter((a) => a.tool !== worker.tool), ...list.filter((a) => a.tool === worker.tool)];
      // Spread the plain code reviews (fix 5): when the code reviewers are busy, another free agent whose role reviews
      // (a Security Reviewer) may take one, so no review waits while a fitting reviewer is free.
      const family = need.length === 1 && need[0] === "review"
        ? agents.filter((a) => a.id !== worker.id && usable(a) && !others.has(a.id) && !reserve(a) && !list.includes(a) && capabilitiesOf(a).includes("security-review"))
        : [];
      options.set(r.id, [r, ...ordered.filter((a) => a.id !== r.id), ...family.filter((a) => a.id !== r.id)]);
    }
    if (!task.panel || reviewSkills.length) return { reviewers, kinds, missing, options };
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
    return { reviewers: panel.length ? panel : reviewers, kinds, missing, options: new Map() };
  }

  private skills(task: PlanTask, agent: TeamAgent, kind: "work" | "review"): LoadedSkill[] {
    const note = kind === "work" ? this.graphNotes.get(task.id) : undefined;
    const own = this.liveSkills(agent);
    const named = kind === "review" ? task.handoff?.reviewSkills ?? task.handoff?.skills ?? [] : [...(task.handoff?.skills ?? []), ...(task.handoff?.requiredSkills ?? [])];
    const taskWords = ` ${`${task.title} ${task.goal}`.toLowerCase().replace(/[^a-z0-9]+/g, " ")} `;
    const inferred = kind === "work" && !named.length
      ? [...own].sort((a, b) => b.id.length - a.id.length || a.id.localeCompare(b.id)).find((skill) => skill.id.length >= 5 && taskWords.includes(` ${skill.id.replace(/-/g, " ")} `)) : undefined;
    const wanted = [...new Set(inferred ? [inferred.id] : named)];
    if (!wanted.length && !note) return [];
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
    const maxRounds = task.discovery ? Math.max(DISCOVERY_ROUNDS, MAX_CONTEXT_ROUNDS + batches) : Math.max(this.o.computer || task.handoff?.tools?.length ? MAX_COMPUTER_ROUNDS : MAX_CONTEXT_ROUNDS, MAX_CONTEXT_ROUNDS + batches);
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
    const userAsks: ContextNeed[] = [];
    // A file another, unfinished task writes is not refused and not asked for again: the task waits for that task and
    // starts again with the file (benchmark quality run, B-3: a test task asked three times for code still being written).
    const { wait: owners, adopt } = this.waitForOwners(task, needs, asked);
    // Already delivered (done, or under review): it becomes an earlier task of this one, so the file is given now. Built on
    // a version still under review, this task follows that review like any dependent (startedOnProvisional).
    for (const o of adopt) {
      task.dependsOn.push(o.owner.id);
      if (this.provisional.has(o.owner.id)) this.startedOnProvisional.add(task.id);
      this.o.emit({ type: "dependency-added", taskId: task.id, dependsOn: o.owner.id, file: o.file, reason: `task ${task.id} asked for ${o.file} during the run, which task ${o.owner.id} has delivered` });
    }
    if (owners.length) {
      for (const o of owners) {
        task.dependsOn.push(o.owner.id);
        this.o.emit({ type: "dependency-added", taskId: task.id, dependsOn: o.owner.id, file: o.file, reason: `task ${task.id} asked for ${o.file} during the run, which task ${o.owner.id} writes and has not finished` });
      }
      this.waitNote.set(task.id, `Waiting for ${owners.map((o) => `task ${o.owner.id}, which writes ${o.file}`).join(" and ")}; it starts again with the file once it is delivered.`);
      return WAIT_FOR_OWNER;
    }
    for (let need of needs) {
      if ((need.kind === "question" || need.kind === "decision") && !need.options?.length) { const options = optionsFromText(need.ref); if (options.length) need = { ...need, ref: withoutOptions(need.ref), options }; }
      const key = needKey(need.kind === "file" && this.o.virtualResources
        ? { ...need, ref: normalizeFolderRef(need.ref) } : need);
      if (asked.has(key)) {
        // A question it was told to look up itself and asks again: the granted folders did not have it, so the person is asked.
        // Phase 7 (found in the real app): likewise a decision asked again after the plan's text was given as its answer
        // (the plan only said to ask): without this it went round 8 times and then to the Manager.
        if ((need.kind === "question" || need.kind === "decision") && (need.kind === "decision" || this.lookedUp.get(task.id)?.has(key)) && this.o.decisions && this.o.projectId && routeQuestion(need.ref, need.options ?? []) === "simple") { userAsks.push(need); continue; }
        resolved.provided.push(`You asked again for ${need.ref}; it was answered above. Continue with what you have.`);
        continue;
      }
      asked.add(key);
      // Step 1: one of the project's fixed checks (install, typecheck, test), when they can run here. Any other "check" goes
      // on to the person's approved commands as before.
      if (need.kind === "check" && isCheckId(need.ref.trim().toLowerCase())) {
        const id = need.ref.trim().toLowerCase() as CheckId;
        if (!this.o.checks) { resolved.provided.push(`Not run: the project's checks cannot run here (no Docker, and local checks are off for this project). Deliver; the reviewer checks the code by reading it.`); continue; }
        const r = await this.runCheck(id);
        this.checksRun.set(task.id, [...(this.checksRun.get(task.id) ?? []), { label: r.note, ok: r.ok }].slice(-6));
        resolved.provided.push(`You asked to run ${id}: ${r.note}.\n${r.output}`);
        continue;
      }
      if (!task.open && await this.answerCapabilityNeed(task, worker, need, resolved)) continue;
      if (this.o.virtualResources && !task.open && need.kind === "file" && isAgentFolderRef(need.ref) && !need.ref.startsWith(RESOURCE_INDEX)) {
        this.giveFolderResult(task, worker, need, resolved);
        continue;
      }
      if ((need.kind === "search" || need.kind === "file") && need.ref.startsWith(RESOURCE_INDEX)) {
        this.giveIndexResult(task, worker, need, resolved);
        continue;
      }
      if (need.kind === "computer" || need.kind === "check" || need.kind === "search") {
        if (need.kind !== "check") resolved.externalEvidence = true;
        resolved.provided.push(await this.computerNeed(task, worker, need));
        continue;
      }
      // A file asked for inside a granted folder ("<folder id>/path") is a computer read, whatever kind
      // the agent wrote: agents often call it a file.
      if (this.o.computer && need.kind === "file" && GRANTED_REF.test(need.ref)) {
        resolved.externalEvidence = true;
        resolved.provided.push(await this.computerNeed(task, worker, { ...need, kind: "computer" }));
        continue;
      }
      // Phase 6: first what other specialists shared that this task may see, then a still valid answer the person gave
      // earlier (no model call for either).
      if (need.kind !== "file") {
        const shared = fromShares(this.visibleShares(task), need.ref);
        if (shared) { resolved.provided.push(`You asked for ${need.ref}; task ${shared.from} (${shared.fromAgent}) shared [${shared.topic}] ${shared.title}: ${shared.content}${shared.files.length ? ` (files: ${shared.files.join(", ")})` : ""}`); continue; }
      }
      // A question that names its own task (or one that is not earlier) has nobody in the plan to answer it: with the
      // person's decisions available it goes to the person, instead of being refused (seen with a real model, R3).
      if ((need.kind === "decision" || need.kind === "question") && need.task && this.o.decisions && !ancestors(plan, task).some((t) => t.id === need.task)) need = { ...need, task: null };
      if ((need.kind === "decision" || need.kind === "question") && this.o.decisions && this.o.projectId) {
        const earlier = this.o.decisions.valid(this.o.projectId, questionKey(need.ref, need.options ?? []), (paths) => fileVersions(workspace, paths));
        if (earlier) { resolved.provided.push(`You asked: ${need.ref}\nThe user decided earlier: ${earlier.answer}`); continue; }
      }
      const r = resolveNeed(plan, task, need, workspace, briefs, contextBudget([worker], this.limits.contextChars), this.o.virtualResources, this.mayReadWorkspace(worker));
      if (r.kind === "provided") {
        const given = `You asked for ${r.label}${need.why ? ` (${need.why})` : ""}:\n${r.content}`;
        resolved.provided.push(given);
        if (r.workspaceFile) {
          resolved.virtualReads = true;
          const reads = this.readSeen.get(task.id) ?? new Map<string, string | null>();
          if (!reads.has(r.workspaceFile.path)) reads.set(r.workspaceFile.path, r.workspaceFile.version);
          this.readSeen.set(task.id, reads);
        }
        // Phase 7: a project file given on request is kept for a later start of this task (while it is unchanged).
        if (need.kind === "file" && safeRelativePath(need.ref)) this.memo.add(task.id, { label: key, text: given, files: r.workspaceFile ? { [r.workspaceFile.path]: r.workspaceFile.version } : Object.fromEntries(fileVersions(workspace, [need.ref])), access: accessFingerprint(worker, this.o.computer?.describe(worker.agentKey)) });
      }
      else if (r.kind === "refused") {
        resolved.provided.push(`Not given: ${r.message}${need.kind === "question" || need.kind === "finding" ? " Do not ask this again: decide it yourself with the facts you have, state your assumption under \"unresolved\" in your brief, and deliver." : ""}`);
        this.notices.push(`Task ${task.id} asked for something outside its scope: ${r.message}`);
      } else if (r.kind === "escalate" && (need.kind === "decision" || need.kind === "question") && this.o.decisions && this.o.projectId && !this.lookedUp.get(task.id)?.has(key) && this.mayReadWorkspace(worker) && this.projectFilesFor(task).length) {
        // Files other agents made (this run or an earlier round) often answer it: in the Commercial padel test the web page's
        // agent asked the person for the API's status codes while padel/app/main.py was in the project folder. It gets one
        // round to read them; asked again, the question goes to the person.
        this.lookedUp.set(task.id, new Set([...(this.lookedUp.get(task.id) ?? []), key]));
        resolved.provided.push(`Not given yet: no earlier task has the answer to "${need.ref.slice(0, 200)}". The project folder already has these files, made by other agents or the person: ${this.projectFilesFor(task).join(", ")}. If one of them answers it (for example the code your work calls or builds on), ask for it with kind "file" and follow it. Only if no file can answer it, ask the same question again: it then goes to the person.`);
      } else if (r.kind === "escalate" && (need.kind === "decision" || need.kind === "question") && this.o.decisions && this.o.projectId && routeQuestion(need.ref, need.options ?? []) === "simple" && (!this.o.computer || need.kind === "decision" || (need.options?.length ?? 0) > 0 || round > 1)) {
        // Phase 6: the person's input, as a card in the Manager chat. With computer access a plain question first gets one
        // round to look it up in the granted folders; a decision, a choice with options or a question asked again goes to
        // the person (found in the real app: without this the question went round 8 times and then to the Manager).
        userAsks.push(need);
      } else if (r.kind === "escalate" && this.o.computer && need.kind !== "decision") {
        // With computer access the agent can look it up itself instead of waiting for the user.
        this.lookedUp.set(task.id, new Set([...(this.lookedUp.get(task.id) ?? []), key]));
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
    if (userAsks.length) { this.askUser(task, worker, userAsks); return USER_INPUT; }
    if (task.discovery && round === maxRounds) resolved.provided.push(`That was your last round of requests. ${FINAL_TURN}`);
    return null;
  }

  // The files a task asks for that another task writes and has not finished, when waiting for it is possible (it does not
  // wait for this task in turn). A question asked a second time counts too when it names such a file.
  private waitForOwners(task: PlanTask, needs: ContextNeed[], asked: Set<string>): { wait: { owner: PlanTask; file: string }[]; adopt: { owner: PlanTask; file: string }[] } {
    const { plan } = this.o;
    const before = new Set(ancestors(plan, task).map((t) => t.id));
    const finished = (id: string) => ["done", "unverified"].includes(this.status.get(id) ?? "") || (this.status.get(id) === "reviewing" && this.provisional.has(id));
    const out: { owner: PlanTask; file: string }[] = [];
    const adopt: { owner: PlanTask; file: string }[] = [];
    for (const need of needs) {
      const files = need.kind === "file" ? [need.ref.replace(new RegExp(`^${WORKSPACE_FILES}/`), "").replace(/#L\d.*$/, "")]
        : (need.kind === "question" || need.kind === "decision") && asked.has(needKey(need)) ? [...need.ref.matchAll(/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\.[A-Za-z][A-Za-z0-9]{0,5}\b/g)].map((m) => m[0]) : [];
      for (const f of files) {
        const file = safeRelativePath(f);
        const owner = file ? fileOwner(plan, file) : null;
        if (!file || !owner || owner.id === task.id || before.has(owner.id)) continue;
        if (ancestors(plan, owner).some((a) => a.id === task.id)) continue;
        if (["failed", "blocked", "stopped"].includes(this.status.get(owner.id) ?? "")) continue;
        const list = finished(owner.id) ? adopt : out;
        if (!list.some((o) => o.owner.id === owner.id)) list.push({ owner, file });
      }
    }
    return { wait: out, adopt };
  }

  // One project check, never two at once (they share the workspace and its node_modules). The install runs first when
  // package.json or its lock file changed since the last one.
  private runCheck(id: CheckId): Promise<CheckOutcome> {
    const runner = this.o.checks!;
    const { workspace } = this.o;
    const next = this.checkQueue.then(async () => {
      if (id !== "install" && availableChecks(workspace).includes("install")) {
        const stamp = ["package.json", "package-lock.json"].map((f) => readFiles(workspace, [f], 400_000)[0]?.content ?? "").join("\u0000");
        if (stamp !== this.installedFor) {
          const install = await runner.run("install", workspace);
          this.o.emit({ type: "check", check: "install", ok: install.ok, note: install.note, mode: runner.mode });
          if (!install.ok) return { ...install, id, note: `${install.note}, so ${id} did not run` };
          this.installedFor = stamp;
        }
      }
      const r = await runner.run(id, workspace);
      this.o.emit({ type: "check", check: id, ok: r.ok, note: r.note, mode: runner.mode });
      return r;
    });
    this.checkQueue = next.catch(() => undefined);
    return next;
  }

  // The author's own check of what it just delivered (step 1): the type check, limited to its own files, and the tests
  // when it writes tests. Evidence for the review either way.
  private async selfCheck(task: PlanTask, files: string[]): Promise<{ ran: string[]; failed: string[]; notes: string[] }> {
    const out = { ran: [] as string[], failed: [] as string[], notes: [] as string[] };
    if (!this.o.checks || task.open || !files.some((f) => /\.(m?[jt]sx?|cjs|cts|mts|json)$/i.test(f))) return out;
    const offered = availableChecks(this.o.workspace);
    const wanted: CheckId[] = [...(offered.includes("typecheck") ? ["typecheck" as const] : []), ...(offered.includes("test") && files.some((f) => /(^|\/)(tests?|__tests__)\/|\.(test|spec)\.[cm]?[jt]sx?$/i.test(f)) ? ["test" as const] : [])];
    for (const id of wanted) {
      const r = await this.runCheck(id);
      out.ran.push(id);
      // The type check counts only errors in this task's own files: another task may still be writing its part.
      const mine = id === "typecheck" && !r.ok ? errorsIn(r.output, files) : [];
      const failed = id === "typecheck" ? mine.length > 0 : !r.ok;
      const note = id === "typecheck" && !r.ok && !mine.length ? "typecheck clean in this task's files" : r.note;
      out.notes.push(note);
      this.checksRun.set(task.id, [...(this.checksRun.get(task.id) ?? []), { label: note, ok: !failed }].slice(-6));
      if (failed) out.failed.push(`--- ${id} (${r.note}) ---\n${id === "typecheck" ? mine.join("\n") : r.output}`);
    }
    return out;
  }

  // The project's tests on this computer (local checks), as one suite for the project folder.
  private async localTests(suites: TestSuite[]): Promise<TestResult> {
    const r = await this.runCheck("test");
    const counts = countResults(r.output);
    const state: TestResult["state"] = r.ok ? "passed" : r.code === null ? "not_run" : "failed";
    const files = suites.flatMap((s) => s.files);
    return { state, suites: [{ kind: "node", root: "", files, state, ...counts, output: r.output, note: r.note }], note: `the project: ${r.note} (run on this computer)` };
  }

  // What a worker is told about the checks it may ask for (only when they can run).
  private checksHint(): string {
    if (!this.o.checks) return "";
    const ids = availableChecks(this.o.workspace);
    if (!ids.length) return "";
    return `The project's checks can run on your work (${ids.join(", ")}): the app runs the type check, and the tests when you write tests, on what you deliver and sends failures back to you before review. You may also ask for one before delivering: <orqestra-need>[{"kind": "check", "ref": "typecheck", "why": "..."}]</orqestra-need>.`;
  }

  // Step 2: one continuing conversation per agent and kind of request (its work, its reviews) with the same fixed part,
  // so the provider reuses the earlier turns from its cache. Never two requests of one conversation at once (Claude Code
  // docs: concurrent resumes of one session can lose messages): a busy one means this request goes without. A
  // conversation that grew past SESSION_MAX_CHARS ends and a fresh one starts (every prompt carries its whole task).
  private sessionFor(agent: TeamAgent, kind: CallKind, adapter: ProviderAdapter, stable: string, chars: number): { key: string; id: string; resume: boolean } | null {
    if (this.o.sessions === false || !adapter.takesSession || (kind !== "worker" && kind !== "review")) return null;
    const key = `${agent.tool}:${agent.id}:${kind}:${createHash("sha256").update(stable).digest("hex").slice(0, 16)}`;
    let s = this.sessions.get(key);
    if (s?.busy) return null;
    if (s && s.chars + chars > SESSION_MAX_CHARS) { this.endSession(key); s = undefined; }
    if (!s) { s = { id: randomUUID(), tool: agent.tool, turns: 0, chars: 0, busy: false }; this.sessions.set(key, s); }
    s.busy = true;
    return { key, id: s.id, resume: s.turns > 0 };
  }

  private sessionDone(key: string, ok: boolean, chars: number): void {
    const s = this.sessions.get(key);
    if (!s) return;
    s.busy = false;
    // A failed or stopped request may have left the conversation half-written: the next one starts fresh.
    if (ok) { s.turns += 1; s.chars += chars; } else this.endSession(key);
  }

  private endSession(key: string): void {
    const s = this.sessions.get(key);
    this.sessions.delete(key);
    if (s && s.turns + (s.busy ? 1 : 0) > 0) void adapterOf(this.o.adapters, s.tool).endSession?.(s.id, this.o.cwd).catch(() => undefined);
  }

  // Step 2: the project documents the tasks work from (files two or more tasks reference in full and no task writes,
  // such as SPEC.md), put in every prompt's fixed part, so each request reuses them from the cache. Read again only when
  // one of them changed (a teammate's sync or the person's editor): a redo always sees the current version.
  private sharedDocs(): { path: string; content: string }[] {
    const { plan, workspace } = this.o;
    // Documents two or more tasks work from (a spec): one task's own reference stays with that task.
    const uses = new Map<string, number>();
    for (const t of plan.tasks) for (const f of new Set((t.handoff?.references ?? []).filter((r) => r.file && r.full).map((r) => r.file!))) uses.set(f, (uses.get(f) ?? 0) + 1);
    const names = [...uses].filter(([f, n]) => n >= 2 && !fileOwner(plan, f)).map(([f]) => f).sort();
    const stamp = JSON.stringify([...fileVersions(workspace, names)]);
    if (this.shared && this.sharedStamp === stamp) return this.shared;
    this.sharedStamp = stamp;
    const out: { path: string; content: string }[] = [];
    let total = 0;
    for (const f of names) {
      const [read] = readFiles(workspace, [f], SHARED_DOC_CHARS);
      if (!read || total + read.content.length > SHARED_DOC_CHARS) continue;
      total += read.content.length;
      out.push({ path: read.path, content: read.content });
    }
    this.shared = out;
    return out;
  }

  // Step 4, solo mode: one review of the whole job, after the integration and test checks, by one reviewer. Approved:
  // every task waiting for it is done. Not approved: the tasks whose files the problems name (else the last one) fix
  // them, and the reviewer re-checks the diff. At most MAX_FINAL_ROUNDS rounds; after that the tasks fail, never done.
  private async finalReview(): Promise<boolean> {
    this.finalDirty = false;
    const { plan, workspace } = this.o;
    const waiting = plan.tasks.filter((t) => this.soloPending.has(t.id) && this.status.get(t.id) === "reviewing");
    if (!waiting.length) return false;
    const last = waiting[waiting.length - 1]!;
    const builder = this.o.agents.find((a) => a.id === this.soloAgent) ?? this.o.agents.find((a) => a.id === this.holderOf.get(last.id)) ?? this.o.agents[0]!;
    const paths = [...new Set(waiting.flatMap((t) => this.outputs.get(t.id)?.files ?? []))];
    const files = readFiles(workspace, paths, Number.MAX_SAFE_INTEGER).map((f) => ({ path: f.path, content: f.content }));
    const whole: PlanTask = { id: "whole-job", title: "The whole job", role: last.role, goal: plan.goal, dependsOn: [], deliverables: files.map((f) => f.path),
      handoff: { deliverable: plan.goal, decisions: [], rules: [], findings: [], references: [], acceptance: waiting.flatMap((t) => t.handoff?.acceptance ?? []).slice(0, 24), verify: "" } };
    const reviewer = this.reviewersFor(last, builder, 1).reviewers[0];
    if (!reviewer) {
      for (const t of waiting) { this.soloPending.delete(t.id); this.set(t, "unverified", null, 0, "No reviewer in the team, so the whole job was not checked."); }
      return false;
    }
    const recheck = this.finalRounds > 0;
    const changes = files.map((f) => {
      const before = this.finalSeen.get(f.path.toLowerCase());
      return { path: f.path, content: f.content, diff: before === undefined ? null : unifiedDiff(f.path, before, f.content), isNew: before === undefined };
    }).filter((c) => !recheck || c.isNew || this.finalSeen.get(c.path.toLowerCase()) !== c.content);
    const evidence = [
      `Delivered by ${builder.name}: ${files.map((f) => f.path).join(", ")}.`,
      ...waiting.flatMap((t) => this.checksRun.get(t.id) ?? []).slice(-6).map((c) => `Check ${c.label} run by the app: ${c.ok ? "passed" : "failed"}.`),
      ...(this.integration ? [`Integration check: ${this.integration.note}`] : []),
      ...(this.tests ? [`The project's tests: ${this.tests.note}`] : []),
    ];
    const resolved = { handoff: whole.handoff!, attachments: [], earlier: waiting.map((t) => `Task ${t.id} (${t.title}): ${this.outputs.get(t.id)?.summary ?? ""}`), problems: [], provided: [], dependents: [], shared: this.sharedDocs() };
    this.o.emit({ type: "task", taskId: last.id, status: "reviewing", agentId: reviewer.id, attempt: this.finalRounds + 1, note: recheck ? "One review of the whole job: re-checking the fixes" : "One review of the whole job" } as TeamEvent);
    const parts = reviewPromptParts(plan, whole, reviewer, builder, changes, resolved, evidence, undefined, [], ["review"], this.finalNotes, [], recheck);
    let text: string;
    try {
      text = await this.ask(reviewer, parts, { taskId: last.id, kind: "review", attempt: this.finalRounds + 1 });
    } catch (error) {
      if (error instanceof Stopped) throw error;
      for (const t of waiting) { this.soloPending.delete(t.id); this.set(t, "unverified", null, 0, `The review of the whole job could not run: ${(error as Error).message}`.slice(0, 300)); }
      return false;
    }
    const review = parseReview(text);
    this.o.emit({ type: "review", taskId: last.id, reviewerId: reviewer.id, approved: review.approved, problems: review.problems });
    for (const f of files) this.finalSeen.set(f.path.toLowerCase(), f.content);
    if (review.approved) {
      for (const t of waiting) { this.soloPending.delete(t.id); this.set(t, "done", this.holderOf.get(t.id) ?? null, 0, `Approved by ${reviewer.name} in one review of the whole job.`); }
      return false;
    }
    this.finalRounds += 1;
    this.finalNotes = [...this.finalNotes, ...review.problems.map((p) => `Round ${this.finalRounds} (${reviewer.name}): ${p}`)].slice(-12);
    const named = (t: PlanTask) => (this.outputs.get(t.id)?.files ?? []).some((f) => review.problems.some((p) => p.includes(f) || p.includes(f.split("/").pop()!)));
    const owners = waiting.filter(named);
    const fix = owners.length ? owners : [last];
    if (this.finalRounds > MAX_FINAL_ROUNDS || this.outOfBudget() || this.stopped) {
      for (const t of waiting) { this.soloPending.delete(t.id); this.set(t, "failed", null, 0, review.problems[0] ?? "Not approved.", { kind: "review_rejected", title: `${reviewer.name} did not approve the whole job.`, detail: review.problems.join(" ") || "Not approved.", findings: review.problems, reviewer: reviewer.name }); }
      return false;
    }
    for (const t of fix) {
      const own = readFiles(workspace, this.outputs.get(t.id)?.files ?? [], Number.MAX_SAFE_INTEGER).map((f) => ({ path: f.path, content: f.content }));
      this.carry.set(t.id, { problems: [`${reviewer.name} reviewed the whole job and did not approve it:`, ...review.problems, "Fix what concerns your files; keep the rest as it is."], files: own });
      this.soloPending.delete(t.id);
      this.set(t, "waiting", null, 0, `The review of the whole job found problems: ${review.problems[0] ?? "Not approved."}`.slice(0, 300));
    }
    return true;
  }

  private indexHandoff(agent: TeamAgent, resolved: ResolvedHandoff, loaded: LoadedSkill[] = []): ResolvedHandoff {
    const notes = resolved.indexNotes ?? [];
    const folderNotes = resolved.folderNotes?.filter((note) => note.agentId === agent.id) ?? [];
    const capabilityNotes = resolved.capabilityNotes?.filter((note) => note.agentId === agent.id) ?? [];
    if (!notes.length && !folderNotes.length && !capabilityNotes.length) return resolved;
    const mayRead = this.mayReadWorkspace(agent);
    const external = new Map((mayRead ? this.o.indexSources?.(agent, true) ?? [] : []).map((source) => [source.id, source.resources]));
    const provided = [...resolved.provided];
    for (const note of capabilityNotes) {
      const current = this.team().find((member) => member.id === agent.id);
      const task = this.o.plan.tasks.find((candidate) => candidate.id === note.taskId);
      if (!current || !task) continue;
      const allowed = this.canUseCapability(task, current, note.ref);
      if (!allowed || this.capabilityVersion(current, note.ref, allowed) !== note.version) continue;
      const duplicate = loaded.some(({ id, instructions }) => id === note.skillInstructions &&
        note.content.slice(note.content.indexOf("\n") + 1) === instructions.slice(0, 12_000));
      provided.push(duplicate ? note.ref + " instructions are already included." : note.content);
    }
    for (const note of folderNotes) {
      const current = this.team().find((member) => member.id === agent.id);
      const task = this.o.plan.tasks.find((candidate) => candidate.id === note.taskId);
      if (current && task) provided.push(this.folderViewText(task, current, note.ref, note.review));
    }
    for (const note of notes) {
      const resources = note.workspaceId === "app" && mayRead ? this.o.virtualResources : external.get(note.workspaceId);
      if (note.file && (!resources || resources.listResources(new Set([note.file.path]))[0]?.stamp !== note.file.stamp)) {
        throw new Error(INDEX_EVIDENCE_REFUSED);
      }
      if (resources) provided.push(note.content);
    }
    return { ...resolved, provided };
  }

  // The project files a task may read on request that it does not write itself (other agents' work and the person's
  // files; never a file a later task will write), at most 60, without installed packages.
  private projectFilesFor(task: PlanTask): string[] {
    const own = new Set(task.deliverables.map((f) => f.toLowerCase()));
    const existing = listFiles(this.o.workspace, 2000).filter((f) => !own.has(f.toLowerCase()) && !/(^|\/)(node_modules|\.deps|\.git|__pycache__|\.venv|venv)(\/|$)/.test(f));
    return [...discoverableWorkspaceFiles(this.o.plan, task, existing)].slice(0, 60);
  }

  private discoverySources(task: PlanTask, agent: TeamAgent, review = false, appOnly = false): IndexSource[] {
    const resources = this.o.virtualResources;
    if (!resources || task.open || !this.mayReadWorkspace(agent)) return [];
    const plan = this.o.plan;
    const paths = discoverableWorkspaceFiles(plan, task, task.discovery && !review
      ? indexableWorkspaceFiles(this.o.workspace) : readablePaths(plan, task));
    return [{ id: "app", resources, paths }, ...(review || appOnly ? [] : this.o.indexSources?.(agent) ?? [])];
  }

  private resourceHint(task: PlanTask, agent: TeamAgent, resolved: ResolvedHandoff, review = false): string {
    const current = this.team().find((member) => member.id === agent.id);
    if (!current) return "";
    const sources = this.discoverySources(task, current, review, !task.discovery);
    if (!sources.length) return "";
    const listed = new Set([...resolved.attachments.map(({ path }) => path), ...task.deliverables,
      ...(task.handoff?.references ?? []).flatMap(({ file }) => file ? [file] : [])].map((file) => file.toLowerCase()));
    const priorEvidence = resolved.provided.join("\n");
    const eligible = sources.map((source) => ({
      ...source, paths: source.id === "app" ? new Set([...source.paths].filter((file) => !listed.has(file.toLowerCase()))) : source.paths,
    }));
    const mission = [task.title, task.goal, ...(task.handoff?.acceptance ?? [])].join(" ");
    const scope = task.deliverables.length + (task.extra?.length ?? 0) + (task.handoff?.references.length ?? 0);
    const limit = scope >= 6 && contextBudget([current], this.limits.contextChars) >= 12_000 ? 8 : 4;
    const refs = this.resourceIndex.search(eligible, "path:" + mission)
      .map(({ ref }) => ref).filter((ref) => !priorEvidence.includes(ref)).slice(0, limit);
    if (task.discovery && !review) {
      return [
        "Local Resource Index: use a search need for /index/path:<term>, /index/text:<term>, /index/symbol:<name>, /index/deps:<file> or /index/tests:<file>. Use a file need for a returned reference.",
        ...(refs.length ? ["Relevant file references: " + refs.join(", ")] : []),
      ].join("\n");
    }
    return refs.length ? "Relevant file references (request only if needed): " + refs.join(", ") : "";
  }

  private capabilityHint(task: PlanTask, agent: TeamAgent, hasSkills = false): string {
    const current = this.team().find((member) => member.id === agent.id);
    if (!current || task.open) return "";
    const assigned = task.handoff?.tools ?? [];
    const entries = assigned.length || this.o.computer
      ? this.capabilityState(task, current).entries.filter((entry) => entry.available)
      : [];
    const hints = entries.filter((entry) => assigned.includes(entry.ref)).slice(0, 4).map((entry) => {
      const usage = entry.kind === "resource" ? "file need" : entry.origin === "app" ? "check need (fixed arguments)" : "file need " + entry.ref + "/schema if needed, then check need";
      return entry.ref + " (" + entry.name + "; " + usage + ")";
    });
    return [
      ...(hints.length ? ["Assigned capabilities: " + hints.join(", ")] : []),
      ...(entries.some((entry) => entry.origin === "app" && !assigned.includes(entry.ref)) ? ["Approved checks: request /tools with a file need."] : []),
      ...(hasSkills ? ["Additional assigned skill resources: file need /skills."] : []),
    ].join("\n");
  }
  private workspaceStamps(paths: ReadonlySet<string>): Map<string, string> {
    return new Map(this.o.virtualResources?.listResources(paths)
      .map(({ path, stamp }) => [path.slice(WORKSPACE_FILES.length + 1), stamp]));
  }

  private relatedDecisions(task: PlanTask, agent: TeamAgent): UserQuestion[] {
    const { decisions, projectId, virtualResources } = this.o;
    if (!decisions || !projectId) return [];
    const scope = new Set(readablePaths(this.o.plan, task));
    const query = [task.title, task.goal, ...scope].join(" ");
    return relevantDecisions(decisions.decided(projectId).filter((q) => decisions.get(projectId, q.key) === q), query, (q) => {
      const paths = Object.keys(q.basis);
      if (!paths.length) return true;
      if (!virtualResources || !this.mayReadWorkspace(agent) || !paths.every((file) => scope.has(file) && q.basis[file])) return false;
      const allowed = new Set(paths);
      const references = virtualResources.listResources(allowed);
      return references.length === paths.length && references.every((file) => {
        const version = q.basis[file.path.slice(WORKSPACE_FILES.length + 1)];
        return Boolean(version && virtualResources.readResource(file, allowed, 1, { version }));
      });
    });
  }

  private decisionsCurrent(versions: Record<string, number> = {}): boolean {
    const { decisions, projectId } = this.o;
    return Object.entries(versions).every(([key, version]) => {
      const current = projectId ? decisions?.get(projectId, key) : undefined;
      return current?.status === "answered" && current.visibility === "project" && decisionVersion(current) === version;
    });
  }

  private memoriesFor(task: PlanTask, agent: TeamAgent, ref?: string) {
    const { projectId, memory, virtualResources } = this.o;
    if (!projectId || !memory || !virtualResources || !this.mayReadWorkspace(agent)) return [];
    const scope = new Set(readablePaths(this.o.plan, task));
    const candidates = memory(projectId).filter((result) => isVerified(result) && result.memory?.projectId === projectId &&
      this.decisionsCurrent(result.memory.decisionVersions) &&
      (!ref || memoryRef(result) === ref))
      .map((result) => ({ result, score: memoryMatch(result, task, agent, scope) }))
      .filter(({ score }) => score > 0).sort((a, b) => b.score - a.score).slice(0, 8);
    if (!candidates.length) return [];
    const stamps = this.workspaceStamps(new Set(candidates.flatMap(({ result }) => result.memory!.sources.map(({ path }) => path))));
    const chosen = new Map<string, (typeof candidates)[number]["result"]>();
    for (const { result } of candidates) {
      const entry = result.memory!;
      if (!entry.sources.every(({ path, stamp }) => stamps.get(path) === stamp)) continue;
      const key = entry.category + ":" + entry.sources.map(({ path }) => path).sort().join(",");
      if (!chosen.has(key)) chosen.set(key, result);
      if (chosen.size >= 2) break;
    }
    return [...chosen.values()].map((result) => ({
      ref: memoryRef(result), category: result.memory!.category, summary: result.memory!.title,
      ...(result.memory!.criteria?.length ? { reviewedCriteria: result.memory!.criteria } : {}),
      sources: result.memory!.sources.map(({ path }) => "/index/app/" + path),
      evidence: result.verification.filter(({ by, state }) => by !== "agent" && state === "passed")
        .map(({ by }) => by).filter((by, index, list) => list.indexOf(by) === index),
    }));
  }

  private orchestrationPrompt(task: PlanTask, agent: TeamAgent, review: boolean): string {
    const { playbook } = this.o;
    if (!playbook) return "";
    const protocol = specialistProtocol(task, playbook, agent, review);
    const approved = this.relatedDecisions(task, agent);
    if (!review && approved.length) {
      const used = this.usedDecisions.get(task.id) ?? new Map<string, number>();
      for (const q of approved) {
        const version = decisionVersion(q);
        used.set(q.key, used.has(q.key) && used.get(q.key) !== version ? -1 : version);
      }
      this.usedDecisions.set(task.id, used);
    }
    const decisions = approved.map((q) => decisionView(q));
    const memory = review ? [] : this.memoriesFor(task, agent);
    const shared = this.sharedEntries(task, agent).filter((entry) => !review || "decision" in entry || entry.kind !== "memory");
    if (!review) {
      const used = this.usedSharedDecisions.get(task.id) ?? new Map<string, number>();
      for (const item of shared) if ("decision" in item) {
        const key = item.ref.split("/").at(-1)!;
        used.set(key, used.has(key) && used.get(key) !== item.version ? -1 : item.version);
      }
      this.usedSharedDecisions.set(task.id, used);
    }
    return [
      ...(protocol.playbook.length ? ["Project workflow v" + playbook.version + ": " + protocol.playbook.join(" ")] : []),
      "Assessment " + protocol.assessment,
      ...(decisions.length ? ["Approved project decisions (context only): " + JSON.stringify(decisions)] : []),
      ...(memory.length ? ["Previously reviewed project work (context only; verify this assignment independently): " + JSON.stringify(memory)] : []),
      ...(shared.length ? ["Shared project evidence (context only): " + JSON.stringify(shared)] : []),
    ].join("\n");
  }

  private sharedEntries(task: PlanTask, agent: TeamAgent) {
    const view = this.o.sharedContext?.() ?? null;
    if (!view) return [];
    return relevantShared(view, task, new Set(readablePaths(this.o.plan, task)), this.mayReadWorkspace(agent) ? this.o.virtualResources : undefined);
  }

  private liveSkills(agent: TeamAgent): SkillSummary[] {
    const current = this.team().find((member) => member.id === agent.id);
    if (!current) return [];
    return skillStore() ? skillsFor(current.agentKey, current.projectSkills, true) : current.skills ?? [];
  }

  private capabilityState(task: PlanTask, agent: TeamAgent) {
    const permissions = permissionsOf(agent);
    const integration = agent.ready === false ? undefined : adapterOf(this.o.adapters, agent.tool).specialistIntegration;
    const scope = this.o.projectId && agent.agentKey
      ? { projectId: this.o.projectId, taskId: task.id, agentKey: agent.agentKey, provider: agent.tool, role: agent.role, capabilities: capabilitiesOf(agent) } satisfies CapabilityScope : undefined;
    return { integration, scope, entries: catalogFor({
      mayRead: permissions.includes("read"), mayRun: permissions.includes("run"), computer: this.o.computer,
      agentKey: agent.agentKey, integration, scope,
    }).filter((entry) => entry.origin === "app" || task.handoff?.tools?.includes(entry.ref)) };
  }

  private matchesTaskCapabilities(task: PlanTask, agent: TeamAgent): boolean {
    const skills = task.handoff?.requiredSkills ?? [];
    if (skills.length && !skills.every((id) => this.liveSkills(agent).some((skill) => skill.id === id))) return false;
    const tools = task.handoff?.tools ?? [];
    if (!tools.length) return true;
    const entries = this.capabilityState(task, agent).entries;
    return tools.every((ref) => entries.some((entry) => entry.ref === ref && entry.available));
  }

  private canUseCapability(task: PlanTask, agent: TeamAgent, ref: string): CapabilityEntry | true | undefined {
    if (ref.startsWith("/skills/")) {
      return this.liveSkills(agent).some((skill) => skill.id === ref.split("/")[2]) || undefined;
    }
    const entry = this.capabilityState(task, agent).entries.find((item) => item.ref === ref);
    return entry?.available ? entry : undefined;
  }

  private capabilityVersion(agent: TeamAgent, ref: string, entry: CapabilityEntry | true): string | undefined {
    return entry === true ? this.liveSkills(agent).find((skill) => skill.id === ref.split("/")[2])?.version : entry.version;
  }

  private async answerCapabilityNeed(task: PlanTask, agent: TeamAgent, need: ContextNeed, resolved: ResolvedHandoff): Promise<boolean> {
    const search = need.kind === "search" ? /^\/index\/(skills|tools|resources):(.*)$/.exec(need.ref) : null;
    if (search) {
      const namespace = search[1] === "resources" ? "resources/connectors" : search[1];
      this.giveFolderResult(task, agent, { ...need, ref: `/${namespace}/search/${search[2]}` }, resolved);
      return true;
    }
    const ref = need.ref;
    if (need.kind === "file" && /^\/(?:skills|tools|resources\/connectors)(?:\/search\/.*)?$/.test(ref)) {
      this.giveFolderResult(task, agent, need, resolved);
      return true;
    }
    const schema = need.kind === "file" && ref.startsWith("/tools/") && ref.endsWith("/schema");
    const connector = need.kind === "file" && /^\/resources\/connectors\/[\w-]+$/.test(ref);
    const check = need.kind === "check" && /^\/tools\/[\w-]+$/.test(ref);
    const skill = need.kind === "file" && /^\/skills\/[a-z\d-]+(?:\/(?!search\/).+)?$/.test(ref) && !ref.startsWith("/skills/search/");
    if (!schema && !connector && !check && !skill) return false;
    const current = this.team().find((member) => member.id === agent.id);
    const key = schema ? ref.slice(0, -"/schema".length) : ref;
    const allowed = current && this.canUseCapability(task, current, key);
    let content: string | null = null;
    try {
      if (current && allowed === true) {
        const [, , id, ...parts] = ref.split("/");
        const info = this.liveSkills(current).find((item) => item.id === id)!;
        const store = skillStore();
        content = parts.length === 0 ? JSON.stringify({ ...info, resources: store?.resources(info.id).map((file) => `/skills/${info.id}/${file}`) ?? [] })
          : parts.join("/") === "instructions" ? (this.o.loadSkill ?? loadSkill)(info.id)?.instructions ?? null
          : store?.resource(info.id, parts.join("/")) ?? null;
      } else if (current && typeof allowed === "object") {
        const { integration, scope } = this.capabilityState(task, current);
        if (schema) {
          const value = allowed.origin === "app" ? FIXED_CHECK_SCHEMA : scope ? integration?.schema(scope, allowed.id) : undefined;
          content = value === undefined ? null : JSON.stringify(value);
        } else if (allowed.origin === "app" && check) {
          content = await this.computerNeed(task, current, { ...need, ref: allowed.id });
        } else if (scope && integration) {
          resolved.externalEvidence = true;
          const result = await integration.use(scope, allowed.id);
          if (check) this.checksRun.set(task.id, [...(this.checksRun.get(task.id) ?? []), { label: allowed.name, ok: result.ok }].slice(-6));
          content = result.ok ? result.text : "The approved capability reported a failure.";
        }
      }
    } catch { /* No configuration, credentials or provider error body enters a prompt. */ }
    const version = current && allowed ? this.capabilityVersion(current, key, allowed) : undefined;
    if (content !== null) (resolved.capabilityNotes ??= []).push({
      taskId: task.id, agentId: agent.id, ref: key, ...(version ? { version } : {}),
      ...(skill && ref.endsWith("/instructions") ? { skillInstructions: ref.split("/")[2]! } : {}), content: `--- ${ref} ---\n${content.slice(0, 12_000)}`,
    });
    else resolved.provided.push("Not given: that capability is unavailable or not permitted for this task.");
    return true;
  }

  private giveFolderResult(task: PlanTask, agent: TeamAgent, need: ContextNeed, resolved: ResolvedHandoff, review = false): void {
    const current = this.team().find((member) => member.id === agent.id);
    if (!current) {
      resolved.provided.push("Not given: that folder is unavailable to this agent.");
      return;
    }
    const ref = need.ref;
    if (ref.startsWith(`${PROJECT_VIEW}/`) || ref.startsWith(RESOURCE_INDEX)) {
      const file = normalizeFolderRef(ref);
      this.giveIndexResult(task, current, { ...need, ref: file }, resolved, review);
      return;
    }
    (resolved.folderNotes ??= []).push({ agentId: current.id, taskId: task.id, ref, review });
  }

  private folderViewText(task: PlanTask, current: TeamAgent, ref: string, review: boolean): string {
    const sources = this.o.virtualResources && !task.open && this.mayReadWorkspace(current);
    const skills = this.liveSkills(current)
      .map(({ id, name }) => ({ id, name }));
    const tools = this.capabilityState(task, current).entries.filter(({ kind }) => kind === "tool").map((entry) => ({ id: entry.id, label: entry.name }));
    const matches = /^\/(skills|tools|resources\/connectors)(?:\/search\/(.*))?$/.exec(ref);
    if (matches) {
      const [, kind, query] = matches;
      const taskRefs = task.handoff?.tools ?? [];
      const skills = this.liveSkills(current).map((skill) => ({
        ...skill, ref: `/skills/${skill.id}`, installed: true, assigned: true, available: true,
        required: task.handoff?.requiredSkills?.includes(skill.id) ?? false,
      }));
      const entries = kind === "skills" ? skills : this.capabilityState(task, current).entries
        .filter((entry) => entry.kind === (kind === "tools" ? "tool" : "resource"))
        .map((entry) => ({ ...entry, installed: true, assigned: true, required: taskRefs.includes(entry.ref) }));
      return `${ref}\n${JSON.stringify(searchCapabilities(entries, query ?? ""))}`;
    }
    const { playbook } = this.o;
    if (playbook) {
      const shared = this.o.sharedContext?.() ?? null;
      if (shared && (ref === "/orchestration/shared" || ref === "/orchestration/shared/playbook" ||
        ref.startsWith("/memory/shared") || ref.startsWith("/shared/resources") || ref.startsWith("/shared/decisions/vf7."))) {
        const entries = this.sharedEntries(task, current);
        const currentBook = sharedBook(shared);
        const value = ref === "/orchestration/shared/playbook" && currentBook?.version === playbook.version
          ? orchestrationResource(PLAYBOOK_REF, task, playbook, this.results.get(task.id), current, review)
          : ref === "/orchestration/shared" ? {
            status: shared.status, version: currentBook?.version ?? null, pinnedVersion: playbook.version,
            resources: entries.map(({ ref }) => ref),
          } : ref === "/memory/shared" || ref === "/shared/resources"
            ? entries.filter((entry) => entry.ref.startsWith(ref + "/")).map(({ ref }) => ref)
            : entries.find((entry) => entry.ref === ref) ?? null;
        return value === null ? "Not given: that resource is unavailable to this task." : ref + "\n" + JSON.stringify(value);
      }
      const related = ref === DECISIONS_REF || ref.startsWith(DECISIONS_REF + "/") ? this.relatedDecisions(task, current) : [];
      const dependency = ref.startsWith("/tasks/") && !ref.includes("/", "/tasks/".length)
        ? ancestors(this.o.plan, task).find(({ id }) => ref === "/tasks/" + id) : undefined;
      const value = dependency ? {
        id: dependency.id, status: this.status.get(dependency.id) ?? "waiting",
        verified: Boolean(this.results.get(dependency.id) && isVerified(this.results.get(dependency.id)!)),
        ...(sources ? { files: (this.outputs.get(dependency.id)?.files ?? []).map((file) => "/index/app/" + file) } : {}),
      } : ref === MEMORY_REF ? this.memoriesFor(task, current).map(({ ref, category }) => ({ ref, category }))
        : ref.startsWith(MEMORY_REF + "/") ? this.memoriesFor(task, current, ref)[0] ?? null
        : ref === DECISIONS_REF ? related.map(({ key }) => decisionRef(key))
        : ref.startsWith(DECISIONS_REF + "/") ? related.filter(({ key }) => decisionRef(key) === ref).map((q) => decisionView(q))[0] ?? null
        : ref === "/tasks/" + task.id + "/handoff" ? {
          task: task.id, dependsOn: task.dependsOn.map((id) => "/tasks/" + id), deliverables: sources ? task.deliverables : [],
          handoff: this.visibleShares(task).map(({ from, topic, version }) => ({ taskId: from, topic, version })),
          result: "/tasks/" + task.id + "/assessment",
        } : orchestrationResource(ref, task, playbook, this.results.get(task.id), current, review);
      if (value !== undefined) return value === null ? "Not given: that resource is unavailable to this task." : ref + "\n" + JSON.stringify(value);
    }
    const output = readAgentFolder(ref, {
      actor: current,
      task: { id: task.id, title: task.title, role: task.role, status: this.status.get(task.id) ?? "waiting", dependsOn: task.dependsOn },
      context: { goal: task.goal, acceptance: task.handoff?.acceptance ?? [], ...(task.handoff?.verify ? { verify: task.handoff.verify } : {}),
        ...(playbook ? { assessment: "/tasks/" + task.id + "/assessment", handoff: "/tasks/" + task.id + "/handoff" } : {}) },
      ...(sources ? {
        listProject: () => {
          const app = this.discoverySources(task, current, review, true)[0];
          return app?.resources.listResources(app.paths).slice(0, 12).map(({ path, stamp }) => ({ ref: `${PROJECT_VIEW}${path.slice(WORKSPACE_FILES.length)}`, stamp })) ?? [];
        },
        listResources: () => [{ workspaceId: "app", ref: "/index/app/" },
          ...(review ? [] : this.o.indexSources?.(current, true) ?? []).map(({ id }) => ({ workspaceId: id, ref: `/index/${id}/` })), ...(this.capabilityState(task, current).entries.some((entry) => entry.kind === "resource") ? [{ ref: "/resources/connectors" }] : [])],
      } : {}),
      skills, tools, shared: this.visibleShares(task).slice(0, 8).map(({ from, topic }) => ({ taskId: from, topic })),
      orchestration: (path) => {
        const roles = this.roleIndex();
        const view = roles.read(path, { taskId: task.id,
          requesterCapabilities: { skills: this.liveSkills(current).slice(0, 8).map((skill) => skill.id),
            availableTools: this.capabilityState(task, current).entries.filter((entry) => entry.kind === "tool" && entry.available).slice(0, 8).map(({ ref }) => ref) },
          eligible: roles.candidates(task, needsOf(task), (member) => this.matchesTaskCapabilities(task, member))
          .filter((member) => member.ready !== false && !this.exhausted.has(member.tool)).map((member) => member.id) });
        return playbook && path === "/orchestration/index" ? {
          ...view as object, playbook: PLAYBOOK_REF, workflows: WORKFLOW_REF, distribution: DISTRIBUTION_REF,
          assessment: ASSESSMENT_REF, tasks: "/tasks", handoff: "/tasks/" + task.id + "/handoff",
          decisions: DECISIONS_REF, ...(sources ? { memory: MEMORY_REF } : {}),
          ...(this.o.sharedContext?.() ? { shared: "/orchestration/shared" } : {}),
        } : view;
      },
    });
    return output === null ? "Not given: that folder is unavailable to this agent." : `${ref}\n${JSON.stringify(output)}`;
  }

  private giveIndexResult(task: PlanTask, agent: TeamAgent, need: ContextNeed, resolved: ResolvedHandoff, review = false): void {
    const sources = this.discoverySources(task, agent, review);
    if (need.kind === "search") {
      const hits = this.resourceIndex.search(sources, need.ref.slice(RESOURCE_INDEX.length));
      if (!hits.length) resolved.provided.push("No available resource matched.");
      for (const workspaceId of new Set(hits.map((hit) => hit.resource.workspaceId))) {
        (resolved.indexNotes ??= []).push({ workspaceId,
          content: `Local resource matches:\n${formatIndexHits(hits.filter((hit) => hit.resource.workspaceId === workspaceId))}` });
      }
      if (hits.length) resolved.virtualReads = true;
      return;
    }
    const read = this.resourceIndex.read(sources, need.ref, Math.min(12_000, contextBudget([agent], this.limits.contextChars)));
    if (!read) {
      resolved.provided.push("Not given: the requested resource is unavailable to this task.");
      return;
    }
    resolved.virtualReads = true;
    if (read.workspaceId === "app") {
      const reads = this.readSeen.get(task.id) ?? new Map<string, string | null>();
      if (!reads.has(read.relative)) reads.set(read.relative, read.version);
      this.readSeen.set(task.id, reads);
    }
    (resolved.indexNotes ??= []).push({ workspaceId: read.workspaceId, file: { path: read.relative, stamp: read.stamp },
      content: `--- ${need.ref} ---\n${read.content}` });
  }

  // A read of a granted folder or an approved check. Without access it is refused and noted; the
  // permission is checked by main/access at this moment, so a revoke during the run applies at once.
  private async computerNeed(task: PlanTask, agent: TeamAgent, need: ContextNeed): Promise<string> {
    const gate = this.o.computer;
    const current = this.team().find((member) => member.id === agent.id);
    const r = need.kind === "check" && (!current || !permissionsOf(current).includes("run"))
      ? { ok: false as const, message: "This agent may not run checks." }
      : !gate ? { ok: false as const, message: "No computer access in this project." }
      : need.kind === "check" ? await gate.check(agent.agentKey, agent.name, need.ref)
      : need.kind === "search" ? gate.search(agent.agentKey, agent.name, need.ref)
      : gate.read(agent.agentKey, agent.name, need.ref);
    if (this.stopped) throw new Stopped();
    if (r.ok && need.kind === "check") {
      const code = /Exit code (-?\d+)/.exec(r.content)?.[1];
      this.checksRun.set(task.id, [...(this.checksRun.get(task.id) ?? []), { label: r.label.replace(/^the check /, ""), ok: code === "0" }].slice(-6));
    }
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
    // A run starts once (a repeated start, for example after a reconnect, never runs its tasks twice).
    if (this.begun) throw new Error("This run has already started.");
    this.begun = true;
    const agents = this.team();
    // A task that needs capabilities no single agent has together is split into parts the team can do (splitForTeam),
    // before anything is assigned, so no task waits for an agent that could never take it.
    const fitted = splitForTeam(this.o.plan, agents);
    if (fitted.adjusted.length) {
      this.o.plan = fitted.plan;
      this.notices.push(`Split to fit the team: ${fitted.adjusted.join("; ")}`);
    }
    const { plan, emit } = this.o;
    const assignments = plan.tasks.map((t) => {
      const agent = this.candidates(t)[0];
      return { id: t.id, title: t.title, role: t.role, agentId: agent?.id ?? "", agentName: agent?.name ?? "", deliverables: t.deliverables };
    });
    emit({ type: "run-started", tasks: assignments });
    // Dependencies the engine adds itself (dependencies.ts): when the plan was parsed, and again here for a plan built
    // any other way. Each one is logged with its reason.
    for (const d of [...(plan.addedDependencies ?? []), ...enforceDependencies(plan).added]) {
      emit({ type: "dependency-added", taskId: d.taskId, dependsOn: d.dependsOn, file: d.file, reason: d.reason });
    }
    // Step 4: the team size fits the task. Solo: the tasks one after another, preferably by one builder.
    if (this.o.mode && !this.mode) {
      this.mode = chooseMode(plan, this.o.mode);
      emit({ type: "mode", mode: this.mode.mode, why: this.mode.why, source: this.mode.source, shape: this.mode.shape });
      if (this.mode.mode === "solo") chainInOrder(plan);
    }
    // No qualified agent for a task (capability or permission, phase 3): that task is blocked with what is missing, and
    // so are the tasks that wait for it (the scheduler marks them). Independent tasks run (phase 5). The Manager never
    // does the work instead; it is asked to decide (re-plan or ask the person) once, when the run has nothing else to do.
    const lacking = unassignable(plan, agents);
    this.lastTeam = teamSignature(agents);
    for (const t of plan.tasks) {
      const gap = lacking.find((u) => u.task.id === t.id);
      if (t.coordinationDeferred) this.set(t, "blocked", null, 0, t.coordinationDeferred, {
        kind: "reservation", title: t.coordinationDeferred, detail: "Retry when the shared dependency or reservation clears.",
      }, t.dependsOn.some((id) => plan.tasks.some((before) => before.id === id && before.coordinationDeferred)) ? "dependency" : "own");
      else if (gap) this.set(t, "blocked", null, 0, gap.missing, { kind: "agent_missing", title: `No agent in the team may do this task (${t.title}). ${gap.missing}`, detail: gap.missing, role: t.role });
      else this.set(t, "waiting", null, 0);
    }
    if (lacking.length) this.notices.push(`No agent in the team may do: ${lacking.map((u) => `${u.task.title} (${u.missing.replace(/\.$/, "")})`).join("; ")}. Add or change an agent, then Retry`);
    await this.schedule();
  }

  // Retry (run card): runs one failed or blocked task again, with the agents as they are now, and
  // then the tasks that were waiting for it. Finished tasks keep their output and never run again.
  async retry(taskIds: string | string[], agents: TeamAgent[], writeGuard?: { authorize(paths: string[]): Promise<void> }, options: { switchTo?: string } = {}): Promise<void> {
    const { plan } = this.o;
    if (this.active_) throw new Error("The team is still working on this run.");
    // Several tasks at once: the ones an answer from the person was waiting for (phase 6).
    const ids = Array.isArray(taskIds) ? taskIds : [taskIds];
    const taskId = ids[0]!;
    for (const other of ids.slice(1)) if (!["failed", "blocked", "stopped"].includes(this.status.get(other) ?? "")) throw new Error("Only a task that failed or is blocked can be retried.");
    const task = plan.tasks.find((t) => t.id === taskId);
    if (!task) throw new Error("Unknown task.");
    if (!["failed", "blocked", "stopped"].includes(this.status.get(taskId) ?? "")) throw new Error("Only a task that failed or is blocked can be retried.");
    const lacking = unassignable({ ...plan, tasks: [task] }, agents);
    if (lacking.length) throw new Error(lacking[0]!.missing);
    if (options.switchTo) {
      const to = withoutManager(agents).find((a) => a.id === options.switchTo);
      if (!to || to.role !== task.role || !qualifies(to, needsOf(task)) || !this.matchesTaskCapabilities(task, to)) throw new Error("That backup agent does not have this task's role, capability or permission.");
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
    // Likewise a fresh cost budget, counted from what the run has spent so far (the person asked for the retry).
    if (this.o.budget) this.o.budget = { maxMicros: this.o.budget.maxMicros, spentMicros: -this.micros };
    // The task, and every task that waited for it (directly or through others) or never started
    // because the run halted. Tasks blocked for their own reasons stay as they are.
    const again = new Set(ids);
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
        if (this.teamDirty && !this.stopped) this.reopenForTeam();
        if (!this.stopped && !failure) this.reopenRechecks(running);
        // Ready for a dependent: finished, or delivered and under review (the review runs alongside; see provisional).
        const finished = (id: string) => ["done", "unverified"].includes(this.status.get(id) ?? "") || (this.status.get(id) === "reviewing" && this.provisional.has(id));
        for (const t of plan.tasks) {
          const failedDeps = t.dependsOn.filter((d) => ["failed", "blocked", "stopped"].includes(this.status.get(d) ?? ""));
          if (!this.stopped && ["waiting", "queued"].includes(this.status.get(t.id) ?? "") && failedDeps.length) {
            const names = failedDeps.map((d) => plan.tasks.find((x) => x.id === d)?.title ?? d);
            this.set(t, "blocked", null, 0, "An earlier task it needs did not finish.", { kind: "dependency", title: `Waiting for ${names.join(", ")} to pass. Retry that task first.`, detail: `Depends on ${failedDeps.join(", ")}.`, after: failedDeps }, "dependency");
          }
          // A dependent that finished on a version still under review, whose review then never passed: its work rests on
          // rejected work, so it is not done either (it waits for that task, like one that never started).
          if (!this.stopped && failedDeps.length && !running.has(t.id) && this.startedOnProvisional.has(t.id) && ["done", "unverified", "failed"].includes(this.status.get(t.id) ?? "") && this.cause.get(t.id) !== "dependency") {
            const names = failedDeps.map((d) => plan.tasks.find((x) => x.id === d)?.title ?? d);
            this.set(t, "blocked", null, 0, `Built on ${names.join(", ")}, which did not pass review.`, { kind: "dependency", title: `Built on ${names.join(", ")}, which did not pass review. Retry that task first.`, detail: `Depends on ${failedDeps.join(", ")}.`, after: failedDeps }, "dependency");
          }
        }
        if (!this.stopped && !failure) {
          const files = new Set([...listFiles(this.o.workspace, 2000), ...plan.tasks.flatMap((x) => x.deliverables)].map((f) => f.toLowerCase()));
          for (const t of plan.tasks) {
            if (running.size >= this.limits.maxParallel) break;
            const state = this.status.get(t.id);
            if ((state !== "waiting" && state !== "queued") || running.has(t.id) || !t.dependsOn.every(finished)) continue;
            // Near the request limit a pending integration-check fix comes first: no other task starts until it has.
            if (this.integrationPending.size && !this.integrationPending.has(t.id) && this.callLimit - this.calls <= FIX_FIRST_RESERVE) continue;
            // Assignment, checked again right before the start (phase 3): a free qualified agent, else the queue, else
            // the person's decision. No model is asked who should do it, and the Manager is never woken for it.
            // Phase 6: the mission is validated before an agent is chosen (goal, files, dependencies, references).
            const invalid = validateMission(plan, t, listFiles(this.o.workspace));
            if (invalid.length) {
              this.set(t, "blocked", null, 0, `The mission is not valid: ${invalid.join(" ")}`, { kind: "needs_context", title: "This task's mission is not valid, so no agent was given it.", detail: invalid.join(" "), needs: invalid, role: t.role });
              continue;
            }
            // Phase 7: never next to a running task that writes the same file or a file this one builds on (or the
            // other way round); it waits in the queue and starts when that task ends. Independent tasks run.
            const clash = this.clash(t, running.keys(), files);
            if (clash) {
              const note = `Queued: waiting for task ${clash.taskId}, which ${clash.kind === "file" ? "writes" : "changes or uses"} ${clash.file}.`;
              if (state !== "queued" || this.clashNote.get(t.id) !== note) { this.stats.clashes += 1; this.clashNote.set(t.id, note); this.set(t, "queued", null, 0, note); }
              continue;
            }
            this.clashNote.delete(t.id);
            const pick = this.assign(t);
            if ("queued" in pick) {
              if (state !== "queued") this.set(t, "queued", null, 0, pick.queued);
              continue;
            }
            if ("missing" in pick) {
              this.set(t, "blocked", null, 0, pick.missing, { kind: pick.unavailable ? "signed_out" : "agent_missing", title: pick.unavailable ? pick.missing : `No agent in the team may do this task now. ${pick.missing}`, detail: pick.missing, role: t.role });
              continue;
            }
            this.integrationPending.delete(t.id);
            const job = this.runTask(t, pick).catch((error: unknown) => {
              if (error instanceof Stopped) this.set(t, "stopped", null, 0);
              else {
                failure = (error as Error).message;
                const limit = /limit of \d+ agent requests|cost budget .* is used up/.test(failure);
                this.set(t, "failed", null, 0, failure, limit
                  ? { kind: "limit", title: /cost budget/.test(failure) ? "The work reached its cost budget before this task passed." : "The run reached its limit of agent requests before this task passed.", detail: failure }
                  : { kind: "unknown", title: "The task stopped with an error the app did not expect.", detail: failure });
              }
            }).finally(() => { running.delete(t.id); this.workingOn.delete(t.id); this.release(t); this.locks.releaseAll(`${t.id}:review`); this.claims.release(t.id); });
            this.claims.claim(t.id, writeSet(t));
            if (t.dependsOn.some((d) => this.provisional.has(d))) this.startedOnProvisional.add(t.id);
            running.set(t.id, job);
            this.stats.peakTasks = Math.max(this.stats.peakTasks, running.size);
          }
        }
        if (running.size === 0) {
          // Phase 7: the combined result of the run's code changes, checked in code before the run ends.
          if (!this.stopped && !failure && this.integrationDirty && this.integrate()) continue;
          if (!this.stopped && !failure && this.testsDirty && await this.checkTests()) continue;
          if (!this.stopped && !failure && this.finalDirty && await this.finalReview()) continue;
          break;
        }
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
    // The project's own tests decide too: a run whose tests fail is not done, however its reviews went.
    if (this.tests?.state === "failed") parts.push(`The project's tests fail (${this.tests.note.replace(/[.\s]+$/, "")})`);
    else if (this.tests?.state === "passed") parts.push(`The project's tests pass (${this.tests.note.replace(/[.\s]+$/, "")})`);
    else if (this.tests?.suites.length) parts.push(`The project's tests were not run (${this.tests.note.replace(/[.\s]+$/, "")})`);
    return this.finish(ok && this.tests?.state !== "failed" ? "done" : "failed", `${parts.join(". ")}.`);
  }

  private finish(status: "done" | "failed" | "stopped", summary: string): void {
    // Step 2: the run's conversations are removed from disk when it ends.
    for (const key of [...this.sessions.keys()]) this.endSession(key);
    const totals = this.ledger.totals();
    const decisions = status === "stopped" ? [] : this.decisions.report();
    const starts = { tasks: [...this.startsOf.values()].reduce((a, b) => a + b, 0), attempts: this.attemptsStarted, duplicates: this.duplicateStarts, repeatedDecisions: this.decisions.repeats };
    this.o.emit({ type: "run-finished", status, summary, files: [...this.written.values()], calls: this.calls, usage: { inputTokens: totals.inputTokens, outputTokens: totals.outputTokens }, totals, decisions, starts, ...(this.integration ? { integration: this.integration } : {}), parallel: { ...this.stats }, reviews: { ...this.reviewStats, reviewers: this.reviewersSeen.size }, capacity: bottlenecks({ ...this.reviewStats, reviewers: this.codeReviewersSeen.size }, { waits: this.stats.providerWaits, waitMs: this.stats.providerWaitMs }, { reviewers: [...this.codeReviewersSeen].map((id) => this.o.agents.find((a) => a.id === id)?.name ?? id) }), slowCalls: this.slowCalls });
  }

  // The decision points raised in this run (tests and the measurements).
  get decisionLog(): DecisionLog {
    return this.decisions;
  }
}

// Phase 7: where a worker prompt's characters go (execution.ts sectionSizes). Sizes only; the rest is instructions.
const chars = (items: { path: string; content: string }[]) => items.reduce((n, f) => n + f.path.length + f.content.length + 10, 0);
function workSections(total: number, plan: Plan, task: PlanTask, resolved: ResolvedHandoff, o: { skills: LoadedSkill[]; problems: string[]; current: { path: string; content: string }[]; open: { path: string; content: string }[]; resume: string | null; extra: string }): Record<string, number> {
  const mine = new Set(o.current.map((f) => f.path.toLowerCase()));
  const codebase = resolved.attachments.filter((a) => !mine.has(a.path.toLowerCase())).reduce((n, a) => n + attachmentHeader(a).length + a.content.length + 2, 0) + chars(o.open);
  const toolResults = resolved.provided.reduce((n, p) => n + p.length + 2, 0);
  const mission = task.open ? task.goal.length : Math.max(0, handoffText(plan, task, resolved).length - toolResults) + o.extra.length;
  const parts: Partial<Record<PromptSection, number>> = { mission, codebase, toolResults, skills: o.skills.length ? skillsText(o.skills).length : 0, retry: o.problems.reduce((n, p) => n + p.length + 3, 0) + chars(o.current), resume: o.resume?.length ?? 0 };
  return sectionSizes(total, parts);
}
function reviewSections(total: number, plan: Plan, task: PlanTask, resolved: ResolvedHandoff, changes: { path: string; content: string; diff: string | null; isNew: boolean }[], checks: string[], earlier: string[]): Record<string, number> {
  const toolResults = resolved.provided.reduce((n, p) => n + p.length + 2, 0);
  const changed = new Set(changes.map((c) => c.path.toLowerCase()));
  const sources = resolved.attachments.filter((a) => !changed.has(a.path.toLowerCase()));
  const sourceChars = sources.reduce((n, a) => n + a.content.length, 0);
  const parts: Partial<Record<PromptSection, number>> = {
    mission: Math.max(0, handoffText(plan, task, resolved, true).length - toolResults), toolResults, changes: changesText(changes).length,
    codebase: sourceChars <= 6000 ? sources.reduce((n, a) => n + attachmentHeader(a).length + a.content.length + 2, 0) : 0,
    findings: earlier.reduce((n, e) => n + e.length + 3, 0), checks: checks.reduce((n, c) => n + c.length + 3, 0),
  };
  return sectionSizes(total, parts);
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
