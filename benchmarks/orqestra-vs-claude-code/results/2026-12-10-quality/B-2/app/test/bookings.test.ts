import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { openDb } from '../src/db.ts';
import {
  BookingError,
  createBooking,
  deleteBooking,
  getSlots,
  listCourts,
} from '../src/bookings.ts';

const date = '2030-06-15';
const start = '08:00';

function openTestDb(t: TestContext) {
  const db = openDb(':memory:');
  t.after(() => db.close());
  return db;
}

function hasStatus(status: 400 | 404 | 409) {
  return (error: unknown) =>
    error instanceof BookingError && error.status === status;
}

test('rejects a second booking for the same court, date, and start', (t) => {
  const db = openTestDb(t);
  const [court] = listCourts(db);
  const input = { courtId: court.id, date, start, name: 'Alex' };
  const booking = createBooking(db, input);

  assert.throws(
    () => createBooking(db, { ...input, name: 'Sam' }),
    hasStatus(409),
  );

  const slot = getSlots(db, court.id, date).find((slot) => slot.start === start);
  assert.ok(slot);
  assert.equal(slot.booked, true);
  assert.equal(slot.bookingId, booking.id);
});

test('cancellation frees the slot and deleting the same booking again fails', (t) => {
  const db = openTestDb(t);
  const [court] = listCourts(db);
  const input = { courtId: court.id, date, start, name: 'Alex' };
  const booking = createBooking(db, input);

  deleteBooking(db, booking.id);
  assert.throws(() => deleteBooking(db, booking.id), hasStatus(404));

  const slot = getSlots(db, court.id, date).find((slot) => slot.start === start);
  assert.ok(slot);
  assert.equal(slot.booked, false);
  assert.equal(slot.bookingId, null);

  const replacement = createBooking(db, { ...input, name: 'Sam' });
  assert.equal(replacement.start, start);
});

const invalidBookings = [
  { label: 'an impossible calendar date', fields: { date: '2030-02-30' }, status: 400 },
  { label: 'a start at closing time', fields: { start: '22:00' }, status: 400 },
  { label: 'an empty name', fields: { name: '' }, status: 400 },
  { label: 'a name longer than the limit', fields: { name: 'A'.repeat(51) }, status: 400 },
  { label: 'an unknown court', fields: { courtId: 999_999 }, status: 404 },
] as const;

for (const { label, fields, status } of invalidBookings) {
  test(`rejects a booking with ${label}`, (t) => {
    const db = openTestDb(t);
    const [court] = listCourts(db);
    const input = { courtId: court.id, date, start, name: 'Alex', ...fields };

    assert.throws(() => createBooking(db, input), hasStatus(status));
  });
}

test('a fresh database lists three seeded courts with a full day of free slots', (t) => {
  const db = openTestDb(t);
  const courts = listCourts(db);
  assert.deepEqual(courts.map((court) => court.name).sort(), [
    'Court 1',
    'Court 2',
    'Court 3',
  ]);

  for (const court of courts) {
    const expected = Array.from({ length: 14 }, (_, index) => {
      const hour = index + 8;
      return {
        courtId: court.id,
        date,
        start: `${String(hour).padStart(2, '0')}:00`,
        end: `${String(hour + 1).padStart(2, '0')}:00`,
        booked: false,
        bookingId: null,
      };
    });

    assert.deepEqual(getSlots(db, court.id, date), expected);
  }
});