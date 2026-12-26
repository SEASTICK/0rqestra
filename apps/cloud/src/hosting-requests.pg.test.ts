// How the app asks the hosting worker for something (supabase/migrations/20261221110000_hosting_requests.sql) against a real PostgreSQL
// with every migration: off until switched on, a limit on waiting requests, one worker per request even when workers ask at the same
// time, a request closed as failed when its worker stopped, and who reads which project's status.
//   PG_BIN=/usr/lib/postgresql/16/bin PG_PORT=55433 npx vitest run apps/cloud/src/hosting-requests.pg.test.ts
import fs from "node:fs";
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
const TEAM = "30000000-0000-4000-8000-000000000001";
const SHARED = "30000000-0000-4000-8000-000000000002";

const lastLine = (out: string) => out.split(/\r?\n/).filter(Boolean).pop() ?? "null";
const asUser = async (user: string, sql: string) =>
  lastLine(await db.psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${user}', true); ${sql}; commit;`));
const asWorker = async (sql: string) => lastLine(await db.psql(`begin; set local role service_role; ${sql}; commit;`));
const claim = async (worker: string, lease = 60) => JSON.parse(await asWorker(`select public.hosting_claim('${worker}', ${lease})::text`)) as { id: string; owner_id: string; project_id: string; action: string; manual: unknown; limits: unknown } | null;
const ask = (user: string, project = "padel", action = "deploy", manual = "null") => asUser(user, `select public.hosting_request('${project}', '${action}', ${manual === "null" ? "null" : `'${manual}'::jsonb`})`);
const fails = async (p: Promise<unknown>) => {
  try {
    await p;
    return "no error";
  } catch (e) {
    return String((e as Error).message);
  }
};

describe.skipIf(!enabled)("asking the hosting worker for something, in PostgreSQL", () => {
  beforeAll(async () => {
    h = (await import(pathToFileURL(path.resolve("supabase/tests/local/pg-harness.mjs")).href)) as Harness;
    db = await h.createDatabase("orqestra_hosting_requests_test");
    ({ a: A, b: B, x: X } = h.USERS);
  }, 120_000);
  afterAll(async () => {
    await db?.drop();
  });
  beforeEach(async () => {
    await db.psql(`delete from public.hosting_requests; delete from public.hosting_status; delete from public.hosted_projects; delete from public.shared_projects; delete from public.teams;
      update private.hosting_settings set enabled = true, max_pending = 5;
      insert into public.teams (id, name, owner_id) values ('${TEAM}', 'Team', '${A}');
      insert into public.team_members (team_id, user_id, role, email) values ('${TEAM}', '${A}', 'owner', 'a@x.test'), ('${TEAM}', '${B}', 'member', 'b@x.test');
      insert into public.shared_projects (id, team_id, name, repo_owner, repo_name, created_by) values ('${SHARED}', '${TEAM}', 'Padel', 'acme', 'padel', '${A}');`);
  });

  it("is off until Philip switches it on, and checks what is asked", async () => {
    await db.psql("update private.hosting_settings set enabled = false");
    expect(await fails(ask(A))).toMatch(/hosting_off/);
    await db.psql("update private.hosting_settings set enabled = true");
    expect(await ask(A)).toMatch(/^[0-9a-f-]{36}$/);
    expect(await fails(ask(A, "../x"))).toMatch(/hosting_bad_project/);
    expect(await fails(ask(A, "padel", "delete"))).toMatch(/hosting_bad_action/);
    expect(await fails(ask(A, "padel", "deploy", '[1]'))).toMatch(/check/);
    expect(await fails(db.psql("begin; set local role anon; select public.hosting_request('padel', 'deploy'); commit;"))).toMatch(/permission denied/);
    expect(await fails(db.psql("begin; set local role authenticated; select public.hosting_request('padel', 'deploy'); commit;"))).toMatch(/not_signed_in/);
    // The first request makes the project's access row, private.
    expect(await db.psql(`select access from public.hosted_projects where owner_id = '${A}' and project_id = 'padel'`)).toMatch(/private/);
  });

  it("limits how many requests a person has waiting", async () => {
    await db.psql("update private.hosting_settings set max_pending = 2");
    await ask(A);
    await ask(A, "padel", "stop");
    expect(await fails(ask(A))).toMatch(/hosting_busy/);
    await ask(B);
  });

  it("gives each request to one worker only, oldest first, even when workers ask at the same time", async () => {
    const ids = [await ask(A, "one"), await ask(B, "two"), await ask(A, "three")];
    const claims = await Promise.all(["w1", "w2", "w3", "w4"].map((w) => claim(w)));
    const got = claims.filter(Boolean).map((c) => c!.id).sort();
    expect(got).toEqual([...ids].sort());
    expect(claims.filter(Boolean)[0]).toMatchObject({ action: "deploy" });
    expect(await claim("w5")).toBeNull();
    const first = await ask(A, "first");
    await ask(A, "second");
    expect((await claim("w1"))!.id).toBe(first);
    expect(await fails(claim("bad name"))).toMatch(/hosting_bad_claim/);
    expect(await fails(claim("w1", 5))).toMatch(/hosting_bad_claim/);
  });

  it("lets only the worker that holds a request finish it, once", async () => {
    const id = await ask(A);
    await claim("w1");
    expect(await asWorker(`select public.hosting_finish('${id}', 'w2', 'done', 'x')`)).toBe("f");
    expect(await fails(asWorker(`select public.hosting_finish('${id}', 'w1', 'maybe', 'x')`))).toMatch(/hosting_bad_status/);
    expect(await asWorker(`select public.hosting_finish('${id}', 'w1', 'failed', '${"x".repeat(900)}')`)).toBe("t");
    expect(await asWorker(`select public.hosting_finish('${id}', 'w1', 'done', 'again')`)).toBe("f");
    expect(await asUser(A, `select length(message) from public.hosting_requests where id = '${id}'`)).toBe("500");
  });

  it("closes a request as failed when its worker stopped, and does not run it a second time", async () => {
    const id = await ask(A);
    await claim("w1", 10);
    await db.psql("update public.hosting_requests set lease_until = now() - interval '1 second'");
    expect(await claim("w2")).toBeNull();
    expect(await asUser(A, `select status || ': ' || message from public.hosting_requests where id = '${id}'`)).toMatch(/^failed: The hosting worker stopped/);
  });

  it("shows each person their own requests and status, and a shared project's members the status of that project only", async () => {
    await ask(A);
    await ask(B);
    expect(await asUser(A, "select count(*) from public.hosting_requests")).toBe("1");
    expect(await asUser(X, "select count(*) from public.hosting_requests")).toBe("0");
    expect(await fails(asUser(A, "select worker from public.hosting_requests"))).toMatch(/permission denied/);
    await asWorker(`select public.hosting_report('${A}', 'padel', '{"state":"running","version":2}'::jsonb, 'https://padel-12345678.sites.test/')`);
    expect(await asUser(A, "select url from public.hosting_status")).toBe("https://padel-12345678.sites.test/");
    expect(await asUser(B, "select count(*) from public.hosting_status")).toBe("0");
    await asUser(A, `select public.hosting_set_access('padel', 'shared', '${SHARED}')`);
    expect(await asUser(B, "select count(*) from public.hosting_status")).toBe("1");
    expect(await asUser(X, "select count(*) from public.hosting_status")).toBe("0");
    await asUser(A, "select public.hosting_set_access('padel', 'private')");
    expect(await asUser(B, "select count(*) from public.hosting_status")).toBe("0");
    // Update, not a second row.
    await asWorker(`select public.hosting_report('${A}', 'padel', '{"state":"stopped"}'::jsonb, null)`);
    expect(await asUser(A, "select status->>'state' from public.hosting_status")).toBe("stopped");
  });

  it("refuses a status that is too big, not an object, or has an address that is not a plain https name", async () => {
    await ask(A);
    expect(await fails(asWorker(`select public.hosting_report('${A}', 'padel', '[]'::jsonb, null)`))).toMatch(/hosting_bad_status/);
    expect(await fails(asWorker(`select public.hosting_report('${A}', 'padel', jsonb_build_object('log', repeat('x', 30000)), null)`))).toMatch(/hosting_bad_status/);
    for (const url of ["http://x.test/", "javascript:alert(1)", "https://user:pw@x.test/", "https://x.test/a b"]) {
      expect(await fails(asWorker(`select public.hosting_report('${A}', 'padel', '{}'::jsonb, '${url}')`))).toMatch(/check/);
    }
  });

  it("gives the commercial worker's role the three worker functions where that role exists, and nothing more", async () => {
    const has = (fn: string) => db.psql(`select exists (select 1 from pg_roles where rolname = 'cloud_worker') and has_function_privilege('cloud_worker', '${fn}', 'execute')`);
    if ((await db.psql("select exists (select 1 from pg_roles where rolname = 'cloud_worker')")).includes("t")) {
      for (const fn of ["public.hosting_claim(text, integer)", "public.hosting_finish(uuid, text, text, text)", "public.hosting_report(uuid, text, jsonb, text)"]) expect(await has(fn)).toMatch(/t/);
      expect(await has("public.hosting_request(text, text, jsonb, jsonb)")).toMatch(/f/);
      expect(await has("public.hosting_check(uuid, text, uuid, bytea)")).toMatch(/t/);
      expect(await has("public.hosting_set_access(text, text, uuid)")).toMatch(/f/);
      expect(await has("public.hosting_create_link(text, integer, bytea)")).toMatch(/f/);
    }
  });

  it("is not callable by the wrong role", async () => {
    for (const call of ["public.hosting_claim('w', 60)", `public.hosting_report('${A}', 'p', '{}'::jsonb, null)`, `public.hosting_finish('${A}', 'w', 'done', '')`]) {
      expect(await fails(asUser(A, `select ${call}`))).toMatch(/permission denied/);
    }
    expect(await fails(asWorker("select public.hosting_request('padel', 'deploy')"))).toMatch(/permission denied/);
    expect(await fails(asUser(A, "select * from private.hosting_settings"))).toMatch(/permission denied/);
  });

  it("can be taken out again, and put back, leaving the access tables alone", async () => {
    await ask(A);
    const sql = (f: string) => fs.readFileSync(path.resolve(f), "utf8");
    // The storage policy of 20261221120000 and the shared nodes of 20261221130000 read the request table, so they go first and come back last.
    // The ticket function of 20261222100000 reads the request table, so it goes first and comes back last.
    // The two of 2026-12-23 change what these made, so they come off before everything else and go on last.
    // The testers of 20261224100000 hang on the hosted projects and on the owner guard: off first, on last.
    await db.psql(sql("supabase/deploy/rollback-20261224120000_hosting_auto_deploy.sql"));
    await db.psql(sql("supabase/deploy/rollback-20261224100000_hosting_testers.sql"));
    await db.psql(sql("supabase/deploy/rollback-20261223110000_project_deletion.sql"));
    await db.psql(sql("supabase/deploy/rollback-20261223100000_project_leave_and_transfer.sql"));
    await db.psql(sql("supabase/deploy/rollback-20261222100000_hosting_workspace.sql"));
    await db.psql(sql("supabase/deploy/rollback-20261221130000_shared_artifacts.sql"));
    await db.psql(sql("supabase/deploy/rollback-20261221120000_hosting_files.sql"));
    await db.psql(sql("supabase/deploy/rollback-20261221110000_hosting_requests.sql"));
    expect(await db.psql("select to_regclass('public.hosting_requests') is null, to_regclass('public.hosted_projects') is not null, to_regclass('private.hosting_settings') is null")).toMatch(/t\s*\|\s*t\s*\|\s*t/);
    await db.psql(sql("supabase/migrations/20261221110000_hosting_requests.sql"));
    await db.psql(sql("supabase/migrations/20261221120000_hosting_files.sql"));
    await db.psql(sql("supabase/migrations/20261221130000_shared_artifacts.sql"));
    await db.psql(sql("supabase/migrations/20261222100000_hosting_workspace.sql"));
    await db.psql(sql("supabase/migrations/20261223100000_project_leave_and_transfer.sql"));
    await db.psql(sql("supabase/migrations/20261223110000_project_deletion.sql"));
    await db.psql(sql("supabase/migrations/20261224100000_hosting_testers.sql"));
    await db.psql(sql("supabase/migrations/20261224120000_hosting_auto_deploy.sql"));
    await db.psql("update private.hosting_settings set enabled = true");
    expect(await ask(A)).toMatch(/^[0-9a-f-]{36}$/);
  });
});
