import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { app } from '../src/app.ts';

let server: Server;
let baseUrl: string;

before(async () => {
  server = await new Promise<Server>((resolve, reject) => {
    const s = app.listen(0, (error?: Error) => {
      if (error) reject(error);
      else resolve(s);
    });
  });
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
});

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
    server.closeAllConnections();
  });
});

test('GET /api/hello returns the default greeting', async () => {
  const res = await fetch(`${baseUrl}/api/hello`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { message: 'hello' });
});

test('GET /api/hello?name=Ada returns the named greeting', async () => {
  const res = await fetch(`${baseUrl}/api/hello?name=Ada`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { message: 'hello Ada' });
});

test('a name of exactly 50 characters is accepted', async () => {
  const name = 'a'.repeat(50);
  const res = await fetch(`${baseUrl}/api/hello?name=${name}`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { message: `hello ${name}` });
});

test('a name longer than 50 characters returns 400 with an error string', async () => {
  const res = await fetch(`${baseUrl}/api/hello?name=${'a'.repeat(51)}`);
  assert.equal(res.status, 400);
  const body = (await res.json()) as { error?: unknown };
  assert.equal(typeof body.error, 'string');
});