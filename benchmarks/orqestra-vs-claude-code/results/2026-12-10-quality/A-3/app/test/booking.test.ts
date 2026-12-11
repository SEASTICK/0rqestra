import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { Store, StoreError, isValidDate, SLOT_STARTS } from '../src/db.ts';
import { createApp } from '../src/app.ts';

function expectStoreError(fn: () => unknown, status: number): void {
  assert.throws(fn, (err: unknown) => err instanceof StoreError && err.status === status);
}

describe('store rules', () => {
  test('seeds three courts', () => {
    const s = new Store(':memory:');
    assert.deepEqual(s.listCourts().map((c) => c.name), ['Court 1', 'Court 2', 'Court 3']);
  });

  test('14 slots from 08:00 to 22:00', () => {
    const s = new Store(':memory:');
    const slots = s.getSlots(1, '2026-12-11');
    assert.equal(slots.length, 14);
    assert.equal(slots[0].start, '08:00');
    assert.equal(slots[0].end, '09:00');
    assert.equal(slots[13].start, '21:00');
    assert.equal(slots[13].end, '22:00');
    assert.ok(slots.every((x) => !x.booked && x.bookingId === null));
    assert.deepEqual(SLOT_STARTS, slots.map((x) => x.start));
  });

  test('booking marks the slot booked', () => {
    const s = new Store(':memory:');
    const b = s.createBooking({ courtId: 1, date: '2026-12-11', start: '10:00', name: 'Ana' });
    assert.deepEqual(b, { id: b.id, courtId: 1, date: '2026-12-11', start: '10:00', end: '11:00', name: 'Ana' });
    const slot = s.getSlots(1, '2026-12-11').find((x) => x.start === '10:00');
    assert.equal(slot?.booked, true);
    assert.equal(slot?.bookingId, b.id);
    // other court / other date unaffected
    assert.equal(s.getSlots(2, '2026-12-11').find((x) => x.start === '10:00')?.booked, false);
    assert.equal(s.getSlots(1, '2026-12-12').find((x) => x.start === '10:00')?.booked, false);
  });

  test('double booking is rejected with 409', () => {
    const s = new Store(':memory:');
    s.createBooking({ courtId: 1, date: '2026-12-11', start: '10:00', name: 'Ana' });
    expectStoreError(() => s.createBooking({ courtId: 1, date: '2026-12-11', start: '10:00', name: 'Ben' }), 409);
    assert.equal(s.listBookings().length, 1);
  });

  test('database unique constraint blocks duplicates even bypassing code checks', () => {
    const s = new Store(':memory:');
    const ins = s.db.prepare('INSERT INTO bookings (court_id, date, start, name) VALUES (?, ?, ?, ?)');
    ins.run(1, '2026-12-11', '09:00', 'A');
    assert.throws(() => ins.run(1, '2026-12-11', '09:00', 'B'), /UNIQUE constraint failed/);
  });

  test('cancellation deletes the booking and frees the slot', () => {
    const s = new Store(':memory:');
    const b = s.createBooking({ courtId: 1, date: '2026-12-11', start: '12:00', name: 'Ana' });
    assert.equal(s.deleteBooking(b.id), true);
    assert.equal(s.getBooking(b.id), undefined);
    assert.equal(s.deleteBooking(b.id), false);
    assert.equal(s.getSlots(1, '2026-12-11').find((x) => x.start === '12:00')?.booked, false);
    const again = s.createBooking({ courtId: 1, date: '2026-12-11', start: '12:00', name: 'Ben' });
    assert.equal(again.name, 'Ben');
  });

  test('validation', () => {
    const s = new Store(':memory:');
    const ok = { courtId: 1, date: '2026-12-11', start: '10:00', name: 'Ana' };
    expectStoreError(() => s.createBooking({ ...ok, name: undefined }), 400);
    expectStoreError(() => s.createBooking({ ...ok, name: '' }), 400);
    expectStoreError(() => s.createBooking({ ...ok, name: '   ' }), 400);
    expectStoreError(() => s.createBooking({ ...ok, name: 'x'.repeat(51) }), 400);
    expectStoreError(() => s.createBooking({ ...ok, date: '2026-02-30' }), 400);
    expectStoreError(() => s.createBooking({ ...ok, date: '11-12-2026' }), 400);
    expectStoreError(() => s.createBooking({ ...ok, start: '07:00' }), 400);
    expectStoreError(() => s.createBooking({ ...ok, start: '22:00' }), 400);
    expectStoreError(() => s.createBooking({ ...ok, start: '10:30' }), 400);
    expectStoreError(() => s.createBooking({ ...ok, courtId: 'abc' }), 400);
    expectStoreError(() => s.createBooking({ ...ok, courtId: 999 }), 404);
    assert.equal(s.createBooking({ ...ok, name: 'x'.repeat(50) }).name.length, 50);
    expectStoreError(() => s.createCourt(''), 400);
    expectStoreError(() => s.createCourt('x'.repeat(51)), 400);
    expectStoreError(() => s.getSlots(undefined, '2026-12-11'), 400);
    expectStoreError(() => s.getSlots(1, 'bad'), 400);
    expectStoreError(() => s.getSlots(999, '2026-12-11'), 404);
  });

  test('isValidDate', () => {
    assert.equal(isValidDate('2024-02-29'), true);
    assert.equal(isValidDate('2025-02-29'), false);
    assert.equal(isValidDate('2025-13-01'), false);
    assert.equal(isValidDate(20250101), false);
  });

  test('bookings survive reopening the database', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'padel-'));
    const file = path.join(dir, 'sub', 'p.db');
    const s1 = new Store(file);
    s1.createBooking({ courtId: 2, date: '2026-12-11', start: '08:00', name: 'Ana' });
    s1.close();
    const s2 = new Store(file);
    assert.equal(s2.listCourts().length, 3);
    assert.equal(s2.listBookings().length, 1);
    s2.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('HTTP API', () => {
  let server: Server;
  let base: string;

  before(async () => {
    const app = createApp(new Store(':memory:'));
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(() => {
    server.close();
  });

  const post = (p: string, body: unknown) =>
    fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  test('courts', async () => {
    let r = await fetch(base + '/api/courts');
    assert.equal(r.status, 200);
    assert.equal((await r.json()).length, 3);
    r = await post('/api/courts', { name: 'Court 4' });
    assert.equal(r.status, 201);
    assert.equal((await r.json()).name, 'Court 4');
    r = await post('/api/courts', {});
    assert.equal(r.status, 400);
    assert.equal(typeof (await r.json()).error, 'string');
  });

  test('booking flow and concurrent double booking', async () => {
    const body = { courtId: 1, date: '2026-12-20', start: '18:00', name: 'Ana' };
    const results = await Promise.all(Array.from({ length: 5 }, () => post('/api/bookings', body)));
    const statuses = results.map((r) => r.status).sort();
    assert.deepEqual(statuses, [201, 409, 409, 409, 409]);
    const created = await results.find((r) => r.status === 201)!.json();
    assert.equal(created.end, '19:00');

    let r = await fetch(`${base}/api/slots?courtId=1&date=2026-12-20`);
    const slots = await r.json();
    assert.equal(slots.length, 14);
    assert.equal(slots[10].booked, true);
    assert.equal(slots[10].bookingId, created.id);

    r = await fetch(`${base}/api/bookings/${created.id}`);
    assert.deepEqual(await r.json(), created);
    r = await fetch(`${base}/api/bookings`);
    assert.ok((await r.json()).some((b: { id: number }) => b.id === created.id));

    r = await fetch(`${base}/api/bookings/${created.id}`, { method: 'DELETE' });
    assert.equal(r.status, 204);
    r = await fetch(`${base}/api/bookings/${created.id}`, { method: 'DELETE' });
    assert.equal(r.status, 404);
    r = await fetch(`${base}/api/bookings/${created.id}`);
    assert.equal(r.status, 404);
  });

  test('error statuses', async () => {
    assert.equal((await fetch(`${base}/api/slots?date=2026-12-20`)).status, 400);
    assert.equal((await fetch(`${base}/api/slots?courtId=1&date=2026-1-2`)).status, 400);
    assert.equal((await fetch(`${base}/api/slots?courtId=99&date=2026-12-20`)).status, 404);
    assert.equal((await post('/api/bookings', { courtId: 1, date: '2026-12-20', start: '18:00' })).status, 400);
    assert.equal((await post('/api/bookings', { courtId: 99, date: '2026-12-20', start: '18:00', name: 'A' })).status, 404);
    const bad = await fetch(base + '/api/bookings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{oops' });
    assert.equal(bad.status, 400);
    assert.equal(typeof (await bad.json()).error, 'string');
  });

  test('serves the page', async () => {
    const r = await fetch(base + '/');
    assert.equal(r.status, 200);
    assert.match(await r.text(), /id="slots"/);
  });
});
