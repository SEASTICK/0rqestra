import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test, type TestContext } from 'node:test';
import { createApp } from '../src/app.ts';
import { openStore, type Booking, type Court } from '../src/store.ts';

const date = '2028-02-29';

async function startApi(t: TestContext) {
  const store = openStore(':memory:');
  try {
    const courts = store.listCourts();
    const [court] = courts;
    assert.ok(court);

    const server = createApp(store).listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address();
      assert.ok(address && typeof address === 'object');
      const base = `http://127.0.0.1:${address.port}`;

      t.after(async () => {
        try {
          await new Promise<void>((resolve, reject) => {
            server.close((error) => error ? reject(error) : resolve());
          });
        } finally {
          store.close();
        }
      });

      return {
        request: (path: string, init?: RequestInit) => fetch(`${base}${path}`, init),
        courts,
        input: { courtId: court.id, date, start: '08:00', name: 'Sam' },
        slotsPath: `/api/slots?courtId=${court.id}&date=${date}`,
      };
    } catch (error) {
      server.close();
      throw error;
    }
  } catch (error) {
    store.close();
    throw error;
  }
}

function postJson(body: object): RequestInit {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
}

async function expectJson(response: Response, status: number): Promise<unknown> {
  const body: unknown = await response.json();
  assert.equal(response.status, status, JSON.stringify(body));
  assert.match(response.headers.get('content-type') ?? '', /^application\/json\b/i);
  return body;
}

async function expectError(response: Response, status: number) {
  const body = await expectJson(response, status);
  assert.ok(typeof body === 'object' && body !== null && 'error' in body);
  assert.equal(typeof body.error, 'string');
  assert.deepEqual(Object.keys(body), ['error']);
}

test('GET /api/courts lists the seeded courts', async (t) => {
  const { request } = await startApi(t);
  const courts = await expectJson(await request('/api/courts'), 200) as Court[];
  assert.deepEqual(courts.map(({ name }) => name), ['Court 1', 'Court 2', 'Court 3']);
  assert.equal(new Set(courts.map(({ id }) => id)).size, courts.length);
  for (const court of courts) {
    assert.ok(Number.isSafeInteger(court.id));
    assert.deepEqual(court, { id: court.id, name: court.name });
  }
});

test('POST /api/courts creates a court and GET /api/courts includes it', async (t) => {
  const { request, courts } = await startApi(t);
  const name = 'A'.repeat(50);
  const created = await expectJson(await request('/api/courts', postJson({ name })), 201) as Court;
  assert.ok(Number.isSafeInteger(created.id));
  assert.deepEqual(created, { id: created.id, name });
  assert.deepEqual(await expectJson(await request('/api/courts'), 200), [...courts, created]);
});

const invalidNames = [
  ['missing', {}],
  ['empty', { name: '' }],
  ['whitespace only', { name: '   ' }],
  ['too long', { name: 'A'.repeat(51) }],
] as const;

for (const [description, body] of invalidNames) {
  test(`POST /api/courts returns 400 for a name that is ${description}`, async (t) => {
    const { request, courts } = await startApi(t);
    await expectError(await request('/api/courts', postJson(body)), 400);
    assert.deepEqual(await expectJson(await request('/api/courts'), 200), courts);
  });
}

test('GET /api/slots returns all hourly slots in time order with booking state', async (t) => {
  const { request, input, slotsPath } = await startApi(t);
  const booking = await expectJson(await request('/api/bookings', postJson(input)), 201) as Booking;
  assert.ok(Number.isSafeInteger(booking.id));

  const hour = (value: number) => `${String(value).padStart(2, '0')}:00`;
  assert.deepEqual(await expectJson(await request(slotsPath), 200),
    Array.from({ length: 14 }, (_, index) => ({
      courtId: input.courtId,
      date,
      start: hour(8 + index),
      end: hour(9 + index),
      booked: index === 0,
      bookingId: index === 0 ? booking.id : null,
    })),
  );
});

test('GET /api/slots returns 400 for missing or invalid query parameters', async (t) => {
  const { request, input } = await startApi(t);
  for (const query of [
    `date=${date}`,
    `courtId=abc&date=${date}`,
    `courtId=${input.courtId}`,
    `courtId=${input.courtId}&date=2028-2-29`,
    `courtId=${input.courtId}&date=2027-02-29`,
  ]) {
    await expectError(await request(`/api/slots?${query}`), 400);
  }
});

test('GET /api/slots returns 404 for a nonexistent court', async (t) => {
  const { request, courts } = await startApi(t);
  const missingCourtId = Math.max(...courts.map(({ id }) => id)) + 1;
  await expectError(await request(`/api/slots?courtId=${missingCourtId}&date=${date}`), 404);
});

test('POST and GET booking routes create, list, and look up complete bookings', async (t) => {
  const { request, input } = await startApi(t);
  assert.deepEqual(await expectJson(await request('/api/bookings'), 200), []);

  const first = await expectJson(await request('/api/bookings', postJson(input)), 201) as Booking;
  assert.ok(Number.isSafeInteger(first.id));
  assert.deepEqual(first, { ...input, id: first.id, end: '09:00' });

  const lastInput = { ...input, start: '21:00', name: 'A'.repeat(50) };
  const last = await expectJson(await request('/api/bookings', postJson(lastInput)), 201) as Booking;
  assert.ok(Number.isSafeInteger(last.id));
  assert.notEqual(last.id, first.id);
  assert.deepEqual(last, { ...lastInput, id: last.id, end: '22:00' });

  assert.deepEqual(await expectJson(await request(`/api/bookings/${first.id}`), 200), first);
  const bookings = await expectJson(await request('/api/bookings'), 200) as Booking[];
  assert.deepEqual(bookings.sort((a, b) => a.id - b.id), [first, last].sort((a, b) => a.id - b.id));
});

test('POST /api/bookings returns 400 for invalid booking data', async (t) => {
  const { request, input } = await startApi(t);
  const { name: _name, ...withoutName } = input;
  for (const body of [
    ...invalidNames.map(([, fields]) => ({ ...withoutName, ...fields })),
    { ...input, courtId: undefined },
    { ...input, courtId: String(input.courtId) },
    { ...input, date: undefined },
    { ...input, date: '2028-2-29' },
    { ...input, date: '2027-02-29' },
    { ...input, start: undefined },
    { ...input, start: '07:00' },
    { ...input, start: '08:30' },
    { ...input, start: '22:00' },
  ]) {
    await expectError(await request('/api/bookings', postJson(body)), 400);
  }
  assert.deepEqual(await expectJson(await request('/api/bookings'), 200), []);
});

test('POST /api/bookings returns a JSON 400 for malformed JSON', async (t) => {
  const { request } = await startApi(t);
  await expectError(await request('/api/bookings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{"name":',
  }), 400);
});

test('POST /api/bookings returns 404 for a nonexistent court', async (t) => {
  const { request, input, courts } = await startApi(t);
  const courtId = Math.max(...courts.map(({ id }) => id)) + 1;
  await expectError(await request('/api/bookings', postJson({ ...input, courtId })), 404);
  assert.deepEqual(await expectJson(await request('/api/bookings'), 200), []);
});

test('overlapping POST /api/bookings requests yield one booking and one 409', async (t) => {
  const { request, input } = await startApi(t);
  const responses = await Promise.all([
    request('/api/bookings', postJson(input)),
    request('/api/bookings', postJson({ ...input, name: 'Morgan' })),
  ]);

  const [created, conflict] = responses.sort((a, b) => a.status - b.status);
  assert.ok(created && conflict);
  const booking = await expectJson(created, 201);
  await expectError(conflict, 409);
  assert.deepEqual(await expectJson(await request('/api/bookings'), 200), [booking]);
});

test('GET and DELETE /api/bookings/:id return 404 for a missing booking', async (t) => {
  const { request } = await startApi(t);
  for (const path of ['/api/bookings/999999', '/api/bookings/invalid']) {
    await expectError(await request(path), 404);
    await expectError(await request(path, { method: 'DELETE' }), 404);
  }
});

test('DELETE /api/bookings/:id returns an empty 204 and frees the slot', async (t) => {
  const { request, input, slotsPath } = await startApi(t);
  const booking = await expectJson(await request('/api/bookings', postJson(input)), 201) as Booking;
  const path = `/api/bookings/${booking.id}`;

  const response = await request(path, { method: 'DELETE' });
  assert.equal(response.status, 204);
  assert.equal(await response.text(), '');
  await expectError(await request(path), 404);
  await expectError(await request(path, { method: 'DELETE' }), 404);
  assert.deepEqual(await expectJson(await request('/api/bookings'), 200), []);

  const slots = await expectJson(await request(slotsPath), 200) as unknown[];
  assert.deepEqual(slots[0], {
    courtId: input.courtId,
    date,
    start: '08:00',
    end: '09:00',
    booked: false,
    bookingId: null,
  });
  const replacement = await expectJson(
    await request('/api/bookings', postJson({ ...input, name: 'Morgan' })),
    201,
  ) as Booking;
  assert.deepEqual(replacement, { ...input, id: replacement.id, end: '09:00', name: 'Morgan' });
});

test('an unknown API route returns a JSON 404', async (t) => {
  const { request } = await startApi(t);
  await expectError(await request('/api/unknown'), 404);
});