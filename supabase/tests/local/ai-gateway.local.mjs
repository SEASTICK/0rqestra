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

await check("a new person starts on Free with the plan's credits", async () => {
  const me = await ann("my_ai_billing", {});
  assert(me.plan === "free" && me.credits_left === 100 && me.spent === 0 && me.payments_mode === "test", JSON.stringify(me));
});

await check("the gateway holds credits before a request and settles to the real cost", async () => {
  const held = await gateway("gateway_reserve", A, 30);
  assert(held.ok && held.credits_left === 70, JSON.stringify(held));
  const done = await gateway("gateway_settle", A, 30, 12, "anthropic", "claude-test", 1200, 300, "p1");
  assert(done.credits_left === 88 && done.spent === 12, JSON.stringify(done));
  const me = await ann("my_ai_billing", {});
  assert(me.models.length === 1 && me.models[0].credits === 12 && me.models[0].input_tokens === 1200, JSON.stringify(me.models));
});

await check("a failed request costs nothing and is not recorded", async () => {
  await gateway("gateway_reserve", A, 20);
  const done = await gateway("gateway_settle", A, 20, 0, "openai", "gpt-test", 0, 0, null);
  assert(done.credits_left === 88, JSON.stringify(done));
  assert(last(await psql("select count(*) from public.ai_usage")) === "1", "one usage row");
});

await check("a request that could cost more than the credits left is refused", async () => {
  const r = await gateway("gateway_reserve", A, 89);
  assert(!r.ok && r.reason === "no_credits" && r.credits_left === 88, JSON.stringify(r));
});

await check("the person's own budget stops spending before the credits run out", async () => {
  const me = await ann("set_ai_budget", { p_credits: 20 });
  assert(me.monthly_budget === 20, JSON.stringify(me));
  const r = await gateway("gateway_reserve", A, 10);
  assert(!r.ok && r.reason === "budget", JSON.stringify(r));
  await ann("set_ai_budget", { p_credits: null });
  assert((await gateway("gateway_reserve", A, 10)).ok, "allowed again without a budget");
  await gateway("gateway_settle", A, 10, 10, "openai", "gpt-test", 100, 100, null);
});

await check("a plan change gives the new plan's credits less what was spent", async () => {
  const r = await gateway("gateway_set_plan", A, "pro");
  assert(r.plan === "pro" && r.credits_left === 2000 - 22, JSON.stringify(r));
  await refuses(() => gateway("gateway_set_plan", A, "gold"), "invalid_plan");
});

await check("a new month fills the credits up again", async () => {
  await psql(`update public.billing_accounts set period_start = date_trunc('month', now()) - interval '1 month', credits_left = 5 where user_id = '${A}'; update public.ai_usage set created_at = created_at - interval '1 month'`);
  const me = await ann("my_ai_billing", {});
  assert(me.credits_left === 2000 && me.spent === 0 && me.models.length === 0, JSON.stringify(me));
});

await check("people cannot spend, change plans or give themselves credits", async () => {
  await refuses(() => asUser(B, `select public.gateway_reserve('${B}', 1)`), "permission denied");
  await refuses(() => asUser(B, `select public.gateway_settle('${B}', 0, 0, 'openai', 'x', 0, 0, null)`), "permission denied");
  await refuses(() => asUser(B, `select public.gateway_set_plan('${B}', 'team')`), "permission denied");
  await refuses(() => asUser(B, `update public.billing_accounts set credits_left = 999999`), "permission denied");
  await refuses(() => asUser(B, `insert into public.ai_usage (user_id, provider, model, input_tokens, output_tokens, credits) values ('${B}', 'openai', 'x', 0, 0, 0)`), "permission denied");
});

await check("each person sees only their own account and usage", async () => {
  await gateway("gateway_reserve", B, 1);
  assert(last(await asUser(B, "select count(*) from public.billing_accounts")) === "1", "B sees one account");
  assert(last(await asUser(B, "select count(*) from public.ai_usage")) === "0", "B sees none of A's usage");
  await refuses(() => psql(`begin; set local role anon; select public.my_ai_billing(); commit;`), "permission denied");
});

await check("bad numbers are refused", async () => {
  await refuses(() => gateway("gateway_reserve", A, -1), "invalid_credits");
  await refuses(() => ann("set_ai_budget", { p_credits: -5 }), "invalid_budget");
});

await db.drop();
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
