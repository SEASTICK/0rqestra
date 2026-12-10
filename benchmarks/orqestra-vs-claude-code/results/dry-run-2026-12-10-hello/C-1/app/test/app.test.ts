import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { greet, createApp } from '../src/app.ts';

const NAME_50 = 'a'.repeat(50);
const NAME_51 = 'a'.repeat(51);

describe('greet', () => {
  test('undefined name gives 200 hello', () => {
    assert.deepEqual(greet(undefined), { status: 200, body: { message: 'hello' } });
  });

  test('named greeting', () => {
    assert.deepEqual(greet('Ada'), { status: 200, body: { message: 'hello Ada' } });
  });

  test('name with surrounding whitespace is trimmed', () => {
    assert.deepEqual(greet(' Ada '), { status: 200, body: { message: 'hello Ada' } });
  });

  test('blank name gives 200 hello', () => {
    assert.deepEqual(greet('   '), { status: 200, body: { message: 'hello' } });
  });

  test('exactly 50 characters is accepted', () => {
    assert.deepEqual(greet(NAME_50), { status: 200, body: { message: `hello ${NAME_50}` } });
  });

  test('51 characters gives 400 with a string error', () => {
    const result = greet(NAME_51);
    assert.equal(result.status, 400);
    const body: Record<string, unknown> = { ...result.body };
    assert.equal(typeof body.error, 'string');
    assert.equal('message' in body, false);
  });
});

describe('HTTP', () => {
  let server: Server;
  let baseUrl = '';

  before(async () => {
    const app = createApp();
    await new Promise<void>((resolve, reject) => {
      server = app.listen(0, () => resolve());
      server.once('error', reject);
    });
    const address = server.address();
    assert.ok(address !== null && typeof address === 'object', 'server should have an address');
    const { port } = address as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    if (!server) return;
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  test('GET /api/hello returns hello', async () => {
    const res = await fetch(`${baseUrl}/api/hello`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /application\/json/);
    assert.deepEqual(await res.json(), { message: 'hello' });
  });

  test('GET /api/hello?name=Ada returns hello Ada', async () => {
    const res = await fetch(`${baseUrl}/api/hello?name=Ada`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { message: 'hello Ada' });
  });

  test('GET /api/hello with a 50-character name returns 200', async () => {
    const res = await fetch(`${baseUrl}/api/hello?name=${NAME_50}`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { message: `hello ${NAME_50}` });
  });

  test('GET /api/hello with a 51-character name returns 400 with a string error', async () => {
    const res = await fetch(`${baseUrl}/api/hello?name=${NAME_51}`);
    assert.equal(res.status, 400);
    const body = (await res.json()) as { error?: unknown };
    assert.equal(typeof body.error, 'string');
  });

  test('GET / returns the HTML page with the greeting element', async () => {
    const res = await fetch(`${baseUrl}/`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /text\/html/);
    const html = await res.text();
    assert.ok(html.includes('id="greeting"'), 'page should contain id="greeting"');
  });
});