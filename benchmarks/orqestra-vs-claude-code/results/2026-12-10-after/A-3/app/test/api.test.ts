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
  server = createApp(store).listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  store.close();
});

async function call(method: string, url: string, body?: unknown): Promise<{ status: number; data: any }> {
  const res = await fetch(base + url, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null };
}

test('GET /api/courts', async () => {
  const r = await call('GET', '/api/courts');
  assert.equal(r.status, 200);
  assert.equal(r.data.length, 3);
  assert.deepEqual(r.data[0], { id: 1, name: 'Court 1' });
});

test('POST /api/courts', async () => {
  assert.equal((await call('POST', '/api/courts', {})).status, 400);
  assert.equal((await call('POST', '/api/courts', { name: '' })).status, 400);
  const r = await call('POST', '/api/courts', { name: 'Court 4' });
  assert.equal(r.status, 201);
  assert.equal(r.data.name, 'Court 4');
  assert.equal(typeof r.data.id, 'number');
});

test('slots, booking, double booking, cancel', async () => {
  let r = await call('GET', '/api/slots?courtId=1&date=2026-12-10');
  assert.equal(r.status, 200);
  assert.equal(r.data.length, 14);
  assert.deepEqual(r.data[0], { courtId: 1, date: '2026-12-10', start: '08:00', end: '09:00', booked: false, bookingId: null });

  r = await call('POST', '/api/bookings', { courtId: 1, date: '2026-12-10', start: '18:00', name: 'Alex' });
  assert.equal(r.status, 201);
  const id = r.data.id;
  assert.deepEqual(r.data, { id, courtId: 1, date: '2026-12-10', start: '18:00', end: '19:00', name: 'Alex' });

  // concurrent duplicates: exactly zero succeed (already booked)
  const dupes = await Promise.all(
    Array.from({ length: 5 }, () => call('POST', '/api/bookings', { courtId: 1, date: '2026-12-10', start: '18:00', name: 'Sam' })),
  );
  assert.ok(dupes.every((d) => d.status === 409 && typeof d.data.error === 'string'));

  r = await call('GET', `/api/bookings/${id}`);
  assert.equal(r.status, 200);
  r = await call('GET', '/api/bookings');
  assert.equal(r.data.length, 1);

  r = await call('GET', '/api/slots?courtId=1&date=2026-12-10');
  assert.equal(r.data[10].booked, true);
  assert.equal(r.data[10].bookingId, id);

  assert.equal((await call('DELETE', `/api/bookings/${id}`)).status, 204);
  assert.equal((await call('DELETE', `/api/bookings/${id}`)).status, 404);
  assert.equal((await call('GET', `/api/bookings/${id}`)).status, 404);
  assert.equal((await call('GET', '/api/bookings/abc')).status, 404);
});

test('concurrent requests for a free slot: exactly one wins', async () => {
  const results = await Promise.all(
    Array.from({ length: 10 }, (_, i) => call('POST', '/api/bookings', { courtId: 2, date: '2026-12-11', start: '09:00', name: `P${i}` })),
  );
  assert.equal(results.filter((r) => r.status === 201).length, 1);
  assert.equal(results.filter((r) => r.status === 409).length, 9);
});

test('validation errors', async () => {
  const ok = { courtId: 1, date: '2026-12-12', start: '10:00', name: 'Alex' };
  for (const bad of [
    { ...ok, name: '' },
    { ...ok, name: undefined },
    { ...ok, name: 'x'.repeat(51) },
    { ...ok, date: '2026-02-30' },
    { ...ok, start: '22:00' },
  ]) {
    const r = await call('POST', '/api/bookings', bad);
    assert.equal(r.status, 400, JSON.stringify(bad));
    assert.equal(typeof r.data.error, 'string');
  }
  assert.equal((await call('POST', '/api/bookings', { ...ok, courtId: 999 })).status, 404);
  assert.equal((await call('POST', '/api/bookings', '{bad json')).status, 400);
  assert.equal((await call('GET', '/api/slots?date=2026-12-10')).status, 400);
  assert.equal((await call('GET', '/api/slots?courtId=1&date=2026-1-1')).status, 400);
  assert.equal((await call('GET', '/api/slots?courtId=999&date=2026-12-10')).status, 404);
});

test('GET / serves the page', async () => {
  const res = await fetch(base + '/');
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /id="slots"/);
  assert.match(html, /<select id="court"/);
});
