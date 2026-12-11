import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hello } from '../src/hello.ts';

test('returns the default greeting when the name is omitted', () => {
  assert.deepStrictEqual(hello(undefined), {
    status: 200,
    body: { message: 'hello' },
  });
});

test('returns the default greeting when the name is empty', () => {
  assert.deepStrictEqual(hello(''), {
    status: 200,
    body: { message: 'hello' },
  });
});

test('includes the supplied name in the greeting', () => {
  assert.deepStrictEqual(hello('Ada'), {
    status: 200,
    body: { message: 'hello Ada' },
  });
});

test('returns a string error when the name has 51 characters', () => {
  const result = hello('a'.repeat(51));

  if (result.status !== 400) {
    throw new Error(`expected status 400, got ${result.status}`);
  }
  assert.strictEqual(typeof result.body.error, 'string');
  assert.ok(result.body.error.length > 0);
});