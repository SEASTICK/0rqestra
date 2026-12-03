// Live Sync phase 3: two Managers (two accounts, each with the app's own TaskRegistryClient and
// ReservationCoordinator) planning and starting work at the same time in one shared project, against a
// real PostgreSQL with every migration applied (supabase/tests/local/pg-harness.mjs). Runs only where a
// local PostgreSQL is configured:
//   $env:PG_BIN="C:\Program Files\PostgreSQL\18\bin"; $env:PG_PORT="55432"; npx vitest run apps/desktop/src/main/teams/two-managers.pg.test.ts
// Without PG_BIN (CI) it is skipped.

import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Plan } from "../team/plan";
import { ReservationCoordinator, WriteRefused, type Gate } from "./reservations";
import { TaskRegistryClient, type PlanCheck } from "./task-registry";

type Rpc = (fn: string, args: Record<string, unknown>) => Promise<unknown>;
interface Harness {
  createDatabase(db: string): Promise<{ psql: (sql: string) => Promise<string>; migrations: number; drop: () => Promise<string> }>;
  rpcAs(psql: (sql: string) => Promise<string>, user: string): Rpc;
  USERS: Record<"a" | "b" | "v" | "x", string>;
  PROJECTS: Record<"p1" | "p2", string>;
}

const DB = "orqestra_two_managers_test";
const enabled = Boolean(process.env.PG_BIN);
let h: Harness;
let db: Awaited<ReturnType<Harness["createDatabase"]>>;

const plan = (goal: string, tasks: [string, string[]][]): Plan => ({
  goal,
  tasks: tasks.map(([id, files]) => ({ id, title: `${goal} ${id}`, role: "Builder", goal, dependsOn: [], deliverables: files })),
});

// One person's app: the register client and the reservation coordinator, wired as in teams-ipc.ts.
function manager(user: string, sharedProjectId: string | null, rpcOverride?: Rpc) {
  const rpc = rpcOverride ?? h.rpcAs(db.psql, user);
  const linkFor = (id: string) => (sharedProjectId && id === "local" ? { sharedProjectId, userId: user, path: "C:\\work\\repo" } : null);
  const registry = new TaskRegistryClient({ rpc, linkFor });
  const coordinator = new ReservationCoordinator({ rpc, linkFor, branchOf: async () => "main", sleep: async () => {}, waitForLeaseMs: 0, waitForCoordinationMs: 0, setTimer: () => null, clearTimer: () => {} });
  return {
    check: (runId: string, p: Plan) => registry.checkPlan({ runId, localProjectId: "local", plan: p }),
    start: async (runId: string, p: Plan) => {
      const gate = await coordinator.beforeStart({ runId, localProjectId: "local", plan: p });
      if (gate.kind === "conflict") await registry.setStatusFor("local", runId, "waiting");
      return gate;
    },
    finish: async (runId: string, outcome: "done" | "failed" | "stopped") => {
      await registry.setStatusFor("local", runId, outcome);
      await coordinator.onRunFinished(runId);
    },
  };
}
const guard = (g: Gate) => { if (g.kind !== "granted") throw new Error(`not granted: ${g.kind}`); return g.guard; };
const open = async (project: string) => JSON.parse(await db.psql(`select coalesce(to_json(array_agg(q order by q.run_id, q.task_id)), '[]')::text from (select owner_name, run_id, task_id, status from public.task_registry where project_id = '${project}' and status in ('planned','waiting','active') and expires_at > now()) q`)) as { owner_name: string; run_id: string; task_id: string; status: string }[];
const active = async (run: string) => Number(await db.psql(`select count(*) from public.task_reservations where run_id = '${run}' and status = 'active'`));

describe.skipIf(!enabled)("two Managers in one shared project (real PostgreSQL)", () => {
  beforeAll(async () => {
    h = (await import(pathToFileURL(path.resolve(__dirname, "../../../../../supabase/tests/local/pg-harness.mjs")).href)) as Harness;
    db = await h.createDatabase(DB);
  }, 120_000);
  afterAll(async () => {
    if (!process.env.PG_KEEP) await db?.drop();
  });

  it("plans and runs different files in parallel; both Managers see both tasks in the register", async () => {
    const me = manager(h.USERS.a, h.PROJECTS.p1);
    const seastick = manager(h.USERS.b, h.PROJECTS.p1);
    const [c1, c2] = await Promise.all([me.check("planA1", plan("Login", [["t1", ["src/auth/login.ts"]]])), seastick.check("planB1", plan("Invoices", [["t1", ["src/billing/invoice.ts"]]]))]);
    expect([c1.kind, c2.kind]).toEqual(["clear", "clear"]);
    const [g1, g2] = await Promise.all([me.start("planA1", plan("Login", [["t1", ["src/auth/login.ts"]]])), seastick.start("planB1", plan("Invoices", [["t1", ["src/billing/invoice.ts"]]]))]);
    expect([g1.kind, g2.kind]).toEqual(["granted", "granted"]);
    await guard(g1).authorize(["src/auth/login.ts"]);
    await guard(g2).authorize(["src/billing/invoice.ts"]);
    expect(await open(h.PROJECTS.p1)).toEqual([
      { owner_name: "edwin", run_id: "planA1", task_id: "t1", status: "active" },
      { owner_name: "seastick", run_id: "planB1", task_id: "t1", status: "active" },
    ]);
  });

  it("of two simultaneous starts on the same file exactly one wins; the other gets who, what and which file", async () => {
    for (let i = 0; i < 10; i++) {
      const me = manager(h.USERS.a, h.PROJECTS.p1);
      const seastick = manager(h.USERS.b, h.PROJECTS.p1);
      const file = `src/shared/race${i}.ts`;
      const [x, y] = await Promise.all([me.start(`raceA${i}`, plan("Mine", [["t1", [file]]])), seastick.start(`raceB${i}`, plan("Theirs", [["t1", [file]]]))]);
      expect([x.kind, y.kind].sort()).toEqual(["conflict", "granted"]);
      const lost = (x.kind === "conflict" ? x : y) as Extract<Gate, { kind: "conflict" }>;
      expect(lost.conflicts[0]!.overlaps[0]).toEqual({ yours: file, theirs: file });
      expect(lost.conflicts[0]!.name).toBe(x.kind === "conflict" ? "seastick" : "edwin");
    }
  });

  it("a multi-file start that conflicts leaves no partial reservation", async () => {
    const seastick = manager(h.USERS.b, h.PROJECTS.p1);
    const wide = plan("Wide", [["t1", ["src/free/a.ts", "src/free/b.ts"]], ["t2", ["src/auth/login.ts"]]]);
    expect((await seastick.check("planB2", wide)).kind).toBe("blocked"); // the plan card already said so
    const g = await seastick.start("planB2", wide); // Start pressed anyway (e.g. from an older card)
    expect(g.kind).toBe("conflict");
    expect(await active("planB2")).toBe(0);
    // The blocked Manager's tasks show as waiting for both Managers.
    expect((await open(h.PROJECTS.p1)).filter((r) => r.run_id === "planB2")).toEqual([
      { owner_name: "seastick", run_id: "planB2", task_id: "t1", status: "waiting" },
      { owner_name: "seastick", run_id: "planB2", task_id: "t2", status: "waiting" },
    ]);
    // The free files really are free.
    expect((await manager(h.USERS.a, h.PROJECTS.p1).start("planA2", plan("Free", [["t1", ["src/free/a.ts", "src/free/b.ts"]]]))).kind).toBe("granted");
  });

  it("detects the conflict before assignment and tells the blocked Manager the task, owner and file", async () => {
    const seastick = manager(h.USERS.b, h.PROJECTS.p1);
    const r = (await seastick.check("planB3", plan("Login copy", [["t1", ["src/auth/login.ts"]], ["t2", ["src/auth/session.ts"]]]))) as Extract<PlanCheck, { kind: "blocked" }>;
    expect(r.kind).toBe("blocked");
    expect(r.advice).toEqual(["wait", "replan"]);
    expect(r.blocking).toEqual([expect.objectContaining({ name: "edwin", task: "Login", overlaps: [{ yours: "src/auth/login.ts", theirs: "src/auth/login.ts" }], tasks: [{ id: "t1", title: "Login copy t1" }] })]);
    // The same work area as my running task is a warning, not a block.
    expect(r.warnings.some((w) => w.kind === "area" && w.other.name === "edwin" && w.other.runId === "planA1")).toBe(true);
    // Nothing was reserved by checking.
    expect(await active("planB3")).toBe(0);
  });

  it("completion, failure and stop release the files; the waiting Manager can then go ahead", async () => {
    const me = manager(h.USERS.a, h.PROJECTS.p1);
    const seastick = manager(h.USERS.b, h.PROJECTS.p1);
    await me.start("planA1", plan("Login", [["t1", ["src/auth/login.ts"]]])); // the same run again: its existing lease
    await me.finish("planA1", "done");
    expect(await active("planA1")).toBe(0);
    expect((await seastick.check("planB3", plan("Login copy", [["t1", ["src/auth/login.ts"]], ["t2", ["src/auth/session.ts"]]]))).kind).not.toBe("blocked");
    const g = await seastick.start("planB3", plan("Login copy", [["t1", ["src/auth/login.ts"]], ["t2", ["src/auth/session.ts"]]]));
    expect(g.kind).toBe("granted");
    await seastick.finish("planB3", "failed");
    await seastick.finish("planB1", "stopped");
    const rows = JSON.parse(await db.psql(`select to_json(array_agg(run_id || ':' || status order by run_id, task_id))::text from public.task_registry where run_id in ('planA1','planB1','planB3')`));
    expect(rows).toEqual(["planA1:done", "planB1:stopped", "planB3:failed", "planB3:failed"]);
    expect(await active("planB3")).toBe(0);
  });

  it("an expired lease taken by the other Manager is never renewed, released or resumed by the old client", async () => {
    const me = manager(h.USERS.a, h.PROJECTS.p1);
    const g = guard(await me.start("planA5", plan("Cart", [["t1", ["src/cart/cart.ts"]]])));
    await db.psql(`update public.task_reservations set expires_at = now() - interval '1 second' where run_id = 'planA5'`); // my app went away
    const seastick = manager(h.USERS.b, h.PROJECTS.p1);
    expect((await seastick.start("planB5", plan("Cart too", [["t1", ["src/cart/cart.ts"]]]))).kind).toBe("granted");
    // My app comes back: it checks ownership first, learns who took over, and writes nothing.
    (g as unknown as { validUntil: number }).validUntil = 0;
    const refused = await g.authorize(["src/cart/cart.ts"]).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(WriteRefused);
    expect((refused as WriteRefused).message).toMatch(/seastick reserved these files after this run's reservation ran out/);
    await me.finish("planA5", "stopped"); // releasing a lost lease sends nothing
    expect(await active("planB5")).toBe(1);
  });

  it("a reconnect within the lease, or after an untaken expiry, resumes and keeps writing", async () => {
    const me = manager(h.USERS.a, h.PROJECTS.p1);
    const quiet = plan("Quiet", [["t1", ["src/quiet/q.ts"]]]);
    expect((await me.check("planA6", quiet)).kind).toBe("clear");
    const g = guard(await me.start("planA6", quiet));
    (g as unknown as { validUntil: number }).validUntil = 0;
    await g.authorize(["src/quiet/q.ts"]); // renewed under the same lease
    await db.psql(`update public.task_reservations set expires_at = now() - interval '1 second' where run_id = 'planA6'`);
    (g as unknown as { validUntil: number }).validUntil = 0;
    await g.authorize(["src/quiet/q.ts"]); // nobody took it: resumed under a new token
    expect(await active("planA6")).toBe(1);
    expect((await open(h.PROJECTS.p1)).filter((r) => r.run_id === "planA6")).toEqual([{ owner_name: "edwin", run_id: "planA6", task_id: "t1", status: "active" }]);
  });

  it("keeps projects apart, refuses outsiders and viewers, and leaves solo projects alone", async () => {
    const other = manager(h.USERS.b, h.PROJECTS.p2);
    expect((await other.check("planP2", plan("Elsewhere", [["t1", ["src/quiet/q.ts"]]]))).kind).toBe("clear");
    expect((await other.start("planP2", plan("Elsewhere", [["t1", ["src/quiet/q.ts"]]]))).kind).toBe("granted");
    expect((await open(h.PROJECTS.p1)).some((r) => r.run_id === "planP2")).toBe(false);
    const outsider = manager(h.USERS.x, h.PROJECTS.p1);
    expect((await outsider.check("evil", plan("x", [["t1", ["a.ts"]]]))).kind).toBe("unavailable");
    expect((await outsider.start("evil", plan("x", [["t1", ["a.ts"]]]))).kind).toBe("unavailable");
    expect(JSON.parse(await db.psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${h.USERS.x}', true); select count(*)::text from public.task_registry; commit;`).then((o) => o.split(/\r?\n/).pop()!))).toBe(0);
    expect((await manager(h.USERS.v, h.PROJECTS.p1).check("view", plan("x", [["t1", ["a.ts"]]]))).kind).toBe("not_allowed");
    const calls: string[] = [];
    const solo = manager(h.USERS.a, null, async (fn) => { calls.push(fn); return {}; });
    expect(await solo.check("solo", plan("x", [["t1", ["a.ts"]]]))).toEqual({ kind: "solo" });
    expect((await solo.start("solo", plan("x", [["t1", ["a.ts"]]]))).kind).toBe("solo");
    expect(calls).toEqual([]);
  });
});
