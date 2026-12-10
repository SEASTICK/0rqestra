// Orqestra's hidden acceptance tests for the shop task. The agents never see this file.
import test from "node:test";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import path from "node:path";

const load = (f) => import(pathToFileURL(path.resolve("src", f)).href);
const { total } = await load("pricing.js");
const { checkout } = await load("checkout.js");
const { createInventory } = await load("inventory.js");

test("unchanged: a small cart pays shipping and tax", () => {
  assert.equal(total([{ sku: "bread", qty: 2 }]), 12900);
  assert.equal(total([{ sku: "bread", qty: 2 }], { promo: "WELCOME10" }), 11650);
});

test("the percentage discount is taken before tax", () => {
  // 2 cheese = 17800; 10% off = 16020; tax 4005; shipping 4900.
  assert.equal(total([{ sku: "cheese", qty: 2 }], { discountPercent: 10 }), 24925);
});

test("free shipping looks at the discounted amount before tax", () => {
  // 6 cheese = 53400 → 20% off = 42720 < 50000: shipping is paid. 42720 + 10680 + 4900.
  assert.equal(total([{ sku: "cheese", qty: 6 }], { discountPercent: 20 }), 58300);
  // 6 cheese without discount: 53400 + 13350, no shipping.
  assert.equal(total([{ sku: "cheese", qty: 6 }]), 66750);
});

test("BUY2GET1 makes every third unit of the same item free", () => {
  // 3 coffee: 17700 - 5900 = 11800; tax 2950; shipping 4900.
  assert.equal(total([{ sku: "coffee", qty: 3 }], { promo: "BUY2GET1" }), 19650);
  // Split lines of the same item count together: 2 + 1 apple = one free.
  assert.equal(total([{ sku: "apple", qty: 2 }, { sku: "apple", qty: 1 }], { promo: "BUY2GET1" }), 1300 + 325 + 4900);
  // 7 milk: 2 free. 5 × 1850 = 9250; tax 2313 (2312.5 rounds up); shipping 4900.
  assert.equal(total([{ sku: "milk", qty: 7 }], { promo: "BUY2GET1" }), 16463);
  // Fewer than three: nothing free.
  assert.equal(total([{ sku: "bread", qty: 2 }], { promo: "BUY2GET1" }), 12900);
});

test("BUY2GET1 works with a percentage discount", () => {
  // 3 cheese = 26700 - 8900 = 17800; 10% → 16020; + 4005 + 4900.
  assert.equal(total([{ sku: "cheese", qty: 3 }], { promo: "BUY2GET1", discountPercent: 10 }), 24925);
});

test("a declined payment releases every reservation", () => {
  const inv = createInventory({ apple: 5, bread: 2 });
  assert.throws(() => checkout([{ sku: "apple", qty: 3 }, { sku: "bread", qty: 1 }], inv, () => false));
  assert.equal(inv.available("apple"), 5);
  assert.equal(inv.available("bread"), 2);
});

test("running out of stock part way releases what was reserved", () => {
  const inv = createInventory({ apple: 5, bread: 1 });
  assert.throws(() => checkout([{ sku: "apple", qty: 3 }, { sku: "bread", qty: 2 }], inv, () => true));
  assert.equal(inv.available("apple"), 5);
  assert.equal(inv.available("bread"), 1);
});

test("a successful checkout keeps its reservations and charges the total", () => {
  const inv = createInventory({ coffee: 4 });
  let charged = null;
  const order = checkout([{ sku: "coffee", qty: 3 }], inv, (a) => { charged = a; return true; }, { promo: "BUY2GET1" });
  assert.equal(order.amount, 19650);
  assert.equal(charged, 19650);
  assert.equal(inv.available("coffee"), 1);
});
