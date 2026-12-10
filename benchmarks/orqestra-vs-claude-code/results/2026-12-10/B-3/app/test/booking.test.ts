import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  openDb,
  listCourts,
  createCourt,
  listSlots,
  createBooking,
  listBookings,
  getBooking,
  deleteBooking,
} from '../src/db.ts';
import type { Result, BookingInput } from '../src/db.ts';
import { SLOT_STARTS, slotEnd, isValidDate, isValidStart } from '../src/validation.ts';

function expectOk<T>(r: Result<T>): T {
  if (!r.ok) {
    assert.fail(`expected ok result, got ${r.status}: ${r.error}`);
  }
  return r.value;
}

function expectErr<T>(r: Result<T>, status: 400 | 404 | 409): void {
  if (r.ok) {
    assert.fail(`expected error ${status}, got ok result`);
  }
  assert.equal(r.status, status);
  assert.equal(typeof r.error, 'string');
  assert.ok(r.error.length > 0);
}

const DATE = '2025-06-15';

describe('validation helpers', () => {
  test('SLOT_STARTS has the 14 starts 08:00 to 21:00 in order', () => {
    assert.equal(SLOT_STARTS.length, 14);
    assert.equal(SLOT_STARTS[0], '08:00');
    assert.equal(SLOT_STARTS[13], '21:00');
    const expected = Array.from({ length: 14 }, (_, i) => `${String(8 + i).padStart(2, '0')}:00`);
    assert.deepEqual(SLOT_STARTS, expected);
  });

  test('slotEnd returns the next full hour', () => {
    assert.equal(slotEnd('08:00'), '09:00');
    assert.equal(slotEnd('09:00'), '10:00');
    assert.equal(slotEnd('21:00'), '22:00');
  });

  test('isValidDate accepts real YYYY-MM-DD dates', () => {
    assert.equal(isValidDate('2025-01-01'), true);
    assert.equal(isValidDate('2025-12-31'), true);
    assert.equal(isValidDate('2024-02-29'), true);
  });

  test('isValidDate rejects malformed and impossible dates', () => {
    assert.equal(isValidDate('2025-13-01'), false);
    assert.equal(isValidDate('2025-02-30'), false);
    assert.equal(isValidDate('2025-02-29'), false);
    assert.equal(isValidDate('2025-00-10'), false);
    assert.equal(isValidDate('2025-01-00'), false);
    assert.equal(isValidDate('25-01-01'), false);
    assert.equal(isValidDate('2025-1-01'), false);
    assert.equal(isValidDate('2025/01/01'), false);
    assert.equal(isValidDate(' 2025-01-01'), false);
    assert.equal(isValidDate(''), false);
    assert.equal(isValidDate(20250101), false);
    assert.equal(isValidDate(undefined), false);
    assert.equal(isValidDate(null), false);
  });

  test('isValidStart accepts only the 14 slot starts', () => {
    for (const s of SLOT_STARTS) assert.equal(isValidStart(s), true);
    for (const s of ['07:00', '22:00', '8:00', '08:30', '', '08:00 ', 8]) {
      assert.equal(isValidStart(s), false, `expected ${String(s)} to be invalid`);
    }
  });
});

describe('database layer', () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = openDb(':memory:');
  });

  afterEach(() => {
    db.close();
  });

  function courtIds(): number[] {
    return listCourts(db).map((c) => c.id);
  }

  function input(overrides: Partial<BookingInput> = {}): BookingInput {
    return { courtId: courtIds()[0], date: DATE, start: '10:00', name: 'Alice', ...overrides };
  }

  test('a new database is seeded with three courts', () => {
    const courts = listCourts(db);
    assert.equal(courts.length, 3);
    assert.deepEqual(courts.map((c) => c.name), ['Court 1', 'Court 2', 'Court 3']);
    for (const c of courts) assert.equal(typeof c.id, 'number');
  });

  test('createCourt stores a trimmed name and rejects invalid names', () => {
    const court = expectOk(createCourt(db, '  Center Court  '));
    assert.equal(typeof court.id, 'number');
    assert.equal(court.name, 'Center Court');
    assert.equal(listCourts(db).length, 4);

    expectErr(createCourt(db, undefined), 400);
    expectErr(createCourt(db, ''), 400);
    expectErr(createCourt(db, '   '), 400);
    expectErr(createCourt(db, 'x'.repeat(51)), 400);
    expectOk(createCourt(db, 'x'.repeat(50)));
  });

  test('createBooking returns the full booking shape', () => {
    const courtId = courtIds()[0];
    const b = expectOk(createBooking(db, input({ courtId, start: '10:00', name: '  Alice  ' })));
    assert.equal(typeof b.id, 'number');
    assert.deepEqual(b, { id: b.id, courtId, date: DATE, start: '10:00', end: '11:00', name: 'Alice' });
    assert.deepEqual(getBooking(db, b.id), b);
  });

  test('double booking returns 409 and only one booking exists', () => {
    const first = expectOk(createBooking(db, input({ name: 'Alice' })));
    expectErr(createBooking(db, input({ name: 'Bob' })), 409);
    const all = listBookings(db);
    assert.equal(all.length, 1);
    assert.equal(all[0].id, first.id);
    assert.equal(all[0].name, 'Alice');
  });

  test('the same slot on another court or another date is allowed', () => {
    const [c1, c2] = courtIds();
    expectOk(createBooking(db, input({ courtId: c1 })));
    expectOk(createBooking(db, input({ courtId: c2 })));
    expectOk(createBooking(db, input({ courtId: c1, date: '2025-06-16' })));
    expectOk(createBooking(db, input({ courtId: c1, start: '11:00' })));
    assert.equal(listBookings(db).length, 4);
  });

  test('cancelling deletes the booking and frees the slot', () => {
    const b = expectOk(createBooking(db, input()));
    assert.equal(deleteBooking(db, b.id), true);
    assert.equal(getBooking(db, b.id), null);
    assert.equal(listBookings(db).length, 0);

    const slots = expectOk(listSlots(db, b.courtId, DATE));
    const slot = slots.find((s) => s.start === '10:00');
    assert.ok(slot);
    assert.equal(slot.booked, false);
    assert.equal(slot.bookingId, null);

    const again = expectOk(createBooking(db, input({ name: 'Bob' })));
    assert.equal(again.name, 'Bob');
    assert.equal(deleteBooking(db, b.id), false);
  });

  test('deleteBooking of an unknown id returns false', () => {
    assert.equal(deleteBooking(db, 999), false);
    assert.equal(getBooking(db, 999), null);
  });

  test('invalid names give 400', () => {
    expectErr(createBooking(db, input({ name: undefined })), 400);
    expectErr(createBooking(db, input({ name: '' })), 400);
    expectErr(createBooking(db, input({ name: '   ' })), 400);
    expectErr(createBooking(db, input({ name: 42 })), 400);
    expectErr(createBooking(db, input({ name: 'n'.repeat(51) })), 400);
    assert.equal(listBookings(db).length, 0);
  });

  test('a 50-character name is accepted and names are stored trimmed', () => {
    const name50 = 'n'.repeat(50);
    const b = expectOk(createBooking(db, input({ name: name50 })));
    assert.equal(b.name, name50);
    const padded = expectOk(createBooking(db, input({ start: '11:00', name: `   ${name50}   ` })));
    assert.equal(padded.name, name50);
    assert.equal(getBooking(db, padded.id)?.name, name50);
  });

  test('invalid dates give 400', () => {
    for (const date of ['2025-13-01', '2025-02-30', '25-01-01', '', undefined, 20250101]) {
      expectErr(createBooking(db, input({ date })), 400);
    }
  });

  test('invalid starts give 400', () => {
    for (const start of ['07:00', '22:00', '8:00', '08:30', '', undefined]) {
      expectErr(createBooking(db, input({ start })), 400);
    }
  });

  test('invalid or missing courtId gives 400', () => {
    for (const courtId of [undefined, null, 'abc', 0, -1, 1.5]) {
      expectErr(createBooking(db, input({ courtId })), 400);
    }
  });

  test('an unknown court gives 404', () => {
    expectErr(createBooking(db, input({ courtId: 999 })), 404);
    expectErr(listSlots(db, 999, DATE), 404);
  });

  test('error order: 400 before 404 before 409', () => {
    // invalid input on an unknown court is 400
    expectErr(createBooking(db, input({ courtId: 999, name: '' })), 400);
    expectErr(createBooking(db, input({ courtId: 999, date: '2025-02-30' })), 400);
    // invalid input on a taken slot is 400, not 409
    expectOk(createBooking(db, input()));
    expectErr(createBooking(db, input({ name: '   ' })), 400);
    // valid input on a taken slot is 409
    expectErr(createBooking(db, input({ name: 'Bob' })), 409);
  });

  test('listSlots returns 14 slots 08:00-21:00 in order with booked and bookingId', () => {
    const courtId = courtIds()[0];
    const b = expectOk(createBooking(db, input({ courtId, start: '09:00' })));
    const slots = expectOk(listSlots(db, courtId, DATE));
    assert.equal(slots.length, 14);
    assert.deepEqual(slots.map((s) => s.start), SLOT_STARTS);
    for (const s of slots) {
      assert.equal(s.courtId, courtId);
      assert.equal(s.date, DATE);
      assert.equal(s.end, slotEnd(s.start));
      if (s.start === '09:00') {
        assert.equal(s.booked, true);
        assert.equal(s.bookingId, b.id);
      } else {
        assert.equal(s.booked, false);
        assert.equal(s.bookingId, null);
      }
    }
    assert.deepEqual(slots[0], {
      courtId,
      date: DATE,
      start: '08:00',
      end: '09:00',
      booked: false,
      bookingId: null,
    });
  });

  test('listSlots does not show bookings of other courts or dates', () => {
    const [c1, c2] = courtIds();
    expectOk(createBooking(db, input({ courtId: c2, start: '12:00' })));
    expectOk(createBooking(db, input({ courtId: c1, date: '2025-06-16', start: '12:00' })));
    const slots = expectOk(listSlots(db, c1, DATE));
    assert.ok(slots.every((s) => !s.booked && s.bookingId === null));
  });

  test('listSlots validates its input', () => {
    const courtId = courtIds()[0];
    expectErr(listSlots(db, undefined, DATE), 400);
    expectErr(listSlots(db, 'abc', DATE), 400);
    expectErr(listSlots(db, courtId, '2025-13-01'), 400);
    expectErr(listSlots(db, courtId, undefined), 400);
    // courtId as a decimal string (as from a query string) is accepted
    assert.equal(expectOk(listSlots(db, String(courtId), DATE)).length, 14);
  });
});

describe('persistence', () => {
  test('a booking survives closing and reopening the database file', () => {
    const file = join(tmpdir(), `padel-test-${randomUUID()}.db`);
    let first: DatabaseSync | null = null;
    let second: DatabaseSync | null = null;
    try {
      first = openDb(file);
      const courtId = listCourts(first)[0].id;
      const b = expectOk(
        createBooking(first, { courtId, date: DATE, start: '18:00', name: 'Persisted' }),
      );
      first.close();
      first = null;

      second = openDb(file);
      assert.equal(listCourts(second).length, 3, 'reopening must not seed courts again');
      assert.deepEqual(getBooking(second, b.id), b);
      assert.equal(listBookings(second).length, 1);
      const slot = expectOk(listSlots(second, courtId, DATE)).find((s) => s.start === '18:00');
      assert.ok(slot);
      assert.equal(slot.booked, true);
      assert.equal(slot.bookingId, b.id);
    } finally {
      first?.close();
      second?.close();
      for (const f of [file, `${file}-journal`, `${file}-wal`, `${file}-shm`]) {
        rmSync(f, { force: true });
      }
    }
  });
});