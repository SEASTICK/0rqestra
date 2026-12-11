import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BookingError, isValidDate, SLOT_STARTS, Store } from '../src/store.ts';

function expectStatus(fn: () => unknown, status: number): void {
  assert.throws(fn, (err: unknown) => err instanceof BookingError && err.status === status);
}

describe('store', () => {
  let store: Store;
  beforeEach(() => {
    store = new Store(':memory:');
    store.seedDefaultCourts();
  });
  afterEach(() => store.close());

  test('seeds three courts once', () => {
    store.seedDefaultCourts();
    assert.deepEqual(
      store.listCourts().map((c) => c.name),
      ['Court 1', 'Court 2', 'Court 3'],
    );
  });

  test('14 slots from 08:00 to 22:00', () => {
    assert.equal(SLOT_STARTS.length, 14);
    const slots = store.getSlots(1, '2026-05-01');
    assert.equal(slots[0].start, '08:00');
    assert.equal(slots[0].end, '09:00');
    assert.equal(slots[13].start, '21:00');
    assert.equal(slots[13].end, '22:00');
    assert.ok(slots.every((s) => !s.booked && s.bookingId === null));
  });

  test('booking marks the slot as booked', () => {
    const b = store.createBooking({ courtId: 1, date: '2026-05-01', start: '10:00', name: ' Ana ' });
    assert.deepEqual(b, {
      id: b.id,
      courtId: 1,
      date: '2026-05-01',
      start: '10:00',
      end: '11:00',
      name: 'Ana',
    });
    const slot = store.getSlots(1, '2026-05-01').find((s) => s.start === '10:00')!;
    assert.equal(slot.booked, true);
    assert.equal(slot.bookingId, b.id);
    // other court / date unaffected
    assert.equal(store.getSlots(2, '2026-05-01')[2].booked, false);
    assert.equal(store.getSlots(1, '2026-05-02')[2].booked, false);
  });

  test('double booking is rejected with 409', () => {
    store.createBooking({ courtId: 1, date: '2026-05-01', start: '10:00', name: 'Ana' });
    expectStatus(
      () => store.createBooking({ courtId: 1, date: '2026-05-01', start: '10:00', name: 'Ben' }),
      409,
    );
    assert.equal(store.listBookings().length, 1);
  });

  test('database unique constraint blocks duplicates even bypassing code checks', () => {
    const insert = store.db.prepare(
      'INSERT INTO bookings (court_id, date, start, name) VALUES (?, ?, ?, ?)',
    );
    insert.run(1, '2026-05-01', '09:00', 'Ana');
    assert.throws(() => insert.run(1, '2026-05-01', '09:00', 'Ben'), /UNIQUE/);
  });

  test('cancellation frees the slot', () => {
    const b = store.createBooking({ courtId: 1, date: '2026-05-01', start: '10:00', name: 'Ana' });
    assert.equal(store.cancelBooking(b.id), true);
    assert.equal(store.getBooking(b.id), undefined);
    assert.equal(store.cancelBooking(b.id), false);
    const again = store.createBooking({ courtId: 1, date: '2026-05-01', start: '10:00', name: 'Ben' });
    assert.equal(again.name, 'Ben');
  });

  test('validation of booking input', () => {
    const ok = { courtId: 1, date: '2026-05-01', start: '10:00', name: 'Ana' };
    expectStatus(() => store.createBooking({ ...ok, name: undefined }), 400);
    expectStatus(() => store.createBooking({ ...ok, name: '   ' }), 400);
    expectStatus(() => store.createBooking({ ...ok, name: 'x'.repeat(51) }), 400);
    expectStatus(() => store.createBooking({ ...ok, date: '2026-02-30' }), 400);
    expectStatus(() => store.createBooking({ ...ok, date: '01-05-2026' }), 400);
    expectStatus(() => store.createBooking({ ...ok, start: '07:00' }), 400);
    expectStatus(() => store.createBooking({ ...ok, start: '22:00' }), 400);
    expectStatus(() => store.createBooking({ ...ok, start: '10:30' }), 400);
    expectStatus(() => store.createBooking({ ...ok, courtId: 'abc' }), 400);
    expectStatus(() => store.createBooking({ ...ok, courtId: 999 }), 404);
    expectStatus(() => store.createBooking(null), 400);
    assert.equal(store.createBooking({ ...ok, name: 'x'.repeat(50) }).name.length, 50);
  });

  test('slot query validation', () => {
    expectStatus(() => store.getSlots(undefined, '2026-05-01'), 400);
    expectStatus(() => store.getSlots('1', 'nope'), 400);
    expectStatus(() => store.getSlots('999', '2026-05-01'), 404);
    assert.equal(store.getSlots('1', '2026-05-01').length, 14);
  });

  test('court creation validation', () => {
    expectStatus(() => store.createCourt(''), 400);
    expectStatus(() => store.createCourt(undefined), 400);
    expectStatus(() => store.createCourt('x'.repeat(51)), 400);
    assert.equal(store.createCourt('Center').name, 'Center');
  });

  test('date validation', () => {
    assert.equal(isValidDate('2024-02-29'), true);
    assert.equal(isValidDate('2025-02-29'), false);
    assert.equal(isValidDate('2025-13-01'), false);
    assert.equal(isValidDate('2025-1-01'), false);
  });
});

test('bookings survive reopening the database', () => {
  const dir = mkdtempSync(join(tmpdir(), 'padel-'));
  const path = join(dir, 'nested', 'padel.db');
  try {
    const s1 = new Store(path);
    s1.seedDefaultCourts();
    const b = s1.createBooking({ courtId: 2, date: '2026-05-01', start: '08:00', name: 'Ana' });
    s1.close();
    const s2 = new Store(path);
    s2.seedDefaultCourts();
    assert.equal(s2.listCourts().length, 3);
    assert.deepEqual(s2.getBooking(b.id), b);
    s2.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
