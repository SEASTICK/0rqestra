import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { createApp } from '../src/app.ts';
import { openDb } from '../src/db.ts';

const bookingInput = {
  courtId: 1,
  date: '2026-12-10',
  start: '08:00',
  name: 'Alex',
};

const slotsPath = '/api/slots?courtId=1&date=2026-12-10';

async function startApi(t: TestContext) {
  const store = openDb(':memory:');
  let server: ReturnType<ReturnType<typeof createApp>['listen']> | undefined;
  t.after(async () => {
    try {
      const runningServer = server;
      if (runningServer?.listening) {
        await new Promise<void>((resolve, reject) => {
          runningServer.close((error) => {
            if (error) {
              reject(error);
            } else {
              resolve();
            }
          });
        });
      }
    } finally {
      store.close();
    }
  });

  server = createApp(store).listen(0);
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  return (path: string, init?: RequestInit) => fetch(`${baseUrl}${path}`, init);
}

function postJson(body: object): RequestInit {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  };
}

async function assertJsonError(response: Response, status: number) {
  assert.equal(response.status, status);
  assert.match(response.headers.get('content-type') ?? '', /^application\/json\b/i);
  const body: unknown = await response.json();
  assert.ok(body && typeof body === 'object' && 'error' in body);
  assert.equal(typeof body.error, 'string');
  assert.deepEqual(Object.keys(body), ['error']);
}

async function readCreatedBooking(response: Response) {
  assert.equal(response.status, 201);
  const body: unknown = await response.json();
  assert.ok(body && typeof body === 'object' && 'id' in body);
  const { id } = body;
  assert.ok(typeof id === 'number' && Number.isInteger(id) && id > 0);
  const expected = { id, ...bookingInput, end: '09:00' };
  assert.deepEqual(body, expected);
  return expected;
}

test('GET /api/courts returns the three seeded courts', async (t) => {
  const request = await startApi(t);
  const response = await request('/api/courts');

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), [
    { id: 1, name: 'Court 1' },
    { id: 2, name: 'Court 2' },
    { id: 3, name: 'Court 3' },
  ]);
});

test('POST /api/courts creates a court', async (t) => {
  const request = await startApi(t);
  const response = await request('/api/courts', postJson({ name: 'Court 4' }));

  assert.equal(response.status, 201);
  const court: unknown = await response.json();
  assert.ok(court && typeof court === 'object' && 'id' in court);
  assert.ok(typeof court.id === 'number' && Number.isInteger(court.id) && court.id > 0);
  assert.deepEqual(court, { id: court.id, name: 'Court 4' });
});

test('POST /api/courts rejects missing, empty, and overlong names', async (t) => {
  const request = await startApi(t);
  for (const body of [{}, { name: '' }, { name: 'x'.repeat(51) }]) {
    await assertJsonError(await request('/api/courts', postJson(body)), 400);
  }
});

test('GET /api/slots returns fourteen ordered one-hour slots', async (t) => {
  const request = await startApi(t);
  const response = await request(slotsPath);

  assert.equal(response.status, 200);
  const expected = Array.from({ length: 14 }, (_, index) => {
    const hour = index + 8;
    return {
      courtId: 1,
      date: bookingInput.date,
      start: `${String(hour).padStart(2, '0')}:00`,
      end: `${String(hour + 1).padStart(2, '0')}:00`,
      booked: false,
      bookingId: null,
    };
  });
  assert.deepEqual(await response.json(), expected);
});

test('GET /api/slots validates the query and checks the court exists', async (t) => {
  const request = await startApi(t);

  await assertJsonError(await request('/api/slots?courtId=1&date=2026-02-30'), 400);
  await assertJsonError(await request('/api/slots?date=2026-12-10'), 400);
  await assertJsonError(await request('/api/slots?courtId=999&date=2026-12-10'), 404);
});

test('POST /api/bookings returns the created booking with its end time', async (t) => {
  const request = await startApi(t);
  await readCreatedBooking(await request('/api/bookings', postJson(bookingInput)));
});

test('POST /api/bookings rejects invalid booking fields', async (t) => {
  const request = await startApi(t);
  const cases = [
    { field: 'courtId', value: undefined },
    { field: 'courtId', value: 0 },
    { field: 'date', value: undefined },
    { field: 'date', value: '2026-02-30' },
    { field: 'start', value: undefined },
    { field: 'start', value: '08:30' },
    { field: 'name', value: undefined },
    { field: 'name', value: '' },
    { field: 'name', value: '   ' },
    { field: 'name', value: 'x'.repeat(51) },
  ];

  for (const { field, value } of cases) {
    await t.test(`${field} rejects ${JSON.stringify(value)}`, async () => {
      const response = await request('/api/bookings', postJson({
        ...bookingInput,
        [field]: value,
      }));
      await assertJsonError(response, 400);
    });
  }
});

test('POST /api/bookings returns 404 for an unknown court', async (t) => {
  const request = await startApi(t);
  const response = await request('/api/bookings', postJson({
    ...bookingInput,
    courtId: 999,
  }));

  await assertJsonError(response, 404);
});

test('POST /api/bookings returns 409 when the slot is already booked', async (t) => {
  const request = await startApi(t);

  await readCreatedBooking(await request('/api/bookings', postJson(bookingInput)));
  await assertJsonError(await request('/api/bookings', postJson(bookingInput)), 409);
});

test('concurrent POSTs for the same slot yield one creation and one conflict', async (t) => {
  const request = await startApi(t);
  const responses = await Promise.all([
    request('/api/bookings', postJson(bookingInput)),
    request('/api/bookings', postJson(bookingInput)),
  ]);

  const [created, conflict] = responses.sort((a, b) => a.status - b.status);
  assert.ok(created && conflict);
  const booking = await readCreatedBooking(created);
  await assertJsonError(conflict, 409);

  const list = await request('/api/bookings');
  assert.equal(list.status, 200);
  assert.deepEqual(await list.json(), [booking]);
});

test('GET /api/bookings lists bookings and GET by ID looks up a booking', async (t) => {
  const request = await startApi(t);
  const booking = await readCreatedBooking(
    await request('/api/bookings', postJson(bookingInput)),
  );

  const list = await request('/api/bookings');
  assert.equal(list.status, 200);
  assert.deepEqual(await list.json(), [booking]);

  const detail = await request(`/api/bookings/${booking.id}`);
  assert.equal(detail.status, 200);
  assert.deepEqual(await detail.json(), booking);
  await assertJsonError(await request('/api/bookings/999'), 404);
});

test('DELETE /api/bookings/:id cancels the booking and frees its slot', async (t) => {
  const request = await startApi(t);
  const booking = await readCreatedBooking(
    await request('/api/bookings', postJson(bookingInput)),
  );
  const path = `/api/bookings/${booking.id}`;
  const slot = {
    courtId: booking.courtId,
    date: booking.date,
    start: booking.start,
    end: booking.end,
  };

  const before = await request(slotsPath);
  assert.equal(before.status, 200);
  const bookedSlots: unknown = await before.json();
  assert.ok(Array.isArray(bookedSlots));
  assert.deepEqual(bookedSlots[0], { ...slot, booked: true, bookingId: booking.id });

  const deleted = await request(path, { method: 'DELETE' });
  assert.equal(deleted.status, 204);
  assert.equal(await deleted.text(), '');
  await assertJsonError(await request(path, { method: 'DELETE' }), 404);

  const after = await request(slotsPath);
  assert.equal(after.status, 200);
  const freeSlots: unknown = await after.json();
  assert.ok(Array.isArray(freeSlots));
  assert.deepEqual(freeSlots[0], { ...slot, booked: false, bookingId: null });
});

test('malformed JSON receives a JSON error response', async (t) => {
  const request = await startApi(t);
  const response = await request('/api/bookings', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"courtId":',
  });

  await assertJsonError(response, 400);
});

test('GET / serves the booking page with a slots container', async (t) => {
  const request = await startApi(t);
  const response = await request('/');

  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /^text\/html\b/i);
  assert.match(await response.text(), /\sid="slots"/);
});