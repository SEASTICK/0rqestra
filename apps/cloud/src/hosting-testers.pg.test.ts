// Testers of a hosted project (supabase/migrations/20261224100000_hosting_testers.sql) against a real PostgreSQL with
// every migration: a friend the owner adds may open the project and nothing else, and removal ends it at once.
//   PG_BIN=/usr/lib/postgresql/16/bin PG_PORT=55433 npx vitest run apps/cloud/src/hosting-testers.pg.test.ts
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

type Psql = (sql: string) => Promise<string>;
interface Harness {
  createDatabase(db: string): Promise<{ psql: Psql; drop: () => Promise<string> }>;
  USERS: Record<"a" | "b" | "v" | "x", string>;
  PROJECTS: Record<"p1", string>;
  readOnlyWriters(psql: Psql): Promise<string[]>;
}

const enabled = Boolean(process.env.PG_BIN);
let h: Harness;
let db: Awaited<ReturnType<Harness["createDatabase"]>>;
let A: string;
let B: string;
// The tester: the harness's outsider, in no team with A.
let X: string;
let SHARED: string;

const lines = (out: string) => out.split(/\r?\n/).filter(Boolean);
const asUser = async (user: string, sql: string) =>
  lines(await db.psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${user}', true); ${sql}; commit;`)).slice(1).join("\n");
const fails = async (p: Promise<unknown>) => {
  try {
    await p;
    return "no error";
  } catch (e) {
    return String((e as Error).message);
  }
};
const check = async (user: string) =>
  JSON.parse(lines(await db.psql(`begin; set local role service_role; select public.hosting_check('${A}', 'padel', '${user}', null)::text; commit;`)).pop()!) as { allow: boolean; epoch: number; reason: string };
const friends = () => db.psql(`insert into public.friendships (requester_id, addressee_id, status) values ('${A}', '${X}', 'accepted')`);
const add = (by = A, who = X) => asUser(by, `select public.hosting_add_tester('padel', '${who}', 'Padel')`);
const remove = (by: string) => asUser(by, `select public.hosting_remove_tester('${A}', 'padel', '${X}')`);

describe.skipIf(!enabled)("testers of a hosted project, in PostgreSQL", () => {
  beforeAll(async () => {
    h = (await import(pathToFileURL(path.resolve("supabase/tests/local/pg-harness.mjs")).href)) as Harness;
    db = await h.createDatabase("orqestra_hosting_testers_test");
    ({ a: A, b: B, x: X } = h.USERS);
    SHARED = h.PROJECTS.p1;
  }, 120_000);
  afterAll(async () => {
    await db?.drop();
  });
  beforeEach(async () => {
    await db.psql("delete from public.hosted_projects; delete from public.friendships; delete from public.hosting_audit");
    await asUser(A, `select public.hosting_set_access('padel', 'shared', '${SHARED}')`);
    await db.psql("update private.hosting_settings set testers = true");
  });

  it("is off until it is turned on, and turning it off shuts out every tester at once", async () => {
    await friends();
    await db.psql("update private.hosting_settings set testers = default");
    expect(lines(await db.psql("select testers from private.hosting_settings")).pop()).toBe("f");
    expect(await fails(add())).toMatch(/hosting_testers_off/);
    await db.psql("update private.hosting_settings set testers = true");
    await add();
    expect(await check(X)).toMatchObject({ allow: true, reason: "tester" });
    await db.psql("update private.hosting_settings set testers = false");
    expect(await check(X)).toMatchObject({ allow: false, reason: "denied" });
    expect(await asUser(X, "select count(*) from public.hosting_testing()")).toBe("0");
  });

  it("lets a friend the owner added open the project, and only the owner can add one", async () => {
    expect(await fails(add())).toMatch(/hosting_not_a_friend/);
    await friends();
    expect(await check(X)).toMatchObject({ allow: false, reason: "denied" });
    expect(await fails(add(B))).toMatch(/unknown_hosted_project/);
    await add();
    expect(await check(X)).toMatchObject({ allow: true, reason: "tester" });
    expect(await asUser(X, "select name || ' by ' || owner_name from public.hosting_testing()")).toBe("Padel by edwin");
    // Adding does not make them a member of anything.
    expect(await check(B)).toMatchObject({ reason: "member" });
  });

  it("gives a tester no files, chats, logs, secrets or controls", async () => {
    await friends();
    await add();
    for (const table of ["shared_projects", "team_messages", "project_workspaces", "workspace_files", "workspace_events", "task_registry", "hosted_projects", "hosting_status", "hosting_logs", "hosting_requests", "hosting_links", "hosting_audit", "hosting_testers"]) {
      // Some tables give no one a direct read at all; refused is as good as empty.
      const seen = await asUser(X, `select count(*) from public.${table}`).catch((e: Error) => (/permission denied/.test(e.message) ? "0" : e.message));
      expect(`${table}: ${seen}`).toBe(`${table}: 0`);
    }
    // The harness's outsider owns a team of their own; of the owner's team they see nothing.
    expect(await asUser(X, `select count(*) from public.team_members where user_id in ('${A}', '${B}')`)).toBe("0");
    expect(await fails(asUser(X, `select public.hosting_request_shared('${SHARED}', 'padel', 'stop')`))).not.toBe("no error");
    expect(await fails(add(X, B))).toMatch(/unknown_hosted_project/);
    // A project name is the owner's own: setting access on the same name makes the tester's own row, not a change to the owner's.
    await asUser(X, "select public.hosting_set_access('padel', 'public')");
    expect(lines(await db.psql(`select access from public.hosted_projects where owner_id = '${A}' and project_id = 'padel'`)).pop()).toBe("shared");
    expect(await check(X)).toMatchObject({ reason: "tester" });
    expect(await fails(asUser(X, `insert into public.hosting_testers (owner_id, project_id, user_id, name) values ('${A}', 'padel', '${B}', 'x')`))).toMatch(/permission denied/);
  });

  it("ends at once when the owner removes them, when they leave, or when the friendship ends", async () => {
    await friends();
    await add();
    const before = (await check(X)).epoch;
    expect(await remove(B)).toBe("f");
    expect(await remove(A)).toBe("t");
    expect(await check(X)).toMatchObject({ allow: false, epoch: before + 1 });
    await add();
    expect(await remove(X)).toBe("t");
    expect(await check(X)).toMatchObject({ allow: false });
    await add();
    await db.psql("delete from public.friendships");
    expect(await check(X)).toMatchObject({ allow: false });
    expect(await asUser(X, "select count(*) from public.hosting_testing()")).toBe("0");
  });

  it("goes away with the hosting, and no function writes while the API would run it read only", async () => {
    await friends();
    await add();
    await db.psql("delete from public.hosted_projects");
    expect(lines(await db.psql("select count(*) from public.hosting_testers")).pop()).toBe("0");
    expect(await h.readOnlyWriters(db.psql)).toEqual([]);
  });

  it("can be taken back", async () => {
    await friends();
    await add();
    await db.psql(fs.readFileSync(path.resolve("supabase/deploy/rollback-20261224100000_hosting_testers.sql"), "utf8"));
    expect(await check(X)).toMatchObject({ allow: false, reason: "denied" });
    expect(lines(await db.psql("select to_regclass('public.hosting_testers') is null")).pop()).toBe("t");
  });
});
