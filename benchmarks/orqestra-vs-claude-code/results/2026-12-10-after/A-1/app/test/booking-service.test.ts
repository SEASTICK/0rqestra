import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { openDb, seedCourts } from '../src/db.ts';
import { AppError, BookingService, SLOT_STARTS, isValidDate } from '../src/booking-service.ts';

function expectStatus(fn: () => unknown, status: number): void {
  assert.throws(fn, (err: unknown) => err instanceof AppError && err.status === status);
}

describe('BookingService', () => {
  let db: DatabaseSync;
  let svc: BookingService;

  beforeEach(() => {
    db = openDb(':memory:');
    seedCourts(db);
    svc = new BookingService(db);
  });

  test('seeds three courts only once', () => {
    seedCourts(db);
    assert.deepEqual(svc.listCourts().map((c) => c.name), ['Court 1', 'Court 2', 'Court 3']);
  });

  test('there are 14 slots from 08:00 to 21:00', () => {
    assert.equal(SLOT_STARTS.length, 14);
    assert.equal(SLOT_STARTS[0], '08:00');
    assert.equal(SLOT_STARTS[13], '21:00');
    const slots = svc.getSlots(1, '2026-12-10');
    assert.equal(slots.length, 14);
    assert.deepEqual(slots[0], { courtId: 1, date: '2026-12-10', start: '08:00', end: '09:00', booked: false, bookingId: null });
    assert.equal(slots[13].end, '22:00');
  });

  test('creates a booking and marks the slot as booked', () => {
    const b = svc.createBooking({ courtId: 1, date: '2026-12-10', start: '10:00', name: 'Alex' });
    assert.deepEqual(b, { id: b.id, courtId: 1, date: '2026-12-10', start: '10:00', end: '11:00', name: 'Alex' });
    const slot = svc.getSlots(1, '2026-12-10').find((s) => s.start === '10:00')!;
    assert.equal(slot.booked, true);
    assert.equal(slot.bookingId, b.id);
    assert.deepEqual(svc.getBooking(b.id), b);
    assert.equal(svc.listBookings().length, 1);
  });

  test('rejects double booking of the same slot with 409', () => {
    svc.createBooking({ courtId: 1, date: '2026-12-10', start: '10:00', name: 'Alex' });
    expectStatus(() => svc.createBooking({ courtId: 1, date: '2026-12-10', start: '10:00', name: 'Sam' }), 409);
    assert.equal(svc.listBookings().length, 1);
  });

  test('same time on another court or date is allowed', () => {
    svc.createBooking({ courtId: 1, date: '2026-12-10', start: '10:00', name: 'Alex' });
    svc.createBooking({ courtId: 2, date: '2026-12-10', start: '10:00', name: 'Sam' });
    svc.createBooking({ courtId: 1, date: '2026-12-11', start: '10:00', name: 'Kim' });
    assert.equal(svc.listBookings().length, 3);
  });

  test('database unique constraint blocks duplicates even bypassing the service', () => {
    db.prepare('INSERT INTO bookings (court_id, date, start, name) VALUES (1, ?, ?, ?)').run('2026-12-10', '09:00', 'A');
    assert.throws(() =>
      db.prepare('INSERT INTO bookings (court_id, date, start, name) VALUES (1, ?, ?, ?)').run('2026-12-10', '09:00', 'B'),
    /UNIQUE/);
  });

  test('cancelling deletes the booking and frees the slot', () => {
    const b = svc.createBooking({ courtId: 1, date: '2026-12-10', start: '10:00', name: 'Alex' });
    svc.cancelBooking(b.id);
    expectStatus(() => svc.getBooking(b.id), 404);
    const slot = svc.getSlots(1, '2026-12-10').find((s) => s.start === '10:00')!;
    assert.equal(slot.booked, false);
    assert.equal(slot.bookingId, null);
    // slot can be booked again
    svc.createBooking({ courtId: 1, date: '2026-12-10', start: '10:00', name: 'Sam' });
  });

  test('cancelling a missing booking is 404', () => {
    expectStatus(() => svc.cancelBooking(999), 404);
    expectStatus(() => svc.cancelBooking('abc'), 404);
  });

  test('validates booking input', () => {
    const ok = { courtId: 1, date: '2026-12-10', start: '10:00', name: 'Alex' };
    expectStatus(() => svc.createBooking({ ...ok, name: undefined }), 400);
    expectStatus(() => svc.createBooking({ ...ok, name: '' }), 400);
    expectStatus(() => svc.createBooking({ ...ok, name: '   ' }), 400);
    expectStatus(() => svc.createBooking({ ...ok, name: 'x'.repeat(51) }), 400);
    svc.createBooking({ ...ok, start: '11:00', name: 'x'.repeat(50) });
    expectStatus(() => svc.createBooking({ ...ok, date: '2026-02-30' }), 400);
    expectStatus(() => svc.createBooking({ ...ok, date: '10/12/2026' }), 400);
    expectStatus(() => svc.createBooking({ ...ok, date: undefined }), 400);
    for (const start of ['07:00', '22:00', '10:30', '9:00', '', undefined]) {
      expectStatus(() => svc.createBooking({ ...ok, start }), 400);
    }
    expectStatus(() => svc.createBooking({ ...ok, courtId: undefined }), 400);
    expectStatus(() => svc.createBooking({ ...ok, courtId: 'abc' }), 400);
    expectStatus(() => svc.createBooking({ ...ok, courtId: 999 }), 404);
  });

  test('validates slot queries', () => {
    expectStatus(() => svc.getSlots(undefined, '2026-12-10'), 400);
    expectStatus(() => svc.getSlots(1, '2026-13-01'), 400);
    expectStatus(() => svc.getSlots(1, undefined), 400);
    expectStatus(() => svc.getSlots(999, '2026-12-10'), 404);
    assert.equal(svc.getSlots('2', '2026-12-10')[0].courtId, 2);
  });

  test('validates court names', () => {
    expectStatus(() => svc.createCourt({}), 400);
    expectStatus(() => svc.createCourt({ name: '' }), 400);
    expectStatus(() => svc.createCourt({ name: 'x'.repeat(51) }), 400);
    const c = svc.createCourt({ name: 'Court 4' });
    assert.deepEqual(c, { id: 4, name: 'Court 4' });
  });

  test('date validation handles leap years', () => {
    assert.equal(isValidDate('2028-02-29'), true);
    assert.equal(isValidDate('2026-02-29'), false);
  });
});

test('bookings survive reopening the database file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'padel-test-'));
  const path = join(dir, 'nested', 'padel.db');
  try {
    let db = openDb(path);
    seedCourts(db);
    const b = new BookingService(db).createBooking({ courtId: 2, date: '2026-12-10', start: '18:00', name: 'Alex' });
    db.close();

    db = openDb(path);
    seedCourts(db);
    const svc = new BookingService(db);
    assert.equal(svc.listCourts().length, 3);
    assert.deepEqual(svc.getBooking(b.id), b);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
