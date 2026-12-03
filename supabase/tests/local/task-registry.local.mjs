// Live Sync phase 3: the task register, reservations and resume, run against a real PostgreSQL with
// every migration in supabase/migrations applied on top of a small stand-in for Supabase's auth and
// realtime schemas (stub.sql). Two psql sessions run at the same time to show that exactly one of
// two simultaneous reservations of the same file is granted.
//
// Needs a local PostgreSQL (16 or newer) that trusts local connections:
//   $env:PG_BIN="C:\Program Files\PostgreSQL\18\bin"; $env:PG_PORT="55432"; node supabase/tests/local/task-registry.local.mjs
// It creates and drops a database called orqestra_phase3_test. Not part of `npm test` (CI has no PostgreSQL).

import { createDatabase, psqlRunner, PROJECTS, USERS } from "./pg-harness.mjs";

const DB = "orqestra_phase3_test";
const psql = psqlRunner(DB);
const U = USERS;
const P1 = PROJECTS.p1;
const P2 = PROJECTS.p2;

// One call as a signed-in user, in its own transaction. Returns the JSON result.
const as = (user, call) => `begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${user}', true); select (${call})::text; commit;`;
async function call(user, sqlCall) {
  const out = await psql(as(user, sqlCall));
  const line = out.split(/\r?\n/).filter(Boolean).pop();
  return JSON.parse(line);
}
async function rows(user, query) {
  const out = await psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${user}', true); select coalesce(to_json(array_agg(q)), '[]')::text from (${query}) q; commit;`);
  return JSON.parse(out.split(/\r?\n/).filter(Boolean).pop());
}
const arr = (xs) => `array[${xs.map((x) => `'${x}'`).join(",")}]::text[]`;
const acquire = (user, project, run, paths, ttl = 120) => call(user, `public.acquire_reservation('${project}', '${run}', 'task ${run}', 'main', ${arr(paths)}, ${ttl})`);
const register = (user, project, run, tasks) => call(user, `public.register_planned_work('${project}', '${run}', '${JSON.stringify(tasks).replace(/'/g, "''")}'::jsonb)`);

let passed = 0;
const failures = [];
function check(name, ok, detail) {
  if (ok) {
    passed++;
    console.log(`  ok   ${name}`);
  } else {
    failures.push(name);
    console.log(`  FAIL ${name}${detail === undefined ? "" : `\n       ${JSON.stringify(detail)}`}`);
  }
}
async function throws(name, fn, pattern) {
  try {
    await fn();
    check(name, false, "no error");
  } catch (e) {
    check(name, pattern.test(String(e.message)), String(e.message).split("\n")[0]);
  }
}

async function setup() {
  return (await createDatabase(DB)).migrations;
}

// Ages a reservation as if its lease ran out (instead of waiting two minutes).
const expire = (id) => psql(`update public.task_reservations set expires_at = now() - interval '1 second' where id = '${id}'`);

async function main() {
  console.log(`Applied ${await setup()} migrations to ${DB}.`);

  console.log("\nParallel work on different files");
  const a1 = await acquire(U.a, P1, "runA1", ["src/auth/login.ts"]);
  const b1 = await acquire(U.b, P1, "runB1", ["src/billing/invoice.ts"]);
  check("my Manager reserves src/auth/login.ts", a1.status === "granted", a1);
  check("SEASTICK's Manager reserves src/billing/invoice.ts at the same time", b1.status === "granted", b1);

  console.log("\nTwo simultaneous reservations of the same file (two psql sessions, 20 rounds)");
  let exactlyOne = 0;
  for (let i = 0; i < 20; i++) {
    const file = `src/race/file${i}.ts`;
    const [x, y] = await Promise.all([acquire(U.a, P1, `raceA${i}`, [file]), acquire(U.b, P1, `raceB${i}`, [file])]);
    const granted = [x, y].filter((r) => r.status === "granted").length;
    const conflict = [x, y].filter((r) => r.status === "conflict").length;
    if (granted === 1 && conflict === 1) exactlyOne++;
  }
  check("exactly one of the two was granted in every round", exactlyOne === 20, `${exactlyOne}/20`);
  // A slow transaction holds the project lock while the other session asks: still exactly one.
  const slowA = psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${U.a}', true);
    select public.acquire_reservation('${P1}', 'slowA', 'slow', 'main', array['src/slow.ts'], 120)::text; select pg_sleep(1.5); commit;`);
  await new Promise((r) => setTimeout(r, 400));
  const slowB = await acquire(U.b, P1, "slowB", ["src/slow.ts"]);
  const slowAOut = JSON.parse((await slowA).split(/\r?\n/).filter((l) => l.startsWith("{")).pop());
  check("a request that waits on the lock sees the other's committed reservation", slowAOut.status === "granted" && slowB.status === "conflict", { slowAOut, slowB });

  console.log("\nAll or nothing for several files");
  const multi = await acquire(U.b, P1, "runB2", ["src/free/one.ts", "src/auth/login.ts", "src/free/two.ts"]);
  check("a three-file request with one taken file is refused", multi.status === "conflict", multi);
  check("the conflict names my task and the overlapping file", multi.conflicts?.[0]?.name === "edwin" && multi.conflicts?.[0]?.overlaps?.[0]?.theirs === "src/auth/login.ts", multi.conflicts);
  const leftovers = await rows(U.a, `select id from public.task_reservations where run_id = 'runB2'`);
  check("no partial reservation is left behind", leftovers.length === 0, leftovers);
  const freeAgain = await acquire(U.a, P1, "runA2", ["src/free/one.ts", "src/free/two.ts"]);
  check("the free files can then be reserved by someone else", freeAgain.status === "granted", freeAgain);

  console.log("\nTask register and overlap check before assignment");
  const reg = await register(U.b, P1, "planB3", [
    { id: "t1", title: "Change login copy", paths: ["src/auth/login.ts"], areas: ["folder:src/auth"] },
    { id: "t2", title: "Auth tests", paths: ["src/auth/session.test.ts"], areas: ["folder:src/auth", "product:app"] },
    { id: "t3", title: "Docs", paths: ["docs/readme.md"], areas: [] },
  ]);
  check("registering a plan answers registered", reg.status === "registered", reg);
  check("a reserved file blocks: src/auth/login.ts held by edwin", reg.blocking.length === 1 && reg.blocking[0].name === "edwin" && reg.blocking[0].overlaps[0].yours === "src/auth/login.ts", reg.blocking);
  const myPlan = await register(U.a, P1, "planA4", [{ id: "t1", title: "Session refactor", paths: ["src/auth/session.ts"], areas: ["folder:src/auth"] }]);
  const areaWarn = myPlan.warnings.filter((w) => w.kind === "area" && w.other.run_id === "planB3");
  check("a shared work area is a warning with the other task and its owner", areaWarn.length === 2 && areaWarn.every((w) => w.other.name === "seastick") && areaWarn.some((w) => w.other.title === "Auth tests"), myPlan.warnings);
  check("the area warning does not block", myPlan.blocking.length === 0, myPlan.blocking);
  const reg2 = await register(U.b, P1, "planB5", [{ id: "t1", title: "Session tweaks", paths: ["src/auth/session.ts"], areas: [] }]);
  check("the same file in someone's plan (not yet reserved) is a file warning, not a block", reg2.blocking.length === 0 && reg2.warnings.some((w) => w.kind === "file" && w.other.run_id === "planA4" && w.other.name === "edwin"), reg2);
  const visible = await rows(U.b, `select owner_id, run_id, task_id, status from public.task_registry where project_id = '${P1}' and status in ('planned','waiting','active') and expires_at > now() order by run_id, task_id`);
  check("both Managers see planned and active tasks (active ones from reservations too)", visible.some((r) => r.run_id === "planA4" && r.status === "planned") && visible.some((r) => r.run_id === "runA1" && r.status === "active"), visible);
  const startA4 = await acquire(U.a, P1, "planA4", ["src/auth/session.ts"]);
  const afterStart = await rows(U.a, `select status from public.task_registry where run_id = 'planA4'`);
  check("Start (the granted reservation) makes the planned task active", startA4.status === "granted" && afterStart.every((r) => r.status === "active"), afterStart);
  const waitMark = await call(U.b, `public.set_registry_status('${P1}', 'planB5', 'waiting')`);
  check("the blocked Manager marks its task as waiting", waitMark.count === 1, waitMark);

  console.log("\nFinish, failure, stop: reservations are released");
  for (const [run, outcome] of [["runA1", "done"], ["runB1", "failed"], ["planA4", "stopped"]]) {
    const r = (await rows(outcome === "failed" ? U.b : U.a, `select id from public.task_reservations where run_id = '${run}' and status = 'active'`))[0];
    const user = outcome === "failed" ? U.b : U.a;
    // The token is a secret of the holder's app: read here as the database owner, as that app has it.
    const tokenRow = JSON.parse((await psql(`select json_build_object('t', lease_token)::text from public.task_reservations where id = '${r.id}'`)));
    await call(user, `public.set_registry_status('${P1}', '${run}', '${outcome}')`);
    const rel = await call(user, `public.release_reservation('${r.id}', '${tokenRow.t}')`);
    const state = (await psql(`select status from public.task_reservations where id = '${r.id}'`)).trim();
    const reg3 = await rows(user, `select status from public.task_registry where run_id = '${run}'`);
    check(`${outcome}: reservation released and the task shows ${outcome}`, rel.status === "released" && state === "released" && reg3.every((x) => x.status === outcome), { rel, state, reg3 });
  }
  const freed = await acquire(U.b, P1, "runB6", ["src/auth/login.ts"]);
  check("a released file can be reserved by the other Manager", freed.status === "granted", freed);

  console.log("\nExpired lease, takeover and reconnect");
  const old = await acquire(U.a, P1, "runA7", ["src/cart/cart.ts"]);
  await expire(old.reservation_id);
  const renewLate = await call(U.a, `public.renew_reservation('${old.reservation_id}', '${old.lease_token}', 120)`);
  check("an expired lease cannot be renewed", renewLate.status === "lost", renewLate);
  const regActive = await rows(U.a, `select status, expires_at <= now() as gone from public.task_registry where run_id = 'runA7'`);
  check("its register entry expires with the lease", regActive.every((r) => r.gone), regActive);
  const takeover = await acquire(U.b, P1, "runB8", ["src/cart/cart.ts"]);
  check("SEASTICK's Manager gets the file after the lease ran out", takeover.status === "granted", takeover);
  const oldRenew = await call(U.a, `public.renew_reservation('${takeover.reservation_id}', '${old.lease_token}', 120)`);
  const oldRelease = await call(U.a, `public.release_reservation('${takeover.reservation_id}', '${old.lease_token}')`);
  const oldResumeTheirs = await call(U.a, `public.resume_reservation('${takeover.reservation_id}', '${old.lease_token}', 120)`);
  check("the old client cannot renew the new owner's reservation", oldRenew.status === "lost", oldRenew);
  check("the old client cannot release the new owner's reservation", oldRelease.status === "not_owner", oldRelease);
  check("the old client cannot resume the new owner's reservation", oldResumeTheirs.status === "not_owner", oldResumeTheirs);
  const resumeOld = await call(U.a, `public.resume_reservation('${old.reservation_id}', '${old.lease_token}', 120)`);
  check("on reconnect, resuming its own expired lease answers superseded with the new owner", resumeOld.status === "superseded" && resumeOld.conflicts[0].name === "seastick", resumeOld);
  const theirs = (await psql(`select status || ' ' || (expires_at > now()) from public.task_reservations where id = '${takeover.reservation_id}'`)).trim();
  check("the new owner's reservation is untouched", theirs === "active true", theirs);
  // Released by the new owner in the meantime: still superseded (the files may have changed).
  const tk = JSON.parse(await psql(`select json_build_object('t', lease_token)::text from public.task_reservations where id = '${takeover.reservation_id}'`));
  await call(U.b, `public.release_reservation('${takeover.reservation_id}', '${tk.t}')`);
  const resumeAfterFree = await call(U.a, `public.resume_reservation('${old.reservation_id}', '${old.lease_token}', 120)`);
  check("still superseded after the new owner released the file", resumeAfterFree.status === "superseded", resumeAfterFree);

  const quiet = await acquire(U.a, P1, "runA9", ["src/quiet/q.ts"]);
  const live = await call(U.a, `public.resume_reservation('${quiet.reservation_id}', '${quiet.lease_token}', 120)`);
  check("reconnecting while the lease is still valid renews it under the same token", live.status === "renewed" && live.lease_token === quiet.lease_token, live);
  await expire(quiet.reservation_id);
  const back = await call(U.a, `public.resume_reservation('${quiet.reservation_id}', '${quiet.lease_token}', 120)`);
  check("an expired lease nobody took is resumed under a new token", back.status === "resumed" && back.lease_token !== quiet.lease_token, back);
  const staleToken = await call(U.a, `public.renew_reservation('${quiet.reservation_id}', '${quiet.lease_token}', 120)`);
  check("the previous token no longer renews it", staleToken.status === "lost", staleToken);
  const regBack = await rows(U.a, `select status, expires_at > now() as open from public.task_registry where run_id = 'runA9'`);
  check("the resumed task is active again in the register", regBack.length === 1 && regBack[0].status === "active" && regBack[0].open, regBack);

  console.log("\nIsolation between projects and access");
  const p2 = await acquire(U.b, P2, "runP2", ["src/cart/cart.ts"]);
  check("the same path in another project is independent", p2.status === "granted", p2);
  const p2reg = await register(U.a, P2, "planP2", [{ id: "t1", title: "x", paths: ["src/quiet/q.ts"], areas: ["folder:src/auth"] }]);
  check("overlaps are only reported within the same project", p2reg.blocking.length === 0 && p2reg.warnings.every((w) => w.other.run_id === "runP2"), p2reg);
  const outsiderRows = await rows(U.x, `select id from public.task_registry`);
  check("an outsider reads nothing from the register", outsiderRows.length === 0, outsiderRows);
  await throws("an outsider cannot register work", () => register(U.x, P1, "evil", [{ id: "t1", title: "x", paths: ["a.ts"], areas: [] }]), /not_project_member/);
  await throws("an outsider cannot reserve", () => acquire(U.x, P1, "evil", ["a.ts"]), /not_project_member/);
  await throws("an outsider cannot change register status", () => call(U.x, `public.set_registry_status('${P1}', 'planB5', 'done')`), /not_project_member/);
  await throws("a viewer cannot register work", () => register(U.v, P1, "view", [{ id: "t1", title: "x", paths: ["a.ts"], areas: [] }]), /view this project/);
  const viewerSees = await rows(U.v, `select id from public.task_registry where project_id = '${P1}'`);
  check("a viewer can read the register", viewerSees.length > 0);
  await throws("nobody writes the register directly", () => psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${U.a}', true); insert into public.task_registry (project_id, owner_id, run_id, task_id, status, expires_at) values ('${P1}', '${U.a}', 'r', 't', 'active', now()); commit;`), /permission denied for table task_registry/);
  await throws("nobody changes the register directly", () => psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${U.a}', true); update public.task_registry set status = 'done'; commit;`), /permission denied for table task_registry/);
  const otherStatus = await call(U.a, `public.set_registry_status('${P1}', 'planB5', 'done')`);
  check("a member cannot change a teammate's task status", otherStatus.count === 0, otherStatus);
  await throws("bad paths are refused", () => register(U.a, P1, "bad", [{ id: "t1", title: "x", paths: ["C:/Users/me/a.ts"], areas: [] }]), /invalid_tasks/);
  await throws("anonymous callers are refused", () => psql(`begin; set local role anon; select public.register_planned_work('${P1}', 'r', '[]'::jsonb); commit;`), /permission denied/);
  const announced = Number(await psql(`select count(*) from realtime.sent where event = 'registry_changed' and topic = 'teams:${P1}:briefs'`));
  check("register changes are announced on the project's private briefs topic", announced > 0, announced);

  console.log(`\n${passed} passed, ${failures.length} failed`);
  await psql(`drop database if exists ${DB}`, "postgres");
  if (failures.length) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
