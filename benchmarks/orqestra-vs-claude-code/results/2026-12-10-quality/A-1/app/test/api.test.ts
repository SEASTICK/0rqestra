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
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => {
  server.close();
  store.close();
});

async function call(method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

test('GET /api/courts lists seeded courts', async () => {
  const r = await call('GET', '/api/courts');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.slice(0, 3), [
    { id: 1, name: 'Court 1' },
    { id: 2, name: 'Court 2' },
    { id: 3, name: 'Court 3' },
  ]);
});

test('POST /api/courts', async () => {
  assert.equal((await call('POST', '/api/courts', { name: '' })).status, 400);
  assert.equal((await call('POST', '/api/courts', {})).status, 400);
  assert.equal((await call('POST', '/api/courts', { name: 'x'.repeat(51) })).status, 400);
  const r = await call('POST', '/api/courts', { name: 'Glass court' });
  assert.equal(r.status, 201);
  assert.equal(r.body.name, 'Glass court');
  assert.equal(typeof r.body.id, 'number');
});

test('GET /api/slots', async () => {
  const r = await call('GET', '/api/slots?courtId=1&date=2026-06-01');
  assert.equal(r.status, 200);
  assert.equal(r.body.length, 14);
  assert.deepEqual(r.body[0], {
    courtId: 1,
    date: '2026-06-01',
    start: '08:00',
    end: '09:00',
    booked: false,
    bookingId: null,
  });
  assert.equal((await call('GET', '/api/slots?date=2026-06-01')).status, 400);
  assert.equal((await call('GET', '/api/slots?courtId=1&date=2026-6-1')).status, 400);
  assert.equal((await call('GET', '/api/slots?courtId=1')).status, 400);
  const nf = await call('GET', '/api/slots?courtId=999&date=2026-06-01');
  assert.equal(nf.status, 404);
  assert.equal(typeof nf.body.error, 'string');
});

test('booking lifecycle over HTTP', async () => {
  const input = { courtId: 1, date: '2026-06-01', start: '18:00', name: 'Ana' };
  const created = await call('POST', '/api/bookings', input);
  assert.equal(created.status, 201);
  assert.deepEqual(created.body, { id: created.body.id, ...input, end: '19:00' });

  const dup = await call('POST', '/api/bookings', { ...input, name: 'Ben' });
  assert.equal(dup.status, 409);
  assert.equal(typeof dup.body.error, 'string');

  const slots = await call('GET', '/api/slots?courtId=1&date=2026-06-01');
  const slot = slots.body.find((s: { start: string }) => s.start === '18:00');
  assert.equal(slot.booked, true);
  assert.equal(slot.bookingId, created.body.id);

  const one = await call('GET', `/api/bookings/${created.body.id}`);
  assert.deepEqual(one.body, created.body);
  const all = await call('GET', '/api/bookings');
  assert.ok(all.body.some((b: { id: number }) => b.id === created.body.id));

  const del = await call('DELETE', `/api/bookings/${created.body.id}`);
  assert.equal(del.status, 204);
  assert.equal((await call('DELETE', `/api/bookings/${created.body.id}`)).status, 404);
  assert.equal((await call('GET', `/api/bookings/${created.body.id}`)).status, 404);
  assert.equal((await call('GET', '/api/bookings/abc')).status, 404);

  const rebook = await call('POST', '/api/bookings', { ...input, name: 'Ben' });
  assert.equal(rebook.status, 201);
});

test('concurrent requests for the same slot: exactly one wins', async () => {
  const input = { courtId: 2, date: '2026-06-02', start: '20:00' };
  const results = await Promise.all(
    Array.from({ length: 10 }, (_, i) => call('POST', '/api/bookings', { ...input, name: `P${i}` })),
  );
  const statuses = results.map((r) => r.status).sort();
  assert.equal(statuses.filter((s) => s === 201).length, 1);
  assert.equal(statuses.filter((s) => s === 409).length, 9);
});

test('POST /api/bookings validation', async () => {
  const ok = { courtId: 1, date: '2026-06-03', start: '09:00', name: 'Ana' };
  for (const bad of [
    { ...ok, name: '' },
    { ...ok, name: undefined },
    { ...ok, name: 'x'.repeat(51) },
    { ...ok, date: '2026-02-31' },
    { ...ok, start: '09:30' },
    { ...ok, start: '22:00' },
  ]) {
    const r = await call('POST', '/api/bookings', bad);
    assert.equal(r.status, 400, JSON.stringify(bad));
    assert.equal(typeof r.body.error, 'string');
  }
  assert.equal((await call('POST', '/api/bookings', { ...ok, courtId: 999 })).status, 404);
  assert.equal((await call('POST', '/api/bookings', '{bad json')).status, 400);
});

test('GET / serves the page', async () => {
  const res = await fetch(base + '/');
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /id="court"/);
  assert.match(html, /id="slots"/);
});
