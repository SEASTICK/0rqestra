import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isValidDate, isValidStart, validateName, slotEnd } from '../src/rules.ts';
import { openDb, createStore, SlotTakenError } from '../src/db.ts';

const EXPECTED_STARTS: string[] = Array.from(
  { length: 14 },
  (_, i) => `${String(8 + i).padStart(2, '0')}:00`
);

function newStore() {
  return createStore(openDb(':memory:'));
}

test('isValidDate accepts real YYYY-MM-DD dates', () => {
  assert.equal(isValidDate('2025-06-15'), true);
  assert.equal(isValidDate('2025-01-01'), true);
  assert.equal(isValidDate('2024-02-29'), true);
});

test('isValidDate rejects impossible or badly formatted dates', () => {
  assert.equal(isValidDate('2025-02-30'), false);
  assert.equal(isValidDate('2025-13-01'), false);
  assert.equal(isValidDate('2025-1-5'), false);
  assert.equal(isValidDate(''), false);
  assert.equal(isValidDate('not-a-date'), false);
});

test('isValidDate rejects non-strings', () => {
  assert.equal(isValidDate(20250615), false);
  assert.equal(isValidDate(null), false);
  assert.equal(isValidDate(undefined), false);
  assert.equal(isValidDate({}), false);
});

test('isValidStart accepts exactly the 14 slot starts', () => {
  assert.equal(isValidStart('08:00'), true);
  assert.equal(isValidStart('21:00'), true);
  for (const start of EXPECTED_STARTS) {
    assert.equal(isValidStart(start), true, start);
  }
});

test('isValidStart rejects other times and non-strings', () => {
  assert.equal(isValidStart('07:00'), false);
  assert.equal(isValidStart('22:00'), false);
  assert.equal(isValidStart('08:30'), false);
  assert.equal(isValidStart('8:00'), false);
  assert.equal(isValidStart(8), false);
  assert.equal(isValidStart(null), false);
});

test('validateName rejects missing, empty and whitespace-only names', () => {
  assert.equal(typeof validateName(undefined), 'string');
  assert.equal(typeof validateName(null), 'string');
  assert.equal(typeof validateName(''), 'string');
  assert.equal(typeof validateName('   '), 'string');
  assert.equal(typeof validateName(42), 'string');
});

test('validateName accepts 50 characters and rejects 51', () => {
  assert.equal(validateName('Alice'), null);
  assert.equal(validateName('a'.repeat(50)), null);
  assert.equal(typeof validateName('a'.repeat(51)), 'string');
});

test('slotEnd returns the start plus one hour', () => {
  assert.equal(slotEnd('08:00'), '09:00');
  assert.equal(slotEnd('09:00'), '10:00');
  assert.equal(slotEnd('21:00'), '22:00');
});

test('openDb seeds three courts', () => {
  const store = newStore();
  const courts = store.listCourts();
  assert.equal(courts.length, 3);
  assert.deepEqual(
    courts.map((c) => c.name),
    ['Court 1', 'Court 2', 'Court 3']
  );
  for (const court of courts) {
    assert.equal(typeof court.id, 'number');
  }
});

test('double booking the same slot throws SlotTakenError', () => {
  const store = newStore();
  const courtId = store.listCourts()[0].id;
  const booking = store.createBooking({ courtId, date: '2030-06-15', start: '10:00', name: 'Alice' });
  assert.equal(booking.courtId, courtId);
  assert.equal(booking.date, '2030-06-15');
  assert.equal(booking.start, '10:00');
  assert.equal(booking.end, '11:00');
  assert.equal(booking.name, 'Alice');

  assert.throws(
    () => store.createBooking({ courtId, date: '2030-06-15', start: '10:00', name: 'Bob' }),
    SlotTakenError
  );
});

test('the same start on another court or date is not a double booking', () => {
  const store = newStore();
  const [c1, c2] = store.listCourts();
  store.createBooking({ courtId: c1.id, date: '2030-06-15', start: '10:00', name: 'Alice' });
  store.createBooking({ courtId: c2.id, date: '2030-06-15', start: '10:00', name: 'Bob' });
  store.createBooking({ courtId: c1.id, date: '2030-06-16', start: '10:00', name: 'Carol' });
  assert.equal(store.listBookings().length, 3);
});

test('deleting a booking frees the slot and allows rebooking', () => {
  const store = newStore();
  const courtId = store.listCourts()[0].id;
  const booking = store.createBooking({ courtId, date: '2030-06-15', start: '12:00', name: 'Alice' });

  assert.equal(store.deleteBooking(booking.id), true);
  assert.equal(store.getBooking(booking.id), null);
  assert.equal(store.deleteBooking(booking.id), false);

  const slot = store.getSlots(courtId, '2030-06-15').find((s) => s.start === '12:00');
  assert.ok(slot);
  assert.equal(slot.booked, false);
  assert.equal(slot.bookingId, null);

  const again = store.createBooking({ courtId, date: '2030-06-15', start: '12:00', name: 'Bob' });
  assert.equal(again.name, 'Bob');
});

test('getSlots returns the 14 slots in time order with booking state', () => {
  const store = newStore();
  const courtId = store.listCourts()[0].id;
  const booking = store.createBooking({ courtId, date: '2030-06-15', start: '09:00', name: 'Alice' });

  const slots = store.getSlots(courtId, '2030-06-15');
  assert.equal(slots.length, 14);
  assert.deepEqual(slots.map((s) => s.start), EXPECTED_STARTS);
  assert.deepEqual(slots.map((s) => s.end), EXPECTED_STARTS.map((s) => slotEnd(s)));

  for (const slot of slots) {
    assert.equal(slot.courtId, courtId);
    assert.equal(slot.date, '2030-06-15');
    if (slot.start === '09:00') {
      assert.equal(slot.booked, true);
      assert.equal(slot.bookingId, booking.id);
    } else {
      assert.equal(slot.booked, false);
      assert.equal(slot.bookingId, null);
    }
  }
});