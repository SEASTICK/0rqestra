import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BookingError, SLOT_STARTS, Store, isValidDate } from '../src/store.ts';

function expectError(fn: () => unknown, status: number): void {
  assert.throws(fn, (err: unknown) => err instanceof BookingError && err.status === status);
}

describe('Store booking rules', () => {
  let store: Store;
  let courtId: number;

  beforeEach(() => {
    store = new Store(':memory:');
    store.seedDefaultCourts();
    courtId = store.listCourts()[0].id;
  });
  afterEach(() => store.close());

  test('seeds three courts only once', () => {
    store.seedDefaultCourts();
    assert.deepEqual(store.listCourts().map((c) => c.name), ['Court 1', 'Court 2', 'Court 3']);
  });

  test('there are 14 slots from 08:00 to 21:00', () => {
    assert.equal(SLOT_STARTS.length, 14);
    assert.equal(SLOT_STARTS[0], '08:00');
    assert.equal(SLOT_STARTS[13], '21:00');
    const slots = store.getSlots(courtId, '2026-12-10');
    assert.equal(slots.length, 14);
    assert.deepEqual(slots[13], {
      courtId, date: '2026-12-10', start: '21:00', end: '22:00', booked: false, bookingId: null,
    });
  });

  test('creates a booking and marks the slot booked', () => {
    const b = store.createBooking({ courtId, date: '2026-12-10', start: '10:00', name: 'Alex' });
    assert.deepEqual(b, { id: b.id, courtId, date: '2026-12-10', start: '10:00', end: '11:00', name: 'Alex' });
    const slot = store.getSlots(courtId, '2026-12-10').find((s) => s.start === '10:00')!;
    assert.equal(slot.booked, true);
    assert.equal(slot.bookingId, b.id);
    assert.deepEqual(store.getBooking(b.id), b);
  });

  test('rejects a double booking with 409', () => {
    store.createBooking({ courtId, date: '2026-12-10', start: '10:00', name: 'Alex' });
    expectError(() => store.createBooking({ courtId, date: '2026-12-10', start: '10:00', name: 'Sam' }), 409);
    assert.equal(store.listBookings().length, 1);
  });

  test('same slot on another court or date is fine', () => {
    const other = store.listCourts()[1].id;
    store.createBooking({ courtId, date: '2026-12-10', start: '10:00', name: 'A' });
    store.createBooking({ courtId: other, date: '2026-12-10', start: '10:00', name: 'B' });
    store.createBooking({ courtId, date: '2026-12-11', start: '10:00', name: 'C' });
    assert.equal(store.listBookings().length, 3);
  });

  test('database unique constraint blocks duplicates even bypassing code checks', () => {
    const insert = store.db.prepare('INSERT INTO bookings (court_id, date, start, name) VALUES (?, ?, ?, ?)');
    insert.run(courtId, '2026-12-10', '09:00', 'A');
    assert.throws(() => insert.run(courtId, '2026-12-10', '09:00', 'B'), /UNIQUE/);
  });

  test('cancelling deletes the booking and frees the slot', () => {
    const b = store.createBooking({ courtId, date: '2026-12-10', start: '12:00', name: 'Alex' });
    store.deleteBooking(b.id);
    expectError(() => store.getBooking(b.id), 404);
    const slot = store.getSlots(courtId, '2026-12-10').find((s) => s.start === '12:00')!;
    assert.equal(slot.booked, false);
    assert.equal(slot.bookingId, null);
    // slot can be booked again
    store.createBooking({ courtId, date: '2026-12-10', start: '12:00', name: 'Sam' });
  });

  test('cancelling a missing booking is 404', () => {
    expectError(() => store.deleteBooking(9999), 404);
    expectError(() => store.deleteBooking('abc'), 404);
  });

  test('validates booking input', () => {
    const ok = { courtId, date: '2026-12-10', start: '10:00', name: 'Alex' };
    expectError(() => store.createBooking({ ...ok, name: undefined }), 400);
    expectError(() => store.createBooking({ ...ok, name: '' }), 400);
    expectError(() => store.createBooking({ ...ok, name: '   ' }), 400);
    expectError(() => store.createBooking({ ...ok, name: 'x'.repeat(51) }), 400);
    store.createBooking({ ...ok, start: '11:00', name: 'x'.repeat(50) });
    expectError(() => store.createBooking({ ...ok, date: '2026-02-30' }), 400);
    expectError(() => store.createBooking({ ...ok, date: '10-12-2026' }), 400);
    expectError(() => store.createBooking({ ...ok, start: '07:00' }), 400);
    expectError(() => store.createBooking({ ...ok, start: '22:00' }), 400);
    expectError(() => store.createBooking({ ...ok, start: '10:30' }), 400);
    expectError(() => store.createBooking({ ...ok, courtId: undefined }), 400);
    expectError(() => store.createBooking({ ...ok, courtId: 9999 }), 404);
  });

  test('validates court names', () => {
    expectError(() => store.createCourt(''), 400);
    expectError(() => store.createCourt(undefined), 400);
    expectError(() => store.createCourt('x'.repeat(51)), 400);
    assert.equal(store.createCourt('Center').name, 'Center');
  });

  test('slots validation', () => {
    expectError(() => store.getSlots(undefined, '2026-12-10'), 400);
    expectError(() => store.getSlots(courtId, '2026-13-01'), 400);
    expectError(() => store.getSlots(9999, '2026-12-10'), 404);
  });

  test('isValidDate', () => {
    assert.equal(isValidDate('2028-02-29'), true);
    assert.equal(isValidDate('2027-02-29'), false);
    assert.equal(isValidDate('2026-1-01'), false);
    assert.equal(isValidDate(20261210), false);
  });
});

test('bookings survive reopening the database file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'padel-'));
  const path = join(dir, 'nested', 'padel.db');
  try {
    const s1 = new Store(path);
    s1.seedDefaultCourts();
    const b = s1.createBooking({ courtId: 1, date: '2026-12-10', start: '08:00', name: 'Alex' });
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
