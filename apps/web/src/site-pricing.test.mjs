// The website's pricing section (apps/web/site/pricing.mjs): prices and credits from the backend, the app's words.
import { describe, expect, it } from "vitest";
import { CUSTOMER_PLAN_PREVIEW } from "../../desktop/src/ui/ai-settings.mjs";
import { PLAN_COPY, formatCredits, pricingCards, pricingNote } from "../site/pricing.mjs";

const answer = {
  prices_final: false,
  plans: [
    { id: "free", name: "Free", monthly_micros: 1_000_000, price_month_cents: 0, price_year_cents: 0, currency: "usd" },
    { id: "pro", name: "Pro", monthly_micros: 20_000_000, price_month_cents: 2000, price_year_cents: 20000, currency: "usd" },
    { id: "max", name: "Max", monthly_micros: 100_000_000, price_month_cents: 10000, price_year_cents: null, currency: "usd" },
  ],
};

describe("pricing on the website", () => {
  it("uses the same words for each plan as the app", () => {
    expect(PLAN_COPY).toEqual(CUSTOMER_PLAN_PREVIEW);
  });

  it("shows the backend's prices and credits for the chosen interval", () => {
    expect(pricingCards(answer, "month").map((c) => [c.id, c.price, c.per, c.credits])).toEqual([
      ["free", "Free", "", "$1 in AI credits every month"],
      ["pro", "$20", "per month", "$20 in AI credits every month"],
      ["max", "$100", "per month", "$100 in AI credits every month"],
    ]);
    expect(pricingCards(answer, "year").map((c) => [c.id, c.price, c.per])).toEqual([
      ["free", "Free", ""],
      ["pro", "$200", "per year"],
      ["max", "Price to be announced", ""],
    ]);
    expect(formatCredits(2_500_000)).toBe("$2.50 in AI credits every month");
  });

  it("shows no prices when they cannot be loaded, and says when they are test prices", () => {
    expect(pricingCards(null)).toEqual([]);
    expect(pricingNote(null)).toMatch(/could not be loaded/);
    expect(pricingNote(answer)).toMatch(/Test prices/);
    expect(pricingNote({ ...answer, prices_final: true })).toMatch(/US dollars/);
  });
});
