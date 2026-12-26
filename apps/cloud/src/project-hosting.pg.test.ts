// Who may open a hosted project (supabase/migrations/20261221100000_project_hosting.sql) against a real PostgreSQL with every
// migration: private by default, sharing with a project's members only, expiring and revocable links that store only a hash,
// a public project only when the owner says so, and that nobody changes the audit trail.
//   PG_BIN=/usr/lib/postgresql/16/bin PG_PORT=55433 npx vitest run apps/cloud/src/project-hosting.pg.test.ts
import { createHash } from "node:crypto";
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
const hash = (secret: string) => `decode('${createHash("sha256").update(secret).digest("hex")}', 'hex')`;
// A person's call, as PostgREST runs it (role authenticated, their id as auth.uid()); the answer as text.
const asUser = async (user: string, sql: string) =>
  lastLine(await db.psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${user}', true); ${sql}; commit;`));
const gateway = async (sql: string) => JSON.parse(lastLine(await db.psql(`begin; set local role service_role; select (${sql})::text; commit;`))) as { allow: boolean; epoch: number; reason: string };
const fails = async (p: Promise<unknown>) => {
  try {
    await p;
    return "no error";
  } catch (e) {
    return String((e as Error).message);
  }
};
const check = (user: string | null, secret?: string, owner = A) =>
  gateway(`public.hosting_check('${owner}', 'padel', ${user ? `'${user}'` : "null"}, ${secret ? hash(secret) : "null"})`);

describe.skipIf(!enabled)("who may open a hosted project, in PostgreSQL", () => {
  beforeAll(async () => {
    h = (await import(pathToFileURL(path.resolve("supabase/tests/local/pg-harness.mjs")).href)) as Harness;
    db = await h.createDatabase("orqestra_project_hosting_test");
    ({ a: A, b: B, x: X } = h.USERS);
  }, 120_000);
  afterAll(async () => {
    await db?.drop();
  });
  beforeEach(async () => {
    await db.psql(`delete from public.hosted_projects; delete from public.hosting_audit; delete from public.shared_projects; delete from public.teams;
      insert into public.teams (id, name, owner_id) values ('${TEAM}', 'Team', '${A}');
      insert into public.team_members (team_id, user_id, role, email) values ('${TEAM}', '${A}', 'owner', 'a@x.test'), ('${TEAM}', '${B}', 'member', 'b@x.test');
      insert into public.shared_projects (id, team_id, name, repo_owner, repo_name, created_by) values ('${SHARED}', '${TEAM}', 'Padel', 'acme', 'padel', '${A}');`);
  });

  it("is closed to everyone but the owner until the owner opens it", async () => {
    expect(await check(A)).toMatchObject({ allow: false, reason: "unknown" });
    await asUser(A, "select public.hosting_set_access('padel', 'private')");
    expect(await check(A)).toMatchObject({ allow: true, reason: "owner" });
    expect(await check(B)).toMatchObject({ allow: false, reason: "denied" });
    expect(await check(null)).toMatchObject({ allow: false });
    expect(await check(A, undefined, B)).toMatchObject({ allow: false, reason: "unknown" });
  });

  it("lets the members of one shared project in, and no one else, and only the owner may point at a project they are in", async () => {
    await asUser(A, `select public.hosting_set_access('padel', 'shared', '${SHARED}')`);
    expect(await check(B)).toMatchObject({ allow: true, reason: "member" });
    expect(await check(X)).toMatchObject({ allow: false, reason: "denied" });
    expect(await fails(asUser(X, `select public.hosting_set_access('padel', 'shared', '${SHARED}')`))).toMatch(/hosting_not_a_member/);
    expect(await fails(asUser(A, "select public.hosting_set_access('padel', 'shared')"))).toMatch(/hosting_shared_project_required/);
    expect(await fails(asUser(A, `select public.hosting_set_access('padel', 'private', '${SHARED}')`))).toMatch(/hosting_shared_project_required/);
    expect(await fails(asUser(A, "select public.hosting_set_access('padel', 'everyone')"))).toMatch(/hosting_bad_access/);
    // Removing a member removes their access at once.
    await db.psql(`delete from public.team_members where user_id = '${B}'`);
    expect(await check(B)).toMatchObject({ allow: false });
  });

  it("is public only when the owner says so, and private again when they take it back", async () => {
    await asUser(A, "select public.hosting_set_access('padel', 'public')");
    expect(await check(null)).toMatchObject({ allow: true, reason: "public" });
    await asUser(A, "select public.hosting_set_access('padel', 'private')");
    expect(await check(null)).toMatchObject({ allow: false });
  });

  it("opens with a link until it expires or is revoked, stores only the hash, and raises the epoch when access ends", async () => {
    await asUser(A, "select public.hosting_set_access('padel', 'private')");
    const link = await asUser(A, `select public.hosting_create_link('padel', 60, ${hash("secret-1")})`);
    expect(link).toMatch(/^[0-9a-f-]{36}$/);
    expect(await check(null, "secret-1")).toMatchObject({ allow: true, reason: "link" });
    expect(await check(null, "wrong")).toMatchObject({ allow: false });
    expect(await check(null, "secret-1", B)).toMatchObject({ allow: false });
    const before = (await check(A)).epoch;
    expect(await asUser(A, `select public.hosting_revoke_link('${link}')`)).toBe("t");
    expect(await check(null, "secret-1")).toMatchObject({ allow: false });
    expect((await check(A)).epoch).toBe(before + 1);
    expect(await asUser(A, `select public.hosting_revoke_link('${link}')`)).toBe("f");
    // Past its time, a link is no longer enough.
    await asUser(A, `select public.hosting_create_link('padel', 5, ${hash("secret-2")})`);
    await db.psql("update public.hosting_links set expires_at = now() - interval '1 second', created_at = now() - interval '1 hour' where revoked_at is null");
    expect(await check(null, "secret-2")).toMatchObject({ allow: false });
    // The secret is nowhere in the table, and a person cannot read even the hash.
    expect(await db.psql("select count(*) from public.hosting_links where token_hash = convert_to('secret-1', 'UTF8')")).toMatch(/0/);
    expect(await fails(asUser(A, "select token_hash from public.hosting_links"))).toMatch(/permission denied/);
  });

  it("limits a link to 30 days and 20 open links, revokes all at once, and refuses a link for another person's project", async () => {
    await asUser(A, "select public.hosting_set_access('padel', 'private')");
    for (const ttl of [0, 4, 43201, -1]) expect(await fails(asUser(A, `select public.hosting_create_link('padel', ${ttl}, ${hash("s")})`))).toMatch(/hosting_bad_ttl/);
    expect(await fails(asUser(B, `select public.hosting_create_link('padel', 60, ${hash("s")})`))).toMatch(/unknown_hosted_project/);
    for (let i = 0; i < 20; i++) await asUser(A, `select public.hosting_create_link('padel', 43200, ${hash(`s${i}`)})`);
    expect(await fails(asUser(A, `select public.hosting_create_link('padel', 60, ${hash("one-more")})`))).toMatch(/hosting_too_many_links/);
    expect(await asUser(A, "select public.hosting_revoke_all('padel')")).toBe("20");
    expect(await check(null, "s3")).toMatchObject({ allow: false });
  });

  it("keeps an audit trail that cannot be changed, and shows each person only their own", async () => {
    await asUser(A, "select public.hosting_set_access('padel', 'public')");
    await asUser(A, "select public.hosting_set_access('padel', 'private')");
    expect(await asUser(A, "select count(*) from public.hosting_audit")).toBe("2");
    expect(await asUser(B, "select count(*) from public.hosting_audit")).toBe("0");
    expect(await fails(asUser(A, "update public.hosting_audit set event = 'link_created'"))).toMatch(/permission denied/);
    expect(await fails(asUser(A, "delete from public.hosting_audit"))).toMatch(/permission denied/);
    expect(await fails(db.psql("begin; set local role service_role; delete from public.hosting_audit; commit;"))).toMatch(/permission denied/);
  });

  it("is not callable by the wrong role", async () => {
    expect(await fails(asUser(A, `select public.hosting_check('${A}', 'padel', '${A}', null)`))).toMatch(/permission denied/);
    expect(await fails(db.psql("begin; set local role anon; select public.hosting_set_access('padel', 'public'); commit;"))).toMatch(/permission denied/);
    expect(await fails(db.psql(`begin; set local role service_role; select public.hosting_set_access('padel', 'public'); commit;`))).toMatch(/permission denied/);
  });

  it("can be taken out again, and put back, without touching anything else", async () => {
    await asUser(A, "select public.hosting_set_access('padel', 'public')");
    // In the opposite order they were applied: the request tables of 20261221110000 depend on these.
    const sql = (f: string) => fs.readFileSync(path.resolve(f), "utf8");
    // The ticket function of 20261222100000 reads the request table, so it goes first and comes back last.
    // The logs and the secrets hang on the hosted projects too, and come off first.
    // The two of 2026-12-23 change what these made, so they come off before everything else and go on last.
    // The testers of 20261224100000 hang on the hosted projects and on the owner guard: off first, on last.
    await db.psql(sql("supabase/deploy/rollback-20261224120000_hosting_auto_deploy.sql"));
    await db.psql(sql("supabase/deploy/rollback-20261224100000_hosting_testers.sql"));
    await db.psql(sql("supabase/deploy/rollback-20261223110000_project_deletion.sql"));
    await db.psql(sql("supabase/deploy/rollback-20261223100000_project_leave_and_transfer.sql"));
    await db.psql(sql("supabase/deploy/rollback-20261222150000_hosting_worker_heartbeat.sql"));
    await db.psql(sql("supabase/deploy/rollback-20261222140000_hosting_workspace_managed.sql"));
    await db.psql(sql("supabase/deploy/rollback-20261222130000_hosting_logs.sql"));
    await db.psql(sql("supabase/deploy/rollback-20261222120000_hosting_secrets.sql"));
    await db.psql(sql("supabase/deploy/rollback-20261222110000_dev_hosting_worker.sql"));
    await db.psql(sql("supabase/deploy/rollback-20261222100000_hosting_workspace.sql"));
    await db.psql(sql("supabase/deploy/rollback-20261221130000_shared_artifacts.sql"));
    await db.psql(sql("supabase/deploy/rollback-20261221120000_hosting_files.sql"));
    await db.psql(sql("supabase/deploy/rollback-20261221110000_hosting_requests.sql"));
    await db.psql(sql("supabase/deploy/rollback-20261221100000_project_hosting.sql"));
    expect(await db.psql("select count(*) from pg_proc where proname like 'hosting\\_%'")).toMatch(/0/);
    expect(await db.psql("select to_regclass('public.hosted_projects') is null, to_regclass('public.shared_projects') is not null")).toMatch(/t\s*\|\s*t/);
    await db.psql(sql("supabase/migrations/20261221100000_project_hosting.sql"));
    await db.psql(sql("supabase/migrations/20261221110000_hosting_requests.sql"));
    await db.psql(sql("supabase/migrations/20261221120000_hosting_files.sql"));
    await db.psql(sql("supabase/migrations/20261221130000_shared_artifacts.sql"));
    await db.psql(sql("supabase/migrations/20261222100000_hosting_workspace.sql"));
    await db.psql(sql("supabase/migrations/20261222110000_dev_hosting_worker.sql"));
    await db.psql(sql("supabase/migrations/20261222120000_hosting_secrets.sql"));
    await db.psql(sql("supabase/migrations/20261222130000_hosting_logs.sql"));
    await db.psql(sql("supabase/migrations/20261222140000_hosting_workspace_managed.sql"));
    await db.psql(sql("supabase/migrations/20261222150000_hosting_worker_heartbeat.sql"));
    await db.psql(sql("supabase/migrations/20261223100000_project_leave_and_transfer.sql"));
    await db.psql(sql("supabase/migrations/20261223110000_project_deletion.sql"));
    await db.psql(sql("supabase/migrations/20261223130000_hosting_secrets_volatile.sql"));
    await db.psql(sql("supabase/migrations/20261223140000_hosting_secrets_list_volatile.sql"));
    await db.psql(sql("supabase/migrations/20261224100000_hosting_testers.sql"));
    await db.psql(sql("supabase/migrations/20261224120000_hosting_auto_deploy.sql"));
    await asUser(A, "select public.hosting_set_access('padel', 'private')");
    expect(await check(A)).toMatchObject({ allow: true, reason: "owner" });
  });
});
