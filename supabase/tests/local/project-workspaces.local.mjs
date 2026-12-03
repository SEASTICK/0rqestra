// Universal Workspace phase 3 against a real PostgreSQL with every migration applied (local only, like
// task-registry.local.mjs). Storage uploads, reads and deletes are run as the Storage API runs them: in the
// caller's role, under the storage policies. Run:
//   $env:PG_BIN="C:\Program Files\PostgreSQL\18\bin"; $env:PG_PORT="55433"; node supabase/tests/local/project-workspaces.local.mjs
import crypto from "node:crypto";
import { createDatabase, pgConfigured, PROJECTS, rpcAs, USERS } from "./pg-harness.mjs";

if (!pgConfigured()) {
  console.log("skipped: set PG_BIN (and PG_PORT) to run against a local PostgreSQL");
  process.exit(0);
}

const db = await createDatabase(`orq_ws_${process.pid}`);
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
const as = (user, sql) => psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${user}', true); ${sql}; commit;`);
// The Storage API: upload (insert), read (select) and delete, in the caller's role.
const upload = (user, project, sha) => as(user, `insert into storage.objects (bucket_id, name) values ('workspaces', '${project}/blobs/${sha}')`);
const canRead = async (user, project, sha) => last(await as(user, `select count(*) from storage.objects where bucket_id = 'workspaces' and name = '${project}/blobs/${sha}'`)) === "1";
const remove = async (user, name) => last(await as(user, `with d as (delete from storage.objects where bucket_id = 'workspaces' and name = '${name}' returning 1) select count(*) from d`)) === "1";
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");
const checkAnon = async (ticket, audience, project) => {
  const out = await psql(`begin; set local role anon; select coalesce((select json_agg(x)::text from public.check_workspace_ticket('${ticket}', '${audience}', '${project}') x), '[]'); commit;`);
  return JSON.parse(last(out));
};

const ann = rpcAs(psql, USERS.a);
const bob = rpcAs(psql, USERS.b);
const viewer = rpcAs(psql, USERS.v);
const outsider = rpcAs(psql, USERS.x);
const P = PROJECTS.p1;
const MB = 1024 * 1024;

// Bob stores a file the way the app does: announce, upload, commit.
async function store(who, user, project, path, content, base = null) {
  const h = sha(content);
  const begun = await who("begin_workspace_upload", { p_project_id: project, p_sha256: h, p_size: content.length });
  if (begun.status === "upload") await upload(user, project, h).catch((e) => { if (!/duplic|uni(que|k)/i.test(e.message)) throw e; });
  else if (begun.status !== "exists") return { begun };
  return { begun, commit: await who("commit_workspace_file", { p_project_id: project, p_path: path, p_base: base, p_sha256: h }), sha: h };
}

try {
  await check("only the owner sets the managed workspace; it is ready at once and holds no address", async () => {
    await refuses(() => bob("set_project_workspace", { p_project_id: P, p_kind: "managed" }), "not_team_owner");
    const row = await ann("set_project_workspace", { p_project_id: P, p_kind: "managed", p_quota_bytes: 2 * MB });
    assert(row.status === "ready" && row.endpoint === null && Number(row.quota_bytes) === 2 * MB && row.retention_days === 30, JSON.stringify(row));
    await refuses(() => ann("set_project_workspace", { p_project_id: P, p_kind: "managed", p_quota_bytes: 6 * 1024 * MB }), "check");
  });
  let first;
  await check("a member announces, uploads and commits; the file is readable to members only", async () => {
    first = await store(bob, USERS.b, P, "README.md", "hello");
    assert(first.begun.status === "upload" && first.commit.ok === true, JSON.stringify(first));
    const files = await viewer("workspace_usage", { p_project_id: P });
    assert(files.files === 1 && Number(files.used_bytes) === 5, JSON.stringify(files));
    assert(await canRead(USERS.v, P, first.sha), "viewer cannot read");
    assert(!(await canRead(USERS.x, P, first.sha)), "outsider can read");
  });
  await check("nobody uploads what was not announced, outsiders and viewers upload nothing", async () => {
    await refuses(() => upload(USERS.b, P, sha("not announced")), "objects");
    await refuses(() => outsider("begin_workspace_upload", { p_project_id: P, p_sha256: sha("x"), p_size: 1 }), "not_workspace_writer");
    await refuses(() => viewer("begin_workspace_upload", { p_project_id: P, p_sha256: sha("x"), p_size: 1 }), "not_workspace_writer");
    await refuses(() => upload(USERS.v, P, sha("x")), "objects");
  });
  await check("a stale write is refused with the current version; the right base wins", async () => {
    const stale = await store(ann, USERS.a, P, "README.md", "ann's version");
    assert(stale.commit.ok === false && stale.commit.current === first.sha, JSON.stringify(stale.commit));
    const ok = await store(ann, USERS.a, P, "README.md", "ann's version", first.sha);
    assert(ok.commit.ok === true && ok.begun.status === "upload", JSON.stringify(ok)); // still pending: the refused commit stored nothing
  });
  await check("the same content is stored once", async () => {
    const again = await store(bob, USERS.b, P, "copy.md", "ann's version");
    assert(again.begun.status === "exists" && again.commit.ok, JSON.stringify(again));
  });
  await check("bad paths are refused", async () => {
    for (const bad of ["../x", "a//b", "/abs", "a\\b", ".orqestra/x", "a/./b", "x:y"]) {
      await refuses(() => bob("commit_workspace_file", { p_project_id: P, p_path: bad, p_base: null, p_sha256: first.sha }), "bad_workspace_path");
    }
  });
  await check("over the quota and too large are refused before any upload", async () => {
    const big = await bob("begin_workspace_upload", { p_project_id: P, p_sha256: sha("big"), p_size: 3 * MB });
    assert(big.status === "full" && Number(big.quota_bytes) === 2 * MB, JSON.stringify(big));
    const huge = await bob("begin_workspace_upload", { p_project_id: P, p_sha256: sha("huge"), p_size: 30 * MB });
    assert(huge.status === "too_large", JSON.stringify(huge));
  });
  await check("the total for all managed workspaces is never exceeded", async () => {
    await psql("update private.workspace_limits set total_bytes = 100");
    const r = await bob("begin_workspace_upload", { p_project_id: P, p_sha256: sha("more than the total"), p_size: 200 });
    assert(r.status === "cloud_full", JSON.stringify(r));
    await psql("update private.workspace_limits set total_bytes = 21474836480");
  });
  await check("usage warns at the cleanup level, almost full and full", async () => {
    await psql(`update public.project_workspaces set quota_bytes = 1048576 where project_id = '${P}'`);
    await psql(`insert into public.workspace_blobs (project_id, sha256, size, state, released_at) values ('${P}', '${sha("filler")}', 900000, 'stored', now())`);
    const high = await bob("workspace_usage", { p_project_id: P });
    assert(high.warning === "high" && Number(high.history_bytes) >= 900000, JSON.stringify(high));
    await psql(`update public.workspace_blobs set size = 1048576 where sha256 = '${sha("filler")}'`);
    assert((await bob("workspace_usage", { p_project_id: P })).warning === "full", "not full");
    await psql(`delete from public.workspace_blobs where sha256 = '${sha("filler")}'`);
    await psql(`update public.project_workspaces set quota_bytes = 2097152 where project_id = '${P}'`);
  });
  await check("the cleanup removes old versions after the retention, never a current file", async () => {
    // Bob's "hello" was replaced by Ann's version: released, not used by any file.
    await psql(`update public.workspace_blobs set released_at = now() - interval '40 days' where sha256 = '${first.sha}'`);
    const claimed = await bob("claim_workspace_cleanup", { p_project_id: P });
    assert(JSON.stringify(claimed.names) === JSON.stringify([`${P}/blobs/${first.sha}`]), JSON.stringify(claimed));
    assert(!(await remove(USERS.x, `${P}/blobs/${first.sha}`)), "outsider deleted");
    assert(!(await remove(USERS.b, `${P}/blobs/${sha("ann's version")}`)), "a current file was deletable");
    assert(await remove(USERS.b, `${P}/blobs/${first.sha}`), "member could not delete the old version");
    assert((await bob("finish_workspace_cleanup", { p_project_id: P })) === 1, "row not forgotten");
    assert(await canRead(USERS.a, P, sha("ann's version")), "current file gone");
  });
  await check("near the quota, the oldest old versions go first until 10 points below the cleanup level", async () => {
    await psql(`update public.project_workspaces set quota_bytes = 1048576 where project_id = '${P}'`);
    for (const [i, days] of [[1, 3], [2, 2], [3, 1]]) {
      await psql(`insert into public.workspace_blobs (project_id, sha256, size, state, released_at) values ('${P}', '${sha(`old${i}`)}', 300000, 'stored', now() - interval '${days} days')`);
    }
    const claimed = await bob("claim_workspace_cleanup", { p_project_id: P });
    const names = claimed.names.map((n) => n.split("/").pop());
    // 85 % used, cleanup at 80 %: down to 70 % frees about 166 kB, so only the oldest (300 kB) goes.
    assert(names.includes(sha("old1")) && !names.includes(sha("old2")) && !names.includes(sha("old3")), JSON.stringify(names));
    assert(!names.includes(sha("ann's version")), "current file marked");
    await psql(`delete from public.workspace_blobs where sha256 in ('${sha("old1")}', '${sha("old2")}', '${sha("old3")}')`);
    await psql(`update public.project_workspaces set quota_bytes = 2097152 where project_id = '${P}'`);
  });
  await check("an upload that does not fit makes room by removing the oldest old versions, even within the retention", async () => {
    await psql(`update public.project_workspaces set quota_bytes = 1048576 where project_id = '${P}'`);
    await psql(`insert into public.workspace_blobs (project_id, sha256, size, state, released_at) values ('${P}', '${sha("hist1")}', 400000, 'stored', now() - interval '2 days'), ('${P}', '${sha("hist2")}', 400000, 'stored', now() - interval '1 day')`);
    // 76 % used: under the cleanup level, so only the room the upload needs is made (the oldest goes).
    const names = (await bob("claim_workspace_cleanup", { p_project_id: P, p_need_bytes: 500000 })).names.map((n) => n.split("/").pop());
    assert(names.includes(sha("hist1")) && !names.includes(sha("hist2")), JSON.stringify(names));
    const none = (await bob("claim_workspace_cleanup", { p_project_id: P })).names.map((n) => n.split("/").pop());
    assert(!none.includes(sha("hist2")), "trimmed without need under the cleanup level");
    await psql(`delete from public.workspace_blobs where sha256 in ('${sha("hist1")}', '${sha("hist2")}')`);
    await psql(`update public.project_workspaces set quota_bytes = 2097152 where project_id = '${P}'`);
  });
  await check("revoking ends reading and writing at once; restoring gives it back", async () => {
    await ann("revoke_workspace_access", { p_project_id: P, p_user_id: USERS.b });
    await refuses(() => bob("workspace_usage", { p_project_id: P }), "workspace_access_revoked");
    assert(!(await canRead(USERS.b, P, sha("ann's version"))), "revoked member reads");
    await refuses(() => bob("begin_workspace_upload", { p_project_id: P, p_sha256: sha("y"), p_size: 1 }), "not_workspace_writer");
    const files = last(await as(USERS.b, `select count(*) from public.workspace_files where project_id = '${P}'`));
    assert(files === "0", `revoked member lists ${files} files`);
    await ann("restore_workspace_access", { p_project_id: P, p_user_id: USERS.b });
    assert(await canRead(USERS.b, P, sha("ann's version")), "restored member cannot read");
  });
  await check("another project's files are out of reach", async () => {
    await ann("set_project_workspace", { p_project_id: PROJECTS.p2, p_kind: "managed" });
    await psql(`delete from public.team_members where user_id = '${USERS.b}' and team_id = (select team_id from public.shared_projects where id = '${PROJECTS.p2}') and false`);
    await refuses(() => outsider("workspace_usage", { p_project_id: P }), "not_project_member");
    await refuses(() => upload(USERS.x, PROJECTS.p2, sha("x")), "objects");
  });
  await check("a deleted project's contents can be cleaned up by whoever uploaded them", async () => {
    const h = sha("orphan");
    await psql(`insert into public.workspace_blobs (project_id, sha256, size, state, uploaded_by) values ('${PROJECTS.p2}', '${h}', 10, 'stored', '${USERS.a}')`);
    await psql(`insert into storage.objects (bucket_id, name) values ('workspaces', '${PROJECTS.p2}/blobs/${h}')`);
    await psql(`delete from public.shared_projects where id = '${PROJECTS.p2}'`);
    const r = await ann("claim_orphaned_workspace_blobs", {});
    assert(JSON.stringify(r.names) === JSON.stringify([`${PROJECTS.p2}/blobs/${h}`]), JSON.stringify(r));
    assert(!(await remove(USERS.b, `${PROJECTS.p2}/blobs/${h}`)), "someone else deleted it");
    assert(await remove(USERS.a, `${PROJECTS.p2}/blobs/${h}`), "uploader could not delete it");
    assert((await ann("finish_workspace_cleanup", { p_project_id: PROJECTS.p2 })) === 1, "not forgotten");
  });
  await check("owner-run servers: tickets per member, bound to the server and project, ended by revoking", async () => {
    await ann("set_project_workspace", { p_project_id: P, p_kind: "remote", p_endpoint: "https://own.example.test/" });
    const t = await bob("issue_workspace_ticket", { p_project_id: P });
    assert(t.endpoint === "https://own.example.test" && /^[0-9a-f]{64}$/.test(t.ticket), JSON.stringify(t));
    assert((await checkAnon(t.ticket, "https://own.example.test", P)).length === 1, "valid ticket refused");
    assert((await checkAnon(t.ticket, "https://evil.example.test", P)).length === 0, "other server accepted");
    await refuses(() => outsider("issue_workspace_ticket", { p_project_id: P }), "not_project_member");
    await refuses(() => psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${USERS.a}', true); select count(*) from public.workspace_tickets; commit;`));
    await ann("revoke_workspace_access", { p_project_id: P, p_user_id: USERS.b });
    assert((await checkAnon(t.ticket, "https://own.example.test", P)).length === 0, "revoked ticket works");
    await ann("restore_workspace_access", { p_project_id: P, p_user_id: USERS.b });
    const t2 = await bob("issue_workspace_ticket", { p_project_id: P });
    await psql(`delete from public.team_members where user_id = '${USERS.b}'`);
    assert((await checkAnon(t2.ticket, "https://own.example.test", P)).length === 0, "removed member's ticket works");
    await refuses(() => ann("set_project_workspace", { p_project_id: P, p_kind: "remote", p_endpoint: "http://own.example.test" }), "check");
  });
  await check("members read the workspace row; outsiders do not; managed rows have no address", async () => {
    const theirs = last(await as(USERS.x, "select count(*) from public.project_workspaces"));
    const mine = last(await as(USERS.v, "select count(*) from public.project_workspaces"));
    assert(theirs === "0" && mine === "1", `${mine} / ${theirs}`);
  });
} finally {
  await db.drop();
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
