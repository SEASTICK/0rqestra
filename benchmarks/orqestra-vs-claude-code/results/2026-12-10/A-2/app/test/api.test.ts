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
    server = createApp(store).listen(0);
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    store.close();
  });

  async function call(method: string, url: string, body?: unknown) {
    const res = await fetch(base + url, {
      method,
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }

  test('GET /api/courts', async () => {
    const r = await call('GET', '/api/courts');
    assert.equal(r.status, 200);
    assert.equal(r.body.length, 3);
    assert.deepEqual(r.body[0], { id: 1, name: 'Court 1' });
  });

  test('POST /api/courts', async () => {
    const r = await call('POST', '/api/courts', { name: 'Court 4' });
    assert.equal(r.status, 201);
    assert.equal(r.body.name, 'Court 4');
    assert.equal(typeof r.body.id, 'number');
    assert.equal((await call('POST', '/api/courts', {})).status, 400);
    assert.equal((await call('POST', '/api/courts', { name: '' })).status, 400);
    const long = await call('POST', '/api/courts', { name: 'x'.repeat(51) });
    assert.equal(long.status, 400);
    assert.equal(typeof long.body.error, 'string');
  });

  test('GET /api/slots', async () => {
    const r = await call('GET', '/api/slots?courtId=1&date=2026-12-10');
    assert.equal(r.status, 200);
    assert.equal(r.body.length, 14);
    assert.deepEqual(r.body[0], { courtId: 1, date: '2026-12-10', start: '08:00', end: '09:00', booked: false, bookingId: null });
    assert.equal((await call('GET', '/api/slots?date=2026-12-10')).status, 400);
    assert.equal((await call('GET', '/api/slots?courtId=1&date=nope')).status, 400);
    assert.equal((await call('GET', '/api/slots?courtId=1')).status, 400);
    assert.equal((await call('GET', '/api/slots?courtId=999&date=2026-12-10')).status, 404);
  });

  test('booking lifecycle', async () => {
    const created = await call('POST', '/api/bookings', { courtId: 1, date: '2026-12-11', start: '09:00', name: 'Alex' });
    assert.equal(created.status, 201);
    assert.deepEqual(created.body, { id: created.body.id, courtId: 1, date: '2026-12-11', start: '09:00', end: '10:00', name: 'Alex' });
    const id = created.body.id;

    const dup = await call('POST', '/api/bookings', { courtId: 1, date: '2026-12-11', start: '09:00', name: 'Sam' });
    assert.equal(dup.status, 409);
    assert.equal(typeof dup.body.error, 'string');

    assert.deepEqual((await call('GET', `/api/bookings/${id}`)).body, created.body);
    const all = await call('GET', '/api/bookings');
    assert.ok(all.body.some((b: { id: number }) => b.id === id));

    const slot = (await call('GET', '/api/slots?courtId=1&date=2026-12-11')).body[1];
    assert.equal(slot.booked, true);
    assert.equal(slot.bookingId, id);

    assert.equal((await call('DELETE', `/api/bookings/${id}`)).status, 204);
    assert.equal((await call('DELETE', `/api/bookings/${id}`)).status, 404);
    assert.equal((await call('GET', `/api/bookings/${id}`)).status, 404);
    assert.equal((await call('GET', '/api/slots?courtId=1&date=2026-12-11')).body[1].booked, false);
  });

  test('booking validation errors', async () => {
    const ok = { courtId: 1, date: '2026-12-12', start: '10:00', name: 'Alex' };
    for (const bad of [
      { ...ok, name: '' },
      { ...ok, name: undefined },
      { ...ok, name: 'x'.repeat(51) },
      { ...ok, date: '2026-02-31' },
      { ...ok, start: '22:00' },
      { ...ok, start: '10:15' },
    ]) {
      const r = await call('POST', '/api/bookings', bad);
      assert.equal(r.status, 400, JSON.stringify(bad));
      assert.equal(typeof r.body.error, 'string');
    }
    assert.equal((await call('POST', '/api/bookings', { ...ok, courtId: 999 })).status, 404);
    assert.equal((await call('POST', '/api/bookings', '{not json')).status, 400);
    assert.equal((await call('GET', '/api/bookings/abc')).status, 404);
  });

  test('concurrent requests for the same slot: exactly one succeeds', async () => {
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        call('POST', '/api/bookings', { courtId: 2, date: '2026-12-13', start: '18:00', name: `P${i}` }),
      ),
    );
    const statuses = results.map((r) => r.status).sort();
    assert.equal(statuses.filter((s) => s === 201).length, 1);
    assert.equal(statuses.filter((s) => s === 409).length, 9);
  });

  test('GET / serves the page', async () => {
    const res = await fetch(base + '/');
    assert.equal(res.status, 200);
    const html = await res.text();
    for (const id of ['id="court"', 'id="date"', 'id="name"', 'id="slots"']) assert.ok(html.includes(id), id);
  });
});
