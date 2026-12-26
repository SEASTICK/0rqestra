// Cloud runs for the signed-in person (apps/cloud, docs/molnkorning.md): start one, follow it, answer its
// questions, stop it, read the files it published. Everything goes through the person's own session and the
// database's row-level security, so one person never sees another's runs, and the run lives in the database: the
// window can close, and the same run is followed from any device signed in to the account.

export interface CloudBackend {
  rpc(fn: "cloud_run_start" | "cloud_run_stop" | "cloud_approval_answer", args: Record<string, unknown>): Promise<unknown>;
  select(table: "cloud_runs" | "cloud_run_events" | "cloud_approvals" | "cloud_run_costs", query: string): Promise<unknown[]>;
  download(name: string): Promise<Buffer>;
  // The cloud-preview function: a short link that opens the run's preview on its own origin, as its owner.
  preview(run: string, token: string): Promise<unknown>;
  userId(): string | null;
}

export type CloudStatus = "queued" | "running" | "waiting" | "done" | "blocked" | "limit" | "stopped" | "failed" | "cancelled";
export const CLOUD_ACTIVE: CloudStatus[] = ["queued", "running", "waiting"];

export interface CloudEvent {
  id: number;
  kind: "agent" | "step" | "text" | "status" | "file" | "preview";
  data: Record<string, unknown>;
  at: string;
}

export interface CloudQuestion {
  id: string;
  kind: string;
  agent: string;
  title: string;
  detail: string;
}

export interface CloudCost {
  // Micro-dollars, as the database keeps them.
  ai: number;
  cpu: number;
  memory: number;
  storage: number;
  network: number;
  total: number;
}

export interface CloudRunView {
  id: string;
  projectId: string;
  goal: string;
  status: CloudStatus;
  attempt: number;
  summary: string | null;
  createdAt: string;
  finishedAt: string | null;
  budgetMicros: number;
  stopRequested: boolean;
  files: string[];
  previews: { name: string; kind: string; token: string | null; entry: string }[];
}

export interface CloudView {
  run: CloudRunView;
  events: CloudEvent[];
  questions: CloudQuestion[];
  cost: CloudCost | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PROJECT = /^[A-Za-z0-9_-]{1,64}$/;
const STATUSES: CloudStatus[] = ["queued", "running", "waiting", "done", "blocked", "limit", "stopped", "failed", "cancelled"];
const EVENT_KINDS = ["agent", "step", "text", "status", "file", "preview"] as const;
const PREAPPROVED = ["install", "command", "delete", "browse"];
const RUN_COLUMNS = "id,project_id,goal,status,attempt,summary,created_at,finished_at,budget_micros,stop_requested,result";

const str = (v: unknown, max = 20_000): string => (typeof v === "string" ? v.slice(0, max) : "");
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : 0);

export function cloudRunId(v: unknown): string {
  if (typeof v !== "string" || !UUID.test(v)) throw new Error("That is not a cloud run.");
  return v;
}

// A file path the run published, inside the project: no absolute paths, no `..`, no hidden control characters.
export function cloudFilePath(v: unknown): string {
  if (typeof v !== "string" || !v || v.length > 500 || v.startsWith("/") || v.includes("\\") || [...v].some((c) => c.charCodeAt(0) < 32)) throw new Error("That file is not in the run.");
  if (v.split("/").some((part) => !part || part === "." || part === "..")) throw new Error("That file is not in the run.");
  return v;
}

export function runView(raw: unknown): CloudRunView | null {
  const r = raw as Record<string, unknown> | null;
  if (!r || typeof r.id !== "string" || !UUID.test(r.id)) return null;
  const status = STATUSES.includes(r.status as CloudStatus) ? (r.status as CloudStatus) : "failed";
  const result = (r.result && typeof r.result === "object" ? r.result : {}) as { files?: unknown; previews?: unknown; published?: { written?: unknown } | null };
  // What was saved to the person's cloud project (the worker's `published`), or else what the agents wrote.
  const written = Array.isArray(result.published?.written)
    ? result.published.written
    : Array.isArray(result.files)
      ? result.files.flatMap((f) => (f && typeof f === "object" && (f as { kind?: unknown }).kind === "write" ? [(f as { path?: unknown }).path] : []))
      : [];
  const files = written.filter((f): f is string => typeof f === "string").slice(0, 500);
  const previews = Array.isArray(result.previews)
    ? result.previews.slice(0, 20).flatMap((p) => {
        const x = p as Record<string, unknown>;
        return typeof x?.name === "string" ? [{ name: str(x.name, 200), kind: str(x.kind, 20), token: typeof x.token === "string" ? x.token : null, entry: str(x.entry, 500) }] : [];
      })
    : [];
  return {
    id: r.id,
    projectId: str(r.project_id, 64),
    goal: str(r.goal),
    status,
    attempt: num(r.attempt),
    summary: typeof r.summary === "string" ? r.summary.slice(0, 20_000) : null,
    createdAt: str(r.created_at, 40),
    finishedAt: typeof r.finished_at === "string" ? r.finished_at : null,
    budgetMicros: num(r.budget_micros),
    stopRequested: r.stop_requested === true,
    files,
    previews,
  };
}

function eventView(raw: unknown): CloudEvent | null {
  const e = raw as Record<string, unknown> | null;
  if (!e || !EVENT_KINDS.includes(e.kind as CloudEvent["kind"]) || !e.data || typeof e.data !== "object") return null;
  return { id: num(e.id), kind: e.kind as CloudEvent["kind"], data: e.data as Record<string, unknown>, at: str(e.at, 40) };
}

function costView(raw: unknown): CloudCost | null {
  const c = raw as Record<string, unknown> | null;
  if (!c) return null;
  return { ai: num(c.ai_micros), cpu: num(c.cpu_micros), memory: num(c.memory_micros), storage: num(c.storage_micros), network: num(c.network_micros), total: num(c.total_micros) };
}

// What cloud_run_start refuses with (supabase/migrations, cloud_runs and cloud_production), in words a person can act on.
// Anything else keeps the server's own message.
export const START_REFUSALS: Record<string, string> = {
  cloud_off: "The cloud is switched off right now, so cloud work and cloud previews are not available. Try again later, or choose Local under Environment so the team works on this computer.",
  cloud_testers_only: "Cloud work is open only to the private beta's testers for now.",
  cloud_busy: "You already have cloud work running. Wait until it is done, or stop it.",
  cloud_project_busy: "This project already has cloud work running. Wait until it is done, or stop it.",
  cloud_daily_limit: "You have reached today's limit for cloud work. Try again tomorrow.",
  cloud_budget_over_balance: "The run's budget is more than your remaining credits.",
  unknown_project: "This project is not in your account yet. Wait until it has synced, then try again.",
};

// The web app has no computer to fall back on, and the desktop app is only for the private beta's testers so far, so
// there these refusals say what still works instead.
export const WEB_START_REFUSALS: Record<string, string> = {
  cloud_off: "The cloud is switched off right now, so building and previews are paused. You can keep chatting and planning, and try the build again later.",
  cloud_testers_only: "Building in the cloud is open only to the private beta's testers for now. You can keep chatting and planning here.",
};

export function startRefusal(error: unknown, web = false): Error {
  const raw = error instanceof Error ? error.message : String(error);
  const key = raw.trim();
  const known = (web && Object.hasOwn(WEB_START_REFUSALS, key) ? WEB_START_REFUSALS[key] : undefined) ?? (Object.hasOwn(START_REFUSALS, key) ? START_REFUSALS[key] : undefined);
  return known ? new Error(known) : error instanceof Error ? error : new Error(raw);
}

export class CloudRuns {
  // web: the app runs in a browser (web-main.ts), which changes what a refusal can suggest.
  constructor(private readonly backend: CloudBackend, private readonly web = false) {}

  // Queues a run. The database checks the person, the budget across their active runs, and one run per project.
  async start(input: { projectId: unknown; goal: unknown; budgetMicros: unknown; preapproved?: unknown; repoUrl?: unknown }): Promise<string> {
    if (typeof input.projectId !== "string" || !PROJECT.test(input.projectId)) throw new Error("This project cannot run in the cloud.");
    const goal = typeof input.goal === "string" ? input.goal.trim() : "";
    if (!goal || goal.length > 20_000) throw new Error("Describe the work in at most 20,000 characters.");
    const budget = Number(input.budgetMicros);
    if (!Number.isInteger(budget) || budget < 1 || budget > 5_000_000) throw new Error("The run's budget must be between $0.000001 and $5.");
    const preapproved = Array.isArray(input.preapproved) ? input.preapproved.filter((k): k is string => typeof k === "string" && PREAPPROVED.includes(k)) : [];
    const repo = typeof input.repoUrl === "string" && /^https:\/\/github\.com\/[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/.test(input.repoUrl) ? input.repoUrl : null;
    let id: unknown;
    try {
      id = await this.backend.rpc("cloud_run_start", { p_project: input.projectId, p_goal: goal, p_budget_micros: budget, p_preapproved: preapproved, p_repo: repo, p_limits: {} });
    } catch (error) {
      throw startRefusal(error, this.web);
    }
    return cloudRunId(id);
  }

  // The run, its events after `afterEvent`, the questions still open, and its costs once it is finished.
  async view(runId: unknown, afterEvent = 0): Promise<CloudView | null> {
    const id = cloudRunId(runId);
    const after = Number.isInteger(afterEvent) && afterEvent > 0 ? afterEvent : 0;
    const [runs, events, questions, costs] = await Promise.all([
      this.backend.select("cloud_runs", `select=${RUN_COLUMNS}&id=eq.${id}`),
      this.backend.select("cloud_run_events", `select=id,kind,data,at&run_id=eq.${id}&id=gt.${after}&order=id.asc&limit=200`),
      this.backend.select("cloud_approvals", `select=id,kind,agent,title,detail&run_id=eq.${id}&answer=is.null&order=asked_at.asc&limit=20`),
      this.backend.select("cloud_run_costs", `select=ai_micros,cpu_micros,memory_micros,storage_micros,network_micros,total_micros&run_id=eq.${id}`),
    ]);
    const run = runView(runs[0]);
    if (!run) return null;
    return {
      run,
      events: events.map(eventView).filter((e): e is CloudEvent => e !== null),
      questions: questions.flatMap((q) => {
        const x = q as Record<string, unknown>;
        return typeof x?.id === "string" && UUID.test(x.id) ? [{ id: x.id, kind: str(x.kind, 20), agent: str(x.agent, 200), title: str(x.title, 500), detail: str(x.detail, 4000) }] : [];
      }),
      cost: costView(costs[0]),
    };
  }

  // The project's recent runs (newest first), so a device that opens the project finds the run that is going on.
  async runs(projectId: unknown): Promise<CloudRunView[]> {
    if (typeof projectId !== "string" || !PROJECT.test(projectId)) return [];
    const rows = await this.backend.select("cloud_runs", `select=${RUN_COLUMNS}&project_id=eq.${projectId}&order=created_at.desc&limit=10`);
    return rows.map(runView).filter((r): r is CloudRunView => r !== null);
  }

  async answer(questionId: unknown, allow: unknown): Promise<boolean> {
    if (typeof questionId !== "string" || !UUID.test(questionId) || typeof allow !== "boolean") throw new Error("That question cannot be answered.");
    return (await this.backend.rpc("cloud_approval_answer", { p_approval: questionId, p_allow: allow })) === true;
  }

  async stop(runId: unknown): Promise<string> {
    return str(await this.backend.rpc("cloud_run_stop", { p_run: cloudRunId(runId) }), 40);
  }

  async preview(runId: unknown, token: unknown): Promise<string> {
    const id = cloudRunId(runId);
    if (typeof token !== "string" || !/^[a-f0-9]{32}$/.test(token)) throw new Error("That preview is not in the run.");
    const r = (await this.backend.preview(id, token)) as { url?: unknown } | null;
    const url = typeof r?.url === "string" ? r.url : "";
    // Only a link to the preview's own origin, never somewhere else.
    if (!new RegExp(`^https://${token}\\.[a-z0-9.-]+/__orq/enter\\?g=[0-9]+\\.[0-9a-f-]{36}\\.[0-9a-f]{64}(?:&next=%2F[A-Za-z0-9._~-]+(?:%2F[A-Za-z0-9._~-]+)*)?$`).test(url)) throw new Error("The preview could not be opened.");
    return url;
  }

  // A file the run published to the person's cloud project, read with the person's session (the bucket's policy
  // lets a person read only under their own id).
  async file(runId: unknown, filePath: unknown): Promise<{ path: string; text: string | null; bytes: number }> {
    const view = await this.view(runId, Number.MAX_SAFE_INTEGER);
    const rel = cloudFilePath(filePath);
    const user = this.backend.userId();
    if (!view || !user || !view.run.files.includes(rel)) throw new Error("That file is not in the run.");
    const data = await this.backend.download(`${user}/${view.run.projectId}/${rel}`);
    const text = data.length <= 2_000_000 && !data.includes(0) ? data.toString("utf8") : null;
    return { path: rel, text, bytes: data.length };
  }
}
