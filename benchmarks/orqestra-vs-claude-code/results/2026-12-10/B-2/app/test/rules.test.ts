import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openDb, SlotTakenError } from '../src/db.ts';
import {
  isValidDate,
  isValidStart,
  parseId,
  SLOT_STARTS,
  slotEnd,
  validateName,
} from '../src/rules.ts';

const expectedStarts = [
  '08:00', '09:00', '10:00', '11:00', '12:00', '13:00', '14:00',
  '15:00', '16:00', '17:00', '18:00', '19:00', '20:00', '21:00',
];

const bookingInput = {
  courtId: 1,
  date: '2026-12-10',
  start: '08:00',
  name: 'Alex',
};

test('slot starts list every bookable hour in order', () => {
  assert.deepEqual(SLOT_STARTS, expectedStarts);
  for (const start of expectedStarts) {
    assert.equal(isValidStart(start), true);
  }
  for (const start of ['07:00', '22:00', '08:30', undefined]) {
    assert.equal(isValidStart(start), false);
  }
});

test('slotEnd advances one hour and preserves the time format', () => {
  assert.equal(slotEnd('08:00'), '09:00');
  assert.equal(slotEnd('09:00'), '10:00');
  assert.equal(slotEnd('21:00'), '22:00');
});

test('isValidDate requires a real calendar date in YYYY-MM-DD format', () => {
  assert.equal(isValidDate('2026-12-10'), true);
  assert.equal(isValidDate('2028-02-29'), true);
  for (const date of [
    '2026-02-30', '2026-13-01', '2026-1-5', '2026-02-29', '',
    undefined, null, 20261210, new Date('2026-12-10'),
  ]) {
    assert.equal(isValidDate(date), false, String(date));
  }
});

test('validateName requires a nonblank string of at most 50 trimmed characters', () => {
  for (const name of [undefined, '', '   ', 'x'.repeat(51)]) {
    assert.equal(typeof validateName(name), 'string', String(name));
  }
  assert.equal(validateName('x'.repeat(50)), null);
  assert.equal(validateName(`  ${'x'.repeat(50)}  `), null);
});

test('parseId accepts positive integer numbers and digit strings', () => {
  assert.equal(parseId(1), 1);
  assert.equal(parseId('42'), 42);
  for (const id of [
    undefined, null, true, '', ' 1', '1\n', '1.0', '1e2',
    0, '0', -1, '-1', 1.5, NaN, Infinity,
  ]) {
    assert.equal(parseId(id), null, String(id));
  }
});

test('a new store seeds three courts', (t) => {
  const store = openDb(':memory:');
  t.after(() => store.close());

  assert.deepEqual(store.listCourts().map(({ id, name }) => ({ id, name })), [
    { id: 1, name: 'Court 1' },
    { id: 2, name: 'Court 2' },
    { id: 3, name: 'Court 3' },
  ]);
});

test('the store allows one booking per court, date, and start', (t) => {
  const store = openDb(':memory:');
  t.after(() => store.close());

  store.createBooking(bookingInput);
  assert.throws(
    () => store.createBooking({ ...bookingInput, name: 'Sam' }),
    SlotTakenError,
  );

  const otherCourt = store.createBooking({ ...bookingInput, courtId: 2 });
  assert.equal(otherCourt.courtId, 2);
  assert.equal(otherCourt.start, bookingInput.start);
  const otherDate = store.createBooking({ ...bookingInput, date: '2026-12-11' });
  assert.equal(otherDate.date, '2026-12-11');
  assert.equal(otherDate.start, bookingInput.start);
  assert.equal(store.listBookings().length, 3);
});

test('the store lists every slot and frees a cancelled slot', (t) => {
  const store = openDb(':memory:');
  t.after(() => store.close());

  const { courtId, date, start } = bookingInput;
  const booking = store.createBooking(bookingInput);
  const slots = store.listSlots(courtId, date);

  assert.deepEqual(slots.map((slot) => slot.start), expectedStarts);
  for (const slot of slots) {
    const isBooked = slot.start === start;
    assert.equal(slot.booked, isBooked, slot.start);
    assert.equal(slot.bookingId, isBooked ? booking.id : null, slot.start);
  }

  assert.equal(store.deleteBooking(999), false);
  assert.equal(store.deleteBooking(booking.id), true);
  assert.equal(store.deleteBooking(booking.id), false);
  assert.deepEqual(store.listSlots(courtId, date).find((slot) => slot.start === start), {
    courtId, date, start, end: '09:00', booked: false, bookingId: null,
  });
  assert.equal(store.createBooking(bookingInput).start, start);
});