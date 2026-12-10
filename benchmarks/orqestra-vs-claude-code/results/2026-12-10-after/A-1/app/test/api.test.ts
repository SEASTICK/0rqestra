import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { openDb, seedCourts } from '../src/db.ts';
import { createApp } from '../src/app.ts';

let server: Server;
let base: string;

before(async () => {
  const db = openDb(':memory:');
  seedCourts(db);
  server = createApp(db).listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => {
  server.close();
});

async function req(method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

test('GET /api/courts lists seeded courts', async () => {
  const r = await req('GET', '/api/courts');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.slice(0, 3), [
    { id: 1, name: 'Court 1' },
    { id: 2, name: 'Court 2' },
    { id: 3, name: 'Court 3' },
  ]);
});

test('POST /api/courts validates and creates', async () => {
  assert.equal((await req('POST', '/api/courts', {})).status, 400);
  assert.equal((await req('POST', '/api/courts', { name: 'x'.repeat(51) })).status, 400);
  const r = await req('POST', '/api/courts', { name: 'Center' });
  assert.equal(r.status, 201);
  assert.equal(r.body.name, 'Center');
  assert.equal(typeof r.body.id, 'number');
});

test('booking lifecycle over HTTP', async () => {
  const create = await req('POST', '/api/bookings', { courtId: 1, date: '2027-01-05', start: '08:00', name: 'Alex' });
  assert.equal(create.status, 201);
  assert.deepEqual(create.body, { id: create.body.id, courtId: 1, date: '2027-01-05', start: '08:00', end: '09:00', name: 'Alex' });

  const dup = await req('POST', '/api/bookings', { courtId: 1, date: '2027-01-05', start: '08:00', name: 'Sam' });
  assert.equal(dup.status, 409);
  assert.equal(typeof dup.body.error, 'string');

  const slots = await req('GET', '/api/slots?courtId=1&date=2027-01-05');
  assert.equal(slots.status, 200);
  assert.equal(slots.body.length, 14);
  assert.equal(slots.body[0].booked, true);
  assert.equal(slots.body[0].bookingId, create.body.id);

  assert.equal((await req('GET', `/api/bookings/${create.body.id}`)).status, 200);
  const list = await req('GET', '/api/bookings');
  assert.ok(list.body.some((b: { id: number }) => b.id === create.body.id));

  assert.equal((await req('DELETE', `/api/bookings/${create.body.id}`)).status, 204);
  assert.equal((await req('DELETE', `/api/bookings/${create.body.id}`)).status, 404);
  assert.equal((await req('GET', `/api/bookings/${create.body.id}`)).status, 404);
});

test('concurrent requests for the same slot: exactly one wins', async () => {
  const results = await Promise.all(
    Array.from({ length: 10 }, (_, i) =>
      req('POST', '/api/bookings', { courtId: 2, date: '2027-01-06', start: '12:00', name: `P${i}` }),
    ),
  );
  const statuses = results.map((r) => r.status).sort();
  assert.equal(statuses.filter((s) => s === 201).length, 1);
  assert.equal(statuses.filter((s) => s === 409).length, 9);
});

test('error statuses for invalid input', async () => {
  assert.equal((await req('GET', '/api/slots?date=2027-01-05')).status, 400);
  assert.equal((await req('GET', '/api/slots?courtId=1&date=2027-1-5')).status, 400);
  assert.equal((await req('GET', '/api/slots?courtId=99&date=2027-01-05')).status, 404);
  const ok = { courtId: 1, date: '2027-01-05', start: '09:00', name: 'Alex' };
  assert.equal((await req('POST', '/api/bookings', { ...ok, name: '' })).status, 400);
  assert.equal((await req('POST', '/api/bookings', { ...ok, start: '22:00' })).status, 400);
  assert.equal((await req('POST', '/api/bookings', { ...ok, date: 'nope' })).status, 400);
  assert.equal((await req('POST', '/api/bookings', { ...ok, courtId: 99 })).status, 404);
  const bad = await fetch(base + '/api/bookings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{bad' });
  assert.equal(bad.status, 400);
  assert.equal(typeof ((await bad.json()) as { error: unknown }).error, 'string');
});

test('GET / serves the page', async () => {
  const res = await fetch(base + '/');
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /id="court"/);
  assert.match(html, /id="slots"/);
});
