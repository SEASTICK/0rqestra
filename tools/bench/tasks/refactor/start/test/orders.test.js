import test from "node:test";
import assert from "node:assert/strict";
import { createDb } from "../src/db.js";
import { placeOrder } from "../src/orders.js";
import { totalSpent } from "../src/reports.js";

test("placing an order counts toward what the user spent", (t, done) => {
  const db = createDb({ users: [{ id: "u1", name: "Ada", email: "a@x" }] });
  placeOrder(db, "u1", [{ price: 100, qty: 3 }], (err) => {
    assert.ifError(err);
    totalSpent(db, "u1", (err2, spent) => {
      assert.ifError(err2);
      assert.equal(spent, 300);
      done();
    });
  });
});
