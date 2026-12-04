// Universal Workspace phase 4 (automatic sync) against a real PostgreSQL with every migration applied
// (local only, like project-workspaces.local.mjs): the ordered change log, idempotent operations,
// version checks, rename, refused paths, the work log, access rules, catch-up and pruning. Run:
//   $env:PG_BIN="C:\Program Files\PostgreSQL\18\bin"; $env:PG_PORT="55433"; node supabase/tests/local/workspace-sync.local.mjs
import crypto from "node:crypto";
import { createDatabase, pgConfigured, PROJECTS, rpcAs, USERS } from "./pg-harness.mjs";

if (!pgConfigured()) {
  console.log("skipped: set PG_BIN (and PG_PORT) to run against a local PostgreSQL");
  process.exit(0);
}

const db = await createDatabase(`orq_wssync_${process.pid}`);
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
const upload = (user, project, sha) => as(user, `insert into storage.objects (bucket_id, name) values ('workspaces', '${project}/blobs/${sha}')`);
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");
const id = () => crypto.randomUUID();

const ann = rpcAs(psql, USERS.a);
const bob = rpcAs(psql, USERS.b);
const viewer = rpcAs(psql, USERS.v);
const outsider = rpcAs(psql, USERS.x);
const P = PROJECTS.p1;

// The app's put: announce, upload the content, then the operation with its id.
async function put(who, user, path, content, base, opId = id()) {
  const h = sha(content);
  const begun = await who("begin_workspace_upload", { p_project_id: P, p_sha256: h, p_size: content.length });
  if (begun.status === "upload") await upload(user, P, h).catch((e) => { if (!/duplic|uni(que|k)/i.test(e.message)) throw e; });
  return { r: await who("sync_put_file", { p_project_id: P, p_op_id: opId, p_path: path, p_base: base, p_sha256: h }), sha: h, opId };
}
const changes = (who, since, limit) => who("workspace_changes", { p_project_id: P, p_since: since, ...(limit ? { p_limit: limit } : {}) });

try {
  await ann("set_project_workspace", { p_project_id: P, p_kind: "managed", p_quota_bytes: 4 * 1024 * 1024 });

  let a;
  await check("a write gets the next version and is announced on the project's private topic", async () => {
    a = await put(bob, USERS.b, "notes/plan.md", "v1", null);
    assert(a.r.ok === true && a.r.seq === 1, JSON.stringify(a.r));
    const sent = JSON.parse(last(await psql(`select coalesce(json_agg(json_build_object('topic', topic, 'event', event, 'payload', payload))::text, '[]') from realtime.sent where event = 'workspace_changed'`)));
    assert(sent.length === 1 && sent[0].topic === `teams:${P}:briefs` && Number(sent[0].payload.seq) === 1, JSON.stringify(sent));
    // The announcement carries the version only, no path or content.
    assert(!JSON.stringify(sent[0].payload).includes("plan.md"), JSON.stringify(sent[0].payload));
  });

  await check("retrying the same operation (a lost answer) applies it once; a reused id for something else is refused", async () => {
    const again = await bob("sync_put_file", { p_project_id: P, p_op_id: a.opId, p_path: "notes/plan.md", p_base: null, p_sha256: a.sha });
    assert(again.ok === true && again.seq === 1 && again.replayed === true, JSON.stringify(again));
    const ch = await changes(bob, 0);
    assert(ch.head === 1 && ch.events.length === 1, JSON.stringify(ch));
    await refuses(() => bob("sync_put_file", { p_project_id: P, p_op_id: a.opId, p_path: "other.md", p_base: null, p_sha256: a.sha }), "workspace_op_reused");
    await refuses(() => bob("sync_delete_file", { p_project_id: P, p_op_id: a.opId, p_path: "notes/plan.md", p_base: a.sha }), "workspace_op_reused");
  });

  let b2;
  await check("a write on a stale version is refused with the current one and records nothing", async () => {
    b2 = await put(ann, USERS.a, "notes/plan.md", "v2 ann", a.sha);
    assert(b2.r.ok === true && b2.r.seq === 2, JSON.stringify(b2.r));
    const stale = await put(bob, USERS.b, "notes/plan.md", "v2 bob", a.sha);
    assert(stale.r.ok === false && stale.r.current === b2.sha, JSON.stringify(stale.r));
    const created = await put(bob, USERS.b, "notes/plan.md", "v2 bob again", null);
    assert(created.r.ok === false && created.r.current === b2.sha, JSON.stringify(created.r));
    assert((await changes(bob, 0)).head === 2, "a refused write moved the version");
  });

  await check("rename moves a file at the version seen; a changed source or a taken target is refused", async () => {
    const moved = await bob("sync_rename_file", { p_project_id: P, p_op_id: id(), p_from: "notes/plan.md", p_to: "docs/plan.md", p_base: b2.sha });
    assert(moved.ok === true && moved.seq === 3, JSON.stringify(moved));
    const stale = await bob("sync_rename_file", { p_project_id: P, p_op_id: id(), p_from: "docs/plan.md", p_to: "x.md", p_base: a.sha });
    assert(stale.ok === false && stale.reason === "source_changed", JSON.stringify(stale));
    await put(bob, USERS.b, "x.md", "x", null);
    const taken = await bob("sync_rename_file", { p_project_id: P, p_op_id: id(), p_from: "docs/plan.md", p_to: "x.md", p_base: b2.sha });
    assert(taken.ok === false && taken.reason === "target_exists", JSON.stringify(taken));
    const files = JSON.parse(last(await psql(`select json_agg(path order by path)::text from public.workspace_files where project_id = '${P}'`)));
    assert(JSON.stringify(files) === JSON.stringify(["docs/plan.md", "x.md"]), JSON.stringify(files));
  });

  let delSeq;
  await check("delete needs the current version, is recorded once, and replays", async () => {
    const x = sha("x");
    await refuses(async () => {
      const r = await bob("sync_delete_file", { p_project_id: P, p_op_id: id(), p_path: "x.md", p_base: sha("old") });
      if (!r.ok) throw new Error("conflict");
    }, "conflict");
    const op = id();
    const d = await bob("sync_delete_file", { p_project_id: P, p_op_id: op, p_path: "x.md", p_base: x });
    assert(d.ok === true, JSON.stringify(d));
    delSeq = d.seq;
    const again = await bob("sync_delete_file", { p_project_id: P, p_op_id: op, p_path: "x.md", p_base: x });
    assert(again.ok === true && again.seq === delSeq && again.replayed === true, JSON.stringify(again));
  });

  await check("credentials, keys, dependencies and caches are refused by the database too", async () => {
    for (const p of [".env", "config/.env.local", "deploy.pem", "keys/id_ed25519", "node_modules/x/index.js", ".git/config", ".npmrc", "src/__pycache__/a.pyc", ".cache/x"]) {
      await refuses(() => put(bob, USERS.b, p, `secret ${p}`, null), "not_syncable");
    }
    await refuses(() => bob("sync_rename_file", { p_project_id: P, p_op_id: id(), p_from: "docs/plan.md", p_to: ".env", p_base: b2.sha }), "not_syncable");
    // Allowed look-alikes.
    for (const p of [".env.example", "keys/id_ed25519.pub", "src/environment.ts"]) {
      const r = await put(bob, USERS.b, p, `fine ${p}`, null);
      assert(r.r.ok === true, `${p}: ${JSON.stringify(r.r)}`);
    }
  });

  await check("the change log is ordered, paged, and replays from any point", async () => {
    const all = await changes(viewer, 0);
    const seqs = all.events.map((e) => e.seq);
    assert(seqs.every((s, i) => s === i + 1) && all.head === seqs.length && all.resync === false, JSON.stringify(seqs));
    const page = await changes(viewer, 2, 2);
    assert(page.events.map((e) => e.seq).join() === "3,4" && page.events[0].kind === "file.rename" && page.events[0].from === "notes/plan.md", JSON.stringify(page.events));
    const caught = await changes(viewer, all.head);
    assert(caught.events.length === 0 && caught.resync === false, JSON.stringify(caught));
    assert((await changes(viewer, all.head + 5)).resync === true, "ahead of the log should resync");
    assert((await changes(viewer, -1)).resync === true, "negative should resync");
  });

  await check("agents' activity, task progress, reviews and versions are recorded once per id, with strict contents", async () => {
    const op = id();
    const r = await ann("append_work_event", { p_project_id: P, p_op_id: op, p_kind: "task.progress", p_info: { runId: "run1", taskId: "t1", status: "working", done: 0, total: 2, title: "Draft" } });
    const again = await ann("append_work_event", { p_project_id: P, p_op_id: op, p_kind: "task.progress", p_info: { runId: "run1", taskId: "t1", status: "working", done: 0, total: 2, title: "Draft" } });
    assert(r.ok && again.replayed === true && again.seq === r.seq, JSON.stringify([r, again]));
    await bob("append_work_event", { p_project_id: P, p_op_id: id(), p_kind: "review.status", p_info: { runId: "run1", taskId: "t1", status: "approved", reviewer: "Reviewer", title: "Draft", round: 1 } });
    await bob("append_work_event", { p_project_id: P, p_op_id: id(), p_kind: "agent.activity", p_info: { action: "task_done", runId: "run1", taskId: "t1", agentName: "Builder", title: "Draft" } });
    await bob("append_work_event", { p_project_id: P, p_op_id: id(), p_kind: "workspace.version", p_info: { version: 9, files: 4 } });
    const bad = [
      ["task.progress", { runId: "run1", taskId: "t1", status: "working", done: 3, total: 2, title: "x" }],
      ["task.progress", { runId: "run1", taskId: "t1", status: "working", done: 0, total: 2, title: "x", prompt: "the whole prompt" }],
      ["agent.activity", { action: "rm -rf", runId: "run1", title: "x" }],
      ["review.status", { runId: "run 1; drop", taskId: "t1", status: "approved", title: "x" }],
      ["workspace.version", { version: -1 }],
      ["something.else", { a: 1 }],
      ["task.progress", { runId: "run1", taskId: "t1", status: "working", done: 0, total: 2, title: "x".repeat(2000) }],
    ];
    for (const [k, i] of bad) await refuses(() => bob("append_work_event", { p_project_id: P, p_op_id: id(), p_kind: k, p_info: i }), "bad_work_event");
  });

  await check("viewers read but cannot write; outsiders get nothing", async () => {
    await refuses(() => viewer("sync_put_file", { p_project_id: P, p_op_id: id(), p_path: "v.md", p_base: null, p_sha256: sha("v") }), "not_workspace_writer");
    await refuses(() => viewer("sync_rename_file", { p_project_id: P, p_op_id: id(), p_from: "docs/plan.md", p_to: "v.md", p_base: b2.sha }), "not_workspace_writer");
    await refuses(() => viewer("append_work_event", { p_project_id: P, p_op_id: id(), p_kind: "workspace.version", p_info: { version: 1 } }), "project_read_only");
    await refuses(() => outsider("workspace_changes", { p_project_id: P, p_since: 0 }), "not_project_member");
    await refuses(() => outsider("append_work_event", { p_project_id: P, p_op_id: id(), p_kind: "workspace.version", p_info: { version: 1 } }), "not_project_member");
    await refuses(() => outsider("sync_delete_file", { p_project_id: P, p_op_id: id(), p_path: "docs/plan.md", p_base: b2.sha }), "not_workspace_writer");
    // The tables themselves are closed: everything goes through the functions.
    await refuses(() => as(USERS.b, `select count(*) from public.workspace_events`), "workspace_events");
    await refuses(() => as(USERS.b, `insert into public.workspace_events (project_id, seq, op_id, kind) values ('${P}', 999, '${id()}', 'file.put')`), "workspace_events");
  });

  await check("a member whose workspace access ended keeps seeing the work log but no file entries", async () => {
    await ann("revoke_workspace_access", { p_project_id: P, p_user_id: USERS.b });
    const ch = await changes(bob, 0);
    assert(ch.files === false && ch.events.length > 0 && ch.events.every((e) => !e.kind.startsWith("file.")), JSON.stringify(ch).slice(0, 400));
    await refuses(() => put(bob, USERS.b, "after.md", "after", null), "not_workspace_writer");
    await ann("restore_workspace_access", { p_project_id: P, p_user_id: USERS.b });
    assert((await changes(bob, 0)).files === true, "access not restored");
  });

  await check("the Phase 3 calls still work and are recorded in the log", async () => {
    const h = sha("phase3");
    await bob("begin_workspace_upload", { p_project_id: P, p_sha256: h, p_size: 6 });
    await upload(USERS.b, P, h);
    const before = (await changes(bob, 0)).head;
    const c = await bob("commit_workspace_file", { p_project_id: P, p_path: "p3.md", p_base: null, p_sha256: h });
    assert(c.ok === true, JSON.stringify(c));
    const after = await changes(bob, before);
    assert(after.head === before + 1 && after.events[0].kind === "file.put" && after.events[0].path === "p3.md", JSON.stringify(after));
    const d = await bob("delete_workspace_file", { p_project_id: P, p_path: "p3.md", p_base: h });
    assert(d.ok === true && (await changes(bob, 0)).head === before + 2, JSON.stringify(d));
  });

  await check("old entries are pruned; a client further back is told to resync, a recent one is not", async () => {
    // Fill the log past the retention window (5000 entries) with version reports.
    await psql(`
      begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${USERS.a}', true);
      select public.append_work_event('${P}', gen_random_uuid(), 'workspace.version', jsonb_build_object('version', g)) from generate_series(1, 5200) g;
      commit;`);
    const head = (await changes(ann, 0)).head;
    const oldest = Number(last(await psql(`select oldest from public.workspace_heads where project_id = '${P}'`)));
    const rows = Number(last(await psql(`select count(*) from public.workspace_events where project_id = '${P}'`)));
    assert(oldest > 1 && rows <= 5100 && rows < head, JSON.stringify({ head, oldest, rows }));
    assert((await changes(ann, 0)).resync === true, "a client from before the window should resync");
    const recent = await changes(ann, head - 3);
    assert(recent.resync === false && recent.events.length === 3, JSON.stringify(recent).slice(0, 300));
  });
} finally {
  await db.drop().catch(() => undefined);
}

console.log(`\n${passed} passed, ${failed} failed (${db.migrations} migrations applied)`);
process.exit(failed ? 1 : 0);
