import type { ApprovalKind, ApprovalRequest } from "../../desktop/src/main/tool-engine/permissions";

// The cloud queue (supabase/migrations/20261214100000_cloud_runs.sql), as the worker sees it. SupabaseQueue calls
// the database functions with the service role; MemoryQueue does the same in memory, for tests and the local
// prototype.

export interface ClaimedRun {
  id: string;
  userId: string;
  projectId: string;
  goal: string;
  repoUrl: string | null;
  preapproved: ApprovalKind[];
  limits: unknown;
  budgetMicros: number;
  attempt: number;
  journal: unknown;
}

export type EndStatus = "done" | "blocked" | "limit" | "stopped" | "failed";
export type EventKind = "agent" | "step" | "text" | "status" | "file" | "preview";

export interface CloudQueue {
  claim(worker: string, leaseSeconds: number): Promise<ClaimedRun | null>;
  // null: this worker no longer holds the run.
  heartbeat(run: string, worker: string, leaseSeconds: number): Promise<{ stop: boolean } | null>;
  save(run: string, worker: string, journal: unknown): Promise<boolean>;
  event(run: string, worker: string, kind: EventKind, data: unknown): Promise<boolean>;
  ask(run: string, worker: string, request: ApprovalRequest): Promise<string>;
  // The person's answer, or null while there is none. giveUp: no answer came in time; the question is closed with no.
  answer(run: string, worker: string, approval: string, giveUp?: boolean): Promise<boolean | null>;
  finish(run: string, worker: string, status: EndStatus, summary: string, result: unknown): Promise<boolean>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const KINDS: ApprovalKind[] = ["install", "command", "push", "github", "browse", "delete"];

// A claimed row, checked before the worker acts on it.
export function parseClaim(raw: unknown): ClaimedRun | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string" || !UUID.test(r.id) || typeof r.user_id !== "string" || !UUID.test(r.user_id)) return null;
  if (typeof r.project_id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(r.project_id) || typeof r.goal !== "string" || !r.goal) return null;
  const repo = typeof r.repo_url === "string" && /^https:\/\/github\.com\/[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/.test(r.repo_url) ? r.repo_url : null;
  const budget = typeof r.budget_micros === "number" && r.budget_micros > 0 ? r.budget_micros : 0;
  if (!budget) return null;
  return {
    id: r.id,
    userId: r.user_id,
    projectId: r.project_id,
    goal: r.goal.slice(0, 20_000),
    repoUrl: repo,
    preapproved: (Array.isArray(r.preapproved) ? r.preapproved : []).filter((k): k is ApprovalKind => KINDS.includes(k as ApprovalKind)),
    limits: r.limits ?? {},
    budgetMicros: budget,
    attempt: typeof r.attempt === "number" ? r.attempt : 1,
    journal: r.journal ?? null,
  };
}

export class SupabaseQueue implements CloudQueue {
  constructor(private readonly o: { url: string; serviceKey: string; fetch?: typeof fetch }) {}

  private async rpc(fn: string, args: Record<string, unknown>): Promise<unknown> {
    const res = await (this.o.fetch ?? fetch)(`${this.o.url.replace(/\/+$/, "")}/rest/v1/rpc/${fn}`, {
      method: "POST",
      headers: { apikey: this.o.serviceKey, authorization: `Bearer ${this.o.serviceKey}`, "content-type": "application/json" },
      body: JSON.stringify(args),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${fn} failed (${res.status}): ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  }

  async claim(worker: string, leaseSeconds: number) {
    return parseClaim(await this.rpc("cloud_run_claim", { p_worker: worker, p_lease_seconds: leaseSeconds }));
  }
  async heartbeat(run: string, worker: string, leaseSeconds: number) {
    const r = await this.rpc("cloud_run_heartbeat", { p_run: run, p_worker: worker, p_lease_seconds: leaseSeconds });
    return r && typeof r === "object" ? { stop: (r as { stop?: unknown }).stop === true } : null;
  }
  async save(run: string, worker: string, journal: unknown) {
    return (await this.rpc("cloud_run_save", { p_run: run, p_worker: worker, p_journal: journal })) === true;
  }
  async event(run: string, worker: string, kind: EventKind, data: unknown) {
    return (await this.rpc("cloud_run_event", { p_run: run, p_worker: worker, p_kind: kind, p_data: data })) === true;
  }
  async ask(run: string, worker: string, q: ApprovalRequest) {
    return String(await this.rpc("cloud_run_ask", { p_run: run, p_worker: worker, p_kind: q.kind, p_agent: q.agent, p_title: q.title, p_detail: q.detail }));
  }
  async answer(run: string, worker: string, approval: string, giveUp = false) {
    const a = await this.rpc("cloud_run_answer", { p_run: run, p_worker: worker, p_approval: approval, p_give_up: giveUp });
    return typeof a === "boolean" ? a : null;
  }
  async finish(run: string, worker: string, status: EndStatus, summary: string, result: unknown) {
    return (await this.rpc("cloud_run_finish", { p_run: run, p_worker: worker, p_status: status, p_summary: summary, p_result: result })) === true;
  }
}

interface MemoryRun {
  row: Record<string, unknown>;
  status: string;
  worker: string | null;
  leaseUntil: number;
  stop: boolean;
  journal: unknown;
  summary?: string;
  result?: unknown;
}

// The same rules as the SQL functions, in memory: one worker per run, leases, resuming and questions.
export class MemoryQueue implements CloudQueue {
  readonly runs = new Map<string, MemoryRun>();
  readonly events: { run: string; kind: EventKind; data: unknown }[] = [];
  readonly approvals = new Map<string, { run: string; request: ApprovalRequest; answer: boolean | null }>();
  private n = 0;

  constructor(private readonly now: () => number = Date.now, private readonly maxAttempts = 3) {}

  add(row: Record<string, unknown>): string {
    const id = String(row.id ?? `00000000-0000-4000-8000-${String(++this.n).padStart(12, "0")}`);
    this.runs.set(id, { row: { attempt: 0, journal: null, preapproved: [], limits: {}, repo_url: null, ...row, id }, status: "queued", worker: null, leaseUntil: 0, stop: false, journal: null });
    return id;
  }

  private mine(run: string, worker: string): MemoryRun | null {
    const r = this.runs.get(run);
    return r && r.worker === worker && (r.status === "running" || r.status === "waiting") ? r : null;
  }

  async claim(worker: string, leaseSeconds: number) {
    for (const r of this.runs.values()) {
      const abandoned = (r.status === "running" || r.status === "waiting") && r.leaseUntil < this.now();
      if (abandoned && Number(r.row.attempt) >= this.maxAttempts) {
        r.status = "failed";
        r.worker = null;
        continue;
      }
      if (r.status !== "queued" && !abandoned) continue;
      r.status = "running";
      r.worker = worker;
      r.leaseUntil = this.now() + leaseSeconds * 1000;
      r.row.attempt = Number(r.row.attempt) + 1;
      return parseClaim({ ...r.row, journal: r.journal });
    }
    return null;
  }
  async heartbeat(run: string, worker: string, leaseSeconds: number) {
    const r = this.mine(run, worker);
    if (!r) return null;
    r.leaseUntil = this.now() + leaseSeconds * 1000;
    return { stop: r.stop };
  }
  async save(run: string, worker: string, journal: unknown) {
    const r = this.mine(run, worker);
    if (!r) return false;
    r.journal = JSON.parse(JSON.stringify(journal));
    return true;
  }
  async event(run: string, worker: string, kind: EventKind, data: unknown) {
    if (!this.mine(run, worker)) return false;
    this.events.push({ run, kind, data });
    return true;
  }
  async ask(run: string, worker: string, request: ApprovalRequest) {
    const r = this.mine(run, worker);
    if (!r) throw new Error("not_your_run");
    const id = `q${++this.n}`;
    this.approvals.set(id, { run, request, answer: null });
    r.status = "waiting";
    return id;
  }
  async answer(run: string, worker: string, approval: string, giveUp = false) {
    const r = this.runs.get(run);
    if (!r || r.worker !== worker) throw new Error("not_your_run");
    const a = this.approvals.get(approval);
    if (!a || a.run !== run) return null;
    if (giveUp && a.answer === null) a.answer = false;
    if (a.answer !== null && r.status === "waiting" && ![...this.approvals.values()].some((x) => x.run === run && x.answer === null)) r.status = "running";
    return a.answer;
  }
  async finish(run: string, worker: string, status: EndStatus, summary: string, result: unknown) {
    const r = this.mine(run, worker);
    if (!r) return false;
    Object.assign(r, { status, summary, result, worker: null });
    for (const a of this.approvals.values()) if (a.run === run && a.answer === null) a.answer = false;
    return true;
  }

  // What the person does, in tests.
  personAnswers(approval: string, allow: boolean): void {
    const a = this.approvals.get(approval);
    if (a && a.answer === null) a.answer = allow;
  }
  personStops(run: string): void {
    const r = this.runs.get(run);
    if (r) r.stop = true;
  }
  expireLease(run: string): void {
    const r = this.runs.get(run);
    if (r) r.leaseUntil = 0;
  }
}
