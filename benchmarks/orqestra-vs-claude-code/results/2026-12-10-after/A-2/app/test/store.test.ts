import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store, BookingError, isValidDate, SLOT_STARTS } from '../src/store.ts';

function expectStatus(fn: () => unknown, status: number): void {
  assert.throws(fn, (err: unknown) => err instanceof BookingError && err.status === status);
}

describe('booking rules', () => {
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
    const slots = store.getSlots(1, '2026-12-10');
    assert.equal(slots.length, 14);
    assert.equal(slots[0].start, '08:00');
    assert.equal(slots[0].end, '09:00');
    assert.equal(slots[13].start, '21:00');
    assert.equal(slots[13].end, '22:00');
    assert.ok(slots.every((s) => !s.booked && s.bookingId === null));
  });

  test('creates a booking and marks the slot booked', () => {
    const b = store.createBooking({ courtId: 1, date: '2026-12-10', start: '10:00', name: 'Alex' });
    assert.deepEqual(b, { id: b.id, courtId: 1, date: '2026-12-10', start: '10:00', end: '11:00', name: 'Alex' });
    const slot = store.getSlots(1, '2026-12-10').find((s) => s.start === '10:00')!;
    assert.equal(slot.booked, true);
    assert.equal(slot.bookingId, b.id);
    assert.deepEqual(store.getBooking(b.id), b);
  });

  test('rejects double booking with 409', () => {
    store.createBooking({ courtId: 1, date: '2026-12-10', start: '10:00', name: 'Alex' });
    expectStatus(
      () => store.createBooking({ courtId: 1, date: '2026-12-10', start: '10:00', name: 'Sam' }),
      409,
    );
    assert.equal(store.listBookings().length, 1);
  });

  test('same slot on another court or date is allowed', () => {
    store.createBooking({ courtId: 1, date: '2026-12-10', start: '10:00', name: 'Alex' });
    store.createBooking({ courtId: 2, date: '2026-12-10', start: '10:00', name: 'Sam' });
    store.createBooking({ courtId: 1, date: '2026-12-11', start: '10:00', name: 'Kim' });
    assert.equal(store.listBookings().length, 3);
  });

  test('database unique constraint blocks duplicates even bypassing code checks', () => {
    const insert = store.db.prepare('INSERT INTO bookings (court_id, date, start, name) VALUES (?, ?, ?, ?)');
    insert.run(1, '2026-12-10', '09:00', 'A');
    assert.throws(() => insert.run(1, '2026-12-10', '09:00', 'B'), /UNIQUE/);
  });

  test('cancellation deletes booking and frees the slot', () => {
    const b = store.createBooking({ courtId: 1, date: '2026-12-10', start: '12:00', name: 'Alex' });
    assert.equal(store.deleteBooking(b.id), true);
    assert.equal(store.getBooking(b.id), undefined);
    assert.equal(store.deleteBooking(b.id), false);
    const slot = store.getSlots(1, '2026-12-10').find((s) => s.start === '12:00')!;
    assert.equal(slot.booked, false);
    // slot can be booked again
    store.createBooking({ courtId: 1, date: '2026-12-10', start: '12:00', name: 'Sam' });
  });

  test('validates booking input', () => {
    const ok = { courtId: 1, date: '2026-12-10', start: '10:00', name: 'Alex' };
    expectStatus(() => store.createBooking({ ...ok, name: undefined }), 400);
    expectStatus(() => store.createBooking({ ...ok, name: '' }), 400);
    expectStatus(() => store.createBooking({ ...ok, name: '   ' }), 400);
    expectStatus(() => store.createBooking({ ...ok, name: 'x'.repeat(51) }), 400);
    store.createBooking({ ...ok, start: '08:00', name: 'x'.repeat(50) });
    expectStatus(() => store.createBooking({ ...ok, date: '2026-13-01' }), 400);
    expectStatus(() => store.createBooking({ ...ok, date: '2026-02-30' }), 400);
    expectStatus(() => store.createBooking({ ...ok, date: '10-12-2026' }), 400);
    expectStatus(() => store.createBooking({ ...ok, start: '07:00' }), 400);
    expectStatus(() => store.createBooking({ ...ok, start: '22:00' }), 400);
    expectStatus(() => store.createBooking({ ...ok, start: '10:30' }), 400);
    expectStatus(() => store.createBooking({ ...ok, start: '9:00' }), 400);
    expectStatus(() => store.createBooking({ ...ok, courtId: undefined }), 400);
    expectStatus(() => store.createBooking({ ...ok, courtId: 999 }), 404);
    expectStatus(() => store.createBooking(null), 400);
  });

  test('validates slot query', () => {
    expectStatus(() => store.getSlots(undefined, '2026-12-10'), 400);
    expectStatus(() => store.getSlots('abc', '2026-12-10'), 400);
    expectStatus(() => store.getSlots('1', 'not-a-date'), 400);
    expectStatus(() => store.getSlots('999', '2026-12-10'), 404);
    assert.equal(store.getSlots('1', '2026-12-10').length, 14);
  });

  test('validates court names', () => {
    expectStatus(() => store.createCourt(undefined), 400);
    expectStatus(() => store.createCourt(''), 400);
    expectStatus(() => store.createCourt('x'.repeat(51)), 400);
    const c = store.createCourt('Center Court');
    assert.deepEqual(store.getCourt(c.id), c);
  });

  test('date validation', () => {
    assert.equal(isValidDate('2024-02-29'), true);
    assert.equal(isValidDate('2025-02-29'), false);
    assert.equal(isValidDate('2026-00-10'), false);
    assert.equal(isValidDate(20261210), false);
  });
});

test('bookings survive reopening the database', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'padel-'));
  const dbPath = path.join(dir, 'sub', 'test.db');
  try {
    const s1 = new Store(dbPath);
    s1.seedDefaultCourts();
    const b = s1.createBooking({ courtId: 2, date: '2026-12-10', start: '15:00', name: 'Alex' });
    s1.close();
    const s2 = new Store(dbPath);
    s2.seedDefaultCourts();
    assert.equal(s2.listCourts().length, 3);
    assert.deepEqual(s2.getBooking(b.id), b);
    s2.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
