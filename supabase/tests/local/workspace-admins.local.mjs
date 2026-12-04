// Universal Workspace phase 6 against a real PostgreSQL with every migration applied: only the team owner
// and the editors the owner authorized as workspace admins configure a shared project's workspace; the
// right ends at once when an admin becomes a viewer or loses workspace access; the workspace server learns
// who may configure (check_workspace_ticket). Run:
//   $env:PG_BIN="C:\Program Files\PostgreSQL\18\bin"; $env:PG_PORT="55433"; node supabase/tests/local/workspace-admins.local.mjs
import { createDatabase, pgConfigured, PROJECTS, rpcAs, USERS } from "./pg-harness.mjs";

if (!pgConfigured()) {
  console.log("skipped: set PG_BIN (and PG_PORT) to run against a local PostgreSQL");
  process.exit(0);
}

const db = await createDatabase(`orq_wsadm_${process.pid}`);
const { psql } = db;
let passed = 0;
let failed = 0;
const check = async (name, fn) => {
  try {
    await fn();
    passed++;
    console.log(`  ok   ${name}`);
  } catch (error) {
    failed++;
    console.log(`  FAIL ${name}\n       ${JSON.stringify(String(error?.message ?? error))}`);
  }
};
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};
const refuses = async (fn, code) => {
  try {
    await fn();
  } catch (error) {
    if (!code || String(error.message).includes(code)) return;
    throw new Error(`refused with ${error.message}, expected ${code}`, { cause: error });
  }
  throw new Error(`was allowed, expected ${code}`);
};
const last = (out) => out.split(/\r?\n/).filter(Boolean).pop()?.trim();
const ann = rpcAs(psql, USERS.a);
const bob = rpcAs(psql, USERS.b);
const viewer = rpcAs(psql, USERS.v);
const outsider = rpcAs(psql, USERS.x);
const P = PROJECTS.p1;
const SERVER = "https://ws.example.test";

try {
  await check("only the owner configures at first; editors, viewers and outsiders are refused", async () => {
    await refuses(() => bob("set_project_workspace", { p_project_id: P, p_kind: "managed" }), "not_team_owner");
    await refuses(() => viewer("set_project_workspace", { p_project_id: P, p_kind: "managed" }), "not_team_owner");
    await refuses(() => outsider("set_project_workspace", { p_project_id: P, p_kind: "managed" }), "not_team_owner");
    const row = await ann("set_project_workspace", { p_project_id: P, p_kind: "managed" });
    assert(row.status === "ready", JSON.stringify(row));
  });

  await check("only the owner authorizes admins, and only editors can be admins", async () => {
    await refuses(() => bob("set_workspace_admin", { p_project_id: P, p_user_id: USERS.b, p_allowed: true }), "not_team_owner");
    await refuses(() => ann("set_workspace_admin", { p_project_id: P, p_user_id: USERS.v, p_allowed: true }), "not_an_editor");
    await refuses(() => ann("set_workspace_admin", { p_project_id: P, p_user_id: USERS.x, p_allowed: true }), "not_an_editor");
    assert((await ann("set_workspace_admin", { p_project_id: P, p_user_id: USERS.b, p_allowed: true })) === true, "not granted");
  });

  await check("an admin configures the workspace and reports a remote workspace's status", async () => {
    const row = await bob("set_project_workspace", { p_project_id: P, p_kind: "remote", p_endpoint: SERVER, p_retention_days: 7 });
    assert(row.kind === "remote" && row.status === "provisioning" && row.retention_days === 7, JSON.stringify(row));
    assert((await bob("set_project_workspace_status", { p_project_id: P, p_status: "ready" })) === true, "status refused");
  });

  await check("the workspace server learns who may configure (owner and admin yes, viewer no)", async () => {
    const t = async (who) => (await who("issue_workspace_ticket", { p_project_id: P })).ticket;
    const asAnon = async (ticket) => JSON.parse(last(await psql(`begin; set local role anon; select coalesce((select json_agg(x)::text from public.check_workspace_ticket('${ticket}', '${SERVER}', '${P}') x), '[]'); commit;`)));
    const [a] = await asAnon(await t(ann));
    const [b] = await asAnon(await t(bob));
    const [v] = await asAnon(await t(viewer));
    assert(a.role === "owner" && a.can_configure === true, JSON.stringify(a));
    assert(b.role === "member" && b.can_configure === true, JSON.stringify(b));
    assert(v.role === "viewer" && v.can_configure === false, JSON.stringify(v));
  });

  await check("the right ends at once: an admin made a viewer, or whose workspace access is revoked, is refused", async () => {
    await psql(`update public.team_members set role = 'viewer' where user_id = '${USERS.b}'`);
    await refuses(() => bob("set_project_workspace", { p_project_id: P, p_kind: "managed" }), "not_team_owner");
    await psql(`update public.team_members set role = 'member' where user_id = '${USERS.b}'`);
    await bob("set_project_workspace", { p_project_id: P, p_kind: "remote", p_endpoint: SERVER });
    await ann("revoke_workspace_access", { p_project_id: P, p_user_id: USERS.b });
    await refuses(() => bob("set_project_workspace", { p_project_id: P, p_kind: "managed" }), "not_team_owner");
    await refuses(() => bob("revoke_workspace_access", { p_project_id: P, p_user_id: USERS.v }), "not_team_owner");
    await ann("restore_workspace_access", { p_project_id: P, p_user_id: USERS.b });
    await ann("set_workspace_admin", { p_project_id: P, p_user_id: USERS.b, p_allowed: false });
    await refuses(() => bob("set_project_workspace", { p_project_id: P, p_kind: "managed" }), "not_team_owner");
  });

  await check("members read who the admins are; nobody writes the table directly", async () => {
    await ann("set_workspace_admin", { p_project_id: P, p_user_id: USERS.b, p_allowed: true });
    const seen = last(await psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${USERS.v}', true); select count(*) from public.project_workspace_admins; commit;`));
    const outside = last(await psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${USERS.x}', true); select count(*) from public.project_workspace_admins; commit;`));
    assert(seen === "1" && outside === "0", `${seen} ${outside}`);
    await refuses(() => psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${USERS.b}', true); insert into public.project_workspace_admins (project_id, user_id, granted_by) values ('${P}', '${USERS.b}', '${USERS.b}'); commit;`), "project_workspace_admins");
  });
} finally {
  await db.drop().catch(() => undefined);
}

console.log(`\n${passed} passed, ${failed} failed (${db.migrations} migrations applied)`);
process.exit(failed ? 1 : 0);
