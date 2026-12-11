import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore, AppError } from '../src/store.ts';

type Store = ReturnType<typeof openStore>;

const DATE = '2026-12-24';
const EXPECTED_STARTS = [
  '08:00', '09:00', '10:00', '11:00', '12:00', '13:00', '14:00',
  '15:00', '16:00', '17:00', '18:00', '19:00', '20:00', '21:00',
];

function assertStatus(fn: () => unknown, status: number, label?: string): void {
  assert.throws(
    fn,
    (err: unknown) => {
      assert.ok(err instanceof AppError, `${label ?? ''} expected AppError, got ${String(err)}`);
      assert.equal((err as AppError).status, status, `${label ?? ''} wrong status`);
      return true;
    },
    label,
  );
}

function firstCourtId(store: Store): number {
  const courts = store.listCourts();
  assert.ok(courts.length > 0, 'store should have at least one court');
  return courts[0].id;
}

function slotAt(store: Store, courtId: number, date: string, start: string) {
  const slot = store.listSlots(courtId, date).find((s) => s.start === start);
  assert.ok(slot, `slot ${start} should exist`);
  return slot;
}

describe('store', () => {
  let store: Store;

  beforeEach(() => {
    store = openStore(':memory:');
  });

  afterEach(() => {
    store.close();
  });

  describe('courts and seeding', () => {
    it('seeds exactly three courts named Court 1..3 in a new database', () => {
      const courts = store.listCourts();
      assert.equal(courts.length, 3);
      assert.deepEqual(courts.map((c) => c.name).sort(), ['Court 1', 'Court 2', 'Court 3']);
      for (const c of courts) assert.equal(typeof c.id, 'number');
      assert.equal(new Set(courts.map((c) => c.id)).size, 3, 'court ids are unique');
    });

    it('createCourt returns id and name and the court is listed', () => {
      const court = store.createCourt('Center Court');
      assert.equal(typeof court.id, 'number');
      assert.equal(court.name, 'Center Court');
      assert.ok(store.listCourts().some((c) => c.id === court.id && c.name === 'Center Court'));
    });

    it('createCourt accepts a 50 character name', () => {
      const name = 'a'.repeat(50);
      assert.equal(store.createCourt(name).name, name);
    });

    it('createCourt rejects missing, empty and too long names with 400', () => {
      assertStatus(() => store.createCourt(undefined as unknown as string), 400, 'missing name');
      assertStatus(() => store.createCourt(null as unknown as string), 400, 'null name');
      assertStatus(() => store.createCourt(''), 400, 'empty name');
      assertStatus(() => store.createCourt('a'.repeat(51)), 400, '51 character name');
      assertStatus(() => store.createCourt(42 as unknown as string), 400, 'non-string name');
      assert.equal(store.listCourts().length, 3, 'no court was created by invalid input');
    });
  });

  describe('slots', () => {
    it('lists the 14 one-hour slots from 08:00 to 22:00 in time order, all free', () => {
      const courtId = firstCourtId(store);
      const slots = store.listSlots(courtId, DATE);
      assert.equal(slots.length, 14);
      assert.deepEqual(slots.map((s) => s.start), EXPECTED_STARTS);
      slots.forEach((s, i) => {
        assert.equal(s.courtId, courtId);
        assert.equal(s.date, DATE);
        assert.equal(s.end, `${String(8 + i + 1).padStart(2, '0')}:00`);
        assert.equal(s.booked, false);
        assert.equal(s.bookingId, null);
      });
      assert.equal(slots[13].end, '22:00');
    });

    it('marks a booked slot with booked=true and its bookingId', () => {
      const courtId = firstCourtId(store);
      const booking = store.createBooking({ courtId, date: DATE, start: '10:00', name: 'Alex' });
      const slots = store.listSlots(courtId, DATE);
      const booked = slots.filter((s) => s.booked);
      assert.equal(booked.length, 1);
      assert.equal(booked[0].start, '10:00');
      assert.equal(booked[0].bookingId, booking.id);
    });

    it('a booking only affects its own court and date', () => {
      const [c1, c2] = store.listCourts();
      store.createBooking({ courtId: c1.id, date: DATE, start: '10:00', name: 'Alex' });
      assert.equal(slotAt(store, c2.id, DATE, '10:00').booked, false);
      assert.equal(slotAt(store, c1.id, '2026-12-25', '10:00').booked, false);
    });

    it('rejects an invalid date with 400', () => {
      const courtId = firstCourtId(store);
      for (const date of ['2026-02-30', '2026-02-29', '2026-13-01', '2026-00-10', '2026-12-32',
        '2026-1-05', '26-12-24', '2026/12/24', 'not-a-date', '']) {
        assertStatus(() => store.listSlots(courtId, date), 400, `date ${JSON.stringify(date)}`);
      }
      assertStatus(() => store.listSlots(courtId, undefined as unknown as string), 400, 'missing date');
    });

    it('accepts a leap day in a leap year', () => {
      const courtId = firstCourtId(store);
      assert.equal(store.listSlots(courtId, '2028-02-29').length, 14);
    });

    it('rejects a missing courtId with 400', () => {
      assertStatus(() => store.listSlots(undefined as unknown as number, DATE), 400, 'missing courtId');
    });

    it('rejects an unknown court with 404', () => {
      assertStatus(() => store.listSlots(999999, DATE), 404, 'unknown court');
    });
  });

  describe('bookings', () => {
    it('createBooking returns the full booking shape', () => {
      const courtId = firstCourtId(store);
      const b = store.createBooking({ courtId, date: DATE, start: '21:00', name: 'Sam' });
      assert.equal(typeof b.id, 'number');
      assert.equal(b.courtId, courtId);
      assert.equal(b.date, DATE);
      assert.equal(b.start, '21:00');
      assert.equal(b.end, '22:00');
      assert.equal(b.name, 'Sam');
    });

    it('getBooking and listBookings return the created booking', () => {
      const courtId = firstCourtId(store);
      const b = store.createBooking({ courtId, date: DATE, start: '08:00', name: 'Sam' });
      assert.deepEqual(store.getBooking(b.id), b);
      assert.deepEqual(store.listBookings(), [b]);
    });

    it('rejects a double booking of the same slot with 409', () => {
      const courtId = firstCourtId(store);
      store.createBooking({ courtId, date: DATE, start: '18:00', name: 'First' });
      assertStatus(
        () => store.createBooking({ courtId, date: DATE, start: '18:00', name: 'Second' }),
        409,
        'double booking',
      );
      assert.equal(store.listBookings().length, 1, 'second booking was not stored');
      assert.equal(store.listBookings()[0].name, 'First');
    });

    it('allows the same start on another court or another date', () => {
      const [c1, c2] = store.listCourts();
      store.createBooking({ courtId: c1.id, date: DATE, start: '18:00', name: 'A' });
      store.createBooking({ courtId: c2.id, date: DATE, start: '18:00', name: 'B' });
      store.createBooking({ courtId: c1.id, date: '2026-12-25', start: '18:00', name: 'C' });
      assert.equal(store.listBookings().length, 3);
    });

    it('deleteBooking frees the slot so it can be booked again', () => {
      const courtId = firstCourtId(store);
      const b = store.createBooking({ courtId, date: DATE, start: '12:00', name: 'Alex' });
      store.deleteBooking(b.id);

      const slot = slotAt(store, courtId, DATE, '12:00');
      assert.equal(slot.booked, false);
      assert.equal(slot.bookingId, null);
      assertStatus(() => store.getBooking(b.id), 404, 'deleted booking');
      assert.equal(store.listBookings().length, 0);

      const again = store.createBooking({ courtId, date: DATE, start: '12:00', name: 'Bo' });
      assert.equal(slotAt(store, courtId, DATE, '12:00').bookingId, again.id);
    });

    it('getBooking and deleteBooking give 404 for unknown ids', () => {
      assertStatus(() => store.getBooking(999999), 404, 'get unknown');
      assertStatus(() => store.deleteBooking(999999), 404, 'delete unknown');
    });

    it('deleting the same booking twice gives 404 the second time', () => {
      const courtId = firstCourtId(store);
      const b = store.createBooking({ courtId, date: DATE, start: '09:00', name: 'Alex' });
      store.deleteBooking(b.id);
      assertStatus(() => store.deleteBooking(b.id), 404, 'second delete');
    });

    it('accepts a 50 character name', () => {
      const courtId = firstCourtId(store);
      const name = 'n'.repeat(50);
      assert.equal(store.createBooking({ courtId, date: DATE, start: '09:00', name }).name, name);
    });

    it('rejects missing, empty and too long names with 400', () => {
      const courtId = firstCourtId(store);
      const base = { courtId, date: DATE, start: '09:00' };
      assertStatus(() => store.createBooking({ ...base, name: undefined as unknown as string }), 400, 'missing name');
      assertStatus(() => store.createBooking({ ...base, name: '' }), 400, 'empty name');
      assertStatus(() => store.createBooking({ ...base, name: 'n'.repeat(51) }), 400, '51 character name');
      assertStatus(() => store.createBooking({ ...base, name: 7 as unknown as string }), 400, 'non-string name');
      assert.equal(store.listBookings().length, 0);
    });

    it('rejects invalid dates with 400, including 2026-02-30', () => {
      const courtId = firstCourtId(store);
      for (const date of ['2026-02-30', '2026-02-29', '2026-04-31', '2026-13-01', '2026-1-05',
        '2026/12/24', 'tomorrow', '']) {
        assertStatus(
          () => store.createBooking({ courtId, date, start: '09:00', name: 'Alex' }),
          400,
          `date ${JSON.stringify(date)}`,
        );
      }
      assertStatus(
        () => store.createBooking({ courtId, date: undefined as unknown as string, start: '09:00', name: 'Alex' }),
        400,
        'missing date',
      );
      assert.equal(store.listBookings().length, 0);
    });

    it('rejects a start that is not one of the 14 slot starts with 400', () => {
      const courtId = firstCourtId(store);
      for (const start of ['07:00', '22:00', '23:00', '8:00', '08:30', '08:00:00', '24:00', 'noon', '']) {
        assertStatus(
          () => store.createBooking({ courtId, date: DATE, start, name: 'Alex' }),
          400,
          `start ${JSON.stringify(start)}`,
        );
      }
      assertStatus(
        () => store.createBooking({ courtId, date: DATE, start: undefined as unknown as string, name: 'Alex' }),
        400,
        'missing start',
      );
      assert.equal(store.listBookings().length, 0);
    });

    it('accepts every one of the 14 slot starts', () => {
      const courtId = firstCourtId(store);
      for (const start of EXPECTED_STARTS) {
        store.createBooking({ courtId, date: DATE, start, name: 'Alex' });
      }
      assert.ok(store.listSlots(courtId, DATE).every((s) => s.booked));
    });

    it('rejects an unknown court with 404', () => {
      assertStatus(
        () => store.createBooking({ courtId: 999999, date: DATE, start: '09:00', name: 'Alex' }),
        404,
        'unknown court',
      );
      assert.equal(store.listBookings().length, 0);
    });
  });
});

describe('persistence', () => {
  it('bookings and courts survive closing and reopening a file database, without reseeding', () => {
    const dir = mkdtempSync(join(tmpdir(), 'padel-test-'));
    const file = join(dir, 'padel.db');
    try {
      const first = openStore(file);
      let bookingId: number;
      let courtId: number;
      try {
        courtId = firstCourtId(first);
        bookingId = first.createBooking({ courtId, date: DATE, start: '19:00', name: 'Kim' }).id;
      } finally {
        first.close();
      }

      const second = openStore(file);
      try {
        assert.equal(second.listCourts().length, 3, 'courts are not seeded twice');
        const b = second.getBooking(bookingId);
        assert.equal(b.name, 'Kim');
        assert.equal(b.start, '19:00');
        assert.equal(slotAt(second, courtId, DATE, '19:00').booked, true);
        assertStatus(
          () => second.createBooking({ courtId, date: DATE, start: '19:00', name: 'Other' }),
          409,
          'double booking after reopen',
        );
      } finally {
        second.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});