// The cloud queue (supabase/migrations/20261214100000_cloud_runs.sql) against a real PostgreSQL with every migration:
// who may start a run, one run at a time, the daily limit, claiming with SKIP LOCKED, leases and resuming, stopping,
// questions to the person, and that nobody reads another person's runs or the journal.
//   PG_BIN=/usr/lib/postgresql/16/bin PG_PORT=55433 npx vitest run apps/cloud/src/cloud-runs.pg.test.ts
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

type Psql = (sql: string) => Promise<string>;
interface Harness {
  createDatabase(db: string): Promise<{ psql: Psql; drop: () => Promise<string> }>;
  USERS: Record<"a" | "b" | "v" | "x", string>;
}

const enabled = Boolean(process.env.PG_BIN);
let h: Harness;
let db: Awaited<ReturnType<Harness["createDatabase"]>>;
let A: string;
let B: string;
let X: string;

const q = (v: unknown) => (v === null ? "null" : typeof v === "number" ? String(v) : typeof v === "object" ? `'${JSON.stringify(v)}'::jsonb` : `'${String(v).replace(/'/g, "''")}'`);
const lastLine = (out: string) => out.split(/\r?\n/).filter(Boolean).pop() ?? "null";
// A worker's call, as the service role.
const worker = async <T = unknown>(fn: string, ...args: unknown[]): Promise<T> => {
  const out = await db.psql(`begin; set local role service_role; select to_jsonb(public.${fn}(${args.map(q).join(", ")}))::text; commit;`);
  return JSON.parse(lastLine(out)) as T;
};
const one = async (sql: string) => lastLine(await db.psql(sql));
// A person's call, as PostgREST runs it (role authenticated, their id as auth.uid()); the answer as JSON.
const lit = (v: unknown): string =>
  v === null || v === undefined ? "null" : typeof v === "number" ? String(v) : typeof v === "boolean" ? String(v)
    : Array.isArray(v) ? `array[${v.map((x) => `'${String(x).replace(/'/g, "''")}'`).join(",")}]::text[]`
    : typeof v === "object" ? `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb` : `'${String(v).replace(/'/g, "''")}'`;
const as = (user: string) => async (fn: string, args: Record<string, unknown>) => {
  const named = Object.entries(args).map(([k, v]) => `${k} => ${lit(v)}`).join(", ");
  const out = await db.psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${user}', true); select to_jsonb(public.${fn}(${named}))::text; commit;`);
  return JSON.parse(lastLine(out)) as unknown;
};
const fails = async (p: Promise<unknown>) => {
  try {
    await p;
    return "no error";
  } catch (e) {
    return String((e as Error).message);
  }
};
const start = (user: string, over: Record<string, unknown> = {}) =>
  as(user)("cloud_run_start", { p_project: "p1", p_goal: "Build a page", p_budget_micros: 500_000, p_preapproved: ["install"], p_repo: null, p_limits: {}, ...over }) as Promise<string>;
const asUser = (user: string, sql: string) => db.psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${user}', true); ${sql}; commit;`);

describe.skipIf(!enabled)("the cloud queue in PostgreSQL", () => {
  beforeAll(async () => {
    h = (await import(pathToFileURL(path.resolve("supabase/tests/local/pg-harness.mjs")).href)) as Harness;
    db = await h.createDatabase("orqestra_cloud_runs_test");
    ({ a: A, b: B, x: X } = h.USERS);
  }, 120_000);
  afterAll(async () => {
    await db?.drop();
  });
  beforeEach(async () => {
    await db.psql(`delete from public.cloud_runs; delete from public.billing_testers; delete from public.sync_items; delete from public.billing_accounts;
      update private.cloud_settings set enabled = true, runs_per_day = 10, max_attempts = 3;
      insert into public.billing_testers (user_id) values ('${A}'), ('${B}');
      insert into public.billing_accounts (user_id, balance_micros) values ('${A}', 1000000), ('${B}', 1000000), ('${X}', 1000000);
      insert into public.sync_items (user_id, id, kind, body, at, rev) values ('${A}', 'p1', 'project', '{}', 1, 1), ('${B}', 'p1', 'project', '{}', 1, 1), ('${X}', 'p1', 'project', '{}', 1, 1);`);
  });

  it("lets invited testers start a run in their own project, one at a time, within their credits and the daily limit", async () => {
    expect(await fails(start(X))).toMatch(/cloud_testers_only/);
    expect(await fails(start(A, { p_project: "nope" }))).toMatch(/unknown_project/);
    expect(await fails(start(A, { p_budget_micros: 2_000_000 }))).toMatch(/cloud_budget_over_balance/);
    expect(await fails(start(A, { p_budget_micros: 6_000_000 }))).toMatch(/cloud_budget_over_balance|check/);
    expect(await fails(start(A, { p_preapproved: ["push"] }))).toMatch(/check/);
    expect(await fails(start(A, { p_repo: "https://evil.example/x/y" }))).toMatch(/check/);
    const id = await start(A, { p_repo: "https://github.com/acme/app" });
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(await fails(start(A))).toMatch(/cloud_busy/);
    expect(await as(A)("cloud_run_stop", { p_run: id })).toBe("cancelled");
    await db.psql("update private.cloud_settings set runs_per_day = 1");
    expect(await fails(start(A))).toMatch(/cloud_daily_limit/);
    await db.psql("update private.cloud_settings set runs_per_day = 10, enabled = false");
    expect(await fails(start(B))).toMatch(/cloud_off/);
  });

  it("gives each queued run to one worker only, even when workers ask at the same time", async () => {
    const a = await start(A);
    const b = await start(B);
    const claims = await Promise.all(["w1", "w2", "w3"].map((w) => worker<Record<string, unknown> | null>("cloud_run_claim", w, 60)));
    const got = claims.filter(Boolean).map((c) => c!.id).sort();
    expect(got).toEqual([a, b].sort());
    expect(claims.filter(Boolean)[0]).toMatchObject({ attempt: 1, budget_micros: 500000, preapproved: ["install"], journal: null });
    expect(await worker("cloud_run_claim", "w4", 60)).toBeNull();
  });

  it("lets only the worker with the lease write the run, hands an abandoned run to another worker with its journal, and gives up after the attempts", async () => {
    const id = await start(A);
    await worker("cloud_run_claim", "w1", 60);
    expect(await worker("cloud_run_save", id, "w1", { version: 1, runId: "x" })).toBe(true);
    expect(await worker("cloud_run_save", id, "w2", { version: 9 })).toBe(false);
    expect(await worker("cloud_run_event", id, "w2", "step", { text: "x" })).toBe(false);
    expect(await worker("cloud_run_heartbeat", id, "w1", 60)).toEqual({ stop: false });
    // w1 crashes: its lease runs out.
    await db.psql(`update public.cloud_runs set lease_until = now() - interval '1 second' where id = '${id}'`);
    const again = await worker<Record<string, unknown>>("cloud_run_claim", "w2", 60);
    expect(again).toMatchObject({ id, attempt: 2, journal: { version: 1, runId: "x" } });
    expect(await worker("cloud_run_heartbeat", id, "w1", 60)).toBeNull();
    expect(await worker("cloud_run_finish", id, "w1", "done", "x", {})).toBe(false);
    await db.psql(`update public.cloud_runs set lease_until = now() - interval '1 second' where id = '${id}'`);
    expect(await worker<Record<string, unknown>>("cloud_run_claim", "w3", 60)).toMatchObject({ attempt: 3 });
    await db.psql(`update public.cloud_runs set lease_until = now() - interval '1 second' where id = '${id}'`);
    expect(await worker("cloud_run_claim", "w4", 60)).toBeNull();
    expect(await one(`select status from public.cloud_runs where id = '${id}'`)).toBe("failed");
  });

  it("stops a running run when the person asks, through the worker's heartbeat", async () => {
    const id = await start(A);
    await worker("cloud_run_claim", "w1", 60);
    expect(await fails(as(B)("cloud_run_stop", { p_run: id }))).toMatch(/unknown_run/);
    expect(await as(A)("cloud_run_stop", { p_run: id })).toBe("stopping");
    expect(await worker("cloud_run_heartbeat", id, "w1", 60)).toEqual({ stop: true });
    expect(await worker("cloud_run_finish", id, "w1", "stopped", "Stopped by you.", { files: [] })).toBe(true);
    expect(await one(`select status || ' ' || coalesce(worker, '-') from public.cloud_runs where id = '${id}'`)).toBe("stopped -");
  });

  it("asks the person and waits: only they can answer, once, and the run goes on after the answer", async () => {
    const id = await start(A);
    await worker("cloud_run_claim", "w1", 60);
    const ask = await worker<string>("cloud_run_ask", id, "w1", "delete", "Lead", "Delete a file", "old.txt");
    expect(await one(`select status from public.cloud_runs where id = '${id}'`)).toBe("waiting");
    expect(await worker("cloud_run_answer", id, "w1", ask)).toBeNull();
    expect(await as(B)("cloud_approval_answer", { p_approval: ask, p_allow: true })).toBe(false);
    expect(await as(A)("cloud_approval_answer", { p_approval: ask, p_allow: true })).toBe(true);
    expect(await as(A)("cloud_approval_answer", { p_approval: ask, p_allow: false })).toBe(false);
    expect(await worker("cloud_run_answer", id, "w1", ask)).toBe(true);
    expect(await one(`select status from public.cloud_runs where id = '${id}'`)).toBe("running");
    // Nobody answered in time: the worker closes the question with no, and the run goes on.
    const late = await worker<string>("cloud_run_ask", id, "w1", "command", "Lead", "Run a command", "make");
    expect(await worker("cloud_run_answer", id, "w1", late, true)).toBe(false);
    expect(await one(`select status from public.cloud_runs where id = '${id}'`)).toBe("running");
    expect(await as(A)("cloud_approval_answer", { p_approval: late, p_allow: true })).toBe(false);
    // Questions still open when the run ends are answered no.
    const open = await worker<string>("cloud_run_ask", id, "w1", "install", "Lead", "Install", "npm i x");
    await worker("cloud_run_finish", id, "w1", "done", "ok", {});
    expect(await one(`select answer from public.cloud_approvals where id = '${open}'`)).toBe("f");
  });

  it("shows people their own runs, events and questions, never the journal, and never anyone else's", async () => {
    const id = await start(A);
    await worker("cloud_run_claim", "w1", 60);
    await worker("cloud_run_save", id, "w1", { secret: "journal" });
    await worker("cloud_run_event", id, "w1", "step", { text: "Wrote index.html" });
    expect(lastLine(await asUser(A, `select count(*) from public.cloud_run_events where run_id = '${id}'`))).toBe("1");
    expect(lastLine(await asUser(B, `select count(*) from public.cloud_runs`))).toBe("0");
    expect(lastLine(await asUser(B, `select count(*) from public.cloud_run_events`))).toBe("0");
    expect(lastLine(await asUser(A, `select status from public.cloud_runs where id = '${id}'`))).toBe("running");
    expect(await fails(asUser(A, `select journal from public.cloud_runs`))).toMatch(/permission denied/);
    expect(await fails(asUser(A, `update public.cloud_runs set budget_micros = 5000000`))).toMatch(/permission denied/);
    expect(await fails(asUser(A, `insert into public.cloud_run_events (run_id, user_id, kind, data) values ('${id}', '${A}', 'step', '{}')`))).toMatch(/permission denied/);
    expect(await fails(asUser(A, `select public.cloud_run_claim('me', 60)`))).toMatch(/permission denied/);
    expect(await fails(asUser(A, `select public.cloud_run_finish('${id}', 'w1', 'done', 'x', '{}')`))).toMatch(/permission denied/);
  });
});
