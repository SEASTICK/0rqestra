import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  openDb,
  listCourts,
  listSlots,
  createBooking,
  deleteBooking,
  isValidDate,
  ConflictError,
} from '../src/db.ts';
import type { Booking, Court, Slot } from '../src/db.ts';
import { createApp } from '../src/app.ts';

const EXPECTED_STARTS: string[] = Array.from(
  { length: 14 },
  (_, i) => `${String(8 + i).padStart(2, '0')}:00`,
);
const EXPECTED_ENDS: string[] = Array.from(
  { length: 14 },
  (_, i) => `${String(9 + i).padStart(2, '0')}:00`,
);

const NAME_51 = 'a'.repeat(51);

// Every HTTP test books on its own date, so test order does not matter.
let dayOffset = 0;
function nextDate(): string {
  const d = new Date(Date.UTC(2030, 0, 1 + dayOffset));
  dayOffset += 1;
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Part 1: db layer
// ---------------------------------------------------------------------------

describe('db layer', () => {
  test('three courts are seeded', () => {
    const db = openDb(':memory:');
    const courts = listCourts(db);
    assert.deepEqual(courts, [
      { id: 1, name: 'Court 1' },
      { id: 2, name: 'Court 2' },
      { id: 3, name: 'Court 3' },
    ]);
  });

  test('listSlots returns 14 free slots 08:00..21:00 with correct end times', () => {
    const db = openDb(':memory:');
    const slots = listSlots(db, 1, '2025-03-01');
    assert.equal(slots.length, 14);
    assert.deepEqual(
      slots.map((s) => s.start),
      EXPECTED_STARTS,
    );
    assert.deepEqual(
      slots.map((s) => s.end),
      EXPECTED_ENDS,
    );
    for (const s of slots) {
      assert.equal(s.booked, false);
      assert.equal(s.bookingId, null);
      assert.equal(s.courtId, 1);
      assert.equal(s.date, '2025-03-01');
    }
  });

  test('double booking the same court/date/start throws ConflictError', () => {
    const db = openDb(':memory:');
    const input = { courtId: 1, date: '2025-03-01', start: '10:00', name: 'Alice' };
    const first = createBooking(db, input);
    assert.equal(typeof first.id, 'number');
    assert.equal(first.end, '11:00');
    assert.throws(
      () => createBooking(db, { ...input, name: 'Bob' }),
      (err: unknown) => err instanceof ConflictError,
    );
  });

  test('the same slot on another court or another date succeeds', () => {
    const db = openDb(':memory:');
    createBooking(db, { courtId: 1, date: '2025-03-01', start: '10:00', name: 'Alice' });
    const otherCourt = createBooking(db, {
      courtId: 2,
      date: '2025-03-01',
      start: '10:00',
      name: 'Bob',
    });
    const otherDate = createBooking(db, {
      courtId: 1,
      date: '2025-03-02',
      start: '10:00',
      name: 'Carol',
    });
    assert.equal(otherCourt.courtId, 2);
    assert.equal(otherDate.date, '2025-03-02');
    assert.notEqual(otherCourt.id, otherDate.id);
  });

  test('a booked slot shows booked with its bookingId', () => {
    const db = openDb(':memory:');
    const b = createBooking(db, { courtId: 3, date: '2025-03-01', start: '21:00', name: 'Dan' });
    const slot = listSlots(db, 3, '2025-03-01').find((s) => s.start === '21:00');
    assert.ok(slot);
    assert.equal(slot.booked, true);
    assert.equal(slot.bookingId, b.id);
    assert.equal(slot.end, '22:00');
  });

  test('deleteBooking frees the slot and returns false for an unknown id', () => {
    const db = openDb(':memory:');
    const b = createBooking(db, { courtId: 1, date: '2025-03-01', start: '12:00', name: 'Eve' });
    assert.equal(deleteBooking(db, b.id), true);
    const slot = listSlots(db, 1, '2025-03-01').find((s) => s.start === '12:00');
    assert.ok(slot);
    assert.equal(slot.booked, false);
    assert.equal(slot.bookingId, null);
    assert.equal(deleteBooking(db, b.id), false);
    assert.equal(deleteBooking(db, 999999), false);
    // The freed slot can be booked again.
    const again = createBooking(db, {
      courtId: 1,
      date: '2025-03-01',
      start: '12:00',
      name: 'Frank',
    });
    assert.equal(again.start, '12:00');
  });

  test('isValidDate rejects invalid dates and accepts real ones', () => {
    assert.equal(isValidDate('2025-02-30'), false);
    assert.equal(isValidDate('2025-1-01'), false);
    assert.equal(isValidDate('abc'), false);
    assert.equal(isValidDate('2025-03-01'), true);
  });
});

// ---------------------------------------------------------------------------
// Part 2: HTTP API
// ---------------------------------------------------------------------------

type Running = { server: Server; baseUrl: string };

async function startServer(): Promise<Running> {
  const app = createApp(openDb(':memory:'));
  const server = await new Promise<Server>((resolve) => {
    const s: Server = app.listen(0, () => resolve(s));
  });
  const address = server.address() as AddressInfo;
  return { server, baseUrl: `http://127.0.0.1:${address.port}` };
}

async function stopServer(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

type ApiResult = { status: number; body: unknown };

async function request(
  baseUrl: string,
  method: string,
  path: string,
  body?: unknown,
  rawBody?: string,
): Promise<ApiResult> {
  const init: RequestInit = { method };
  if (rawBody !== undefined) {
    init.headers = { 'Content-Type': 'application/json' };
    init.body = rawBody;
  } else if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' };
    init.body = JSON.stringify(body);
  }
  const res = await fetch(baseUrl + path, init);
  const text = await res.text();
  return { status: res.status, body: text ? (JSON.parse(text) as unknown) : undefined };
}

function expectError(r: ApiResult, status: number): void {
  assert.equal(r.status, status);
  assert.ok(typeof r.body === 'object' && r.body !== null, 'error body must be an object');
  assert.equal(typeof (r.body as { error?: unknown }).error, 'string');
}

describe('HTTP API', () => {
  let running: Running;
  let baseUrl = '';

  before(async () => {
    running = await startServer();
    baseUrl = running.baseUrl;
  });

  after(async () => {
    await stopServer(running.server);
  });

  const api = (method: string, path: string, body?: unknown, rawBody?: string) =>
    request(baseUrl, method, path, body, rawBody);

  async function getSlot(courtId: number, date: string, start: string): Promise<Slot> {
    const r = await api('GET', `/api/slots?courtId=${courtId}&date=${date}`);
    assert.equal(r.status, 200);
    const slot = (r.body as Slot[]).find((s) => s.start === start);
    assert.ok(slot, `slot ${start} missing`);
    return slot;
  }

  // ----- Courts -----------------------------------------------------------

  test('GET /api/courts returns the 3 seeded courts', async () => {
    // Own fresh app so POST /api/courts in another test cannot change the count.
    const fresh = await startServer();
    try {
      const r = await request(fresh.baseUrl, 'GET', '/api/courts');
      assert.equal(r.status, 200);
      const courts = r.body as Court[];
      assert.equal(courts.length, 3);
      assert.deepEqual(courts, [
        { id: 1, name: 'Court 1' },
        { id: 2, name: 'Court 2' },
        { id: 3, name: 'Court 3' },
      ]);
    } finally {
      await stopServer(fresh.server);
    }
  });

  test('POST /api/courts validates the name', async () => {
    expectError(await api('POST', '/api/courts', {}), 400);
    expectError(await api('POST', '/api/courts', { name: '' }), 400);
    expectError(await api('POST', '/api/courts', { name: NAME_51 }), 400);

    const ok = await api('POST', '/api/courts', { name: 'Court X' });
    assert.equal(ok.status, 201);
    const court = ok.body as Court;
    assert.equal(typeof court.id, 'number');
    assert.equal(court.name, 'Court X');
  });

  // ----- Slots ------------------------------------------------------------

  test('GET /api/slots returns 14 free slots in order', async () => {
    const date = nextDate();
    const r = await api('GET', `/api/slots?courtId=1&date=${date}`);
    assert.equal(r.status, 200);
    const slots = r.body as Slot[];
    assert.equal(slots.length, 14);
    assert.deepEqual(
      slots.map((s) => s.start),
      EXPECTED_STARTS,
    );
    assert.deepEqual(
      slots.map((s) => s.end),
      EXPECTED_ENDS,
    );
    for (const s of slots) {
      assert.equal(s.booked, false);
      assert.equal(s.bookingId, null);
      assert.equal(s.courtId, 1);
      assert.equal(s.date, date);
    }
  });

  test('GET /api/slots errors: missing courtId 400, bad date 400, unknown court 404', async () => {
    const date = nextDate();
    expectError(await api('GET', `/api/slots?date=${date}`), 400);
    expectError(await api('GET', '/api/slots?courtId=1&date=2025-02-30'), 400);
    expectError(await api('GET', '/api/slots?courtId=1'), 400);
    expectError(await api('GET', `/api/slots?courtId=999&date=${date}`), 404);
  });

  // ----- Bookings ---------------------------------------------------------

  test('POST /api/bookings creates a booking (201) and a duplicate gives 409', async () => {
    const date = nextDate();
    const r = await api('POST', '/api/bookings', {
      courtId: 1,
      date,
      start: '10:00',
      name: 'Alice',
    });
    assert.equal(r.status, 201);
    const b = r.body as Booking;
    assert.equal(typeof b.id, 'number');
    assert.deepEqual(b, { id: b.id, courtId: 1, date, start: '10:00', end: '11:00', name: 'Alice' });

    const slot = await getSlot(1, date, '10:00');
    assert.equal(slot.booked, true);
    assert.equal(slot.bookingId, b.id);

    expectError(
      await api('POST', '/api/bookings', { courtId: 1, date, start: '10:00', name: 'Bob' }),
      409,
    );
  });

  test('POST /api/bookings validation gives 400', async () => {
    const date = nextDate();
    const valid = { courtId: 1, date, start: '09:00', name: 'Alice' };
    const { name: _omit, ...withoutName } = valid;

    expectError(await api('POST', '/api/bookings', withoutName), 400);
    expectError(await api('POST', '/api/bookings', { ...valid, name: '   ' }), 400);
    expectError(await api('POST', '/api/bookings', { ...valid, name: NAME_51 }), 400);
    expectError(await api('POST', '/api/bookings', { ...valid, date: '2025-02-30' }), 400);
    expectError(await api('POST', '/api/bookings', { ...valid, start: '07:00' }), 400);
    expectError(await api('POST', '/api/bookings', { ...valid, start: '08:30' }), 400);
    expectError(await api('POST', '/api/bookings', { ...valid, start: '22:00' }), 400);

    // None of the rejected requests booked anything.
    const slot = await getSlot(1, date, '09:00');
    assert.equal(slot.booked, false);
  });

  test('POST /api/bookings for an unknown court gives 404', async () => {
    const date = nextDate();
    expectError(
      await api('POST', '/api/bookings', { courtId: 999, date, start: '10:00', name: 'Alice' }),
      404,
    );
  });

  test('concurrent identical bookings: exactly one 201 and four 409', async () => {
    const date = nextDate();
    const payload = { courtId: 2, date, start: '18:00', name: 'Racer' };
    const results = await Promise.all(
      Array.from({ length: 5 }, () => api('POST', '/api/bookings', payload)),
    );
    const statuses = results.map((r) => r.status);
    assert.equal(statuses.filter((s) => s === 201).length, 1, `statuses: ${statuses.join(',')}`);
    assert.equal(statuses.filter((s) => s === 409).length, 4, `statuses: ${statuses.join(',')}`);
    for (const r of results) {
      if (r.status === 409) expectError(r, 409);
    }

    const all = await api('GET', '/api/bookings');
    assert.equal(all.status, 200);
    const matching = (all.body as Booking[]).filter(
      (b) => b.courtId === 2 && b.date === date && b.start === '18:00',
    );
    assert.equal(matching.length, 1);
  });

  test('GET /api/bookings/:id gives 200 for an existing booking and 404 otherwise', async () => {
    const date = nextDate();
    const created = await api('POST', '/api/bookings', {
      courtId: 3,
      date,
      start: '14:00',
      name: 'Gina',
    });
    assert.equal(created.status, 201);
    const b = created.body as Booking;

    const r = await api('GET', `/api/bookings/${b.id}`);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, b);

    expectError(await api('GET', '/api/bookings/999999'), 404);
  });

  test('DELETE /api/bookings/:id gives 204, then 404, and frees the slot', async () => {
    const date = nextDate();
    const created = await api('POST', '/api/bookings', {
      courtId: 1,
      date,
      start: '16:00',
      name: 'Hank',
    });
    assert.equal(created.status, 201);
    const b = created.body as Booking;

    const del = await api('DELETE', `/api/bookings/${b.id}`);
    assert.equal(del.status, 204);
    assert.equal(del.body, undefined);

    expectError(await api('DELETE', `/api/bookings/${b.id}`), 404);
    expectError(await api('GET', `/api/bookings/${b.id}`), 404);

    const slot = await getSlot(1, date, '16:00');
    assert.equal(slot.booked, false);
    assert.equal(slot.bookingId, null);

    // The freed slot can be booked again.
    const again = await api('POST', '/api/bookings', {
      courtId: 1,
      date,
      start: '16:00',
      name: 'Ivy',
    });
    assert.equal(again.status, 201);
  });

  test('malformed JSON body gives 400 with an error field', async () => {
    expectError(await api('POST', '/api/bookings', undefined, '{"courtId": 1, "name": '), 400);
    expectError(await api('POST', '/api/courts', undefined, '{bad json'), 400);
  });
});