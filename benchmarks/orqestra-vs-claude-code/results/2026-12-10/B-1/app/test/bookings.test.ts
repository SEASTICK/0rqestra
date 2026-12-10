import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isValidDate, isValidStart, validateName } from '../src/app.ts';
import { openDb, SlotTakenError } from '../src/db.ts';

const request = {
  courtId: 1,
  date: '2026-07-15',
  start: '08:00',
  name: 'Alex',
};

describe('Booking database', () => {
  test('seeds three courts', (t) => {
    const db = openDb(':memory:');
    t.after(() => db.close());

    assert.deepEqual(db.listCourts(), [
      { id: 1, name: 'Court 1' },
      { id: 2, name: 'Court 2' },
      { id: 3, name: 'Court 3' },
    ]);
  });

  test('returns the saved booking with its end time', (t) => {
    const db = openDb(':memory:');
    t.after(() => db.close());

    const booking = db.createBooking(request);

    assert.ok(Number.isInteger(booking.id) && booking.id > 0);
    assert.deepEqual(booking, { id: booking.id, ...request, end: '09:00' });
    assert.deepEqual(db.getBooking(booking.id), booking);
  });

  test('enforces uniqueness per court, date, and start', (t) => {
    const db = openDb(':memory:');
    t.after(() => db.close());

    const original = db.createBooking(request);
    assert.throws(() => db.createBooking({ ...request, name: 'Sam' }), SlotTakenError);
    assert.deepEqual(db.listBookings(), [original]);

    const otherCourt = db.createBooking({ ...request, courtId: 2 });
    const otherDate = db.createBooking({ ...request, date: '2026-07-16' });

    assert.deepEqual(db.listBookings(), [original, otherCourt, otherDate]);
  });

  test('deletes a booking and makes the slot bookable again', (t) => {
    const db = openDb(':memory:');
    t.after(() => db.close());

    const booking = db.createBooking(request);
    assert.equal(db.deleteBooking(booking.id), true);
    assert.equal(db.getBooking(booking.id), undefined);
    assert.deepEqual(db.bookingsFor(request.courtId, request.date), []);

    const replacement = db.createBooking({ ...request, name: 'Sam' });
    assert.deepEqual(db.bookingsFor(request.courtId, request.date), [replacement]);
  });

  test('returns false when deleting an unknown booking', (t) => {
    const db = openDb(':memory:');
    t.after(() => db.close());

    assert.equal(db.deleteBooking(999), false);
  });

  test('retains bookings after closing and reopening a file database', (t) => {
    const directory = mkdtempSync(join(tmpdir(), 'padel-bookings-'));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const path = join(directory, 'padel.db');

    const db = openDb(path);
    let id: number;
    try {
      id = db.createBooking(request).id;
    } finally {
      db.close();
    }

    const reopened = openDb(path);
    try {
      assert.deepEqual(reopened.listBookings(), [{ id, ...request, end: '09:00' }]);
    } finally {
      reopened.close();
    }
  });
});

describe('Booking validators', () => {
  test('requires a valid calendar date in YYYY-MM-DD format', () => {
    assert.equal(isValidDate('2026-01-05'), true);
    for (const date of ['2026-02-30', '2026-13-01', '2026-1-5', 'abc']) {
      assert.equal(isValidDate(date), false, date);
    }
  });

  test('accepts only scheduled slot starts', () => {
    for (const start of ['08:00', '21:00']) {
      assert.equal(isValidStart(start), true, start);
    }
    for (const start of ['22:00', '07:00', '8:00', '08:30']) {
      assert.equal(isValidStart(start), false, start);
    }
  });

  test('trims names and requires between one and fifty characters', () => {
    const longestName = 'a'.repeat(50);
    assert.equal(validateName(`  ${longestName}  `), longestName);
    assert.equal(validateName('  Alex  '), 'Alex');
    for (const name of ['', '   ', 'a'.repeat(51)]) {
      assert.equal(validateName(name), null, JSON.stringify(name));
    }
  });
});