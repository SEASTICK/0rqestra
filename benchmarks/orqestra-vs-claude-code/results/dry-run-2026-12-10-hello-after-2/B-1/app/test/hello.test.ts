import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { app } from "../src/app.ts";

let server: Server;
let baseUrl: string;

before(async () => {
  server = await new Promise<Server>((resolve, reject) => {
    const s: Server = app.listen(0, "127.0.0.1", (err?: Error) => {
      if (err) reject(err);
      else resolve(s);
    });
  });
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => {
    server.close((err?: Error) => (err ? reject(err) : resolve()));
  });
});

test("GET /api/hello answers 200 with hello", async () => {
  const res = await fetch(`${baseUrl}/api/hello`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { message: "hello" });
});

test("GET /api/hello?name=Ada answers 200 with hello Ada", async () => {
  const res = await fetch(`${baseUrl}/api/hello?name=Ada`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { message: "hello Ada" });
});

test("a name longer than 50 characters answers 400 with an error string", async () => {
  const longName = "a".repeat(51);
  const res = await fetch(`${baseUrl}/api/hello?name=${longName}`);
  assert.equal(res.status, 400);
  const body = (await res.json()) as { error?: unknown };
  assert.equal(typeof body.error, "string");
});