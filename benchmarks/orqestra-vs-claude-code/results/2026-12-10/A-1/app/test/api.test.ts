import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { Store } from '../src/store.ts';

let server: Server;
let store: Store;
let base: string;

before(async () => {
  store = new Store(':memory:');
  store.seedDefaultCourts();
  server = createApp(store).listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => {
  server.close();
  store.close();
});

async function call(method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

test('GET /api/courts', async () => {
  const r = await call('GET', '/api/courts');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, [
    { id: 1, name: 'Court 1' },
    { id: 2, name: 'Court 2' },
    { id: 3, name: 'Court 3' },
  ]);
});

test('POST /api/courts', async () => {
  assert.equal((await call('POST', '/api/courts', { name: 'Court 4' })).status, 201);
  assert.equal((await call('POST', '/api/courts', {})).status, 400);
  assert.equal((await call('POST', '/api/courts', { name: '' })).status, 400);
  const r = await call('POST', '/api/courts', { name: 'x'.repeat(51) });
  assert.equal(r.status, 400);
  assert.equal(typeof r.body.error, 'string');
});

test('booking lifecycle over HTTP', async () => {
  const date = '2026-12-24';
  let r = await call('POST', '/api/bookings', { courtId: 2, date, start: '18:00', name: 'Alex' });
  assert.equal(r.status, 201);
  const booking = r.body;
  assert.deepEqual(booking, { id: booking.id, courtId: 2, date, start: '18:00', end: '19:00', name: 'Alex' });

  r = await call('GET', `/api/slots?courtId=2&date=${date}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.length, 14);
  assert.deepEqual(r.body[10], { courtId: 2, date, start: '18:00', end: '19:00', booked: true, bookingId: booking.id });

  assert.equal((await call('GET', `/api/bookings/${booking.id}`)).status, 200);
  assert.ok((await call('GET', '/api/bookings')).body.some((b: { id: number }) => b.id === booking.id));

  r = await call('POST', '/api/bookings', { courtId: 2, date, start: '18:00', name: 'Sam' });
  assert.equal(r.status, 409);
  assert.equal(typeof r.body.error, 'string');

  r = await call('DELETE', `/api/bookings/${booking.id}`);
  assert.equal(r.status, 204);
  assert.equal((await call('DELETE', `/api/bookings/${booking.id}`)).status, 404);
  assert.equal((await call('GET', `/api/bookings/${booking.id}`)).status, 404);
});

test('concurrent requests for the same slot: exactly one wins', async () => {
  const results = await Promise.all(
    Array.from({ length: 10 }, (_, i) =>
      call('POST', '/api/bookings', { courtId: 1, date: '2026-12-31', start: '20:00', name: `P${i}` }),
    ),
  );
  const statuses = results.map((r) => r.status).sort();
  assert.equal(statuses.filter((s) => s === 201).length, 1);
  assert.equal(statuses.filter((s) => s === 409).length, 9);
});

test('validation errors', async () => {
  const ok = { courtId: 1, date: '2026-12-10', start: '09:00', name: 'A' };
  for (const bad of [
    { ...ok, name: '' },
    { ...ok, name: undefined },
    { ...ok, name: 'x'.repeat(51) },
    { ...ok, date: '2026-02-31' },
    { ...ok, start: '22:00' },
    { ...ok, start: '9:00' },
  ]) {
    assert.equal((await call('POST', '/api/bookings', bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await call('POST', '/api/bookings', { ...ok, courtId: 999 })).status, 404);
  assert.equal((await call('POST', '/api/bookings', '{bad json')).status, 400);
  assert.equal((await call('GET', '/api/slots?date=2026-12-10')).status, 400);
  assert.equal((await call('GET', '/api/slots?courtId=1&date=nope')).status, 400);
  assert.equal((await call('GET', '/api/slots?courtId=999&date=2026-12-10')).status, 404);
  assert.equal((await call('GET', '/api/bookings/999')).status, 404);
});

test('GET / serves the page', async () => {
  const res = await fetch(base + '/');
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /id="court"/);
  assert.match(html, /id="slots"/);
});
