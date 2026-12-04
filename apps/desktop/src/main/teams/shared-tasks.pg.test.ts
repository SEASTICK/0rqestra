// Universal Workspace phase 5: two Managers (two accounts, each with its own SharedTaskCoordinator and
// ReservationCoordinator, wired as in teams-ipc.ts) coordinating work in one shared project, against a real
// PostgreSQL with every migration applied (supabase/tests/local/pg-harness.mjs). Covers simultaneous
// claims, dependencies across Managers, overlapping writes, lease and claim expiry with reconnect, and
// access rules. Runs only where a local PostgreSQL is configured:
//   $env:PG_BIN="C:\Program Files\PostgreSQL\18\bin"; $env:PG_PORT="55433"; npx vitest run apps/desktop/src/main/teams/shared-tasks.pg.test.ts
// Without PG_BIN (CI) it is skipped.

import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Plan, PlanTask } from "../team/plan";
import { ReservationCoordinator, WriteRefused, type Gate } from "./reservations";
import { SharedTaskCoordinator, sharedTasksText, type ClaimGate } from "./shared-tasks";

type Rpc = (fn: string, args: Record<string, unknown>) => Promise<unknown>;
interface Harness {
  createDatabase(db: string): Promise<{ psql: (sql: string) => Promise<string>; migrations: number; drop: () => Promise<string> }>;
  rpcAs(psql: (sql: string) => Promise<string>, user: string): Rpc;
  USERS: Record<"a" | "b" | "v" | "x", string>;
  PROJECTS: Record<"p1" | "p2", string>;
}

const DB = "orqestra_shared_tasks_test";
const enabled = Boolean(process.env.PG_BIN);
let h: Harness;
let db: Awaited<ReturnType<Harness["createDatabase"]>>;
let P: string;

const task = (id: string, files: string[], extra: Partial<PlanTask> = {}): PlanTask => ({ id, title: `Task ${id}`, role: "Builder", goal: `Do ${id}`, dependsOn: [], deliverables: files, ...extra });
const plan = (goal: string, tasks: PlanTask[]): Plan => ({ goal, tasks });

// One person's app: a clock it controls, the path lease coordinator and the shared task coordinator,
// combined into one write guard exactly as teams-ipc.ts does.
function manager(user: string, opts: { rpc?: Rpc } = {}) {
  let clock = Date.now();
  let offline = false;
  const base = opts.rpc ?? h.rpcAs(db.psql, user);
  const rpc: Rpc = async (fn, args) => {
    if (offline) throw new Error("fetch failed: offline");
    return base(fn, args);
  };
  const linkFor = (id: string) => (id === "local" ? { sharedProjectId: P, userId: user, path: "C:\\work\\repo" } : null);
  const timers = { setTimer: () => null, clearTimer: () => {}, sleep: async () => {} };
  const leases = new ReservationCoordinator({ rpc, linkFor, branchOf: async () => "main", now: () => clock, waitForLeaseMs: 0, waitForCoordinationMs: 0, ...timers });
  const tasks = new SharedTaskCoordinator({ rpc, linkFor, now: () => clock, waitForClaimMs: 0, ...timers });
  return {
    tasks,
    leases,
    advance: (ms: number) => { clock += ms; },
    setOffline: (v: boolean) => { offline = v; },
    // beforeStart in teams-ipc.ts: path lease, then claims (all or nothing).
    start: async (runId: string, p: Plan): Promise<{ gate: Gate; claim: ClaimGate | null }> => {
      const gate = await leases.beforeStart({ runId, localProjectId: "local", plan: p });
      if (gate.kind !== "granted") return { gate, claim: null };
      const claim = await tasks.claimRun({ runId, localProjectId: "local", plan: p });
      if (claim.kind !== "claimed") {
        await gate.guard.release();
        return { gate: claim.kind === "refused" ? { kind: "conflict", conflicts: claim.conflicts, message: claim.message } : { kind: "unavailable", message: (claim as { message: string }).message }, claim };
      }
      const claims = claim.claims.withLease(gate.guard);
      return { gate: { kind: "granted", guard: { authorize: (paths, taskId) => claims.authorize(paths, taskId), release: async () => { await claims.release(); await gate.guard.release(); } } }, claim };
    },
    view: () => tasks.view(P),
  };
}
const guard = (g: Gate) => { if (g.kind !== "granted") throw new Error(`not granted: ${g.kind} ${"message" in g ? g.message : ""}`); return g.guard; };
const row = async (key: string) => JSON.parse(await db.psql(`select coalesce((select row_to_json(t)::text from (select key, status, claimed_by_name, depends_on, claim_run_id from public.shared_tasks where project_id = '${P}' and key = '${key}') t), 'null')`));

describe.skipIf(!enabled)("Phase 5: two Managers coordinating one shared project (real PostgreSQL)", () => {
  beforeAll(async () => {
    h = (await import(pathToFileURL(path.resolve(__dirname, "../../../../../supabase/tests/local/pg-harness.mjs")).href)) as Harness;
    db = await h.createDatabase(DB);
    P = h.PROJECTS.p1;
  }, 180_000);
  afterAll(async () => {
    await db?.drop();
  });
  beforeEach(async () => {
    await db.psql(`delete from public.shared_tasks; update public.task_reservations set status = 'released' where status = 'active'; delete from public.task_registry;`);
  });

  it("of two Managers claiming the same shared task at the same moment, exactly one gets it; the other sees who holds it", async () => {
    const ann = manager(h.USERS.a);
    const bob = manager(h.USERS.b);
    // Ann's Manager splits the work: two open tasks, the second depends on the first.
    await h.rpcAs(db.psql, h.USERS.a)("publish_shared_tasks", { p_project_id: P, p_tasks: [
      { key: "api-schema", title: "API schema", paths: ["src/api/schema.ts"] },
      { key: "login-form", title: "Login form", paths: ["src/ui/login.tsx"], depends_on: ["api-schema"] },
    ] });
    const both = await Promise.all([
      ann.start("ann-run1", plan("Schema", [task("t1", ["src/api/schema.ts"], { shared: "api-schema" })])),
      bob.start("bob-run1", plan("Schema", [task("t1", ["src/api/schema.ts"], { shared: "api-schema" })])),
    ]);
    const granted = both.filter((x) => x.gate.kind === "granted");
    const refused = both.filter((x) => x.gate.kind === "conflict");
    expect(granted).toHaveLength(1);
    expect(refused).toHaveLength(1);
    const winner = granted[0] === both[0] ? "edwin" : "seastick";
    expect((refused[0]!.gate as { message: string }).message).toContain(winner);
    expect(await row("api-schema")).toMatchObject({ status: "claimed", claimed_by_name: winner });
    // The loser holds nothing: no lease, no claim.
    const loser = granted[0] === both[0] ? bob : ann;
    expect(loser.leases.mine()).toEqual([]);
    expect(Number(await db.psql(`select count(*) from public.task_reservations where status = 'active'`))).toBe(1);
  });

  it("a task that needs a teammate's unfinished task cannot start; the card names the dependency and who holds it; done unblocks it", async () => {
    const ann = manager(h.USERS.a);
    const bob = manager(h.USERS.b);
    await h.rpcAs(db.psql, h.USERS.a)("publish_shared_tasks", { p_project_id: P, p_tasks: [
      { key: "api-schema", title: "API schema", paths: ["src/api/schema.ts"] },
      { key: "login-form", title: "Login form", paths: ["src/ui/login.tsx"], depends_on: ["api-schema"] },
    ] });
    const a = await ann.start("ann-run2", plan("Schema", [task("t1", ["src/api/schema.ts"], { shared: "api-schema" })]));
    guard(a.gate);
    const blocked = await bob.start("bob-run2", plan("Login", [task("t1", ["src/ui/login.tsx"], { shared: "login-form" })]));
    expect(blocked.gate.kind).toBe("conflict");
    expect((blocked.gate as { message: string }).message).toMatch(/depends on “API schema” \(held by edwin\)/);
    expect(blocked.claim).toMatchObject({ kind: "refused", blocking: [{ key: "api-schema", owner: "edwin", status: "claimed" }] });
    // The compact view for Bob's Manager says the same, in one line per task.
    const text = sharedTasksText(await bob.view())!;
    expect(text).toContain("api-schema “API schema”: held by edwin");
    expect(text).toContain("login-form “Login form”: open; blocked by api-schema (edwin)");
    expect(text).toContain("Files reserved by teammates right now");
    expect(text).toContain("edwin: src/api/schema.ts");
    // Ann's task finishes (the runner's "done" event): Bob's Manager may now take the login form.
    await ann.tasks.onTask("ann-run2", "t1", "done");
    await ann.leases.onRunFinished("ann-run2");
    await ann.tasks.onRunFinished("ann-run2");
    expect(await row("api-schema")).toMatchObject({ status: "done" });
    const now = await bob.start("bob-run3", plan("Login", [task("t1", ["src/ui/login.tsx"], { shared: "login-form" })]));
    guard(now.gate);
    expect(await row("login-form")).toMatchObject({ status: "claimed", claimed_by_name: "seastick" });
  });

  it("a run's own tasks are published and claimed in dependency order; a refused start withdraws what it published", async () => {
    const ann = manager(h.USERS.a);
    const bob = manager(h.USERS.b);
    const own = await ann.start("ann-run4", plan("Pages", [task("t2", ["docs/b.md"], { dependsOn: ["t1"] }), task("t1", ["docs/a.md"])]));
    guard(own.gate);
    expect(await row("ann-run4.t1")).toMatchObject({ status: "claimed", claim_run_id: "ann-run4" });
    expect(await row("ann-run4.t2")).toMatchObject({ status: "claimed", depends_on: ["ann-run4.t1"] });
    // Bob's plan: a new task of his own, then one that Ann holds. Nothing of it may remain.
    const refused = await bob.start("bob-run4", plan("Mixed", [task("t1", ["notes/bob.md"]), task("t2", ["docs/c.md"], { shared: "ann-run4.t1" })]));
    expect(refused.gate.kind).toBe("conflict");
    expect(await row("bob-run4.t1")).toMatchObject({ status: "cancelled" });
    expect((await bob.view()).tasks.find((t) => t.key === "bob-run4.t1")).toMatchObject({ status: "cancelled" });
    expect(Number(await db.psql(`select count(*) from public.task_reservations where run_id = 'bob-run4' and status = 'active'`))).toBe(0);
    // A retry of the same start publishes the task again (same key) and claims it.
    await db.psql(`update public.shared_tasks set status = 'open', claimed_by = null, claimed_by_name = null, claim_token = null, claim_run_id = null, claim_expires_at = null where key like 'ann-run4.%'`);
    await ann.leases.releaseAll();
    const again = await bob.start("bob-run4-retry1", plan("Mixed", [task("t1", ["notes/bob.md"]), task("t2", ["docs/c.md"], { shared: "ann-run4.t1" })]));
    guard(again.gate);
    expect(await row("bob-run4.t1")).toMatchObject({ status: "claimed", claim_run_id: "bob-run4-retry1" });
  });

  it("overlapping writes: a teammate's lease refuses the start and any write outside the run's own files", async () => {
    const ann = manager(h.USERS.a);
    const bob = manager(h.USERS.b);
    const a = guard((await ann.start("ann-run5", plan("Auth", [task("t1", ["src/auth/session.ts"])]))).gate);
    // Bob plans the same folder: not started, no claim left behind.
    const b = await bob.start("bob-run5", plan("Auth too", [task("t1", ["src/auth/"])]));
    expect(b.gate.kind).toBe("conflict");
    expect((b.gate as { message: string }).message).toContain("edwin");
    expect(await row("bob-run5.t1")).toBeNull();
    // Bob works elsewhere; when his agent tries to write into Ann's file, the expansion is refused.
    const bg = guard((await bob.start("bob-run6", plan("Docs", [task("t1", ["docs/auth.md"])]))).gate);
    await expect(bg.authorize(["docs/auth.md"], "t1")).resolves.toBeUndefined();
    await expect(bg.authorize(["src/auth/session.ts"], "t1")).rejects.toThrow(/edwin/);
    await expect(a.authorize(["src/auth/session.ts"], "t1")).resolves.toBeUndefined();
  });

  it("lease expiry and reconnect: an expired claim nobody took is given back under a new token; writes continue", async () => {
    const ann = manager(h.USERS.a);
    const g = guard((await ann.start("ann-run7", plan("Readme", [task("t1", ["README.md"])]))).gate);
    // Ann's computer loses the connection long enough for the claim and the lease to run out.
    ann.setOffline(true);
    ann.advance(10 * 60_000);
    await expect(g.authorize(["README.md"], "t1")).rejects.toThrow(/could not be confirmed|paused/);
    await db.psql(`update public.shared_tasks set claim_expires_at = now() - interval '1 second' where key = 'ann-run7.t1'; update public.task_reservations set expires_at = now() - interval '1 second' where run_id = 'ann-run7';`);
    const tokenBefore = await db.psql(`select claim_token from public.shared_tasks where key = 'ann-run7.t1'`);
    ann.setOffline(false);
    await expect(g.authorize(["README.md"], "t1")).resolves.toBeUndefined();
    const tokenAfter = await db.psql(`select claim_token from public.shared_tasks where key = 'ann-run7.t1'`);
    expect(tokenAfter).not.toBe(tokenBefore);
    expect(await row("ann-run7.t1")).toMatchObject({ status: "claimed", claimed_by_name: "edwin" });
    // The old token no longer renews or finishes anything.
    await expect(h.rpcAs(db.psql, h.USERS.a)("renew_task_claim", { p_project_id: P, p_key: "ann-run7.t1", p_claim_token: tokenBefore, p_ttl_seconds: 60 })).resolves.toMatchObject({ status: "lost" });
    await expect(h.rpcAs(db.psql, h.USERS.a)("finish_task_claim", { p_project_id: P, p_key: "ann-run7.t1", p_claim_token: tokenBefore, p_outcome: "done" })).resolves.toMatchObject({ status: "not_owner" });
  });

  it("lease expiry and reconnect: a claim a teammate took over meanwhile is lost for good; nothing more is written", async () => {
    const ann = manager(h.USERS.a);
    const bob = manager(h.USERS.b);
    await h.rpcAs(db.psql, h.USERS.a)("publish_shared_tasks", { p_project_id: P, p_tasks: [{ key: "pricing", title: "Pricing page", paths: ["site/pricing.html"] }] });
    const g = guard((await ann.start("ann-run8", plan("Pricing", [task("t1", ["site/pricing.html"], { shared: "pricing" })]))).gate);
    ann.setOffline(true);
    ann.advance(10 * 60_000);
    await db.psql(`update public.shared_tasks set claim_expires_at = now() - interval '1 second' where key = 'pricing'; update public.task_reservations set expires_at = now() - interval '1 second' where run_id = 'ann-run8';`);
    // Bob's Manager takes the task while Ann is away.
    guard((await bob.start("bob-run8", plan("Pricing", [task("t1", ["site/pricing.html"], { shared: "pricing" })]))).gate);
    ann.setOffline(false);
    const refused = await g.authorize(["site/pricing.html"], "t1").then(() => null, (e: unknown) => e);
    expect(refused).toBeInstanceOf(WriteRefused);
    expect(String((refused as Error).message)).toMatch(/seastick claimed “pricing” after this run's claim ran out/);
    expect(ann.tasks.claimsFor("ann-run8")!.state()).toEqual([{ key: "pricing", taskId: "t1", state: "lost", lostTo: "seastick" }]);
    // Finishing Ann's run changes nothing of Bob's claim.
    await ann.tasks.onRunFinished("ann-run8");
    expect(await row("pricing")).toMatchObject({ status: "claimed", claimed_by_name: "seastick", claim_run_id: "bob-run8" });
  });

  it("viewers and outsiders cannot claim, publish or read; the claim token is never readable", async () => {
    const viewer = manager(h.USERS.v);
    const outsider = h.rpcAs(db.psql, h.USERS.x);
    await h.rpcAs(db.psql, h.USERS.a)("publish_shared_tasks", { p_project_id: P, p_tasks: [{ key: "t-open", title: "Open task", paths: ["a.md"] }] });
    const v = await viewer.tasks.claimRun({ runId: "v-run", localProjectId: "local", plan: plan("x", [task("t1", ["a.md"], { shared: "t-open" })]) });
    expect(v).toMatchObject({ kind: "refused", message: expect.stringMatching(/view this project/) });
    await expect(outsider("claim_shared_task", { p_project_id: P, p_key: "t-open", p_run_id: "x1", p_ttl_seconds: 60 })).rejects.toThrow(/not_project_member/);
    await expect(outsider("shared_task_view", { p_project_id: P })).rejects.toThrow(/not_project_member/);
    await expect(db.psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${h.USERS.b}', true); select claim_token from public.shared_tasks; commit;`)).rejects.toThrow(/permission denied|rättighet/);
    await expect(h.rpcAs(db.psql, h.USERS.a)("publish_shared_tasks", { p_project_id: P, p_tasks: [{ key: "c1", depends_on: ["c2"] }, { key: "c2", depends_on: ["c1"] }] })).rejects.toThrow(/dependency_cycle/);
    await expect(h.rpcAs(db.psql, h.USERS.a)("publish_shared_tasks", { p_project_id: P, p_tasks: [{ key: "d1", depends_on: ["nowhere"] }] })).rejects.toThrow(/unknown_dependency/);
  });
});
