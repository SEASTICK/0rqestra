import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import { BillingError, Stripe, checkout, configFrom, handleEvent, portal, verifySignature, webhook, type BillingConfig, type BillingDb, type Payment, type Plan, type StripeSubscription } from "./core";

const PLANS: Plan[] = [
  { id: "free", monthly_micros: 1_000_000, stripe_price_month: null, stripe_price_year: null, available: true },
  { id: "pro", monthly_micros: 20_000_000, stripe_price_month: "price_pro_m", stripe_price_year: "price_pro_y", available: true },
  { id: "max", monthly_micros: 100_000_000, stripe_price_month: "price_max_m", stripe_price_year: null, available: true },
];

const config = (over: Partial<BillingConfig> = {}): BillingConfig => ({ key: "rk_test_abc", webhookSecret: "whsec_test", returnUrl: "https://app.example/app/?settings=billing", acceptEventIds: false, api: "https://stripe.test", now: () => 1_800_000_000_000, ...over });

// Stripe's API as far as billing uses it, in memory. Records every call.
class FakeStripe {
  calls: { method: string; path: string; body: URLSearchParams; headers: Record<string, string> }[] = [];
  objects = new Map<string, Record<string, unknown>>();
  customers = 0;
  fetch = async (url: string, init?: RequestInit): Promise<Response> => {
    const u = new URL(url);
    const method = init?.method ?? "GET";
    const body = new URLSearchParams(typeof init?.body === "string" ? init.body : "");
    this.calls.push({ method, path: u.pathname, body, headers: (init?.headers ?? {}) as Record<string, string> });
    const ok = (data: unknown) => new Response(JSON.stringify(data), { status: 200 });
    if (method === "POST" && u.pathname === "/v1/customers") return ok({ id: `cus_${++this.customers}` });
    if (method === "POST" && u.pathname === "/v1/checkout/sessions") return ok({ id: "cs_1", url: "https://checkout.stripe.com/c/pay/cs_1" });
    if (method === "POST" && u.pathname === "/v1/billing_portal/sessions") return ok({ id: "bps_1", url: "https://billing.stripe.com/p/session/1" });
    if (method === "GET") {
      const id = u.pathname.split("/").pop()!;
      const found = this.objects.get(id);
      if (found) return ok(found);
    }
    return new Response(JSON.stringify({ error: { message: "No such object" } }), { status: 404 });
  };
  event(id: string, type: string, object: Record<string, unknown>, previous?: Record<string, unknown>, livemode = false) {
    this.objects.set(id, { id, type, livemode, data: { object, ...(previous ? { previous_attributes: previous } : {}) } });
  }
}

class FakeDb implements BillingDb {
  links = new Map<string, string>();
  events = new Map<string, "claimed" | "done" | "failed">();
  subs: { user: string; sub: StripeSubscription }[] = [];
  invoices: { user: string; invoice: string; plan: string; start: number }[] = [];
  refunds: { user: string; source: string; plan: string; share: number }[] = [];
  active = new Set<string>();
  plans = async () => PLANS;
  customer = async (user: string, customer: string | null) => {
    const existing = this.links.get(user) ?? null;
    if (!customer) return existing;
    if (existing && existing !== customer) throw new Error("customer_mismatch");
    this.links.set(user, customer);
    return customer;
  };
  userForCustomer = async (customer: string) => [...this.links].find(([, c]) => c === customer)?.[0] ?? null;
  hasActiveSubscription = async (user: string) => this.active.has(user);
  currentPlan = async () => "pro";
  // As billing_event_begin: the first delivery claims the event; a failed one lets it go again.
  eventBegin = async (id: string) => {
    const state = this.events.get(id);
    if (state === "claimed" || state === "done") return false;
    this.events.set(id, "claimed");
    return true;
  };
  eventEnd = async (id: string, error: string | null) => {
    this.events.set(id, error === null ? "done" : "failed");
  };
  syncSubscription = async (user: string, sub: StripeSubscription) => {
    this.subs.push({ user, sub });
  };
  invoicePaid = async (user: string, invoice: string, plan: string, start: number) => {
    this.invoices.push({ user, invoice, plan, start });
  };
  refund = async (user: string, source: string, plan: string, share: number) => {
    this.refunds.push({ user, source, plan, share });
  };
  testers = new Set<string>(["11111111-1111-4111-8111-111111111111"]);
  isTester = async (user: string) => this.testers.has(user);
  payments = new Map<string, { user: string; payment: Payment }>();
  recordPayment = async (user: string, payment: Payment) => {
    if (!this.payments.has(payment.id)) this.payments.set(payment.id, { user, payment });
  };
}

const ann = { id: "11111111-1111-4111-8111-111111111111", email: "ann@example.test" };
const subscription = (over: Record<string, unknown> = {}) => ({
  id: "sub_1",
  customer: "cus_1",
  status: "active",
  metadata: { orqestra_user: ann.id },
  cancel_at_period_end: false,
  items: { data: [{ price: { id: "price_pro_m" }, current_period_start: 1000, current_period_end: 2000 }] },
  ...over,
});

describe("billing configuration", () => {
  it("accepts only test keys and an https return address", () => {
    const env = (vars: Record<string, string>) => (name: string) => vars[name];
    expect(configFrom(env({ STRIPE_SECRET_KEY: "rk_test_x1", BILLING_RETURN_URL: "https://web.example/app/" }))).not.toBeNull();
    expect(configFrom(env({ STRIPE_SECRET_KEY: "sk_test_x1", BILLING_RETURN_URL: "http://localhost:8787/app/" }))).not.toBeNull();
    expect(configFrom(env({ STRIPE_SECRET_KEY: "rk_live_x1", BILLING_RETURN_URL: "https://web.example/app/" }))).toBeNull();
    expect(configFrom(env({ STRIPE_SECRET_KEY: "sk_live_x1", BILLING_RETURN_URL: "https://web.example/app/" }))).toBeNull();
    expect(configFrom(env({ STRIPE_SECRET_KEY: "rk_test_x1", BILLING_RETURN_URL: "http://evil.example/" }))).toBeNull();
    expect(configFrom(env({ BILLING_RETURN_URL: "https://web.example/app/" }))).toBeNull();
  });
});

describe("checkout and portal", () => {
  it("creates one customer and a Checkout page with the server's price, never the client's", async () => {
    const s = new FakeStripe();
    const db = new FakeDb();
    const stripe = new Stripe(config(), s.fetch);
    const r = await checkout(config(), stripe, db, ann, { plan: "pro", interval: "year", price: "price_cheap", success_url: "https://evil.example" });
    expect(r.url).toBe("https://checkout.stripe.com/c/pay/cs_1");
    const session = s.calls.find((c) => c.path === "/v1/checkout/sessions")!;
    expect(session.body.get("line_items[0][price]")).toBe("price_pro_y");
    expect(session.body.get("client_reference_id")).toBe(ann.id);
    expect(session.body.get("mode")).toBe("subscription");
    expect(session.body.get("success_url")).toBe("https://app.example/app/?settings=billing&checkout=done");
    expect(session.headers.authorization).toBe("Bearer rk_test_abc");
    expect(s.calls.find((c) => c.path === "/v1/customers")!.headers["idempotency-key"]).toBe(`orqestra-customer-${ann.id}`);
    // A second checkout uses the same customer.
    await checkout(config(), stripe, db, ann, { plan: "max" });
    expect(s.calls.filter((c) => c.path === "/v1/customers")).toHaveLength(1);
  });

  it("refuses Free, an unknown plan, a plan without a price, and a second subscription", async () => {
    const s = new FakeStripe();
    const db = new FakeDb();
    const stripe = new Stripe(config(), s.fetch);
    for (const body of [{ plan: "free" }, { plan: "gold" }, { plan: "max", interval: "year" }, {}, null])
      await expect(checkout(config(), stripe, db, ann, body)).rejects.toMatchObject({ code: "invalid_plan" });
    db.active.add(ann.id);
    await expect(checkout(config(), stripe, db, ann, { plan: "pro" })).rejects.toMatchObject({ code: "already_subscribed", status: 409 });
    expect(s.calls).toHaveLength(0);
  });

  it("opens the portal only for an account with a customer", async () => {
    const s = new FakeStripe();
    const db = new FakeDb();
    const stripe = new Stripe(config(), s.fetch);
    await expect(portal(config(), stripe, db, ann)).rejects.toMatchObject({ code: "no_subscription" });
    db.links.set(ann.id, "cus_7");
    expect((await portal(config(), stripe, db, ann)).url).toBe("https://billing.stripe.com/p/session/1");
    expect(s.calls[0]!.body.get("customer")).toBe("cus_7");
    expect(s.calls[0]!.body.get("return_url")).toBe("https://app.example/app/?settings=billing");
  });
});

const sign = (payload: string, secret: string, t: number) => `t=${t},v1=${crypto.createHmac("sha256", secret).update(`${t}.${payload}`).digest("hex")}`;

describe("webhook", () => {
  it("checks Stripe's signature and its age", async () => {
    const payload = JSON.stringify({ id: "evt_1" });
    const now = 1_800_000_000_000;
    expect(await verifySignature(payload, sign(payload, "whsec_test", now / 1000), "whsec_test", now)).toBe(true);
    expect(await verifySignature(payload, sign(payload, "whsec_other", now / 1000), "whsec_test", now)).toBe(false);
    expect(await verifySignature(payload + " ", sign(payload, "whsec_test", now / 1000), "whsec_test", now)).toBe(false);
    expect(await verifySignature(payload, sign(payload, "whsec_test", now / 1000 - 600), "whsec_test", now)).toBe(false);
    expect(await verifySignature(payload, null, "whsec_test", now)).toBe(false);
  });

  it("refuses an unsigned event unless local event ids are switched on, and reads the event from Stripe", async () => {
    const s = new FakeStripe();
    const db = new FakeDb();
    s.event("evt_9", "customer.created", {});
    const payload = JSON.stringify({ id: "evt_9", type: "invoice.paid", data: { object: { id: "in_fake" } } });
    await expect(webhook(config(), new Stripe(config(), s.fetch), db, payload, null)).rejects.toMatchObject({ code: "bad_signature" });
    // What the body says about the event is not used: Stripe's copy is a customer.created, which is ignored.
    expect(await webhook(config({ acceptEventIds: true }), new Stripe(config(), s.fetch), db, payload, null)).toBe("ignored");
    const signed = sign(payload, "whsec_test", 1_800_000_000);
    expect(await webhook(config(), new Stripe(config(), s.fetch), db, payload, signed)).toBe("ignored");
  });

  it("takes a customer from Free to Pro: checkout, subscription and the first invoice", async () => {
    const s = new FakeStripe();
    const db = new FakeDb();
    const stripe = new Stripe(config(), s.fetch);
    s.objects.set("cs_1", { id: "cs_1", client_reference_id: ann.id, customer: "cus_1", subscription: "sub_1" });
    s.objects.set("sub_1", subscription());
    s.objects.set("in_1", { id: "in_1", status: "paid", billing_reason: "subscription_create", subscription: "sub_1", lines: { data: [{ period: { start: 1000, end: 2000 } }] } });
    s.event("evt_1", "checkout.session.completed", { id: "cs_1" });
    s.event("evt_2", "invoice.paid", { id: "in_1" });
    // The invoice may arrive first: it reads the subscription from Stripe itself.
    expect(await handleEvent(stripe, db, "evt_2")).toBe("credits for pro");
    expect(await handleEvent(stripe, db, "evt_1")).toBe("linked");
    expect(db.links.get(ann.id)).toBe("cus_1");
    expect(db.invoices).toEqual([{ user: ann.id, invoice: "in_1", plan: "pro", start: 1000 }]);
    expect(db.subs.at(-1)!.sub).toMatchObject({ id: "sub_1", plan: "pro", interval: "month", status: "active", period_start: 1000, period_end: 2000 });
    // Stripe sends events again: nothing more happens.
    expect(await handleEvent(stripe, db, "evt_2")).toBe("already handled");
    expect(db.invoices).toHaveLength(1);
  });

  it("gives no month's credits for an invoice for a change of plan, and follows renewal and cancellation", async () => {
    const s = new FakeStripe();
    const db = new FakeDb();
    const stripe = new Stripe(config(), s.fetch);
    db.links.set(ann.id, "cus_1");
    s.objects.set("sub_1", subscription({ items: { data: [{ price: { id: "price_max_m" }, current_period_start: 1000, current_period_end: 2000 }] } }));
    s.objects.set("in_2", { id: "in_2", status: "paid", billing_reason: "subscription_update", parent: { subscription_details: { subscription: "sub_1" } } });
    s.objects.set("in_3", { id: "in_3", status: "paid", billing_reason: "subscription_cycle", parent: { subscription_details: { subscription: "sub_1" } }, lines: { data: [{ period: { start: 2000 } }] } });
    s.event("evt_3", "customer.subscription.updated", { id: "sub_1" });
    s.event("evt_4", "invoice.paid", { id: "in_2" });
    s.event("evt_5", "invoice.paid", { id: "in_3" });
    expect(await handleEvent(stripe, db, "evt_3")).toBe("subscription active max");
    expect(await handleEvent(stripe, db, "evt_4")).toBe("invoice subscription_update: no credits");
    expect(await handleEvent(stripe, db, "evt_5")).toBe("credits for max");
    expect(db.invoices.map((i) => [i.invoice, i.plan, i.start])).toEqual([["in_3", "max", 2000]]);
    // Cancelled in the portal, at the end of the period, then ended.
    s.objects.set("sub_1", subscription({ cancel_at_period_end: true }));
    s.event("evt_6", "customer.subscription.updated", { id: "sub_1" });
    await handleEvent(stripe, db, "evt_6");
    expect(db.subs.at(-1)!.sub.cancel_at_period_end).toBe(true);
    s.objects.set("sub_1", subscription({ status: "canceled" }));
    s.event("evt_7", "customer.subscription.deleted", { id: "sub_1" });
    expect(await handleEvent(stripe, db, "evt_7")).toBe("subscription canceled pro");
  });

  it("follows a failed payment, and takes back the refunded share of the credits", async () => {
    const s = new FakeStripe();
    const db = new FakeDb();
    const stripe = new Stripe(config(), s.fetch);
    db.links.set(ann.id, "cus_1");
    s.objects.set("sub_1", subscription({ status: "past_due" }));
    s.objects.set("in_4", { id: "in_4", status: "open", subscription: "sub_1" });
    s.event("evt_8", "invoice.payment_failed", { id: "in_4" });
    expect(await handleEvent(stripe, db, "evt_8")).toBe("payment failed, subscription past_due");
    s.objects.set("ch_1", { id: "ch_1", customer: "cus_1", amount: 2000, amount_refunded: 1500 });
    s.event("evt_9", "charge.refunded", { id: "ch_1" }, { amount_refunded: 500 });
    expect(await handleEvent(stripe, db, "evt_9")).toBe("credits taken back");
    expect(db.refunds).toEqual([{ user: ann.id, source: "refund:ch_1:1500", plan: "pro", share: 0.5 }]);
  });

  it("refuses a price that is not one of Orqestra's plans, a live event and a bad event id, and can try a failed event again", async () => {
    const s = new FakeStripe();
    const db = new FakeDb();
    const stripe = new Stripe(config(), s.fetch);
    s.objects.set("sub_1", subscription({ items: { data: [{ price: { id: "price_someone_else" }, current_period_start: 1, current_period_end: 2 }] } }));
    s.event("evt_10", "customer.subscription.created", { id: "sub_1" });
    await expect(handleEvent(stripe, db, "evt_10")).rejects.toMatchObject({ code: "unknown_price" });
    expect(db.subs).toHaveLength(0);
    s.objects.set("sub_1", subscription());
    expect(await handleEvent(stripe, db, "evt_10")).toBe("subscription active pro");
    s.event("evt_11", "invoice.paid", { id: "in_x" }, undefined, true);
    await expect(handleEvent(stripe, db, "evt_11")).rejects.toMatchObject({ code: "live_event" });
    await expect(handleEvent(stripe, db, "../v1/customers")).rejects.toBeInstanceOf(BillingError);
  });
});

describe("payments before the beta", () => {
  it("opens Checkout in test mode only for testers, and asks Stripe for nothing otherwise", async () => {
    const s = new FakeStripe();
    const db = new FakeDb();
    db.testers.clear();
    await expect(checkout(config(), new Stripe(config(), s.fetch), db, ann, { plan: "pro" })).rejects.toMatchObject({ status: 403, code: "testers_only" });
    expect(s.calls).toHaveLength(0);
  });

  it("gives a double click the same Checkout page (one idempotency key for ten minutes)", async () => {
    const s = new FakeStripe();
    const db = new FakeDb();
    let t = 1_800_000_000_000;
    const c = config({ now: () => t });
    await checkout(c, new Stripe(c, s.fetch), db, ann, { plan: "pro" });
    await checkout(c, new Stripe(c, s.fetch), db, ann, { plan: "pro" });
    t += 11 * 60_000;
    await checkout(c, new Stripe(c, s.fetch), db, ann, { plan: "pro" });
    const keys = s.calls.filter((x) => x.path === "/v1/checkout/sessions").map((x) => x.headers["idempotency-key"]);
    expect(keys[0]).toMatch(/^orqestra-checkout-11111111-1111-4111-8111-111111111111-pro-month-\d+$/);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
    // The customer is made once, with its own key.
    expect(s.calls.filter((x) => x.path === "/v1/customers").map((x) => x.headers["idempotency-key"])).toEqual([`orqestra-customer-${ann.id}`]);
  });

  it("records the money paid once per invoice, upgrades included, and a refund as negative", async () => {
    const s = new FakeStripe();
    const db = new FakeDb();
    const stripe = new Stripe(config(), s.fetch);
    db.links.set(ann.id, "cus_1");
    s.objects.set("sub_1", subscription());
    s.objects.set("in_1", { id: "in_1", status: "paid", amount_paid: 2000, currency: "usd", livemode: false, status_transitions: { paid_at: 1500 }, billing_reason: "subscription_create", subscription: "sub_1", lines: { data: [{ period: { start: 1000 } }] } });
    s.objects.set("in_2", { id: "in_2", status: "paid", amount_paid: 6400, currency: "usd", billing_reason: "subscription_update", subscription: "sub_1" });
    s.objects.set("in_0", { id: "in_0", status: "paid", amount_paid: 0, currency: "usd", billing_reason: "subscription_cycle", subscription: "sub_1" });
    s.event("evt_a", "invoice.paid", { id: "in_1" });
    s.event("evt_a2", "invoice.paid", { id: "in_1" });
    s.event("evt_b", "invoice.paid", { id: "in_2" });
    s.event("evt_c", "invoice.paid", { id: "in_0" });
    await handleEvent(stripe, db, "evt_a");
    await handleEvent(stripe, db, "evt_a2");
    await handleEvent(stripe, db, "evt_b");
    await handleEvent(stripe, db, "evt_c");
    expect([...db.payments.values()].map((p) => p.payment)).toEqual([
      { id: "in_1", kind: "invoice", amount_cents: 2000, currency: "usd", mode: "test", plan: "pro", paid_at: 1500 },
      expect.objectContaining({ id: "in_2", amount_cents: 6400 }),
    ]);
    s.objects.set("ch_1", { id: "ch_1", customer: "cus_1", amount: 2000, amount_refunded: 2000, currency: "usd" });
    s.event("evt_r", "charge.refunded", { id: "ch_1" }, { amount_refunded: 0 });
    await handleEvent(stripe, db, "evt_r");
    expect(db.payments.get("refund:ch_1:2000")!.payment).toMatchObject({ kind: "refund", amount_cents: -2000 });
    expect(db.refunds).toEqual([{ user: ann.id, source: "refund:ch_1:2000", plan: "pro", share: 1 }]);
  });

  it("applies an event once when Stripe delivers it twice at the same moment", async () => {
    const s = new FakeStripe();
    const db = new FakeDb();
    const stripe = new Stripe(config(), s.fetch);
    db.links.set(ann.id, "cus_1");
    s.objects.set("sub_1", subscription());
    s.objects.set("in_1", { id: "in_1", status: "paid", amount_paid: 2000, currency: "usd", billing_reason: "subscription_create", subscription: "sub_1" });
    s.event("evt_twice", "invoice.paid", { id: "in_1" });
    const results = await Promise.all([handleEvent(stripe, db, "evt_twice"), handleEvent(stripe, db, "evt_twice")]);
    expect(results.sort()).toEqual(["already handled", "credits for pro"]);
    expect(db.invoices).toHaveLength(1);
  });

  it("follows a renewal that fails, is retried and then paid", async () => {
    const s = new FakeStripe();
    const db = new FakeDb();
    const stripe = new Stripe(config(), s.fetch);
    db.links.set(ann.id, "cus_1");
    s.objects.set("sub_1", subscription({ status: "past_due" }));
    s.objects.set("in_5", { id: "in_5", status: "open", billing_reason: "subscription_cycle", subscription: "sub_1" });
    s.event("evt_f", "invoice.payment_failed", { id: "in_5" });
    expect(await handleEvent(stripe, db, "evt_f")).toBe("payment failed, subscription past_due");
    expect(db.invoices).toHaveLength(0);
    s.objects.set("sub_1", subscription({ items: { data: [{ price: { id: "price_pro_m" }, current_period_start: 2000, current_period_end: 3000 }] } }));
    s.objects.set("in_5", { id: "in_5", status: "paid", amount_paid: 2000, currency: "usd", billing_reason: "subscription_cycle", subscription: "sub_1" });
    s.event("evt_p", "invoice.paid", { id: "in_5" });
    expect(await handleEvent(stripe, db, "evt_p")).toBe("credits for pro");
    expect(db.invoices).toEqual([{ user: ann.id, invoice: "in_5", plan: "pro", start: 2000 }]);
    expect(db.subs.at(-1)!.sub.status).toBe("active");
  });
});
