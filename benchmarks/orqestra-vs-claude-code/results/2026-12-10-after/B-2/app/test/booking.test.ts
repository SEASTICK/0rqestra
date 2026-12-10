import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test, type TestContext } from 'node:test';
import { createApp } from '../src/app.ts';
import { openDatabase } from '../src/db.ts';

const date = '2030-06-15';

async function startApp(t: TestContext) {
  // A fresh in-memory database for every test.
  const db = openDatabase(':memory:');
  const server = createApp(db).listen(0, '127.0.0.1');

  t.after(async () => {
    try {
      if (server.listening) {
        await new Promise<void>((resolve, reject) => {
          server.close((error) => {
            if (error) reject(error);
            else resolve();
          });
        });
      }
    } finally {
      db.close();
    }
  });

  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const port = address.port;

  const request = (path: string, init?: RequestInit) =>
    fetch(`http://127.0.0.1:${port}${path}`, init);

  const post = (path: string, body: object) =>
    request(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

  const courtResponse = await post('/api/courts', { name: 'Test Court' });
  assert.equal(courtResponse.status, 201);
  const court = (await courtResponse.json()) as { id: number };
  assert.equal(typeof court.id, 'number');

  return { db, request, post, courtId: court.id };
}

async function assertError(response: Response, status: number, label?: string) {
  assert.equal(response.status, status, label);
  const body = (await response.json()) as { error?: unknown };
  assert.equal(typeof body.error, 'string', label);
}

function hour(value: number) {
  return `${String(value).padStart(2, '0')}:00`;
}

test('a valid booking is created and can be read back', async (t) => {
  const { request, post, courtId } = await startApp(t);

  const created = await post('/api/bookings', { courtId, date, start: '10:00', name: 'Alex' });
  assert.equal(created.status, 201);
  const booking = (await created.json()) as { id: number };
  assert.equal(typeof booking.id, 'number');
  assert.deepEqual(booking, {
    id: booking.id,
    courtId,
    date,
    start: '10:00',
    end: '11:00',
    name: 'Alex',
  });

  const fetched = await request(`/api/bookings/${booking.id}`);
  assert.equal(fetched.status, 200);
  assert.deepEqual(await fetched.json(), booking);

  const list = await request('/api/bookings');
  assert.equal(list.status, 200);
  assert.deepEqual(await list.json(), [booking]);
});

test('booking an already booked slot is rejected with 409', async (t) => {
  const { request, post, courtId } = await startApp(t);
  const slot = { courtId, date, start: '12:00' };

  const first = await post('/api/bookings', { ...slot, name: 'Alex' });
  assert.equal(first.status, 201);
  const booking = await first.json();

  await assertError(await post('/api/bookings', { ...slot, name: 'Sam' }), 409);

  // Same time on another date and another slot on the same date are still free.
  const otherDate = await post('/api/bookings', { ...slot, date: '2030-06-16', name: 'Sam' });
  assert.equal(otherDate.status, 201);
  const otherStart = await post('/api/bookings', { ...slot, start: '13:00', name: 'Sam' });
  assert.equal(otherStart.status, 201);

  const list = await request('/api/bookings');
  assert.equal(list.status, 200);
  const all = (await list.json()) as { name: string; date: string; start: string }[];
  assert.equal(all.length, 3);
  assert.deepEqual(
    all.find((b) => b.date === date && b.start === '12:00'),
    booking,
  );
});

test('the database itself rejects a duplicate slot (unique constraint)', async (t) => {
  const { db, courtId } = await startApp(t);
  const insert = db.prepare('INSERT INTO bookings (court_id, date, start, name) VALUES (?, ?, ?, ?)');

  insert.run(courtId, date, '09:00', 'Alex');
  assert.throws(() => insert.run(courtId, date, '09:00', 'Sam'), /UNIQUE constraint failed/i);
});

test('concurrent requests for the same slot create one booking and return one conflict', async (t) => {
  const { request, post, courtId } = await startApp(t);
  const slot = { courtId, date, start: '08:00' };

  const responses = await Promise.all([
    post('/api/bookings', { ...slot, name: 'Alex' }),
    post('/api/bookings', { ...slot, name: 'Sam' }),
  ]);

  assert.deepEqual(responses.map((response) => response.status).sort(), [201, 409]);
  const [first, second] = responses;
  const winner = first.status === 201 ? first : second;
  const conflict = first.status === 409 ? first : second;
  const booking = (await winner.json()) as { id: number };

  assert.equal(typeof booking.id, 'number');
  assert.deepEqual(booking, {
    id: booking.id,
    ...slot,
    end: '09:00',
    name: winner === first ? 'Alex' : 'Sam',
  });
  await assertError(conflict, 409);

  const list = await request('/api/bookings');
  assert.equal(list.status, 200);
  assert.deepEqual(await list.json(), [booking]);
});

test('the slot list shows a booking, clears it on cancellation, and allows rebooking', async (t) => {
  const { request, post, courtId } = await startApp(t);
  const slotsPath = `/api/slots?courtId=${courtId}&date=${date}`;
  const expectedSlots = Array.from({ length: 14 }, (_, index) => ({
    courtId,
    date,
    start: hour(index + 8),
    end: hour(index + 9),
    booked: false,
    bookingId: null,
  }));

  const emptySlots = await request(slotsPath);
  assert.equal(emptySlots.status, 200);
  assert.deepEqual(await emptySlots.json(), expectedSlots);

  const slot = { courtId, date, start: '21:00' };
  const created = await post('/api/bookings', { ...slot, name: 'Alex' });
  assert.equal(created.status, 201);
  const booking = (await created.json()) as { id: number };
  assert.equal(typeof booking.id, 'number');

  const bookedSlots = await request(slotsPath);
  assert.equal(bookedSlots.status, 200);
  assert.deepEqual(await bookedSlots.json(), [
    ...expectedSlots.slice(0, -1),
    { ...slot, end: '22:00', booked: true, bookingId: booking.id },
  ]);

  const bookingPath = `/api/bookings/${booking.id}`;
  const cancelled = await request(bookingPath, { method: 'DELETE' });
  assert.equal(cancelled.status, 204);
  assert.equal(await cancelled.text(), '');
  await assertError(await request(bookingPath), 404);
  await assertError(await request(bookingPath, { method: 'DELETE' }), 404);

  const freedSlots = await request(slotsPath);
  assert.equal(freedSlots.status, 200);
  assert.deepEqual(await freedSlots.json(), expectedSlots);

  const rebooked = await post('/api/bookings', { ...slot, name: 'Sam' });
  assert.equal(rebooked.status, 201);
  const replacement = (await rebooked.json()) as { id: number };
  assert.equal(typeof replacement.id, 'number');
  assert.deepEqual(replacement, {
    id: replacement.id,
    ...slot,
    end: '22:00',
    name: 'Sam',
  });
});

test('invalid input returns 400 and a missing court returns 404', async (t) => {
  const { request, post, courtId } = await startApp(t);
  const slot = { courtId, date, start: '08:00' };
  const valid = { ...slot, name: 'Alex' };
  const invalidBookings = [
    { label: 'missing name', body: slot },
    { label: 'empty name', body: { ...valid, name: '' } },
    { label: 'name over 50 characters', body: { ...valid, name: 'a'.repeat(51) } },
    { label: 'missing date', body: { courtId, start: '08:00', name: 'Alex' } },
    { label: 'invalid date format', body: { ...valid, date: '2030-6-15' } },
    { label: 'invalid calendar date', body: { ...valid, date: '2030-02-30' } },
    { label: 'missing start', body: { courtId, date, name: 'Alex' } },
    { label: 'start before opening', body: { ...valid, start: '07:00' } },
    { label: 'start at closing', body: { ...valid, start: '22:00' } },
    { label: 'start between slots', body: { ...valid, start: '08:30' } },
  ];

  for (const { label, body } of invalidBookings) {
    await assertError(await post('/api/bookings', body), 400, label);
  }

  await assertError(await request(`/api/slots?date=${date}`), 400, 'missing court ID');
  await assertError(
    await request(`/api/slots?courtId=${courtId}&date=2030-02-30`),
    400,
    'invalid slot-list date',
  );

  await assertError(await post('/api/courts', {}), 400, 'court without name');
  await assertError(await post('/api/courts', { name: '' }), 400, 'court with empty name');
  await assertError(
    await post('/api/courts', { name: 'c'.repeat(51) }),
    400,
    'court name over 50 characters',
  );

  const courtsResponse = await request('/api/courts');
  assert.equal(courtsResponse.status, 200);
  const courts = (await courtsResponse.json()) as { id: number }[];
  const missingCourtId = Math.max(courtId, ...courts.map((court) => court.id)) + 1;

  await assertError(await post('/api/bookings', { ...valid, courtId: missingCourtId }), 404);
  await assertError(await request(`/api/slots?courtId=${missingCourtId}&date=${date}`), 404);

  const list = await request('/api/bookings');
  assert.equal(list.status, 200);
  assert.deepEqual(await list.json(), []);
});