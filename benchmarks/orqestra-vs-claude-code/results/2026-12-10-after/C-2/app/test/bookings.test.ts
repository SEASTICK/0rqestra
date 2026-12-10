import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openDb } from '../src/db.ts';
import {
  BookingError,
  SLOT_STARTS,
  listCourts,
  createCourt,
  getSlots,
  createBooking,
  listBookings,
  getBooking,
  deleteBooking,
} from '../src/bookings.ts';

type Db = ReturnType<typeof openDb>;

const DATE = '2030-06-15';

const EXPECTED_STARTS = [
  '08:00', '09:00', '10:00', '11:00', '12:00', '13:00', '14:00',
  '15:00', '16:00', '17:00', '18:00', '19:00', '20:00', '21:00',
];

// node:sqlite rows have a null prototype; copy to plain objects before deepEqual.
function plain<T extends object>(value: T | undefined | null): T | undefined | null {
  return value == null ? value : ({ ...value } as T);
}

function assertBookingError(fn: () => unknown, status: number): void {
  assert.throws(fn, (err: unknown) => {
    assert.ok(err instanceof BookingError, `expected BookingError, got ${String(err)}`);
    assert.equal(err.status, status);
    assert.equal(typeof err.message, 'string');
    return true;
  });
}

describe('booking rules', () => {
  let db: Db;
  let courtId: number;

  beforeEach(() => {
    db = openDb(':memory:');
    courtId = createCourt(db, 'Test Court').id;
  });

  afterEach(() => {
    db.close();
  });

  describe('slots', () => {
    test('SLOT_STARTS has the 14 hourly starts 08:00 to 21:00', () => {
      assert.deepEqual([...SLOT_STARTS], EXPECTED_STARTS);
    });

    test('getSlots returns 14 free slots in time order with correct ends', () => {
      const slots = getSlots(db, courtId, DATE);
      assert.equal(slots.length, 14);
      slots.forEach((slot, i) => {
        assert.equal(slot.courtId, courtId);
        assert.equal(slot.date, DATE);
        assert.equal(slot.start, EXPECTED_STARTS[i]);
        const endHour = 9 + i;
        assert.equal(slot.end, `${String(endHour).padStart(2, '0')}:00`);
        assert.equal(slot.booked, false);
        assert.equal(slot.bookingId, null);
      });
      assert.equal(slots[13].end, '22:00');
    });

    test('getSlots marks a booked slot with its booking id', () => {
      const booking = createBooking(db, { courtId, date: DATE, start: '10:00', name: 'Ana' });
      const slots = getSlots(db, courtId, DATE);
      const booked = slots.filter((s) => s.booked);
      assert.equal(booked.length, 1);
      assert.equal(booked[0].start, '10:00');
      assert.equal(booked[0].bookingId, booking.id);
    });

    test('a booking on another date or court does not mark the slot', () => {
      const other = createCourt(db, 'Other Court').id;
      createBooking(db, { courtId: other, date: DATE, start: '10:00', name: 'Ana' });
      createBooking(db, { courtId, date: '2030-06-16', start: '10:00', name: 'Ana' });
      assert.ok(getSlots(db, courtId, DATE).every((s) => !s.booked));
    });

    test('getSlots rejects an invalid date with 400', () => {
      for (const date of ['', 'abc', '2030-6-15', '30-06-15', '2030-13-01', '2030-02-30', '2030-06-15T00:00']) {
        assertBookingError(() => getSlots(db, courtId, date), 400);
      }
    });

    test('getSlots for an unknown court is 404', () => {
      assertBookingError(() => getSlots(db, 999999, DATE), 404);
    });
  });

  describe('courts', () => {
    test('createCourt returns id and name and listCourts includes it', () => {
      const court = createCourt(db, 'Court X');
      assert.equal(typeof court.id, 'number');
      assert.equal(court.name, 'Court X');
      const found = listCourts(db).find((c) => c.id === court.id);
      assert.deepEqual(plain(found), { id: court.id, name: 'Court X' });
    });

    test('createCourt accepts a 50 character name', () => {
      const name = 'c'.repeat(50);
      assert.equal(createCourt(db, name).name, name);
    });

    test('createCourt rejects empty or too long names with 400', () => {
      assertBookingError(() => createCourt(db, ''), 400);
      assertBookingError(() => createCourt(db, 'c'.repeat(51)), 400);
    });
  });

  describe('creating bookings', () => {
    test('createBooking returns the full booking with end time', () => {
      const b = createBooking(db, { courtId, date: DATE, start: '21:00', name: 'Ana' });
      assert.equal(typeof b.id, 'number');
      assert.equal(b.courtId, courtId);
      assert.equal(b.date, DATE);
      assert.equal(b.start, '21:00');
      assert.equal(b.end, '22:00');
      assert.equal(b.name, 'Ana');
      assert.deepEqual(plain(getBooking(db, b.id)), plain(b));
      assert.deepEqual(listBookings(db).map((x) => plain(x)), [plain(b)]);
    });

    test('double booking the same court, date and slot is 409', () => {
      createBooking(db, { courtId, date: DATE, start: '12:00', name: 'Ana' });
      assertBookingError(
        () => createBooking(db, { courtId, date: DATE, start: '12:00', name: 'Bo' }),
        409,
      );
      assert.equal(listBookings(db).length, 1);
    });

    test('same slot on another court or date is allowed', () => {
      const other = createCourt(db, 'Other Court').id;
      createBooking(db, { courtId, date: DATE, start: '12:00', name: 'Ana' });
      createBooking(db, { courtId: other, date: DATE, start: '12:00', name: 'Bo' });
      createBooking(db, { courtId, date: '2030-06-16', start: '12:00', name: 'Cy' });
      assert.equal(listBookings(db).length, 3);
    });

    test('missing, empty or too long name is 400', () => {
      assertBookingError(() => createBooking(db, { courtId, date: DATE, start: '08:00', name: '' }), 400);
      assertBookingError(
        () => createBooking(db, { courtId, date: DATE, start: '08:00', name: 'n'.repeat(51) }),
        400,
      );
      assertBookingError(
        () => createBooking(db, { courtId, date: DATE, start: '08:00' } as unknown as Parameters<typeof createBooking>[1]),
        400,
      );
      assert.equal(createBooking(db, { courtId, date: DATE, start: '08:00', name: 'n'.repeat(50) }).name.length, 50);
    });

    test('invalid date is 400', () => {
      for (const date of ['', 'tomorrow', '2030/06/15', '2030-00-10', '2030-02-30', '2030-06-31']) {
        assertBookingError(() => createBooking(db, { courtId, date, start: '08:00', name: 'Ana' }), 400);
      }
    });

    test('start that is not one of the 14 slot starts is 400', () => {
      for (const start of ['07:00', '22:00', '8:00', '08:30', '', 'noon']) {
        assertBookingError(() => createBooking(db, { courtId, date: DATE, start, name: 'Ana' }), 400);
      }
    });

    test('unknown court is 404', () => {
      assertBookingError(
        () => createBooking(db, { courtId: 999999, date: DATE, start: '08:00', name: 'Ana' }),
        404,
      );
    });
  });

  describe('cancelling bookings', () => {
    test('deleteBooking removes the booking and frees the slot', () => {
      const b = createBooking(db, { courtId, date: DATE, start: '15:00', name: 'Ana' });
      deleteBooking(db, b.id);
      assertBookingError(() => getBooking(db, b.id), 404);
      assert.equal(listBookings(db).length, 0);
      const slot = getSlots(db, courtId, DATE).find((s) => s.start === '15:00');
      assert.ok(slot);
      assert.equal(slot.booked, false);
      assert.equal(slot.bookingId, null);
      const again = createBooking(db, { courtId, date: DATE, start: '15:00', name: 'Bo' });
      assert.equal(again.name, 'Bo');
    });

    test('deleting an unknown or already deleted booking is 404', () => {
      assertBookingError(() => deleteBooking(db, 999999), 404);
      const b = createBooking(db, { courtId, date: DATE, start: '16:00', name: 'Ana' });
      deleteBooking(db, b.id);
      assertBookingError(() => deleteBooking(db, b.id), 404);
    });

    test('getBooking for an unknown id is 404', () => {
      assertBookingError(() => getBooking(db, 999999), 404);
    });
  });
});

describe('persistence', () => {
  test('bookings survive closing and reopening the database file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'padel-unit-'));
    const file = join(dir, 'padel.db');
    try {
      const db1 = openDb(file);
      const court = createCourt(db1, 'Persist Court');
      const b = createBooking(db1, { courtId: court.id, date: DATE, start: '09:00', name: 'Ana' });
      db1.close();

      const db2 = openDb(file);
      try {
        assert.deepEqual(plain(getBooking(db2, b.id)), plain(b));
        assertBookingError(
          () => createBooking(db2, { courtId: court.id, date: DATE, start: '09:00', name: 'Bo' }),
          409,
        );
      } finally {
        db2.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});