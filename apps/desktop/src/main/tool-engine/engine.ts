import { randomUUID } from "node:crypto";
import { MATH_FORMAT } from "../providers/math-format";
import { WorkAreas } from "./areas";
import { DEFAULT_LIMITS, RunBudget, type RunLimits, type UsageLine } from "./budget";
import { JOURNAL_VERSION, mendConversation, type JournalAgent, type JournalStore, type RunJournal } from "./journal";
import { WorkspaceGuard } from "./guard";
import { commandsAllowed, type Sandbox, type SandboxPolicy } from "./isolation";
import { denyAll, runCommand, sandboxedRunner, type Approver, type CommandRunner, type Permissions } from "./permissions";
import { chooseModel, type Need, type OfferedModel, type Reasoning } from "./router";
import { assessTask, IntelligentRouter, productBuild, type RoutingTask } from "../intelligent-routing";
import { webContext, type WebSearch } from "../web-research";
import { upstreamFamily } from "../quality-policy";
import { isUpstreamFailure } from "../providers/types";
import { ModelError, type EngineMessage, type ModelClient, type ModelErrorKind, type ModelTurn } from "./standard";
import { runTool, toolsFor, type BrowseFetch, type TeamHooks, type ToolContext } from "./tools";

// The Orqestra Tool Engine: agents that work in a project folder with tools, through any AI that can call tools
// (Orqestra AI, or the person's own API connection). Plain code decides the order, the limits and who may write
// where; the models decide what to do next.
//
// A run has one lead agent. It looks at the project, makes a plan, and either does the work itself or splits it into
// subtasks for agents that work at the same time, each in its own area (areas.ts). It can ask a reviewer, on another
// model where there is one, to read the work and run the tests, and it iterates until the work is done or a limit of
// the run is reached (budget.ts). Every agent's turns, tokens and cost are counted per agent and per task.

export interface EngineOptions {
  folder: string;
  // Orqestra's central web search (web-research.ts), for every agent's web_search tool.
  webSearch?: WebSearch;
  // What the person asked, with the conversation so far.
  goal: string;
  // Assess the current request, not the entire prior conversation; production quality policy is opt-in.
  currentRequest?: string;
  qualityFirst?: boolean;
  client: ModelClient;
  models: OfferedModel[];
  // The model the person chose for the lead, when they chose one.
  leadModel?: string | null;
  // One model alone, with the same tools but no other agents or reviewers: the baseline the benchmark compares
  // Orqestra with (apps/desktop/scripts/bench). Never set by the app.
  solo?: boolean;
  commands: boolean;
  // Where commands run (isolation.ts). "required" (the customer app): without a sandbox, commands are off.
  // "preferred" (Orqestra Dev, the default): the sandbox when there is one, otherwise as the person.
  sandbox?: Sandbox | null;
  sandboxPolicy?: SandboxPolicy;
  browse: boolean;
  allowedHosts?: string[];
  approve?: Approver;
  limits?: Partial<RunLimits>;
  projectId?: string | null;
  memory?: string[];
  run?: CommandRunner;
  fetch?: BrowseFetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  router?: IntelligentRouter;
  onEvent?: (event: EngineEvent) => void;
  // The run journal (journal.ts): written after every step; with resume, the run goes on where that journal stopped
  // (same run id, agents, conversations, files, notes and money used).
  journal?: { store: JournalStore; resume?: RunJournal | null };
}

export type AgentKind = "lead" | "worker" | "reviewer";

export type EngineEvent =
  // parentId: the agent that started this one (null for the lead); depth: 0 the lead, 1 its workers and reviewers, 2 the
  // workers' own sub-agents; task: what it was given (the subtask's title).
  | { type: "agent"; agentId: string; parentId: string | null; depth: number; name: string; role: string; kind: AgentKind; model: string; task: string | null; status: "working" | "done" | "blocked" | "failed" | "stopped"; summary?: string }
  | { type: "step"; agentId: string; name: string; text: string }
  // The lead's own words, as they stream in.
  | { type: "text"; text: string };

export type RunStatus = "done" | "blocked" | "limit" | "stopped" | "failed";

export interface EngineResult {
  status: RunStatus;
  summary: string;
  files: { path: string; kind: "write" | "delete"; agent: string }[];
  usage: UsageLine[];
  totals: ReturnType<RunBudget["totals"]>;
  // Why the run failed, when it did: the provider's own kind of error.
  failure?: { kind: ModelErrorKind; message: string };
}

export const DEFAULT_HOSTS = ["developer.mozilla.org", "nodejs.org", "docs.python.org", "pypi.org", "www.npmjs.com", "registry.npmjs.org", "react.dev", "vitejs.dev", "vite.dev", "docs.github.com", "learn.microsoft.com", "en.wikipedia.org", "stackoverflow.com", "github.com", "raw.githubusercontent.com"];

const TOOL_OUTPUT = 20_000;
// Old tool output is dropped above this size, down to 60 % of it in one go: the start of the conversation then stays
// the same for many turns, so the AI company's prompt cache keeps working (a cached read costs a tenth or less).
const CONTEXT_CHARS = 200_000;
const COMPACT_TO = 0.6;
// Notes the agents share with each other: a cap on how many and how much reaches each agent.
const TEAM_NOTES = 40;
const AGENT_TURNS = 80;
// How many times an agent waits for the other agents of its run when Orqestra AI calls the run busy (about two minutes).
const RUN_BUSY_WAITS = 10;
const MAX_TOKENS = 8000;
// Agents for a product build, the lead and one reviewer included: up to four parts at the same time.
export const BUILD_AGENTS = 6;
// Tools that change nothing: no need to write the journal before they run.
const READ_ONLY_TOOLS = new Set(["list_files", "read_file", "search_files", "github", "browse", "wait_for_agents", "finish"]);

interface Agent {
  id: string;
  name: string;
  role: string;
  kind: AgentKind;
  taskId: string;
  model: string;
  reasoning: Reasoning | null;
  parent: Agent | null;
  // 0 the lead, 1 an agent the lead started, 2 an agent one of those started.
  depth: number;
  // The subtask's title (null for the lead).
  title: string | null;
  instructions: string;
  permissions: Permissions;
  children: Map<string, Promise<AgentEnd>>;
  // The models of the agents this one started: they wrote the work it hands in for review.
  delegatedModels: Set<string>;
  // What the last review of this agent's own work said (true approved, false not), when there was one.
  reviewed?: boolean;
  // How many agents this one has started (for their names).
  started?: number;
  // For the journal: what it may do, its areas, its conversation, how it ended, and the tool calls it has started and
  // not finished.
  write: boolean;
  areas: string[];
  messages: EngineMessage[];
  status: JournalAgent["status"];
  end?: AgentEnd;
  collected?: boolean;
  pending: Set<string>;
}

interface AgentEnd {
  status: "done" | "blocked" | "failed" | "stopped" | "limit";
  summary: string;
  approved?: boolean;
  problems?: string[];
  failure?: { kind: ModelErrorKind; message: string };
}

const RULES = `Rules:
- Work only in the project folder, with the tools. Read a file before you change it. Keep changes small and focused.
- Never read, write or ask for keys, passwords or tokens, and never put one in a file. Use placeholders and tell the person.
- Check your work for real: run the tests or the program when you can. Never claim something works without having checked it.
- In finish, say plainly what you did, what you checked and how, and what is not done or not checked.
- If a tool refuses, read why and adapt; do not repeat the same call.
${MATH_FORMAT}`;

function systemPrompt(agent: Agent, opts: EngineOptions, commandsOff: string | null, agentCap = Infinity): string {
  const commands = agent.permissions.commands
    ? opts.sandbox ? "run commands and tests (in a sandbox: they see only the project folder, and have no network unless the person approves the command)" : "run commands and tests"
    : commandsOff ? `not run commands (${commandsOff})` : "not run commands (Run commands is off)";
  const can = [agent.permissions.write ? "read and change files" : "read files", commands, agent.permissions.browse ? "read web pages" : null].filter(Boolean).join(", ");
  const team = "\nOther agents may work at the same time. When you decide something they need (an interface, a file layout, a pitfall), tell them with share_note; their notes reach you under [Notes from your team]. A file you read again unchanged is not sent twice: use your earlier read.";
  const memory = opts.memory?.length ? `\n\nThe project's saved facts and decisions:\n${opts.memory.map((m) => `- ${m}`).join("\n")}` : "";
  if (agent.kind === "lead" && opts.solo) {
    return `You are ${agent.name}, an engineer working alone, directly in the person's project folder. You can ${can}.
Plan the work, then do it until it is done:
1. Look at the project first (list_files, read_file, search_files).
2. Do the work yourself, in as many steps as you need.
3. Run the tests (run_tests) and fix what fails.
4. Check the integrated result yourself before you finish. If a necessary check cannot run, report that limitation rather than claiming success.
5. End with finish.
${RULES}${memory}`;
  }
  if (agent.kind === "lead") {
    return `You are ${agent.name}, the lead engineer of Orqestra, working directly in the person's project folder. You can ${can}.
Plan the work, then do it until it is done:
1. Look at the project first (list_files, read_file, search_files).
2. For a small change, do it yourself. For larger work with genuinely independent parts, split it into subtasks with delegate: give each agent a precise goal, expected result, shared interfaces, acceptance checks and its own files or folders, so agents working at the same time never share a file. Start only useful independent subtasks together, then wait_for_agents. Read their results and reconcile conflicting assumptions before integration.
3. Put the parts together, run the tests (run_tests) and fix what fails.
4. For high-impact or multi-part work, request one independent review of the integrated result with request_review. Fix concrete findings; do not loop for cosmetic differences. If a necessary check cannot run, report that limitation rather than claiming success.
5. End with finish.${Number.isFinite(agentCap) ? `\nThis task is sized for at most ${agentCap} agent${agentCap === 1 ? "" : "s"} in all, you and reviewers included${agentCap <= 2 ? ": do the work yourself" : ""}.` : ""}
${team}
${RULES}${memory}`;
  }
  if (agent.kind === "reviewer") {
    return `You are ${agent.name}, a reviewer in Orqestra. You can ${can}; you do not change files. Read the work, run the tests if you can, and look for real problems: wrong behaviour, missing parts, failing tests, security holes, secrets in files. End with finish: approved true or false, and the problems that must be fixed (concrete: file, what is wrong, what to do).${team}
${RULES}`;
  }
  const own = agent.permissions.delegate
    ? `\nIf your subtask clearly splits into parts that can be done at the same time, you may give a part to an agent of your own with delegate (inside your own area), then wait_for_agents. Start no more agents than the subtask really needs; a small subtask is yours alone. Agents you start cannot start agents themselves.`
    : "";
  return `You are ${agent.name}, a ${agent.role} in an Orqestra team, given one subtask by ${agent.parent?.name ?? "the lead"}. You can ${can}. You may change only your own area: ${agent.permissions.write ? "see the task" : "none"}. Other agents work at the same time in other areas; do not touch theirs. Do the subtask completely, check it, then end with finish.${own}${team}
${RULES}`;
}

function finishStatus(args: string): string | null {
  try { const v = JSON.parse(args) as { status?: unknown }; return typeof v.status === "string" ? v.status : null; } catch { return null; }
}

class Semaphore {
  private waiting: (() => void)[] = [];
  constructor(private free: number) {}
  async take(): Promise<void> {
    if (this.free > 0) { this.free -= 1; return; }
    await new Promise<void>((r) => this.waiting.push(r));
  }
  give(): void {
    const next = this.waiting.shift();
    if (next) next();
    else this.free += 1;
  }
}

export class ToolEngine {
  private readonly abort = new AbortController();
  private readonly areas = new WorkAreas();
  private readonly budget: RunBudget;
  private readonly guard: WorkspaceGuard;
  private readonly slots: Semaphore;
  private readonly files = new Map<string, { kind: "write" | "delete"; agent: string }>();
  private agents = 0;
  // Why commands are off although the person turned them on (no sandbox where one is required), or null.
  private readonly commandsOff: string | null;
  // Sent with every Orqestra AI request of this run, so the gateway holds the run to its money limit too.
  private readonly runId: string;
  // Every agent of the run, in the order they started (for the journal).
  private readonly everyone: Agent[] = [];
  private saving: Promise<void> = Promise.resolve();
  private saveQueued = false;
  private readonly createdAt: number;
  private runStatus: RunJournal["status"] = "running";
  private runSummary: string | undefined;
  private readonly router: IntelligentRouter;
  private agentCap = Infinity;
  private readonly unavailableFamilies = new Set<string>();
  private readonly notes: { agentId: string; name: string; text: string }[] = [];
  private readonly notesSeen = new Map<string, number>();

  constructor(private readonly o: EngineOptions) {
    this.router = o.router ?? new IntelligentRouter();
    this.guard = new WorkspaceGuard(o.folder);
    const allowed = commandsAllowed(o.sandboxPolicy ?? "preferred", o.sandbox ?? null);
    this.commandsOff = o.commands && !allowed.ok ? allowed.reason : null;
    this.budget = new RunBudget({ ...DEFAULT_LIMITS, ...o.limits }, o.now);
    const resume = o.journal?.resume ?? null;
    this.runId = resume?.runId ?? randomUUID();
    this.createdAt = resume?.createdAt ?? (o.now ?? Date.now)();
    // At least two: an agent waiting for a subtask or a review keeps its own place.
    this.slots = new Semaphore(Math.max(2, this.budget.limits.maxParallel));
  }

  stop(): void {
    this.abort.abort();
  }

  private emit(event: EngineEvent): void {
    try { this.o.onEvent?.(event); } catch { /* the listener's problem */ }
  }

  get id(): string {
    return this.runId;
  }

  async run(): Promise<EngineResult> {
    const result = await this.runOrResume();
    this.runStatus = result.status;
    this.runSummary = result.summary.slice(0, 4000);
    this.persist();
    await this.flush();
    return result;
  }

  private async runOrResume(): Promise<EngineResult> {
    if (this.o.journal?.resume) return this.resume(this.o.journal.resume);
    const leadTask: RoutingTask = { surface: "tool-engine", text: this.o.goal, ...(this.o.currentRequest ? { message: this.o.currentRequest } : {}), agentic: true, qualityFirst: Boolean(this.o.qualityFirst) };
    const assessed = assessTask(leadTask);
    // As many agents as the task is big: a small change is the lead's own (with room for a reviewer); ordinary work up
    // to three workers and a reviewer; large work up to the run's limit.
    // A product build (a website, an app) has independent parts by nature (backend, design, frontend, pages, docs,
    // tests): room for BUILD_AGENTS, so its parts can run side by side instead of one worker at a time. The run's money,
    // turn, token and time limits are unchanged and still hold every agent together.
    const build = productBuild((this.o.currentRequest ?? this.o.goal).toLowerCase()).build;
    const sized = assessed.score <= 0 ? 2 : assessed.score <= 2 ? (this.o.qualityFirst ? 3 : 5) : this.budget.limits.maxAgents;
    this.agentCap = Math.min(this.budget.limits.maxAgents, build && assessed.score > 0 ? Math.max(sized, BUILD_AGENTS) : sized);
    const chosenLead = this.o.leadModel ? this.o.models.find((m) => m.id === this.o.leadModel && m.abilities.tools) : undefined;
    // A lead the person chose keeps their model; the router picks only how much it reasons.
    const lead = chooseModel(chosenLead ? [chosenLead] : this.o.models, assessed.need, { router: this.router, task: leadTask, budgetMicros: this.o.limits?.maxMicros ?? null, qualityFirst: Boolean(this.o.qualityFirst) })
      ?? (chosenLead ? chooseModel([chosenLead], assessed.need, { router: this.router, task: leadTask, qualityFirst: Boolean(this.o.qualityFirst) }) : null);
    const model = chosenLead?.id ?? lead?.model;
    const result = (status: RunStatus, summary: string, failure?: AgentEnd["failure"]): EngineResult => ({
      status, summary, files: [...this.files.entries()].map(([path, f]) => ({ path, ...f })), usage: this.budget.usage(), totals: this.budget.totals(), ...(failure ? { failure } : {}),
    });
    if (!model) return result("failed", "None of the available models can use tools, so none can work in the folder. Choose another model or AI.", { kind: "refused", message: "No model with tools." });
    const reasoning = model === lead?.model ? lead.reasoning : null;
    const agent = this.makeAgent({ name: "Lead", role: "Lead", kind: "lead", taskId: "main", model, reasoning, parent: null, instructions: this.o.goal, write: true, delegate: !this.o.solo });
    this.areas.claim(agent.id, agent.name, null, [""]);
    agent.areas = [""];
    await this.slots.take();
    let end: AgentEnd;
    try {
      end = await this.loop(agent);
    } finally {
      this.slots.give();
      this.areas.release(agent.id);
    }
    // Subtasks the lead did not wait for: finished first when the lead finished its work, stopped when it did not.
    if (agent.children.size) {
      if (end.status !== "done" && end.status !== "blocked") this.abort.abort();
      await Promise.allSettled(agent.children.values());
    }
    const status: RunStatus = end.status === "limit" ? "limit" : end.status;
    return result(status, end.summary, end.failure);
  }

  private makeAgent(a: { id?: string; name: string; role: string; kind: AgentKind; taskId: string; model: string; reasoning: Reasoning | null; parent: Agent | null; title?: string | null; instructions: string; write: boolean; delegate: boolean }): Agent {
    this.agents += 1;
    const agent: Agent = {
      id: a.id ?? `a${this.agents}`, name: a.name, role: a.role, kind: a.kind, taskId: a.taskId, model: a.model, reasoning: a.reasoning, parent: a.parent, depth: a.parent ? a.parent.depth + 1 : 0, title: a.title ?? null, instructions: a.instructions, children: new Map(), delegatedModels: new Set(),
      permissions: { write: a.write, commands: this.o.commands && !this.commandsOff, browse: this.o.browse, allowedHosts: this.o.allowedHosts ?? DEFAULT_HOSTS, delegate: a.delegate },
      write: a.write, areas: [], messages: [], status: "working", pending: new Set(),
    };
    this.everyone.push(agent);
    return agent;
  }

  private cap(): number { return Math.min(this.agentCap, this.budget.limits.maxAgents); }

  // Runs an agent in its own place among the agents working at once, and frees its areas when it ends.
  private launch(agent: Agent, resumed?: { messages: EngineMessage[]; notesSeen: number; goingOn?: string[] | undefined }): Promise<AgentEnd> {
    return (async () => {
      await this.slots.take();
      try {
        return await this.loop(agent, resumed);
      } finally {
        this.slots.give();
        this.areas.release(agent.id);
      }
    })();
  }

  // Writes the journal (journal.ts) after the current step. Writes never overlap, and changes made while one is being
  // written are written right after it. A store that fails does not stop the run.
  private persist(): void {
    const store = this.o.journal?.store;
    if (!store || this.saveQueued) return;
    this.saveQueued = true;
    this.saving = this.saving.then(async () => {
      this.saveQueued = false;
      await store.save(this.snapshot());
    }).catch(() => { this.saveQueued = false; });
  }

  private flush(): Promise<void> {
    return this.saving;
  }

  private snapshot(): RunJournal {
    return {
      version: JOURNAL_VERSION, runId: this.runId, goal: this.o.goal, createdAt: this.createdAt, updatedAt: (this.o.now ?? Date.now)(), status: this.runStatus,
      ...(this.runSummary !== undefined ? { summary: this.runSummary } : {}),
      agents: this.everyone.map((a) => ({
        id: a.id, name: a.name, role: a.role, kind: a.kind, taskId: a.taskId, model: a.model, reasoning: a.reasoning, parentId: a.parent?.id ?? null, title: a.title, instructions: a.instructions,
        write: a.write, delegate: a.permissions.delegate, areas: a.areas, messages: a.messages, status: a.status, ...(a.end ? { end: a.end } : {}), ...(a.collected ? { collected: true } : {}),
        ...(a.started !== undefined ? { started: a.started } : {}), delegatedModels: [...a.delegatedModels], ...(a.reviewed !== undefined ? { reviewed: a.reviewed } : {}), pending: [...a.pending], notesSeen: this.notesSeen.get(a.id) ?? 0,
      })),
      agentCount: this.agents, agentCap: Number.isFinite(this.agentCap) ? this.agentCap : null,
      files: [...this.files.entries()].map(([path, f]) => ({ path, ...f })), notes: [...this.notes], unavailableFamilies: [...this.unavailableFamilies],
      usage: this.budget.usage(), budget: this.budget.snapshot(),
    };
  }

  // Goes on with a run from its journal: the same run id, agents, conversations, files, notes and money used. Agents
  // that were working (or stopped at a limit or by Stop) go on where they were; results their parent has not read yet
  // are handed to it; a review that was going on is not resumed (the review call is answered as interrupted).
  private async resume(j: RunJournal): Promise<EngineResult> {
    const result = (status: RunStatus, summary: string, failure?: AgentEnd["failure"]): EngineResult => ({
      status, summary, files: [...this.files.entries()].map(([path, f]) => ({ path, ...f })), usage: this.budget.usage(), totals: this.budget.totals(), ...(failure ? { failure } : {}),
    });
    this.budget.restore(j.budget, j.usage);
    for (const f of j.files) this.files.set(f.path, { kind: f.kind, agent: f.agent });
    this.notes.push(...j.notes);
    for (const f of j.unavailableFamilies) this.unavailableFamilies.add(f);
    if (j.agentCap !== null) this.agentCap = j.agentCap;
    if (j.status === "done" || j.status === "blocked") return result(j.status, j.summary ?? "");
    const byId = new Map<string, Agent>();
    const saved = new Map<string, JournalAgent>();
    for (const s of j.agents) {
      const parent = s.parentId ? byId.get(s.parentId) ?? null : null;
      const agent = this.makeAgent({ id: s.id, name: s.name, role: s.role, kind: s.kind, taskId: s.taskId, model: s.model, reasoning: s.reasoning, parent, title: s.title, instructions: s.instructions, write: s.write, delegate: s.delegate });
      if (s.started !== undefined) agent.started = s.started;
      for (const m of s.delegatedModels) agent.delegatedModels.add(m);
      if (s.reviewed !== undefined) agent.reviewed = s.reviewed;
      agent.areas = [...s.areas];
      agent.messages = s.messages;
      agent.status = s.status;
      if (s.end) agent.end = s.end;
      if (s.collected) agent.collected = true;
      agent.pending = new Set(s.pending);
      this.notesSeen.set(s.id, s.notesSeen ?? 0);
      byId.set(s.id, agent);
      saved.set(s.id, s);
    }
    this.agents = Math.max(this.agents, j.agentCount);
    const lead = this.everyone.find((a) => a.kind === "lead" && !a.parent)!;
    const goingOn = new Map<string, string[]>();
    const toLaunch: Agent[] = [];
    const goesOn = (a: Agent) => a.status === "working" || a.status === "limit" || a.status === "stopped";
    this.areas.claim(lead.id, lead.name, null, [""]);
    for (const agent of this.everyone) {
      if (agent === lead || !agent.parent) continue;
      if (agent.kind === "reviewer") {
        if (agent.status === "working") { agent.status = "stopped"; agent.end = { status: "stopped", summary: "The review was interrupted when Orqestra stopped." }; }
        continue;
      }
      // A result its parent already read is kept, unless the run's stop or limit cut the agent short: then it goes on.
      if (agent.collected && !(agent.status === "stopped" || agent.status === "limit")) continue;
      if (goesOn(agent)) {
        const problem = this.areas.claim(agent.id, agent.name, agent.parent.id, agent.areas);
        if (problem) {
          agent.status = "failed"; agent.end = { status: "failed", summary: `Could not go on: ${problem}` };
          agent.parent.children.set(agent.id, Promise.resolve(agent.end));
          continue;
        }
        agent.status = "working"; delete agent.end; delete agent.collected;
        goingOn.set(agent.parent.id, [...(goingOn.get(agent.parent.id) ?? []), `${agent.name} (id ${agent.id})`]);
        toLaunch.push(agent);
      } else if (agent.end && !agent.collected) agent.parent.children.set(agent.id, Promise.resolve(agent.end));
    }
    for (const agent of toLaunch) agent.parent!.children.set(agent.id, this.launch(agent, { messages: agent.messages, notesSeen: saved.get(agent.id)?.notesSeen ?? 0, goingOn: goingOn.get(agent.id) }));
    lead.status = "working"; delete lead.end;
    this.runStatus = "running";
    this.persist();
    await this.slots.take();
    let end: AgentEnd;
    try {
      end = await this.loop(lead, { messages: lead.messages, notesSeen: saved.get(lead.id)?.notesSeen ?? 0, goingOn: goingOn.get(lead.id) });
    } finally {
      this.slots.give();
      this.areas.release(lead.id);
    }
    if (lead.children.size) {
      if (end.status !== "done" && end.status !== "blocked") this.abort.abort();
      await Promise.allSettled(lead.children.values());
    }
    return result(end.status === "limit" ? "limit" : end.status, end.summary, end.failure);
  }

  // What is left of the run's cost limit (null: no limit), so a choice never plans past it.
  private remaining(): number | null {
    return this.budget.limits.maxMicros === null ? null : Math.max(0, this.budget.limits.maxMicros - this.budget.micros);
  }

  private hooks(agent: Agent): TeamHooks {
    return {
      delegate: async (args) => {
        // One place is kept for a reviewer, so work that was split up can still be checked.
        if (this.agents >= this.cap() - 1) return `No more agents: this task is sized for ${this.cap()} agents, and the last place is kept for a review. Do the rest yourself.`;
        const delegatedTask: RoutingTask = { surface: "tool-engine", text: `${args.title}\n${args.instructions}`, agentic: true };
        // The task's own size decides, but never below the need the lead asked for.
        const pick = (avoid: string[]) => chooseModel(this.o.models, args.need as Need, { router: this.router, task: delegatedTask, budgetMicros: this.remaining(), qualityFirst: Boolean(this.o.qualityFirst), avoidFamilies: [...new Set([...this.unavailableFamilies, ...avoid])] });
        const choice = spreadChoice(pick([]), [agent.model, ...agent.delegatedModels], pick);
        if (!choice) return "No model with tools is available for a subtask.";
        agent.started = (agent.started ?? 0) + 1;
        const n = agent.started;
        // A worker's own sub-agents are numbered under it ("Writer 1.2"), so names stay unique in the run.
        const number = agent.kind === "lead" ? `${n}` : `${/\d+(\.\d+)*$/.exec(agent.name)?.[0] ?? agent.id}.${n}`;
        // Workers may start their own agents while the run's depth allows (maxDepth); their sub-agents may not.
        const canDelegate = agent.depth + 1 < this.budget.limits.maxDepth;
        const child = this.makeAgent({ name: `${args.role} ${number}`, role: args.role, kind: "worker", taskId: `${agent.taskId === "main" ? "" : `${agent.taskId}.`}t${n}`, model: choice.model, reasoning: choice.reasoning, parent: agent, title: args.title, instructions: `${args.title}\n\n${args.instructions}\n\nYour area (the only files you may change): ${args.areas.map((a) => a || "the whole project").join(", ")}`, write: true, delegate: canDelegate });
        const problem = this.areas.claim(child.id, child.name, agent.id, args.areas);
        if (problem) { this.agents -= 1; agent.started = n - 1; this.everyone.pop(); return `Not started: ${problem}`; }
        child.areas = [...args.areas];
        agent.children.set(child.id, this.launch(child));
        agent.delegatedModels.add(child.model);
        return `Started ${child.name} (id ${child.id}, model ${child.model}) on "${args.title}". Its area: ${args.areas.map((a) => a || "the whole project").join(", ")}. Collect its result with wait_for_agents.`;
      },
      wait: async (ids) => {
        const chosen = ids.length ? ids.filter((id) => agent.children.has(id)) : [...agent.children.keys()];
        if (!chosen.length) return "You have no such agents.";
        // While it waits, an agent gives up its place, so the agents it waits for can work (with sub-agents, every
        // place could otherwise be held by an agent that waits).
        const ends = await this.waiting(() => Promise.all(chosen.map(async (id) => [id, await agent.children.get(id)!] as const)));
        for (const [id] of ends) {
          agent.children.delete(id);
          const child = this.everyone.find((x) => x.id === id);
          if (child) child.collected = true;
        }
        this.persist();
        return ends.map(([id, e]) => `${id}: ${e.status}\n${e.summary}`).join("\n\n");
      },
      review: async (args) => {
        if (this.agents >= this.cap()) return "No more agents: this task's agents are in use. Check the work yourself.";
        // Not the model of whoever wrote the work: the agents it started, or else the agent itself.
        const reviewTask: RoutingTask = { surface: "tool-engine", text: `${args.summary}\n${args.files.join("\n")}`, review: true, agentic: true };
        const authors = this.o.qualityFirst ? [...new Set([agent.model, ...agent.delegatedModels])] : agent.delegatedModels.size ? [...agent.delegatedModels] : [agent.model];
        const reviewOptions = { avoid: authors, router: this.router, task: reviewTask, budgetMicros: this.remaining(), qualityFirst: Boolean(this.o.qualityFirst), avoidFamilies: [...this.unavailableFamilies] };
        const independent = this.o.qualityFirst ? chooseModel(this.o.models, "standard", { ...reviewOptions, avoidFamilies: [...new Set([...this.unavailableFamilies, ...authors.map(upstreamFamily)])] }) : null;
        const choice = independent && independent.choice.expectedQuality >= 3.8 ? independent : chooseModel(this.o.models, "standard", reviewOptions);
        if (!choice) return "No model with tools is available for a review.";
        const reviewer = this.makeAgent({ name: "Reviewer", role: "Reviewer", kind: "reviewer", taskId: `${agent.taskId}.review`, model: choice.model, reasoning: choice.reasoning, parent: agent, title: `Review: ${args.summary.slice(0, 80)}`, instructions: `Review this work.\n\nWhat was done: ${args.summary}\n\nFiles: ${args.files.join(", ") || "(see the project)"}`, write: false, delegate: false });
        const end = await this.waiting(async () => {
          await this.slots.take();
          try {
            return await this.loop(reviewer);
          } finally {
            this.slots.give();
          }
        });
        if (end.status !== "done") return `The review did not finish (${end.status}): ${end.summary}`;
        // A verdict is a quality check of the authors' work: the lead's own counts when the lead ends, the workers'
        // (already ended) are recorded now.
        if (typeof end.approved === "boolean") {
          if (agent.delegatedModels.size) {
            for (const model of agent.delegatedModels) {
              try { this.router.record({ provider: "tool-engine", model, task: { surface: "tool-engine", text: args.summary, agentic: true }, passed: true, verified: end.approved }); } catch { /* best effort */ }
            }
          } else agent.reviewed = end.approved;
        }
        return `${end.approved === false ? "NOT APPROVED" : end.approved ? "APPROVED" : "REVIEWED"} by ${reviewer.name} (${reviewer.model}).\n${end.summary}${end.problems?.length ? `\nProblems:\n${end.problems.map((p) => `- ${p}`).join("\n")}` : ""}`;
      },
    };
  }

  // Runs `work` with the calling agent's place given up, and takes a place again before it goes on.
  private async waiting<T>(work: () => Promise<T>): Promise<T> {
    this.slots.give();
    try {
      return await work();
    } finally {
      await this.slots.take();
    }
  }

  // The agent event for the tree and the chat: who it is, who started it, and how it is doing.
  private agentEvent(agent: Agent, status: Extract<EngineEvent, { type: "agent" }>["status"], summary?: string): EngineEvent {
    return { type: "agent", agentId: agent.id, parentId: agent.parent?.id ?? null, depth: agent.depth, name: agent.name, role: agent.role, kind: agent.kind, model: agent.model, task: agent.title, status, ...(summary !== undefined ? { summary } : {}) };
  }

  // What a turn will send, in tokens, estimated on the high side (about three characters a token; code and JSON run
  // denser than prose), so the reservation is not too small.
  private inputEstimate(system: string, messages: EngineMessage[], tools: ReturnType<typeof toolsFor>): number {
    return Math.ceil((system.length + JSON.stringify(messages).length + JSON.stringify(tools.map((t) => t.spec)).length) / 3) + 200;
  }

  private async turn(agent: Agent, system: string, messages: EngineMessage[], tools: ReturnType<typeof toolsFor>, maxTokens: number): Promise<ModelTurn> {
    let tries = 0;
    const cap = this.budget.limits.maxMicros;
    for (;;) {
      try {
        return await this.o.client.turn({
          model: agent.model, system, messages, tools: tools.map((t) => t.spec), reasoning: agent.reasoning, maxTokens,
          metadata: { agent: agent.name, task: agent.taskId, ...(this.o.projectId ? { project_id: this.o.projectId } : {}), ...(cap !== null ? { run_id: this.runId, run_budget_micros: cap } : {}) }, signal: this.abort.signal,
          ...(agent.kind === "lead" ? { onText: (text: string) => this.emit({ type: "text", text }) } : {}),
        });
      } catch (error) {
        const e = error instanceof ModelError ? error : new ModelError(error instanceof Error ? error.message : String(error), "broken");
        if (this.abort.signal.aborted) throw new ModelError("Stopped.", "cancelled");
        // A broken answer or a busy provider is tried again, twice, after a pause.
        if (isUpstreamFailure(e.code) && this.o.qualityFirst) throw e; // Re-reserve on another upstream in the outer loop.
        // An AI company out of credit or set up wrong does not recover in a few seconds: it is not tried again.
        if (e.code === "provider_no_balance" || e.code === "provider_config" || e.code === "provider_rejected") throw e;
        if ((e.kind === "broken" || e.kind === "unreachable" || (e.kind === "limit" && e.status === 503)) && tries < 2) {
          tries += 1;
          await (this.o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(1000 * 3 ** tries);
          continue;
        }
        throw e;
      }
    }
  }

  // An agent's web search: the sources by number with what they say, and the cost counted in the run.
  private searchFor(agent: Agent): (query: string) => Promise<string> {
    return async (query) => {
      const r = await this.o.webSearch!(query, agent.instructions.slice(0, 1500), { ...(this.o.projectId ? { projectId: this.o.projectId } : {}), signal: this.abort.signal }).catch(() => null);
      if (!r || "error" in r) return `The web search could not be made${r && "error" in r ? `: ${r.error}` : ""}. Do not guess current facts; say they could not be checked.`;
      if (r.costMicros) this.budget.record(agent, "web-search", { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, chargedMicros: r.costMicros, estimated: false });
      return webContext(r);
    };
  }

  private async loop(agent: Agent, resumed?: { messages: EngineMessage[]; notesSeen: number; goingOn?: string[] | undefined }): Promise<AgentEnd> {
    const tools = toolsFor(agent.permissions);
    const system = systemPrompt(agent, this.o, this.commandsOff, this.cap());
    // Resumed: its conversation where it stopped, with every tool call of the last step answered (journal.ts).
    const messages: EngineMessage[] = resumed ? mendConversation(resumed.messages, [...agent.pending]) : [{ role: "user", content: agent.instructions }];
    // The agents it started that go on after the restart: it is told, so it collects them instead of starting them again.
    const last = messages[messages.length - 1];
    if (resumed?.goingOn?.length && last && last.role !== "assistant") messages[messages.length - 1] = { ...last, content: `${last.content}\n\n[Orqestra was restarted. These agents of yours go on with their work: ${resumed.goingOn.join(", ")}. Collect their results with wait_for_agents.]` };
    agent.messages = messages;
    agent.pending.clear();
    const created = new Set<string>();
    const seen = new Map<string, string>();
    // Notes from the other agents this agent has not seen yet start from here.
    let notesSeen = resumed?.notesSeen ?? 0;
    // Files this agent changed since its last test run: a failure before it changed anything is the problem it was
    // given (a bug to fix), not a sign that its work falls short.
    let changedSinceTests = false;
    const ctx: ToolContext = {
      agentId: agent.id, agentName: agent.name, guard: this.guard, areas: this.areas, permissions: agent.permissions, approve: this.o.approve ?? denyAll,
      run: this.o.run ?? (this.o.sandbox ? sandboxedRunner(this.o.sandbox) : runCommand), fetch: this.o.fetch ?? (fetch as unknown as BrowseFetch), signal: this.abort.signal, created, commandSeconds: 300, ...(this.commandsOff ? { commandsOff: this.commandsOff } : {}),
      step: (text) => this.emit({ type: "step", agentId: agent.id, name: agent.name, text }),
      changed: (rel, kind) => { this.files.set(rel, { kind, agent: agent.name }); changedSinceTests = true; },
      team: agent.permissions.delegate ? this.hooks(agent) : null,
      seen,
      ...(this.o.webSearch ? { search: this.searchFor(agent) } : {}),
      share: (text) => { if (this.notes.length < TEAM_NOTES) this.notes.push({ agentId: agent.id, name: agent.name, text }); },
    };
    this.emit(this.agentEvent(agent, "working"));
    // Per model this agent used: time, cost, and its last test result (null: it ran none).
    const modelStats = new Map<string, { elapsedMs: number; costMicros: number; costSamples: number; failedTests: number; lastTests: boolean | null }>();
    const statsOf = (model: string) => { const s = modelStats.get(model) ?? { elapsedMs: 0, costMicros: 0, costSamples: 0, failedTests: 0, lastTests: null }; modelStats.set(model, s); return s; };
    let failedTests = 0;
    let metricsRecorded = false;
    const end = (e: AgentEnd): AgentEnd => {
      if (!metricsRecorded) {
        metricsRecorded = true;
        for (const [model, stats] of modelStats) {
          try {
            // Technical: the model answered and the agent got somewhere (a provider error is not a quality verdict).
            // Verified: its last tests, or for the model that finished, a review verdict on it.
            const last = model === agent.model;
            const verified = stats.lastTests !== null ? stats.lastTests : last && agent.reviewed !== undefined ? agent.reviewed : null;
            this.router.record({ provider: "tool-engine", model, task: { surface: "tool-engine", text: agent.instructions, agentic: true }, passed: last ? e.status === "done" || e.status === "blocked" : true, verified, retryCount: stats.failedTests, costMicros: stats.costSamples ? stats.costMicros : null, elapsedMs: stats.elapsedMs });
          } catch { /* routing telemetry is best effort */ }
        }
      }
      this.emit(this.agentEvent(agent, e.status === "limit" ? "stopped" : e.status, e.summary.slice(0, 2000)));
      agent.status = e.status;
      agent.end = e;
      this.persist();
      return e;
    };
    if (resumed) this.emit({ type: "step", agentId: agent.id, name: agent.name, text: "Continuing where the work stopped." });
    let nudges = 0;
    let lastText = "";
    let busyWaits = 0;
    for (let step = 0; ; step++) {
      if (this.abort.signal.aborted) return end({ status: "stopped", summary: "Stopped." });
      const limit = this.budget.stopReason() ?? (step >= AGENT_TURNS ? `${agent.name} reached its limit of ${AGENT_TURNS} turns.` : null);
      if (limit) return end({ status: "limit", summary: `${limit}${lastText ? `\n\nWhere ${agent.name} was: ${lastText.slice(0, 1500)}` : ""}` });
      notesSeen = deliverNotes(messages, this.notes, notesSeen, agent.id);
      const price = this.o.models.find((m) => m.id === agent.model);
      const held = this.budget.reserve({ inputTokens: this.inputEstimate(system, messages, tools), maxOutput: MAX_TOKENS, inputPrice: price?.inputPrice ?? null, outputPrice: price?.outputPrice ?? null });
      if ("refused" in held) return end({ status: "limit", summary: `${held.refused}${lastText ? `\n\nWhere ${agent.name} was: ${lastText.slice(0, 1500)}` : ""}` });
      let turn: ModelTurn;
      const modelUsed = agent.model;
      const turnStartedAt = Date.now();
      try {
        turn = await this.turn(agent, system, messages, tools, held.maxOutput);
      } catch (error) {
        statsOf(modelUsed).elapsedMs += Date.now() - turnStartedAt;
        const e = error as ModelError;
        this.budget.release(held, null);
        if (e.kind === "cancelled") return end({ status: "stopped", summary: "Stopped." });
        // Orqestra AI holds the highest possible cost of every open request of the run: while other agents wait for
        // answers the run can be "busy" although little is spent. Wait for them and ask again; this is not a turn.
        if (e.code === "run_busy" && busyWaits < RUN_BUSY_WAITS) {
          busyWaits += 1;
          await (this.o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(Math.min(2000 * 2 ** (busyWaits - 1), 15_000));
          step -= 1;
          continue;
        }
        this.budget.record(agent, agent.model, null);
        // Orqestra AI refused the turn for the run's own limit: the run is at its limit, it did not fail.
        if (e.code === "run_budget" || e.code === "run_busy") return end({ status: "limit", summary: `${e.code === "run_busy" ? "This run's budget is too small for its agents to work at the same time." : e.message}${lastText ? `\n\nWhere ${agent.name} was: ${lastText.slice(0, 1500)}` : ""}` });
        // The person's own choice of lead model is kept: a busy model is not swapped for another behind their back.
        if (isUpstreamFailure(e.code) && this.o.qualityFirst && !(agent.kind === "lead" && this.o.leadModel)) {
          this.unavailableFamilies.add(upstreamFamily(modelUsed));
          const task: RoutingTask = { surface: "tool-engine", text: agent.instructions, agentic: true, qualityFirst: true };
          const next = chooseModel(this.o.models, assessTask(task).need, { router: this.router, task, qualityFirst: true, avoidFamilies: [...this.unavailableFamilies], budgetMicros: this.remaining() });
          if (next) {
            agent.model = next.model; agent.reasoning = next.reasoning;
            agent.parent?.delegatedModels.add(next.model);
            this.emit(this.agentEvent(agent, "working"));
            this.emit({ type: "step", agentId: agent.id, name: agent.name, text: `${modelUsed} is unavailable; continuing the same task on ${next.model}.` });
            continue;
          }
        }
        return end({ status: "failed", summary: e.message, failure: { kind: e.kind, message: e.message } });
      }
      busyWaits = 0;
      const stats = statsOf(modelUsed);
      stats.elapsedMs += Date.now() - turnStartedAt;
      if (typeof turn.usage?.chargedMicros === "number") { stats.costMicros += turn.usage.chargedMicros; stats.costSamples += 1; }
      this.budget.release(held, turn.usage);
      this.budget.record(agent, agent.model, turn.usage);
      if (turn.text.trim()) lastText = turn.text.trim();
      messages.push({ role: "assistant", content: turn.text, toolCalls: turn.toolCalls, ...(turn.carry?.length ? { carry: turn.carry, carryModel: modelUsed } : {}) });
      this.notesSeen.set(agent.id, notesSeen);
      this.persist();
      if (!turn.toolCalls.length) {
        if (agent.children.size) {
          if (nudges++ >= 3) return end({ status: "blocked", summary: "Subtask results were not collected; the integrated work is not verified." });
          messages.push({ role: "user", content: "Collect the remaining subtask results using wait_for_agents before finishing. Integrate their work and report any outstanding failures." });
          continue;
        }
        // An answer without tools: taken as the summary, unless it was cut off or empty.
        if (turn.finish !== "length" && turn.text.trim() && (agent.kind !== "reviewer" || nudges >= 1)) return end({ status: "done", summary: turn.text.trim() });
        if (nudges++ >= 3) return end({ status: "blocked", summary: lastText || `${agent.name} stopped without a result.` });
        messages.push({ role: "user", content: turn.finish === "length" ? "Your answer was cut off. Continue, using the tools; write large files in parts." : "Continue with the tools, or call finish with your summary." });
        continue;
      }
      let finished: AgentEnd | null = null;
      // Tests that failed in this step: a "done" in the same step has not seen them.
      let failedNow = false;
      for (const call of turn.toolCalls) {
        if (finished) {
          messages.push({ role: "tool", toolCallId: call.id, name: call.name, content: "Not run: you already called finish." });
          continue;
        }
        if (call.name === "finish" && agent.children.size && finishStatus(call.arguments) !== "blocked") {
          messages.push({ role: "tool", toolCallId: call.id, name: call.name, content: "Not finished: collect the remaining subtask results with wait_for_agents, integrate the work and handle outstanding failures, or finish with status blocked." });
          if (nudges++ >= 3) finished = { status: "blocked", summary: "Subtask results were not collected; the integrated work is not verified." };
          continue;
        }
        // A reviewer may finish on failing tests: that is its verdict.
        if (call.name === "finish" && failedNow && agent.kind !== "reviewer" && finishStatus(call.arguments) !== "blocked") {
          messages.push({ role: "tool", toolCallId: call.id, name: call.name, content: "Not finished: the tests failed in this same step. Read the failures and fix them, or finish with status blocked and say what still fails." });
          continue;
        }
        // Written down before a call that changes something runs, so it is never run again unknowingly (journal.ts).
        agent.pending.add(call.id);
        if (this.o.journal && !READ_ONLY_TOOLS.has(call.name)) { this.persist(); await this.flush(); }
        const out = await runTool(tools, call.name, call.arguments, ctx);
        const content = out.content.length > TOOL_OUTPUT ? `${out.content.slice(0, TOOL_OUTPUT)}\n[... cut: ${out.content.length - TOOL_OUTPUT} more characters ...]` : out.content;
        messages.push({ role: "tool", toolCallId: call.id, name: call.name, content });
        agent.pending.delete(call.id);
        this.persist();
        if (call.name === "run_tests" && /^Result: (FAILED|passed)/m.test(content)) {
          const passed = /^Result: passed/m.test(content);
          failedNow = !passed;
          const counts = changedSinceTests;
          changedSinceTests = false;
          if (counts || passed) statsOf(modelUsed).lastTests = passed;
          if (!passed && counts) {
            failedTests += 1;
            statsOf(modelUsed).failedTests += 1;
            // Not good enough yet: the router picks again with the failures counted, and must change something (more
            // reasoning on the same model, or another model). Whatever is cheapest to be good enough wins, not the dearest.
            // A lead model the person chose stays: only its reasoning may go up.
            const own = agent.kind === "lead" && this.o.leadModel ? this.o.models.filter((m) => m.id === agent.model) : this.o.models;
            const escalated = chooseModel(own, "standard", { router: this.router, task: { surface: "tool-engine", text: agent.instructions, agentic: true }, retryLevel: failedTests, escalateFrom: { model: agent.model, effort: agent.reasoning }, budgetMicros: this.remaining(), qualityFirst: Boolean(this.o.qualityFirst), avoidFamilies: [...this.unavailableFamilies] });
            if (escalated && (escalated.model !== agent.model || escalated.reasoning !== agent.reasoning)) {
              const switched = escalated.model !== agent.model;
              agent.model = escalated.model;
              agent.reasoning = escalated.reasoning;
              this.emit(this.agentEvent(agent, "working"));
              this.emit({ type: "step", agentId: agent.id, name: agent.name, text: switched ? `A test failed, so the next attempt uses ${agent.model}${agent.reasoning ? ` (${agent.reasoning} reasoning)` : ""}.` : `A test failed, so ${agent.model} now reasons more (${agent.reasoning}).` });
            }
          }
        }
        if (out.finish) finished = { status: out.finish.status, summary: out.finish.summary, ...(out.finish.approved !== undefined ? { approved: out.finish.approved } : {}), ...(out.finish.problems ? { problems: out.finish.problems } : {}) };
      }
      if (finished) {
        // Subtasks it started and did not wait for are waited for now, so nothing is left writing.
        if (agent.children.size) await this.waiting(() => Promise.allSettled(agent.children.values()));
        return end(finished);
      }
      // Output that was dropped is no longer in view: a file read again is then sent in full.
      if (compact(messages)) seen.clear();
    }
  }
}

// Keeps the conversation within reach of the model: old tool output is the first to go. Once over the limit it goes down
// to `to` of it, so this happens seldom and the earlier messages stay unchanged in between (prompt cache). True when
// something was removed.
export function compact(messages: EngineMessage[], limit = CONTEXT_CHARS, to = COMPACT_TO): boolean {
  const sizeOf = (m: EngineMessage) => m.content.length + (m.role === "assistant" ? m.toolCalls.reduce((t, c) => t + c.arguments.length, 0) : 0);
  let size = messages.reduce((n, m) => n + sizeOf(m), 0);
  if (size <= limit) return false;
  const target = limit * to;
  let removed = false;
  for (let i = 1; i < messages.length - 8 && size > target; i++) {
    const m = messages[i]!;
    const before = sizeOf(m);
    if (m.role === "tool" && m.content.length > 200) messages[i] = { ...m, content: "[older output removed to save space; run the tool again if you need it]" };
    else if (m.role === "assistant") messages[i] = { ...m, toolCalls: m.toolCalls.map((c) => (c.arguments.length > 2000 ? { ...c, arguments: JSON.stringify({ note: "large arguments removed to save space" }) } : c)) };
    const after = sizeOf(messages[i]!);
    if (after < before) { removed = true; size -= before - after; }
  }
  return removed;
}

// Puts the notes other agents shared since `from` at the end of this agent's latest message (a tool result or its
// instructions), so they arrive with its next turn without a new message. Returns where the next delivery starts.
export function deliverNotes(messages: EngineMessage[], notes: { agentId: string; name: string; text: string }[], from: number, agentId: string): number {
  const fresh = notes.slice(from).filter((n) => n.agentId !== agentId);
  const last = messages[messages.length - 1];
  if (!fresh.length || !last || last.role === "assistant") return fresh.length && last?.role === "assistant" ? from : notes.length;
  messages[messages.length - 1] = { ...last, content: `${last.content}\n\n[Notes from your team]\n${fresh.map((n) => `- ${n.name}: ${n.text}`).join("\n")}` };
  return notes.length;
}

// A team of several AIs: a subtask goes to a model family that is not already at work in this part of the run when
// one is just as able (sufficient, at most a quarter point lower expected quality) and costs at most half as much
// again. The work is then spread over the connected models, and their mistakes differ; the run budget still holds.
export function spreadChoice<T extends { model: string; choice: { expectedQuality: number; sufficient: boolean; estimatedCostMicros: number | null } }>(
  base: T | null, busyModels: string[], pick: (avoidFamilies: string[]) => T | null,
): T | null {
  if (!base) return null;
  const busy = [...new Set(busyModels.map(upstreamFamily))];
  if (!busy.includes(upstreamFamily(base.model))) return base;
  const other = pick(busy);
  if (!other || !other.choice.sufficient) return base;
  if (other.choice.expectedQuality < base.choice.expectedQuality - 0.25) return base;
  const a = base.choice.estimatedCostMicros, b = other.choice.estimatedCostMicros;
  if (a !== null && b !== null && b > a * 1.5) return base;
  return other;
}
