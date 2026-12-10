// Orqestra's hidden acceptance tests for the refactor task. The agents never see this file.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const load = (f) => import(pathToFileURL(path.resolve("src", f)).href);
const { createDb } = await load("db.js");
const users = await load("users.js");
const auth = await load("auth.js");
const orders = await load("orders.js");
const reports = await load("reports.js");
const notifications = await load("notifications.js");
const admin = await load("admin.js");
const exp = await load("export.js");
const search = await load("search.js");

const seed = () => createDb({
  users: [
    { id: "u1", name: "Ada Lovelace", email: "ada@example.com", passwordHash: auth.hash("pw1") },
    { id: "u2", name: "Alan Turing", email: "alan@example.com", passwordHash: auth.hash("pw2") },
    { id: "u3", name: "Grace Hopper", email: "grace@example.com", passwordHash: auth.hash("pw3"), active: false },
  ],
  orders: [
    { id: "o1", userId: "u1", items: [], amount: 500, status: "placed" },
    { id: "o2", userId: "u1", items: [], amount: 200, status: "cancelled" },
    { id: "o3", userId: "u2", items: [], amount: 900, status: "placed" },
    { id: "o4", userId: "u1", items: [], amount: 300, status: "placed" },
  ],
});
const isPromise = (v) => v && typeof v.then === "function";

test("the database answers with promises", async () => {
  const db = seed();
  const p = db.get("users", "u1");
  assert.ok(isPromise(p));
  assert.equal((await p).name, "Ada Lovelace");
  assert.equal(await db.get("users", "nobody"), null);
  const saved = await db.put("orders", { userId: "u2", items: [], amount: 1, status: "placed" });
  assert.match(saved.id, /^o\d+$/);
  assert.equal((await db.all("orders")).length, 5);
  await assert.rejects(db.get("nope", "x"), /No table/);
  await db.send({ to: "x@y", text: "hi" });
  assert.deepEqual(await db.all("outbox"), [{ to: "x@y", text: "hi" }]);
});

test("users: profile and rename", async () => {
  const db = seed();
  assert.ok(isPromise(users.getProfile(db, "u1")));
  assert.deepEqual(await users.getProfile(db, "u3"), { id: "u3", name: "Grace Hopper", email: "grace@example.com", active: false });
  await assert.rejects(users.getProfile(db, "u9"), /No user u9/);
  assert.equal((await users.rename(db, "u2", "  Alan M. Turing ")).name, "Alan M. Turing");
  await assert.rejects(users.rename(db, "u2", " "), /name/);
  await assert.rejects(users.rename(db, "u9", "X"), /No user/);
});

test("auth: login", async () => {
  const db = seed();
  const s = await auth.login(db, "u1", "pw1");
  assert.equal(s.userId, "u1");
  assert.equal(s.token.length, 16);
  await assert.rejects(auth.login(db, "u1", "wrong"), /Wrong user or password/);
  await assert.rejects(auth.login(db, "u3", "pw3"), /Wrong user or password/);
});

test("orders: place, list, cancel", async () => {
  const db = seed();
  const o = await orders.placeOrder(db, "u2", [{ price: 50, qty: 2 }, { price: 10, qty: 1 }]);
  assert.equal(o.amount, 110);
  assert.equal(o.status, "placed");
  await assert.rejects(orders.placeOrder(db, "u2", []), /needs items/);
  await assert.rejects(orders.placeOrder(db, "u3", [{ price: 1, qty: 1 }]), /not active/);
  assert.deepEqual((await orders.ordersOf(db, "u1")).map((x) => x.id).sort(), ["o1", "o2", "o4"]);
  assert.equal((await orders.cancelOrder(db, "o1")).status, "cancelled");
  assert.equal((await orders.cancelOrder(db, "o2")).status, "cancelled");
  await assert.rejects(orders.cancelOrder(db, "o99"), /No order/);
});

test("reports: total spent and top customers", async () => {
  const db = seed();
  assert.equal(await reports.totalSpent(db, "u1"), 800);
  assert.deepEqual(await reports.topCustomers(db, 2), [
    { id: "u2", name: "Alan Turing", spent: 900 },
    { id: "u1", name: "Ada Lovelace", spent: 800 },
  ]);
  assert.deepEqual(await reports.topCustomers(createDb({}), 3), []);
});

test("notifications and admin", async () => {
  const db = seed();
  assert.deepEqual(await notifications.notifyUser(db, "u2", "Hello"), { to: "alan@example.com" });
  const cancelled = await admin.deactivateUser(db, "u1");
  assert.deepEqual(cancelled.slice().sort(), ["o1", "o4"]);
  assert.equal((await users.getProfile(db, "u1")).active, false);
  assert.deepEqual((await orders.ordersOf(db, "u1")).map((x) => x.status).sort(), ["cancelled", "cancelled", "cancelled"]);
  const outbox = await db.all("outbox");
  assert.deepEqual(outbox.at(-1), { to: "ada@example.com", text: "Your account is closed. 2 order(s) cancelled." });
  await assert.rejects(admin.deactivateUser(db, "u9"), /No user/);
});

test("export and search", async () => {
  const db = seed();
  const json = JSON.parse(await exp.exportUser(db, "u2"));
  assert.deepEqual(json, { profile: { id: "u2", name: "Alan Turing", email: "alan@example.com", active: true }, orders: [{ id: "o3", amount: 900, status: "placed" }] });
  await assert.rejects(exp.exportUser(db, "u9"), /No user/);
  assert.deepEqual(await search.findByName(db, "a"), ["u1", "u2", "u3"]);
  assert.deepEqual(await search.findByName(db, "TURING"), ["u2"]);
});

test("no callback API is left in src", () => {
  for (const f of fs.readdirSync("src").filter((n) => n.endsWith(".js"))) {
    const text = fs.readFileSync(path.join("src", f), "utf8");
    assert.doesNotMatch(text, /\bcb\s*\(|\bcallback\s*\(/, `${f} still calls a callback`);
  }
});
