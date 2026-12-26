// Leaving a project and handing it over (supabase/migrations/20261223100000_project_leave_and_transfer.sql) against a real PostgreSQL with every migration: what a
// member takes with them, what they leave alone, that they are shut out of the hosting they were first to deploy, and that ownership moves only when it is accepted.
// The last test takes both of 2026-12-23's migrations back and puts them on again.
//   PG_BIN=/usr/lib/postgresql/16/bin PG_PORT=55433 npx vitest run apps/cloud/src/project-leave.pg.test.ts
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
let db: Awaited<ReturnType<Harness["createDatabase"]>>;
let A: string; // the owner
let B: string; // an editor
let V: string; // a viewer
let X: string; // another editor
const TEAM = "91000000-0000-4000-8000-000000000001";
const S = "91000000-0000-4000-8000-000000000002";
const HOSTED = `${S}-0123456789abcdef`;
const LINK = `'\\x${"cd".repeat(32)}'::bytea`;

const lastLine = (out: string) => out.split(/\r?\n/).filter(Boolean).pop() ?? "null";
const asUser = async (user: string, sql: string) => lastLine(await db.psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${user}', true); ${sql}; commit;`));
const asService = async (sql: string) => lastLine(await db.psql(`begin; set local role service_role; ${sql}; commit;`));
const one = async (sql: string) => lastLine(await db.psql(sql));
const fails = async (p: Promise<unknown>) => {
  try {
    await p;
    return "no error";
  } catch (e) {
    return String((e as Error).message);
  }
};
const leave = (user: string, who = user) => asUser(user, `with d as (delete from public.team_members where team_id = '${TEAM}' and user_id = '${who}' returning 1) select count(*) from d`);
const check = async (user: string | null, link = "null") => (JSON.parse(await asService(`select public.hosting_check('${B}', '${HOSTED}', ${user ? `'${user}'` : "null"}, ${link})::text`)) as { allow: boolean }).allow;
const offer = (from: string, to: string) => asUser(from, `select public.offer_team_ownership('${TEAM}', '${to}')`);
const respond = (user: string, yes = true) => asUser(user, `select public.respond_team_ownership('${TEAM}', ${yes})`);
const owner = () => one(`select t.owner_id || ':' || string_agg(m.user_id::text, ',') from public.teams t join public.team_members m on m.team_id = t.id and m.role = 'owner' where t.id = '${TEAM}' group by t.owner_id`);

describe.skipIf(!enabled)("leaving a project and handing it over, in PostgreSQL", () => {
  beforeAll(async () => {
    const h = (await import(pathToFileURL(path.resolve("supabase/tests/local/pg-harness.mjs")).href)) as Harness;
    db = await h.createDatabase("orqestra_project_leave_test");
    ({ a: A, b: B, v: V, x: X } = h.USERS);
    await h.standInVault(db.psql);
  }, 180_000);
  afterAll(async () => {
    await db?.drop();
  });
  beforeEach(async () => {
    await db.psql(`delete from public.hosting_requests; delete from public.hosted_projects; delete from private.hosting_purges; delete from private.project_deletions;
      delete from public.shared_projects; delete from public.teams where id = '${TEAM}'; delete from realtime.sent;
      update private.hosting_settings set enabled = true, max_pending = 5;
      insert into public.teams (id, name, owner_id) values ('${TEAM}', 'Team', '${A}');
      insert into public.team_members (team_id, user_id, role, email) values ('${TEAM}', '${A}', 'owner', 'a@x.test'), ('${TEAM}', '${B}', 'member', 'b@x.test'), ('${TEAM}', '${V}', 'viewer', 'v@x.test'), ('${TEAM}', '${X}', 'member', 'x@x.test');
      insert into public.shared_projects (id, team_id, name, repo_owner, repo_name, created_by) values ('${S}', '${TEAM}', 'Padel', 'acme', 'padel', '${A}');
      insert into public.project_workspaces (project_id, kind, endpoint, status, created_by) values ('${S}', 'remote', 'https://workspace.test', 'ready', '${A}');`);
    // B works in the project, and is the first to deploy it; worker w1 runs it.
    for (const [u, k] of [[B, "b"], [X, "x"]] as const) {
      await asUser(u, `select public.publish_shared_tasks('${S}', '[{"key":"${k}-task","title":"T"}]'::jsonb)`);
      await asUser(u, `select public.claim_shared_task('${S}', '${k}-task', 'run-${k}')`);
      await asUser(u, `select public.acquire_reservation('${S}', 'run-${k}', 'work', null, array['src/${k}.ts'])`);
      await asUser(u, `select public.save_member_tree('${S}', '{"nodes":[],"edges":[]}'::jsonb, 0)`);
    }
    await asUser(B, `select public.hosting_secret_set('${HOSTED}', 'API_KEY', 'value-1234', '${S}')`);
    await asUser(B, `select public.hosting_request_shared('${S}', '${HOSTED}', 'deploy')`);
    const r = JSON.parse(await asService("select public.hosting_claim('w1', 60)::text")) as { id: string };
    await asService(`select public.hosting_finish('${r.id}', 'w1', 'done', 'ok')`);
    await asService(`select public.hosting_report('${B}', '${HOSTED}', '{"state":"running"}'::jsonb, 'https://x.example.test/')`);
    await asUser(B, `select public.hosting_create_link('${HOSTED}', 60, ${LINK})`);
    await asUser(B, `select public.issue_workspace_ticket('${S}')`);
  });

  describe("leaving", () => {
    it("ends what is the member's own: access, reservations, claims, agent tree and tickets", async () => {
      expect(await leave(B)).toBe("1");
      expect(await asUser(B, "select count(*) from public.shared_projects")).toBe("0");
      expect(await one(`select string_agg(reserved_by || ':' || status, ',' order by status) from public.task_reservations where project_id = '${S}'`)).toBe(`${X}:active,${B}:released`);
      expect(await one(`select string_agg(key || ':' || status, ',' order by key) from public.shared_tasks where project_id = '${S}'`)).toBe("b-task:open,x-task:claimed");
      expect(await one(`select string_agg(user_id::text, ',') from public.member_trees where project_id = '${S}'`)).toBe(X);
      expect(await one("select count(*) from public.workspace_tickets")).toBe("0");
      // The task is free for someone else at once.
      expect(JSON.parse(await asUser(A, `select public.claim_shared_task('${S}', 'b-task', 'run-a')::text`))).toMatchObject({ status: "claimed" });
    });

    it("leaves the project, its hosting, secrets, history and everyone else's work as they were", async () => {
      await leave(B);
      expect(await one(`select count(*) from public.shared_projects where id = '${S}'`)).toBe("1");
      expect(await one("select count(*) from public.hosted_projects")).toBe("1");
      expect(await one("select status ->> 'state' from public.hosting_status")).toBe("running");
      expect(await one("select count(*) from public.hosting_requests where status = 'done'")).toBe("1");
      expect(await one("select secret from vault.secrets")).toBe("value-1234");
      expect(await one("select count(*) from private.hosting_purges")).toBe("0");
      // The others still see it, open it and control it, though the one who made it first is gone.
      expect(await asUser(X, "select status ->> 'state' from public.hosting_status")).toBe("running");
      expect(await check(X)).toBe(true);
      expect(await asUser(A, `select public.hosting_request_shared('${S}', '${HOSTED}', 'restart')`)).toMatch(/^[0-9a-f-]{36}$/);
    });

    it("shuts the first owner of the hosting out of it: no opening, reading, commanding, sharing or changing secrets", async () => {
      expect(await check(B)).toBe(true);
      expect(await check(null, LINK)).toBe(true);
      const epoch = Number(await one("select epoch from public.hosted_projects"));
      await leave(B);
      expect(await check(B)).toBe(false);
      expect(await check(null, LINK)).toBe(false);
      // The gateway looks at open connections again when this changes.
      expect(Number(await one("select epoch from public.hosted_projects"))).toBeGreaterThan(epoch);
      for (const t of ["hosted_projects", "hosting_links", "hosting_audit", "hosting_requests", "hosting_status", "hosting_logs"]) expect(await asUser(B, `select count(*) from (select owner_id from public.${t}) x`), t).toBe("0");
      for (const call of [`hosting_request('${HOSTED}', 'stop')`, `hosting_set_access('${HOSTED}', 'public')`, `hosting_create_link('${HOSTED}', 60, '\\x${"ef".repeat(32)}'::bytea)`, `hosting_secret_set('${HOSTED}', 'API_KEY', 'changed-1')`, `hosting_secret_delete('${HOSTED}', 'API_KEY')`, `hosting_revoke_all('${HOSTED}')`]) {
        expect(await fails(asUser(B, `select public.${call}`)), call).toMatch(/hosting_not_a_member/);
      }
      expect(await one("select access from public.hosted_projects")).toBe("shared");
      expect(await one("select secret from vault.secrets")).toBe("value-1234");
    });

    it("stops the same person from commanding the hosting when they are made a viewer, who may still open it", async () => {
      await asUser(A, `select public.set_member_role('${TEAM}', '${B}', 'viewer')`);
      expect(await check(B)).toBe(true);
      expect(await fails(asUser(B, `select public.hosting_request('${HOSTED}', 'stop')`))).toMatch(/hosting_not_a_member/);
    });

    it("is open to a viewer too, and closed to the owner; nobody removes someone else but the owner", async () => {
      expect(await leave(V)).toBe("1");
      expect(await leave(A)).toBe("0");
      expect(await leave(X, B)).toBe("0");
      expect(await leave(B, A)).toBe("0");
      expect(await leave(A, B)).toBe("1");
      expect(await owner()).toBe(`${A}:${A}`);
    });

    it("withdraws what they asked of the hosting and nobody had started, not what is running", async () => {
      await asUser(B, `select public.hosting_request_shared('${S}', '${HOSTED}', 'restart')`);
      await leave(B);
      expect(await one("select status from public.hosting_requests where action = 'restart'")).toBe("failed");
      await asUser(X, `select public.hosting_request_shared('${S}', '${HOSTED}', 'deploy')`);
      await asService("select public.hosting_claim('w1', 60)");
      await leave(X);
      expect(await one("select count(*) from public.hosting_requests where status = 'running'")).toBe("1");
    });
  });

  describe("handing over", () => {
    it("moves ownership only when the editor it was offered to accepts, both at once", async () => {
      await offer(A, B);
      expect(await owner()).toBe(`${A}:${A}`);
      expect(await asUser(B, "select direction || ':' || team_name || ':' || username from public.list_ownership_offers()")).toBe("incoming:Team:edwin");
      expect(await asUser(A, "select direction || ':' || username from public.list_ownership_offers()")).toBe("outgoing:seastick");
      expect(await asUser(X, "select count(*) from public.list_ownership_offers()")).toBe("0");
      expect(await respond(B)).toBe("accepted");
      expect(await owner()).toBe(`${B}:${B}`);
      expect(await one(`select role from public.team_members where team_id = '${TEAM}' and user_id = '${A}'`)).toBe("member");
      // Now A may leave, and can no longer hand it to anyone.
      expect(await fails(offer(A, X))).toMatch(/not_team_owner/);
      expect(await leave(A)).toBe("1");
    });

    it("can be declined and taken back, and nobody else can answer it", async () => {
      await offer(A, B);
      for (const u of [A, V, X]) expect(await fails(respond(u)), u).toMatch(/offer_not_found/);
      expect(await respond(B, false)).toBe("declined");
      expect(await fails(respond(B))).toMatch(/offer_not_found/);
      await offer(A, B);
      expect(await asUser(X, `select public.cancel_team_ownership_offer('${TEAM}')`)).toBe("f");
      expect(await asUser(A, `select public.cancel_team_ownership_offer('${TEAM}')`)).toBe("t");
      expect(await fails(respond(B))).toMatch(/offer_not_found/);
      // A new offer takes the place of the old.
      await offer(A, B);
      await offer(A, X);
      expect(await fails(respond(B))).toMatch(/offer_not_found/);
      expect(await owner()).toBe(`${A}:${A}`);
    });

    it("is for an editor of the team, and ends when they stop being one or it runs out", async () => {
      expect(await fails(offer(A, V))).toMatch(/not_an_editor/);
      expect(await fails(offer(A, A))).toMatch(/invalid_new_owner/);
      expect(await fails(offer(B, X))).toMatch(/not_team_owner/);
      await offer(A, B);
      await asUser(A, `select public.set_member_role('${TEAM}', '${B}', 'viewer')`);
      expect(await fails(respond(B))).toMatch(/offer_not_found/);
      await offer(A, X);
      await leave(X);
      expect(await one("select count(*) from private.team_ownership_offers")).toBe("0");
      await asUser(A, `select public.set_member_role('${TEAM}', '${B}', 'member')`);
      await offer(A, B);
      await db.psql("update private.team_ownership_offers set expires_at = now() - interval '1 second'");
      expect(await fails(respond(B))).toMatch(/offer_expired/);
      expect(await owner()).toBe(`${A}:${A}`);
    });

    it("cannot be forced on someone with the function apps used before", async () => {
      expect(await fails(asUser(A, `select public.transfer_team_ownership('${TEAM}', '${B}')`))).toMatch(/permission denied/);
      for (const role of ["anon", "authenticated"]) expect(await fails(db.psql(`begin; set local role ${role}; select * from private.team_ownership_offers; commit;`)), role).toMatch(/permission denied/);
    });
  });

  it("can be taken back, both migrations in reverse order, and put on again", async () => {
    const sql = (f: string) => fs.readFileSync(path.resolve("supabase", f), "utf8");
    const names = ["20261223100000_project_leave_and_transfer.sql", "20261223110000_project_deletion.sql"];
    await db.psql(sql("deploy/rollback-20261224100000_hosting_testers.sql"));
    await db.psql(sql(`deploy/rollback-${names[1]}`));
    await db.psql(sql(`deploy/rollback-${names[0]}`));
    expect(await asUser(A, `with d as (delete from public.shared_projects where id = '${S}' returning 1) select count(*) from d`)).toBe("1");
    expect(await one(`select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where p.proname ~ '(project_deletion|hosting_purge|ownership_offer|hosting_owner_active|member_left)'`)).toBe("0");
    for (const f of [...names, "20261224100000_hosting_testers.sql"]) await db.psql(sql(`migrations/${f}`));
    expect(await fails(asUser(A, `delete from public.teams where id = '${TEAM}'`))).toMatch(/permission denied/);
  });
});
