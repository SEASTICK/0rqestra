import { test, beforeEach, afterEach } from 'node:test';
import { strict as assert } from 'node:assert';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { openDatabase } from '../src/db.ts';

const DATE = '2030-06-15';
const STARTS = [
  '08:00', '09:00', '10:00', '11:00', '12:00', '13:00', '14:00',
  '15:00', '16:00', '17:00', '18:00', '19:00', '20:00', '21:00',
];

let server: Server;
let base = '';

interface Result {
  status: number;
  body: any;
}

beforeEach(async () => {
  const app = createApp(openDatabase(':memory:'));
  server = await new Promise<Server>((resolve, reject) => {
    const s: Server = app.listen(0, (err?: Error) => {
      if (err) reject(err);
      else resolve(s);
    });
    s.once('error', reject);
  });
  const addr = server.address() as AddressInfo;
  base = `http://127.0.0.1:${addr.port}`;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => {
    server.close((err?: Error) => (err ? reject(err) : resolve()));
  });
});

async function req(method: string, path: string, body?: unknown): Promise<Result> {
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.headers = { 'content-type': 'application/json' };
    init.body = JSON.stringify(body);
  }
  const res = await fetch(base + path, init);
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function createCourt(name = 'Test court'): Promise<number> {
  const r = await req('POST', '/api/courts', { name });
  assert.equal(r.status, 201);
  assert.equal(typeof r.body.id, 'number');
  return r.body.id as number;
}

function book(courtId: unknown, date: unknown, start: unknown, name: unknown): Promise<Result> {
  return req('POST', '/api/bookings', { courtId, date, start, name });
}

function assertError(r: Result, status: number): void {
  assert.equal(r.status, status, `expected ${status}, got ${r.status}: ${JSON.stringify(r.body)}`);
  assert.equal(typeof r.body?.error, 'string');
}

test('slots: 14 free one-hour slots in time order', async () => {
  const courtId = await createCourt();
  const r = await req('GET', `/api/slots?courtId=${courtId}&date=${DATE}`);
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.body));
  assert.equal(r.body.length, 14);
  assert.deepEqual(r.body.map((s: any) => s.start), STARTS);
  for (const s of r.body) {
    const hour = Number(String(s.start).slice(0, 2));
    assert.equal(s.end, `${String(hour + 1).padStart(2, '0')}:00`);
    assert.equal(s.courtId, courtId);
    assert.equal(s.date, DATE);
    assert.equal(s.booked, false);
    assert.equal(s.bookingId, null);
  }
});

test('booking: 201 with full shape and slot becomes booked', async () => {
  const courtId = await createCourt();
  const r = await book(courtId, DATE, '10:00', 'Alice');
  assert.equal(r.status, 201);
  assert.equal(typeof r.body.id, 'number');
  assert.equal(r.body.courtId, courtId);
  assert.equal(r.body.date, DATE);
  assert.equal(r.body.start, '10:00');
  assert.equal(r.body.end, '11:00');
  assert.equal(r.body.name, 'Alice');

  const slots = await req('GET', `/api/slots?courtId=${courtId}&date=${DATE}`);
  const slot = slots.body.find((s: any) => s.start === '10:00');
  assert.equal(slot.booked, true);
  assert.equal(slot.bookingId, r.body.id);
  assert.equal(slots.body.filter((s: any) => s.booked).length, 1);

  const one = await req('GET', `/api/bookings/${r.body.id}`);
  assert.equal(one.status, 200);
  assert.deepEqual(one.body, r.body);

  const all = await req('GET', '/api/bookings');
  assert.equal(all.status, 200);
  assert.ok(all.body.some((b: any) => b.id === r.body.id));
});

test('double booking: second request for same slot gets 409', async () => {
  const courtId = await createCourt();
  assert.equal((await book(courtId, DATE, '18:00', 'Alice')).status, 201);
  assertError(await book(courtId, DATE, '18:00', 'Bob'), 409);

  // Same start on another date or another court is a different slot.
  assert.equal((await book(courtId, '2030-06-16', '18:00', 'Bob')).status, 201);
  const other = await createCourt('Other court');
  assert.equal((await book(other, DATE, '18:00', 'Bob')).status, 201);
});

test('double booking: two concurrent requests yield exactly one 201 and one 409', async () => {
  const courtId = await createCourt();
  const results = await Promise.all([
    book(courtId, DATE, '19:00', 'Alice'),
    book(courtId, DATE, '19:00', 'Bob'),
  ]);
  const statuses = results.map((r) => r.status).sort((a, b) => a - b);
  assert.deepEqual(statuses, [201, 409]);
  const loser = results.find((r) => r.status === 409);
  assert.equal(typeof loser?.body?.error, 'string');

  const all = await req('GET', '/api/bookings');
  const matching = all.body.filter(
    (b: any) => b.courtId === courtId && b.date === DATE && b.start === '19:00',
  );
  assert.equal(matching.length, 1);
});

test('cancellation: DELETE 204 frees the slot, second DELETE 404', async () => {
  const courtId = await createCourt();
  const created = await book(courtId, DATE, '12:00', 'Alice');
  assert.equal(created.status, 201);
  const id = created.body.id as number;

  const del = await req('DELETE', `/api/bookings/${id}`);
  assert.equal(del.status, 204);

  const slots = await req('GET', `/api/slots?courtId=${courtId}&date=${DATE}`);
  const slot = slots.body.find((s: any) => s.start === '12:00');
  assert.equal(slot.booked, false);
  assert.equal(slot.bookingId, null);

  assertError(await req('GET', `/api/bookings/${id}`), 404);
  assertError(await req('DELETE', `/api/bookings/${id}`), 404);

  // The freed slot can be booked again.
  assert.equal((await book(courtId, DATE, '12:00', 'Bob')).status, 201);
});

test('unknown booking id: GET and DELETE give 404', async () => {
  assertError(await req('GET', '/api/bookings/999999'), 404);
  assertError(await req('DELETE', '/api/bookings/999999'), 404);
});

test('booking validation: 400 for invalid input', async () => {
  const courtId = await createCourt();
  const cases: Array<[string, Record<string, unknown>]> = [
    ['missing name', { courtId, date: DATE, start: '10:00' }],
    ['empty name', { courtId, date: DATE, start: '10:00', name: '' }],
    ['name over 50 chars', { courtId, date: DATE, start: '10:00', name: 'x'.repeat(51) }],
    ['missing date', { courtId, start: '10:00', name: 'Alice' }],
    ['malformed date', { courtId, date: '15-06-2030', start: '10:00', name: 'Alice' }],
    ['non-date string', { courtId, date: 'tomorrow', start: '10:00', name: 'Alice' }],
    ['impossible date', { courtId, date: '2030-02-30', start: '10:00', name: 'Alice' }],
    ['month 13', { courtId, date: '2030-13-01', start: '10:00', name: 'Alice' }],
    ['missing start', { courtId, date: DATE, name: 'Alice' }],
    ['start before opening', { courtId, date: DATE, start: '07:00', name: 'Alice' }],
    ['start at closing', { courtId, date: DATE, start: '22:00', name: 'Alice' }],
    ['start not on the hour', { courtId, date: DATE, start: '09:30', name: 'Alice' }],
    ['start without leading zero', { courtId, date: DATE, start: '9:00', name: 'Alice' }],
  ];
  for (const [label, body] of cases) {
    const r = await req('POST', '/api/bookings', body);
    assert.equal(r.status, 400, `${label}: expected 400, got ${r.status}`);
    assert.equal(typeof r.body?.error, 'string', `${label}: missing error message`);
  }

  // Boundary: exactly 50 characters is allowed.
  assert.equal((await book(courtId, DATE, '21:00', 'y'.repeat(50))).status, 201);
  // Nothing invalid was stored.
  const all = await req('GET', '/api/bookings');
  assert.equal(all.body.length, 1);
});

test('booking for unknown court gives 404', async () => {
  assertError(await book(999999, DATE, '10:00', 'Alice'), 404);
});

test('slots: 400 for bad date or missing courtId, 404 for unknown court', async () => {
  const courtId = await createCourt();
  assertError(await req('GET', `/api/slots?courtId=${courtId}&date=2030-02-30`), 400);
  assertError(await req('GET', `/api/slots?courtId=${courtId}&date=nope`), 400);
  assertError(await req('GET', `/api/slots?courtId=${courtId}`), 400);
  assertError(await req('GET', `/api/slots?date=${DATE}`), 400);
  assertError(await req('GET', `/api/slots?courtId=999999&date=${DATE}`), 404);
});

test('courts: create and list, 400 for missing, empty or long name', async () => {
  const id = await createCourt('Center court');
  const list = await req('GET', '/api/courts');
  assert.equal(list.status, 200);
  assert.ok(list.body.some((c: any) => c.id === id && c.name === 'Center court'));

  assertError(await req('POST', '/api/courts', {}), 400);
  assertError(await req('POST', '/api/courts', { name: '' }), 400);
  assertError(await req('POST', '/api/courts', { name: 'c'.repeat(51) }), 400);

  const ok = await req('POST', '/api/courts', { name: 'c'.repeat(50) });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.name, 'c'.repeat(50));
});