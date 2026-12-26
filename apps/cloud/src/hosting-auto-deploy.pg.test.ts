// The hosted app follows its files (supabase/migrations/20261224120000_hosting_auto_deploy.sql), against a real PostgreSQL with
// every migration.
//   PG_BIN=/usr/lib/postgresql/16/bin PG_PORT=55433 npx vitest run apps/cloud/src/hosting-auto-deploy.pg.test.ts
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

type Psql = (sql: string) => Promise<string>;
interface Harness {
  createDatabase(db: string): Promise<{ psql: Psql; drop: () => Promise<string> }>;
  USERS: Record<"a" | "b" | "v" | "x", string>;
  PROJECTS: Record<"p1", string>;
}

const enabled = Boolean(process.env.PG_BIN);
let h: Harness;
let db: Awaited<ReturnType<Harness["createDatabase"]>>;
let A: string;
let B: string;
let SHARED: string;

const lines = (out: string) => out.split(/\r?\n/).filter(Boolean);
const one = async (sql: string) => lines(await db.psql(sql)).pop() ?? "";
const auto = async (quiet = 20) => Number(lines(await db.psql(`begin; set local role service_role; select public.hosting_auto_deploy('w1', ${quiet}); commit;`)).pop());
const queued = () => one("select coalesce(string_agg(action || ':' || coalesce(requested_by::text, '-') || ':' || coalesce(manual->>'root', '-'), ','), '') from public.hosting_requests where status = 'queued'");
// The files moved to version `seq`, `ago` seconds ago.
const edit = (seq: number, ago: number) => db.psql(`
  insert into public.workspace_heads (project_id, seq) values ('${SHARED}', ${seq}) on conflict (project_id) do update set seq = excluded.seq;
  insert into public.workspace_events (project_id, seq, op_id, kind, path, sha256, size, created_at)
  values ('${SHARED}', ${seq}, gen_random_uuid(), 'file.put', 'index.html', repeat('a', 64), 1, now() - interval '${ago} seconds')`);
const running = (built: number) => db.psql(`insert into public.hosting_status (owner_id, project_id, status) values ('${A}', 'padel', '{"state":"running","workspaceVersion":${built}}')
  on conflict (owner_id, project_id) do update set status = excluded.status`);
const command = (action: string, ago: number, by = B) => db.psql(`insert into public.hosting_requests (owner_id, project_id, action, manual, requested_by, status, created_at)
  values ('${A}', 'padel', '${action}', '{"root":"web"}', '${by}', 'done', now() - interval '${ago} seconds')`);

describe.skipIf(!enabled)("a hosted app follows its files, in PostgreSQL", () => {
  beforeAll(async () => {
    h = (await import(pathToFileURL(path.resolve("supabase/tests/local/pg-harness.mjs")).href)) as Harness;
    db = await h.createDatabase("orqestra_hosting_auto_test");
    ({ a: A, b: B } = h.USERS);
    SHARED = h.PROJECTS.p1;
    await db.psql(`insert into public.project_workspaces (project_id, kind, status, created_by) values ('${SHARED}', 'managed', 'ready', '${A}')
      on conflict (project_id) do update set kind = 'managed', endpoint = null, status = 'ready'`);
  }, 120_000);
  afterAll(async () => {
    await db?.drop();
  });
  beforeEach(async () => {
    await db.psql("delete from public.hosted_projects; delete from public.hosting_requests; delete from public.hosting_status; delete from public.workspace_events; delete from public.workspace_heads");
    await db.psql("update private.hosting_settings set enabled = true, auto_deploy = true");
    await db.psql(`insert into public.hosted_projects (owner_id, project_id, access, shared_project_id) values ('${A}', 'padel', 'shared', '${SHARED}')`);
  });

  it("queues one deploy, as the last deploy was made, once changed files are still", async () => {
    await command("deploy", 300);
    await running(3);
    await edit(4, 5);
    expect(await auto()).toBe(0);
    await db.psql("update public.workspace_events set created_at = now() - interval '30 seconds'");
    expect(await auto()).toBe(1);
    expect(await queued()).toBe(`deploy:${B}:web`);
    expect(await auto()).toBe(0);
  });

  it("does nothing when the running version already has the files, or the app is not running", async () => {
    await command("deploy", 300);
    await edit(4, 60);
    await running(4);
    expect(await auto()).toBe(0);
    await db.psql(`update public.hosting_status set status = '{"state":"stopped","workspaceVersion":3}'`);
    expect(await auto()).toBe(0);
  });

  it("does not undo a rollback or retry a failed build until a file changes again", async () => {
    await running(3);
    await edit(4, 120);
    await command("deploy", 200);
    await command("rollback", 60);
    expect(await auto()).toBe(0);
    await edit(5, 30);
    expect(await auto()).toBe(1);
  });

  it("deploys in nobody's name who may no longer edit, and not at all when switched off", async () => {
    await running(3);
    await command("deploy", 300);
    await edit(4, 60);
    await db.psql("update private.hosting_settings set auto_deploy = false");
    expect(await auto()).toBe(0);
    await db.psql("update private.hosting_settings set auto_deploy = true");
    await db.psql(`update public.hosting_requests set requested_by = '${h.USERS.x}'`);
    expect(await auto()).toBe(0);
  });

  it("is nobody's to call but the worker's, and can be taken back", async () => {
    await expect(db.psql(`begin; set local role authenticated; select public.hosting_auto_deploy('w1'); commit;`)).rejects.toThrow(/permission denied/);
    await db.psql(fs.readFileSync(path.resolve("supabase/deploy/rollback-20261224120000_hosting_auto_deploy.sql"), "utf8"));
    await expect(auto()).rejects.toThrow(/does not exist/);
    await db.psql(fs.readFileSync(path.resolve("supabase/migrations/20261224120000_hosting_auto_deploy.sql"), "utf8"));
    expect(await auto()).toBe(0);
  });
});
