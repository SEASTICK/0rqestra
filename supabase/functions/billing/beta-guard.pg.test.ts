// The protections before the private beta (supabase/migrations/20261213100000_beta_guard.sql) against a real
// PostgreSQL with every migration applied: free credits, Stripe's test mode, events delivered twice at once,
// payments at the same time, the record of money paid, the admin panel's functions and the public prices.
//   PG_BIN=/usr/lib/postgresql/16/bin PG_PORT=55433 npx vitest run supabase/functions/billing/beta-guard.pg.test.ts
import { randomUUID } from "node:crypto";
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
const billing = async (user: string) => (await h.rpcAs(db.psql, user)("my_ai_billing", {})) as Record<string, unknown>;
const newUser = async (email: string, confirmed = true) => {
  const id = randomUUID();
  await db.psql(`insert into auth.users (id, email, email_confirmed_at) values ('${id}', ${q(email)}, ${confirmed ? "now()" : "null"})`);
  return id;
};
const asUser = (user: string | null, sql: string) =>
  db.psql(`begin; set local role ${user ? "authenticated" : "anon"}; select set_config('request.jwt.claim.sub', '${user ?? ""}', true); ${sql}; commit;`);
const lastLine = (out: string) => out.split(/\r?\n/).filter(Boolean).pop() ?? "";

describe.skipIf(!enabled)("beta protections in PostgreSQL", () => {
  beforeAll(async () => {
    h = (await import(pathToFileURL(path.resolve("supabase/tests/local/pg-harness.mjs")).href)) as Harness;
    db = await h.createDatabase("orqestra_beta_guard_test");
    A = h.USERS.a;
    B = h.USERS.b;
  }, 120_000);
  afterAll(async () => {
    await db?.drop();
  });
  beforeEach(async () => {
    await db.psql(`delete from public.credit_ledger; delete from public.billing_subscriptions; delete from public.billing_customers;
      delete from public.stripe_events; delete from public.billing_accounts; delete from public.billing_payments; delete from public.billing_testers;
      delete from public.free_credit_claims; delete from private.admins; delete from private.admin_log;
      delete from auth.users where email like '%@beta.test' or email like '%@gmail.com' or email like '%@mailinator.com';
      update public.gateway_limits set free_claims_per_day = 200, prices_final = false;`);
  });

  describe("free credits", () => {
    it("gives Free's credits once per mailbox: a +tag or Gmail's dots make no second allowance", async () => {
      const first = await newUser("ann.lee@gmail.com");
      const tagged = await newUser("annlee+2@gmail.com");
      const googlemail = await newUser("Ann.Lee@googlemail.com");
      expect((await billing(first)).balance_micros).toBe(1 * USD);
      for (const other of [tagged, googlemail]) {
        const b = await billing(other);
        expect(b).toMatchObject({ balance_micros: 0, free_hold: "duplicate" });
      }
      expect(await one("select private.email_key('A.n.n+x@GoogleMail.com')")).toBe("ann@gmail.com");
      expect(await one("select private.email_key('a.b+c@beta.test')")).toBe("a.b@beta.test");
    });

    it("waits for a confirmed address, then gives the credits", async () => {
      const u = await newUser("late@beta.test", false);
      expect(await billing(u)).toMatchObject({ balance_micros: 0, free_hold: "unconfirmed" });
      await db.psql(`update auth.users set email_confirmed_at = now() where id = '${u}'`);
      expect(await billing(u)).toMatchObject({ balance_micros: 1 * USD, free_hold: null });
    });

    it("gives nothing to throwaway domains, and an admin can add a domain", async () => {
      const u = await newUser("bot@mailinator.com");
      expect(await billing(u)).toMatchObject({ balance_micros: 0, free_hold: "blocked_domain" });
      expect(await one(`select public.hook_before_user_created('{"user":{"email":"x@mailinator.com"}}'::jsonb)::text`)).toContain("permanent e-mail");
      expect(await one(`select public.hook_before_user_created('{"user":{"email":"x@beta.test"}}'::jsonb)::text`)).toBe("{}");
    });

    it("stops new allowances at the day's limit, and gives them when the day has passed", async () => {
      await db.psql("update public.gateway_limits set free_claims_per_day = (select count(*) + 2 from public.free_credit_claims where claimed_at > now() - interval '1 day')");
      const made = [];
      for (let i = 0; i < 4; i += 1) made.push(await newUser(`day${i}@beta.test`));
      const holds = [];
      for (const u of made) holds.push((await billing(u)).free_hold);
      expect(holds).toEqual([null, null, "daily_limit", "daily_limit"]);
      await db.psql("update public.free_credit_claims set claimed_at = now() - interval '25 hours'");
      expect(await billing(made[2]!)).toMatchObject({ balance_micros: 1 * USD, free_hold: null });
    });

    it("gives one allowance when many accounts for one mailbox ask at the same moment", async () => {
      const users = [];
      for (let i = 0; i < 6; i += 1) users.push(await newUser(`race${i ? `+${i}` : ""}@beta.test`));
      await Promise.all(users.map((u) => billing(u)));
      expect(await one(`select count(*) from public.billing_accounts where user_id in (${users.map(q).join(",")}) and balance_micros > 0`)).toBe("1");
      expect(await one("select count(*) from public.free_credit_claims where email_key = 'race@beta.test'")).toBe("1");
    });

    it("keeps a held free account at 0 when the month turns, but a paid plan works as before", async () => {
      const dup = await newUser("twin@beta.test");
      const twin = await newUser("twin+1@beta.test");
      await billing(dup);
      await billing(twin);
      await db.psql(`update public.billing_accounts set period_start = now() - interval '40 days' where user_id = '${twin}'`);
      expect(await billing(twin)).toMatchObject({ balance_micros: 0, free_hold: "duplicate" });
      await db.psql(`insert into public.billing_testers (user_id) values ('${twin}')`);
      await server("billing_sync_subscription", twin, sub({ id: "sub_twin", customer: "cus_twin" }));
      await server("billing_invoice_paid", twin, "in_twin", "pro", now() - 60);
      expect(await balance(twin)).toBe(20 * USD);
      // When it ends, the held account goes to 0, not to Free's credits.
      await server("billing_sync_subscription", twin, sub({ id: "sub_twin", customer: "cus_twin", status: "canceled" }));
      expect(await balance(twin)).toBe(0);
    });

    it("keeps the credits of accounts that existed before the migration (their addresses are claimed)", async () => {
      // The harness's users are made after the migrations; the backfill is checked by the deploy block test instead.
      expect(await one("select count(*) from information_schema.columns where table_name = 'billing_accounts' and column_name = 'free_hold'")).toBe("1");
    });
  });

  describe("Stripe's test mode", () => {
    it("gives no plan and no credits to someone who is not a tester, and the admin panel shows it", async () => {
      await server("billing_customer", A, "cus_1", "test");
      await server("billing_sync_subscription", A, sub());
      const paid = await server<Record<string, unknown>>("billing_invoice_paid", A, "in_1", "pro", now() - 60);
      expect(paid.credits).toBe("not_allowed");
      expect(await plan(A)).toBe("free");
      expect(await balance(A)).toBe(1 * USD);
      expect(await one("select count(*) from public.billing_subscriptions")).toBe("1");
      // Once a tester, the next event gives the plan.
      await db.psql(`insert into private.admins (user_id) values ('${B}')`);
      await h.rpcAs(db.psql, B)("admin_set_tester", { p_user: A, p_on: true });
      await server("billing_sync_subscription", A, sub());
      expect(await plan(A)).toBe("pro");
      expect(await one("select action from private.admin_log")).toBe("set_tester");
    });

    it("is answered by billing_is_tester for the billing function only", async () => {
      await db.psql(`insert into public.billing_testers (user_id) values ('${A}')`);
      expect(await server("billing_is_tester", A)).toBe(true);
      expect(await server("billing_is_tester", B)).toBe(false);
      await expect(asUser(B, `select public.billing_is_tester('${B}')`)).rejects.toThrow(/permission denied/);
    });

    it("lets no ordinary person make themselves a tester, an admin, or give themselves credits", async () => {
      for (const sql of [
        `insert into public.billing_testers (user_id) values ('${B}')`,
        `insert into private.admins (user_id) values ('${B}')`,
        `select public.admin_set_tester('${B}', true)`,
        `select public.admin_hold_free('${A}', true)`,
        `select public.admin_block_domain('beta.test')`,
        `select public.admin_overview(30)`,
        `select public.admin_users(null, 10, 0)`,
        `select public.admin_user('${A}')`,
        `select public.billing_record_payment('${B}', '{}'::jsonb)`,
        `update public.billing_accounts set balance_micros = 999 where user_id = '${B}'`,
        `insert into public.free_credit_claims (email_key, user_id) values ('x', '${B}')`,
        `select public.gateway_account('${B}')`,
        `update public.gateway_limits set free_claims_per_day = 100000`,
      ])
        await expect(asUser(B, sql)).rejects.toThrow(/permission denied|not_admin/);
    });
  });

  describe("payments at the same time", () => {
    beforeEach(async () => {
      await db.psql(`insert into public.billing_testers (user_id) values ('${A}'), ('${B}')`);
    });

    it("handles an event once when Stripe delivers it twice at the same moment", async () => {
      const begun = await Promise.all([1, 2, 3, 4].map(() => server("billing_event_begin", "evt_same", "invoice.paid")));
      expect(begun.filter((x) => x === true)).toHaveLength(1);
      await server("billing_event_end", "evt_same", null);
      expect(await server("billing_event_begin", "evt_same", "invoice.paid")).toBe(false);
      // A failed delivery lets the next one try again; an abandoned claim is free after two minutes.
      expect(await server("billing_event_begin", "evt_fail", "invoice.paid")).toBe(true);
      await server("billing_event_end", "evt_fail", "boom");
      expect(await server("billing_event_begin", "evt_fail", "invoice.paid")).toBe(true);
      expect(await server("billing_event_begin", "evt_fail", "invoice.paid")).toBe(false);
      await db.psql("update public.stripe_events set claimed_at = now() - interval '3 minutes' where id = 'evt_fail'");
      expect(await server("billing_event_begin", "evt_fail", "invoice.paid")).toBe(true);
    });

    it("gives an invoice's credits once when it is applied many times at once", async () => {
      await server("billing_sync_subscription", A, sub());
      await db.psql(`update public.billing_accounts set balance_micros = 3000000 where user_id = '${A}'`);
      await Promise.all([1, 2, 3, 4, 5].map(() => server("billing_invoice_paid", A, "in_race", "pro", now() - 60)));
      expect(await balance(A)).toBe(20 * USD);
      expect(await one("select count(*) from public.credit_ledger where source_id = 'in_race'")).toBe("1");
    });

    it("keeps two people's payments apart when they pay at the same moment", async () => {
      await Promise.all([
        server("billing_sync_subscription", A, sub({ id: "sub_a", customer: "cus_a" })),
        server("billing_sync_subscription", B, sub({ id: "sub_b", customer: "cus_b", plan: "max" })),
      ]);
      await Promise.all([
        server("billing_invoice_paid", A, "in_a", "pro", now() - 60),
        server("billing_invoice_paid", B, "in_b", "max", now() - 60),
      ]);
      expect([await plan(A), await balance(A), await plan(B), await balance(B)]).toEqual(["pro", 20 * USD, "max", 100 * USD]);
    });

    it("gives the credits of one plan when someone ends up with two subscriptions, and the admin panel flags it", async () => {
      await server("billing_sync_subscription", A, sub({ id: "sub_1" }));
      await server("billing_sync_subscription", A, sub({ id: "sub_2" }));
      await server("billing_invoice_paid", A, "in_1", "pro", now() - 60);
      await server("billing_invoice_paid", A, "in_2", "pro", now() - 60);
      expect(await balance(A)).toBe(20 * USD);
      await db.psql(`insert into private.admins (user_id) values ('${B}')`);
      const o = (await h.rpcAs(db.psql, B)("admin_overview", { p_days: 30 })) as { alerts: { two_active_subscriptions: string[] } };
      expect(o.alerts.two_active_subscriptions).toEqual([A]);
    });

    it("keeps the plan while a failed payment is retried, and goes to Free when Stripe gives up", async () => {
      await server("billing_sync_subscription", A, sub());
      await server("billing_invoice_paid", A, "in_1", "pro", now() - 60);
      await server("billing_sync_subscription", A, sub({ status: "past_due" }));
      expect(await plan(A)).toBe("pro");
      await server("billing_sync_subscription", A, sub({ status: "unpaid" }));
      expect(await plan(A)).toBe("free");
      expect(await balance(A)).toBe(1 * USD);
    });
  });

  describe("money and the admin panel", () => {
    it("records each payment and refund once, and the overview counts revenue, AI cost and margin", async () => {
      await db.psql(`insert into public.billing_testers (user_id) values ('${A}'); insert into private.admins (user_id) values ('${B}')`);
      await server("billing_sync_subscription", A, sub());
      expect(await server("billing_record_payment", A, { id: "in_1", kind: "invoice", amount_cents: 2000, currency: "usd", mode: "test", plan: "pro", paid_at: now() })).toBe(true);
      expect(await server("billing_record_payment", A, { id: "in_1", kind: "invoice", amount_cents: 2000, currency: "usd", mode: "test", plan: "pro", paid_at: now() })).toBe(false);
      await server("billing_record_payment", A, { id: "refund:ch_1:500", kind: "refund", amount_cents: -500, currency: "usd", mode: "test", plan: "pro", paid_at: now() });
      await db.psql(`insert into public.ai_usage (user_id, provider, model, provider_cost_micros, charged_micros, outcome) values ('${A}', 'anthropic', 'claude-test', 3000000, 4500000, 'ok')`);
      const o = (await h.rpcAs(db.psql, B)("admin_overview", { p_days: 7 })) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
      expect(o.revenue.by_currency.usd).toEqual({ paid_cents: 2000, refunded_cents: -500, net_cents: 1500 });
      expect(o.ai).toMatchObject({ provider_cost_micros: 3 * USD, charged_micros: 4.5 * USD, requests: 1 });
      expect(o.margin).toMatchObject({ revenue_usd_cents: 1500, ai_cost_usd_cents: 300, margin_usd_cents: 1200, margin_percent: 80 });
      expect(o.subscriptions.mrr_cents).toEqual({ usd: 2000 });
      expect(o.daily).toHaveLength(7);
      expect(o.per_plan.find((p: { plan: string }) => p.plan === "pro")).toMatchObject({ users: 1, revenue_cents: 1500, ai_cost_micros: 3 * USD, margin_usd_cents: 1200 });
      const list = (await h.rpcAs(db.psql, B)("admin_users", { p_search: "edwin", p_limit: 10, p_offset: 0 })) as Record<string, unknown>[];
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({ id: A, plan: "pro", tester: true, subscription: "active", paid_cents: 1500, ai_cost_30d_micros: 3 * USD });
      const one_ = (await h.rpcAs(db.psql, B)("admin_user", { p_user: A })) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
      expect(one_.payments).toHaveLength(2);
      expect(one_.usage[0]).toMatchObject({ model: "claude-test", requests: 1 });
    });

    it("lets an admin hold an abuser's free credits, and give them back", async () => {
      await db.psql(`insert into private.admins (user_id) values ('${B}')`);
      const u = await newUser("abuser@beta.test");
      await billing(u);
      expect(await h.rpcAs(db.psql, B)("admin_hold_free", { p_user: u, p_hold: true })).toEqual({ free_hold: "admin", balance_micros: 0 });
      expect(await billing(u)).toMatchObject({ balance_micros: 0, free_hold: "admin" });
      expect(await h.rpcAs(db.psql, B)("admin_hold_free", { p_user: u, p_hold: false })).toEqual({ free_hold: null, balance_micros: 1 * USD });
      expect(await billing(u)).toMatchObject({ balance_micros: 1 * USD, free_hold: null });
    });
  });

  describe("public prices", () => {
    it("shows the plans on offer to anyone, signed out too, with whether the prices are final", async () => {
      const out = JSON.parse(lastLine(await asUser(null, "select public.public_plans()::text")));
      expect(out.prices_final).toBe(false);
      expect(out.plans.map((p: { id: string }) => p.id)).toEqual(["free", "pro", "max", "business"]);
      expect(out.plans[1]).toEqual({ id: "pro", name: "Pro", monthly_micros: 20 * USD, price_month_cents: 2000, price_year_cents: 20000, currency: "usd", requests_per_minute: 60, max_open_requests: 20 });
      // Nothing private: no Stripe price ids.
      await server("billing_set_plan_config", "pro", { stripe_price_month: "price_Secret1" });
      expect(JSON.stringify(JSON.parse(lastLine(await asUser(null, "select public.public_plans()::text"))))).not.toContain("price_Secret1");
      await server("billing_set_plan_config", "pro", { stripe_price_month: null });
      await server("billing_set_plan_config", "max", { available: false });
      const after = JSON.parse(lastLine(await asUser(null, "select public.public_plans()::text")));
      expect(after.plans.map((p: { id: string }) => p.id)).toEqual(["free", "pro", "business"]);
      await server("billing_set_plan_config", "max", { available: true });
      expect((await billing(A)).prices_final).toBe(false);
    });
  });
});
