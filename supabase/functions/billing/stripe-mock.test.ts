// The billing function's requests against stripe-mock, Stripe's official mock built from Stripe's API description: a
// parameter Stripe does not know, or a wrong type, is refused as Stripe would. Needs a running stripe-mock (no key,
// no network):
//   go install github.com/stripe/stripe-mock@latest && stripe-mock -http-port 12111
//   STRIPE_MOCK_URL=http://localhost:12111 npx vitest run supabase/functions/billing/stripe-mock.test.ts
import { describe, expect, it } from "vitest";
import { Stripe, checkout, handleEvent, portal, type BillingConfig, type BillingDb, type Plan } from "./core";

const base = process.env.STRIPE_MOCK_URL;
const config: BillingConfig = { key: "sk_test_123", webhookSecret: null, returnUrl: "https://app.example/app/", acceptEventIds: false, api: base ?? "", now: Date.now };
const plans: Plan[] = [{ id: "pro", monthly_micros: 20_000_000, stripe_price_month: "price_1", stripe_price_year: null, available: true }];
const db = (): BillingDb & { linked: string[] } => {
  const linked: string[] = [];
  return {
    linked,
    plans: async () => plans,
    customer: async (_user, customer) => {
      if (customer) linked.push(customer);
      return customer ?? linked[0] ?? null;
    },
    userForCustomer: async () => "11111111-1111-4111-8111-111111111111",
    hasActiveSubscription: async () => false,
    currentPlan: async () => "pro",
    eventBegin: async () => true,
    eventEnd: async () => {},
    syncSubscription: async () => {},
    invoicePaid: async () => {},
    refund: async () => {},
    isTester: async () => true,
    recordPayment: async () => {},
  };
};
const person = { id: "11111111-1111-4111-8111-111111111111", email: "ann@example.test" };

describe.skipIf(!base)("billing against stripe-mock", () => {
  it("creates a customer and a Checkout session with parameters Stripe accepts", async () => {
    const d = db();
    const r = await checkout(config, new Stripe(config, fetch), d, person, { plan: "pro" });
    expect(r.url).toMatch(/^https:\/\//);
    expect(d.linked[0]).toMatch(/^cus_/);
  });

  it("creates a Customer Portal session with parameters Stripe accepts", async () => {
    const d = db();
    d.linked.push("cus_123");
    expect((await portal(config, new Stripe(config, fetch), d, person)).url).toMatch(/^https:\/\//);
  });

  it("reads an event, a subscription, an invoice and a charge as Stripe returns them", async () => {
    const stripe = new Stripe(config, fetch);
    // stripe-mock returns its own example objects; what matters is that the paths and the reading work.
    expect(await handleEvent(stripe, db(), "evt_123")).toMatch(/ignored|subscription|credits|invoice|payment|linked|refund|nothing/);
    for (const path of ["/v1/subscriptions/sub_123", "/v1/invoices/in_123", "/v1/charges/ch_123", "/v1/checkout/sessions/cs_123"]) expect((await stripe.get(path)).id).toBeTruthy();
  });

  it("is refused by Stripe for a parameter Stripe does not know (so the mock really checks)", async () => {
    await expect(new Stripe(config, fetch).post("/v1/checkout/sessions", { mode: "subscription", not_a_parameter: "x" })).rejects.toThrow();
  });
});
