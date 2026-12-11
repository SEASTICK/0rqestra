import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { Store } from '../src/store.ts';

describe('REST API', () => {
  let store: Store;
  let server: Server;
  let base: string;

  before(async () => {
    store = new Store(':memory:');
    store.seedCourts();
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
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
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
    assert.equal((await call('POST', '/api/courts', {})).status, 400);
    assert.equal((await call('POST', '/api/courts', { name: '' })).status, 400);
    assert.equal((await call('POST', '/api/courts', { name: 'x'.repeat(51) })).status, 400);
    const r = await call('POST', '/api/courts', { name: 'Center' });
    assert.equal(r.status, 201);
    assert.equal(r.body.name, 'Center');
    assert.equal(typeof r.body.id, 'number');
  });

  test('booking lifecycle', async () => {
    const date = '2027-01-15';
    let slots = await call('GET', `/api/slots?courtId=1&date=${date}`);
    assert.equal(slots.status, 200);
    assert.equal(slots.body.length, 14);
    assert.deepEqual(slots.body[0], { courtId: 1, date, start: '08:00', end: '09:00', booked: false, bookingId: null });

    const created = await call('POST', '/api/bookings', { courtId: 1, date, start: '08:00', name: 'Ana' });
    assert.equal(created.status, 201);
    assert.deepEqual(created.body, { id: created.body.id, courtId: 1, date, start: '08:00', end: '09:00', name: 'Ana' });

    const dup = await call('POST', '/api/bookings', { courtId: 1, date, start: '08:00', name: 'Bo' });
    assert.equal(dup.status, 409);
    assert.equal(typeof dup.body.error, 'string');

    slots = await call('GET', `/api/slots?courtId=1&date=${date}`);
    assert.equal(slots.body[0].booked, true);
    assert.equal(slots.body[0].bookingId, created.body.id);

    const one = await call('GET', `/api/bookings/${created.body.id}`);
    assert.deepEqual(one.body, created.body);
    const all = await call('GET', '/api/bookings');
    assert.ok(all.body.some((b: { id: number }) => b.id === created.body.id));

    const del = await call('DELETE', `/api/bookings/${created.body.id}`);
    assert.equal(del.status, 204);
    assert.equal((await call('DELETE', `/api/bookings/${created.body.id}`)).status, 404);
    assert.equal((await call('GET', `/api/bookings/${created.body.id}`)).status, 404);
  });

  test('parallel requests for the same slot: exactly one 201', async () => {
    const body = { courtId: 2, date: '2027-01-16', start: '19:00', name: 'Racer' };
    const results = await Promise.all(Array.from({ length: 10 }, () => call('POST', '/api/bookings', body)));
    assert.equal(results.filter((r) => r.status === 201).length, 1);
    assert.equal(results.filter((r) => r.status === 409).length, 9);
  });

  test('error statuses', async () => {
    assert.equal((await call('GET', '/api/slots?date=2027-01-15')).status, 400);
    assert.equal((await call('GET', '/api/slots?courtId=1&date=2027-1-15')).status, 400);
    assert.equal((await call('GET', '/api/slots?courtId=99&date=2027-01-15')).status, 404);
    const ok = { courtId: 1, date: '2027-01-17', start: '09:00', name: 'Ana' };
    assert.equal((await call('POST', '/api/bookings', { ...ok, name: '' })).status, 400);
    assert.equal((await call('POST', '/api/bookings', { ...ok, start: '09:30' })).status, 400);
    assert.equal((await call('POST', '/api/bookings', { ...ok, courtId: 99 })).status, 404);
    assert.equal((await call('GET', '/api/bookings/12345')).status, 404);
    const bad = await fetch(base + '/api/bookings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{bad json',
    });
    assert.equal(bad.status, 400);
    assert.equal(typeof (await bad.json()).error, 'string');
  });

  test('GET / serves the page', async () => {
    const res = await fetch(base + '/');
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /id="court"/);
    assert.match(html, /id="slots"/);
  });
});
