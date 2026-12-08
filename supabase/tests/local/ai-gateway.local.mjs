// Orqestra AI credits (migration …_ai_gateway_credits.sql) against a real PostgreSQL with every migration applied
// (local only, like task-registry.local.mjs). The gateway's calls run as service_role, the app's as the signed-in user.
// Run:
//   $env:PG_BIN="C:\Program Files\PostgreSQL\18\bin"; $env:PG_PORT="55433"; node supabase/tests/local/ai-gateway.local.mjs
import { createDatabase, pgConfigured, PROJECTS, rpcAs, USERS } from "./pg-harness.mjs";

if (!pgConfigured()) {
  console.log("skipped: set PG_BIN (and PG_PORT) to run against a local PostgreSQL");
  process.exit(0);
}

const db = await createDatabase(`orq_ai_${process.pid}`);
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
const q = (v) => (v === null ? "null" : typeof v === "number" ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
// The gateway (Edge Function with the service role key).
const gateway = async (fn, ...args) => JSON.parse(last(await psql(`begin; set local role service_role; select (public.${fn}(${args.map(q).join(", ")}))::text; commit;`)));
const asUser = (user, sql) => psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${user}', true); ${sql}; commit;`);
const A = USERS.a;
const B = USERS.b;
const ann = rpcAs(psql, A);

const USD = 1_000_000;
const C = USERS.v;
const X = USERS.x;
// reserve(user, charged, provider cost) for one Anthropic request.
const reserve = (user, micros, provider = micros) => gateway("gateway_reserve", user, "anthropic", "claude-test", "p1", micros, provider);
const settle = (hold, outcome, cost, charged, input = 10, output = 10, estimated = false, status = null) => gateway("gateway_settle", hold, outcome, input, output, 0, 0, cost, charged, estimated, status);
const spend = async () => JSON.parse(last(await psql(`select coalesce((select row_to_json(s)::text from public.gateway_spend s where period = date_trunc('month', now())::date), '{"provider_micros":0,"free_micros":0}')`)));
const balance = async (user) => Number(last(await psql(`select balance_micros from public.billing_accounts where user_id = '${user}'`)));
// Room to test: Orqestra's limits high, and Ann on Team (high request limits) for the plain checks.
await psql(`update public.gateway_limits set monthly_cap_micros = 1000000000, free_cap_micros = 1000000000`);

await check("a new person starts on Free with the plan's amount", async () => {
  const me = await ann("my_ai_billing", {});
  assert(me.plan === "free" && me.balance_micros === USD && me.spent_micros === 0 && me.payments_mode === "test", JSON.stringify(me));
});

let first;
await check("holds before a request and settles to the real cost, keeping Orqestra's cost and the charge apart", async () => {
  const held = await reserve(A, 300000, 200000);
  assert(held.ok && held.hold_id && held.balance_micros === 700000, JSON.stringify(held));
  first = held.hold_id;
  assert((await spend()).provider_micros === 200000, "Orqestra's month counts the held cost");
  // A very cheap request: 25 micros to Orqestra, 37 charged (with a markup), not a rounded-up cent.
  const done = await settle(first, "ok", 25, 37);
  assert(done.settled && done.charged_micros === 37 && done.provider_cost_micros === 25 && done.balance_micros === USD - 37, JSON.stringify(done));
  assert((await spend()).provider_micros === 25, "and then the real cost");
  const row = JSON.parse(last(await psql(`select row_to_json(u)::text from public.ai_usage u`)));
  assert(row.provider_cost_micros === 25 && row.charged_micros === 37 && row.project_id === "p1" && !row.cost_estimated, JSON.stringify(row));
});

await check("a hold is settled only once", async () => {
  const again = await settle(first, "ok", 300000, 300000);
  assert(!again.settled && again.balance_micros === USD - 37, JSON.stringify(again));
  assert(last(await psql("select count(*) from public.ai_usage")) === "1", "still one usage row");
});

await check("a refusal by the AI company costs the person nothing, and is recorded with its status for the invoice check", async () => {
  const h = await reserve(A, 2000);
  const done = await settle(h.hold_id, "failed", 0, 0, 0, 0, false, 400);
  assert(done.balance_micros === USD - 37 && (await spend()).provider_micros === 25, JSON.stringify(done));
  const f = JSON.parse(last(await psql(`select row_to_json(f)::text from public.gateway_followup f where hold_id = '${h.hold_id}'`)));
  assert(f.reason === "assumed_free" && f.provider_status === 400 && f.outcome === "failed", JSON.stringify(f));
});

await check("an unknown outcome is free for the person, counted at most for Orqestra, and listed for follow-up", async () => {
  const h = await reserve(A, 3000, 2000);
  const done = await settle(h.hold_id, "unknown", 0, 0, 0, 0);
  assert(done.charged_micros === 0 && done.balance_micros === USD - 37, JSON.stringify(done));
  assert((await spend()).provider_micros === 2025, "Orqestra's month keeps the most it could have cost");
  const f = JSON.parse(last(await psql(`select row_to_json(f)::text from public.gateway_followup f where hold_id = '${h.hold_id}'`)));
  assert(f.outcome === "unknown" && f.reason === "estimated" && f.provider_cost_micros === 2000, JSON.stringify(f));
  assert((await ann("my_ai_billing", {})).models.length === 1, "not shown as use");
});

await check("a request the person stopped is charged for what was used, marked estimated", async () => {
  const h = await reserve(A, 5000, 4000);
  const done = await settle(h.hold_id, "cancelled", 120, 150, 50, 20);
  assert(done.charged_micros === 150 && done.balance_micros === USD - 37 - 150, JSON.stringify(done));
  const row = JSON.parse(last(await psql(`select row_to_json(u)::text from public.ai_usage u where hold_id = '${h.hold_id}'`)));
  assert(row.cost_estimated && row.provider_cost_micros === 120, JSON.stringify(row));
  await gateway("gateway_set_plan", A, "free");
  await psql(`update public.billing_accounts set balance_micros = balance_micros + 150, spent_micros = spent_micros - 150 where user_id = '${A}'`);
});

await check("never charges more than was held, but keeps the real cost above it for Orqestra and lists it", async () => {
  const before = (await spend()).provider_micros;
  const h = await reserve(A, 100, 80);
  const done = await settle(h.hold_id, "ok", 500, 5000);
  assert(done.charged_micros === 100 && done.provider_cost_micros === 500 && done.over_hold, JSON.stringify(done));
  assert((await spend()).provider_micros === before + 500, "Orqestra's month counts the real 500");
  const f = JSON.parse(last(await psql(`select row_to_json(f)::text from public.gateway_followup f where hold_id = '${h.hold_id}'`)));
  assert(f.reason === "over_hold" && f.held_provider_micros === 80, JSON.stringify(f));
});

await check("an answer with incomplete token counts is marked estimated and listed", async () => {
  const h = await reserve(A, 1000, 800);
  const done = await settle(h.hold_id, "ok", 300, 300, 10, 10, true);
  assert(done.charged_micros === 300, JSON.stringify(done));
  const row = JSON.parse(last(await psql(`select row_to_json(u)::text from public.ai_usage u where hold_id = '${h.hold_id}'`)));
  assert(row.cost_estimated && row.outcome === "ok", JSON.stringify(row));
  await psql(`update public.billing_accounts set balance_micros = balance_micros + 300, spent_micros = spent_micros - 300 where user_id = '${A}'`);
});

await check("a hold the server never settled is released after 15 minutes, free, and listed for follow-up", async () => {
  const h = await reserve(A, 50000, 40000);
  await psql(`update public.gateway_holds set created_at = now() - interval '16 minutes' where id = '${h.hold_id}'`);
  const me = await ann("my_ai_billing", {});
  assert(me.balance_micros === USD - 137 && me.spent_micros === 137, JSON.stringify(me));
  const late = await settle(h.hold_id, "ok", 10, 10);
  assert(!late.settled && late.outcome === "expired", JSON.stringify(late));
  assert(last(await psql(`select count(*) from public.gateway_followup where outcome = 'expired' and provider_cost_micros = 40000`)) === "1", "listed");
});

await check("a request across the turn of a month never changes the new month's balance", async () => {
  const h = await reserve(A, 60000, 50000);
  // The month turns while the request is going on.
  await psql(`update public.billing_accounts set period_start = period_start - interval '1 month' where user_id = '${A}';
    update public.gateway_holds set period_start = period_start - interval '1 month' where id = '${h.hold_id}';
    insert into public.gateway_spend (period, provider_micros, free_micros) values ((date_trunc('month', now()) - interval '1 month')::date, 50000, 50000);
    update public.gateway_spend set provider_micros = provider_micros - 50000, free_micros = free_micros - 50000 where period = date_trunc('month', now())::date;
    update public.ai_usage set created_at = created_at - interval '1 month'`);
  const fresh = await ann("my_ai_billing", {});
  assert(fresh.balance_micros === USD && fresh.spent_micros === 0, JSON.stringify(fresh));
  const done = await settle(h.hold_id, "ok", 1000, 1500);
  assert(done.settled && done.balance_micros === USD, JSON.stringify(done));
  const old = JSON.parse(last(await psql(`select row_to_json(s)::text from public.gateway_spend s where period = (date_trunc('month', now()) - interval '1 month')::date`)));
  assert(old.provider_micros === 1000, "the old month counts the real cost: " + JSON.stringify(old));
});

await check("refuses a request that could cost more than what is left, or past the person's budget", async () => {
  assert((await reserve(A, USD + 1)).reason === "no_credits", "no_credits");
  await ann("set_ai_budget", { p_micros: 1000 });
  assert((await reserve(A, 1001)).reason === "budget", "budget");
  await ann("set_ai_budget", { p_micros: null });
});

await check("an account without a confirmed email cannot spend", async () => {
  await psql(`update auth.users set email_confirmed_at = null where id = '${X}'`);
  assert((await reserve(X, 10)).reason === "unconfirmed", "unconfirmed");
  await psql(`update auth.users set email_confirmed_at = now() where id = '${X}'`);
});

await check("limits requests a minute and requests going on at once, per plan", async () => {
  // Free: 4 at once, 10 a minute.
  const open = [];
  for (let i = 0; i < 4; i++) open.push(await reserve(C, 10));
  assert(open.every((h) => h.ok), "four at once");
  assert((await reserve(C, 10)).reason === "too_many_open", "the fifth waits");
  for (const h of open) await settle(h.hold_id, "ok", 1, 1);
  for (let i = 0; i < 6; i++) { const h = await reserve(C, 10); await settle(h.hold_id, "ok", 1, 1); }
  assert((await reserve(C, 10)).reason === "rate_limited", "the eleventh in a minute");
});

await check("Orqestra's monthly cap and the free accounts' cap stop everyone, whatever each plan allows", async () => {
  const s = await spend();
  await gateway("gateway_set_limits", s.provider_micros + 1000, s.free_micros + 500);
  assert((await reserve(B, 600)).reason === "free_cap", "free accounts together");
  await gateway("gateway_set_plan", B, "team");
  assert((await reserve(B, 600)).ok, "a paying account still can");
  assert((await reserve(B, 600)).reason === "service_cap", "until Orqestra's cap");
  const disabled = await gateway("gateway_set_limits", null, s.free_micros + 500);
  assert(disabled.monthly_cap_micros === null, JSON.stringify(disabled));
  const paid = await reserve(B, 600);
  assert(paid.ok, "paid account can continue without a shared cap");
  await settle(paid.hold_id, "failed", 0, 0);
  await gateway("gateway_set_limits", 0, 0);
  const zero = await reserve(B, 0, 0);
  assert(zero.ok, "zero-cost reservation is allowed even above a configured cap");
  await settle(zero.hold_id, "ok", 0, 0);
  await refuses(() => gateway("gateway_set_limits", 10, 20), "invalid_limits");
  await refuses(() => gateway("gateway_set_limits", -1, 0), "invalid_limits");
  await refuses(() => gateway("gateway_set_limits", null, -1), "invalid_limits");
  await psql(`update public.gateway_limits set monthly_cap_micros = 1000000000, free_cap_micros = 1000000000`);
});

await check("a plan change gives the new plan's amount less what was spent", async () => {
  const r = await gateway("gateway_set_plan", A, "pro");
  assert(r.plan === "pro" && r.balance_micros === 20 * USD, JSON.stringify(r));
  await refuses(() => gateway("gateway_set_plan", A, "gold"), "invalid_plan");
});

// Many requests at the same time, each over its own database connection (as the Edge Function's instances are).
await check("60 requests at the same time: exactly as many are held as the balance allows, never below zero", async () => {
  await gateway("gateway_set_plan", A, "team");
  await psql(`update public.billing_plans set requests_per_minute = 10000, max_open_requests = 10000 where id = 'team';
    update public.billing_accounts set balance_micros = 40000, spent_micros = 0 where user_id = '${A}'`);
  const results = await Promise.all(Array.from({ length: 60 }, () => reserve(A, 1000)));
  const held = results.filter((r) => r.ok);
  assert(held.length === 40, `held ${held.length}`);
  assert(results.filter((r) => !r.ok).every((r) => r.reason === "no_credits"), "the rest: no_credits");
  assert((await balance(A)) === 0, "balance zero");
  globalThis.held = held;
});

await check("40 settles and 40 new requests at the same time: no deadlock, and the money adds up", async () => {
  const before = (await spend()).provider_micros;
  const settles = globalThis.held.map((h, i) => settle(h.hold_id, i % 4 === 0 ? "failed" : i % 4 === 1 ? "unknown" : "ok", 300, 400));
  const more = Array.from({ length: 40 }, () => reserve(A, 100));
  const out = await Promise.allSettled([...settles, ...more]);
  const errors = out.filter((r) => r.status === "rejected").map((r) => String(r.reason?.message ?? r.reason));
  assert(errors.length === 0, errors[0]);
  // 20 ok charged 400 each; failed and unknown free: 40 000 - 20 * 400 back, less the new holds that got through.
  const newHolds = out.slice(40).filter((r) => r.value.ok).length;
  assert((await balance(A)) === 40000 - 20 * 400 - newHolds * 100, `balance ${await balance(A)}, new holds ${newHolds}`);
  // Orqestra's month: ok at their cost (300), failed nothing, unknown at most (1000), plus the new holds.
  assert((await spend()).provider_micros === before - 40 * 1000 + 20 * 300 + 10 * 1000 + newHolds * 100, "spend adds up");
});

await check("100 requests from 4 people at the same time never pass Orqestra's monthly cap", async () => {
  const s = await spend();
  await gateway("gateway_set_limits", s.provider_micros + 25000, s.free_micros + 25000);
  for (const u of [B, C, X]) await gateway("gateway_set_plan", u, "team");
  await psql(`update public.billing_accounts set balance_micros = 1000000 where true`);
  const users = [A, B, C, X];
  const results = await Promise.all(Array.from({ length: 100 }, (_, i) => reserve(users[i % 4], 1000)));
  const ok = results.filter((r) => r.ok).length;
  assert(ok === 25, `held ${ok}`);
  assert(results.filter((r) => !r.ok).every((r) => r.reason === "service_cap"), JSON.stringify(results.find((r) => !r.ok && r.reason !== "service_cap")));
  assert((await spend()).provider_micros === s.provider_micros + 25000, "exactly at the cap");
});

await check("people cannot spend, settle, change plans or limits, or see Orqestra's costs", async () => {
  await refuses(() => asUser(B, `select public.gateway_reserve('${B}', 'openai', 'x', null, 1, 1)`), "permission denied");
  await refuses(() => asUser(B, `select public.gateway_settle('${first}', 'ok', 0, 0, 0, 0, 0, 0)`), "permission denied");
  await refuses(() => asUser(B, `select public.gateway_set_plan('${B}', 'team')`), "permission denied");
  await refuses(() => asUser(B, `select public.gateway_set_limits(1, 1)`), "permission denied");
  await refuses(() => asUser(B, `update public.billing_accounts set balance_micros = 999999`), "permission denied");
  await refuses(() => asUser(B, `select count(*) from public.gateway_holds`), "permission denied");
  await refuses(() => asUser(B, `select count(*) from public.gateway_followup`), "permission denied");
  await refuses(() => asUser(B, `select provider_cost_micros from public.ai_usage`), "permission denied");
  await refuses(() => asUser(B, `select count(*) from public.gateway_limits`), "permission denied");
  await refuses(() => asUser(B, `select count(*) from public.gateway_spend`), "permission denied");
});

await check("each person sees only their own account and usage", async () => {
  assert(last(await asUser(B, "select count(*) from public.billing_accounts")) === "1", "B sees one account");
  assert(last(await asUser(B, `select count(*) from public.ai_usage where user_id <> '${B}'`)) === "0", "B sees none of the others' usage");
  await refuses(() => psql(`begin; set local role anon; select public.my_ai_billing(); commit;`), "permission denied");
});

await check("a shared project's budget counts every member's use, and only the team owner sets it", async () => {
  const P = PROJECTS.p2;
  const bob = rpcAs(psql, B);
  await psql(`update public.gateway_limits set monthly_cap_micros = 1000000000, free_cap_micros = 1000000000`);
  await refuses(() => bob("set_project_ai_budget", { p_project: P, p_micros: 5000 }), "not_owner");
  const set = await ann("set_project_ai_budget", { p_project: P, p_micros: 5000 });
  assert(set.budget_micros === 5000 && set.spent_micros === 0, JSON.stringify(set));
  await gateway("gateway_set_plan", B, "team");
  const r = (user, micros) => gateway("gateway_reserve", user, "anthropic", "claude-test", P, micros, micros, "Builder 1", "t1");
  const h1 = await r(A, 3000);
  const h2 = await r(B, 1500);
  assert(h1.ok && h2.ok, JSON.stringify([h1, h2]));
  const over = await r(B, 1000);
  assert(!over.ok && over.reason === "project_budget", JSON.stringify(over));
  // An outsider's request naming the project does not count against it (and is not refused by it).
  await gateway("gateway_set_plan", X, "team");
  const outsider = await r(X, 4000);
  assert(outsider.ok, JSON.stringify(outsider));
  await settle(h1.hold_id, "ok", 1000, 1000);
  await settle(h2.hold_id, "ok", 500, 500);
  await settle(outsider.hold_id, "failed", 0, 0, 0, 0, false, 401);
  const use = await bob("project_ai_usage", { p_project: P });
  assert(use.budget_micros === 5000 && use.spent_micros === 1500, JSON.stringify(use));
  assert(use.members.length === 2 && use.members[0].charged_micros === 1000, JSON.stringify(use.members));
  assert(use.agents.length === 1 && use.agents[0].agent === "Builder 1" && use.agents[0].charged_micros === 1500, JSON.stringify(use.agents));
  await refuses(() => rpcAs(psql, X)("project_ai_usage", { p_project: P }), "not_member");
  const again = await r(B, 3000);
  assert(again.ok, "room again after settling: " + JSON.stringify(again));
  await settle(again.hold_id, "failed", 0, 0, 0, 0, false, 400);
  await ann("set_project_ai_budget", { p_project: P, p_micros: null });
  assert((await r(B, 9000)).ok, "no budget: no project limit");
});

await check("a run's own cap holds for requests at the same time, and counts what was charged after settling", async () => {
  await ann("set_ai_budget", { p_micros: null });
  const RUN = "6f1d2c3b-0a9e-4c7d-8b6a-5e4f3d2c1b0a";
  const r = (micros, run = RUN, cap = 5000) => gateway("gateway_reserve", A, "anthropic", "claude-test", "p1", micros, micros, "Builder 1", "t1", run, cap);
  // Two at the same time fit (2000 + 2000), a third (2000) would make 6000: refused, even before either settles.
  const one = await r(2000);
  const two = await r(2000);
  assert(one.ok && two.ok, JSON.stringify([one, two]));
  const three = await r(2000);
  assert(!three.ok && three.reason === "run_budget", JSON.stringify(three));
  // Settled for less than held: only the charge counts afterwards (500 + 2000 held), so 2000 more fits again.
  await settle(one.hold_id, "ok", 500, 500);
  const four = await r(2000);
  assert(four.ok, "room after settling: " + JSON.stringify(four));
  assert(!(await r(1000)).ok, "500 + 2000 + 2000 + 1000 is over 5000");
  // Another run, or a request without a run, is not limited by this run's cap.
  assert((await r(2000, "0e1d2c3b-0a9e-4c7d-8b6a-5e4f3d2c1b0a")).ok, "another run has its own cap");
  const free = await gateway("gateway_reserve", A, "anthropic", "claude-test", "p1", 2000, 2000);
  assert(free.ok, "no run: no run cap");
  const held = Number(last(await psql(`select count(*) from public.gateway_holds where run_id = '${RUN}'`)));
  assert(held === 3, `three holds of the run were recorded, got ${held}`);
  for (const h of [two, four]) await settle(h.hold_id, "failed", 0, 0, 0, 0, false, 400);
  // Really at the same time: five connections ask at once for 2000 each under a cap of 5000; exactly two get it.
  const PAR = "1a2b3c4d-0a9e-4c7d-8b6a-5e4f3d2c1b0a";
  const all = await Promise.all([1, 2, 3, 4, 5].map(() => r(2000, PAR)));
  assert(all.filter((x) => x.ok).length === 2 && all.filter((x) => x.reason === "run_budget").length === 3, JSON.stringify(all));
  for (const h of all.filter((x) => x.ok)) await settle(h.hold_id, "failed", 0, 0, 0, 0, false, 400);
});

await check("bad numbers are refused", async () => {
  await refuses(() => reserve(A, -1), "invalid_amount");
  await refuses(() => reserve(A, 10, 20), "invalid_amount");
  await refuses(() => settle(first, "maybe", 1, 1), "invalid_outcome");
  await refuses(() => settle(first, "ok", -1, 1), "invalid_amount");
  await refuses(() => settle(first, "failed", 0, 0, 0, 0, false, 42), "invalid_status");
  await refuses(() => ann("set_ai_budget", { p_micros: -5 }), "invalid_budget");
});

await check("Gemini can reserve and settle with its own provider identity", async () => {
  // The earlier tests leave deliberately small caps; restore room for this independent check.
  await psql("update public.gateway_limits set monthly_cap_micros = 1000000000, free_cap_micros = 1000000000");
  await ann("set_ai_budget", { p_micros: null });
  const held = await gateway("gateway_reserve", A, "google", "gemini-3.8-flash", null, 100, 100);
  assert(held.ok && held.hold_id, JSON.stringify(held));
  await settle(held.hold_id, "ok", 30, 30);
  const row = JSON.parse(last(await psql("select row_to_json(u)::text from public.ai_usage u where provider = 'google'")));
  assert(row.provider === "google" && row.model === "gemini-3.8-flash" && row.charged_micros === 30, JSON.stringify(row));
});

await db.drop();
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
