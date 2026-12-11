import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { greet } from "../src/greeting.ts";
import { createApp } from "../src/app.ts";

test("greet without name", () => {
  assert.deepEqual(greet(undefined), { ok: true, message: "hello" });
});

test("greet with name", () => {
  assert.deepEqual(greet("Ada"), { ok: true, message: "hello Ada" });
});

test("greet accepts exactly 50 characters, rejects 51", () => {
  assert.equal(greet("a".repeat(50)).ok, true);
  assert.equal(greet("a".repeat(51)).ok, false);
});

let server: Server;
let base: string;
before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => { server.close(); });

test("GET /api/hello", async () => {
  const res = await fetch(`${base}/api/hello`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { message: "hello" });
});

test("GET /api/hello?name=Ada", async () => {
  const res = await fetch(`${base}/api/hello?name=Ada`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { message: "hello Ada" });
});

test("GET /api/hello with too-long name answers 400", async () => {
  const res = await fetch(`${base}/api/hello?name=${"x".repeat(51)}`);
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(typeof body.error, "string");
});

test("GET / serves the page", async () => {
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  const html = await res.text();
  for (const id of ['id="name"', 'id="greet"', 'id="greeting"']) assert.ok(html.includes(id));
});
