import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { buildGreeting } from "../src/greeting.ts";
import { createApp } from "../src/app.ts";

test("buildGreeting without name", () => {
  assert.deepEqual(buildGreeting(undefined), { ok: true, message: "hello" });
});

test("buildGreeting with name", () => {
  assert.deepEqual(buildGreeting("Ada"), { ok: true, message: "hello Ada" });
});

test("buildGreeting accepts 50 chars, rejects 51", () => {
  assert.equal(buildGreeting("a".repeat(50)).ok, true);
  assert.equal(buildGreeting("a".repeat(51)).ok, false);
});

let server: Server;
let base: string;

before(async () => {
  server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => {
  server.close();
});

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

test("GET /api/hello with too-long name returns 400", async () => {
  const res = await fetch(`${base}/api/hello?name=${"x".repeat(51)}`);
  assert.equal(res.status, 400);
  const body = (await res.json()) as { error: unknown };
  assert.equal(typeof body.error, "string");
});

test("GET / serves index.html with required elements", async () => {
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  const html = await res.text();
  for (const id of ['id="name"', 'id="greet"', 'id="greeting"']) assert.ok(html.includes(id));
});
