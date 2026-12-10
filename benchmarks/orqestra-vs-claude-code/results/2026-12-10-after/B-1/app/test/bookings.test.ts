import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import {
  createBooking,
  createCourt,
  deleteBooking,
  getBooking,
  getSlots,
  listBookings,
  listCourts,
  ServiceError,
  type BookingInput,
} from '../src/bookings.ts';
import { openDb } from '../src/db.ts';

const date = '2028-02-29';

function freshDb(t: TestContext) {
  const db = openDb(':memory:');
  t.after(() => db.close());
  return db;
}

function temporaryDbPath(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'padel-bookings-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return join(directory, 'padel.db');
}

function hasStatus(status: number) {
  return (error: unknown) =>
    error instanceof ServiceError && error.status === status;
}

test('seeds three courts and validates names for new courts', (t) => {
  const db = freshDb(t);
  const seeded = listCourts(db);
  assert.deepEqual(seeded.map(({ name }) => name), ['Court 1', 'Court 2', 'Court 3']);

  const court = createCourt(db, 'A'.repeat(50));
  assert.deepEqual(listCourts(db), [...seeded, court]);

  for (const name of [undefined, '', '   ', 'A'.repeat(51), 123]) {
    assert.throws(() => createCourt(db, name), hasStatus(400));
  }
  assert.deepEqual(listCourts(db), [...seeded, court]);
});

test('lists all one-hour slots in order and marks only the requested court and date', (t) => {
  const db = freshDb(t);
  const [court, otherCourt] = listCourts(db);
  const hours = [
    '08:00', '09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00',
    '16:00', '17:00', '18:00', '19:00', '20:00', '21:00', '22:00',
  ];
  const expected = hours.slice(0, -1).map((start, index) => ({
    courtId: court.id,
    date,
    start,
    end: hours[index + 1],
    booked: false,
    bookingId: null,
  }));

  assert.deepEqual(getSlots(db, String(court.id), date), expected);

  const booking = createBooking(db, { courtId: court.id, date, start: '08:00', name: 'Ada' });
  createBooking(db, { courtId: otherCourt.id, date, start: '09:00', name: 'Ben' });
  createBooking(db, { courtId: court.id, date: '2028-03-01', start: '10:00', name: 'Cam' });

  expected[0] = { ...expected[0], booked: true, bookingId: booking.id };
  assert.deepEqual(getSlots(db, court.id, date), expected);
});

test('rejects invalid slot queries and unknown courts', (t) => {
  const db = freshDb(t);
  const [court] = listCourts(db);

  assert.throws(() => getSlots(db, undefined, date), hasStatus(400));
  assert.throws(() => getSlots(db, '0', date), hasStatus(400));
  for (const invalidDate of [undefined, '2028-2-29', '2027-02-29', '2028-04-31']) {
    assert.throws(() => getSlots(db, court.id, invalidDate), hasStatus(400));
  }
  assert.throws(() => getSlots(db, 999, date), hasStatus(404));
});

test('creates and retrieves a booking at the latest valid start with a maximum-length name', (t) => {
  const db = freshDb(t);
  const [court] = listCourts(db);
  const input = { courtId: court.id, date, start: '21:00', name: 'A'.repeat(50) };

  assert.deepEqual(listBookings(db), []);
  const booking = createBooking(db, input);
  assert.ok(Number.isSafeInteger(booking.id) && booking.id > 0);
  assert.deepEqual(booking, { id: booking.id, ...input, end: '22:00' });
  assert.deepEqual(getBooking(db, String(booking.id)), booking);
  assert.deepEqual(listBookings(db), [booking]);
  assert.throws(() => getBooking(db, booking.id + 1), hasStatus(404));
});

test('rejects malformed booking inputs and an unknown court without creating a booking', (t) => {
  const db = freshDb(t);
  const [court] = listCourts(db);
  const base = { courtId: court.id, date, start: '08:00', name: 'Ada' };
  const invalidCases: Array<[string, Partial<BookingInput>]> = [
    ['missing name', { name: undefined }],
    ['empty name', { name: '' }],
    ['whitespace-only name', { name: '   ' }],
    ['overlong name', { name: 'A'.repeat(51) }],
    ['non-string name', { name: 123 }],
    ['missing date', { date: undefined }],
    ['wrong date format', { date: '2028-2-29' }],
    ['impossible date', { date: '2027-02-29' }],
    ['missing start', { start: undefined }],
    ['before opening', { start: '07:00' }],
    ['at closing', { start: '22:00' }],
    ['off the hour', { start: '08:30' }],
    ['missing court ID', { courtId: undefined }],
    ['string court ID', { courtId: String(court.id) }],
    ['nonpositive court ID', { courtId: 0 }],
  ];

  for (const [label, overrides] of invalidCases) {
    assert.throws(() => createBooking(db, { ...base, ...overrides }), hasStatus(400), label);
  }
  assert.throws(() => createBooking(db, { ...base, courtId: 999 }), hasStatus(404));
  assert.deepEqual(listBookings(db), []);
});

test('rejects a second booking for the same court, date and start', (t) => {
  const db = freshDb(t);
  const [court, otherCourt] = listCourts(db);
  const input = { courtId: court.id, date, start: '08:00', name: 'Ada' };
  const original = createBooking(db, input);

  assert.throws(() => createBooking(db, { ...input, name: 'Ben' }), hasStatus(409));
  assert.deepEqual(listBookings(db), [original]);

  const nextHour = createBooking(db, { ...input, start: '09:00' });
  const sameTimeOtherCourt = createBooking(db, { ...input, courtId: otherCourt.id });
  const sameTimeOtherDate = createBooking(db, { ...input, date: '2028-03-01' });
  assert.deepEqual(listBookings(db), [original, sameTimeOtherCourt, nextHour, sameTimeOtherDate]);
});

test('SQLite enforces slot uniqueness across independent connections', (t) => {
  const path = temporaryDbPath(t);
  const writer = openDb(path);
  try {
    const [court] = listCourts(writer);
    const contender = openDb(path);
    try {
      const booking = createBooking(writer, { courtId: court.id, date, start: '08:00', name: 'Ada' });
      const insert = contender.prepare(
        'INSERT INTO bookings (court_id, date, start, name) VALUES (?, ?, ?, ?)',
      );

      assert.throws(
        () => insert.run(court.id, date, '08:00', 'Ben'),
        /UNIQUE constraint failed/,
      );
      assert.deepEqual(listBookings(contender), [booking]);
    } finally {
      contender.close();
    }
  } finally {
    writer.close();
  }
});

test('cancellation removes the booking and lets someone else book the slot', (t) => {
  const db = freshDb(t);
  const [court] = listCourts(db);
  const input = { courtId: court.id, date, start: '08:00', name: 'Ada' };
  const original = createBooking(db, input);

  assert.equal(getSlots(db, court.id, date)[0].bookingId, original.id);
  deleteBooking(db, String(original.id));

  assert.deepEqual(listBookings(db), []);
  assert.throws(() => getBooking(db, original.id), hasStatus(404));
  assert.throws(() => deleteBooking(db, original.id), hasStatus(404));
  assert.deepEqual(getSlots(db, court.id, date)[0], {
    courtId: court.id,
    date,
    start: '08:00',
    end: '09:00',
    booked: false,
    bookingId: null,
  });

  const replacement = createBooking(db, { ...input, name: 'Ben' });
  assert.deepEqual(listBookings(db), [replacement]);
  assert.equal(getSlots(db, court.id, date)[0].bookingId, replacement.id);
});

test('bookings persist after the database is closed and reopened', (t) => {
  const path = temporaryDbPath(t);
  const db = openDb(path);
  const { booking, cancelled } = (() => {
    try {
      const [court] = listCourts(db);
      const input = { courtId: court.id, date, start: '08:00', name: 'Ada' };
      const booking = createBooking(db, input);
      const cancelled = createBooking(db, { ...input, start: '09:00' });
      deleteBooking(db, cancelled.id);
      return { booking, cancelled };
    } finally {
      db.close();
    }
  })();

  const reopened = openDb(path);
  try {
    assert.deepEqual(listBookings(reopened), [booking]);
    assert.deepEqual(getBooking(reopened, booking.id), booking);
    assert.throws(() => getBooking(reopened, cancelled.id), hasStatus(404));
    assert.equal(getSlots(reopened, booking.courtId, date)[0].bookingId, booking.id);
    assert.equal(getSlots(reopened, booking.courtId, date)[1].booked, false);
  } finally {
    reopened.close();
  }
});