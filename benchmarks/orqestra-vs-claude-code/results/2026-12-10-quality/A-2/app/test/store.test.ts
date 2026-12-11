import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppError, SLOT_STARTS, Store, isValidDate } from '../src/store.ts';

function expectStatus(fn: () => unknown, status: number): void {
  assert.throws(fn, (err: unknown) => err instanceof AppError && err.status === status);
}

describe('Store booking rules', () => {
  let store: Store;
  beforeEach(() => {
    store = new Store(':memory:');
    store.seedCourts();
  });
  afterEach(() => store.close());

  test('seeds three courts once', () => {
    store.seedCourts();
    assert.deepEqual(
      store.listCourts().map((c) => c.name),
      ['Court 1', 'Court 2', 'Court 3'],
    );
  });

  test('has 14 slot starts from 08:00 to 21:00', () => {
    assert.equal(SLOT_STARTS.length, 14);
    assert.equal(SLOT_STARTS[0], '08:00');
    assert.equal(SLOT_STARTS[13], '21:00');
  });

  test('creates a booking and shows it in slots', () => {
    const b = store.createBooking({ courtId: 1, date: '2026-12-24', start: '10:00', name: ' Ana ' });
    assert.deepEqual(b, { id: b.id, courtId: 1, date: '2026-12-24', start: '10:00', end: '11:00', name: 'Ana' });
    const slots = store.getSlots(1, '2026-12-24');
    assert.equal(slots.length, 14);
    const slot = slots.find((s) => s.start === '10:00')!;
    assert.equal(slot.booked, true);
    assert.equal(slot.bookingId, b.id);
    assert.equal(slots.filter((s) => s.booked).length, 1);
    // Other court and other date are unaffected
    assert.equal(store.getSlots(2, '2026-12-24').some((s) => s.booked), false);
    assert.equal(store.getSlots(1, '2026-12-25').some((s) => s.booked), false);
  });

  test('rejects double booking with 409', () => {
    store.createBooking({ courtId: 1, date: '2026-12-24', start: '10:00', name: 'Ana' });
    expectStatus(() => store.createBooking({ courtId: 1, date: '2026-12-24', start: '10:00', name: 'Bo' }), 409);
    assert.equal(store.listBookings().length, 1);
  });

  test('database unique constraint blocks duplicates even when bypassing code checks', () => {
    const insert = store.db.prepare('INSERT INTO bookings (court_id, date, start, name) VALUES (?, ?, ?, ?)');
    insert.run(1, '2026-12-24', '09:00', 'Ana');
    assert.throws(() => insert.run(1, '2026-12-24', '09:00', 'Bo'), /UNIQUE/);
  });

  test('concurrent booking attempts from two connections: only one wins', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'padel-'));
    const path = join(dir, 'test.db');
    const a = new Store(path);
    a.seedCourts();
    const b = new Store(path);
    try {
      const attempt = (s: Store, name: string) =>
        Promise.resolve().then(() => s.createBooking({ courtId: 1, date: '2026-12-24', start: '12:00', name }));
      const results = await Promise.allSettled([attempt(a, 'Ana'), attempt(b, 'Bo')]);
      assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
      const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
      assert.equal((rejected.reason as AppError).status, 409);
    } finally {
      a.close();
      b.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('cancelling frees the slot', () => {
    const b = store.createBooking({ courtId: 1, date: '2026-12-24', start: '10:00', name: 'Ana' });
    store.deleteBooking(b.id);
    expectStatus(() => store.getBooking(b.id), 404);
    assert.equal(store.getSlots(1, '2026-12-24').some((s) => s.booked), false);
    const again = store.createBooking({ courtId: 1, date: '2026-12-24', start: '10:00', name: 'Bo' });
    assert.equal(again.name, 'Bo');
  });

  test('cancelling a missing booking is 404', () => {
    expectStatus(() => store.deleteBooking(999), 404);
    expectStatus(() => store.deleteBooking('abc'), 404);
  });

  test('validates booking input', () => {
    const ok = { courtId: 1, date: '2026-12-24', start: '10:00', name: 'Ana' };
    expectStatus(() => store.createBooking({ ...ok, name: undefined }), 400);
    expectStatus(() => store.createBooking({ ...ok, name: '' }), 400);
    expectStatus(() => store.createBooking({ ...ok, name: '   ' }), 400);
    expectStatus(() => store.createBooking({ ...ok, name: 'x'.repeat(51) }), 400);
    expectStatus(() => store.createBooking({ ...ok, date: '2026-02-30' }), 400);
    expectStatus(() => store.createBooking({ ...ok, date: '24-12-2026' }), 400);
    expectStatus(() => store.createBooking({ ...ok, date: undefined }), 400);
    expectStatus(() => store.createBooking({ ...ok, start: '07:00' }), 400);
    expectStatus(() => store.createBooking({ ...ok, start: '22:00' }), 400);
    expectStatus(() => store.createBooking({ ...ok, start: '10:30' }), 400);
    expectStatus(() => store.createBooking({ ...ok, courtId: undefined }), 400);
    expectStatus(() => store.createBooking({ ...ok, courtId: 99 }), 404);
    expectStatus(() => store.createBooking(null), 400);
    assert.equal(store.createBooking({ ...ok, name: 'x'.repeat(50) }).name.length, 50);
    assert.equal(store.createBooking({ ...ok, start: '21:00' }).end, '22:00');
  });

  test('validates slot queries', () => {
    expectStatus(() => store.getSlots(undefined, '2026-12-24'), 400);
    expectStatus(() => store.getSlots(1, 'tomorrow'), 400);
    expectStatus(() => store.getSlots(1, undefined), 400);
    expectStatus(() => store.getSlots(99, '2026-12-24'), 404);
  });

  test('validates court names', () => {
    expectStatus(() => store.createCourt(undefined), 400);
    expectStatus(() => store.createCourt(''), 400);
    expectStatus(() => store.createCourt('x'.repeat(51)), 400);
    assert.equal(store.createCourt('Court 4').id, 4);
  });

  test('date validation handles leap years', () => {
    assert.equal(isValidDate('2028-02-29'), true);
    assert.equal(isValidDate('2026-02-29'), false);
    assert.equal(isValidDate('2026-13-01'), false);
    assert.equal(isValidDate('2026-12-00'), false);
  });

  test('bookings survive reopening the database', () => {
    const dir = mkdtempSync(join(tmpdir(), 'padel-'));
    const path = join(dir, 'nested', 'test.db');
    try {
      const s1 = new Store(path);
      s1.seedCourts();
      const b = s1.createBooking({ courtId: 2, date: '2026-12-24', start: '18:00', name: 'Ana' });
      s1.close();
      const s2 = new Store(path);
      s2.seedCourts();
      assert.equal(s2.listCourts().length, 3);
      assert.deepEqual(s2.getBooking(b.id), b);
      s2.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
