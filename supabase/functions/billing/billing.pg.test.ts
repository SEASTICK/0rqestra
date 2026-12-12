// Billing (supabase/migrations/20261212100000_billing_stripe.sql) against a real PostgreSQL with every migration
// applied (supabase/tests/local/pg-harness.mjs). The billing function's calls run as service_role, the app's as the
// signed-in person. Runs only where a local PostgreSQL is configured:
//   PG_BIN=/usr/lib/postgresql/16/bin PG_PORT=55433 npx vitest run supabase/functions/billing/billing.pg.test.ts
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

type Psql = (sql: string) => Promise<string>;
interface Harness {
  createDatabase(db: string): Promise<{ psql: Psql; drop: () => Promise<string> }>;
  rpcAs(psql: Psql, user: string): (fn: string, args: Record<string, unknown>) => Promise<unknown>;
  USERS: Record<"a" | "b" | "v" | "x", string>;
}

const enabled = Boolean(process.env.PG_BIN);
let h: Harness;
let db: Awaited<ReturnType<Harness["createDatabase"]>>;
let A: string;
let B: string;

const q = (v: unknown) => (v === null ? "null" : typeof v === "number" ? String(v) : typeof v === "object" ? `'${JSON.stringify(v)}'::jsonb` : `'${String(v).replace(/'/g, "''")}'`);
const server = async <T = Record<string, unknown>>(fn: string, ...args: unknown[]): Promise<T> => {
  const out = await db.psql(`begin; set local role service_role; select (public.${fn}(${args.map(q).join(", ")}))::text; commit;`);
  const last = out.split(/\r?\n/).filter(Boolean).pop() ?? "null";
  try {
    return JSON.parse(last) as T;
  } catch {
    return last as T;
  }
};
const one = async (sql: string) => (await db.psql(sql)).split(/\r?\n/).filter(Boolean).pop();
const USD = 1_000_000;
const now = () => Math.floor(Date.now() / 1000);
const sub = (over: Record<string, unknown> = {}) => ({ id: "sub_1", customer: "cus_1", plan: "pro", interval: "month", status: "active", period_start: now() - 60, period_end: now() + 30 * 86400, cancel_at_period_end: false, ...over });
const balance = async (user: string) => Number(await one(`select balance_micros from public.billing_accounts where user_id = '${user}'`));
const plan = async (user: string) => one(`select plan from public.billing_accounts where user_id = '${user}'`);

describe.skipIf(!enabled)("billing in PostgreSQL", () => {
  beforeAll(async () => {
    h = (await import(pathToFileURL(path.resolve("supabase/tests/local/pg-harness.mjs")).href)) as Harness;
    db = await h.createDatabase("orqestra_billing_test");
    A = h.USERS.a;
    B = h.USERS.b;
  }, 120_000);
  afterAll(async () => {
    await db?.drop();
  });
  beforeEach(async () => {
    await db.psql("delete from public.credit_ledger; delete from public.billing_subscriptions; delete from public.billing_customers; delete from public.stripe_events; delete from public.billing_accounts; delete from public.billing_payments; delete from public.billing_testers;");
    // Stripe's test mode gives credits only to testers (20261213100000_beta_guard.sql; beta-guard.pg.test.ts).
    await db.psql(`insert into public.billing_testers (user_id) values ('${A}'), ('${B}')`);
  });

  it("goes from Free to Pro: the upgrade and the first invoice give Pro's credits once", async () => {
    await server("billing_customer", A, "cus_1", "test");
    await h.rpcAs(db.psql, A)("my_ai_billing", {});
    expect(await balance(A)).toBe(1 * USD);
    await server("billing_sync_subscription", A, sub());
    expect(await plan(A)).toBe("pro");
    expect(await balance(A)).toBe(20 * USD);
    // The same event again, and the invoice for the period (twice): still Pro's monthly credits, once.
    await server("billing_sync_subscription", A, sub());
    await server("billing_invoice_paid", A, "in_1", "pro", now() - 60);
    await server("billing_invoice_paid", A, "in_1", "pro", now() - 60);
    expect(await balance(A)).toBe(20 * USD);
    expect(await one(`select count(*) from public.credit_ledger where user_id = '${A}'`)).toBe("2");
    // The person sees it, and the subscription with it.
    const mine = (await h.rpcAs(db.psql, A)("my_ai_billing", {})) as Record<string, unknown>;
    expect(mine).toMatchObject({ plan: "pro", balance_micros: 20 * USD, subscription: { plan: "pro", status: "active", interval: "month" } });
    expect((mine.plans as { id: string }[]).map((p) => p.id)).toEqual(["free", "pro", "max", "business"]);
  });

  it("renews with the next invoice: unused credits do not carry over, used ones come back", async () => {
    await server("billing_sync_subscription", A, sub());
    await server("billing_invoice_paid", A, "in_1", "pro", now() - 60);
    await db.psql(`update public.billing_accounts set balance_micros = 5000000, spent_micros = 15000000 where user_id = '${A}'`);
    await server("billing_invoice_paid", A, "in_2", "pro", now());
    expect(await balance(A)).toBe(20 * USD);
    expect(await one(`select spent_micros from public.billing_accounts where user_id = '${A}'`)).toBe("0");
  });

  it("gives the difference at once on an upgrade, and takes a downgrade from the next invoice", async () => {
    await server("billing_sync_subscription", A, sub());
    await server("billing_invoice_paid", A, "in_1", "pro", now() - 60);
    await db.psql(`update public.billing_accounts set balance_micros = 12000000 where user_id = '${A}'`);
    await server("billing_sync_subscription", A, sub({ plan: "max" }));
    expect(await plan(A)).toBe("max");
    expect(await balance(A)).toBe(12 * USD + 80 * USD);
    // Back to Pro: the plan changes, the credits already given stay until the next invoice.
    await server("billing_sync_subscription", A, sub({ plan: "pro" }));
    expect(await plan(A)).toBe("pro");
    expect(await balance(A)).toBe(92 * USD);
    await server("billing_invoice_paid", A, "in_2", "pro", now());
    expect(await balance(A)).toBe(20 * USD);
  });

  it("keeps Pro while a payment is retried, and goes to Free when the subscription ends", async () => {
    await server("billing_sync_subscription", A, sub());
    await server("billing_sync_subscription", A, sub({ status: "past_due" }));
    expect(await plan(A)).toBe("pro");
    const mine = (await h.rpcAs(db.psql, A)("my_ai_billing", {})) as { subscription: { status: string } };
    expect(mine.subscription.status).toBe("past_due");
    await server("billing_sync_subscription", A, sub({ status: "canceled" }));
    expect(await plan(A)).toBe("free");
    expect(await balance(A)).toBe(1 * USD);
    // Free accounts are renewed by the calendar month again.
    expect(await one(`select private.billing_paid('${A}')`)).toBe("f");
  });

  it("takes back the refunded share of the credits, never below zero, once per refund", async () => {
    await server("billing_sync_subscription", A, sub());
    await server("billing_invoice_paid", A, "in_1", "pro", now() - 60);
    await server("billing_refund", A, "re_1", "pro", 0.5);
    await server("billing_refund", A, "re_1", "pro", 0.5);
    expect(await balance(A)).toBe(10 * USD);
    await server("billing_refund", A, "re_2", "pro", 1);
    expect(await balance(A)).toBe(0);
  });

  it("gives a yearly plan its monthly credits each month, once", async () => {
    await server("billing_sync_subscription", A, sub({ interval: "year", period_end: now() + 365 * 86400 }));
    await server("billing_invoice_paid", A, "in_y", "pro", now());
    // 40 days later, with 3 USD left.
    await db.psql(`update public.billing_subscriptions set period_start = period_start - interval '40 days' where user_id = '${A}'`);
    await db.psql(`update public.billing_accounts set balance_micros = 3000000, period_start = period_start - interval '40 days' where user_id = '${A}'`);
    await h.rpcAs(db.psql, A)("my_ai_billing", {});
    expect(await balance(A)).toBe(20 * USD);
    await db.psql(`update public.billing_accounts set balance_micros = 1000000 where user_id = '${A}'`);
    await h.rpcAs(db.psql, A)("my_ai_billing", {});
    expect(await balance(A)).toBe(1 * USD);
  });

  it("does not renew a paid account at the turn of the calendar month", async () => {
    await server("billing_sync_subscription", A, sub());
    await db.psql(`update public.billing_accounts set balance_micros = 2000000, period_start = now() - interval '40 days' where user_id = '${A}'`);
    await h.rpcAs(db.psql, A)("my_ai_billing", {});
    expect(await balance(A)).toBe(2 * USD);
  });

  it("links a customer to one account only, and an event is handled once", async () => {
    await server("billing_customer", A, "cus_1", "test");
    await expect(server("billing_customer", B, "cus_1", "test")).rejects.toThrow(/duplicate key|unique/);
    await expect(server("billing_customer", A, "cus_2", "test")).rejects.toThrow(/customer_mismatch/);
    expect(await server("billing_user_for_customer", "cus_1")).toBe(A);
    await server("billing_sync_subscription", A, sub());
    await expect(server("billing_sync_subscription", B, sub())).rejects.toThrow(/subscription_mismatch/);
    expect(await server("billing_event_begin", "evt_1", "invoice.paid")).toBe(true);
    await server("billing_event_end", "evt_1", null);
    expect(await server("billing_event_begin", "evt_1", "invoice.paid")).toBe(false);
    // A failed event can be tried again.
    expect(await server("billing_event_begin", "evt_2", "invoice.paid")).toBe(true);
    await server("billing_event_end", "evt_2", "boom");
    expect(await server("billing_event_begin", "evt_2", "invoice.paid")).toBe(true);
  });

  it("lets nobody but the server change billing, and each person read only their own ledger", async () => {
    await server("billing_sync_subscription", A, sub());
    const asUser = (user: string, sql: string) => db.psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${user}', true); ${sql}; commit;`);
    for (const call of [
      `select public.billing_sync_subscription('${B}', '{}'::jsonb)`,
      `select public.billing_invoice_paid('${B}', 'in_9', 'max', 0)`,
      `select public.billing_customer('${B}', 'cus_9', 'test')`,
      `select public.billing_set_plan_config('pro', '{}'::jsonb)`,
      `select public.billing_refund('${A}', 're_9', 'pro', 1)`,
      `select * from public.billing_customers`,
      `select * from public.billing_subscriptions`,
      `select * from public.stripe_events`,
      `insert into public.credit_ledger (user_id, kind, micros, source, source_id, balance_after) values ('${B}', 'correction', 1, 'admin', 'x', 1)`,
    ])
      await expect(asUser(B, call)).rejects.toThrow(/permission denied/);
    expect((await asUser(A, "select count(*) from public.credit_ledger")).split("\n").filter(Boolean).pop()).toBe("1");
    expect((await asUser(B, "select count(*) from public.credit_ledger")).split("\n").filter(Boolean).pop()).toBe("0");
  });

  it("changes prices, credits and Stripe price ids without code", async () => {
    await server("billing_set_plan_config", "pro", { monthly_micros: 25 * USD, price_month_cents: 2500, stripe_price_month: "price_ABC" });
    expect(await one("select monthly_micros || ' ' || price_month_cents || ' ' || stripe_price_month from public.billing_plans where id = 'pro'")).toBe(`${25 * USD} 2500 price_ABC`);
    await expect(server("billing_set_plan_config", "gold", {})).rejects.toThrow(/invalid_plan/);
    await expect(server("billing_set_plan_config", "pro", { stripe_price_month: "nope" })).rejects.toThrow(/check constraint/);
  });
});
