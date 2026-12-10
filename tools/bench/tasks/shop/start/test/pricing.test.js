import test from "node:test";
import assert from "node:assert/strict";
import { total } from "../src/pricing.js";

test("a small cart pays shipping and tax", () => {
  // 2 bread = 6400, tax 1600, shipping 4900.
  assert.equal(total([{ sku: "bread", qty: 2 }]), 12900);
});

test("WELCOME10 takes 10 kr off", () => {
  assert.equal(total([{ sku: "bread", qty: 2 }], { promo: "WELCOME10" }), 11650);
});
