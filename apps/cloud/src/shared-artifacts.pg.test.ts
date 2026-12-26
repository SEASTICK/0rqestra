// Shared app nodes and members' control of hosting (supabase/migrations/20261221130000_shared_artifacts.sql) against a real PostgreSQL with
// every migration: one node per app however many members see it, removal and revival, who may change what, one command at a time for a
// hosted project, and what is announced to the project's members.
//   PG_BIN=/usr/lib/postgresql/16/bin PG_PORT=55433 npx vitest run apps/cloud/src/shared-artifacts.pg.test.ts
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
let db: Awaited<ReturnType<Harness["createDatabase"]>>;
let A: string;
let B: string;
let V: string;
let X: string;
const TEAM = "30000000-0000-4000-8000-000000000001";
const S = "30000000-0000-4000-8000-000000000002";
const KEY = "0123456789abcdef";
const KEY2 = "fedcba9876543210";
const HOSTED = `${S}-${KEY}`;

const lastLine = (out: string) => out.split(/\r?\n/).filter(Boolean).pop() ?? "null";
const q = (v: unknown): string => (v === null || v === undefined ? "null" : typeof v === "boolean" || typeof v === "number" ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
const asUser = async (user: string, sql: string) => lastLine(await db.psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${user}', true); ${sql}; commit;`));
const json = async (user: string, sql: string) => JSON.parse(await asUser(user, `select (${sql})::text`)) as Record<string, unknown>;
const fails = async (p: Promise<unknown>) => {
  try {
    await p;
    return "no error";
  } catch (e) {
    return String((e as Error).message);
  }
};
const upsert = (user: string, key = KEY, over: Partial<Record<"kind" | "name" | "icon" | "entry" | "appKind" | "mode", unknown>> = {}) =>
  json(user, `public.artifact_upsert('${S}', ${q(key)}, ${q(over.kind ?? "app")}, ${q(over.name ?? "Padel")}, ${q(over.icon === undefined ? "gamepad" : over.icon)}, ${q(over.entry ?? "games/padel/index.html")}, ${q(over.appKind === undefined ? "web" : over.appKind)}, ${q(over.mode ?? "create")})`);
const sent = async (event: string) => Number(lastLine(await db.psql(`select count(*) from realtime.sent where event = '${event}' and topic = 'teams:${S}:briefs'`)));
const ask = (user: string, action = "deploy", project = HOSTED) => asUser(user, `select public.hosting_request_shared('${S}', ${q(project)}, ${q(action)})`);

describe.skipIf(!enabled)("shared app nodes and members' control of hosting, in PostgreSQL", () => {
  beforeAll(async () => {
    const h = (await import(pathToFileURL(path.resolve("supabase/tests/local/pg-harness.mjs")).href)) as Harness;
    db = await h.createDatabase("orqestra_shared_artifacts_test");
    ({ a: A, b: B, v: V, x: X } = h.USERS);
  }, 180_000);
  afterAll(async () => {
    await db?.drop();
  });
  beforeEach(async () => {
    await db.psql(`delete from public.hosting_requests; delete from public.hosting_status; delete from public.hosting_audit; delete from public.hosted_projects; delete from public.project_artifacts;
      delete from public.shared_projects; delete from public.teams; delete from realtime.sent; delete from private.traffic_counts;
      update private.hosting_settings set enabled = true, max_pending = 5;
      insert into public.teams (id, name, owner_id) values ('${TEAM}', 'Team', '${A}');
      insert into public.team_members (team_id, user_id, role, email) values ('${TEAM}', '${A}', 'owner', 'a@x.test'), ('${TEAM}', '${B}', 'member', 'b@x.test'), ('${TEAM}', '${V}', 'viewer', 'v@x.test');
      insert into public.shared_projects (id, team_id, name, repo_owner, repo_name, created_by) values ('${S}', '${TEAM}', 'Padel', 'acme', 'padel', '${A}');`);
  });

  it("makes one node for an app however many members see it, and a later scan never changes what is there", async () => {
    const a = await upsert(A);
    const b = await upsert(B, KEY, { name: "padel game (B's title)", icon: "star", appKind: "api" });
    expect(a).toMatchObject({ created: true, version: 1, changed: true });
    expect(b).toMatchObject({ created: false, changed: false, id: a.id, version: 1 });
    expect(await asUser(A, "select count(*) from public.project_artifacts")).toBe("1");
    expect(await asUser(B, "select name from public.project_artifacts")).toBe("Padel");
    expect(await sent("artifact_changed")).toBe(1);
    // Two members creating it at the same moment still make one.
    await Promise.all([upsert(A, KEY2), upsert(B, KEY2)]);
    expect(await asUser(A, "select count(*) from public.project_artifacts")).toBe("2");
  });

  it("changes a node only when asked to, with a new version, and says nothing when nothing changed", async () => {
    await upsert(A);
    expect(await upsert(B, KEY, { mode: "update", name: "Padel Pro", icon: "trophy" })).toMatchObject({ changed: true, version: 2 });
    expect(await sent("artifact_changed")).toBe(2);
    expect(await upsert(A, KEY, { mode: "update", name: "Padel Pro", icon: "trophy" })).toMatchObject({ changed: false, version: 2 });
    expect(await sent("artifact_changed")).toBe(2);
    expect(await asUser(A, "select name || '/' || icon || '/' || updated_by from public.project_artifacts")).toBe(`Padel Pro/trophy/${B}`);
    // Updating something that does not exist makes nothing, and says nothing.
    expect(await upsert(A, KEY2, { mode: "update" })).toMatchObject({ id: null, changed: false });
    expect(await asUser(A, "select count(*) from public.project_artifacts")).toBe("1");
    expect(await sent("artifact_changed")).toBe(2);
  });

  it("removes a node for everyone, does not let a member's own scan bring it back, and brings it back when someone asks", async () => {
    await upsert(A);
    expect(await asUser(B, `select public.artifact_remove('${S}', '${KEY}')`)).toBe("t");
    expect(await asUser(A, `select (deleted_at is not null)::text || ':' || version from public.project_artifacts`)).toBe("true:2");
    expect(await asUser(B, `select public.artifact_remove('${S}', '${KEY}')`)).toBe("f");
    expect(await upsert(A)).toMatchObject({ created: false, changed: false, deleted: true });
    expect(await upsert(A, KEY, { mode: "update", name: "Nope" })).toMatchObject({ changed: false, deleted: true });
    expect(await asUser(A, "select (deleted_at is not null)::text from public.project_artifacts")).toBe("true");
    expect(await upsert(B, KEY, { mode: "revive", name: "Padel again" })).toMatchObject({ changed: true, deleted: false, version: 3 });
    expect(await asUser(A, "select (deleted_at is null)::text || ':' || name from public.project_artifacts")).toBe("true:Padel again");
    expect(await sent("artifact_changed")).toBe(3);
  });

  it("lets editors change nodes, and not a viewer, an outsider or someone not signed in", async () => {
    await upsert(A);
    expect(await fails(upsert(V, KEY2))).toMatch(/view this project but not change it/);
    expect(await fails(upsert(X, KEY2))).toMatch(/not_project_member/);
    expect(await fails(asUser(V, `select public.artifact_remove('${S}', '${KEY}')`))).toMatch(/view this project/);
    expect(await fails(asUser(X, `select public.artifact_remove('${S}', '${KEY}')`))).toMatch(/not_project_member/);
    expect(await fails(db.psql(`begin; set local role authenticated; select public.artifact_remove('${S}', '${KEY}'); commit;`))).toMatch(/not_signed_in/);
    expect(await fails(db.psql(`begin; set local role anon; select public.artifact_remove('${S}', '${KEY}'); commit;`))).toMatch(/permission denied/);
    expect(await asUser(A, "select count(*) from public.project_artifacts where deleted_at is null")).toBe("1");
    // Everyone in the project reads them; an outsider reads none, and nobody writes the table directly.
    expect(await asUser(V, "select count(*) from public.project_artifacts")).toBe("1");
    expect(await asUser(X, "select count(*) from public.project_artifacts")).toBe("0");
    expect(await fails(asUser(A, `update public.project_artifacts set name = 'x'`))).toMatch(/permission denied/);
    expect(await fails(asUser(A, `delete from public.project_artifacts`))).toMatch(/permission denied/);
  });

  it("refuses a node that points outside the project's folder or is not a plain app, page or document", async () => {
    for (const entry of ["/etc/passwd", "../x/index.html", "a/../b", "C:\\Users\\x\\index.html", "a\\b.html", "./x", "a/./b", "", ".", "..", "x".repeat(301), "a//b", "a/b/"]) {
      expect(await fails(upsert(A, KEY, { entry })), entry).toMatch(/check|violates/);
    }
    for (const over of [{ kind: "exe" }, { name: "" }, { name: " " }, { name: "n".repeat(81) }, { icon: "Not An Icon" }, { appKind: "exploit" }] as const) {
      expect(await fails(upsert(A, KEY, over)), JSON.stringify(over)).toMatch(/check|violates/);
    }
    for (const key of ["short", "ZZZZZZZZZZZZZZZZ", "0123456789abcdef0", "../x"]) expect(await fails(upsert(A, key)), key).toMatch(/check|violates/);
    expect(await fails(upsert(A, KEY, { mode: "overwrite" }))).toMatch(/artifact_bad_mode/);
    expect(await asUser(A, "select count(*) from public.project_artifacts")).toBe("0");
    // Spaces and dots inside a name are fine.
    expect(await upsert(A, KEY, { entry: "my games/padel v2.1/index.html" })).toMatchObject({ created: true });
  });

  it("links a node only to hosting that belongs to this project and is shared with its members", async () => {
    await upsert(A);
    const link = (user: string, hosting: string | null) => asUser(user, `select public.artifact_set_hosting('${S}', '${KEY}', ${q(hosting)})`);
    expect(await fails(link(A, HOSTED))).toMatch(/unknown_hosted_project/);
    await ask(B);
    expect(await fails(link(A, `${S}-ffffffffffffffff`))).toMatch(/unknown_hosted_project/);
    expect(await link(A, HOSTED)).toBe("t");
    expect(await asUser(V, `select hosting_project || ':' || (hosting_owner = '${B}')::text from public.project_artifacts`)).toBe(`${HOSTED}:true`);
    expect(await link(A, HOSTED)).toBe("f");
    expect(await fails(link(V, null))).toMatch(/view this project/);
    expect(await link(A, null)).toBe("t");
    expect(await asUser(A, "select (hosting_project is null and hosting_owner is null)::text from public.project_artifacts")).toBe("true");
    // Hosting made privately by someone, with another project id, cannot be linked.
    await db.psql(`insert into public.hosted_projects (owner_id, project_id) values ('${A}', 'private-one')`);
    expect(await fails(link(A, "private-one"))).toMatch(/unknown_hosted_project/);
  });

  it("lets an editor deploy a shared project, and every member see and control it afterwards, one command at a time", async () => {
    const first = await ask(B);
    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    expect(await db.psql(`select owner_id || ':' || access || ':' || shared_project_id from public.hosted_projects where project_id = '${HOSTED}'`)).toMatch(new RegExp(`${B}:shared:${S}`));
    // The same command asked for again while it waits is the same command; another one waits its turn.
    expect(await ask(A)).toBe(first);
    expect(await fails(ask(A, "stop"))).toMatch(/hosting_project_busy/);
    expect(await fails(ask(B, "rollback"))).toMatch(/hosting_project_busy/);
    // Everyone in the project sees the request, with who asked; an outsider sees nothing.
    expect(await asUser(A, "select count(*) from public.hosting_requests")).toBe("1");
    expect(await asUser(V, `select requested_by from public.hosting_requests`)).toBe(B);
    expect(await asUser(X, "select count(*) from public.hosting_requests")).toBe("0");
    // A running request still blocks the next command; a finished one does not.
    await db.psql(`update public.hosting_requests set status = 'running', worker = 'w1', lease_until = now() + interval '1 minute'`);
    expect(await fails(ask(A, "stop"))).toMatch(/hosting_project_busy/);
    await db.psql(`update public.hosting_requests set status = 'done', finished_at = now()`);
    const stop = await ask(A, "stop");
    expect(stop).not.toBe(first);
    expect(await db.psql(`select owner_id from public.hosting_requests where id = '${stop}'`)).toMatch(new RegExp(B));
    expect(await db.psql(`select string_agg(event, ',' order by id) from public.hosting_audit where project_id = '${HOSTED}'`)).toMatch(/shared_request,shared_request/);
  });

  it("refuses the wrong person, the wrong name and the wrong command, and respects the switch", async () => {
    expect(await fails(ask(V))).toMatch(/view this project/);
    expect(await fails(ask(X))).toMatch(/not_project_member/);
    expect(await fails(db.psql(`begin; set local role authenticated; select public.hosting_request_shared('${S}', '${HOSTED}', 'deploy'); commit;`))).toMatch(/not_signed_in/);
    expect(await fails(ask(B, "stop"))).toMatch(/unknown_hosted_project/);
    for (const project of ["padel", `${S}-nothex`, `${S}-0123456789abcde`, `00000000-0000-4000-8000-000000000000-${KEY}`, `${S}-${KEY}x`]) expect(await fails(ask(B, "deploy", project)), project).toMatch(/hosting_bad_project/);
    expect(await fails(ask(B, "format"))).toMatch(/hosting_bad_action/);
    await db.psql("update private.hosting_settings set enabled = false");
    expect(await fails(ask(B))).toMatch(/hosting_off/);
    await db.psql("update private.hosting_settings set enabled = true, max_pending = 1");
    await ask(B);
    await db.psql("update public.hosting_requests set status = 'done'");
    await ask(B, "stop");
    await db.psql(`update public.hosting_requests set status = 'queued' where action = 'stop'`);
    expect(await fails(ask(B, "start", `${S}-${KEY2}`))).toMatch(/hosting_busy|unknown_hosted_project/);
  });

  it("makes one hosting when two members deploy at the same moment", async () => {
    const ids = await Promise.all([ask(A), ask(B)]);
    expect(ids[0]).toBe(ids[1]);
    expect(await db.psql(`select count(*) from public.hosted_projects where project_id = '${HOSTED}'`)).toMatch(/1/);
    expect(await db.psql(`select count(*) from public.hosting_requests`)).toMatch(/1/);
  });

  it("tells the project's members when the hosting changes state, and tells nobody about a private project", async () => {
    await ask(B);
    await db.psql(`select public.hosting_report('${B}', '${HOSTED}', '{"state":"running","version":1}'::jsonb, 'https://x-12345678.sites.test/')`);
    expect(await sent("hosting_changed")).toBe(1);
    expect(await db.psql(`select payload->>'state' from realtime.sent where event = 'hosting_changed'`)).toMatch(/running/);
    await db.psql(`select public.hosting_report('${B}', '${HOSTED}', '{"state":"stopped"}'::jsonb, null)`);
    expect(await sent("hosting_changed")).toBe(2);
    await db.psql(`insert into public.hosted_projects (owner_id, project_id) values ('${A}', 'private-one')`);
    await db.psql(`select public.hosting_report('${A}', 'private-one', '{"state":"running"}'::jsonb, null)`);
    expect(await sent("hosting_changed")).toBe(2);
    // Every member reads the status of a shared hosting, and an outsider does not.
    expect(await asUser(V, "select status->>'state' from public.hosting_status")).toBe("stopped");
    expect(await asUser(X, "select count(*) from public.hosting_status")).toBe("0");
  });

  it("goes through the traffic guard: a burst of changes announces at most 120 a minute for a project", async () => {
    await upsert(A);
    // The guard counts per minute, so earlier tests' announcements are cleared first.
    await db.psql(`delete from private.traffic_counts; delete from realtime.sent; do $$ begin for i in 1..130 loop update public.project_artifacts set name = 'n' || i, version = version + 1; end loop; end $$;`);
    expect(await sent("artifact_changed")).toBe(120);
    await ask(B);
    await db.psql(`delete from private.traffic_counts; delete from realtime.sent; do $$ begin for i in 1..130 loop select public.hosting_report('${B}', '${HOSTED}', jsonb_build_object('state', 's' || i), null); end loop; end $$;`.replace("select public.hosting_report", "perform public.hosting_report"));
    expect(await sent("hosting_changed")).toBe(120);
  });

  it("is not callable by the commercial worker's role, which only runs what was asked", async () => {
    const run = (fn: string) => db.psql(`begin; set local role cloud_worker; select ${fn}; commit;`);
    for (const fn of [`public.artifact_remove('${S}', '${KEY}')`, `public.hosting_request_shared('${S}', '${HOSTED}', 'deploy')`]) expect(await fails(run(fn)), fn).toMatch(/permission denied/);
  });

  it("can be taken out again, and put back, without touching the hosting tables it builds on", async () => {
    await upsert(A);
    await ask(B);
    const sql = (f: string) => fs.readFileSync(path.resolve(f), "utf8");
    // The ticket function of 20261222100000 reads the request table, so it goes first and comes back last.
    // The two of 2026-12-23 change what these made, so they come off before everything else and go on last.
    // The testers of 20261224100000 hang on the hosted projects and on the owner guard: off first, on last.
    await db.psql(sql("supabase/deploy/rollback-20261224100000_hosting_testers.sql"));
    await db.psql(sql("supabase/deploy/rollback-20261223110000_project_deletion.sql"));
    await db.psql(sql("supabase/deploy/rollback-20261223100000_project_leave_and_transfer.sql"));
    await db.psql(sql("supabase/deploy/rollback-20261222100000_hosting_workspace.sql"));
    await db.psql(sql("supabase/deploy/rollback-20261221130000_shared_artifacts.sql"));
    expect(await db.psql("select to_regclass('public.project_artifacts') is null, to_regclass('public.hosting_requests') is not null, to_regclass('public.hosted_projects') is not null")).toMatch(/t\s*\|\s*t\s*\|\s*t/);
    expect(await db.psql("select count(*) from information_schema.columns where table_name = 'hosting_requests' and column_name = 'requested_by'")).toMatch(/0/);
    expect(await db.psql("select count(*) from public.hosting_audit where event = 'shared_request'")).toMatch(/0/);
    await db.psql(sql("supabase/migrations/20261221130000_shared_artifacts.sql"));
    await db.psql(sql("supabase/migrations/20261222100000_hosting_workspace.sql"));
    await db.psql(sql("supabase/migrations/20261223100000_project_leave_and_transfer.sql"));
    await db.psql(sql("supabase/migrations/20261223110000_project_deletion.sql"));
    await db.psql(sql("supabase/migrations/20261224100000_hosting_testers.sql"));
    await db.psql("update private.hosting_settings set enabled = true");
    expect(await upsert(A)).toMatchObject({ created: true });
  });
});
