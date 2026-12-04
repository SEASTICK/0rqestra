import fs from "node:fs";
import path from "node:path";
import type { Plan } from "../team/plan";
import type { TaskStatus, TeamEvent } from "../team/runner";
import { shortText } from "./briefs";
import { DIRECT_TITLE, stableId, taskAction, type ActivityAction } from "./live-work";

// Universal Workspace phase 4: the team's work, durably and in order, next to the file changes
// (workspace_events, migration …_workspace_sync.sql). The Live Event Server (phase 2) shows the same
// work instantly but forgets it; this log is what a teammate who was offline catches up from.
//
// WorkLogPublisher turns this computer's agent engine events into a few compact entries for the shared
// project the local project is linked to:
//   agent.activity     a task started, finished, failed, was blocked or stopped; a run started or finished
//   task.progress      a task's status, with how many of the run's tasks are done
//   review.status      a review started, approved or asked for changes (with the reviewer's name)
//   workspace.version  the workspace version this computer's copy has reached
// Each entry has a stable operation id (a hash of what it is), so sending it again after a lost answer
// or a reconnect is harmless. Only short titles (scrubbed of local paths) and ids leave the computer:
// never prompts, chat, output, file contents or paths on this computer. Nothing here calls an AI.
//
// WorkLogReader reads the entries after the last one seen (catch-up), per project, whenever the project's
// briefs channel announces a change or is joined again after a connection loss.

export type WorkKind = "agent.activity" | "task.progress" | "review.status" | "workspace.version";
type Append = (projectId: string, opId: string, kind: WorkKind, info: Record<string, unknown>) => Promise<unknown>;

const line = (text: unknown, max: number) => shortText([...String(text ?? "")].map((c) => (c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 ? " " : c)).join(""), max);
const SHORT_ID = /^[A-Za-z0-9_-]{1,80}$/;
const MAX_OUTBOX = 200;

interface RunInfo { projectId: string; userId: string; title: string; tasks: Map<string, { title: string; status: TaskStatus; attempt: number }>; names: Map<string, string> }

export interface WorkLogPublisherDeps {
  linkFor: (localProjectId: string) => { sharedProjectId: string; userId: string } | null;
  append: Append;
  // A refusal that will never succeed (not a member, read-only, bad entry): the entry is dropped.
  permanent?: (error: unknown) => boolean;
}

export class WorkLogPublisher {
  private runs = new Map<string, RunInfo>();
  private outbox: { projectId: string; opId: string; kind: WorkKind; info: Record<string, unknown> }[] = [];
  private flushing: Promise<void> | null = null;

  constructor(private readonly deps: WorkLogPublisherDeps) {}

  pending(): number {
    return this.outbox.length;
  }

  private queue(projectId: string, opId: string, kind: WorkKind, info: Record<string, unknown>): void {
    if (this.outbox.some((e) => e.opId === opId)) return;
    this.outbox.push({ projectId, opId, kind, info });
    if (this.outbox.length > MAX_OUTBOX) this.outbox.splice(0, this.outbox.length - MAX_OUTBOX);
    void this.flush();
  }

  private progress(run: RunInfo, runId: string, taskId: string): void {
    const t = run.tasks.get(taskId);
    if (!t) return;
    const done = [...run.tasks.values()].filter((x) => x.status === "done" || x.status === "unverified").length;
    this.queue(run.projectId, stableId(run.userId, runId, taskId, "progress", t.status, t.attempt), "task.progress", { runId, taskId, status: t.status, done, total: Math.max(1, run.tasks.size), title: t.title });
  }

  private activity(run: RunInfo, action: ActivityAction, runId: string, extra: { taskId?: string; agentName?: string; title: string }, ...idParts: (string | number)[]): void {
    this.queue(run.projectId, stableId(run.userId, runId, "activity", action, ...idParts), "agent.activity", { action, runId, ...extra });
  }

  onRunEvent(info: { runId: string; localProjectId: string; plan: Plan }, event: TeamEvent): void {
    if (!SHORT_ID.test(info.runId)) return;
    if (event.type === "run-started") {
      const link = this.deps.linkFor(info.localProjectId);
      if (!link) return;
      const direct = info.plan.tasks.some((t) => t.open);
      const run: RunInfo = { projectId: link.sharedProjectId, userId: link.userId, title: direct ? DIRECT_TITLE : line(info.plan.goal, 160) || "Team run", tasks: new Map(), names: new Map() };
      for (const t of event.tasks) {
        if (!SHORT_ID.test(t.id)) continue;
        const open = info.plan.tasks.find((p) => p.id === t.id)?.open === true;
        run.tasks.set(t.id, { title: open ? DIRECT_TITLE : line(t.title, 160) || "Task", status: "waiting", attempt: 0 });
        run.names.set(t.agentId, line(t.agentName, 48) || "Agent");
      }
      this.runs.set(info.runId, run);
      this.activity(run, "run_started", info.runId, { title: run.title });
      return;
    }
    const run = this.runs.get(info.runId);
    if (!run) return;
    if (event.type === "task") {
      const t = run.tasks.get(event.taskId);
      if (!t) return;
      const before = t.status;
      const attemptBefore = t.attempt;
      t.status = event.status;
      t.attempt = Math.max(0, Math.min(100, event.attempt | 0));
      if (before === t.status && attemptBefore === t.attempt) return;
      this.progress(run, info.runId, event.taskId);
      const agentName = event.agentId ? run.names.get(event.agentId) : undefined;
      const action = taskAction(before, attemptBefore, t.status, t.attempt);
      if (action) this.activity(run, action, info.runId, { taskId: event.taskId, ...(agentName ? { agentName } : {}), title: t.title }, event.taskId, t.attempt);
      if (t.status === "reviewing" && before !== "reviewing") this.queue(run.projectId, stableId(run.userId, info.runId, event.taskId, "review", "in_review", t.attempt), "review.status", { runId: info.runId, taskId: event.taskId, status: "in_review", title: t.title, round: t.attempt });
      if (t.status === "unverified") this.queue(run.projectId, stableId(run.userId, info.runId, event.taskId, "review", "unverified", t.attempt), "review.status", { runId: info.runId, taskId: event.taskId, status: "unverified", title: t.title, round: t.attempt });
      return;
    }
    if (event.type === "review") {
      const t = run.tasks.get(event.taskId);
      if (!t) return;
      const reviewer = run.names.get(event.reviewerId);
      const status = event.approved ? "approved" : "changes_requested";
      this.queue(run.projectId, stableId(run.userId, info.runId, event.taskId, "review", status, t.attempt), "review.status", { runId: info.runId, taskId: event.taskId, status, ...(reviewer ? { reviewer } : {}), title: t.title, round: t.attempt });
      return;
    }
    if (event.type === "switch") {
      run.names.set(event.toId, line(event.toName, 48) || "Agent");
      return;
    }
    if (event.type === "run-finished") {
      const action: ActivityAction = event.status === "done" ? "run_done" : event.status === "failed" ? "run_failed" : "run_stopped";
      this.activity(run, action, info.runId, { title: run.title }, [...run.tasks.values()].map((t) => `${t.status}:${t.attempt}`).join(","));
    }
  }

  // The copy of a shared project's workspace on this computer reached a version.
  versionReached(projectId: string, userId: string, version: number, files: number): void {
    if (!Number.isSafeInteger(version) || version < 0) return;
    this.queue(projectId, stableId(userId, projectId, "workspace.version", version), "workspace.version", { version, files: Math.max(0, files | 0) });
  }

  // Sends what is waiting, in order; stops at the first entry that cannot be sent now (tried again later).
  flush(): Promise<void> {
    if (this.flushing) return this.flushing;
    this.flushing = (async () => {
      while (this.outbox.length) {
        const e = this.outbox[0]!;
        try {
          await this.deps.append(e.projectId, e.opId, e.kind, e.info);
        } catch (error) {
          if (!this.deps.permanent?.(error)) return;
        }
        this.outbox.shift();
      }
    })().finally(() => {
      this.flushing = null;
    });
    return this.flushing;
  }
}

// ---- reading (catch-up) ----------------------------------------------------------------------------

export interface WorkEntry { seq: number; opId: string; kind: WorkKind; info: Record<string, unknown>; actor: string | null; at: string }
// head: the project's latest version. last: the last entry read. unseen: entries after the one this
// computer had seen when the app last ran (what happened while it was away).
export interface WorkLogView { head: number; last: number; entries: WorkEntry[]; versions: Record<string, number>; unseen: number; caughtUpAt: number | null }

const KEEP = 100;
const KINDS: WorkKind[] = ["agent.activity", "task.progress", "review.status", "workspace.version"];

export interface WorkLogReaderDeps {
  read: (projectId: string, since: number) => Promise<Record<string, unknown>>;
  // Where the last entry seen of each project is kept (survives a restart).
  file: string;
  onChange?: (projectId: string) => void;
  now?: () => number;
}

export class WorkLogReader {
  private views = new Map<string, WorkLogView>();
  private reading = new Map<string, Promise<void>>();
  private readonly seenAtStart: Record<string, number>;

  constructor(private readonly deps: WorkLogReaderDeps) {
    this.seenAtStart = this.seen();
  }

  private seen(): Record<string, number> {
    try {
      const v = JSON.parse(fs.readFileSync(this.deps.file, "utf8")) as { seen?: Record<string, number> };
      return v.seen && typeof v.seen === "object" ? v.seen : {};
    } catch {
      return {};
    }
  }

  private saveSeen(projectId: string, seq: number): void {
    const all = { ...this.seen(), [projectId]: seq };
    fs.mkdirSync(path.dirname(this.deps.file), { recursive: true });
    const tmp = `${this.deps.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ seen: all }));
    fs.renameSync(tmp, this.deps.file);
  }

  view(projectId: string): WorkLogView {
    return this.views.get(projectId) ?? { head: 0, last: 0, entries: [], versions: {}, unseen: 0, caughtUpAt: null };
  }

  forget(): void {
    this.views.clear();
  }

  // Reads the entries after the last one read, in order (after a restart: the recent part of the log).
  // An entry already read is kept once (by seq and operation id), so overlapping, repeated or replayed
  // reads change nothing; a log that no longer reaches back continues from what is still there.
  catchUp(projectId: string): Promise<void> {
    const running = this.reading.get(projectId);
    if (running) return running;
    const p = (async () => {
      const known = this.views.get(projectId);
      const view: WorkLogView = known ? { ...known, entries: [...known.entries], versions: { ...known.versions } } : this.view(projectId);
      let since = known ? known.last : -1;
      for (let pages = 0; pages < 50; pages++) {
        const r = await this.deps.read(projectId, Math.max(since, 0));
        const head = Number(r.head) || 0;
        const oldest = Number(r.oldest) || 1;
        view.head = head;
        const start = Math.max(oldest - 1, head - KEEP, 0);
        if (since < 0 || r.resync === true) {
          if (since === start) break;
          since = start;
          if (since >= head) break;
          continue;
        }
        const events = Array.isArray(r.events) ? (r.events as Record<string, unknown>[]) : [];
        for (const e of events) {
          const seq = Number(e.seq);
          if (!Number.isSafeInteger(seq) || seq <= since) continue;
          since = seq;
          if (!KINDS.includes(e.kind as WorkKind)) continue;
          const opId = String(e.op_id ?? "");
          if (view.entries.some((x) => x.seq === seq || (opId && x.opId === opId))) continue;
          const info = (e.info ?? {}) as Record<string, unknown>;
          const entry: WorkEntry = { seq, opId, kind: e.kind as WorkKind, info, actor: typeof e.actor === "string" ? e.actor : null, at: String(e.at ?? "") };
          view.entries.push(entry);
          if (entry.kind === "workspace.version" && entry.actor && Number.isSafeInteger(info.version)) view.versions[entry.actor] = Math.max(view.versions[entry.actor] ?? 0, info.version as number);
        }
        if (!events.length || since >= head) break;
      }
      view.last = Math.max(since, 0);
      view.entries = view.entries.sort((a, b) => a.seq - b.seq).slice(-KEEP);
      const seenBefore = this.seenAtStart[projectId] ?? 0;
      view.unseen = view.entries.filter((e) => e.seq > seenBefore).length;
      view.caughtUpAt = (this.deps.now ?? Date.now)();
      this.views.set(projectId, view);
      this.saveSeen(projectId, view.last);
      this.deps.onChange?.(projectId);
    })().finally(() => this.reading.delete(projectId));
    this.reading.set(projectId, p);
    return p;
  }
}
