import { test } from 'node:test';
import assert from 'node:assert/strict';
import { greeting } from '../src/app.ts';

function hasStringError(body: unknown): boolean {
  return (
    typeof body === 'object' &&
    body !== null &&
    'error' in body &&
    typeof body.error === 'string' &&
    body.error.length > 0
  );
}

test('no name answers 200 with "hello"', () => {
  const result = greeting(undefined);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { message: 'hello' });
});

test('a name answers 200 with "hello <name>"', () => {
  const result = greeting('Ada');
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { message: 'hello Ada' });
});

test('a name of exactly 50 characters is still accepted', () => {
  const name = 'a'.repeat(50);
  const result = greeting(name);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { message: `hello ${name}` });
});

test('a name over 50 characters answers 400 with an error string', () => {
  const result = greeting('a'.repeat(51));
  assert.equal(result.status, 400);
  assert.ok(hasStringError(result.body), 'body should be { error: string }');
  assert.equal('message' in (result.body as object), false);
});