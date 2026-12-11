import test from "node:test";
import assert from "node:assert/strict";
import { createInventory } from "../src/inventory.js";

test("reserving lowers what is available", () => {
  const inv = createInventory({ apple: 5 });
  inv.reserve("apple", 2);
  assert.equal(inv.available("apple"), 3);
});
