import { execFile } from "node:child_process";
import path from "node:path";
import { sharedLimits } from "./providers/limits-store";
import { MAX_MEMORY, MAX_MESSAGE_CHARS, PLAN_NEEDED, wantsTeamWork } from "./providers/history";
import { MAX_PER_MESSAGE, type Attachment } from "./attachments";
import { EFFORT_NAME, MODEL_NAME, providerEnv } from "./providers/process";
import { parseTeamMembers } from "./team/team-service";
import { instructionsFor, loadSkill, parseSkillRefs, profileStore, skillsFor } from "./capabilities/registry";
import { adapterOf, isConnectionId, isProviderId, isToolId, PROVIDER_IDS, type AdapterSet, type ChatEvent, type ChatHandle, type ChatTurn, type ManagerSkills, type ProviderId, type ProviderStatus, type TeamMember, type ToolId, type Usage } from "./providers/types";
import { MODEL_ID } from "./connections/openai-compatible";
import { modelTier } from "./team/routing";
import { DETAIL_OPEN, detailFor, detailRequest, parseCoordination, type Coordination } from "./manager-context";
import { ASK_ANYTHING_BLOCKER, canCoordinateOnly, CoordinatorFilter, directSpecialists, isSpecialistWork, isTeamConfigured, KIMI_BLOCKER, NO_SPECIALIST_BLOCKER, withoutSpecialistOutput, type DirectSpecialist } from "./manager-role";

// The chat between the window and the provider tools, free of Electron so it is unit-tested.
// Everything that arrives from the window is validated here before any tool is started.

export const MAX_HISTORY_ITEMS = 200;
export const MAX_RUNNING = 3;
const REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/;
const PROJECT_ID = /^[A-Za-z0-9_-]{1,100}$/;

const SHARED_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SendPayload {
  requestId: string;
  projectId: string;
  // "auto": the app picks the tool per message (pickTool).
  provider: ToolId | "auto";
  model: string | null;
  effort: string | null;
  history: ChatTurn[];
  text: string;
  // Absent for Ask anything (no project); empty for a project whose team has no agents yet.
  team?: TeamMember[] | undefined;
  attachments?: string[];
  memory?: string[];
  manager?: ManagerSkills;
  // Work directly in the project's folder (the project's own switch); main finds and checks the folder.
  direct?: boolean;
  // With direct: it may also run commands in the folder (the project's second switch).
  directCommands?: boolean;
  // With direct: it may also use the person's Chrome through the Claude in Chrome extension.
  directBrowser?: boolean;
  // A shared (Teams) project: its id, so Orqestra AI counts the use against the project's shared budget.
  sharedProjectId?: string;
  // Ask anything (no team in the payload): whether the person has an agent team in a project, so the strict
  // Manager role applies here too (manager-role.ts).
  teamConfigured?: boolean;
  // Phase 4: the team runs' structured results (manager-context.ts), for the Manager's compact status and details.
  coordination?: Coordination;
}

export function parseSend(value: unknown): SendPayload {
  if (!value || typeof value !== "object") throw new Error("Invalid chat request.");
  const v = value as Record<string, unknown>;
  if (typeof v.requestId !== "string" || !REQUEST_ID.test(v.requestId)) throw new Error("Invalid request id.");
  if (typeof v.projectId !== "string" || !PROJECT_ID.test(v.projectId)) throw new Error("Invalid project id.");
  if (!isToolId(v.provider) && v.provider !== AUTO) throw new Error("Unknown provider.");
  const model = v.model === null || v.model === undefined || v.model === "" ? null : v.model;
  // Connections' model ids may have a slash (hosted models); they never reach a command line.
  if (model !== null && (typeof model !== "string" || !(isConnectionId(v.provider) ? MODEL_ID : MODEL_NAME).test(model))) throw new Error("Invalid model.");
  const effort = v.effort === null || v.effort === undefined || v.effort === "" ? null : v.effort;
  if (effort !== null && (typeof effort !== "string" || !EFFORT_NAME.test(effort))) throw new Error("Invalid effort.");
  if (typeof v.text !== "string" || !v.text.trim() || v.text.length > MAX_MESSAGE_CHARS) throw new Error("The message is empty or too long.");
  const history = v.history ?? [];
  if (!Array.isArray(history) || history.length > MAX_HISTORY_ITEMS) throw new Error("Invalid history.");
  const turns: ChatTurn[] = history.map((turn: unknown) => {
    const t = turn as Record<string, unknown> | null;
    if (!t || (t.role !== "user" && t.role !== "assistant") || typeof t.text !== "string" || t.text.length > MAX_MESSAGE_CHARS) {
      throw new Error("Invalid history.");
    }
    return { role: t.role, text: t.text };
  });
  // No team at all (Ask anything) is not the same as a project whose team has no agents yet.
  const team = v.team === undefined ? undefined : parseTeamMembers(v.team);
  // The Manager's own skills, only in a project (Ask anything has no Manager tree).
  const manager = team && v.manager && typeof v.manager === "object" ? managerSkills(v.manager as Record<string, unknown>, v.text) : undefined;
  const attachments = v.attachments ?? [];
  if (!Array.isArray(attachments) || attachments.length > MAX_PER_MESSAGE || !attachments.every((a) => typeof a === "string")) throw new Error("Invalid attachments.");
  const memory = v.memory ?? [];
  if (!Array.isArray(memory) || memory.length > MAX_MEMORY || !memory.every((m) => typeof m === "string" && m.trim() && m.length <= 300)) throw new Error("Invalid project memory.");
  return { requestId: v.requestId, projectId: v.projectId, provider: v.provider as ToolId | "auto", model, effort, history: turns, text: v.text, ...(team ? { team } : {}), ...(attachments.length ? { attachments: attachments as string[] } : {}), ...(memory.length ? { memory: (memory as string[]).map((m) => m.trim()) } : {}), ...(manager ? { manager } : {}), ...(v.direct === true ? { direct: true, ...(v.directCommands === true ? { directCommands: true } : {}), ...(v.directBrowser === true ? { directBrowser: true } : {}) } : {}), ...(typeof v.sharedProjectId === "string" && SHARED_ID.test(v.sharedProjectId) ? { sharedProjectId: v.sharedProjectId } : {}), ...(!team && v.teamConfigured === true ? { teamConfigured: true } : {}), ...(team && parseCoordination(v.coordination) ? { coordination: parseCoordination(v.coordination)! } : {}) };
}

// What the Manager may use, read from the skill store now (so a skill added, turned off or removed
// counts from the next message). Full instructions load only for a skill the message invokes as /id.
export function managerSkills(raw: Record<string, unknown>, text: string): ManagerSkills {
  const refs = parseSkillRefs(raw);
  const skills = skillsFor(refs.agentKey, refs.projectSkills);
  const invoked = skills
    .filter((s) => new RegExp(`(^|\\s)/${s.id}(?![a-z0-9-])`, "i").test(text))
    .map((s) => ({ id: s.id, ...loadSkill(s.id) }))
    .filter((s): s is { id: string; name: string; instructions: string } => typeof s.instructions === "string");
  // A saved Manager (Agents page): its name and custom instructions, read from the profile store now.
  const profile = profileStore()?.get(refs.agentKey);
  const instructions = instructionsFor(refs.agentKey);
  return { skills, ...(invoked.length ? { invoked } : {}), ...(profile ? { name: profile.name } : {}), ...(instructions ? { instructions } : {}) };
}

export const AUTO = "auto";

// A quick question: short, no work asked for, nothing attached, not answering the Manager's questions.
export function isQuick(text: string, history: ChatTurn[], hasAttachments: boolean): boolean {
  return !hasAttachments && text.trim().length <= 400 && !wantsTeamWork(text, history);
}

// The model "Auto" picks from what the tool offers: for Claude Code, Haiku for quick questions and Sonnet
// otherwise; for Codex, a "mini" model for quick questions when there is one, and its default otherwise.
export function autoModel(provider: ToolId,payload: { text: string; history: ChatTurn[] }, hasAttachments: boolean, statuses: ProviderStatus[]): string | null {
  const quick = isQuick(payload.text, payload.history, hasAttachments);
  const offered = statuses.find((s) => s.provider === provider)?.models ?? [];
  const has = (id: string) => offered.length === 0 || offered.some((m) => m.id === id);
  if (provider === "claude") {
    const want = quick ? "haiku" : "sonnet";
    return has(want) ? want : null;
  }
  // Gemini (Antigravity CLI): a Flash model for quick questions when the plan offers one (fast, and light on the
  // limits), otherwise the plan's own default model. The names come from `agy models`, so they are matched, not fixed.
  if (provider === "gemini") {
    if (!quick) return null;
    return offered.find((m) => /flash/i.test(m.id) || /flash/i.test(m.label))?.id ?? null;
  }
  // A light model by its name (whole words: "gemini" is not "mini"), as team routing reads it.
  const light = offered.find((m) => modelTier(m.id) === "light");
  if (quick && light) return light.id;
  return offered.find((m) => m.isDefault)?.id ?? null;
}

// Which tool answers when the user chose "Auto": code and errors go to Codex, a very long text to Gemini, a PDF to
// Claude (Gemini reads text only here), a quick everyday question in Ask anything to Gemini (fast, and it spares the Claude and
// ChatGPT plans), and writing, studying, planning and design to Claude. In a project the Manager hands work
// to a team with its own markup, so there Gemini is not chosen unless it is the only tool. Only connected
// tools are chosen.
// Tools that only answer in text (no plan markup for a team, no files): Auto does not give them a project.
const TEXT_ONLY_TOOLS = new Set<ProviderId>(["gemini", "copilot", "kimi"]);
const WRITING_WORDS = /\b(write|rewrite|draft|essay|email|mail|letter|summari[sz]e|translate|plan|design|story|poem|improve|edit|skriv|skriva|skriv om|mejl|brev|uppsats|sammanfatta|översätt|planera|designa|berättelse|dikt|förbättra)\b/i;
export const LONG_TEXT_CHARS = 12_000;
const CODE_WORDS = /```|\b(code|coding|bug|bugs|debug|error|exception|stack ?trace|function|script|regex|sql|api|compile|refactor|unit tests?|typescript|javascript|python|java|rust|golang|c\+\+|html|css|kod|koda|kodar|bugg|buggar|felmeddelande|funktion|skript|programmera|programmering)\b/i;
function pickByTask(text: string, attachments: { kind: string }[], ready: ProviderId[], inProject: boolean, history: ChatTurn[]): { provider: ProviderId; reason: string } {
  const has = (p: ProviderId) => ready.includes(p);
  if (!ready.length) return { provider: "claude", reason: "no tool reported as ready" };
  if (ready.length === 1) return { provider: ready[0]!, reason: "the only connected tool" };
  const gemini = has("gemini") && !inProject;
  if (attachments.some((a) => a.kind === "pdf") && has("claude")) return { provider: "claude", reason: "reads the attached PDF" };
  // Gemini takes text only here: nothing with a picture or a PDF goes to it.
  const textOnly = !attachments.some((a) => a.kind !== "text");
  if (gemini && textOnly && text.length > LONG_TEXT_CHARS && text.length < 20_000) return { provider: "gemini", reason: "a very long text" };
  if (CODE_WORDS.test(text) && has("codex")) return { provider: "codex", reason: "code" };
  if (gemini && textOnly && !WRITING_WORDS.test(text) && !CODE_WORDS.test(text) && isQuick(text, history, attachments.length > 0)) return { provider: "gemini", reason: "a quick question" };
  if (has("claude")) return { provider: "claude", reason: "writing, explaining and planning" };
  return { provider: ready.find((p) => !TEXT_ONLY_TOOLS.has(p) || !inProject) ?? ready[0]!, reason: "the best connected tool" };
}

// How much of the tightest usage window each tool has left, in percent. Windows that have already
// started over are ignored; a tool that reports nothing is simply missing (unknown, not empty).
export const EXHAUSTED_PERCENT = 5;
export const TIGHT_PERCENT = 25;
export function usageLeft(statuses: ProviderStatus[], nowMs: number): Partial<Record<ProviderId, number>> {
  const left: Partial<Record<ProviderId, number>> = {};
  for (const st of statuses) {
    const open = st.limits.filter((l) => !(l.resetsAt && l.resetsAt * 1000 <= nowMs));
    if (open.length && isProviderId(st.provider)) left[st.provider] =Math.max(0, Math.min(...open.map((l) => 100 - l.usedPercent)));
  }
  return left;
}

// Auto: the task picks the tool (pickByTask), and the subscriptions' remaining usage can overrule it so
// all of them get used: a tool that is out is skipped, and one that is running low hands plain text
// work to a tool with clearly more left. Nothing with pictures or PDFs is moved. With no usage
// information the task decides alone.
export function pickTool(text: string, attachments: { kind: string }[], ready: ProviderId[], inProject = false, history: ChatTurn[] = [], left: Partial<Record<ProviderId, number>> = {}): { provider: ProviderId; reason: string } {
  const compatible = ready.filter(p => !attachments.some(a => a.kind !== "text") || p === "claude" || p === "codex");
  const preferred = inProject ? compatible.filter(p => !TEXT_ONLY_TOOLS.has(p)) : compatible;
  const primary = preferred.filter(p => (left[p] ?? 100) > EXHAUSTED_PERCENT);
  const usable = primary.length ? primary : compatible.filter(p => (left[p] ?? 100) > EXHAUSTED_PERCENT);
  if (!usable.length) throw new Error("No connected AI has usage available for this request. Choose another AI or wait for its limit to reset.");
  const base = pickByTask(text, attachments, compatible, inProject, history);
  const name = (p: ProviderId) => p === "claude" ? "Claude" : p === "codex" ? "Codex" : p;
  const have = (p: ProviderId) => left[p] ?? null;
  let pick = base.provider;
  let why = base.reason;
  if (!usable.includes(pick)) {
    // The usual tool is out: the task's choice among the tools that still have usage.
    pick = pickByTask(text, attachments, usable, inProject, history).provider;
    why = `${name(base.provider)} has used up its limit; ${base.reason}`;
  }
  const mine = have(pick);
  if (mine !== null && mine < TIGHT_PERCENT && attachments.every(a => a.kind === "text")) {
    const better = usable.filter((p) => p !== pick).map((p) => ({ p, v: have(p) })).filter((x) => x.v !== null && x.v >= mine + 30).sort((a, b) => b.v! - a.v!)[0];
    if (better) {
      pick = better.p;
      why = `${name(base.provider)} is running low (${Math.round(mine)}% left); ${name(better.p)} has ${Math.round(better.v!)}% left`;
    }
  }
  return { provider: pick, reason: why };
}

export type Emit = (requestId: string, event: ChatEvent) => void;

export class ChatService {
  private running = new Map<string, { projectId: string; handle: ChatHandle }>();
  private statusCache: { at: number; value: ProviderStatus[] } | null = null;

  constructor(
    private readonly adapters: AdapterSet,
    private readonly cwd: () => string,
    private readonly now: () => number = Date.now,
    // Teams: what teammates are doing in this project right now (null for a solo project).
    private readonly teamNow: (projectId: string) => string | null = () => null,
    // Files the user attached (main/attachments.ts), by id.
    private readonly attachmentFor: (id: string) => Attachment | null = () => null,
    // Work directly: the project's folder that allows changes (main/access), or null.
    private readonly workFolderFor: (projectId: string) => string | null = () => null,
  ) {}

  async providers(refresh: boolean): Promise<ProviderStatus[]> {
    if (!refresh && this.statusCache && this.now() - this.statusCache.at < 30_000) return this.statusCache.value;
    const value = await Promise.all(PROVIDER_IDS.map((id) => adapterOf(this.adapters, id).status().catch((error: unknown) => ({
      provider: id, name: id, installed: false, version: null, signedIn: false, plan: null, subscription: false, models: [], limits: [],
      problem: error instanceof Error ? error.message : String(error),
    }))));
    // Connections added under Add AI, after the subscription tools (read from disk; no network).
    if (this.adapters.connections) value.push(...await this.adapters.connections.statuses().catch(() => []));
    this.statusCache = { at: this.now(), value };
    return value;
  }

  // Statuses are read again on the next request (AI accounts saw a change).
  invalidate(): void {
    this.statusCache = null;
  }

  // Starts a reply. Throws (so the window gets the message) when the request is invalid, the same
  // project already has a reply running, or too many replies are running at once.
  start(raw: unknown, emit: Emit): string {
    const payload = parseSend(raw);
    if (this.running.has(payload.requestId)) throw new Error("This request is already running.");
    if ([...this.running.values()].some((r) => r.projectId === payload.projectId)) throw new Error("A reply is already being written in this project. Stop it or wait.");
    if (this.running.size >= MAX_RUNNING) throw new Error("Too many replies are running. Wait for one to finish.");
    const attachments = (payload.attachments ?? []).map((id) => {
      const found = this.attachmentFor(id);
      if (!found) throw new Error("An attached file is no longer available. Attach it again.");
      return found;
    });
    // "Auto" as the tool: the message decides which connected tool answers (pickTool), and then its model.
    // Auto chooses among the subscription tools only; a connection is used when the user picks it. The exception is
    // Orqestra AI in the customer app (paid from the person's Orqestra credits): Auto uses it when no subscription
    // tool is connected.
    // Strict Manager role (manager-role.ts): with an agent team the Manager only plans, delegates, coordinates and
    // talks, whatever tool and model the person chose for it. Busy or unavailable agents do not change that.
    const strict = isTeamConfigured(payload.team, payload.teamConfigured === true);
    const ready = (this.statusCache?.value ?? []).filter((s) => s.installed && s.subscription).map((s) => s.provider).filter(isProviderId).filter((p) => !strict || canCoordinateOnly(p));
    if (strict) {
      // Working directly with a team: a Builder does it, with its own tool and model, never the Manager's target.
      if (payload.direct) return this.startDelegatedDirect(payload, attachments, emit);
      if (!payload.team && isSpecialistWork(payload.text)) return this.block(payload, emit, ASK_ANYTHING_BLOCKER);
      if (payload.provider !== AUTO && !canCoordinateOnly(payload.provider)) return this.block(payload, emit, KIMI_BLOCKER);
    }
    const builtIn = (this.statusCache?.value ?? []).find((s) => s.billing === "orqestra" && s.installed && s.subscription)?.provider ?? null;
    let chatFallback: string | null = null;
    if (payload.direct) {
      const left = { ...sharedLimits.left(this.now()), ...usageLeft(this.statusCache?.value ?? [], this.now()), ...sharedLimits.blockedLeft(this.now()) };
      const directChoice = payload.provider === AUTO
        ? directTool(ready, Boolean(this.statusCache), left, Boolean(payload.directCommands) && !payload.directBrowser)
        : payload.provider === "claude" ? { provider: "claude" } : payload.provider === "codex" && payload.directCommands ? { provider: "codex" } : null;
      if (directChoice) return this.startDirect(payload, attachments, ready, emit);
      // An API model works directly with the Tool Engine: the connection the person picked, or with Auto, Orqestra AI.
      const engineTool = isConnectionId(payload.provider) ? payload.provider : payload.provider === AUTO ? builtIn : null;
      if (engineTool) return this.startEngine(payload, attachments, engineTool, emit);
      // Fall back to the chat without granting command or browser permissions or changing the person's AI.
      chatFallback = payload.provider === "codex" ? "Answering in chat: enable Run commands in Environment for Codex to change files." : "Answering in chat: no available AI can work directly with the current permissions.";
      payload.direct = false;
    }
    const routed: { provider: ToolId; reason: string } | null = payload.provider === AUTO && !ready.length && builtIn ? { provider: builtIn, reason: "Orqestra AI answers." } : payload.provider === AUTO ? pickTool(payload.text, attachments, ready, Boolean(payload.team), payload.history, { ...sharedLimits.left(this.now()), ...usageLeft(this.statusCache?.value ?? [], this.now()), ...sharedLimits.blockedLeft(this.now()) }) : null;
    const provider: ToolId = routed ? routed.provider : (payload.provider as ToolId);
    // "Auto" as the model: a quick question gets a light, fast model; work, files and longer questions a stronger one.
    const model = payload.model === AUTO || routed ? autoModel(provider, payload, attachments.length > 0, this.statusCache?.value ?? []) : payload.model;
    if (routed || chatFallback) emit(payload.requestId, { type: "routed", provider, model, reason: [chatFallback, routed?.reason].filter(Boolean).join(" ") });
    const request = {
      provider, model, effort: routed ? null : payload.effort, history: payload.history, text: payload.text, cwd: this.cwd(), ...(payload.team ? { team: payload.team } : {}),
      teamNow: this.teamNowFor(payload.projectId),
      ...(attachments.length ? { attachments } : {}),
      ...(payload.memory?.length ? { memory: payload.memory } : {}),
      ...(payload.manager ? { manager: payload.manager } : {}),
      ...(payload.sharedProjectId ? { sharedProjectId: payload.sharedProjectId } : {}),
      ...(strict ? { coordinatorOnly: true } : {}),
      // Phase 4: with a team the Manager gets the project's status from the runs' results, not from old messages.
      ...(strict && payload.coordination ? { coordination: payload.coordination } : {}),
    };
    // With a team, code in the Manager's reply is left out as it streams and in the finished text.
    const filter = strict ? new CoordinatorFilter() : null;
    const shown = (event: ChatEvent): ChatEvent | null => {
      if (!filter) return event;
      if (event.type === "delta") { const text = filter.push(event.text); return text ? { ...event, text } : null; }
      if (event.type === "completed" || event.type === "cancelled" || event.type === "failed") return { ...event, text: withoutSpecialistOutput(event.text) };
      return event;
    };
    let stopped = false;
    const current: { handle: ChatHandle | null } = { handle: null };
    const handle: ChatHandle = { events: (async function* () { yield* []; })(), stop: () => { stopped = true; current.handle?.stop(); } };
    this.running.set(payload.requestId, { projectId: payload.projectId, handle });
    void (async () => {
      const tried = new Set<ProviderId>();
      let tool = provider;
      let selectedModel = model;
      try {
        while (true) {
          if (isProviderId(tool)) tried.add(tool);
          let limitFailure: Extract<ChatEvent, { type: "failed" }> | null = null;
          const relay = (event: ChatEvent) => {
            if (payload.provider === AUTO && event.type === "failed" && event.reason === "usage_limit") limitFailure = event;
            else { const out = shown(event); if (out) emit(payload.requestId, out); }
          };
          const first = adapterOf(this.adapters, tool).chat({ ...request, provider: tool, model: selectedModel });
          current.handle = first;
          let answer = await relayUntilPlanNeeded(first, relay, Boolean(strict && request.coordination));
          // Phase 4: the Manager asked for a task's details. The app answers from the runs' results (no model is asked
          // for them) and asks the Manager once more, with the same model; it cannot ask for details again.
          const refs = answer && answer.text.trim() !== PLAN_NEEDED ? detailRequest(answer.text) : null;
          if (answer && refs) {
            const detail = detailFor(request.coordination, refs) ?? "Details you asked for: none of those tasks are in the project status.";
            const again = adapterOf(this.adapters, tool).chat({ ...request, provider: tool, model: selectedModel, detail });
            current.handle = again;
            const before = answer.usage;
            answer = await relayUntilPlanNeeded(again, (event) => relay(event.type === "completed" ? { ...event, usage: addUsage(before, event.usage) } : event));
            if (answer) answer = { ...answer, usage: addUsage(before, answer.usage) };
          }
          if (answer) {
            // With a team the Manager keeps the model it answered with: planning is its job, and a harder task is the
            // specialists' work, so it is never moved to a stronger model for it.
            const planModel = strict ? selectedModel : payload.model === AUTO || routed ? autoModel(tool, { text: payload.text, history: payload.history }, true, this.statusCache?.value ?? []) : selectedModel;
            const second = adapterOf(this.adapters, tool).chat({ ...request, provider: tool, model: planModel, planMode: true });
            current.handle = second;
            for await (const event of second.events) relay(event.type === "completed" ? { ...event, usage: addUsage(answer.usage, event.usage) } : event);
          }
          if (!limitFailure) break;
          const failure = limitFailure as Extract<ChatEvent, { type: "failed" }>;
          if (isProviderId(tool)) sharedLimits.exhausted(tool, failure.resetsAt);
          if (stopped) { emit(payload.requestId, { type: "cancelled", text: "" }); break; }
          const remaining = ready.filter(p => !tried.has(p));
          let next: ReturnType<typeof pickTool>;
          try { next = pickTool(payload.text, attachments, remaining, Boolean(payload.team), payload.history, { ...sharedLimits.left(this.now()), ...usageLeft(this.statusCache?.value ?? [], this.now()), ...sharedLimits.blockedLeft(this.now()) }); }
          catch { emit(payload.requestId, failure); break; }
          tool = next.provider;
          selectedModel = autoModel(tool, payload, attachments.length > 0, this.statusCache?.value ?? []);
          emit(payload.requestId, { type: "routed", provider: tool, model: selectedModel, reason: "The previous AI reached its usage limit; switching to an available AI.", restart: true });
        }
      } catch (error) {
        emit(payload.requestId, { type: "failed", reason: "crashed", message: error instanceof Error ? error.message : String(error), text: "" });
      } finally {
        this.running.delete(payload.requestId);
        // Limits and sign-in can change with every reply; read them fresh next time.
        this.statusCache = null;
      }
    })();
    return payload.requestId;
  }

  // Work directly with the Tool Engine (tool-engine/): an API model, with Orqestra's own tools, in the project's folder.
  // Commands run only with Run commands on; installing, pushing and the network are asked one at a time.
  private startEngine(payload: SendPayload, attachments: Attachment[], tool: ToolId, emit: Emit): string {
    let folder: string | null;
    try {
      folder = this.workFolderFor(payload.projectId);
    } catch {
      folder = null;
    }
    if (!folder) throw new Error("Working directly needs a folder that allows changes. Open Environment → Manage and allow changes for the project's folder.");
    const model = payload.provider === tool && payload.model !== AUTO ? payload.model : null;
    emit(payload.requestId, { type: "routed", provider: tool, model, reason: `works directly in ${path.basename(folder)} with Orqestra's tools${payload.directCommands ? " and runs commands there" : ""}` });
    const handle = adapterOf(this.adapters, tool).chat({
      provider: tool, model, effort: null, history: payload.history, text: payload.text, cwd: this.cwd(), workFolder: folder,
      ...(payload.directCommands ? { workCommands: true } : {}), ...(payload.directBrowser ? { workBrowser: true } : {}),
      ...(attachments.length ? { attachments } : {}), ...(payload.memory?.length ? { memory: payload.memory } : {}),
      ...(payload.sharedProjectId ? { sharedProjectId: payload.sharedProjectId } : {}),
    });
    this.running.set(payload.requestId, { projectId: payload.projectId, handle });
    const root = folder;
    void (async () => {
      try {
        for await (const event of handle.events) {
          if (event.type === "completed" || event.type === "cancelled" || event.type === "failed") {
            const changed = await changedFiles(root);
            if (changed) emit(payload.requestId, { type: "delta", text: `\n\n${changed}` });
            emit(payload.requestId, { ...event, text: `${event.text}${changed ? `\n\n${changed}` : ""}` });
          } else emit(payload.requestId, event);
        }
      } catch (error) {
        emit(payload.requestId, { type: "failed", reason: "crashed", message: error instanceof Error ? error.message : String(error), text: "" });
      } finally {
        this.running.delete(payload.requestId);
        this.statusCache = null;
      }
    })();
    return payload.requestId;
  }

  // Work directly: Claude Code reads and edits the project's own folder, like a developer in a terminal,
  // and the reply ends with the files that changed. No plan, no team, nothing to apply afterwards.
  private startDirect(payload: SendPayload, attachments: Attachment[], ready: ProviderId[], emit: Emit): string {
    let folder: string | null;
    try {
      folder = this.workFolderFor(payload.projectId);
    } catch {
      folder = null;
    }
    if (!folder) throw new Error("Working directly needs a folder that allows changes. Open Environment → Manage and allow changes for the project's folder.");
    // Chrome goes through Claude Code's extension, so with it on, Claude does the work.
    if (payload.provider === "codex" && !payload.directCommands) throw new Error("Codex needs Run commands enabled to work directly. Enable it in Environment, or turn off Work directly to chat with Codex.");
    if (payload.provider !== AUTO && payload.provider !== "claude" && payload.provider !== "codex") throw new Error("This AI cannot work directly in project files. Turn off Work directly to chat with the selected AI.");
    const pick = directTool(ready, Boolean(this.statusCache), { ...sharedLimits.left(this.now()), ...usageLeft(this.statusCache?.value ?? [], this.now()), ...sharedLimits.blockedLeft(this.now()) }, Boolean(payload.directCommands) && (!payload.directBrowser || payload.provider === "codex"), payload.provider === "claude" || payload.provider === "codex" ? payload.provider : null);
    if (!pick) throw new Error("Working directly uses Claude Code (or Codex, when Run commands is on). Connect one of them with your subscription in AI & Billing.");
    let tool = pick.provider;
    const model = payload.provider === tool && payload.model !== AUTO ? payload.model : null;
    emit(payload.requestId, { type: "routed", provider: tool, model, reason: `${pick.why ? `${pick.why}; ` : ""}works directly in ${path.basename(folder)}${payload.directCommands ? " and runs commands there" : ""}${payload.directBrowser && tool === "claude" ? ", with your Chrome" : ""}` });
    const request = {
      provider: tool, model, effort: payload.provider === tool ? payload.effort : null, history: payload.history, text: payload.text, cwd: this.cwd(), workFolder: folder, ...(payload.directCommands ? { workCommands: true } : {}), ...(payload.directBrowser && tool === "claude" ? { workBrowser: true } : {}),
      ...(attachments.length ? { attachments } : {}), ...(payload.memory?.length ? { memory: payload.memory } : {}),
    };
    let current = adapterOf(this.adapters, tool).chat(request);
    let stopped = false;
    const handle: ChatHandle = { events: current.events, stop: () => { stopped = true; current.stop(); } };
    this.running.set(payload.requestId, { projectId: payload.projectId, handle });
    const root = folder;
    void (async () => {
      try {
        const tried = new Set<ProviderId>();
        while (true) {
          tried.add(tool);
          let retry: Extract<ChatEvent, { type: "failed" }> | null = null;
          for await (const event of current.events) {
            if (event.type === "failed" && event.reason === "usage_limit") {
              sharedLimits.exhausted(tool, event.resetsAt);
              if (payload.provider === AUTO) { retry = event; continue; }
            }
            if (event.type === "completed" || event.type === "cancelled" || event.type === "failed") {
              const changed = await changedFiles(root);
              if (changed) emit(payload.requestId, { type: "delta", text: `\n\n${changed}` });
              const extra = changed ? `\n\n${changed}` : "";
              emit(payload.requestId, event.type === "completed" ? { ...event, text: `${event.text}${extra}` } : { ...event, text: `${event.text}${extra}` });
            } else emit(payload.requestId, event);
          }
          if (!retry) break;
          if (stopped) { emit(payload.requestId, { type: "cancelled", text: "" }); break; }
          const next = directTool(ready.filter(p => !tried.has(p)), true, { ...sharedLimits.left(this.now()), ...usageLeft(this.statusCache?.value ?? [], this.now()), ...sharedLimits.blockedLeft(this.now()) }, Boolean(payload.directCommands) && !payload.directBrowser);
          if (!next) { emit(payload.requestId, retry); break; }
          tool = next.provider;
          emit(payload.requestId, { type: "routed", provider: tool, model: null, reason: "The previous AI reached its usage limit; switching to an available AI to continue in the same folder.", restart: true });
          // Arbetet kan vara delvis gjort. Nästa AI fortsätter från de befintliga filerna.
          current = adapterOf(this.adapters, tool).chat({ ...request, provider: tool, model: null, effort: null, workBrowser: false, text: `${payload.text}\n\nThe previous AI reached its usage limit. Continue this request in the same folder. Inspect the current files first and preserve completed work; do not repeat actions that are already done.${retry.text ? `\nPrevious AI's partial output:\n${retry.text}` : ""}` });
        }
      } catch (error) {
        emit(payload.requestId, { type: "failed", reason: "crashed", message: error instanceof Error ? error.message : String(error), text: "" });
      } finally {
        this.running.delete(payload.requestId);
        this.statusCache = null;
      }
    })();
    return payload.requestId;
  }

  // A request the strict Manager role refuses (manager-role.ts): the reason is shown and nothing is sent to any tool.
  // The person decides what happens next.
  private block(payload: SendPayload, emit: Emit, message: string): string {
    setTimeout(() => emit(payload.requestId, { type: "failed", reason: "manager_role", message, text: "" }), 0);
    return payload.requestId;
  }

  // Work directly in a project with an agent team: a Builder works in the folder with its own tool and model
  // (manager-role.ts directSpecialists). After a usage limit the next such Builder continues; when none can, the
  // reason is shown. The Manager's own tool and model never do the work.
  private startDelegatedDirect(payload: SendPayload, attachments: Attachment[], emit: Emit): string {
    let folder: string | null;
    try {
      folder = this.workFolderFor(payload.projectId);
    } catch {
      folder = null;
    }
    if (!folder) throw new Error("Working directly needs a folder that allows changes. Open Environment → Manage and allow changes for the project's folder.");
    const statuses = this.statusCache?.value ?? [];
    const known = Boolean(this.statusCache);
    const left = () => ({ ...sharedLimits.left(this.now()), ...usageLeft(this.statusCache?.value ?? statuses, this.now()), ...sharedLimits.blockedLeft(this.now()) });
    const usable = (tool: ToolId, out: Set<ToolId>) => {
      if (out.has(tool)) return false;
      if (isConnectionId(tool)) return !known || statuses.some((s) => s.provider === tool && s.installed);
      return (!known || statuses.some((s) => s.provider === tool && s.installed && s.subscription)) && ((left() as Partial<Record<string, number>>)[tool] ?? 100) > EXHAUSTED_PERCENT;
    };
    const out = new Set<ToolId>();
    const candidates = () => directSpecialists(payload.team ?? [], (t) => usable(t, out), Boolean(payload.directCommands));
    const first = candidates()[0];
    if (!first) return this.block(payload, emit, `${NO_SPECIALIST_BLOCKER} ${payload.directCommands ? "Give a Developer Claude Code, Codex or an API connection and the permission to change files, sign it in, or wait for its usage limit to reset." : "Give a Developer Claude Code (or turn on Run commands for one on Codex) and the permission to change files, sign it in, or wait for its usage limit to reset."}`);
    const root = folder;
    const ask = (who: DirectSpecialist, text: string) => adapterOf(this.adapters, who.tool).chat({
      provider: who.tool, model: who.model, effort: null, history: payload.history, text, cwd: this.cwd(), workFolder: root,
      ...(payload.directCommands ? { workCommands: true } : {}), ...(payload.directBrowser && who.tool === "claude" ? { workBrowser: true } : {}),
      ...(attachments.length ? { attachments } : {}), ...(payload.memory?.length ? { memory: payload.memory } : {}),
      ...(payload.sharedProjectId ? { sharedProjectId: payload.sharedProjectId } : {}),
    });
    const routedTo = (who: DirectSpecialist, restart: boolean) => emit(payload.requestId, { type: "routed", provider: who.tool, model: who.model, reason: `${restart ? "The previous Developer reached its usage limit; " : ""}${who.name} (${who.role}) works directly in ${path.basename(root)}${payload.directCommands ? " and runs commands there" : ""}; the Manager only coordinates`, ...(restart ? { restart: true } : {}) });
    let who = first;
    routedTo(who, false);
    let current = ask(who, payload.text);
    let stopped = false;
    const handle: ChatHandle = { events: current.events, stop: () => { stopped = true; current.stop(); } };
    this.running.set(payload.requestId, { projectId: payload.projectId, handle });
    void (async () => {
      try {
        while (true) {
          let retry: Extract<ChatEvent, { type: "failed" }> | null = null;
          for await (const event of current.events) {
            if (event.type === "failed" && event.reason === "usage_limit") {
              if (isProviderId(who.tool)) sharedLimits.exhausted(who.tool, event.resetsAt);
              retry = event;
              continue;
            }
            if (event.type === "completed" || event.type === "cancelled" || event.type === "failed") {
              const changed = await changedFiles(root);
              if (changed) emit(payload.requestId, { type: "delta", text: `\n\n${changed}` });
              emit(payload.requestId, { ...event, text: `${event.text}${changed ? `\n\n${changed}` : ""}` });
            } else emit(payload.requestId, event);
          }
          if (!retry) break;
          if (stopped) { emit(payload.requestId, { type: "cancelled", text: "" }); break; }
          out.add(who.tool);
          const next = candidates()[0];
          if (!next) { emit(payload.requestId, { ...retry, message: `${retry.message} ${NO_SPECIALIST_BLOCKER}` }); break; }
          who = next;
          routedTo(who, true);
          current = ask(who, `${payload.text}\n\nThe previous AI reached its usage limit. Continue this request in the same folder. Inspect the current files first and preserve completed work; do not repeat actions that are already done.${retry.text ? `\nPrevious AI's partial output:\n${retry.text}` : ""}`);
        }
      } catch (error) {
        emit(payload.requestId, { type: "failed", reason: "crashed", message: error instanceof Error ? error.message : String(error), text: "" });
      } finally {
        this.running.delete(payload.requestId);
        this.statusCache = null;
      }
    })();
    return payload.requestId;
  }

  private teamNowFor(projectId: string): string | null {
    try {
      return this.teamNow(projectId);
    } catch {
      return null;
    }
  }

  stop(requestId: unknown): boolean {
    if (typeof requestId !== "string") return false;
    const run = this.running.get(requestId);
    if (!run) return false;
    run.handle.stop();
    return true;
  }

  stopAll(): void {
    for (const run of this.running.values()) run.handle.stop();
  }

  get runningCount(): number {
    return this.running.size;
  }
}

// Passes a reply's events on, except when the whole reply is the "plan needed" marker: then nothing
// of it is shown, and its completed event is returned so the caller can ask again. Text that could
// still turn out to be the marker is held back until it is clear.
// Phase 4: with `details` on, a reply that is only a request for task details (<orqestra-detail>) is held back the
// same way and returned.
export async function relayUntilPlanNeeded(handle: ChatHandle, emit: (event: ChatEvent) => void, details = false): Promise<Extract<ChatEvent, { type: "completed" }> | null> {
  let held: ChatEvent[] = [];
  let text = "";
  let open = true;
  for await (const event of handle.events) {
    if (event.type === "completed" && (event.text.trim() === PLAN_NEEDED || (details && detailRequest(event.text)))) return event;
    if (open && event.type === "delta") {
      text += event.text;
      const start = text.trimStart();
      if (PLAN_NEEDED.startsWith(start) || (details && (DETAIL_OPEN.startsWith(start) || start.startsWith(DETAIL_OPEN)))) {
        held.push(event);
        continue;
      }
      open = false;
      for (const h of held) emit(h);
      held = [];
    }
    if (open && event.type === "started") {
      held.push(event);
      continue;
    }
    if (open && event.type !== "delta") {
      open = false;
      for (const h of held) emit(h);
      held = [];
    }
    emit(event);
  }
  return null;
}

export function addUsage(a: Usage | null, b: Usage | null): Usage | null {
  if (!a || !b) return b ?? null;
  const sum = (x: number | null | undefined, y: number | null | undefined) => (x == null || y == null ? null : x + y);
  return { inputTokens: sum(a.inputTokens, b.inputTokens), outputTokens: sum(a.outputTokens, b.outputTokens), cachedInputTokens: sum(a.cachedInputTokens ?? 0, b.cachedInputTokens ?? 0) };
}

// What is changed in a git checkout now (`git status --porcelain`), as a short list for the end of a
// reply. Nothing when the folder is not a git checkout or nothing is changed.
export async function changedFiles(folder: string): Promise<string | null> {
  const out = await new Promise<string>((resolve) => {
    execFile("git", ["-C", folder, "status", "--porcelain", "--untracked-files=all"], { timeout: 15_000, maxBuffer: 1_000_000, windowsHide: true, env: providerEnv(process.env) }, (error, stdout) => resolve(error ? "" : String(stdout)));
  });
  const lines = out.split(/\r?\n/).filter((l) => l.trim()).map((l) => ({ code: l.slice(0, 2).trim(), file: l.slice(3).replace(/^"|"$/g, "") }));
  if (!lines.length) return null;
  const word = (c: string) => (c === "??" || c === "A" ? "new" : c === "D" ? "removed" : "changed");
  const shown = lines.slice(0, 20).map((l) => `- ${l.file} (${word(l.code)})`);
  return [`Changed in ${path.basename(folder)} (not committed):`, ...shown, ...(lines.length > 20 ? [`- and ${lines.length - 20} more`] : [])].join("\n");
}

// Working directly: Claude Code or Codex, whichever has clearly more left (or the one the person chose).
// (5% or less) and Codex has more left, but only with Run commands on, because Codex always works with
// its shell (inside its sandbox, in the folder, without network). Null when neither can do it.
export function directTool(ready: ProviderId[], known: boolean, left: Partial<Record<ProviderId, number>>, commands: boolean, chosen: ProviderId | null = null): { provider: ProviderId; why: string | null } | null {
  const claudeOk = (!known || ready.includes("claude")) && (chosen === "claude" || (left.claude ?? 100) > EXHAUSTED_PERCENT);
  const codexOk = commands && ready.includes("codex") && (chosen === "codex" || (left.codex ?? 100) > EXHAUSTED_PERCENT);
  // The person picked a tool in the message box: that one, when it can work directly.
  if (chosen === "codex" && codexOk) return { provider: "codex", why: null };
  if (chosen === "claude" && claudeOk) return { provider: "claude", why: null };
  if (chosen) return null;
  const claudeLeft = left.claude;
  const codexLeft = left.codex;
  // Spread the use: when both can, the one with clearly more left (20 points) takes it, so neither runs out.
  if (codexOk && claudeOk && typeof claudeLeft === "number" && typeof codexLeft === "number" && codexLeft >= claudeLeft + 20) {
    return { provider: "codex", why: `Codex has more left (${Math.round(codexLeft)}% vs ${Math.round(claudeLeft)}%), so Codex` };
  }
  if (codexOk && !claudeOk) return { provider: "codex", why: "Codex" };
  if (claudeOk && claudeLeft !== undefined && claudeLeft <= EXHAUSTED_PERCENT && codexOk) return { provider: "codex", why: `Claude is nearly used up (${Math.round(claudeLeft)}% left), so Codex` };
  return claudeOk ? { provider: "claude", why: null } : null;
}
