import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  Store, ValidationError, NotFoundError, ConflictError, SLOT_STARTS, isValidDate,
} from '../src/store.ts';

describe('booking rules (store)', () => {
  let store: Store;
  let courtId: number;

  beforeEach(() => {
    store = new Store(':memory:');
    store.seedCourts();
    courtId = store.listCourts()[0].id;
  });
  afterEach(() => store.close());

  test('seeds three courts once', () => {
    store.seedCourts();
    assert.deepEqual(store.listCourts().map((c) => c.name), ['Court 1', 'Court 2', 'Court 3']);
  });

  test('there are 14 slots from 08:00 to 21:00', () => {
    assert.equal(SLOT_STARTS.length, 14);
    const slots = store.getSlots(courtId, '2026-12-10');
    assert.equal(slots.length, 14);
    assert.equal(slots[0].start, '08:00');
    assert.equal(slots[0].end, '09:00');
    assert.equal(slots[13].start, '21:00');
    assert.equal(slots[13].end, '22:00');
    assert.ok(slots.every((s) => !s.booked && s.bookingId === null));
  });

  test('booking a slot marks it as booked', () => {
    const b = store.createBooking({ courtId, date: '2026-12-10', start: '10:00', name: ' Alex ' });
    assert.equal(b.name, 'Alex');
    assert.equal(b.end, '11:00');
    const slot = store.getSlots(courtId, '2026-12-10').find((s) => s.start === '10:00')!;
    assert.equal(slot.booked, true);
    assert.equal(slot.bookingId, b.id);
    assert.deepEqual(store.getBooking(b.id), b);
  });

  test('double booking the same slot is rejected', () => {
    store.createBooking({ courtId, date: '2026-12-10', start: '10:00', name: 'Alex' });
    assert.throws(
      () => store.createBooking({ courtId, date: '2026-12-10', start: '10:00', name: 'Sam' }),
      ConflictError,
    );
    assert.equal(store.listBookings().length, 1);
  });

  test('same time on another court or date is allowed', () => {
    const other = store.listCourts()[1].id;
    store.createBooking({ courtId, date: '2026-12-10', start: '10:00', name: 'A' });
    store.createBooking({ courtId: other, date: '2026-12-10', start: '10:00', name: 'B' });
    store.createBooking({ courtId, date: '2026-12-11', start: '10:00', name: 'C' });
    assert.equal(store.listBookings().length, 3);
  });

  test('the database itself enforces uniqueness', () => {
    const insert = store.db.prepare(
      'INSERT INTO bookings (court_id, date, start, name) VALUES (?, ?, ?, ?)',
    );
    insert.run(courtId, '2026-12-10', '12:00', 'A');
    assert.throws(() => insert.run(courtId, '2026-12-10', '12:00', 'B'), /UNIQUE/);
  });

  test('cancelling deletes the booking and frees the slot', () => {
    const b = store.createBooking({ courtId, date: '2026-12-10', start: '09:00', name: 'Alex' });
    assert.equal(store.deleteBooking(b.id), true);
    assert.equal(store.getBooking(b.id), undefined);
    assert.equal(store.deleteBooking(b.id), false);
    const slot = store.getSlots(courtId, '2026-12-10').find((s) => s.start === '09:00')!;
    assert.equal(slot.booked, false);
    // the slot can be booked again
    store.createBooking({ courtId, date: '2026-12-10', start: '09:00', name: 'Sam' });
  });

  test('validation of name', () => {
    const base = { courtId, date: '2026-12-10', start: '08:00' };
    assert.throws(() => store.createBooking({ ...base, name: undefined }), ValidationError);
    assert.throws(() => store.createBooking({ ...base, name: '' }), ValidationError);
    assert.throws(() => store.createBooking({ ...base, name: '   ' }), ValidationError);
    assert.throws(() => store.createBooking({ ...base, name: 'x'.repeat(51) }), ValidationError);
    assert.ok(store.createBooking({ ...base, name: 'x'.repeat(50) }));
  });

  test('validation of date and start', () => {
    const base = { courtId, name: 'Alex' };
    for (const date of ['2026-02-30', '2026-13-01', '10-12-2026', '2026-1-1', '', 20261210]) {
      assert.throws(() => store.createBooking({ ...base, date, start: '10:00' }), ValidationError, String(date));
    }
    for (const start of ['07:00', '22:00', '10:30', '9:00', '', null]) {
      assert.throws(() => store.createBooking({ ...base, date: '2026-12-10', start }), ValidationError, String(start));
    }
    assert.equal(isValidDate('2028-02-29'), true);
    assert.equal(isValidDate('2027-02-29'), false);
  });

  test('unknown court gives NotFoundError; bad courtId gives ValidationError', () => {
    assert.throws(
      () => store.createBooking({ courtId: 999, date: '2026-12-10', start: '10:00', name: 'A' }),
      NotFoundError,
    );
    assert.throws(
      () => store.createBooking({ courtId: 'abc', date: '2026-12-10', start: '10:00', name: 'A' }),
      ValidationError,
    );
    assert.throws(() => store.getSlots(999, '2026-12-10'), NotFoundError);
  });

  test('court name validation', () => {
    assert.throws(() => store.createCourt(''), ValidationError);
    assert.throws(() => store.createCourt('x'.repeat(51)), ValidationError);
    assert.equal(store.createCourt('Court 4').name, 'Court 4');
  });
});

test('bookings survive reopening the database file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'padel-'));
  const path = join(dir, 'nested', 'padel.db');
  try {
    const s1 = new Store(path);
    s1.seedCourts();
    const id = s1.listCourts()[0].id;
    const b = s1.createBooking({ courtId: id, date: '2026-12-10', start: '15:00', name: 'Alex' });
    s1.close();
    const s2 = new Store(path);
    s2.seedCourts();
    assert.equal(s2.listCourts().length, 3);
    assert.deepEqual(s2.getBooking(b.id), b);
    s2.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
