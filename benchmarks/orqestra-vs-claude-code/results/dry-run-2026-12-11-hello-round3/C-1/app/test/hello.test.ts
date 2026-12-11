import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';

let server: Server;
let baseUrl: string;

before(async () => {
  const app = createApp();
  server = await new Promise<Server>((resolve, reject) => {
    const s = app.listen(0, (err?: Error) => {
      if (err) reject(err);
      else resolve(s);
    });
  });
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
});

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
});

test('GET /api/hello without a name answers 200 { message: "hello" }', async () => {
  const res = await fetch(`${baseUrl}/api/hello`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { message: 'hello' });
});

test('GET /api/hello?name=Ada answers 200 { message: "hello Ada" }', async () => {
  const res = await fetch(`${baseUrl}/api/hello?name=Ada`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { message: 'hello Ada' });
});

test('GET /api/hello with a 51-character name answers 400 { error: string }', async () => {
  const name = 'a'.repeat(51);
  const res = await fetch(`${baseUrl}/api/hello?name=${name}`);
  assert.equal(res.status, 400);
  const body = (await res.json()) as { error?: unknown };
  assert.equal(typeof body.error, 'string');
});

test('GET /api/hello with a 50-character name is still accepted', async () => {
  const name = 'b'.repeat(50);
  const res = await fetch(`${baseUrl}/api/hello?name=${name}`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { message: `hello ${name}` });
});