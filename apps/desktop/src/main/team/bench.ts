import fs from "node:fs";
import type { AdapterSet, ProviderId, ProviderStatus, TeamMember, Usage } from "../providers/types";
import type { Plan } from "./plan";
import type { RunOptions, TeamAgent, TeamEvent } from "./runner";
import { TeamService } from "./team-service";
import { ProjectDecisions } from "./communication";
import type { UsageEntry } from "./usage-ledger";

// Headless team run for the benchmark in benchmarks/orqestra-vs-claude-code (not used by the app). It drives the same
// code the window does: the Planner (TeamService.plan), the team the window builds for a plan (teamForPlan,
// teamAgents), the run (TeamService.prepare + launch with the connected tools as the pool), the run card
// (applyTeamEvent) and automatic recovery (autoRecovery + replanMessage). The one step it leaves out is the Manager's
// conversation: the task text is the Planner's brief, and on a re-plan the window's re-plan message is.

// The window's plain-JavaScript helpers (src/ui/live-chat.mjs), passed in so this file stays free of the UI bundle.
export interface WindowHelpers {
  teamForPlan(graph: unknown, plan: unknown, statuses: unknown): { graph: unknown; plan: unknown; added: string[] };
  teamAgents(graph: unknown, statuses: unknown): unknown[];
  teamMembers(graph: unknown, statuses: unknown): unknown[];
  autoTeam(graph: unknown, statuses: unknown): { graph: unknown };
  readyProviders(statuses: unknown): { provider: string }[];
  newTeamRun(id: string, plan: unknown, now: number, direct?: unknown, planning?: unknown, chain?: unknown): Record<string, unknown>;
  applyTeamEvent(card: unknown, event: unknown, now: number): Record<string, unknown>;
  autoRecovery(card: unknown): { replan: boolean; why?: string; requirements?: unknown[]; chain?: { id: string; replans: number; spentCalls: number; spentMicros: number } };
  replanMessage(card: unknown, earlier?: string[]): string;
}

export interface BenchOptions {
  brief: string;
  workspace: string;
  // An empty folder the tools run in (the app's chat workspace).
  cwd: string;
  adapters: AdapterSet;
  // The tools connected on this computer, as their status() reported them (the window's "statuses").
  statuses: ProviderStatus[];
  ui: WindowHelpers;
  // A model to set on every agent of a tool (the user's choice in the agent's settings), e.g. { claude: "claude-opus-5-5" }.
  models?: Partial<Record<string, string>>;
  tests?: RunOptions["tests"];
  // Step 1: the project's own checks for the run (null: none run, as in the app without Docker and local checks).
  checks?: RunOptions["checks"];
  // Step 4: solo, team or auto (the app's default).
  mode?: "auto" | "solo" | "team";
  // Called with every event and timestamp; return a reason to stop the run (a cap), or null.
  onEvent?: (e: BenchLogEvent) => string | null | void;
  now?: () => number;
}

export type BenchLogEvent =
  | { t: number; kind: "planning"; round: number }
  | { t: number; kind: "plan"; round: number; tasks: number; tool: string; model: string | null; usage: Usage | null; elapsedMs: number; team: { name: string; role: string; tool: string; model: string | null }[] }
  | { t: number; kind: "team"; round: number; event: TeamEvent }
  | { t: number; kind: "replan"; round: number; why: string }
  | { t: number; kind: "error"; round: number; message: string };

export interface CallSpan { tool: string; model: string | null; kind: string; taskId: string; agent: string; startMs: number; endMs: number; inputTokens: number | null; cachedInputTokens: number | null; outputTokens: number | null; outcome: string }

export interface BenchResult {
  status: "done" | "failed" | "stopped" | "stuck" | "error";
  why: string;
  rounds: number;
  replans: number;
  wallMs: number;
  firstFileMs: number | null;
  team: { name: string; role: string; tool: string; model: string | null }[];
  tasks: { round: number; id: string; title: string; role: string; status: string; agent: string | null; tool: string | null; attempts: number }[];
  reviews: { total: number; rejected: number; problems: string[] };
  retries: number;
  questions: number;
  decisions: number;
  calls: CallSpan[];
  byTool: Record<string, { calls: number; inputTokens: number; cachedInputTokens: number; outputTokens: number; unreported: number }>;
  timeline: TimelineStats;
  tests: unknown[];
  // Step 4: the mode each round ran in, and why.
  modes: { mode: string; why: string; source: string }[];
  summary: string;
}

export interface TimelineStats { wallMs: number; busyMs: number; idleMs: number; parallelMs: number; callMs: number; savedMs: number; peak: number }

// How the agents' requests overlapped in time. busy: at least one request running; parallel: two or more; idle: none
// (planning in code, tests, waiting); saved: the summed request time minus the busy time, i.e. what running them one
// after another would have added.
export function timelineStats(spans: { startMs: number; endMs: number }[], wallMs: number): TimelineStats {
  const points = spans.filter((s) => s.endMs > s.startMs).flatMap((s) => [{ t: s.startMs, d: 1 }, { t: s.endMs, d: -1 }]).sort((a, b) => a.t - b.t || a.d - b.d);
  let live = 0, peak = 0, busy = 0, parallel = 0, last = 0;
  for (const p of points) {
    if (live >= 1) busy += p.t - last;
    if (live >= 2) parallel += p.t - last;
    live += p.d;
    peak = Math.max(peak, live);
    last = p.t;
  }
  const callMs = spans.reduce((n, s) => n + Math.max(0, s.endMs - s.startMs), 0);
  return { wallMs, busyMs: busy, idleMs: Math.max(0, wallMs - busy), parallelMs: parallel, callMs, savedMs: Math.max(0, callMs - busy), peak };
}

const MAX_BRIEF = 6000;

export async function runBench(o: BenchOptions): Promise<BenchResult> {
  const now = o.now ?? Date.now;
  const t0 = now();
  const at = () => now() - t0;
  const service = new TeamService(o.adapters, () => o.workspace, () => o.cwd, undefined, () => null, null, new ProjectDecisions(null));
  if (o.tests) service.useTests(o.tests);
  if (o.checks) service.useChecks(() => o.checks ?? null);
  let stopReason: string | null = null;
  const log = (e: BenchLogEvent) => {
    const r = o.onEvent?.(e);
    if (r && !stopReason) { stopReason = r; service.stopAll(); }
  };
  const statuses = o.statuses;
  // The project's starting tree: the Manager and the Planner the window makes for a new project, on the connected tools.
  const plannerNode = { id: "planner", name: "The architect", role: "Planner", priority: 1, agent: null, auto: true };
  let graph = o.ui.autoTeam({ nodes: [{ id: "manager", name: "Manager", role: "Manager", priority: 0, agent: null }, plannerNode], edges: [] }, statuses).graph;
  // teamForPlan drops the app-made Planner once the plan's team is built (the window then re-plans through the Manager).
  // The bench has no Manager conversation, so the starter Planner comes back for each re-plan.
  const withPlanner = (g: unknown) => {
    const nodes = ((g as { nodes?: { role: string }[] })?.nodes ?? []);
    return nodes.some((n) => n.role === "Planner") ? g : o.ui.autoTeam({ ...(g as object), nodes: [...nodes, plannerNode] }, statuses).graph;
  };
  const withModels = (agents: TeamAgent[]) => agents.map((a) => (o.models?.[a.tool] ? { ...a, model: o.models[a.tool]! } : a));
  const result: BenchResult = { status: "error", why: "", rounds: 0, replans: 0, wallMs: 0, firstFileMs: null, team: [], tasks: [], reviews: { total: 0, rejected: 0, problems: [] }, retries: 0, questions: 0, decisions: 0, calls: [], byTool: {}, timeline: timelineStats([], 0), tests: [], modes: [], summary: "" };
  const pool = o.ui.readyProviders(statuses).map((s) => s.provider as ProviderId);
  let brief = o.brief.slice(0, MAX_BRIEF);
  let chain: { id: string; replans: number; spentCalls: number; spentMicros: number } | null = null;
  const earlier = new Set<string>();
  for (let round = 1; ; round++) {
    result.rounds = round;
    // 1. The Planner.
    graph = withPlanner(graph);
    const agentsNow = withModels(o.ui.teamAgents(graph, statuses) as TeamAgent[]);
    const planner = agentsNow.find((a) => a.role === "Planner");
    if (!planner) { result.status = "error"; result.why = "No connected tool can run the Planner."; break; }
    log({ t: at(), kind: "planning", round });
    const planStart = at();
    let planned: Awaited<ReturnType<TeamService["plan"]>>;
    try {
      planned = await service.plan({ requestId: `bench-plan-${round}`, projectId: "bench", brief, planner, agents: agentsNow, team: o.ui.teamMembers(graph, statuses) as TeamMember[] });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      log({ t: at(), kind: "error", round, message });
      result.status = stopReason ? "stopped" : "error"; result.why = stopReason ?? `Planning failed: ${message}`;
      break;
    }
    result.calls.push({ tool: planned.tool, model: planned.model, kind: "planner", taskId: "plan", agent: planner.name, startMs: planStart, endMs: at(), inputTokens: planned.usage?.inputTokens ?? null, cachedInputTokens: planned.usage?.cachedInputTokens ?? null, outputTokens: planned.usage?.outputTokens ?? null, outcome: "completed" });
    // 2. The team the window builds for this plan.
    const shaped = o.ui.teamForPlan(graph, planned.plan, statuses);
    graph = shaped.graph;
    const plan = shaped.plan as Plan;
    const agents = withModels(o.ui.teamAgents(graph, statuses) as TeamAgent[]);
    result.team = agents.map((a) => ({ name: a.name, role: a.role, tool: a.tool, model: a.model }));
    log({ t: at(), kind: "plan", round, tasks: plan.tasks.length, tool: planned.tool, model: planned.model, usage: planned.usage, elapsedMs: planned.elapsedMs, team: result.team });
    if (stopReason) { result.status = "stopped"; result.why = stopReason; break; }
    // 3. The run, started as the window starts it.
    const runId = `bench-run-${round}`;
    let card = o.ui.newTeamRun(runId, plan, now(), null, null, chain);
    const finished = new Promise<Extract<TeamEvent, { type: "run-finished" }>>((resolve) => {
      try {
        const prepared = service.prepare({ runId, projectId: "bench", plan, agents, panelTools: pool, mode: o.mode ?? "auto", ...(chain?.spentCalls ? { spentCalls: chain.spentCalls } : {}) });
        service.launch(prepared, (_id, event) => {
          const t = at();
          card = o.ui.applyTeamEvent(card, event, now());
          if (event.type === "files" && result.firstFileMs === null && event.files.length) result.firstFileMs = t;
          if (event.type === "usage") {
            const e: UsageEntry = event.entry;
            const dur = e.timing?.durationMs ?? 0;
            result.calls.push({ tool: e.tool, model: e.model, kind: e.kind, taskId: e.taskId, agent: e.agentName, startMs: t - dur, endMs: t, inputTokens: e.inputTokens, cachedInputTokens: e.cachedInputTokens, outputTokens: e.outputTokens, outcome: e.outcome });
          }
          if (event.type === "review") { result.reviews.total += 1; if (!event.approved) { result.reviews.rejected += 1; result.reviews.problems.push(...event.problems.slice(0, 3)); } }
          if (event.type === "question" && event.fresh) result.questions += 1;
          if (event.type === "decision") result.decisions += 1;
          if (event.type === "tests" && event.result) result.tests.push(event.result);
          if (event.type === "mode") result.modes.push({ mode: event.mode, why: event.why, source: event.source });
          log({ t, kind: "team", round, event: event.type === "output" ? { ...event, text: event.done ? event.text.slice(0, 2000) : "" } : event });
          if (event.type === "run-finished") resolve(event);
        });
      } catch (e) {
        resolve({ type: "run-finished", status: "failed", summary: e instanceof Error ? e.message : String(e), files: [], calls: 0, usage: { inputTokens: 0, outputTokens: 0 } });
      }
    });
    const end = await finished;
    result.retries += end.totals?.retries ?? 0;
    result.summary = end.summary;
    const tasks = (card.tasks as { id: string; title: string; role: string; status: string; agentId: string | null; attempt: number }[]) ?? [];
    for (const t of tasks) {
      const agent = agents.find((a) => a.id === t.agentId);
      result.tasks.push({ round, id: t.id, title: t.title, role: t.role, status: t.status, agent: agent?.name ?? null, tool: agent?.tool ?? null, attempts: t.attempt });
    }
    for (const f of end.files) earlier.add(f.path);
    if (stopReason) { result.status = "stopped"; result.why = stopReason; break; }
    if (end.status === "stopped") { result.status = "stopped"; result.why = end.summary; break; }
    // 4. Automatic recovery, as the window decides it.
    const next = o.ui.autoRecovery(card);
    if (!next.replan) {
      result.status = end.status === "done" && next.why === "done" ? "done" : next.why === "person" ? "stuck" : "failed";
      result.why = next.why === "done" ? end.summary : `${next.why}: ${end.summary}`;
      if (next.why !== "done") log({ t: at(), kind: "replan", round, why: `no re-plan (${next.why})` });
      break;
    }
    chain = next.chain ?? null;
    result.replans = chain?.replans ?? result.replans + 1;
    log({ t: at(), kind: "replan", round, why: "automatic re-plan" });
    brief = o.ui.replanMessage(card, [...earlier]).slice(0, MAX_BRIEF);
  }
  result.wallMs = at();
  result.timeline = timelineStats(result.calls, result.wallMs);
  for (const c of result.calls) {
    const b = result.byTool[c.tool] ?? { calls: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, unreported: 0 };
    b.calls += 1;
    if (c.inputTokens === null || c.outputTokens === null) b.unreported += 1;
    b.inputTokens += c.inputTokens ?? 0; b.cachedInputTokens += c.cachedInputTokens ?? 0; b.outputTokens += c.outputTokens ?? 0;
    result.byTool[c.tool] = b;
  }
  if (result.firstFileMs === null) {
    try { if (fs.readdirSync(o.workspace).some((f) => f !== "SPEC.md")) result.firstFileMs = result.wallMs; } catch { /* no folder */ }
  }
  return result;
}
