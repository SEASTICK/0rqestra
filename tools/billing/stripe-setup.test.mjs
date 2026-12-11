import { describe, expect, it } from "vitest";
import { client, lookupKey, readPlans, setup, setupPortal, sql } from "./stripe-setup.mjs";

describe("Stripe setup (admin tool)", () => {
  it("reads the plans and prints SQL that stores prices, credits and price ids", () => {
    const config = readPlans();
    expect(config.plans.map((p) => p.id)).toEqual(["free", "pro", "max", "business"]);
    const text = sql(config, { pro: { month: "price_A", year: "price_B" } });
    expect(text).toContain(`select public.billing_set_plan_config('pro', '{"name":"Pro","monthly_micros":20000000`);
    expect(text).toContain(`"stripe_price_month":"price_A","stripe_price_year":"price_B"`);
    expect(text).toMatch(/^-- .*\nbegin;\n[\s\S]*commit;\n$/);
    expect(lookupKey("pro", "month", 2000, "usd")).toBe("orqestra_pro_month_2000_usd");
  });

  it("refuses a live key", () => {
    expect(() => client("rk_live_abc")).toThrow(/test key/);
    expect(() => client("sk_live_abc")).toThrow(/test key/);
    expect(() => client(undefined)).toThrow(/test key/);
  });

  it("finds an existing price by its lookup key instead of creating another", async () => {
    const calls = [];
    const fake = async (url, init) => {
      calls.push(`${init.method} ${new URL(url).pathname}`);
      const p = new URL(url).pathname;
      const ok = (d) => ({ ok: true, json: async () => d });
      if (p === "/v1/products/search") return ok({ data: [{ id: "prod_1" }] });
      if (p === "/v1/prices" && init.method === "GET") return ok({ data: [{ id: "price_existing" }] });
      throw new Error(`unexpected ${init.method} ${p}`);
    };
    const prices = await setup(client("rk_test_x", "https://stripe.test", fake), readPlans());
    expect(prices.pro).toEqual({ month: "price_existing", year: "price_existing" });
    expect(calls.some((c) => c.startsWith("POST"))).toBe(false);
  });

  it.skipIf(!process.env.STRIPE_MOCK_URL)("creates products, prices and the portal with parameters Stripe accepts (stripe-mock)", async () => {
    const stripe = client("sk_test_123", process.env.STRIPE_MOCK_URL);
    const prices = await setup(stripe, readPlans());
    expect(prices.pro.month).toMatch(/^price_/);
    expect((await setupPortal(stripe, readPlans(), prices)).id).toMatch(/^bpc_/);
  });
});
