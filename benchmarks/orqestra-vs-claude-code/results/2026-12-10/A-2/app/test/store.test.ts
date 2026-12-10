import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store, BookingError, SLOT_STARTS, isValidDate } from '../src/store.ts';

function expectError(fn: () => unknown, status: number): void {
  assert.throws(fn, (err: unknown) => err instanceof BookingError && err.status === status);
}

describe('Store', () => {
  let store: Store;
  beforeEach(() => {
    store = new Store(':memory:');
  });
  afterEach(() => store.close());

  test('seeds three courts', () => {
    assert.deepEqual(store.listCourts().map((c) => c.name), ['Court 1', 'Court 2', 'Court 3']);
  });

  test('has 14 slots from 08:00 to 21:00', () => {
    const slots = store.getSlots(1, '2026-12-10');
    assert.equal(slots.length, 14);
    assert.deepEqual(slots.map((s) => s.start), SLOT_STARTS);
    assert.equal(slots[0].start, '08:00');
    assert.equal(slots[0].end, '09:00');
    assert.equal(slots[13].start, '21:00');
    assert.equal(slots[13].end, '22:00');
    assert.ok(slots.every((s) => !s.booked && s.bookingId === null));
  });

  test('booking marks the slot as booked', () => {
    const b = store.createBooking({ courtId: 1, date: '2026-12-10', start: '10:00', name: 'Alex' });
    assert.deepEqual(b, { id: b.id, courtId: 1, date: '2026-12-10', start: '10:00', end: '11:00', name: 'Alex' });
    const slot = store.getSlots(1, '2026-12-10').find((s) => s.start === '10:00')!;
    assert.equal(slot.booked, true);
    assert.equal(slot.bookingId, b.id);
    assert.deepEqual(store.getBooking(b.id), b);
  });

  test('double booking the same slot is rejected with 409', () => {
    store.createBooking({ courtId: 1, date: '2026-12-10', start: '10:00', name: 'Alex' });
    expectError(() => store.createBooking({ courtId: 1, date: '2026-12-10', start: '10:00', name: 'Sam' }), 409);
    assert.equal(store.listBookings().length, 1);
  });

  test('same time on another court or date is allowed', () => {
    store.createBooking({ courtId: 1, date: '2026-12-10', start: '10:00', name: 'Alex' });
    store.createBooking({ courtId: 2, date: '2026-12-10', start: '10:00', name: 'Sam' });
    store.createBooking({ courtId: 1, date: '2026-12-11', start: '10:00', name: 'Kim' });
    assert.equal(store.listBookings().length, 3);
  });

  test('the database itself enforces uniqueness', () => {
    store.createBooking({ courtId: 1, date: '2026-12-10', start: '10:00', name: 'Alex' });
    assert.throws(
      () => store.db.prepare("INSERT INTO bookings (court_id, date, start, name) VALUES (1, '2026-12-10', '10:00', 'X')").run(),
      /UNIQUE constraint failed/,
    );
  });

  test('cancelling deletes the booking and frees the slot', () => {
    const b = store.createBooking({ courtId: 1, date: '2026-12-10', start: '10:00', name: 'Alex' });
    assert.equal(store.cancelBooking(b.id), true);
    assert.equal(store.getBooking(b.id), undefined);
    assert.equal(store.getSlots(1, '2026-12-10').find((s) => s.start === '10:00')!.booked, false);
    assert.equal(store.cancelBooking(b.id), false);
    const again = store.createBooking({ courtId: 1, date: '2026-12-10', start: '10:00', name: 'Sam' });
    assert.equal(again.name, 'Sam');
  });

  test('cancelling unknown booking returns false', () => {
    assert.equal(store.cancelBooking(999), false);
    assert.equal(store.cancelBooking('abc'), false);
  });

  test('validates booking input', () => {
    const ok = { courtId: 1, date: '2026-12-10', start: '10:00', name: 'Alex' };
    expectError(() => store.createBooking({ ...ok, name: undefined }), 400);
    expectError(() => store.createBooking({ ...ok, name: '' }), 400);
    expectError(() => store.createBooking({ ...ok, name: '   ' }), 400);
    expectError(() => store.createBooking({ ...ok, name: 'x'.repeat(51) }), 400);
    expectError(() => store.createBooking({ ...ok, date: '2026-02-30' }), 400);
    expectError(() => store.createBooking({ ...ok, date: '10/12/2026' }), 400);
    expectError(() => store.createBooking({ ...ok, date: undefined }), 400);
    expectError(() => store.createBooking({ ...ok, start: '07:00' }), 400);
    expectError(() => store.createBooking({ ...ok, start: '22:00' }), 400);
    expectError(() => store.createBooking({ ...ok, start: '10:30' }), 400);
    expectError(() => store.createBooking({ ...ok, start: '9:00' }), 400);
    expectError(() => store.createBooking({ ...ok, courtId: undefined }), 400);
    expectError(() => store.createBooking({ ...ok, courtId: 1.5 }), 400);
    expectError(() => store.createBooking(null), 400);
    expectError(() => store.createBooking({ ...ok, courtId: 999 }), 404);
    // 50 characters is allowed
    assert.equal(store.createBooking({ ...ok, name: 'x'.repeat(50) }).name.length, 50);
  });

  test('slot query validation', () => {
    expectError(() => store.getSlots(undefined, '2026-12-10'), 400);
    expectError(() => store.getSlots(1, '2026-13-01'), 400);
    expectError(() => store.getSlots(999, '2026-12-10'), 404);
  });

  test('court creation validation', () => {
    assert.deepEqual(store.createCourt('Center'), { id: 4, name: 'Center' });
    expectError(() => store.createCourt(''), 400);
    expectError(() => store.createCourt(undefined), 400);
    expectError(() => store.createCourt('x'.repeat(51)), 400);
  });

  test('isValidDate handles leap years', () => {
    assert.equal(isValidDate('2028-02-29'), true);
    assert.equal(isValidDate('2027-02-29'), false);
  });
});

describe('Store persistence', () => {
  test('bookings survive reopening; courts are not reseeded', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'padel-'));
    const file = path.join(dir, 'nested', 'test.db');
    try {
      const a = new Store(file);
      const b = a.createBooking({ courtId: 2, date: '2026-12-10', start: '12:00', name: 'Alex' });
      a.close();
      const reopened = new Store(file);
      assert.equal(reopened.listCourts().length, 3);
      assert.deepEqual(reopened.getBooking(b.id), b);
      // Second connection to the same file still cannot double book.
      const other = new Store(file);
      expectError(() => other.createBooking({ courtId: 2, date: '2026-12-10', start: '12:00', name: 'Sam' }), 409);
      other.close();
      reopened.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
