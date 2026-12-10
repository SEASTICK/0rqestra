import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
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
} from '../src/bookings.ts';

type Db = ReturnType<typeof openDb>;

const DATE = '2026-12-10';
const UNKNOWN_ID = 999999;

function expectStatus(fn: () => unknown, status: number): void {
  assert.throws(fn, (err: unknown) => {
    assert.ok(err instanceof BookingError, `expected BookingError, got ${String(err)}`);
    assert.equal((err as BookingError).status, status);
    return true;
  });
}

let db: Db;
let courtId: number;

beforeEach(() => {
  db = openDb(':memory:');
  courtId = createCourt(db, 'Test Court').id;
});

afterEach(() => {
  db.close();
});

describe('courts', () => {
  it('creates a court and lists it', () => {
    const court = createCourt(db, 'Centre');
    assert.equal(typeof court.id, 'number');
    assert.equal(court.name, 'Centre');
    const courts = listCourts(db);
    assert.ok(courts.some((c) => c.id === court.id && c.name === 'Centre'));
  });

  it('rejects a missing, empty or too long court name with 400', () => {
    expectStatus(() => createCourt(db, undefined as unknown as string), 400);
    expectStatus(() => createCourt(db, ''), 400);
    expectStatus(() => createCourt(db, '   '), 400);
    expectStatus(() => createCourt(db, 'x'.repeat(51)), 400);
  });

  it('accepts a court name of exactly 50 characters', () => {
    const court = createCourt(db, 'x'.repeat(50));
    assert.equal(court.name.length, 50);
  });
});

describe('slot listing', () => {
  it('returns 14 free slots from 08:00 to 22:00 in time order', () => {
    const slots = getSlots(db, courtId, DATE);
    assert.equal(slots.length, 14);
    slots.forEach((slot, i) => {
      const h = 8 + i;
      assert.equal(slot.courtId, courtId);
      assert.equal(slot.date, DATE);
      assert.equal(slot.start, `${String(h).padStart(2, '0')}:00`);
      assert.equal(slot.end, `${String(h + 1).padStart(2, '0')}:00`);
      assert.equal(slot.booked, false);
      assert.equal(slot.bookingId, null);
    });
    assert.equal(slots[0].start, '08:00');
    assert.equal(slots[13].start, '21:00');
    assert.equal(slots[13].end, '22:00');
  });

  it('marks a booked slot with its booking id', () => {
    const booking = createBooking(db, { courtId, date: DATE, start: '10:00', name: 'Ana' });
    const slots = getSlots(db, courtId, DATE);
    const slot = slots.find((s) => s.start === '10:00');
    assert.ok(slot);
    assert.equal(slot.booked, true);
    assert.equal(slot.bookingId, booking.id);
    assert.equal(slots.filter((s) => s.booked).length, 1);
  });

  it('does not show bookings from another date or court', () => {
    const other = createCourt(db, 'Other').id;
    createBooking(db, { courtId, date: '2026-12-11', start: '10:00', name: 'Ana' });
    createBooking(db, { courtId: other, date: DATE, start: '10:00', name: 'Ben' });
    const slots = getSlots(db, courtId, DATE);
    assert.equal(slots.filter((s) => s.booked).length, 0);
  });

  it('rejects an invalid date with 400', () => {
    for (const date of ['', 'abc', '2026-1-01', '26-12-10', '2026-13-01', '2026-02-30', '2026-12-10T00:00']) {
      expectStatus(() => getSlots(db, courtId, date), 400);
    }
  });

  it('rejects an unknown court with 404', () => {
    expectStatus(() => getSlots(db, UNKNOWN_ID, DATE), 404);
  });
});

describe('creating bookings', () => {
  it('creates a booking with the full shape', () => {
    const b = createBooking(db, { courtId, date: DATE, start: '09:00', name: 'Ana' });
    assert.equal(typeof b.id, 'number');
    assert.deepEqual(
      { courtId: b.courtId, date: b.date, start: b.start, end: b.end, name: b.name },
      { courtId, date: DATE, start: '09:00', end: '10:00', name: 'Ana' },
    );
    assert.deepEqual(getBooking(db, b.id), b);
    assert.deepEqual(listBookings(db), [b]);
  });

  it('accepts the first and last slot', () => {
    assert.equal(createBooking(db, { courtId, date: DATE, start: '08:00', name: 'A' }).end, '09:00');
    assert.equal(createBooking(db, { courtId, date: DATE, start: '21:00', name: 'B' }).end, '22:00');
  });

  it('rejects a double booking with 409', () => {
    createBooking(db, { courtId, date: DATE, start: '18:00', name: 'Ana' });
    expectStatus(() => createBooking(db, { courtId, date: DATE, start: '18:00', name: 'Ben' }), 409);
    assert.equal(listBookings(db).length, 1);
    assert.equal(listBookings(db)[0].name, 'Ana');
  });

  it('allows the same slot on another court or another date', () => {
    const other = createCourt(db, 'Other').id;
    createBooking(db, { courtId, date: DATE, start: '18:00', name: 'Ana' });
    createBooking(db, { courtId: other, date: DATE, start: '18:00', name: 'Ben' });
    createBooking(db, { courtId, date: '2026-12-11', start: '18:00', name: 'Cid' });
    assert.equal(listBookings(db).length, 3);
  });

  it('rejects a bad name with 400', () => {
    expectStatus(() => createBooking(db, { courtId, date: DATE, start: '10:00', name: undefined as unknown as string }), 400);
    expectStatus(() => createBooking(db, { courtId, date: DATE, start: '10:00', name: '' }), 400);
    expectStatus(() => createBooking(db, { courtId, date: DATE, start: '10:00', name: '   ' }), 400);
    expectStatus(() => createBooking(db, { courtId, date: DATE, start: '10:00', name: 'x'.repeat(51) }), 400);
    assert.equal(listBookings(db).length, 0);
  });

  it('rejects a bad date with 400', () => {
    for (const date of ['', 'tomorrow', '2026-12-1', '2026-00-10', '2026-12-32', '2026-02-29']) {
      expectStatus(() => createBooking(db, { courtId, date, start: '10:00', name: 'Ana' }), 400);
    }
  });

  it('rejects a start that is not one of the 14 slot starts with 400', () => {
    for (const start of ['', '07:00', '22:00', '8:00', '09:30', '10', '25:00']) {
      expectStatus(() => createBooking(db, { courtId, date: DATE, start, name: 'Ana' }), 400);
    }
  });

  it('rejects an unknown court with 404', () => {
    expectStatus(() => createBooking(db, { courtId: UNKNOWN_ID, date: DATE, start: '10:00', name: 'Ana' }), 404);
  });
});

describe('cancelling bookings', () => {
  it('cancelling frees the slot so it can be booked again', () => {
    const b = createBooking(db, { courtId, date: DATE, start: '12:00', name: 'Ana' });
    deleteBooking(db, b.id);
    assert.equal(listBookings(db).length, 0);
    const slot = getSlots(db, courtId, DATE).find((s) => s.start === '12:00');
    assert.ok(slot);
    assert.equal(slot.booked, false);
    assert.equal(slot.bookingId, null);
    const again = createBooking(db, { courtId, date: DATE, start: '12:00', name: 'Ben' });
    assert.equal(again.name, 'Ben');
  });

  it('cancelling an unknown id gives 404', () => {
    expectStatus(() => deleteBooking(db, UNKNOWN_ID), 404);
  });

  it('cancelling the same booking twice gives 404 the second time', () => {
    const b = createBooking(db, { courtId, date: DATE, start: '13:00', name: 'Ana' });
    deleteBooking(db, b.id);
    expectStatus(() => deleteBooking(db, b.id), 404);
  });

  it('getting an unknown or cancelled booking gives 404', () => {
    expectStatus(() => getBooking(db, UNKNOWN_ID), 404);
    const b = createBooking(db, { courtId, date: DATE, start: '14:00', name: 'Ana' });
    deleteBooking(db, b.id);
    expectStatus(() => getBooking(db, b.id), 404);
  });
});