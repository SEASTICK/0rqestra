import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { openDb } from '../src/db.ts';
import {
  BookingError,
  listCourts,
  createCourt,
  getSlots,
  createBooking,
  listBookings,
  getBooking,
  deleteBooking,
} from '../src/service.ts';

const DATE = '2030-01-15';

const EXPECTED_STARTS = [
  '08:00', '09:00', '10:00', '11:00', '12:00', '13:00', '14:00',
  '15:00', '16:00', '17:00', '18:00', '19:00', '20:00', '21:00',
];

type BookingInput = Parameters<typeof createBooking>[1];
type SlotsCourtId = Parameters<typeof getSlots>[1];
type CourtName = Parameters<typeof createCourt>[1];
type IdParam = Parameters<typeof getBooking>[1];

function asInput(value: unknown): BookingInput {
  return value as BookingInput;
}

function id(value: number | string): IdParam {
  // Route params arrive as strings.
  return String(value) as unknown as IdParam;
}

function expectStatus(fn: () => unknown, status: number): void {
  assert.throws(fn, (err: unknown) => {
    assert.ok(err instanceof BookingError, `expected BookingError, got ${String(err)}`);
    assert.equal(err.status, status);
    assert.equal(typeof err.message, 'string');
    return true;
  });
}

let db: DatabaseSync;

function firstCourtId(): number {
  const courts = listCourts(db);
  assert.ok(courts.length > 0, 'expected seeded courts');
  return courts[0].id;
}

beforeEach(() => {
  db = openDb(':memory:');
});

afterEach(() => {
  db.close();
});

describe('courts', () => {
  test('seeds Court 1..3 with ids 1..3 in a new database', () => {
    assert.deepEqual(
      listCourts(db).map((c) => ({ id: c.id, name: c.name })),
      [
        { id: 1, name: 'Court 1' },
        { id: 2, name: 'Court 2' },
        { id: 3, name: 'Court 3' },
      ],
    );
  });

  test('createCourt returns id and name and is listed', () => {
    const court = createCourt(db, 'Center Court' as CourtName);
    assert.equal(court.name, 'Center Court');
    assert.equal(typeof court.id, 'number');
    assert.ok(listCourts(db).some((c) => c.id === court.id && c.name === 'Center Court'));
  });

  test('createCourt stores the name trimmed', () => {
    const court = createCourt(db, '  Glass Court  ' as CourtName);
    assert.equal(court.name, 'Glass Court');
    assert.ok(listCourts(db).some((c) => c.id === court.id && c.name === 'Glass Court'));
  });

  test('createCourt rejects missing, empty, blank and over-50-character names with 400', () => {
    expectStatus(() => createCourt(db, '' as CourtName), 400);
    expectStatus(() => createCourt(db, '   ' as CourtName), 400);
    expectStatus(() => createCourt(db, undefined as unknown as CourtName), 400);
    expectStatus(() => createCourt(db, 'x'.repeat(51) as CourtName), 400);
    assert.equal(listCourts(db).length, 3);
  });

  test('createCourt accepts a 50-character name', () => {
    const court = createCourt(db, 'x'.repeat(50) as CourtName);
    assert.equal(court.name.length, 50);
  });
});

describe('slots', () => {
  test('getSlots returns 14 ordered free slots', () => {
    const courtId = firstCourtId();
    const slots = getSlots(db, courtId as SlotsCourtId, DATE);
    assert.equal(slots.length, 14);
    assert.deepEqual(slots.map((s) => s.start), EXPECTED_STARTS);
    slots.forEach((s, i) => {
      assert.equal(s.courtId, courtId);
      assert.equal(s.date, DATE);
      assert.equal(s.end, `${String(9 + i).padStart(2, '0')}:00`);
      assert.equal(s.booked, false);
      assert.equal(s.bookingId, null);
    });
  });

  test('getSlots accepts courtId as a digit string (query param)', () => {
    const slots = getSlots(db, '1' as unknown as SlotsCourtId, DATE);
    assert.equal(slots.length, 14);
    assert.ok(slots.every((s) => s.courtId === 1));
  });

  test('getSlots marks a booked slot with its bookingId', () => {
    const courtId = firstCourtId();
    const booking = createBooking(db, asInput({ courtId, date: DATE, start: '10:00', name: 'Alice' }));
    const slots = getSlots(db, courtId as SlotsCourtId, DATE);
    const slot = slots.find((s) => s.start === '10:00');
    assert.ok(slot);
    assert.equal(slot.booked, true);
    assert.equal(slot.bookingId, booking.id);
    assert.equal(slots.filter((s) => s.booked).length, 1);
  });

  test('a booking does not affect other dates or courts', () => {
    const [c1, c2] = listCourts(db);
    createBooking(db, asInput({ courtId: c1.id, date: DATE, start: '10:00', name: 'Alice' }));
    assert.ok(getSlots(db, c2.id as SlotsCourtId, DATE).every((s) => !s.booked));
    assert.ok(getSlots(db, c1.id as SlotsCourtId, '2030-01-16').every((s) => !s.booked));
  });

  test('getSlots rejects missing or non-integer courtId with 400', () => {
    for (const courtId of [undefined, '', 'abc', '1.5', 1.5, '-x']) {
      expectStatus(() => getSlots(db, courtId as unknown as SlotsCourtId, DATE), 400);
    }
  });

  test('getSlots rejects invalid dates with 400', () => {
    const courtId = firstCourtId();
    for (const date of ['', 'abc', '2030-1-15', '2030-13-01', '2025-02-30', '15-01-2030']) {
      expectStatus(() => getSlots(db, courtId as SlotsCourtId, date), 400);
    }
    expectStatus(() => getSlots(db, courtId as SlotsCourtId, undefined as unknown as string), 400);
  });

  test('getSlots on an unknown court gives 404', () => {
    expectStatus(() => getSlots(db, 999999 as SlotsCourtId, DATE), 404);
    expectStatus(() => getSlots(db, '999999' as unknown as SlotsCourtId, DATE), 404);
  });
});

describe('createBooking', () => {
  test('returns the SPEC shape and can be read back', () => {
    const courtId = firstCourtId();
    const booking = createBooking(db, asInput({ courtId, date: DATE, start: '21:00', name: 'Bob' }));
    assert.equal(typeof booking.id, 'number');
    assert.deepEqual(
      { courtId: booking.courtId, date: booking.date, start: booking.start, end: booking.end, name: booking.name },
      { courtId, date: DATE, start: '21:00', end: '22:00', name: 'Bob' },
    );
    assert.deepEqual(getBooking(db, id(booking.id)), booking);
    assert.ok(listBookings(db).some((b) => b.id === booking.id));
  });

  test('stores the name trimmed', () => {
    const courtId = firstCourtId();
    const booking = createBooking(db, asInput({ courtId, date: DATE, start: '11:00', name: '  Alice  ' }));
    assert.equal(booking.name, 'Alice');
    assert.equal(getBooking(db, id(booking.id)).name, 'Alice');
  });

  test('double booking the same slot gives 409', () => {
    const courtId = firstCourtId();
    createBooking(db, asInput({ courtId, date: DATE, start: '12:00', name: 'Alice' }));
    expectStatus(() => createBooking(db, asInput({ courtId, date: DATE, start: '12:00', name: 'Bob' })), 409);
    assert.equal(listBookings(db).length, 1);
  });

  test('the database itself rejects a duplicate (court_id, date, start)', () => {
    const courtId = firstCourtId();
    createBooking(db, asInput({ courtId, date: DATE, start: '13:00', name: 'Alice' }));
    assert.throws(() => {
      db.prepare('INSERT INTO bookings (court_id, date, start, name) VALUES (?, ?, ?, ?)')
        .run(courtId, DATE, '13:00', 'Mallory');
    });
    assert.equal(listBookings(db).length, 1);
  });

  test('a body that is not an object gives 400', () => {
    for (const body of [undefined, null, 'text', 42, []]) {
      expectStatus(() => createBooking(db, asInput(body)), 400);
    }
  });

  test('missing or non-integer courtId gives 400', () => {
    for (const courtId of [undefined, null, 'abc', 1.5]) {
      expectStatus(() => createBooking(db, asInput({ courtId, date: DATE, start: '08:00', name: 'Alice' })), 400);
    }
  });

  test('invalid names give 400', () => {
    const courtId = firstCourtId();
    expectStatus(() => createBooking(db, asInput({ courtId, date: DATE, start: '08:00', name: '' })), 400);
    expectStatus(() => createBooking(db, asInput({ courtId, date: DATE, start: '08:00', name: '   ' })), 400);
    expectStatus(() => createBooking(db, asInput({ courtId, date: DATE, start: '08:00', name: 'x'.repeat(51) })), 400);
    expectStatus(() => createBooking(db, asInput({ courtId, date: DATE, start: '08:00' })), 400);
    assert.equal(listBookings(db).length, 0);
  });

  test('a 50-character name is accepted', () => {
    const courtId = firstCourtId();
    const booking = createBooking(db, asInput({ courtId, date: DATE, start: '08:00', name: 'x'.repeat(50) }));
    assert.equal(booking.name.length, 50);
  });

  test('invalid dates give 400', () => {
    const courtId = firstCourtId();
    for (const date of ['', 'tomorrow', '2030-1-15', '2025-02-30', '2030-00-10', undefined]) {
      expectStatus(() => createBooking(db, asInput({ courtId, date, start: '08:00', name: 'Alice' })), 400);
    }
  });

  test('starts that are not one of the 14 slot starts give 400', () => {
    const courtId = firstCourtId();
    for (const start of ['07:00', '22:00', '08:30', '8:00', '24:00', '', 'noon', undefined]) {
      expectStatus(() => createBooking(db, asInput({ courtId, date: DATE, start, name: 'Alice' })), 400);
    }
  });

  test('every one of the 14 slot starts can be booked', () => {
    const courtId = firstCourtId();
    for (const start of EXPECTED_STARTS) {
      createBooking(db, asInput({ courtId, date: DATE, start, name: 'Alice' }));
    }
    assert.ok(getSlots(db, courtId as SlotsCourtId, DATE).every((s) => s.booked));
  });

  test('an unknown court gives 404', () => {
    expectStatus(() => createBooking(db, asInput({ courtId: 999999, date: DATE, start: '08:00', name: 'Alice' })), 404);
  });

  test('validation errors (400) come before unknown court (404)', () => {
    expectStatus(() => createBooking(db, asInput({ courtId: 999999, date: '2025-02-30', start: '08:00', name: 'Alice' })), 400);
    expectStatus(() => createBooking(db, asInput({ courtId: 999999, date: DATE, start: '07:00', name: 'Alice' })), 400);
    expectStatus(() => createBooking(db, asInput({ courtId: 999999, date: DATE, start: '08:00', name: '' })), 400);
  });

  test('validation errors (400) come before a taken slot (409)', () => {
    const courtId = firstCourtId();
    createBooking(db, asInput({ courtId, date: DATE, start: '14:00', name: 'Alice' }));
    expectStatus(() => createBooking(db, asInput({ courtId, date: DATE, start: '14:00', name: '' })), 400);
  });
});

describe('getBooking and deleteBooking', () => {
  test('getBooking accepts the id as a route param string', () => {
    const courtId = firstCourtId();
    const booking = createBooking(db, asInput({ courtId, date: DATE, start: '15:00', name: 'Alice' }));
    assert.deepEqual(getBooking(db, id(booking.id)), booking);
  });

  test('getBooking on a missing or non-numeric id gives 404', () => {
    expectStatus(() => getBooking(db, id(999999)), 404);
    expectStatus(() => getBooking(db, id('abc')), 404);
  });

  test('cancelling frees the slot so it can be booked again', () => {
    const courtId = firstCourtId();
    const booking = createBooking(db, asInput({ courtId, date: DATE, start: '18:00', name: 'Alice' }));
    deleteBooking(db, id(booking.id));

    expectStatus(() => getBooking(db, id(booking.id)), 404);
    assert.equal(listBookings(db).length, 0);
    const slot = getSlots(db, courtId as SlotsCourtId, DATE).find((s) => s.start === '18:00');
    assert.ok(slot);
    assert.equal(slot.booked, false);
    assert.equal(slot.bookingId, null);

    const again = createBooking(db, asInput({ courtId, date: DATE, start: '18:00', name: 'Bob' }));
    assert.equal(again.name, 'Bob');
  });

  test('cancelling a missing or non-numeric booking gives 404', () => {
    expectStatus(() => deleteBooking(db, id(999999)), 404);
    expectStatus(() => deleteBooking(db, id('abc')), 404);
  });

  test('cancelling the same booking twice gives 404 the second time', () => {
    const courtId = firstCourtId();
    const booking = createBooking(db, asInput({ courtId, date: DATE, start: '09:00', name: 'Alice' }));
    deleteBooking(db, id(booking.id));
    expectStatus(() => deleteBooking(db, id(booking.id)), 404);
  });
});