// The Dev hosting worker's database role (supabase/migrations/20261222110000_dev_hosting_worker.sql) against a real PostgreSQL: what it can run
// (six functions), what it cannot touch (everything else), who it is (a registered, valid, unrevoked worker, by token), and how it is stopped.
// The harness database has every migration, Commercial's worker check included, so the Dev check is installed the way Dev would get it.
//   PG_BIN=/usr/lib/postgresql/16/bin PG_PORT=55433 npx vitest run apps/cloud/src/dev-hosting-worker.pg.test.ts
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

type Psql = (sql: string) => Promise<string>;
interface Harness {
  createDatabase(db: string): Promise<{ psql: Psql; drop: () => Promise<string> }>;
  USERS: Record<"a" | "b" | "v" | "x", string>;
  standInVault(psql: Psql): Promise<string>;
}

const enabled = Boolean(process.env.PG_BIN);
let h: Harness;
let db: Awaited<ReturnType<Harness["createDatabase"]>>;
let A: string;
let B: string;
const W = "f0000000-0000-4000-8000-000000000001"; // the worker's Auth user
const W2 = "f0000000-0000-4000-8000-000000000002";
const TEAM = "50000000-0000-4000-8000-000000000001";
const S = "50000000-0000-4000-8000-000000000002";
const HOSTED = `${S}-0123456789abcdef`;
const MIGRATION = path.resolve("supabase/migrations/20261222110000_dev_hosting_worker.sql");
const HEARTBEAT = path.resolve("supabase/migrations/20261222150000_hosting_worker_heartbeat.sql");
const HEARTBEAT_BACK = path.resolve("supabase/deploy/rollback-20261222150000_hosting_worker_heartbeat.sql");
// The five of the hosting worker, the one that gives it a project's secrets (20261222120000), the one it saves logs with (20261222130000) the one that opens a Cloud workspace (20261222140000), and the two it removes a deleted project with (20261223110000).
const HOSTING_FUNCTIONS = ["hosting_auto_deploy", "hosting_check", "hosting_claim", "hosting_finish", "hosting_log_put", "hosting_purge_claim", "hosting_purge_finish", "hosting_report", "hosting_secrets_for_project", "hosting_workspace_open", "hosting_workspace_ticket"];

const lastLine = (out: string) => out.split(/\r?\n/).filter(Boolean).pop() ?? "null";
const claims = (sub: string, worker: string) => JSON.stringify({ sub, role: "hosting_worker", worker_id: worker });
// As the worker's role with a token: claims set the way PostgREST sets them.
const asWorker = async (sql: string, sub = W, worker = "dev-1") => lastLine(await db.psql(`begin; set local role hosting_worker; select set_config('request.jwt.claims', '${claims(sub, worker)}', true); ${sql}; commit;`));
const asService = async (sql: string) => lastLine(await db.psql(`begin; set local role service_role; ${sql}; commit;`));
const fails = async (p: Promise<unknown>) => {
  try {
    await p;
    return "no error";
  } catch (e) {
    return String((e as Error).message);
  }
};
const ask = () => db.psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${B}', true); select public.hosting_request_shared('${S}', '${HOSTED}', 'deploy'); commit;`);

describe.skipIf(!enabled)("the Dev hosting worker's role, in PostgreSQL", () => {
  beforeAll(async () => {
    h = (await import(pathToFileURL(path.resolve("supabase/tests/local/pg-harness.mjs")).href)) as Harness;
    db = await h.createDatabase("orqestra_dev_hosting_worker_test");
    ({ a: A, b: B } = h.USERS);
    await h.standInVault(db.psql);
    // Dev has no Commercial worker check: take the harness's away and let this migration install Dev's own.
    await db.psql("drop function if exists private.cloud_worker_check(text)");
    await db.psql(fs.readFileSync(MIGRATION, "utf8"));
    await db.psql(`insert into auth.users (id, email) values ('${W}', 'hosting-worker@workers.test'), ('${W2}', 'other-worker@workers.test') on conflict do nothing`);
  }, 180_000);
  afterAll(async () => {
    await db?.drop();
  });
  beforeEach(async () => {
    await db.psql(`delete from private.hosting_workers; delete from public.hosting_requests; delete from public.hosting_status; delete from public.hosting_audit; delete from public.hosted_projects;
      delete from public.workspace_tickets; delete from public.project_workspaces; delete from public.shared_projects; delete from public.teams where id = '${TEAM}';
      update private.hosting_settings set enabled = true, max_pending = 5;
      insert into public.teams (id, name, owner_id) values ('${TEAM}', 'Team', '${A}');
      insert into public.team_members (team_id, user_id, role, email) values ('${TEAM}', '${A}', 'owner', 'a@x.test'), ('${TEAM}', '${B}', 'member', 'b@x.test') on conflict do nothing;
      insert into public.shared_projects (id, team_id, name, repo_owner, repo_name, created_by) values ('${S}', '${TEAM}', 'Padel', 'acme', 'padel', '${A}');
      insert into public.project_workspaces (project_id, kind, endpoint, status, created_by) values ('${S}', 'remote', 'https://workspace.test', 'ready', '${A}');`);
    await asService(`select public.admin_hosting_worker_register('dev-1', '${W}', 30)`);
  });

  it("runs exactly the hosting functions, and as no more than the public could run besides", async () => {
    const asAll = async (role: string) => (await db.psql(`select string_agg(p.proname, ',' order by p.proname) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and has_function_privilege('${role}', p.oid, 'execute')`)).split(/\r?\n/).filter(Boolean).pop()!.trim().split(",");
    const worker = new Set(await asAll("hosting_worker"));
    const anon = new Set(await asAll("anon"));
    const extra = [...worker].filter((f) => !anon.has(f)).sort();
    expect(extra).toEqual(HOSTING_FUNCTIONS);
    // Nothing of what the people's functions or the admin functions are.
    for (const f of ["hosting_request", "hosting_request_shared", "hosting_set_access", "hosting_create_link", "issue_workspace_ticket", "artifact_upsert", "admin_hosting_worker_register", "admin_hosting_worker_revoke"]) expect(worker.has(f), f).toBe(false);
    expect(extra).not.toContain("hosting_access_token_hook");
  });

  it("cannot read or change any table, in public, private or auth", async () => {
    for (const table of ["public.teams", "public.team_members", "public.hosting_requests", "public.hosted_projects", "public.hosting_links", "public.workspace_tickets", "public.project_workspaces", "private.hosting_workers", "private.hosting_settings", "auth.users"]) {
      expect(await fails(asWorker(`select count(*) from ${table}`)), table).toMatch(/permission denied/);
    }
    // The wall is the schemas as well as the tables: no use of private or auth, and no table grant of its own anywhere.
    expect(lastLine(await db.psql("select has_schema_privilege('hosting_worker', 'private', 'usage') or has_schema_privilege('hosting_worker', 'auth', 'usage')"))).toBe("f");
    // The one table grant it has is to read Storage, and only the rows a policy lets it see (the stored contents of the project it holds a deploy of, 20261222140000;
    // checked in hosting-workspace-managed.pg.test.ts). No grant on any table of the database itself.
    expect(lastLine(await db.psql("select coalesce(string_agg(table_schema || '.' || table_name || ':' || privilege_type, ',' order by table_schema, table_name, privilege_type), 'none') from information_schema.role_table_grants where grantee = 'hosting_worker'"))).toBe("storage.objects:SELECT");
    expect(await fails(asWorker("insert into public.hosting_requests (owner_id, project_id, action) values (gen_random_uuid(), 'x', 'deploy')"))).toMatch(/permission denied/);
    expect(await fails(asWorker("update private.hosting_settings set enabled = false"))).toMatch(/permission denied/);
    expect(await fails(asWorker("delete from private.hosting_workers"))).toMatch(/permission denied/);
    expect(await fails(asWorker("create table public.mine (x int)"))).toMatch(/permission denied/);
  });

  it("can do the worker's whole job as itself: claim, ticket, report, finish", async () => {
    await ask();
    const row = JSON.parse(await asWorker("select public.hosting_claim('dev-1', 60)::text")) as Record<string, string>;
    expect(row).toMatchObject({ project_id: HOSTED, shared_project_id: S, requested_by: B });
    expect(JSON.parse(await asWorker(`select public.hosting_workspace_ticket('${row.id}', 'dev-1')::text`)).endpoint).toBe("https://workspace.test");
    await asWorker(`select public.hosting_report('${B}', '${HOSTED}', '{"state":"running"}'::jsonb, 'https://x.example/')`);
    expect(await asWorker(`select public.hosting_finish('${row.id}', 'dev-1', 'done', 'ok')`)).toBe("t");
    expect(await asWorker(`select public.hosting_check('${B}', '${HOSTED}', '${B}', null)::text`)).toMatch(/"allow": true/);
  });

  it("cannot act as another worker, with a token that is not registered, or after it ended", async () => {
    await ask();
    expect(await fails(asWorker("select public.hosting_claim('someone-else', 60)"))).toMatch(/worker_not_allowed/);
    // A valid signature for an Auth user that is not registered, and a registered user with another worker's name in the token.
    expect(await fails(asWorker("select public.hosting_claim('dev-1', 60)", W2))).toMatch(/worker_not_allowed/);
    expect(await fails(asWorker("select public.hosting_claim('dev-1', 60)", W, "dev-2"))).toMatch(/worker_not_allowed/);
    expect(await fails(asWorker("select public.hosting_claim('dev-1', 60)", "not-a-uuid"))).toMatch(/worker_not_allowed|invalid input/);
    await db.psql("update private.hosting_workers set expires_at = now() - interval '1 second'");
    expect(await fails(asWorker("select public.hosting_claim('dev-1', 60)"))).toMatch(/worker_not_allowed/);
    // No claims at all with this role: nothing.
    expect(await fails(db.psql("begin; set local role hosting_worker; select public.hosting_claim('dev-1', 60); commit;"))).toMatch(/worker_not_allowed/);
  });

  it("is stopped at once by a revocation, which also closes what it held and keeps it out of the hook", async () => {
    await ask();
    const row = JSON.parse(await asWorker("select public.hosting_claim('dev-1', 60)::text")) as Record<string, string>;
    const out = JSON.parse(await asService("select public.admin_hosting_worker_revoke('dev-1', 'test')::text")) as Record<string, number>;
    expect(out).toMatchObject({ revoked: 1, failed_requests: 1 });
    expect(await fails(asWorker(`select public.hosting_workspace_ticket('${row.id}', 'dev-1')`))).toMatch(/worker_not_allowed/);
    expect(await fails(asWorker("select public.hosting_claim('dev-1', 60)"))).toMatch(/worker_not_allowed/);
    expect(lastLine(await db.psql(`select status from public.hosting_requests where id = '${row.id}'`))).toBe("failed");
    const hook = JSON.parse(lastLine(await db.psql(`select public.hosting_access_token_hook('{"user_id":"${W}","claims":{"role":"authenticated","sub":"${W}"}}'::jsonb)::text`))) as { claims: Record<string, unknown> };
    expect(hook.claims.role).toBe("anon");
  });

  it("can be told from anyone else by the Live server, which asks for a deploy that does not exist (apps/live-server/src/supabase-auth.ts)", async () => {
    const answer = (sub = W, worker = "dev-1") => fails(asWorker("select public.hosting_workspace_ticket('00000000-0000-0000-0000-000000000000', 'dev-1')", sub, worker));
    expect(await answer()).toMatch(/hosting_no_such_request/);
    // Asking leaves no trace: the Live server cannot make a worker that has stopped look alive.
    expect(lastLine(await db.psql("select coalesce(last_seen_at::text, 'never') from private.hosting_workers where id = 'dev-1'"))).toBe("never");
    expect(await answer(W2)).toMatch(/worker_not_allowed/);
    expect(await answer(W, "dev-2")).toMatch(/worker_not_allowed/);
    expect(await fails(db.psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${B}', true); select public.hosting_workspace_ticket('00000000-0000-0000-0000-000000000000', 'dev-1'); commit;`))).toMatch(/permission denied/);
    await asService("select public.admin_hosting_worker_revoke('dev-1', 'test')");
    expect(await answer()).toMatch(/worker_not_allowed/);
  });

  it("gives its role through the hook only to a registered, valid worker, and leaves every other person's token as it was", async () => {
    const hook = async (user: string) => JSON.parse(lastLine(await db.psql(`select public.hosting_access_token_hook('{"user_id":"${user}","claims":{"role":"authenticated","sub":"${user}","aal":"aal1"}}'::jsonb)::text`))) as { claims?: Record<string, unknown>; user_id?: string };
    expect((await hook(W)).claims).toMatchObject({ role: "hosting_worker", worker_id: "dev-1", sub: W });
    expect((await hook(B)).claims).toMatchObject({ role: "authenticated", sub: B, aal: "aal1" });
    expect((await hook(W2)).claims).toMatchObject({ role: "authenticated" });
    // A fault returns the token unchanged: it can never stop a person signing in.
    expect(lastLine(await db.psql(`select public.hosting_access_token_hook('{"user_id":"not-a-uuid","claims":{"role":"authenticated"}}'::jsonb)::text`))).toMatch(/"role": "authenticated"/);
  });

  it("is registered and revoked only by the service role, never for a person, and never twice with one name", async () => {
    for (const role of ["anon", "authenticated", "hosting_worker"]) {
      expect(await fails(db.psql(`begin; set local role ${role}; select public.admin_hosting_worker_register('x', '${W2}', 1); commit;`)), role).toMatch(/permission denied/);
      expect(await fails(db.psql(`begin; set local role ${role}; select public.admin_hosting_worker_revoke('dev-1', 'x'); commit;`)), role).toMatch(/permission denied/);
    }
    expect(await fails(asService(`select public.admin_hosting_worker_register('person', '${B}', 1)`))).toMatch(/hosting_user_is_a_person/);
    expect(await fails(asService(`select public.admin_hosting_worker_register('dev-1', '${W2}', 1)`))).toMatch(/duplicate key/);
    expect(await fails(asService(`select public.admin_hosting_worker_register('ghost', 'f0000000-0000-4000-8000-0000000000ff', 1)`))).toMatch(/hosting_no_such_user/);
    expect(await fails(asService(`select public.admin_hosting_worker_register('far', '${W2}', 4000)`))).toMatch(/hosting_bad_worker/);
  });

  it("can be taken out again, leaving the hosting tables alone", async () => {
    await ask();
    // The secrets migration grants the role one more function, so it goes first and comes back last.
    // The two of 2026-12-23 change what these made, so they come off before everything else and go on last.
    for (const f of ["20261224120000_hosting_auto_deploy", "20261224100000_hosting_testers", "20261223110000_project_deletion", "20261223100000_project_leave_and_transfer"]) await db.psql(fs.readFileSync(path.resolve(`supabase/deploy/rollback-${f}.sql`), "utf8"));
    await db.psql(fs.readFileSync(path.resolve("supabase/deploy/rollback-20261222130000_hosting_logs.sql"), "utf8"));
    await db.psql(fs.readFileSync(path.resolve("supabase/deploy/rollback-20261222120000_hosting_secrets.sql"), "utf8"));
    await db.psql(fs.readFileSync(path.resolve("supabase/deploy/rollback-20261222110000_dev_hosting_worker.sql"), "utf8"));
    // The role may stay if another database of the cluster still uses it (as here), but with nothing granted: it can run none of the functions.
    expect(lastLine(await db.psql("select has_function_privilege('hosting_worker', 'public.hosting_claim(text, integer)', 'execute')"))).toBe("f");
    expect(lastLine(await db.psql("select to_regclass('private.hosting_workers') is null"))).toBe("t");
    expect(lastLine(await db.psql("select count(*) from public.hosting_requests"))).toBe("1");
    await db.psql(fs.readFileSync(MIGRATION, "utf8"));
    await db.psql(fs.readFileSync(path.resolve("supabase/migrations/20261222120000_hosting_secrets.sql"), "utf8"));
    await db.psql(fs.readFileSync(path.resolve("supabase/migrations/20261222130000_hosting_logs.sql"), "utf8"));
    for (const f of ["20261223100000_project_leave_and_transfer", "20261223110000_project_deletion", "20261223130000_hosting_secrets_volatile", "20261223140000_hosting_secrets_list_volatile", "20261224100000_hosting_testers", "20261224120000_hosting_auto_deploy"]) await db.psql(fs.readFileSync(path.resolve(`supabase/migrations/${f}.sql`), "utf8"));
    expect(lastLine(await db.psql("select count(*) from pg_roles where rolname = 'hosting_worker'"))).toBe("1");
  });

  describe("the heartbeat (20261222150000)", () => {
    const seen = async (worker = "dev-1") => lastLine(await db.psql(`select coalesce(extract(epoch from (now() - last_seen_at))::int::text, 'never') from private.hosting_workers where id = '${worker}'`));
    beforeEach(async () => {
      await db.psql(fs.readFileSync(HEARTBEAT, "utf8"));
    });

    it("marks a worker as seen when it calls, only that worker, and only for a call made with its own token", async () => {
      expect(await seen()).toBe("never");
      await asWorker("select public.hosting_claim('dev-1', 60)");
      expect(Number(await seen())).toBeLessThan(5);
      // Direct SQL as the service role is not the worker being alive; another worker's row is not touched.
      await db.psql(`select public.admin_hosting_worker_register('dev-2', '${W2}', 30); update private.hosting_workers set last_seen_at = null where id = 'dev-1'`);
      await asService("select public.hosting_claim('dev-1', 60)");
      expect(await seen()).toBe("never");
      expect(await seen("dev-2")).toBe("never");
      await asWorker("select public.hosting_claim('dev-2', 60)", W2, "dev-2");
      expect(Number(await seen("dev-2"))).toBeLessThan(5);
      expect(await seen()).toBe("never");
    });

    it("shows a worker coming back: the time moves again after it was away", async () => {
      await asWorker("select public.hosting_claim('dev-1', 60)");
      await db.psql("update private.hosting_workers set last_seen_at = now() - interval '1 hour' where id = 'dev-1'");
      expect(Number(await seen())).toBeGreaterThan(3000);
      await asWorker("select public.hosting_claim('dev-1', 60)");
      expect(Number(await seen())).toBeLessThan(5);
    });

    it("does not make a revoked or expired worker look alive, and still refuses it", async () => {
      await db.psql("select public.admin_hosting_worker_revoke('dev-1', 'test')");
      expect(await fails(asWorker("select public.hosting_claim('dev-1', 60)"))).toMatch(/worker_not_allowed/);
      expect(await seen()).toBe("never");
    });

    it("can be taken out again, and put back, without changing who may do what", async () => {
      await db.psql(fs.readFileSync(HEARTBEAT_BACK, "utf8"));
      await asWorker("select public.hosting_claim('dev-1', 60)");
      expect(await seen()).toBe("never");
      expect(await fails(asWorker("select public.hosting_claim('dev-2', 60)"))).toMatch(/worker_not_allowed/);
      await db.psql(fs.readFileSync(HEARTBEAT, "utf8"));
      expect(await fails(asWorker("select public.hosting_claim('dev-2', 60)"))).toMatch(/worker_not_allowed/);
    });

    it("leaves a check that is not Dev's own alone", async () => {
      await db.psql("create or replace function private.cloud_worker_check(p_worker text) returns void language plpgsql stable security definer set search_path = '' as $$ begin null; end $$");
      const before = lastLine(await db.psql("select md5(pg_get_functiondef('private.cloud_worker_check(text)'::regprocedure))"));
      await db.psql(fs.readFileSync(HEARTBEAT, "utf8"));
      expect(lastLine(await db.psql("select md5(pg_get_functiondef('private.cloud_worker_check(text)'::regprocedure))"))).toBe(before);
      await db.psql(fs.readFileSync(HEARTBEAT_BACK, "utf8"));
      expect(lastLine(await db.psql("select md5(pg_get_functiondef('private.cloud_worker_check(text)'::regprocedure))"))).toBe(before);
      // Put Dev's own back for what runs after.
      await db.psql("drop function private.cloud_worker_check(text)");
      await db.psql(fs.readFileSync(MIGRATION, "utf8"));
    });
  });

  describe("a call the way PostgREST makes it (20261223130000)", () => {
    const VOLATILE = path.resolve("supabase/migrations/20261223130000_hosting_secrets_volatile.sql");
    const VOLATILE_BACK = path.resolve("supabase/deploy/rollback-20261223130000_hosting_secrets_volatile.sql");
    const VAULT_ID = "f0000000-0000-4000-8000-0000000000e1";
    // PostgREST runs a function that is STABLE or IMMUTABLE in a READ ONLY transaction and a VOLATILE one in a read-write transaction. psql does neither, so a STABLE function that
    // reached the heartbeat's UPDATE passed every test in this file and then failed on the first real deploy on Dev (the one that reads a project's secrets). These calls are
    // made in the mode PostgREST picks for the function as it is declared.
    const modeOf = async (fn: string) => lastLine(await db.psql(`select case p.provolatile when 'v' then 'read write' else 'read only' end from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = '${fn}'`));
    const asPostgrest = async (fn: string, call: string) => lastLine(await db.psql(`begin transaction ${await modeOf(fn)}; set local role hosting_worker; select set_config('request.jwt.claims', '${claims(W, "dev-1")}', true); select ${call}; commit;`));
    const secretsCall = () => `public.hosting_secrets_for_project('dev-1', '${B}', '${HOSTED}')::text`;
    const seen = async () => lastLine(await db.psql("select coalesce(extract(epoch from (now() - last_seen_at))::int::text, 'never') from private.hosting_workers where id = 'dev-1'"));
    // The functions a worker can run that PostgREST would run read only, and that call the worker check (which writes) or write themselves.
    const readOnlyWriters = async () => (await db.psql(`select coalesce(string_agg(p.proname, ',' order by p.proname), '') from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.prokind = 'f' and p.provolatile <> 'v' and has_function_privilege('hosting_worker', p.oid, 'execute') and not has_function_privilege('anon', p.oid, 'execute')
        and (case when p.prokind = 'f' then pg_get_functiondef(p.oid) end) ~* '(cloud_worker_check|(^|[[:space:]])(update|insert into|delete from)[[:space:]])'`)).split(/\r?\n/).filter(Boolean).pop() ?? "";

    beforeAll(async () => {
      // Supabase Vault is not in this database: the two names the read goes through.
      await db.psql(`create schema if not exists vault;
        create table if not exists vault.secrets (id uuid primary key default gen_random_uuid(), name text unique, description text, secret text not null);
        create or replace view vault.decrypted_secrets as select id, name, secret as decrypted_secret from vault.secrets;`);
    });
    beforeEach(async () => {
      await db.psql(fs.readFileSync(HEARTBEAT, "utf8"));
      await db.psql(fs.readFileSync(VOLATILE, "utf8"));
      await db.psql("delete from public.hosting_secrets; delete from vault.secrets");
    });

    it("gives the worker a project's values, and marks it as seen by the same call, in the mode PostgREST picks", async () => {
      await ask();
      const row = JSON.parse(await asPostgrest("hosting_claim", "public.hosting_claim('dev-1', 60)::text")) as Record<string, string>;
      expect(row.project_id).toBe(HOSTED);
      await db.psql(`insert into vault.secrets (id, name, secret) values ('${VAULT_ID}', 't', 'the-value-123');
        insert into public.hosting_secrets (owner_id, project_id, name, vault_id) values ('${B}', '${HOSTED}', 'STRIPE_KEY', '${VAULT_ID}');
        update private.hosting_workers set last_seen_at = null where id = 'dev-1'`);
      expect(await modeOf("hosting_secrets_for_project")).toBe("read write");
      expect(JSON.parse(await asPostgrest("hosting_secrets_for_project", secretsCall()))).toEqual({ runtime: { STRIPE_KEY: "the-value-123" } });
      expect(Number(await seen())).toBeLessThan(5);
    });

    it("is what the STABLE declaration could not do: read only, the heartbeat's UPDATE is refused", async () => {
      await ask();
      await asPostgrest("hosting_claim", "public.hosting_claim('dev-1', 60)::text");
      await db.psql(fs.readFileSync(VOLATILE_BACK, "utf8"));
      expect(await modeOf("hosting_secrets_for_project")).toBe("read only");
      expect(await readOnlyWriters()).toBe("hosting_secrets_for_project");
      expect(await fails(asPostgrest("hosting_secrets_for_project", secretsCall()))).toMatch(/cannot execute UPDATE in a read-only transaction/);
      await db.psql(fs.readFileSync(VOLATILE, "utf8"));
      expect(await modeOf("hosting_secrets_for_project")).toBe("read write");
      expect(await readOnlyWriters()).toBe("");
      expect(JSON.parse(await asPostgrest("hosting_secrets_for_project", secretsCall()))).toEqual({ runtime: {} });
    });

    it("does the worker's whole job, each call in the mode PostgREST picks for it", async () => {
      await ask();
      const row = JSON.parse(await asPostgrest("hosting_claim", "public.hosting_claim('dev-1', 60)::text")) as Record<string, string>;
      const steps: [string, string][] = [
        ["hosting_workspace_ticket", `public.hosting_workspace_ticket('${row.id}', 'dev-1')::text`],
        ["hosting_secrets_for_project", secretsCall()],
        ["hosting_log_put", `public.hosting_log_put('dev-1', '${B}', '${HOSTED}', 'build', 1, true, '["npm install"]'::jsonb)`],
        ["hosting_report", `public.hosting_report('${B}', '${HOSTED}', '{"state":"running"}'::jsonb, 'https://x.example/')`],
        ["hosting_check", `public.hosting_check('${B}', '${HOSTED}', '${B}', null)::text`],
        ["hosting_finish", `public.hosting_finish('${row.id}', 'dev-1', 'done', 'ok')`],
      ];
      // None of them may be refused for writing: a call that fails here throws.
      for (const [fn, call] of steps) await asPostgrest(fn, call);
      expect(await readOnlyWriters()).toBe("");
    });

    it("keeps who may run it, declared either way", async () => {
      const may = async (role: string) => lastLine(await db.psql(`select has_function_privilege('${role}', 'public.hosting_secrets_for_project(text, uuid, text)', 'execute')`));
      for (const file of [VOLATILE_BACK, VOLATILE]) {
        await db.psql(fs.readFileSync(file, "utf8"));
        expect([await may("hosting_worker"), await may("service_role"), await may("anon"), await may("authenticated")]).toEqual(["t", "t", "f", "f"]);
      }
    });
  });
});
