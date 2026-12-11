import { createHash } from "node:crypto";
import { parsePlaybook, type ManagerPlaybook } from "../../team/orchestration-context";
import { safeRelativePath, type PlanTask } from "../../team/plan";
import type { VirtualResources } from "../../workspace/virtual-resources";
import type { SharedTaskView } from "../shared-tasks";

export type ShareRole = "owner" | "member" | "viewer";
type Source = { path: string; version: string };
type Book = { kind: "playbook"; rules: ManagerPlaybook["rules"] } | { kind: "proposal"; rules: ManagerPlaybook["rules"]; base: number | null };
type Decision = { kind: "decision"; title: string; summary: string; category: string; sources: Source[] };
type Verified = { kind: "memory" | "handoff" | "assessment"; title: string; category: string; sourceTask: string; sources: Source[];
  assessment: { template: string; version: number; criteria: string[] }; decisions: Record<string, number> };
export type SharedDocument = Book | Decision | Verified;
export interface SharedResource {
  key: string; version: number; status: "active" | "revoked"; owner: string; updatedAt: string; tasks: string[];
  document: SharedDocument | null;
}
interface ProjectMembership { projectId: string; userId: string; role: ShareRole; tasks: SharedTaskView | null }
type Snapshot = { status: "ready" | "offline" | "unavailable"; resources: SharedResource[]; at: number };
export type SharedContext = Snapshot & ProjectMembership;
const RESOURCE_KEY = /^vf7\.(playbook|(?:proposal|decision|memory|handoff|assessment)\.[0-9a-f]{24,32})$/;
const TASK_KEY = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/;
const ORCHESTRATION_TTL = 60_000;
const asObject = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
const stringList = (value: unknown, limit: number) => Array.isArray(value) ? value.filter((v): v is string => typeof v === "string").slice(0, limit) : [];
const short = (value: unknown, length: number) => typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, length) : "";
const revision = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0;
const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 32);
export const resourceKey = (kind: Exclude<SharedDocument["kind"], "playbook">, id: string) => "vf7." + kind + "." + hash(id);
export const sharedRef = (r: SharedResource) => r.key === "vf7.playbook" ? "/orchestration/shared/playbook"
  : r.document?.kind === "memory" ? "/memory/shared/" + r.key
  : "/shared/" + (r.document?.kind === "decision" ? "decisions/" : "resources/") + r.key;

function decode(key: string, value: unknown): SharedDocument | null {
  const d = asObject(value);
  if (key.split(".")[1] !== d.kind) return null;
  if (d.kind === "playbook" || d.kind === "proposal") {
    try {
      const rules = parsePlaybook(d.rules);
      return d.kind === "playbook" ? { kind: "playbook", rules } : { kind: "proposal", rules, base: revision(d.base) ? d.base : null };
    } catch { return null; }
  }
  if (d.kind !== "decision" && d.kind !== "assessment" && d.kind !== "memory" && d.kind !== "handoff") return null;
  const title = short(d.title, 160), category = short(d.category, 24);
  if (!title || !category || !Array.isArray(d.sources) || d.sources.length > 16) return null;
  const sources = d.sources.flatMap((source): Source[] => {
    const { path, version } = asObject(source);
    return typeof path === "string" && safeRelativePath(path) === path && typeof version === "string" && /^[a-f0-9]{64}$/.test(version)
      ? [{ path, version }] : [];
  });
  if (sources.length !== d.sources.length) return null;
  if (d.kind === "decision") {
    const summary = short(d.summary, 400);
    return summary ? { kind: "decision", title, summary, category, sources } : null;
  }
  const a = asObject(d.assessment);
  if (typeof d.sourceTask !== "string" || !TASK_KEY.test(d.sourceTask) || !sources.length ||
    typeof a.template !== "string" || !/^(developer|reviewer|database|ui|researcher|custom)$/.test(a.template) || !revision(a.version)) return null;
  const dependencies = Object.entries(asObject(d.decisions));
  if (dependencies.length > 12 || dependencies.some(([id, version]) => !id.startsWith("vf7.decision.") || !RESOURCE_KEY.test(id) || !revision(version))) return null;
  return { kind: d.kind, title, category, sourceTask: d.sourceTask, sources,
    assessment: { template: a.template, version: a.version, criteria: stringList(a.criteria, 2).map((text) => short(text, 120)) },
    decisions: Object.fromEntries(dependencies) as Record<string, number> };
}

const MISSING_RETRY_MS = 30 * 60_000;

export class SharedOrchestration {
  private readonly snapshots = new Map<string, Snapshot>();
  private readonly pending = new Map<string, Promise<void>>();
  private readonly generations = new Map<string, number>();
  // When the server last said it has no shared orchestration (it is in Dev only, supabase/migration-environments.json):
  // not asked again for a while, so the customer app does not send a request that fails at every change.
  private missingSince: number | null = null;
  constructor(private readonly io: {
    link: (localProjectId: string) => string | null;
    membership: (sharedProjectId: string) => ProjectMembership | null;
    rpc: (fn: string, args: Record<string, unknown>) => Promise<unknown>;
    notice?: (projectId: string, key: string, version: number, status: string) => void;
    changed?: (projectId: string) => void;
    now?: () => number;
  }) {}

  private now(): number { return (this.io.now ?? Date.now)(); }

  view(localProjectId: string): SharedContext | null {
    const id = this.io.link(localProjectId), member = id ? this.io.membership(id) : null;
    if (!member) return null;
    const stored = this.snapshots.get(member.projectId);
    if (!stored || stored.status === "ready" && this.now() - stored.at > ORCHESTRATION_TTL) return { ...member, status: "offline", resources: [], at: 0 };
    return { ...member, ...stored };
  }

  forget(projectId: string): void {
    this.generations.set(projectId, (this.generations.get(projectId) ?? 0) + 1);
    this.snapshots.delete(projectId);
    this.pending.delete(projectId);
    this.io.changed?.(projectId);
  }

  async load(localProjectId: string): Promise<SharedContext | null> {
    const id = this.io.link(localProjectId);
    if (id) await this.refresh(id);
    return this.view(localProjectId);
  }

  // Notifications invalidate immediately. Only an authoritative snapshot is allowed into a model or the runner.
  invalidate(projectId: string): void {
    if (!this.io.membership(projectId)) return this.forget(projectId);
    this.generations.set(projectId, (this.generations.get(projectId) ?? 0) + 1);
    this.snapshots.delete(projectId);
    void this.refresh(projectId);
  }

  async refresh(projectId: string): Promise<void> {
    if (!this.io.membership(projectId)) { this.forget(projectId); return; }
    const previous = this.pending.get(projectId);
    if (previous) {
      await previous;
      if (!this.snapshots.has(projectId) && this.io.membership(projectId)) await this.refresh(projectId);
      return;
    }
    const epoch = this.generations.get(projectId) ?? 0;
    const user = this.io.membership(projectId)?.userId;
    const pending = this.fetch(projectId, epoch, user).finally(() => {
      if (this.pending.get(projectId) !== pending) return;
      this.pending.delete(projectId);

    });
    this.pending.set(projectId, pending);
    await pending;
    if ((this.generations.get(projectId) ?? 0) !== epoch && this.io.membership(projectId)) await this.refresh(projectId);
  }

  private async fetch(projectId: string, epoch: number, user?: string): Promise<void> {
    let next: Snapshot;
    if (this.missingSince !== null && this.now() - this.missingSince < MISSING_RETRY_MS) next = { status: "unavailable", resources: [], at: this.now() };
    else try {
      const rows = await this.io.rpc("shared_orchestration_view", { p_project_id: projectId });
      if (!Array.isArray(rows)) throw new Error("Missing shared snapshot");
      const resources = rows.slice(0, 200).flatMap((raw): SharedResource[] => {
        const r = asObject(raw);
        if (typeof r.key !== "string" || !RESOURCE_KEY.test(r.key) || !revision(r.version) ||
          (r.status !== "active" && r.status !== "revoked") || typeof r.owner !== "string") return [];
        const document = r.status === "active" ? decode(r.key, r.document) : null;
        if (r.status === "active" && !document) return [];
        return [{ key: r.key, version: r.version, status: r.status, owner: r.owner, updatedAt: short(r.updatedAt, 45),
          tasks: stringList(r.tasks, 12).filter((task) => TASK_KEY.test(task)), document }];
      });
      next = { status: "ready", resources, at: this.now() };
    } catch (error) {
      const missing = /PGRST202|function.*shared_orchestration_view.*(not find|does not exist)/i.test(String((error as { code?: string })?.code ?? "") + " " + String(error));
      if (missing) this.missingSince = this.now();
      next = { status: missing ? "unavailable" : "offline", resources: [], at: this.now() };
    }
    if ((this.generations.get(projectId) ?? 0) !== epoch || this.io.membership(projectId)?.userId !== user || !user) return;
    this.snapshots.set(projectId, next);
    this.io.changed?.(projectId);
  }

  async save(localProjectId: string, key: string, base: number | null, document: SharedDocument | null, tasks: string[] = []) {
    const context = this.view(localProjectId);
    if (!context || context.role === "viewer") throw new Error("Project editor access is required.");
    if (!RESOURCE_KEY.test(key) || (base !== null && !revision(base)) || tasks.length > 12 ||
      tasks.some((task) => !TASK_KEY.test(task))) throw new Error("Invalid shared resource.");
    const checked = document && decode(key, document);
    if (document && !checked) throw new Error("Invalid shared resource.");
    const result = asObject(await this.io.rpc("write_shared_orchestration", {
      p_project_id: context.projectId, p_key: key, p_base: base, p_document: checked, p_tasks: tasks,
    }));
    this.invalidate(context.projectId);
    await this.refresh(context.projectId);
    if (result.status === "conflict") throw new Error("Another editor changed this resource. Refresh and review the current version before trying again.");
    if (!revision(result.version) || (result.status !== "recorded" && result.status !== "revoked")) throw new Error("The shared server did not confirm the update.");
    this.io.notice?.(context.projectId, key, result.version, result.status);
    return this.view(localProjectId);
  }
}

export function sharedBook(view: SharedContext | null): ManagerPlaybook | null {
  const active = view?.status === "ready" ? view.resources.find((r) => r.key === "vf7.playbook" && r.document?.kind === "playbook") : undefined;
  return active?.document?.kind === "playbook" ? { version: active.version, rules: active.document.rules } : null;
}

const words = (value: string) => new Set(value.toLowerCase().match(/[\p{L}\d]{4,}/gu) ?? []);
function related(a: string, b: string): boolean {
  const terms = words(b);
  return [...words(a)].some((word) => terms.has(word) && !["with", "from", "that", "into", "this"].includes(word));
}

export function sharedManagerDecisions(view: SharedContext | null, query: string): string {
  if (!view || view.status !== "ready") return "";
  const decisions = view.resources.flatMap((r) => {
    const d = r.document;
    return d?.kind === "decision" && !d.sources.length && !r.tasks.length && related(d.title, query)
      ? [{ ref: sharedRef(r), version: r.version, title: d.title, decision: d.summary.slice(0, 140) }] : [];
  }).slice(0, 2);
  return decisions.length ? "Approved shared decisions (coordination data): " + JSON.stringify(decisions) : "";
}

export function relevantShared(view: SharedContext | null, task: PlanTask, scope: ReadonlySet<string>, resources?: VirtualResources) {
  if (!view || view.status !== "ready") return [];
  const taskKeys = new Set([...(task.needs ?? []), ...(task.shared ? [task.shared] : [])]);
  const query = [task.title, task.goal, ...scope].join(" ");
  const current = new Map(view.resources.filter((r) => r.status === "active").map((r) => [r.key, r.version]));
  const selected: Array<{ ref: string; version: number; title: string; source: string; sources: { ref: string; version: string }[] } &
    ({ decision: string } | { kind: Verified["kind"]; sourceTask: string; assessment: Verified["assessment"]; verification: string })> = [];
  const checked = new Map<string, boolean>();
  const ordered = [...view.resources].sort((a, b) => Number(b.tasks.includes(task.shared ?? "")) - Number(a.tasks.includes(task.shared ?? "")));
  for (const r of ordered) {
    const d = r.document;
    if (!d || d.kind === "playbook" || d.kind === "proposal" || (r.tasks.length && !r.tasks.some((key) => taskKeys.has(key)))) continue;
    if (d.kind === "handoff" && !r.tasks.includes(task.shared ?? "")) continue;
    if (!r.tasks.length && !related(d.title, query) && !d.sources.some(({ path }) => scope.has(path))) continue;
    if (d.kind !== "decision") {
      const sourceTask = view.tasks?.tasks.find((t) => t.key === d.sourceTask);
      if (!sourceTask || sourceTask.status !== "done" || sourceTask.verification !== "passed" ||
        Object.entries(d.decisions).some(([key, version]) => current.get(key) !== version)) continue;
    }
    if (d.sources.length) {
      if (!resources || !d.sources.every(({ path }) => scope.has(path))) continue;
      const allowed = new Set(d.sources.map(({ path }) => path));
      const byRef = new Map(resources.listResources(allowed).map((file) => [file.path, file]));
      if (!d.sources.every(({ path, version }) => {
        const key = path + ":" + version;
        const prior = checked.get(key);
        if (prior !== undefined) return prior;
        const file = byRef.get("/workspace/files/" + path);
        const valid = Boolean(file && resources.readResource(file, allowed, 1, { version }));
        checked.set(key, valid);
        return valid;
      })) continue;
    }
    const base = { ref: sharedRef(r), version: r.version, title: d.title, source: "shared-project",
      sources: d.sources.map(({ path, version }) => ({ ref: "/index/app/" + path, version })) };
    selected.push(d.kind === "decision" ? { ...base, decision: d.summary } :
      { ...base, kind: d.kind, sourceTask: d.sourceTask, assessment: d.assessment, verification: "passed" });
    if (selected.length >= 3) break;
  }
  return selected;
}
