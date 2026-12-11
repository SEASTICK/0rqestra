import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import openDb from '../src/db.ts';
import {
  AppError,
  createCourt,
  getSlots,
  createBooking,
  listBookings,
  getBooking,
  deleteBooking,
} from '../src/bookings.ts';

type Db = ReturnType<typeof openDb>;
type BookingInput = Parameters<typeof createBooking>[1];

const DATE = '2030-01-15';
const OTHER_DATE = '2030-01-16';
const UNKNOWN_ID = 999999;
const STARTS = [
  '08:00', '09:00', '10:00', '11:00', '12:00', '13:00', '14:00',
  '15:00', '16:00', '17:00', '18:00', '19:00', '20:00', '21:00',
];

function fresh(): { db: Db; courtId: number; otherCourtId: number } {
  const db = openDb(':memory:');
  const a = createCourt(db, 'Test court A');
  const b = createCourt(db, 'Test court B');
  return { db, courtId: Number(a.id), otherCourtId: Number(b.id) };
}

function expectStatus(fn: () => unknown, status: number, label = ''): void {
  assert.throws(
    fn,
    (err: unknown) => {
      assert.ok(err instanceof AppError, `${label}: expected AppError, got ${String(err)}`);
      assert.equal((err as AppError & { status: number }).status, status, `${label}: wrong status`);
      return true;
    },
    label,
  );
}

function input(courtId: number, over: Record<string, unknown> = {}): BookingInput {
  return { courtId, date: DATE, start: '10:00', name: 'Alex', ...over } as unknown as BookingInput;
}

describe('seeding and courts', () => {
  test('a fresh database has no bookings and accepts a valid court name', () => {
    const db = openDb(':memory:');
    assert.deepEqual(listBookings(db), []);
    const court = createCourt(db, 'Centre court');
    assert.equal(court.name, 'Centre court');
    assert.equal(typeof court.id, 'number');
  });

  test('a court name of exactly 50 characters is accepted', () => {
    const db = openDb(':memory:');
    const name = 'x'.repeat(50);
    assert.equal(createCourt(db, name).name, name);
  });

  test('createCourt rejects a missing, empty or over-50-character name with 400', () => {
    const db = openDb(':memory:');
    expectStatus(() => createCourt(db, undefined as unknown as string), 400, 'missing');
    expectStatus(() => createCourt(db, ''), 400, 'empty');
    expectStatus(() => createCourt(db, 'x'.repeat(51)), 400, '51 chars');
  });
});

describe('slots', () => {
  test('lists 14 free slots from 08:00 to 22:00 in time order', () => {
    const { db, courtId } = fresh();
    const slots = getSlots(db, courtId, DATE);
    assert.equal(slots.length, 14);
    slots.forEach((s, i) => {
      assert.equal(Number(s.courtId), courtId);
      assert.equal(s.date, DATE);
      assert.equal(s.start, STARTS[i]);
      const endHour = String(8 + i + 1).padStart(2, '0');
      assert.equal(s.end, `${endHour}:00`);
      assert.equal(s.booked, false);
      assert.equal(s.bookingId, null);
    });
  });

  test('marks only the booked slot as booked, with its booking id', () => {
    const { db, courtId, otherCourtId } = fresh();
    const booking = createBooking(db, input(courtId, { start: '10:00' }));
    const slots = getSlots(db, courtId, DATE);
    for (const s of slots) {
      if (s.start === '10:00') {
        assert.equal(s.booked, true);
        assert.equal(Number(s.bookingId), Number(booking.id));
      } else {
        assert.equal(s.booked, false, `slot ${s.start}`);
        assert.equal(s.bookingId, null);
      }
    }
    assert.ok(getSlots(db, otherCourtId, DATE).every((s) => !s.booked), 'other court unaffected');
    assert.ok(getSlots(db, courtId, OTHER_DATE).every((s) => !s.booked), 'other date unaffected');
  });

  test('rejects invalid date or missing courtId with 400 and an unknown court with 404', () => {
    const { db, courtId } = fresh();
    for (const date of ['', 'abc', '2030-1-15', '15/01/2030', '2030-13-01', '2030-02-30']) {
      expectStatus(() => getSlots(db, courtId, date), 400, `date "${date}"`);
    }
    expectStatus(() => getSlots(db, undefined as unknown as number, DATE), 400, 'missing courtId');
    expectStatus(() => getSlots(db, UNKNOWN_ID, DATE), 404, 'unknown court');
  });
});

describe('creating bookings', () => {
  test('returns the booking with id, courtId, date, start, end and name', () => {
    const { db, courtId } = fresh();
    const b = createBooking(db, input(courtId, { start: '21:00', name: 'Sam' }));
    assert.equal(typeof b.id, 'number');
    assert.equal(Number(b.courtId), courtId);
    assert.equal(b.date, DATE);
    assert.equal(b.start, '21:00');
    assert.equal(b.end, '22:00');
    assert.equal(b.name, 'Sam');
    assert.deepEqual(getBooking(db, b.id), b);
    assert.deepEqual(listBookings(db), [b]);
  });

  test('accepts a name of exactly 50 characters', () => {
    const { db, courtId } = fresh();
    const name = 'n'.repeat(50);
    assert.equal(createBooking(db, input(courtId, { name })).name, name);
  });

  test('trims the name before validating and storing it', () => {
    const { db, courtId } = fresh();
    const b = createBooking(db, input(courtId, { name: '  Alex  ' }));
    assert.equal(b.name, 'Alex');
    assert.equal(getBooking(db, b.id).name, 'Alex');

    const padded = `  ${'n'.repeat(50)}  `;
    const c = createBooking(db, input(courtId, { start: '11:00', name: padded }));
    assert.equal(c.name, 'n'.repeat(50), '50 chars after trimming is accepted');
  });

  test('listBookings returns bookings in id (insertion) order', () => {
    const { db, courtId, otherCourtId } = fresh();
    const first = createBooking(db, input(courtId, { date: OTHER_DATE, start: '21:00' }));
    const second = createBooking(db, input(otherCourtId, { date: DATE, start: '08:00' }));
    const third = createBooking(db, input(courtId, { date: DATE, start: '09:00' }));
    const list = listBookings(db);
    assert.deepEqual(list, [first, second, third]);
    assert.ok(Number(first.id) < Number(second.id) && Number(second.id) < Number(third.id));
  });

  test('double booking the same court, date and start fails with 409', () => {
    const { db, courtId } = fresh();
    createBooking(db, input(courtId, { name: 'First' }));
    expectStatus(() => createBooking(db, input(courtId, { name: 'Second' })), 409, 'double booking');
    assert.equal(listBookings(db).length, 1);
    assert.equal(listBookings(db)[0].name, 'First');
  });

  test('the same start on another court or another date is not a double booking', () => {
    const { db, courtId, otherCourtId } = fresh();
    createBooking(db, input(courtId));
    createBooking(db, input(otherCourtId));
    createBooking(db, input(courtId, { date: OTHER_DATE }));
    assert.equal(listBookings(db).length, 3);
  });

  test('rejects a missing, empty or over-50-character name with 400', () => {
    const { db, courtId } = fresh();
    const { name: _omit, ...noName } = input(courtId) as unknown as Record<string, unknown>;
    expectStatus(() => createBooking(db, noName as unknown as BookingInput), 400, 'missing name');
    expectStatus(() => createBooking(db, input(courtId, { name: '' })), 400, 'empty name');
    expectStatus(() => createBooking(db, input(courtId, { name: '   ' })), 400, 'whitespace-only name');
    expectStatus(() => createBooking(db, input(courtId, { name: 'n'.repeat(51) })), 400, '51-char name');
    expectStatus(
      () => createBooking(db, input(courtId, { name: ` ${'n'.repeat(51)} ` })),
      400,
      '51-char name after trimming',
    );
    assert.equal(listBookings(db).length, 0);
  });

  test('rejects an invalid date with 400', () => {
    const { db, courtId } = fresh();
    for (const date of [undefined, '', 'tomorrow', '2030-1-15', '15/01/2030', '2030-13-01', '2030-02-30']) {
      expectStatus(() => createBooking(db, input(courtId, { date })), 400, `date ${String(date)}`);
    }
    assert.equal(listBookings(db).length, 0);
  });

  test('rejects a start that is not one of the 14 slot starts with 400', () => {
    const { db, courtId } = fresh();
    for (const start of [undefined, '', '07:00', '22:00', '8:00', '08:30', '10', 'noon']) {
      expectStatus(() => createBooking(db, input(courtId, { start })), 400, `start ${String(start)}`);
    }
    assert.equal(listBookings(db).length, 0);
  });

  test('accepts every one of the 14 slot starts', () => {
    const { db, courtId } = fresh();
    for (const start of STARTS) createBooking(db, input(courtId, { start }));
    assert.ok(getSlots(db, courtId, DATE).every((s) => s.booked));
  });

  test('rejects an unknown court with 404', () => {
    const { db } = fresh();
    expectStatus(() => createBooking(db, input(UNKNOWN_ID)), 404, 'unknown court');
    assert.equal(listBookings(db).length, 0);
  });
});

describe('getting and cancelling bookings', () => {
  test('getBooking and deleteBooking answer 404 for an unknown booking', () => {
    const { db } = fresh();
    expectStatus(() => getBooking(db, UNKNOWN_ID), 404, 'get unknown');
    expectStatus(() => deleteBooking(db, UNKNOWN_ID), 404, 'delete unknown');
  });

  test('cancelling deletes the booking and frees the slot for a rebook', () => {
    const { db, courtId } = fresh();
    const first = createBooking(db, input(courtId, { name: 'First' }));
    deleteBooking(db, first.id);

    expectStatus(() => getBooking(db, first.id), 404, 'deleted booking');
    expectStatus(() => deleteBooking(db, first.id), 404, 'delete twice');
    assert.deepEqual(listBookings(db), []);
    const slot = getSlots(db, courtId, DATE).find((s) => s.start === '10:00');
    assert.equal(slot?.booked, false);
    assert.equal(slot?.bookingId, null);

    const second = createBooking(db, input(courtId, { name: 'Second' }));
    assert.equal(second.name, 'Second');
    const rebooked = getSlots(db, courtId, DATE).find((s) => s.start === '10:00');
    assert.equal(rebooked?.booked, true);
    assert.equal(Number(rebooked?.bookingId), Number(second.id));
  });

  test('cancelling one booking leaves the others in place', () => {
    const { db, courtId } = fresh();
    const a = createBooking(db, input(courtId, { start: '08:00' }));
    const b = createBooking(db, input(courtId, { start: '09:00' }));
    deleteBooking(db, a.id);
    assert.deepEqual(listBookings(db), [b]);
  });
});