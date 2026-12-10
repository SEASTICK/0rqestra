import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { Server } from 'node:http';
import { createApp } from '../src/app.ts';
import { openDb } from '../src/db.ts';
import type { Db } from '../src/db.ts';

const date = '2026-07-15';
const slotsPath = `/api/slots?courtId=1&date=${date}`;
const request = { courtId: 1, date, start: '08:00', name: 'Alex' };

function postJson(body: object): RequestInit {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
}

function readId(body: unknown): number {
  assert.ok(body !== null && typeof body === 'object' && 'id' in body);
  const { id } = body;
  assert.ok(typeof id === 'number' && Number.isInteger(id) && id > 0);
  return id;
}

async function assertError(response: Response, status: number) {
  assert.equal(response.status, status);
  assert.match(response.headers.get('content-type') ?? '', /^application\/json\b/i);
  const body: unknown = await response.json();
  assert.ok(body !== null && typeof body === 'object' && 'error' in body);
  assert.equal(typeof body.error, 'string');
  assert.deepEqual(Object.keys(body), ['error']);
}

describe('Booking API', () => {
  let db: Db | undefined;
  let server: Server | undefined;
  let baseUrl: string;

  before(async () => {
    db = openDb(':memory:');
    server = createApp(db).listen(0, '127.0.0.1');
    await once(server, 'listening');

    const address = server.address();
    assert.ok(address !== null && typeof address === 'object');
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  after(async () => {
    try {
      const httpServer = server;
      if (httpServer?.listening) {
        await new Promise<void>((resolve, reject) => {
          httpServer.close((error) => {
            if (error) reject(error);
            else resolve();
          });
        });
      }
    } finally {
      db?.close();
    }
  });

  function send(path: string, init?: RequestInit) {
    return fetch(`${baseUrl}${path}`, init);
  }

  test('lists the seeded courts and creates a court', async () => {
    const initial = await send('/api/courts');
    assert.equal(initial.status, 200);
    const courts: unknown = await initial.json();
    assert.deepEqual(courts, [
      { id: 1, name: 'Court 1' },
      { id: 2, name: 'Court 2' },
      { id: 3, name: 'Court 3' },
    ]);

    const created = await send('/api/courts', postJson({ name: '  Centre Court  ' }));
    assert.equal(created.status, 201);
    const court: unknown = await created.json();
    assert.deepEqual(court, { id: readId(court), name: 'Centre Court' });

    const updated = await send('/api/courts');
    assert.equal(updated.status, 200);
    assert.deepEqual(await updated.json(), [...courts, court]);
  });

  test('rejects missing, blank, and overlong court names', async () => {
    for (const body of [{}, { name: '' }, { name: '  ' }, { name: 'a'.repeat(51) }]) {
      await assertError(await send('/api/courts', postJson(body)), 400);
    }
  });

  test('lists all fourteen free slots in time order with their end times', async () => {
    const response = await send(slotsPath);
    assert.equal(response.status, 200);

    const starts = [
      '08:00', '09:00', '10:00', '11:00', '12:00', '13:00', '14:00',
      '15:00', '16:00', '17:00', '18:00', '19:00', '20:00', '21:00',
    ];
    const ends = [...starts.slice(1), '22:00'];
    assert.deepEqual(await response.json(), starts.map((start, index) => ({
      courtId: 1,
      date,
      start,
      end: ends[index],
      booked: false,
      bookingId: null,
    })));
  });

  test('rejects slot queries with invalid input or an unknown court', async () => {
    await assertError(await send(`/api/slots?date=${date}`), 400);
    await assertError(await send('/api/slots?courtId=1&date=2026-02-30'), 400);
    await assertError(await send(`/api/slots?courtId=999&date=${date}`), 404);
  });

  test('rejects invalid bookings and bookings for an unknown court', async () => {
    const { courtId, date: bookingDate, start } = request;
    for (const body of [
      { courtId, date: bookingDate, start },
      { ...request, name: '' },
      { ...request, name: 'a'.repeat(51) },
      { ...request, date: '2026-02-30' },
      { ...request, start: '22:00' },
    ]) {
      await assertError(await send('/api/bookings', postJson(body)), 400);
    }

    await assertError(
      await send('/api/bookings', postJson({ ...request, courtId: 999 })),
      404,
    );
  });

  test('creates, lists, looks up, and cancels a booking', async () => {
    const created = await send('/api/bookings', postJson(request));
    assert.equal(created.status, 201);
    const booking: unknown = await created.json();
    const id = readId(booking);
    assert.deepEqual(booking, { id, ...request, end: '09:00' });

    await assertError(await send('/api/bookings', postJson(request)), 409);

    const list = await send('/api/bookings');
    assert.equal(list.status, 200);
    assert.deepEqual(await list.json(), [booking]);

    const path = `/api/bookings/${id}`;
    const detail = await send(path);
    assert.equal(detail.status, 200);
    assert.deepEqual(await detail.json(), booking);

    const deleted = await send(path, { method: 'DELETE' });
    assert.equal(deleted.status, 204);
    assert.equal(await deleted.text(), '');
    await assertError(await send(path), 404);
    await assertError(await send(path, { method: 'DELETE' }), 404);

    const slots = await send(slotsPath);
    assert.equal(slots.status, 200);
    const body: unknown = await slots.json();
    assert.ok(Array.isArray(body));
    assert.deepEqual(body[0], {
      courtId: 1, date, start: '08:00', end: '09:00', booked: false, bookingId: null,
    });
  });

  test('accepts exactly one of two concurrent requests for the same slot', async () => {
    const concurrentRequest = { ...request, start: '21:00' };
    const responses = await Promise.all([
      send('/api/bookings', postJson(concurrentRequest)),
      send('/api/bookings', postJson(concurrentRequest)),
    ]);
    assert.deepEqual(responses.map((response) => response.status).sort(), [201, 409]);

    const created = responses.find((response) => response.status === 201);
    const rejected = responses.find((response) => response.status === 409);
    assert.ok(created);
    assert.ok(rejected);
    const booking: unknown = await created.json();
    const id = readId(booking);
    assert.deepEqual(booking, { id, ...concurrentRequest, end: '22:00' });
    await assertError(rejected, 409);

    const slots = await send(slotsPath);
    assert.equal(slots.status, 200);
    const body: unknown = await slots.json();
    assert.ok(Array.isArray(body));
    assert.deepEqual(body[13], {
      courtId: 1, date, start: '21:00', end: '22:00', booked: true, bookingId: id,
    });
  });

  test('returns a JSON error for a malformed JSON body', async () => {
    const response = await send('/api/bookings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"name":',
    });
    await assertError(response, 400);
  });
});