import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { openDb } from '../src/db.ts';

let server: Server;
let baseUrl = '';
let courtId = 0;

const DATE = '2030-06-15';

interface CallResult {
  status: number;
  data: any;
}

async function call(method: string, path: string, body?: unknown): Promise<CallResult> {
  const init: RequestInit = { method, headers: {} };
  if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' };
    init.body = JSON.stringify(body);
  }
  const res = await fetch(baseUrl + path, init);
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null };
}

function assertError(result: CallResult, status: number): void {
  assert.equal(result.status, status);
  assert.ok(result.data !== null && typeof result.data === 'object', 'error body must be a JSON object');
  assert.equal(typeof result.data.error, 'string');
  assert.ok(result.data.error.length > 0);
}

before(async () => {
  const app = createApp(openDb(':memory:'));
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;

  const courts = await call('GET', '/api/courts');
  courtId = courts.data[0].id;
});

after(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
});

test('GET /api/courts lists the seeded courts', async () => {
  const res = await call('GET', '/api/courts');
  assert.equal(res.status, 200);
  assert.ok(Array.isArray(res.data));
  assert.ok(res.data.length >= 3);
  const names = res.data.map((c: { name: string }) => c.name);
  for (const name of ['Court 1', 'Court 2', 'Court 3']) {
    assert.ok(names.includes(name), name);
  }
  for (const court of res.data) {
    assert.equal(typeof court.id, 'number');
    assert.equal(typeof court.name, 'string');
  }
});

test('POST /api/courts creates a court', async () => {
  const res = await call('POST', '/api/courts', { name: 'Court 4' });
  assert.equal(res.status, 201);
  assert.equal(typeof res.data.id, 'number');
  assert.equal(res.data.name, 'Court 4');

  const list = await call('GET', '/api/courts');
  assert.ok(list.data.some((c: { id: number }) => c.id === res.data.id));
});

test('POST /api/courts rejects missing, empty and too long names', async () => {
  assertError(await call('POST', '/api/courts', {}), 400);
  assertError(await call('POST', '/api/courts', { name: '' }), 400);
  assertError(await call('POST', '/api/courts', { name: '   ' }), 400);
  assertError(await call('POST', '/api/courts', { name: 'x'.repeat(51) }), 400);
});

test('GET /api/slots returns 14 slots in time order', async () => {
  const res = await call('GET', `/api/slots?courtId=${courtId}&date=${DATE}`);
  assert.equal(res.status, 200);
  assert.ok(Array.isArray(res.data));
  assert.equal(res.data.length, 14);
  const starts = res.data.map((s: { start: string }) => s.start);
  assert.deepEqual(
    starts,
    Array.from({ length: 14 }, (_, i) => `${String(8 + i).padStart(2, '0')}:00`)
  );
  assert.deepEqual(res.data[0], {
    courtId,
    date: DATE,
    start: '08:00',
    end: '09:00',
    booked: false,
    bookingId: null,
  });
  assert.equal(res.data[13].end, '22:00');
});

test('GET /api/slots validates its query', async () => {
  assertError(await call('GET', `/api/slots?courtId=${courtId}&date=2025-02-30`), 400);
  assertError(await call('GET', `/api/slots?courtId=${courtId}&date=2025-1-5`), 400);
  assertError(await call('GET', `/api/slots?courtId=${courtId}`), 400);
  assertError(await call('GET', `/api/slots?date=${DATE}`), 400);
  assertError(await call('GET', `/api/slots?courtId=9999&date=${DATE}`), 404);
});

test('POST /api/bookings creates a booking with the right shape', async () => {
  const res = await call('POST', '/api/bookings', { courtId, date: DATE, start: '10:00', name: 'Alice' });
  assert.equal(res.status, 201);
  assert.equal(typeof res.data.id, 'number');
  assert.deepEqual(res.data, {
    id: res.data.id,
    courtId,
    date: DATE,
    start: '10:00',
    end: '11:00',
    name: 'Alice',
  });

  const slots = await call('GET', `/api/slots?courtId=${courtId}&date=${DATE}`);
  const slot = slots.data.find((s: { start: string }) => s.start === '10:00');
  assert.equal(slot.booked, true);
  assert.equal(slot.bookingId, res.data.id);
});

test('POST /api/bookings rejects invalid input with 400', async () => {
  const valid = { courtId, date: DATE, start: '11:00', name: 'Bob' };
  assertError(await call('POST', '/api/bookings', { courtId, date: DATE, start: '11:00' }), 400);
  assertError(await call('POST', '/api/bookings', { ...valid, name: '' }), 400);
  assertError(await call('POST', '/api/bookings', { ...valid, name: 'x'.repeat(51) }), 400);
  assertError(await call('POST', '/api/bookings', { ...valid, date: '2025-02-30' }), 400);
  assertError(await call('POST', '/api/bookings', { ...valid, date: '2025-13-01' }), 400);
  assertError(await call('POST', '/api/bookings', { ...valid, start: '08:30' }), 400);
  assertError(await call('POST', '/api/bookings', { ...valid, start: '22:00' }), 400);

  const slots = await call('GET', `/api/slots?courtId=${courtId}&date=${DATE}`);
  const slot = slots.data.find((s: { start: string }) => s.start === '11:00');
  assert.equal(slot.booked, false);
});

test('POST /api/bookings answers 404 for an unknown court', async () => {
  assertError(
    await call('POST', '/api/bookings', { courtId: 9999, date: DATE, start: '11:00', name: 'Bob' }),
    404
  );
});

test('POST /api/bookings answers 409 for a taken slot', async () => {
  const body = { courtId, date: DATE, start: '13:00', name: 'Carol' };
  const first = await call('POST', '/api/bookings', body);
  assert.equal(first.status, 201);
  assertError(await call('POST', '/api/bookings', { ...body, name: 'Dave' }), 409);
});

test('two simultaneous bookings of one slot give one 201 and one 409', async () => {
  const body = { courtId, date: DATE, start: '15:00', name: 'Eve' };
  const results = await Promise.all([
    call('POST', '/api/bookings', body),
    call('POST', '/api/bookings', { ...body, name: 'Frank' }),
  ]);
  const statuses = results.map((r) => r.status).sort((a, b) => a - b);
  assert.deepEqual(statuses, [201, 409]);
  const loser = results.find((r) => r.status === 409);
  assert.ok(loser);
  assertError(loser, 409);

  const all = await call('GET', '/api/bookings');
  const matching = all.data.filter(
    (b: { courtId: number; date: string; start: string }) =>
      b.courtId === courtId && b.date === DATE && b.start === '15:00'
  );
  assert.equal(matching.length, 1);
});

test('GET /api/bookings/:id returns one booking or 404', async () => {
  const created = await call('POST', '/api/bookings', { courtId, date: DATE, start: '16:00', name: 'Grace' });
  assert.equal(created.status, 201);

  const res = await call('GET', `/api/bookings/${created.data.id}`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.data, created.data);

  assertError(await call('GET', '/api/bookings/999999'), 404);
  assertError(await call('GET', '/api/bookings/abc'), 404);
});

test('GET /api/bookings lists bookings with the booking shape', async () => {
  const res = await call('GET', '/api/bookings');
  assert.equal(res.status, 200);
  assert.ok(Array.isArray(res.data));
  assert.ok(res.data.length > 0);
  for (const b of res.data) {
    assert.deepEqual(Object.keys(b).sort(), ['courtId', 'date', 'end', 'id', 'name', 'start']);
  }
});

test('DELETE /api/bookings/:id cancels, then 404, and frees the slot', async () => {
  const created = await call('POST', '/api/bookings', { courtId, date: DATE, start: '18:00', name: 'Heidi' });
  assert.equal(created.status, 201);

  const del = await call('DELETE', `/api/bookings/${created.data.id}`);
  assert.equal(del.status, 204);
  assert.equal(del.data, null);

  assertError(await call('DELETE', `/api/bookings/${created.data.id}`), 404);
  assertError(await call('GET', `/api/bookings/${created.data.id}`), 404);

  const slots = await call('GET', `/api/slots?courtId=${courtId}&date=${DATE}`);
  const slot = slots.data.find((s: { start: string }) => s.start === '18:00');
  assert.equal(slot.booked, false);
  assert.equal(slot.bookingId, null);

  const again = await call('POST', '/api/bookings', { courtId, date: DATE, start: '18:00', name: 'Ivan' });
  assert.equal(again.status, 201);
});

test('unknown API paths and malformed JSON answer JSON errors', async () => {
  assertError(await call('GET', '/api/nope'), 404);

  const res = await fetch(baseUrl + '/api/bookings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{"courtId":',
  });
  const data = (await res.json()) as { error: unknown };
  assert.equal(res.status, 400);
  assert.equal(typeof data.error, 'string');
});