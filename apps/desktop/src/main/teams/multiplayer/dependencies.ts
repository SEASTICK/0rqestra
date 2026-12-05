// Cross-team dependency management (Lightweight Manager phase 8.3). Plain rules, no model call.
//
// Every shared task belongs to one person's team. A task can depend on another team's work in four ways:
//   task      an explicit dependency ("needs" in the plan, depends_on in shared_tasks): satisfied when that task is done
//             and its verification did not fail
//   contract  it uses an API contract, a database schema or shared types another team provides: satisfied as soon as
//             the contract is approved, so a frontend can work against an approved API before the API is finished. The
//             version it was built on is pinned; a newer approved version makes its result stale (it is told, and its
//             verification is invalidated), a revoked contract blocks it again
//   reads     it reads a file another team's open task writes (an import, a shared type): the reader waits for the
//             writer, unless an approved contract covers that file
//   (writes to the same file are not a dependency: the path reservation decides who writes, reservations.ts)
// Independent tasks are never blocked. A cycle across teams is refused before anything waits on it. When a dependency
// is met, the waiting task becomes ready by these rules, in key order, without asking any Manager.

export type ContractKind = "api" | "schema" | "types";
export interface Contract {
  key: string;
  kind: ContractKind;
  // The team (user id) that provides it.
  owner: string;
  version: number;
  status: "draft" | "approved" | "revoked";
  // The repository files that hold it (e.g. "contracts/users.openapi.yaml", "src/shared/types.ts").
  files: string[];
  digest: string;
}

export type TaskState = "open" | "waiting" | "ready" | "running" | "done" | "failed" | "cancelled";
export interface TeamTask {
  key: string;
  team: string;
  title: string;
  writes: string[];
  reads: string[];
  dependsOn: string[];
  // Contracts used, with the version the task was planned (or built) against.
  uses: { key: string; version: number }[];
  state: TaskState;
  verification: "passed" | "failed" | "blocked" | "not_run";
}

export interface Edge { from: string; to: string; kind: "task" | "contract" | "reads"; via: string }
export type Blocker =
  | { kind: "task"; key: string; team: string; state: TaskState }
  | { kind: "contract"; key: string; team: string; status: Contract["status"] | "missing" }
  | { kind: "reads"; key: string; team: string; file: string }
  | { kind: "cycle"; path: string[] };
export interface Evaluation {
  key: string;
  ready: boolean;
  blockers: Blocker[];
  // Contracts that changed since the task pinned them: its result must be checked again.
  stale: { key: string; pinned: number; current: number }[];
}

const norm = (p: string) => p.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "").toLowerCase();
const covers = (a: string, b: string) => { const x = norm(a); const y = norm(b); return x === y || y.startsWith(`${x}/`) || x.startsWith(`${y}/`); };
const TERMINAL = new Set<TaskState>(["done", "failed", "cancelled"]);

// Every dependency edge: "from" waits for "to". Edges within one team are kept too (the cycle check needs them).
export function dependencyEdges(tasks: TeamTask[], contracts: Contract[]): Edge[] {
  const byKey = new Map(tasks.map((t) => [t.key, t]));
  const out: Edge[] = [];
  const seen = new Set<string>();
  const add = (e: Edge) => { const id = `${e.from}>${e.to}:${e.kind}:${e.via}`; if (e.from !== e.to && !seen.has(id)) { seen.add(id); out.push(e); } };
  const approved = contracts.filter((c) => c.status === "approved");
  for (const t of tasks) {
    for (const d of t.dependsOn) if (byKey.has(d)) add({ from: t.key, to: d, kind: "task", via: d });
    // A contract's provider tasks: the open tasks of its owner that write its files.
    for (const u of t.uses) {
      const c = contracts.find((x) => x.key === u.key);
      if (!c) continue;
      for (const p of tasks) if (p.team === c.owner && p.key !== t.key && p.writes.some((w) => c.files.some((f) => covers(w, f)))) add({ from: t.key, to: p.key, kind: "contract", via: c.key });
    }
    for (const r of t.reads) {
      if (approved.some((c) => c.files.some((f) => covers(f, r)) && t.uses.some((u) => u.key === c.key))) continue;
      for (const w of tasks) if (w.key !== t.key && w.team !== t.team && w.writes.some((x) => covers(x, r))) add({ from: t.key, to: w.key, kind: "reads", via: r });
    }
  }
  return out;
}

// A cycle among the edges (as task keys, first repeated at the end), or null. Deterministic: tasks in key order.
export function findCycle(edges: Edge[]): string[] | null {
  const next = new Map<string, string[]>();
  for (const e of edges) next.set(e.from, [...(next.get(e.from) ?? []), e.to].sort());
  const state = new Map<string, 1 | 2>();
  const stack: string[] = [];
  const visit = (k: string): string[] | null => {
    state.set(k, 1);
    stack.push(k);
    for (const n of next.get(k) ?? []) {
      if (state.get(n) === 1) return [...stack.slice(stack.indexOf(n)), n];
      if (!state.has(n)) { const c = visit(n); if (c) return c; }
    }
    stack.pop();
    state.set(k, 2);
    return null;
  };
  for (const k of [...next.keys()].sort()) if (!state.has(k)) { const c = visit(k); if (c) return c; }
  return null;
}

// Whether adding these tasks (a Manager's new plan) would close a cycle with the other teams' tasks. Checked before
// the plan is published, so nothing ever waits on a cycle.
export function wouldCycle(existing: TeamTask[], added: TeamTask[], contracts: Contract[]): string[] | null {
  const keys = new Set(added.map((t) => t.key));
  return findCycle(dependencyEdges([...existing.filter((t) => !keys.has(t.key)), ...added], contracts));
}

export function evaluate(tasks: TeamTask[], contracts: Contract[]): Evaluation[] {
  const byKey = new Map(tasks.map((t) => [t.key, t]));
  const edges = dependencyEdges(tasks, contracts);
  const cycle = findCycle(edges);
  const inCycle = new Set(cycle ?? []);
  return [...tasks].sort((a, b) => a.key.localeCompare(b.key)).map((t) => {
    const blockers: Blocker[] = [];
    const stale: Evaluation["stale"] = [];
    if (inCycle.has(t.key)) blockers.push({ kind: "cycle", path: cycle! });
    for (const e of edges.filter((x) => x.from === t.key)) {
      const dep = byKey.get(e.to)!;
      if (e.kind === "task" && !(dep.state === "done" && dep.verification !== "failed")) blockers.push({ kind: "task", key: dep.key, team: dep.team, state: dep.state });
      if (e.kind === "reads" && dep.state !== "done") blockers.push({ kind: "reads", key: dep.key, team: dep.team, file: e.via });
    }
    for (const u of t.uses) {
      const c = contracts.find((x) => x.key === u.key);
      // A contract dependency is met by the approved contract, not by the provider's finished implementation.
      if (!c || c.status !== "approved") blockers.push({ kind: "contract", key: u.key, team: c?.owner ?? "", status: c?.status ?? "missing" });
      else if (c.version > u.version) stale.push({ key: c.key, pinned: u.version, current: c.version });
    }
    const uniq = blockers.filter((b, i) => blockers.findIndex((x) => JSON.stringify(x) === JSON.stringify(b)) === i);
    return { key: t.key, ready: !TERMINAL.has(t.state) && t.state !== "running" && uniq.length === 0, blockers: uniq, stale };
  });
}

export interface Transition { key: string; team: string; from: TaskState; to: TaskState; why: string }

// The routine moves between waiting and ready after the shared state changed (a task finished, a contract was
// approved or revoked). In key order; the caller starts the ready tasks of its own team only. No Manager call.
export function transitions(tasks: TeamTask[], contracts: Contract[]): Transition[] {
  const out: Transition[] = [];
  const byKey = new Map(tasks.map((t) => [t.key, t]));
  for (const e of evaluate(tasks, contracts)) {
    const t = byKey.get(e.key)!;
    if (t.state === "waiting" && e.ready) out.push({ key: t.key, team: t.team, from: "waiting", to: "ready", why: "dependencies met" });
    if ((t.state === "open" || t.state === "ready") && !e.ready && e.blockers.length) out.push({ key: t.key, team: t.team, from: t.state, to: "waiting", why: e.blockers.map(blockerText).join("; ") });
    if (t.state === "open" && e.ready) out.push({ key: t.key, team: t.team, from: "open", to: "ready", why: "no dependencies" });
  }
  return out;
}

export function blockerText(b: Blocker): string {
  switch (b.kind) {
    case "task": return `waits for ${b.key} (${b.state})`;
    case "contract": return `waits for contract ${b.key} (${b.status})`;
    case "reads": return `reads ${b.file}, which ${b.key} is still changing`;
    case "cycle": return `circular dependency: ${b.path.join(" → ")}`;
  }
}

// A contract changed (a new approved version, or revoked). Who must be told, and whose results are no longer valid:
// only the tasks that use it; finished ones built on an older version lose their verification (they are checked
// again), and verification states for the contract's own files are invalidated by the caller (integration.ts).
export function contractChanged(tasks: TeamTask[], next: Contract): { notify: { key: string; team: string }[]; invalidate: string[] } {
  const users = tasks.filter((t) => t.uses.some((u) => u.key === next.key));
  const invalidate = users
    .filter((t) => t.state === "done" || t.state === "running")
    .filter((t) => next.status === "revoked" || t.uses.some((u) => u.key === next.key && u.version < next.version))
    .map((t) => t.key)
    .sort();
  return { notify: users.filter((t) => t.team !== next.owner).map((t) => ({ key: t.key, team: t.team })).sort((a, b) => a.key.localeCompare(b.key)), invalidate };
}

// Contract versions: a new version only from the owner, on the current version, with changed content. A stale writer
// (an older base version) is refused, never merged.
export function nextContract(current: Contract | null, by: string, change: { base: number | null; status: Contract["status"]; digest: string; files: string[]; kind: ContractKind; key: string }): { ok: true; contract: Contract } | { ok: false; why: "not_owner" | "stale" | "unchanged" } {
  if (current && current.owner !== by) return { ok: false, why: "not_owner" };
  if ((current?.version ?? null) !== change.base) return { ok: false, why: "stale" };
  if (current && current.digest === change.digest && current.status === change.status) return { ok: false, why: "unchanged" };
  return { ok: true, contract: { key: change.key, kind: change.kind, owner: current?.owner ?? by, version: (current?.version ?? 0) + 1, status: change.status, files: change.files, digest: change.digest } };
}
