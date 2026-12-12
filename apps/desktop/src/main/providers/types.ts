import type { SpecialistIntegration } from "../capabilities/tool-catalog";
import type { Attachment } from "../attachments";
// What the chat needs from a provider tool, independent of which tool it is. The first adapters
// drive the user's own subscription tools (Claude Code, Codex, Gemini CLI); API-key adapters can be added
// behind the same interface later (docs/backend-plan.md, phase 7).

export type ProviderId = "claude" | "codex" | "gemini" | "copilot" | "kimi";
export const PROVIDER_IDS: readonly ProviderId[] = ["claude", "codex", "gemini", "copilot", "kimi"];
// The name each tool goes by in messages.
export const TOOL_DISPLAY: Record<ProviderId, string> = { claude: "Claude Code", codex: "Codex", gemini: "Gemini", copilot: "GitHub Copilot", kimi: "Kimi" };

// A connection the user added under Add AI (an API provider or their own LLM), by its stable id. The three
// subscription tools keep their old ids ("claude", "codex", "gemini") as their connection ids, so every agent
// saved before connections existed still points at the same tool (main/connections/store.ts).
export type ConnectionId = `conn_${string}`;
export type ToolId = ProviderId | ConnectionId;
export const CONNECTION_ID = /^conn_[a-z0-9]{10,32}$/;
export const isConnectionId = (value: unknown): value is ConnectionId => typeof value === "string" && CONNECTION_ID.test(value);
export const isProviderId = (value: unknown): value is ProviderId => PROVIDER_IDS.includes(value as ProviderId);
export const isToolId = (value: unknown): value is ToolId => isProviderId(value) || isConnectionId(value);

export interface ChatTurn {
  role: "user" | "assistant";
  text: string;
}

export interface ChatRequest {
  provider: ToolId;
  model: string | null;
  // Auto within one AI company (chat-service SendPayload.family): the Tool Engine picks among its models only.
  family?: string;
  effort: string | null;
  history: ChatTurn[];
  text: string;
  // Team runs: the part of the prompt that is the same on every request of one role (fixed rules, answer format), sent
  // ahead of text so the provider's prompt cache can reuse it. Only for an adapter with takesStable; the runner puts it
  // at the start of text for any other.
  stable?: string;
  // Team runs (step 2): one continuing conversation per agent. The first request with an id starts it, later ones
  // (resume: true) continue it. Only for an adapter with takesSession; never two requests of one session at once.
  session?: { id: string; resume: boolean };
  cwd: string;
  // Team runs send their own full prompt; the chat's Manager preamble and history are not added.
  raw?: boolean;
  // The agents in the tree, so the Manager can plan work for them.
  team?: TeamMember[];
  // What teammates are doing in a shared project right now (Teams), or nothing for a solo project.
  teamNow?: string | null;
  // Send the planning instructions whatever the message says (the Manager asked for them).
  planMode?: boolean;
  // Files and images the user added to this message (main/attachments.ts).
  attachments?: Attachment[];
  // Lasting facts and decisions saved for this project (project memory).
  memory?: string[];
  // Work directly: the project's own folder (granted with changes allowed). The tool reads and edits
  // files there itself, as Claude Code does in a terminal; it runs no commands. Main checks the folder.
  workFolder?: string;
  // With workFolder: it may also run commands there (tests, builds), like a developer in a terminal.
  workCommands?: boolean;
  // With workFolder: it may also use the person's own Chrome through the Claude in Chrome extension
  // (their sign-ins, like Canvas): open pages, read them, click and download.
  workBrowser?: boolean;
  // A shared (Teams) project's id: Orqestra AI records the use against its shared budget.
  sharedProjectId?: string;
  // Asks the person before a web search leaves this computer (chat-service webPermit, access/direct-approvals.ts).
  // Every search made for this request, by Orqestra or by an agent, goes through it.
  webPermit?: (query: string) => Promise<boolean>;
  // The Manager's own skills (Capabilities), read from the skill store for this message: names and
  // short descriptions, plus the full instructions of a skill the user invoked by name (/id).
  manager?: ManagerSkills;
  // A saved agent answering in the chat (chat-service chatAgentPrompt): the prompt opens with who it is.
  agent?: string;
  // Strict Manager role (manager-role.ts): this request is the Manager's in a project with an agent team (or Ask
  // anything for someone who has one). It may only plan, delegate, coordinate and talk: the prompt says so, and the
  // adapter ends the reply if the tool still tries any tool step.
  coordinatorOnly?: boolean;
  // Phase 4 (manager-context.ts): the team runs' structured results, for the Manager's compact project status, and
  // the task details it asked for (from the same results, no model call).
  coordination?: import("../manager-context").Coordination;
  // What the person asked to see (visual-format.ts): the prompt then explains just those block types.
  visual?: import("../visual-format").VisualKind[];
  projectProtocol?: string;
  detail?: string;
  // Web search results (or the rule for answering without them) for a question about current facts (web-research.ts).
  webContext?: string;
  // Shared router injected by the trusted main process; never accepted from renderer IPC.
  router?: import("../intelligent-routing").IntelligentRouter;
}

export interface ManagerSkills {
  skills: { id: string; name: string; description: string }[];
  invoked?: { id: string; name: string; instructions: string }[];
  // A saved Manager profile (Agents page): its name and custom instructions.
  name?: string;
  instructions?: string;
}

export interface TeamMember {
  name: string;
  role: string;
  // True when the agent runs on Claude Code, Codex, Gemini, Copilot or Kimi; an agent without a tool cannot work yet.
  ready: boolean;
  // The tool and model it runs on, so the Manager can give each task to the agent best suited for it.
  tool?: ToolId | null;
  model?: string | null;
  // The models its tool offers, which the Manager may choose per task.
  models?: string[];
  // Skills (Capabilities): the agent's permanent key, the project's skills that are on for it, and
  // what it may use (filled in by the main process from the skill store; short descriptions only).
  agentKey?: string;
  projectSkills?: string[];
  skills?: { id: string; name: string; description: string }[];
  // Phase 3 (team/assignment.ts): declared capabilities and permissions, and its priority within its role.
  capabilities?: string[];
  permissions?: string[];
  priority?: number;
  // Phase 4: working on a task of a running team run now (still in the team; its work waits in the queue).
  busy?: boolean;
}

// Every input token (cached ones included), output tokens, and how many input tokens came from the
// cache. null means the tool did not report it (see usage.ts for how each tool counts).
export interface Usage {
  inputTokens: number | null;
  outputTokens: number | null;
  cachedInputTokens?: number | null;
  // What Orqestra AI charged for it, in micro-dollars (0.000001 USD). Only Orqestra AI reports it.
  chargedMicros?: number | null;
}

export interface RateLimit {
  label: string;
  usedPercent: number;
  windowMinutes: number | null;
  // When the window starts over (Unix seconds), when the tool says so.
  resetsAt?: number | null;
}

export type FailureReason =
  | "not_installed"
  | "not_signed_in"
  | "not_subscription"
  | "usage_limit"
  | "timeout"
  | "provider_error"
  | "crashed"
  // Strict Manager role (manager-role.ts): the Manager may not do this, or tried a tool it may not use.
  | "manager_role";

export type ChatEvent =
  | { type: "started"; model: string | null }
  // "Auto" chose the tool and model for this message (sent once, before the reply).
  | { type: "routed"; provider: ToolId; model: string | null; reason: string; restart?: boolean }
  | { type: "delta"; text: string }
  // A model call starts (or the quick check): who works now and on what, for the status line while the reply is
  // written. model is null while Orqestra assesses the task (the check's model is known only from its answer).
  | { type: "working"; activity: "assessing" | "searching" | "answering" | "planning" | "details"; provider: ToolId; model: string | null; effort: string | null }
  // How the model was chosen, for the label under the reply (sent once the choice is final, before the reply).
  | { type: "route"; route: RouteDetails }
  // Working directly: one of the Tool Engine's agents started, changed status or ended (the project tree shows each
  // as its own box, under the agent that started it).
  | { type: "agent"; agent: ChatAgent }
  // The reply waits for the person: it needs access it was not given (web search sends words from the message to a
  // search service outside this computer). reason: why; sends: what would leave the computer; to: where it goes. The
  // reply continues by itself after Allow, Always allow (this project) or Deny (chat:answer-permission).
  | { type: "permission"; need: "web"; reason: string; sends: string[]; to: string }
  // elapsedMs: from the message being sent to the finished reply, the quick check included.
  // calls: every model call the reply made, as reported (chat replies only): who wrote it, and any switch on the way.
  | { type: "completed"; text: string; usage: Usage | null; limits: RateLimit[]; elapsedMs?: number; calls?: ReplyCall[] }
  | { type: "cancelled"; text: string; calls?: ReplyCall[] }
  // resetsAt: when a usage limit resets (seconds since the epoch), only when the provider reported it.
  | { type: "failed"; reason: FailureReason; message: string; text: string; resetsAt?: number | null; calls?: ReplyCall[]; failureCode?: FailureCode };

// An AI company behind Orqestra AI refused a call (supabase/functions/ai-gateway/core.ts): out of credit, set up
// wrong, busy, refused the request as sent, or failed. None of these is the person's own limit and none was charged,
// so Auto may try another company's model. (Rejected: a request one company refuses, another may take; an empty
// company account has also looked like this, since some companies report it as an invalid request.)
export type UpstreamFailure = "provider_busy" | "provider_no_balance" | "provider_config" | "provider_rejected" | "provider_error";
export const UPSTREAM_FAILURES: readonly string[] = ["provider_busy", "provider_no_balance", "provider_config", "provider_rejected", "provider_error"];
export function isUpstreamFailure(code: unknown): code is UpstreamFailure {
  return typeof code === "string" && UPSTREAM_FAILURES.includes(code);
}

// empty_answer: the model answered with nothing (often its reasoning used the whole output limit). Unlike an
// upstream refusal it was charged, so Auto tries another model only a limited number of times.
export type FailureCode = UpstreamFailure | "empty_answer";
// A failure that says nothing about the person's own limits: Auto may finish the task with another model.
export function canTryAnotherModel(code: unknown): code is FailureCode {
  return isUpstreamFailure(code) || code === "empty_answer";
}

export interface ChatAgent {
  id: string;
  parentId: string | null;
  depth: number;
  name: string;
  role: string;
  kind: "lead" | "worker" | "reviewer";
  model: string;
  task: string | null;
  status: "working" | "done" | "blocked" | "failed" | "stopped";
}

// How a reply's model was chosen (chat-service.ts routeDetails): shown behind a click under the reply.
export interface RouteDetails {
  provider: ToolId;
  model: string;
  modelName: string;
  effort: string | null;
  // 1 (trivial) to 5 (very hard); null when the person chose the model (nothing was assessed).
  complexity: number | null;
  // "you": the person chose the model; "auto": Orqestra chose it.
  chosenBy?: "auto" | "you";
  taskType: string;
  reasons: string[];
  // One sentence: why this model and level.
  why: string;
  // How the answer is presented, when more than text: "text + interactive graph".
  presentation?: string | null;
  estimatedCostMicros: number | null;
  // The quick check, when the rules were unsure and a cheap model judged the task.
  check: { level: number; why: string; model: string | null; costMicros: number | null; effort?: string | null; inputTokens?: number | null; outputTokens?: number | null; elapsedMs?: number | null } | null;
  // In a team project with an Auto Manager: which model leads now, and whether it took over from another.
  lead?: { change: "chosen" | "kept" | "handover"; lead: { provider: string; model: string; effort: string | null; taskType: string; since: number }; from: { provider: string; model: string; modelName: string } | null; why: string; answeredBy?: "lead" | "other" };
}

// One model call behind a reply, as it really happened. purpose: "answer" wrote the reply, "detail" answered again with
// a task's details, "plan" wrote the plan. Values a tool did not report are null, never estimated.
export interface ReplyCall {
  purpose: "answer" | "detail" | "plan";
  provider: ToolId;
  model: string | null;
  modelName: string | null;
  effort: string | null;
  // Whether the model offers reasoning levels at all (null: not known). With levels and no effort sent, the
  // provider's default level was used.
  levels: boolean | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cachedInputTokens: number | null;
  costMicros: number | null;
  elapsedMs: number | null;
  outcome: "completed" | "failed" | "cancelled" | "limit";
  // Why the next call went to another AI (a usage limit), when it did.
  switchedBecause?: string;
}

export interface ModelOption {
  id: string;
  label: string;
  efforts: string[];
  isDefault: boolean;
  // Only for models the gateway lists (Orqestra AI): what each can take and costs (USD per million tokens), so
  // automatic routing chooses from real prices and abilities.
  abilities?: string[];
  inputPrice?: number | null;
  outputPrice?: number | null;
  // Days the AI company must keep the requests (Claude Fable 5.2: 30), when the gateway says so.
  retentionDays?: number;
}

export interface ProviderStatus {
  provider: ToolId;
  name: string;
  installed: boolean;
  version: string | null;
  signedIn: boolean;
  plan: string | null;
  // True only when the tool is signed in with a subscription. A chat is never started otherwise,
  // so 0rqestra can never cause pay-per-use API billing by accident.
  subscription: boolean;
  models: ModelOption[];
  limits: RateLimit[];
  // When `limits` were last read (milliseconds). Claude Code reports them only during a reply, so they
  // can be from earlier; null or absent when they were read just now.
  limitsAt?: number | null;
  problem: string | null;
  // How the tool is signed in: a subscription, an API key (never used by 0rqestra), or something else
  // (a cloud provider, a token from the environment). Null when signed out or unknown.
  authMethod?: AuthMethod | null;
  // Where the tool was found, for AI accounts. Never a choice the window can make.
  binaryPath?: string | null;
  source?: string | null;
  // True when the tool is installed but its version or sign-in state could not be read.
  checkFailed?: boolean;
  // How using it is paid: the user's subscription, an API key billed per use by the provider, or a local model.
  // For a connection, `subscription` above means "the user set it up and accepted how it is billed".
  // "orqestra": Orqestra AI, paid from the person's Orqestra credits (main/orqestra-ai).
  billing?: "subscription" | "api" | "local" | "orqestra";
  // Set for connections added under Add AI.
  connection?: ConnectionSummary;
}

export type ConnectionRole = "chat" | "planning" | "research" | "tools" | "files" | "commands";

export interface ConnectionSummary {
  id: ConnectionId;
  vendor: string;
  method: string;
  roles: ConnectionRole[];
}

export type AuthMethod = "subscription" | "api_key" | "other";

export interface ChatHandle {
  events: AsyncIterable<ChatEvent>;
  stop(): void;
}

export interface ProviderAdapter {
  readonly id: ToolId;
  // Takes ChatRequest.stable apart from the text (Claude Code: in its system prompt, which it caches).
  readonly takesStable?: boolean;
  // Keeps a conversation across requests (ChatRequest.session), and removes it from disk when the run ends.
  readonly takesSession?: boolean;
  endSession?(id: string, cwd: string): Promise<void>;
  readonly specialistIntegration?: SpecialistIntegration;
  status(): Promise<ProviderStatus>;
  chat(request: ChatRequest): ChatHandle;
}

// The adapters the app runs. Claude Code and Codex are always there; others (Gemini) may be missing, for
// example in a test that only needs two tools. A missing tool answers as "not installed".
// `connections` serves the connections added under Add AI (main/connections), when the app has them.
export interface ConnectionAdapters {
  adapter(id: ConnectionId): ProviderAdapter | null;
  statuses(): Promise<ProviderStatus[]>;
}
export type AdapterSet = Record<"claude" | "codex", ProviderAdapter> & Partial<Record<ProviderId, ProviderAdapter>> & { connections?: ConnectionAdapters };

export function adapterOf(set: AdapterSet, id: ToolId): ProviderAdapter {
  const found = isConnectionId(id) ? set.connections?.adapter(id) : set[id];
  if (found) return found;
  const name = isConnectionId(id) ? "This AI connection" : TOOL_DISPLAY[id];
  const missing = isConnectionId(id) ? "This AI connection was removed. Add it again under Add AI, or choose another AI in the agent's settings." : `${name} is not available.`;
  const events = (): ChatHandle => {
    const queue = new EventQueue<ChatEvent>();
    queue.push({ type: "failed", reason: "not_installed", message: missing, text: "" });
    queue.end();
    return { events: queue, stop: () => {} };
  };
  return {
    id,
    status: async () => ({ provider: id, name, installed: false, version: null, signedIn: false, plan: null, subscription: false, models: [], limits: [], problem: missing }),
    chat: events,
  };
}

// A small push-based async queue: adapters push events as they arrive, the caller iterates.
export class EventQueue<T> implements AsyncIterable<T> {
  private items: T[] = [];
  private waiting: ((result: IteratorResult<T>) => void) | null = null;
  private ended = false;

  push(item: T): void {
    if (this.ended) return;
    if (this.waiting) {
      const resolve = this.waiting;
      this.waiting = null;
      resolve({ value: item, done: false });
    } else {
      this.items.push(item);
    }
  }

  end(): void {
    if (this.ended) return;
    this.ended = true;
    if (this.waiting) {
      const resolve = this.waiting;
      this.waiting = null;
      resolve({ value: undefined, done: true });
    }
  }

  get isEnded(): boolean {
    return this.ended;
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        const item = this.items.shift();
        if (item !== undefined) return Promise.resolve({ value: item, done: false });
        if (this.ended) return Promise.resolve({ value: undefined, done: true });
        return new Promise((resolve) => {
          this.waiting = resolve;
        });
      },
    };
  }
}
