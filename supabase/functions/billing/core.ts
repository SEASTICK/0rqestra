// Orqestra billing with Stripe: the logic of the billing Edge Function (index.ts), with Stripe and the database passed
// in so it can be tested without either. Test mode only: a live key is refused.
//
//   POST …/billing/checkout  {plan, interval}  signed in: a Stripe Checkout page for that plan (its URL)
//   POST …/billing/portal                      signed in: the Stripe Customer Portal (change plan or card, cancel)
//   POST …/billing/webhook                     Stripe: an event (signature checked)
//
// Rules (docs/betalning.md):
//   - The app says only which plan it wants. Prices, the customer and the return address come from the server.
//   - Credits are given by the database functions from what Stripe has now: every event is fetched again from
//     Stripe's Events API, and the subscription, invoice or charge it is about is read from Stripe, never only from
//     the event. An event is handled once (stripe_events), and each invoice gives credits once (credit_ledger).
//   - The return page after paying never gives credits.
//   - In test mode only testers (billing_testers) may open Checkout, and the database gives credits only to them, so a
//     test card cannot buy real AI use on Commercial.
//   - Every invoice paid and every refund is recorded once (billing_payments), for the admin panel's revenue.
//   - Nothing here refunds, changes prices or products, or cancels: that is done in Stripe by an admin.

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface Plan {
  id: string;
  monthly_micros: number;
  stripe_price_month: string | null;
  stripe_price_year: string | null;
  available: boolean;
}

export interface StripeSubscription {
  id: string;
  customer: string;
  plan: string;
  interval: "month" | "year";
  status: string;
  period_start: number;
  period_end: number;
  cancel_at_period_end: boolean;
}

export interface BillingDb {
  plans(): Promise<Plan[]>;
  // The account's Stripe customer; with `customer`, links it (once; another one is refused).
  customer(user: string, customer: string | null): Promise<string | null>;
  userForCustomer(customer: string): Promise<string | null>;
  hasActiveSubscription(user: string): Promise<boolean>;
  currentPlan(user: string): Promise<string>;
  eventBegin(id: string, type: string): Promise<boolean>;
  eventEnd(id: string, error: string | null): Promise<void>;
  syncSubscription(user: string, sub: StripeSubscription): Promise<unknown>;
  invoicePaid(user: string, invoice: string, plan: string, periodStart: number): Promise<unknown>;
  refund(user: string, source: string, plan: string, share: number): Promise<unknown>;
  isTester(user: string): Promise<boolean>;
  recordPayment(user: string, payment: Payment): Promise<unknown>;
}

// Money paid or given back, in the currency's smallest unit (a refund is negative).
export interface Payment {
  id: string;
  kind: "invoice" | "refund";
  amount_cents: number;
  currency: string;
  mode: "test" | "live";
  plan: string | null;
  paid_at: number;
}

export interface BillingConfig {
  key: string;
  webhookSecret: string | null;
  // Where Checkout and the portal send the person back (the app's settings), set on the server.
  returnUrl: string;
  // Local testing without a public address: an unsigned {"id": "evt_…"} is accepted, as the event is read from Stripe.
  acceptEventIds: boolean;
  api: string;
  now: () => number;
}

export class BillingError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

// Only test keys (secret or restricted) are accepted until Philip switches payments on.
export function configFrom(env: (name: string) => string | undefined): BillingConfig | null {
  const key = env("STRIPE_SECRET_KEY") ?? "";
  const returnUrl = env("BILLING_RETURN_URL") ?? "";
  if (!/^(sk|rk)_test_[A-Za-z0-9]+$/.test(key) || !/^https:\/\/[^\s]+$|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/[^\s]*$/.test(returnUrl)) return null;
  return {
    key,
    webhookSecret: env("STRIPE_WEBHOOK_SECRET") || null,
    returnUrl,
    acceptEventIds: env("BILLING_ACCEPT_EVENT_IDS") === "true",
    api: env("STRIPE_API_BASE") || "https://api.stripe.com",
    now: () => Date.now(),
  };
}

type Obj = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const idOf = (v: unknown): string | null => str(v) ?? str(obj(v).id);
const firstItem = (list: unknown): Obj => obj((obj(list).data as unknown[] | undefined)?.[0]);

function form(params: Record<string, string | number | boolean | undefined>): string {
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined) body.append(k, String(v));
  return body.toString();
}

export class Stripe {
  constructor(
    private readonly config: BillingConfig,
    private readonly fetchImpl: Fetch,
  ) {}

  async get(path: string, query: Record<string, string> = {}): Promise<Obj> {
    const qs = new URLSearchParams(query).toString();
    return this.call("GET", `${path}${qs ? `?${qs}` : ""}`);
  }

  async post(path: string, params: Record<string, string | number | boolean | undefined>, idempotencyKey?: string): Promise<Obj> {
    return this.call("POST", path, form(params), idempotencyKey);
  }

  private async call(method: string, path: string, body?: string, idempotencyKey?: string): Promise<Obj> {
    const headers: Record<string, string> = { authorization: `Bearer ${this.config.key}` };
    if (body !== undefined) headers["content-type"] = "application/x-www-form-urlencoded";
    if (idempotencyKey) headers["idempotency-key"] = idempotencyKey;
    const res = await this.fetchImpl(`${this.config.api}${path}`, { method, headers, ...(body !== undefined ? { body } : {}) });
    const text = await res.text();
    let data: Obj = {};
    try {
      data = obj(JSON.parse(text));
    } catch {
      /* not JSON */
    }
    if (!res.ok) {
      const message = str(obj(data.error).message) ?? `Stripe answered ${res.status}.`;
      throw new BillingError(res.status === 404 ? 404 : 502, "stripe_error", message);
    }
    return data;
  }
}

// Stripe-Signature: t=<seconds>,v1=<hex hmac of "t.payload">. Five minutes of tolerance, as Stripe's libraries use.
export async function verifySignature(payload: string, header: string | null, secret: string, nowMs: number): Promise<boolean> {
  if (!header) return false;
  const parts = header.split(",").map((p) => p.split("=", 2) as [string, string]);
  const t = Number(parts.find(([k]) => k === "t")?.[1]);
  const signatures = parts.filter(([k]) => k === "v1").map(([, v]) => v);
  if (!Number.isFinite(t) || !signatures.length || Math.abs(nowMs / 1000 - t) > 300) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${payload}`)));
  const expected = [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
  return signatures.some((s) => s.length === expected.length && timingSafeEqual(s, expected));
}

function timingSafeEqual(a: string, b: string): boolean {
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function priceFor(plans: Plan[], plan: string, interval: string): string {
  const p = plans.find((x) => x.id === plan && x.available);
  const price = interval === "year" ? p?.stripe_price_year : interval === "month" ? p?.stripe_price_month : null;
  if (!p || p.id === "free" || !price) throw new BillingError(400, "invalid_plan", "That plan cannot be bought.");
  return price;
}

function planForPrice(plans: Plan[], price: string | null): { plan: string; interval: "month" | "year" } | null {
  for (const p of plans) {
    if (price && p.stripe_price_month === price) return { plan: p.id, interval: "month" };
    if (price && p.stripe_price_year === price) return { plan: p.id, interval: "year" };
  }
  return null;
}

export interface Person {
  id: string;
  email: string | null;
}

async function customerFor(stripe: Stripe, db: BillingDb, person: Person): Promise<string> {
  const existing = await db.customer(person.id, null);
  if (existing) return existing;
  // One customer per account even when two requests race: Stripe returns the same customer for the same key.
  const created = await stripe.post("/v1/customers", { email: person.email ?? undefined, "metadata[orqestra_user]": person.id }, `orqestra-customer-${person.id}`);
  const id = str(created.id);
  if (!id) throw new BillingError(502, "stripe_error", "Stripe did not create a customer.");
  return (await db.customer(person.id, id)) ?? id;
}

export async function checkout(config: BillingConfig, stripe: Stripe, db: BillingDb, person: Person, body: unknown): Promise<{ url: string }> {
  const b = obj(body);
  const plan = str(b.plan);
  const interval = str(b.interval) ?? "month";
  if (!plan) throw new BillingError(400, "invalid_plan", "Choose a plan.");
  const price = priceFor(await db.plans(), plan, interval);
  if (testMode(config) && !(await db.isTester(person.id))) {
    throw new BillingError(403, "testers_only", "Payments are in test mode. Only invited testers can subscribe for now.");
  }
  // A second subscription would be paid twice: a change of plan goes through the portal.
  if (await db.hasActiveSubscription(person.id)) throw new BillingError(409, "already_subscribed", "You already have a subscription. Change it under Manage subscription.");
  const customer = await customerFor(stripe, db, person);
  const session = await stripe.post("/v1/checkout/sessions", {
    mode: "subscription",
    customer,
    client_reference_id: person.id,
    "line_items[0][price]": price,
    "line_items[0][quantity]": 1,
    "subscription_data[metadata][orqestra_user]": person.id,
    "metadata[orqestra_user]": person.id,
    success_url: `${config.returnUrl}${config.returnUrl.includes("?") ? "&" : "?"}checkout=done`,
    cancel_url: `${config.returnUrl}${config.returnUrl.includes("?") ? "&" : "?"}checkout=cancelled`,
    // A double click, or the web and desktop app at once, get the same page for ten minutes, not two to pay.
  }, `orqestra-checkout-${person.id}-${plan}-${interval}-${Math.floor(config.now() / 600_000)}`);
  const url = str(session.url);
  if (!url || !url.startsWith("https://")) throw new BillingError(502, "stripe_error", "Stripe did not return a checkout page.");
  return { url };
}

export const testMode = (config: BillingConfig) => /^(sk|rk)_test_/.test(config.key);

export async function portal(config: BillingConfig, stripe: Stripe, db: BillingDb, person: Person): Promise<{ url: string }> {
  const customer = await db.customer(person.id, null);
  if (!customer) throw new BillingError(404, "no_subscription", "There is no subscription to manage yet.");
  const session = await stripe.post("/v1/billing_portal/sessions", { customer, return_url: config.returnUrl });
  const url = str(session.url);
  if (!url || !url.startsWith("https://")) throw new BillingError(502, "stripe_error", "Stripe did not return the portal.");
  return { url };
}

// The subscription as Stripe has it now, mapped to an Orqestra plan, and the account it belongs to.
async function readSubscription(stripe: Stripe, db: BillingDb, plans: Plan[], id: string): Promise<{ user: string; sub: StripeSubscription }> {
  const s = await stripe.get(`/v1/subscriptions/${encodeURIComponent(id)}`);
  const customer = idOf(s.customer);
  if (!customer) throw new BillingError(422, "bad_subscription", "The subscription has no customer.");
  let user = await db.userForCustomer(customer);
  if (!user) {
    // Set by checkout() on the server, so it can be trusted to link a customer that is not linked yet.
    const meta = str(obj(s.metadata).orqestra_user);
    if (!meta) throw new BillingError(422, "unknown_customer", "The customer is not linked to an account.");
    await db.customer(meta, customer);
    user = meta;
  }
  const item = firstItem(s.items);
  const price = idOf(item.price);
  const mapped = planForPrice(plans, price);
  if (!mapped) throw new BillingError(422, "unknown_price", "The subscription's price is not one of Orqestra's plans.");
  // Newer Stripe API versions keep the period on the item.
  const start = num(item.current_period_start) ?? num(s.current_period_start);
  const end = num(item.current_period_end) ?? num(s.current_period_end);
  if (start === null || end === null) throw new BillingError(422, "bad_subscription", "The subscription has no period.");
  return {
    user,
    sub: { id: str(s.id) ?? id, customer, plan: mapped.plan, interval: mapped.interval, status: str(s.status) ?? "incomplete", period_start: start, period_end: end, cancel_at_period_end: s.cancel_at_period_end === true },
  };
}

function subscriptionOfInvoice(invoice: Obj): string | null {
  return idOf(invoice.subscription) ?? idOf(obj(obj(invoice.parent).subscription_details).subscription);
}

export const HANDLED = ["checkout.session.completed", "customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted", "invoice.paid", "invoice.payment_failed", "charge.refunded"];

// One event, read again from Stripe. Returns what was done (for the log and tests).
export async function handleEvent(stripe: Stripe, db: BillingDb, eventId: string): Promise<string> {
  if (!/^evt_[A-Za-z0-9]{1,100}$/.test(eventId)) throw new BillingError(400, "bad_event", "Not an event id.");
  const event = await stripe.get(`/v1/events/${eventId}`);
  const type = str(event.type) ?? "";
  if (event.livemode === true) throw new BillingError(400, "live_event", "Live events are not handled yet.");
  if (!HANDLED.includes(type)) return "ignored";
  if (!(await db.eventBegin(eventId, type))) return "already handled";
  try {
    const result = await apply(stripe, db, type, obj(obj(event.data).object), obj(obj(event.data).previous_attributes));
    await db.eventEnd(eventId, null);
    return result;
  } catch (error) {
    await db.eventEnd(eventId, error instanceof Error ? error.message : String(error));
    throw error;
  }
}

async function apply(stripe: Stripe, db: BillingDb, type: string, object: Obj, previous: Obj): Promise<string> {
  const plans = await db.plans();
  const sync = async (subscription: string) => {
    const { user, sub } = await readSubscription(stripe, db, plans, subscription);
    await db.syncSubscription(user, sub);
    return { user, sub };
  };
  switch (type) {
    case "checkout.session.completed": {
      const session = await stripe.get(`/v1/checkout/sessions/${encodeURIComponent(str(object.id) ?? "")}`);
      const user = str(session.client_reference_id);
      const customer = idOf(session.customer);
      if (!user || !customer) return "no account";
      await db.customer(user, customer);
      const subscription = idOf(session.subscription);
      if (subscription) await sync(subscription);
      return "linked";
    }
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted": {
      const { sub } = await sync(str(object.id) ?? "");
      return `subscription ${sub.status} ${sub.plan}`;
    }
    case "invoice.paid": {
      const invoice = await stripe.get(`/v1/invoices/${encodeURIComponent(str(object.id) ?? "")}`);
      const subscription = subscriptionOfInvoice(invoice);
      if (invoice.status !== "paid" || !subscription) return "not a paid subscription invoice";
      const { user, sub } = await sync(subscription);
      const paid = num(invoice.amount_paid) ?? 0;
      if (paid > 0) {
        await db.recordPayment(user, {
          id: str(invoice.id) ?? "", kind: "invoice", amount_cents: paid, currency: str(invoice.currency) ?? "usd", mode: invoice.livemode === true ? "live" : "test",
          plan: sub.plan, paid_at: num(obj(invoice.status_transitions).paid_at) ?? Math.floor(Date.now() / 1000),
        });
      }
      // Only a new period gives the month's credits; an invoice for a change of plan in the middle of a period
      // does not (the upgrade already gave the difference).
      const reason = str(invoice.billing_reason);
      if (reason !== "subscription_create" && reason !== "subscription_cycle") return `invoice ${reason ?? "other"}: no credits`;
      const line = firstItem(invoice.lines);
      const start = num(obj(line.period).start) ?? sub.period_start;
      await db.invoicePaid(user, str(invoice.id) ?? "", sub.plan, start);
      return `credits for ${sub.plan}`;
    }
    case "invoice.payment_failed": {
      const invoice = await stripe.get(`/v1/invoices/${encodeURIComponent(str(object.id) ?? "")}`);
      const subscription = subscriptionOfInvoice(invoice);
      if (!subscription) return "no subscription";
      const { sub } = await sync(subscription);
      return `payment failed, subscription ${sub.status}`;
    }
    case "charge.refunded": {
      const charge = await stripe.get(`/v1/charges/${encodeURIComponent(str(object.id) ?? "")}`);
      const customer = idOf(charge.customer);
      const amount = num(charge.amount) ?? 0;
      const refunded = num(charge.amount_refunded) ?? 0;
      const before = num(previous.amount_refunded) ?? 0;
      if (!customer || amount <= 0 || refunded <= before) return "nothing refunded";
      const user = await db.userForCustomer(customer);
      if (!user) return "unknown customer";
      const plan = await db.currentPlan(user);
      const source = `refund:${str(charge.id)}:${refunded}`;
      await db.recordPayment(user, {
        id: source, kind: "refund", amount_cents: -(refunded - before), currency: str(charge.currency) ?? "usd", mode: charge.livemode === true ? "live" : "test",
        plan, paid_at: Math.floor(Date.now() / 1000),
      });
      await db.refund(user, source, plan, Math.min(1, (refunded - before) / amount));
      return "credits taken back";
    }
  }
  return "ignored";
}

// The webhook body: a signed event from Stripe, or (local testing only) {"id": "evt_…"}.
export async function webhook(config: BillingConfig, stripe: Stripe, db: BillingDb, payload: string, signature: string | null): Promise<string> {
  let id: string | null;
  try {
    id = str(obj(JSON.parse(payload)).id);
  } catch {
    throw new BillingError(400, "bad_event", "The event could not be read.");
  }
  const signed = config.webhookSecret ? await verifySignature(payload, signature, config.webhookSecret, config.now()) : false;
  if (!signed && !(config.acceptEventIds && !signature)) throw new BillingError(400, "bad_signature", "The signature does not match.");
  return handleEvent(stripe, db, id ?? "");
}
