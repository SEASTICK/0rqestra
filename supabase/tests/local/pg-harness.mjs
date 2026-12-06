// A real PostgreSQL with every migration applied, for the Live Sync phase 3 tests (local only: CI has no
// PostgreSQL). Set PG_BIN to the folder with psql (e.g. C:\Program Files\PostgreSQL\18\bin) and PG_PORT.
// The server must trust local connections for the user postgres.

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../../..");

export const pgConfigured = () => Boolean(process.env.PG_BIN);

export function psqlRunner(db) {
  const bin = process.env.PG_BIN ? path.join(process.env.PG_BIN, process.platform === "win32" ? "psql.exe" : "psql") : "psql";
  const port = process.env.PG_PORT ?? "5432";
  return (sql, database = db) =>
    new Promise((resolve, reject) => {
      const p = spawn(bin, ["-h", process.env.PG_HOST ?? "localhost", "-p", port, "-U", "postgres", "-d", database, "-v", "ON_ERROR_STOP=1", "-q", "-At", "-f", "-"], { stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      let err = "";
      p.stdout.on("data", (d) => (out += d));
      p.stderr.on("data", (d) => (err += d));
      p.on("close", (code) => (code === 0 ? resolve(out.trim()) : reject(new Error(err.trim() || `psql exited ${code}`))));
      p.stdin.end(sql);
    });
}

export const USERS = {
  a: "00000000-0000-4000-8000-00000000000a", // project owner ("edwin")
  b: "00000000-0000-4000-8000-00000000000b", // editor ("seastick")
  v: "00000000-0000-4000-8000-00000000000c", // viewer
  x: "00000000-0000-4000-8000-00000000000d", // outsider, owner of another team
};
export const PROJECTS = { p1: "10000000-0000-4000-8000-000000000001", p2: "10000000-0000-4000-8000-000000000002" };
const TEAMS = { t1: "20000000-0000-4000-8000-000000000001", t2: "20000000-0000-4000-8000-000000000002" };

// Creates the database, the Supabase stand-in, every migration in order, and two teams.
export async function createDatabase(db, beforeMigration) {
  const psql = psqlRunner(db);
  await psql(`drop database if exists ${db}`, "postgres");
  await psql(`create database ${db}`, "postgres");
  await psql(fs.readFileSync(path.join(here, "stub.sql"), "utf8"));
  const files = fs.readdirSync(path.join(root, "supabase/migrations")).filter((f) => f.endsWith(".sql")).sort();
  for (const f of files) {
    await beforeMigration?.(f, psql);
    await psql(fs.readFileSync(path.join(root, "supabase/migrations", f), "utf8"));
  }
  const U = USERS;
  await psql(`
    insert into auth.users (id, email) values ('${U.a}', 'edwin@example.test'), ('${U.b}', 'seastick@example.test'), ('${U.v}', 'viewer@example.test'), ('${U.x}', 'outsider@example.test');
    insert into public.profiles (user_id, username) values ('${U.a}', 'edwin'), ('${U.b}', 'seastick'), ('${U.v}', 'viewer'), ('${U.x}', 'outsider');
    insert into public.teams (id, name, owner_id) values ('${TEAMS.t1}', 'Team', '${U.a}'), ('${TEAMS.t2}', 'Other team', '${U.x}');
    insert into public.team_members (team_id, user_id, role, email) values
      ('${TEAMS.t1}', '${U.a}', 'owner', 'edwin@example.test'), ('${TEAMS.t1}', '${U.b}', 'member', 'seastick@example.test'),
      ('${TEAMS.t1}', '${U.v}', 'viewer', 'viewer@example.test'), ('${TEAMS.t2}', '${U.x}', 'owner', 'outsider@example.test');
    insert into public.shared_projects (id, team_id, name, repo_owner, repo_name, created_by) values
      ('${PROJECTS.p1}', '${TEAMS.t1}', 'Shared app', 'acme', 'app', '${U.a}'), ('${PROJECTS.p2}', '${TEAMS.t1}', 'Second project', 'acme', 'site', '${U.a}');
  `);
  return { psql, migrations: files.length, drop: () => psql(`drop database if exists ${db}`, "postgres") };
}

const literal = (v) => {
  if (v === null || v === undefined) return "null";
  if (typeof v === "number") return String(v);
  if (typeof v === "boolean") return v ? "true" : "false";
  if (Array.isArray(v) && v.every((x) => typeof x === "string")) return `array[${v.map((x) => `'${x.replace(/'/g, "''")}'`).join(",")}]::text[]`;
  if (typeof v === "object") return `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`;
  return `'${String(v).replace(/'/g, "''")}'`;
};

// The app's rpc(fn, args) for one signed-in user, as PostgREST would run it: role authenticated, the
// user's id as auth.uid(), one transaction per call. Errors come back as the database message.
export function rpcAs(psql, user) {
  return async (fn, args) => {
    if (!/^[a-z_]+$/.test(fn)) throw new Error("bad function");
    const named = Object.entries(args).map(([k, v]) => `${k} => ${literal(v)}`).join(", ");
    const out = await psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${user}', true); select (public.${fn}(${named}))::text; commit;`);
    return JSON.parse(out.split(/\r?\n/).filter(Boolean).pop());
  };
}
