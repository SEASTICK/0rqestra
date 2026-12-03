// Orqestra AI credits (migration …_ai_gateway_credits.sql) against a real PostgreSQL with every migration applied
// (local only, like task-registry.local.mjs). The gateway's calls run as service_role, the app's as the signed-in user.
// Run:
//   $env:PG_BIN="C:\Program Files\PostgreSQL\18\bin"; $env:PG_PORT="55433"; node supabase/tests/local/ai-gateway.local.mjs
import { createDatabase, pgConfigured, rpcAs, USERS } from "./pg-harness.mjs";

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

await check("a new person starts on Free with the plan's amount", async () => {
  const me = await ann("my_ai_billing", {});
  assert(me.plan === "free" && me.balance_micros === USD && me.spent_micros === 0 && me.payments_mode === "test", JSON.stringify(me));
});

let first;
await check("the gateway holds money before a request and settles to the real cost, to the micro-dollar", async () => {
  const held = await gateway("gateway_reserve", A, 300000);
  assert(held.ok && held.hold_id && held.balance_micros === 700000, JSON.stringify(held));
  first = held.hold_id;
  // A very cheap request costs what it cost: 37 micros, not a rounded-up cent.
  const done = await gateway("gateway_settle", first, 37, "ok", "anthropic", "claude-test", 12, 3, "p1");
  assert(done.settled && done.cost_micros === 37 && done.balance_micros === USD - 37, JSON.stringify(done));
  const me = await ann("my_ai_billing", {});
  assert(me.models.length === 1 && me.models[0].cost_micros === 37 && me.models[0].input_tokens === 12, JSON.stringify(me.models));
});

await check("a hold is settled only once", async () => {
  const again = await gateway("gateway_settle", first, 300000, "ok", "anthropic", "claude-test", 1, 1, null);
  assert(!again.settled && again.balance_micros === USD - 37, JSON.stringify(again));
  assert(last(await psql("select count(*) from public.ai_usage")) === "1", "still one usage row");
});

await check("a request the AI company refused costs nothing and is not recorded", async () => {
  const h = await gateway("gateway_reserve", A, 2000);
  const done = await gateway("gateway_settle", h.hold_id, 0, "failed", "openai", "gpt-test", 0, 0, null);
  assert(done.balance_micros === USD - 37 && last(await psql("select count(*) from public.ai_usage")) === "1", JSON.stringify(done));
});

await check("a broken connection costs the person nothing but is recorded, to compare with the AI company's invoice", async () => {
  const h = await gateway("gateway_reserve", A, 2000);
  const done = await gateway("gateway_settle", h.hold_id, 1500, "unknown", "openai", "gpt-test", 0, 0, null);
  assert(done.cost_micros === 0 && done.balance_micros === USD - 37, JSON.stringify(done));
  assert(last(await psql("select count(*) from public.ai_usage where outcome = 'unknown' and cost_micros = 0")) === "1", "unknown row");
  const me = await ann("my_ai_billing", {});
  assert(me.models.length === 1, "unknown rows are not shown as use");
});

await check("never charges more than was held", async () => {
  const h = await gateway("gateway_reserve", A, 100);
  const done = await gateway("gateway_settle", h.hold_id, 5000, "ok", "openai", "gpt-test", 10, 10, null);
  assert(done.cost_micros === 100, JSON.stringify(done));
});

await check("a hold the server never settled is released after 15 minutes", async () => {
  const h = await gateway("gateway_reserve", A, 50000);
  assert((await ann("my_ai_billing", {})).balance_micros === USD - 137 - 50000, "held");
  await psql(`update public.gateway_holds set created_at = now() - interval '16 minutes' where id = '${h.hold_id}'`);
  const me = await ann("my_ai_billing", {});
  assert(me.balance_micros === USD - 137 && me.spent_micros === 137, JSON.stringify(me));
  const late = await gateway("gateway_settle", h.hold_id, 10, "ok", "openai", "gpt-test", 1, 1, null);
  assert(!late.settled && late.outcome === "expired", JSON.stringify(late));
});

await check("a request that could cost more than what is left is refused", async () => {
  const r = await gateway("gateway_reserve", A, USD);
  assert(!r.ok && r.reason === "no_credits" && r.balance_micros === USD - 137, JSON.stringify(r));
});

await check("the person's own budget stops spending before the plan runs out", async () => {
  const me = await ann("set_ai_budget", { p_micros: 1000 });
  assert(me.budget_micros === 1000, JSON.stringify(me));
  const r = await gateway("gateway_reserve", A, 1000);
  assert(!r.ok && r.reason === "budget", JSON.stringify(r));
  await ann("set_ai_budget", { p_micros: null });
  const ok = await gateway("gateway_reserve", A, 1000);
  assert(ok.ok, "allowed again without a budget");
  await gateway("gateway_settle", ok.hold_id, 863, "ok", "openai", "gpt-test", 100, 100, null);
});

await check("a plan change gives the new plan's amount less what was spent", async () => {
  const r = await gateway("gateway_set_plan", A, "pro");
  assert(r.plan === "pro" && r.balance_micros === 20 * USD - 1000, JSON.stringify(r));
  await refuses(() => gateway("gateway_set_plan", A, "gold"), "invalid_plan");
});

await check("a new month fills it up again", async () => {
  await psql(`update public.billing_accounts set period_start = date_trunc('month', now()) - interval '1 month', balance_micros = 5 where user_id = '${A}'; update public.ai_usage set created_at = created_at - interval '1 month'`);
  const me = await ann("my_ai_billing", {});
  assert(me.balance_micros === 20 * USD && me.spent_micros === 0 && me.models.length === 0, JSON.stringify(me));
});

await check("people cannot spend, settle, change plans or give themselves money", async () => {
  await refuses(() => asUser(B, `select public.gateway_reserve('${B}', 1)`), "permission denied");
  await refuses(() => asUser(B, `select public.gateway_settle('${first}', 0, 'ok', 'openai', 'x', 0, 0, null)`), "permission denied");
  await refuses(() => asUser(B, `select public.gateway_set_plan('${B}', 'team')`), "permission denied");
  await refuses(() => asUser(B, `update public.billing_accounts set balance_micros = 999999`), "permission denied");
  await refuses(() => asUser(B, `select count(*) from public.gateway_holds`), "permission denied");
  await refuses(() => asUser(B, `insert into public.ai_usage (user_id, provider, model, input_tokens, output_tokens, cost_micros) values ('${B}', 'openai', 'x', 0, 0, 0)`), "permission denied");
});

await check("each person sees only their own account and usage", async () => {
  await gateway("gateway_reserve", B, 1);
  assert(last(await asUser(B, "select count(*) from public.billing_accounts")) === "1", "B sees one account");
  assert(last(await asUser(B, "select count(*) from public.ai_usage")) === "0", "B sees none of A's usage");
  await refuses(() => psql(`begin; set local role anon; select public.my_ai_billing(); commit;`), "permission denied");
});

await check("bad numbers are refused", async () => {
  await refuses(() => gateway("gateway_reserve", A, -1), "invalid_amount");
  await refuses(() => gateway("gateway_settle", first, 1, "maybe", "openai", "x", 0, 0, null), "invalid_outcome");
  await refuses(() => ann("set_ai_budget", { p_micros: -5 }), "invalid_budget");
});

await db.drop();
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
