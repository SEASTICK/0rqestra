// Who may read and write what a shared project is (20261225100000_project_configs), against a real PostgreSQL.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

type Db = { psql(sql: string): Promise<string>; drop(): Promise<void> };
type Harness = { createDatabase(name: string): Promise<Db>; USERS: { a: string; v: string; x: string }; PROJECTS: { p1: string } };

describe.runIf(process.env.PG_BIN)("project configs", () => {
  let db: Db;
  let OWNER: string, VIEWER: string, STRANGER: string, PROJECT: string;
  const as = (user: string, sql: string) => db.psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${user}', true); ${sql}; commit;`);
  beforeAll(async () => {
    const h = (await import(pathToFileURL(path.resolve("supabase/tests/local/pg-harness.mjs")).href)) as Harness;
    db = await h.createDatabase("orqestra_project_configs_test");
    ({ a: OWNER, v: VIEWER, x: STRANGER } = h.USERS);
    PROJECT = h.PROJECTS.p1;
  }, 120_000);
  afterAll(async () => db?.drop());

  it("lets members read it, only those who may change the project write it, and nobody outside see it", async () => {
    await as(OWNER, `insert into public.project_configs (project_id, config) values ('${PROJECT}', '{"type":"website"}')`);
    expect(await as(VIEWER, "select config->>'type' from public.project_configs")).toContain("website");
    await expect(as(VIEWER, `update public.project_configs set config = '{"type":"saas"}'`)).rejects.toThrow(/view this project but not change it/);
    await expect(as(STRANGER, `insert into public.project_configs (project_id, config) values ('${PROJECT}', '{}') on conflict (project_id) do update set config = '{}'`)).rejects.toThrow(/row-level security/);
    expect(await as(STRANGER, "select count(*) from public.project_configs")).toMatch(/\b0\b/);
    expect(await as(OWNER, "select config->>'type' from public.project_configs")).toContain("website");
    await expect(db.psql("begin; set local role anon; select * from public.project_configs; commit;")).rejects.toThrow(/permission denied/);
    const rollback = fs.readFileSync(path.resolve("supabase/deploy/rollback-20261225100000_project_configs.sql"), "utf8");
    await db.psql(rollback);
    expect(await db.psql("select to_regclass('public.project_configs') is null")).toMatch(/t/);
  });
});
