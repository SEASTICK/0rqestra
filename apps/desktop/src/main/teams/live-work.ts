// Live Sync phase 2: what teammates' agents are doing, in real time, through the Live Event Server.
//
// LiveWorkPublisher turns this computer's agent engine events (team/runner.ts TeamEvent) into a few
// small events for the shared project the local project is linked to:
//   agent.status       the current task of one agent and its status (the engine's own TaskStatus)
//   activity           a task started, finished, failed, was blocked or stopped; a run finished
// Only these fields leave the computer: run, task and agent ids, the agent's name and role, the
// status, the task's title and a short description from the plan (both scrubbed of local paths),
// the attempt and an ordering number. Never chat, prompts, terminal output, model answers, file
// contents, paths on this computer or credentials. A task the user gave one agent directly from its
// panel is a private request: it is shown as "Direct request" with no description.
// Nothing here calls an AI: it only reads events the engine already produces.
//
// LiveWorkStore keeps what teammates' apps sent: the latest status per task (a higher rev replaces a
// lower one, so a late or replayed event never overwrites newer status) and the activity feed
// (de-duplicated by the events' stable ids). It never sends anything, so incoming updates are never
// published again.

import crypto from "node:crypto";
import type { Plan } from "../team/plan";
import type { TaskStatus, TeamEvent } from "../team/runner";
import { shortText } from "./briefs";
import { isProviderId } from "../providers/types";
import type { ReceivedWorkEvent, WorkSnapshot } from "./live-sync";

export const TASK_STATUSES: readonly TaskStatus[] = ["waiting", "working", "waiting_context", "reviewing", "done", "unverified", "failed", "blocked", "stopped"];
export const ACTIVE_STATUSES: readonly TaskStatus[] = ["working", "waiting_context", "reviewing"];
export type ActivityAction = "run_started" | "task_started" | "task_done" | "task_failed" | "task_blocked" | "task_stopped" | "run_done" | "run_failed" | "run_stopped";
const ACTIONS: readonly ActivityAction[] = ["run_started", "task_started", "task_done", "task_failed", "task_blocked", "task_stopped", "run_done", "run_failed", "run_stopped"];

export const DIRECT_TITLE = "Direct request";
const SHORT_ID = /^[A-Za-z0-9_-]{1,80}$/;
const PROVIDER = /^[a-z][a-z0-9-]{0,39}$/;
// The twelve families of the project view (ui/project-tree.mjs FAMILIES), in their fixed order.
export const FAMILY_IDS = ["claude", "openai", "gemini", "deepseek", "kimi", "mistral", "grok", "qwen", "llama", "copilot", "perplexity", "cohere"] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface AgentStatusPayload {
  runId: string;
  taskId: string;
  agentId: string;
  agentName: string;
  role: string;
  status: TaskStatus;
  title: string;
  summary: string;
  attempt: number;
  rev: number;
  // Optional (newer clients): the model the agent really runs on, its tool, and the model's family. Older clients
  // leave them out, and a receiver without them shows the teammate's line only.
  model?: string;
  provider?: string;
  family?: string;
}
export interface ActivityPayload {
  action: ActivityAction;
  runId: string;
  taskId?: string;
  agentName?: string;
  title: string;
}

// A stable event id from its parts: the same event (republished after a reconnect, or retried) gets
// the same id, so the server and the other apps keep it once.
export function stableId(...parts: (string | number)[]): string {
  const h = crypto.createHash("sha256").update(parts.join("\u0000")).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${h.slice(18, 20)}-${h.slice(20, 32)}`;
}

// One line of text for the wire: no local paths, no control characters, at most max characters.
function line(text: unknown, max: number): string {
  const visible = [...String(text ?? "")].map((c) => (c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 ? " " : c)).join("");
  return shortText(visible, max);
}

// ---- publishing ---------------------------------------------------------------------------------

export interface LiveWorkPublisherDeps {
  // The shared project a local project is linked to, for the signed-in account (null: solo).
  linkFor: (localProjectId: string) => { sharedProjectId: string; userId: string } | null;
  isLive: (projectId: string) => boolean;
  publish: (projectId: string, kind: "agent.status" | "activity" | "checklist.changed", payload: Record<string, unknown>, id: string) => Promise<unknown>;
  // Whether the live server accepts the model of an agent (feature "agent.model"). An older server refuses unknown
  // fields, so without it the status goes out as before, without model and tool.
  sendsModel?: () => boolean;
  // This computer's own events, for its own activity feed (the server does not echo them back).
  onLocal?: (projectId: string, event: ReceivedWorkEvent) => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
}

interface TaskInfo {
  title: string;
  summary: string;
  role: string;
  agentId: string;
  agentName: string;
  status: TaskStatus;
  attempt: number;
  rev: number;
  sent: number;
  model?: string | undefined;
  provider?: string | undefined;
}

interface RunState {
  projectId: string;
  userId: string;
  runId: string;
  title: string;
  tasks: Map<string, TaskInfo>;
  agentNames: Map<string, string>;
  finishedAt: number | null;
}

const KEEP_FINISHED_MS = 30 * 60_000;
const MAX_OUTBOX = 50;
const FLUSH_MS = 150;

export class LiveWorkPublisher {
  private runs = new Map<string, RunState>();
  // Activity not yet accepted by the server, per project (sent again when the project is live).
  private outbox = new Map<string, { id: string; payload: ActivityPayload }[]>();
  private dirty = new Set<string>();
  private timer: unknown = null;
  private lastRev = 0;
  private readonly now: () => number;

  constructor(private readonly deps: LiveWorkPublisherDeps) {
    this.now = deps.now ?? Date.now;
  }

  // An engine event of a run in a local project. Solo projects (no link) publish nothing.
  onRunEvent(info: { runId: string; localProjectId: string; plan: Plan }, event: TeamEvent): void {
    if (event.type === "run-started") {
      const link = this.deps.linkFor(info.localProjectId);
      if (!link) return;
      const direct = info.plan.tasks.some((t) => t.open);
      const run: RunState = {
        projectId: link.sharedProjectId,
        userId: link.userId,
        runId: info.runId,
        title: direct ? DIRECT_TITLE : line(info.plan.goal, 160) || "Team run",
        tasks: new Map(),
        agentNames: new Map(),
        finishedAt: null,
      };
      for (const t of event.tasks) {
        const planned = info.plan.tasks.find((p) => p.id === t.id);
        const open = planned?.open === true;
        run.agentNames.set(t.agentId, t.agentName);
        run.tasks.set(t.id, {
          title: open ? DIRECT_TITLE : line(t.title, 160) || "Task",
          summary: open ? "" : line(planned?.goal ?? "", 300),
          role: line(t.role, 40) || "Agent",
          agentId: t.agentId,
          agentName: line(t.agentName, 48) || "Agent",
          status: "waiting",
          attempt: 0,
          rev: this.rev(),
          sent: -1,
        });
        this.dirty.add(`${info.runId}\u0000${t.id}`);
      }
      this.runs.set(info.runId, run);
      this.activity(run, { action: "run_started", runId: run.runId, title: run.title }, stableId(run.userId, run.runId, "run_started"));
      this.schedule();
      return;
    }
    const run = this.runs.get(info.runId);
    if (!run) return;
    if (event.type === "task") {
      const task = run.tasks.get(event.taskId);
      if (!task) return;
      const before = task.status;
      const attemptBefore = task.attempt;
      if (event.agentId && SHORT_ID.test(event.agentId)) {
        task.agentId = event.agentId;
        task.agentName = line(run.agentNames.get(event.agentId) ?? task.agentName, 48) || "Agent";
      }
      if (event.tool && isProviderId(event.tool)) task.provider = event.tool;
      task.status = event.status;
      task.attempt = Math.max(0, Math.min(100, event.attempt | 0));
      task.rev = this.rev();
      this.dirty.add(`${run.runId}\u0000${event.taskId}`);
      const action = taskAction(before, attemptBefore, event.status, task.attempt);
      if (action) this.activity(run, { action, runId: run.runId, taskId: event.taskId, agentName: task.agentName, title: task.title }, stableId(run.userId, run.runId, event.taskId, action, task.attempt));
      this.schedule();
      return;
    }
    if (event.type === "output") {
      // The model a call really ran on (after routing): sent with the task's next status, not on its own.
      const task = run.tasks.get(event.taskId);
      if (!task || event.kind !== "work") return;
      const model = typeof event.model === "string" ? line(event.model, 120) : "";
      const provider = event.tool && isProviderId(event.tool) ? event.tool : task.provider;
      if (model && (model !== task.model || provider !== task.provider)) {
        task.model = model;
        task.provider = provider;
        task.rev = this.rev();
        this.dirty.add(`${run.runId}\u0000${event.taskId}`);
        this.schedule();
      }
      return;
    }
    if (event.type === "switch") {
      // A backup agent took over (usage limit): the task now belongs to that agent.
      run.agentNames.set(event.toId, event.toName);
      const task = run.tasks.get(event.taskId);
      if (task && SHORT_ID.test(event.toId)) {
        task.agentId = event.toId;
        task.agentName = line(event.toName, 48) || "Agent";
        task.provider = isProviderId(event.toTool) ? event.toTool : undefined;
        task.model = undefined;
        task.rev = this.rev();
        this.dirty.add(`${run.runId}\u0000${event.taskId}`);
        this.schedule();
      }
      return;
    }
    if (event.type === "run-resumed") {
      run.finishedAt = null;
      return;
    }
    if (event.type === "run-finished") {
      run.finishedAt = this.now();
      const action: ActivityAction = event.status === "done" ? "run_done" : event.status === "failed" ? "run_failed" : "run_stopped";
      // A retry finishes the same run again: one feed line per finish.
      this.activity(run, { action, runId: run.runId, title: run.title }, stableId(run.userId, run.runId, action, this.finishCount(run.runId)));
      this.schedule();
    }
  }

  // The project's channel was joined again (reconnect, or the server restarted): send the current
  // status of this computer's agents again, and any activity the server did not accept yet. The ids
  // are stable, so nothing is shown twice.
  rejoined(projectId: string): void {
    this.prune();
    for (const run of this.runs.values()) {
      if (run.projectId !== projectId) continue;
      for (const [taskId, t] of run.tasks) {
        t.sent = -1;
        this.dirty.add(`${run.runId}\u0000${taskId}`);
      }
    }
    this.schedule();
  }

  // A checklist item this user changed (through the app's own change functions). Receivers re-read it
  // from Supabase, the source of truth.
  checklistChanged(projectId: string, itemId: string, version: number): void {
    if (!UUID.test(projectId) || !UUID.test(itemId) || !Number.isInteger(version) || version < 1) return;
    if (!this.deps.isLive(projectId)) return;
    void this.deps.publish(projectId, "checklist.changed", { itemId, version }, stableId(projectId, itemId, version)).catch(() => undefined);
  }

  // For tests and the window: what this computer would show for its own agents.
  own(projectId: string): AgentStatusPayload[] {
    const out: AgentStatusPayload[] = [];
    for (const run of this.runs.values()) if (run.projectId === projectId) for (const [taskId, t] of run.tasks) out.push(this.payload(run, taskId, t));
    return out;
  }

  private finishes = new Map<string, number>();
  private finishCount(runId: string): number {
    const n = (this.finishes.get(runId) ?? 0) + 1;
    this.finishes.set(runId, n);
    return n;
  }

  private rev(): number {
    this.lastRev = Math.max(this.lastRev + 1, this.now());
    return this.lastRev;
  }

  private payload(run: RunState, taskId: string, t: TaskInfo): AgentStatusPayload {
    return { runId: run.runId, taskId, agentId: t.agentId, agentName: t.agentName, role: t.role, status: t.status, title: t.title, summary: t.summary, attempt: t.attempt, rev: t.rev, ...(t.model ? { model: t.model } : {}), ...(t.provider ? { provider: t.provider } : {}) };
  }

  // Live Sync phase 3: a start held back by coordination (a teammate holds its files, or ownership could
  // not be confirmed) shows in the feed as blocked, with the plan's title only.
  coordinationBlocked(info: { runId: string; localProjectId: string; title: string }): void {
    const link = this.deps.linkFor(info.localProjectId);
    if (!link || !SHORT_ID.test(info.runId)) return;
    const run = { projectId: link.sharedProjectId, userId: link.userId } as RunState;
    const n = (this.blockedCount.get(info.runId) ?? 0) + 1;
    this.blockedCount.set(info.runId, n);
    this.activity(run, { action: "task_blocked", runId: info.runId, title: line(info.title, 160) || "Team run" }, stableId(link.userId, info.runId, "coordination_blocked", n));
    this.schedule();
  }
  private blockedCount = new Map<string, number>();

  private activity(run: RunState, payload: ActivityPayload, id: string): void {
    const list = this.outbox.get(run.projectId) ?? [];
    if (!list.some((a) => a.id === id)) list.push({ id, payload });
    this.outbox.set(run.projectId, list.slice(-MAX_OUTBOX));
    this.deps.onLocal?.(run.projectId, { projectId: run.projectId, seq: 0, kind: "activity", id, payload: { ...payload }, senderId: run.userId, sentAt: new Date(this.now()).toISOString() });
  }

  private schedule(): void {
    if (this.timer) return;
    const set = this.deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.timer = set(() => {
      this.timer = null;
      this.flush();
    }, FLUSH_MS);
  }

  // Sends the latest status of each changed task (several changes in a moment become one event) and
  // the waiting activity, for projects that are live. The rest waits for rejoined().
  flush(): void {
    for (const key of [...this.dirty]) {
      const [runId, taskId] = key.split("\u0000") as [string, string];
      const run = this.runs.get(runId);
      const t = run?.tasks.get(taskId);
      if (!run || !t) {
        this.dirty.delete(key);
        continue;
      }
      if (!this.deps.isLive(run.projectId)) continue;
      this.dirty.delete(key);
      if (t.sent === t.rev) continue;
      const rev = t.rev;
      t.sent = rev;
      const payload = this.payload(run, taskId, t);
      if (!this.deps.sendsModel?.()) {
        delete payload.model;
        delete payload.provider;
      }
      void this.deps.publish(run.projectId, "agent.status", { ...payload }, stableId(run.userId, runId, taskId, rev)).catch(() => {
        // Not accepted (disconnected, or the server refused): sent again on rejoin if still newest.
        if (t.sent === rev) t.sent = -1;
      });
    }
    for (const [projectId, list] of this.outbox) {
      if (!this.deps.isLive(projectId) || !list.length) continue;
      for (const item of [...list]) {
        void this.deps.publish(projectId, "activity", { ...item.payload }, item.id).then(
          () => {
            const now = this.outbox.get(projectId) ?? [];
            this.outbox.set(projectId, now.filter((a) => a.id !== item.id));
          },
          () => undefined,
        );
      }
    }
  }

  private prune(): void {
    const t = this.now();
    for (const [id, run] of this.runs) if (run.finishedAt !== null && t - run.finishedAt > KEEP_FINISHED_MS) this.runs.delete(id);
  }
}

// The feed line for a task's status change, if any.
export function taskAction(before: TaskStatus, attemptBefore: number, after: TaskStatus, attempt: number): ActivityAction | null {
  const active = (s: TaskStatus) => ACTIVE_STATUSES.includes(s);
  if (after === "working" && (!active(before) || attempt !== attemptBefore)) return "task_started";
  if (after === before && attempt === attemptBefore) return null;
  if (after === "done" || after === "unverified") return "task_done";
  if (after === "failed") return "task_failed";
  if (after === "blocked") return "task_blocked";
  if (after === "stopped") return "task_stopped";
  return null;
}

// ---- receiving ----------------------------------------------------------------------------------

export interface PartnerTask extends AgentStatusPayload {
  userId: string;
  sentAt: string;
}
export interface ActivityItem extends ActivityPayload {
  id: string;
  userId: string;
  sentAt: string;
}
// One teammate's agent, with the task it works on now (or did last).
export interface PartnerAgent {
  userId: string;
  agentId: string;
  agentName: string;
  role: string;
  status: TaskStatus;
  title: string;
  summary: string;
  runId: string;
  taskId: string;
  sentAt: string;
  model?: string;
  provider?: string;
  family?: string;
}
// stale: this computer is not connected to the project's channel now, so the status may be out of date.
export interface ProjectWork {
  agents: PartnerAgent[];
  activity: ActivityItem[];
  stale: boolean;
  updatedAt: string | null;
}

const MAX_TASKS = 300;
const MAX_ACTIVITY = 100;
const TASK_MAX_AGE_MS = 12 * 3600_000;

const s = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() && [...v].length <= max ? v : null);

export function parseAgentStatus(p: Record<string, unknown>): AgentStatusPayload | null {
  const runId = typeof p.runId === "string" && SHORT_ID.test(p.runId) ? p.runId : null;
  const taskId = typeof p.taskId === "string" && SHORT_ID.test(p.taskId) ? p.taskId : null;
  const agentId = typeof p.agentId === "string" && SHORT_ID.test(p.agentId) ? p.agentId : null;
  const agentName = s(p.agentName, 48);
  const role = s(p.role, 40);
  const title = s(p.title, 160);
  const status = TASK_STATUSES.includes(p.status as TaskStatus) ? (p.status as TaskStatus) : null;
  if (!runId || !taskId || !agentId || !agentName || !role || !title || !status) return null;
  if (!Number.isSafeInteger(p.rev) || (p.rev as number) < 0 || !Number.isSafeInteger(p.attempt)) return null;
  const summary = typeof p.summary === "string" && [...p.summary].length <= 300 ? p.summary : "";
  const out: AgentStatusPayload = { runId, taskId, agentId, agentName, role, status, title, summary, attempt: p.attempt as number, rev: p.rev as number };
  // Optional fields: anything malformed is dropped, the status itself still counts.
  const model = s(p.model, 120);
  if (model && !/[\p{Cc}]/u.test(model)) out.model = model;
  if (typeof p.provider === "string" && PROVIDER.test(p.provider)) out.provider = p.provider;
  if ((FAMILY_IDS as readonly string[]).includes(p.family as string)) out.family = p.family as string;
  return out;
}

export function parseActivity(p: Record<string, unknown>): ActivityPayload | null {
  const action = ACTIONS.includes(p.action as ActivityAction) ? (p.action as ActivityAction) : null;
  const runId = typeof p.runId === "string" && SHORT_ID.test(p.runId) ? p.runId : null;
  const title = s(p.title, 160);
  if (!action || !runId || !title) return null;
  const out: ActivityPayload = { action, runId, title };
  if (typeof p.taskId === "string" && SHORT_ID.test(p.taskId)) out.taskId = p.taskId;
  const agentName = s(p.agentName, 48);
  if (agentName) out.agentName = agentName;
  return out;
}

export class LiveWorkStore {
  private tasks = new Map<string, Map<string, PartnerTask>>();
  private feed = new Map<string, ActivityItem[]>();
  private live = new Map<string, boolean>();
  private updated = new Map<string, string>();

  constructor(private readonly opts: { selfId: () => string | null; onChange?: (projectId: string) => void; now?: () => number }) {}

  // An event from a teammate (or this computer's own activity). Returns whether anything changed.
  apply(event: ReceivedWorkEvent): boolean {
    const changed = this.take(event);
    if (changed) this.touch(event.projectId, event.sentAt);
    return changed;
  }

  // The server's work state after a join: merged with what is known (newer status wins).
  snapshot(snap: WorkSnapshot): void {
    let changed = false;
    for (const e of [...snap.agents, ...snap.activity]) changed = this.take(e) || changed;
    this.live.set(snap.projectId, true);
    this.updated.set(snap.projectId, new Date((this.opts.now ?? Date.now)()).toISOString());
    this.opts.onChange?.(snap.projectId);
    void changed;
  }

  // Whether this computer is connected to the project's channel.
  setLive(projectId: string, live: boolean): void {
    if (this.live.get(projectId) === live) return;
    this.live.set(projectId, live);
    this.opts.onChange?.(projectId);
  }

  // Forget a project (access ended, or signed out): nothing of it stays shown.
  forget(projectId?: string): void {
    const ids = projectId ? [projectId] : [...new Set([...this.tasks.keys(), ...this.feed.keys()])];
    for (const id of ids) {
      this.tasks.delete(id);
      this.feed.delete(id);
      this.updated.delete(id);
      this.opts.onChange?.(id);
    }
  }

  view(projectId: string): ProjectWork {
    const self = this.opts.selfId();
    const now = (this.opts.now ?? Date.now)();
    const byAgent = new Map<string, PartnerTask>();
    for (const t of this.tasks.get(projectId)?.values() ?? []) {
      if (t.userId === self) continue;
      if (Date.parse(t.sentAt) && now - Date.parse(t.sentAt) > TASK_MAX_AGE_MS) continue;
      const key = `${t.userId}:${t.agentId}`;
      const best = byAgent.get(key);
      // The task an agent works on now wins over one it finished; otherwise the newest.
      const rank = (x: PartnerTask) => (ACTIVE_STATUSES.includes(x.status) ? 1 : 0);
      if (!best || rank(t) > rank(best) || (rank(t) === rank(best) && t.rev > best.rev)) byAgent.set(key, t);
    }
    const agents = [...byAgent.values()]
      .map((t) => ({ userId: t.userId, agentId: t.agentId, agentName: t.agentName, role: t.role, status: t.status, title: t.title, summary: t.summary, runId: t.runId, taskId: t.taskId, sentAt: t.sentAt, ...(t.model ? { model: t.model } : {}), ...(t.provider ? { provider: t.provider } : {}), ...(t.family ? { family: t.family } : {}) }))
      .sort((a, b) => a.userId.localeCompare(b.userId) || a.agentName.localeCompare(b.agentName));
    const activity = [...(this.feed.get(projectId) ?? [])].sort((a, b) => a.sentAt.localeCompare(b.sentAt));
    return { agents, activity, stale: this.live.get(projectId) !== true, updatedAt: this.updated.get(projectId) ?? null };
  }

  private take(event: ReceivedWorkEvent): boolean {
    if (!UUID.test(event.projectId) || !event.senderId) return false;
    if (event.kind === "agent.status") {
      const p = parseAgentStatus(event.payload);
      if (!p) return false;
      const map = this.tasks.get(event.projectId) ?? new Map<string, PartnerTask>();
      const key = `${event.senderId}:${p.runId}:${p.taskId}`;
      const old = map.get(key);
      // Older or equal status (a replay, a late delivery) never replaces newer status.
      if (old && old.rev >= p.rev) return false;
      map.delete(key);
      map.set(key, { ...p, userId: event.senderId, sentAt: event.sentAt || new Date(0).toISOString() });
      while (map.size > MAX_TASKS) map.delete(map.keys().next().value as string);
      this.tasks.set(event.projectId, map);
      return true;
    }
    if (event.kind === "activity") {
      const p = parseActivity(event.payload);
      if (!p) return false;
      const list = this.feed.get(event.projectId) ?? [];
      if (list.some((a) => a.id === event.id)) return false;
      list.push({ ...p, id: event.id, userId: event.senderId, sentAt: event.sentAt || new Date(0).toISOString() });
      list.sort((a, b) => a.sentAt.localeCompare(b.sentAt));
      this.feed.set(event.projectId, list.slice(-MAX_ACTIVITY));
      return true;
    }
    return false;
  }

  private touch(projectId: string, sentAt: string): void {
    this.updated.set(projectId, sentAt || new Date((this.opts.now ?? Date.now)()).toISOString());
    this.opts.onChange?.(projectId);
  }
}
