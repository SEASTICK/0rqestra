import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Store } from '../src/store.ts';
import { createApp } from '../src/app.ts';

let store: Store;
let server: Server;
let base: string;

before(async () => {
  store = new Store(':memory:');
  store.seedCourts();
  server = createApp(store).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  store.close();
});

async function req(method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

test('courts endpoints', async () => {
  const list = await req('GET', '/api/courts');
  assert.equal(list.status, 200);
  assert.equal(list.body.length, 3);
  assert.deepEqual(Object.keys(list.body[0]).sort(), ['id', 'name']);

  const created = await req('POST', '/api/courts', { name: 'Center' });
  assert.equal(created.status, 201);
  assert.equal(created.body.name, 'Center');
  for (const body of [{}, { name: '' }, { name: 'x'.repeat(51) }]) {
    const r = await req('POST', '/api/courts', body);
    assert.equal(r.status, 400);
    assert.equal(typeof r.body.error, 'string');
  }
});

test('slots endpoint', async () => {
  const ok = await req('GET', '/api/slots?courtId=1&date=2026-12-10');
  assert.equal(ok.status, 200);
  assert.equal(ok.body.length, 14);
  assert.deepEqual(ok.body[0], {
    courtId: 1, date: '2026-12-10', start: '08:00', end: '09:00', booked: false, bookingId: null,
  });
  assert.equal((await req('GET', '/api/slots?date=2026-12-10')).status, 400);
  assert.equal((await req('GET', '/api/slots?courtId=1&date=2026-02-31')).status, 400);
  assert.equal((await req('GET', '/api/slots?courtId=1')).status, 400);
  assert.equal((await req('GET', '/api/slots?courtId=999&date=2026-12-10')).status, 404);
});

test('booking lifecycle with double booking and cancellation', async () => {
  const payload = { courtId: 2, date: '2026-12-11', start: '18:00', name: 'Alex' };
  const created = await req('POST', '/api/bookings', payload);
  assert.equal(created.status, 201);
  assert.deepEqual(created.body, { id: created.body.id, ...payload, end: '19:00' });

  const dup = await req('POST', '/api/bookings', { ...payload, name: 'Sam' });
  assert.equal(dup.status, 409);
  assert.equal(typeof dup.body.error, 'string');

  const slots = await req('GET', '/api/slots?courtId=2&date=2026-12-11');
  const slot = slots.body.find((s: { start: string }) => s.start === '18:00');
  assert.equal(slot.booked, true);
  assert.equal(slot.bookingId, created.body.id);

  assert.deepEqual((await req('GET', `/api/bookings/${created.body.id}`)).body, created.body);
  const all = await req('GET', '/api/bookings');
  assert.ok(all.body.some((b: { id: number }) => b.id === created.body.id));

  assert.equal((await req('DELETE', `/api/bookings/${created.body.id}`)).status, 204);
  assert.equal((await req('DELETE', `/api/bookings/${created.body.id}`)).status, 404);
  assert.equal((await req('GET', `/api/bookings/${created.body.id}`)).status, 404);
  assert.equal((await req('GET', '/api/bookings/abc')).status, 404);
  assert.equal((await req('POST', '/api/bookings', payload)).status, 201);
});

test('concurrent requests for the same slot: exactly one succeeds', async () => {
  const payload = { courtId: 3, date: '2026-12-12', start: '20:00' };
  const results = await Promise.all(
    Array.from({ length: 10 }, (_, i) => req('POST', '/api/bookings', { ...payload, name: `P${i}` })),
  );
  const statuses = results.map((r) => r.status).sort();
  assert.equal(statuses.filter((s) => s === 201).length, 1);
  assert.equal(statuses.filter((s) => s === 409).length, 9);
});

test('booking validation errors', async () => {
  const good = { courtId: 1, date: '2026-12-13', start: '08:00', name: 'Alex' };
  const cases: [unknown, number][] = [
    [{ ...good, name: undefined }, 400],
    [{ ...good, name: '' }, 400],
    [{ ...good, name: 'x'.repeat(51) }, 400],
    [{ ...good, date: '2026-13-01' }, 400],
    [{ ...good, start: '22:00' }, 400],
    [{ ...good, start: '08:30' }, 400],
    [{ ...good, courtId: undefined }, 400],
    [{ ...good, courtId: 999 }, 404],
    ['{not json', 400],
  ];
  for (const [body, status] of cases) {
    const r = await req('POST', '/api/bookings', body);
    assert.equal(r.status, status, JSON.stringify(body));
    assert.equal(typeof r.body.error, 'string');
  }
});

test('serves the page', async () => {
  const res = await fetch(base + '/');
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /id="court"/);
  assert.match(html, /id="slots"/);
});
