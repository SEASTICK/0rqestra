import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { greet, MAX_NAME_LENGTH } from '../src/greet.ts';
import { app } from '../src/app.ts';

test('MAX_NAME_LENGTH is 50', () => {
  assert.equal(MAX_NAME_LENGTH, 50);
});

test('no name returns 200 with default greeting', () => {
  const result = greet(undefined);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { message: 'hello' });
});

test("'Ada' returns 200 with personalised greeting", () => {
  const result = greet('Ada');
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { message: 'hello Ada' });
});

test('empty string returns default greeting', () => {
  const result = greet('');
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { message: 'hello' });
});

test('name of exactly 50 characters is allowed', () => {
  const name = 'a'.repeat(MAX_NAME_LENGTH);
  assert.equal(name.length, 50);
  const result = greet(name);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { message: `hello ${name}` });
});

test('name of 51 characters returns 400 with an error string', () => {
  const name = 'a'.repeat(MAX_NAME_LENGTH + 1);
  assert.equal(name.length, 51);
  const result = greet(name);
  assert.equal(result.status, 400);
  assert.ok('error' in result.body, 'body should contain an error');
  assert.equal(typeof result.body.error, 'string');
});

test('non-string input (array) returns default greeting without throwing', () => {
  let result: ReturnType<typeof greet> | undefined;
  assert.doesNotThrow(() => {
    result = greet(['a', 'b']);
  });
  assert.ok(result);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { message: 'hello' });
});

test('HTTP GET /api/hello responds with JSON', async () => {
  const server = app.listen(0);
  try {
    if (!server.listening) {
      await once(server, 'listening');
    }
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    const okRes = await fetch(`${base}/api/hello?name=Ada`);
    assert.equal(okRes.status, 200);
    assert.match(okRes.headers.get('content-type') ?? '', /application\/json/);
    assert.deepEqual(await okRes.json(), { message: 'hello Ada' });

    const longName = 'a'.repeat(MAX_NAME_LENGTH + 1);
    const badRes = await fetch(`${base}/api/hello?name=${encodeURIComponent(longName)}`);
    assert.equal(badRes.status, 400);
    const badBody = (await badRes.json()) as { error?: unknown };
    assert.equal(typeof badBody.error, 'string');
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }
});