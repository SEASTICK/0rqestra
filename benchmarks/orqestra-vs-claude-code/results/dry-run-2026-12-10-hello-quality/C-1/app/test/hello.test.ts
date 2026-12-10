import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { app } from '../src/app.ts';

let server: Server | undefined;
let baseUrl = '';

before(async () => {
  await new Promise<void>((resolve, reject) => {
    const s: Server = app.listen(0, (err?: Error) => {
      if (err) {
        reject(err);
        return;
      }
      resolve();
    });
    s.once('error', reject);
    server = s;
  });
  const address = server?.address();
  assert.ok(address && typeof address === 'object', 'server should listen on a TCP port');
  baseUrl = `http://127.0.0.1:${(address as AddressInfo).port}`;
});

after(async () => {
  const s = server;
  if (!s) return;
  s.closeAllConnections();
  await new Promise<void>((resolve, reject) => {
    s.close((err?: Error) => (err ? reject(err) : resolve()));
  });
});

test('GET /api/hello without a name answers 200 { message: "hello" }', async () => {
  const res = await fetch(`${baseUrl}/api/hello`);
  assert.equal(res.status, 200);
  const body: unknown = await res.json();
  assert.deepEqual(body, { message: 'hello' });
});

test('GET /api/hello?name=Ada answers 200 { message: "hello Ada" }', async () => {
  const res = await fetch(`${baseUrl}/api/hello?name=Ada`);
  assert.equal(res.status, 200);
  const body: unknown = await res.json();
  assert.deepEqual(body, { message: 'hello Ada' });
});

test('GET /api/hello with a 51-character name answers 400 { error: string }', async () => {
  const name = 'a'.repeat(51);
  assert.equal(name.length, 51);
  const res = await fetch(`${baseUrl}/api/hello?name=${encodeURIComponent(name)}`);
  assert.equal(res.status, 400);
  const body = (await res.json()) as { error?: unknown };
  assert.equal(typeof body.error, 'string');
});