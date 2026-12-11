import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { openStore, StoreError, type BookingInput } from '../src/store.ts';

const date = '2028-02-29';

function freshStore(t: TestContext) {
  const store = openStore(':memory:');
  t.after(() => store.close());
  const [court] = store.listCourts();
  assert.ok(court);
  const input: BookingInput = { courtId: court.id, date, start: '08:00', name: 'Sam' };
  return { store, input };
}

function freshDatabasePath(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'padel-store-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return join(directory, 'padel.db');
}

function hasStatus(status: number) {
  return (error: unknown) => error instanceof StoreError && error.status === status;
}

test('a fresh store seeds the three courts and lists their full hourly schedule', (t) => {
  const { store, input } = freshStore(t);
  const courts = store.listCourts();
  assert.deepEqual(courts.map(({ name }) => name), ['Court 1', 'Court 2', 'Court 3']);

  const times = [
    '08:00', '09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00',
    '16:00', '17:00', '18:00', '19:00', '20:00', '21:00', '22:00',
  ];
  for (const court of courts) {
    assert.deepEqual(store.listSlots(court.id, input.date), times.slice(0, -1).map((start, index) => ({
      courtId: court.id,
      date: input.date,
      start,
      end: times[index + 1],
      booked: false,
      bookingId: null,
    })));
  }
});

test('accepts the first and last starts, a leap day, and names at both length boundaries', (t) => {
  const { store, input } = freshStore(t);
  const first = store.createBooking({ ...input, name: 'A' });
  assert.deepEqual(first, { ...input, name: 'A', id: first.id, end: '09:00' });
  assert.ok(Number.isSafeInteger(first.id));

  const lastInput = { ...input, start: '21:00', name: 'A'.repeat(50) };
  const last = store.createBooking(lastInput);
  assert.deepEqual(last, { ...lastInput, id: last.id, end: '22:00' });
  assert.ok(Number.isSafeInteger(last.id));
  assert.deepEqual(store.getBooking(first.id), first);
  assert.deepEqual(store.listBookings(), [first, last]);
});

const invalidInputs: [string, unknown][] = [
  ['a missing name', { name: undefined }],
  ['an empty name', { name: '' }],
  ['a whitespace-only name', { name: '   ' }],
  ['a name over 50 characters', { name: 'A'.repeat(51) }],
  ['a non-string name', { name: 7 }],
  ['a missing date', { date: undefined }],
  ['a date with an invalid format', { date: '2028-2-29' }],
  ['a date outside the calendar', { date: '2027-02-29' }],
  ['a missing start', { start: undefined }],
  ['a start before opening', { start: '07:00' }],
  ['a start at closing', { start: '22:00' }],
  ['a start between hourly slots', { start: '08:30' }],
  ['a start without the required padding', { start: '8:00' }],
  ['a missing court ID', { courtId: undefined }],
  ['a non-integer court ID', { courtId: 1.5 }],
];

for (const [description, overrides] of invalidInputs) {
  test(`rejects a booking with ${description}`, (t) => {
    const { store, input } = freshStore(t);
    const invalidInput = Object.assign({}, input, overrides) as BookingInput;
    assert.throws(() => store.createBooking(invalidInput), hasStatus(400));
    assert.deepEqual(store.listBookings(), []);
  });
}

test('rejects a booking for a nonexistent court', (t) => {
  const { store, input } = freshStore(t);
  const missingCourtId = Math.max(...store.listCourts().map(({ id }) => id)) + 1;
  assert.throws(() => store.createBooking({ ...input, courtId: missingCourtId }), hasStatus(404));
  assert.deepEqual(store.listBookings(), []);
});

test('a booking occupies only its own court, date, and start', (t) => {
  const { store, input } = freshStore(t);
  const otherCourt = store.listCourts().find(({ id }) => id !== input.courtId);
  assert.ok(otherCourt);

  const first = store.createBooking(input);
  assert.throws(() => store.createBooking({ ...input, name: 'Morgan' }), hasStatus(409));
  assert.deepEqual(store.listBookings(), [first]);
  assert.deepEqual(store.listSlots(input.courtId, input.date)[0], {
    courtId: input.courtId,
    date: input.date,
    start: input.start,
    end: '09:00',
    booked: true,
    bookingId: first.id,
  });

  store.createBooking({ ...input, courtId: otherCourt.id });
  store.createBooking({ ...input, date: '2028-03-01' });
  store.createBooking({ ...input, start: '09:00' });
  assert.equal(store.listBookings().length, 4);
});

test('cancellation deletes the booking and lets someone book the slot again', (t) => {
  const { store, input } = freshStore(t);
  const booking = store.createBooking(input);

  store.cancelBooking(booking.id);
  assert.deepEqual(store.listBookings(), []);
  assert.throws(() => store.getBooking(booking.id), hasStatus(404));
  assert.throws(() => store.cancelBooking(booking.id), hasStatus(404));
  assert.deepEqual(store.listSlots(input.courtId, input.date)[0], {
    courtId: input.courtId,
    date: input.date,
    start: input.start,
    end: '09:00',
    booked: false,
    bookingId: null,
  });

  const replacement = store.createBooking({ ...input, name: 'Morgan' });
  assert.deepEqual(store.listBookings(), [replacement]);
  assert.equal(store.listSlots(input.courtId, input.date)[0]?.bookingId, replacement.id);
});

test('SQLite enforces slot uniqueness for inserts made outside the store', (t) => {
  const dbPath = freshDatabasePath(t);
  openStore(dbPath).close();

  const db = new DatabaseSync(dbPath);
  try {
    const court = db.prepare('SELECT id FROM courts ORDER BY id LIMIT 1').get();
    assert.ok(court);
    assert.equal(typeof court.id, 'number');
    const insert = db.prepare('INSERT INTO bookings (court_id, date, start, name) VALUES (?, ?, ?, ?)');
    assert.equal(Number(insert.run(court.id, date, '08:00', 'Sam').changes), 1);
    assert.throws(
      () => insert.run(court.id, date, '08:00', 'Morgan'),
      /UNIQUE constraint failed/,
    );
  } finally {
    db.close();
  }
});

test('reopening a file database preserves bookings and their occupied slots', (t) => {
  const dbPath = freshDatabasePath(t);
  const initialStore = openStore(dbPath);
  const booking = (() => {
    try {
      const [court] = initialStore.listCourts();
      assert.ok(court);
      return initialStore.createBooking({ courtId: court.id, date, start: '08:00', name: 'Sam' });
    } finally {
      initialStore.close();
    }
  })();

  const reopenedStore = openStore(dbPath);
  try {
    assert.deepEqual(reopenedStore.getBooking(booking.id), booking);
    assert.deepEqual(reopenedStore.listBookings(), [booking]);
    assert.equal(reopenedStore.listSlots(booking.courtId, booking.date)[0]?.bookingId, booking.id);
    assert.throws(() => reopenedStore.createBooking(booking), hasStatus(409));
  } finally {
    reopenedStore.close();
  }
});