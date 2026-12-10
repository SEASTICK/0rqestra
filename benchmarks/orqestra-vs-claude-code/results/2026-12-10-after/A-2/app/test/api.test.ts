import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Store } from '../src/store.ts';
import { createApp } from '../src/app.ts';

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
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

test('courts endpoints', async () => {
  const list = await call('GET', '/api/courts');
  assert.equal(list.status, 200);
  assert.equal(list.body.length, 3);
  const created = await call('POST', '/api/courts', { name: 'Court 4' });
  assert.equal(created.status, 201);
  assert.equal(created.body.name, 'Court 4');
  const bad = await call('POST', '/api/courts', { name: '' });
  assert.equal(bad.status, 400);
  assert.equal(typeof bad.body.error, 'string');
  assert.equal((await call('POST', '/api/courts', {})).status, 400);
});

test('booking lifecycle over HTTP', async () => {
  const req = { courtId: 1, date: '2026-12-10', start: '18:00', name: 'Alex' };
  const created = await call('POST', '/api/bookings', req);
  assert.equal(created.status, 201);
  assert.equal(created.body.end, '19:00');

  const dup = await call('POST', '/api/bookings', { ...req, name: 'Sam' });
  assert.equal(dup.status, 409);
  assert.equal(typeof dup.body.error, 'string');

  const slots = await call('GET', '/api/slots?courtId=1&date=2026-12-10');
  assert.equal(slots.status, 200);
  assert.equal(slots.body.length, 14);
  const s = slots.body.find((x: { start: string }) => x.start === '18:00');
  assert.equal(s.booked, true);
  assert.equal(s.bookingId, created.body.id);

  assert.deepEqual((await call('GET', `/api/bookings/${created.body.id}`)).body, created.body);
  assert.ok((await call('GET', '/api/bookings')).body.some((b: { id: number }) => b.id === created.body.id));

  assert.equal((await call('DELETE', `/api/bookings/${created.body.id}`)).status, 204);
  assert.equal((await call('DELETE', `/api/bookings/${created.body.id}`)).status, 404);
  assert.equal((await call('GET', `/api/bookings/${created.body.id}`)).status, 404);
  assert.equal((await call('GET', '/api/bookings/abc')).status, 404);
});

test('concurrent requests for the same slot: exactly one wins', async () => {
  const req = { courtId: 2, date: '2026-12-11', start: '20:00' };
  const results = await Promise.all(
    Array.from({ length: 10 }, (_, i) => call('POST', '/api/bookings', { ...req, name: `P${i}` })),
  );
  const statuses = results.map((r) => r.status).sort();
  assert.equal(statuses.filter((s) => s === 201).length, 1);
  assert.equal(statuses.filter((s) => s === 409).length, 9);
});

test('error statuses', async () => {
  assert.equal((await call('GET', '/api/slots?date=2026-12-10')).status, 400);
  assert.equal((await call('GET', '/api/slots?courtId=1&date=2026-02-31')).status, 400);
  assert.equal((await call('GET', '/api/slots?courtId=999&date=2026-12-10')).status, 404);
  assert.equal(
    (await call('POST', '/api/bookings', { courtId: 999, date: '2026-12-10', start: '10:00', name: 'A' })).status,
    404,
  );
  assert.equal(
    (await call('POST', '/api/bookings', { courtId: 1, date: '2026-12-10', start: '10:00' })).status,
    400,
  );
  const badJson = await fetch(base + '/api/bookings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{bad',
  });
  assert.equal(badJson.status, 400);
});

test('serves the page', async () => {
  const res = await fetch(base + '/');
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /id="slots"/);
  assert.match(html, /id="court"/);
});
