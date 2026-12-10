import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import { createApp } from '../src/app.ts';
import { openDb } from '../src/db.ts';
import type { Booking, Court, Slot } from '../src/db.ts';

type ErrorBody = { error: string };

let db: DatabaseSync;
let server: Server;
let base = '';

before(async () => {
  db = openDb(':memory:');
  server = createApp(db).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address() as AddressInfo;
  base = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
  db.close();
});

function postJson(path: string, body: unknown): Promise<Response> {
  return fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function expectError(res: Response, status: number): Promise<void> {
  assert.equal(res.status, status);
  assert.match(res.headers.get('content-type') ?? '', /application\/json/);
  const body = (await res.json()) as ErrorBody;
  assert.equal(typeof body.error, 'string');
  assert.ok(body.error.length > 0);
}

async function firstCourtId(): Promise<number> {
  const res = await fetch(`${base}/api/courts`);
  const courts = (await res.json()) as Court[];
  return courts[0].id;
}

describe('GET /api/courts', () => {
  test('returns 200 with the three seeded courts', async () => {
    const res = await fetch(`${base}/api/courts`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /application\/json/);
    const courts = (await res.json()) as Court[];
    assert.ok(Array.isArray(courts));
    assert.ok(courts.length >= 3);
    assert.deepEqual(courts.slice(0, 3).map((c) => c.name), ['Court 1', 'Court 2', 'Court 3']);
    for (const c of courts) {
      assert.equal(typeof c.id, 'number');
      assert.equal(typeof c.name, 'string');
    }
  });
});

describe('POST /api/courts', () => {
  test('creates a court with 201 and a trimmed name', async () => {
    const res = await postJson('/api/courts', { name: '  Glass Court  ' });
    assert.equal(res.status, 201);
    const court = (await res.json()) as Court;
    assert.equal(typeof court.id, 'number');
    assert.deepEqual(court, { id: court.id, name: 'Glass Court' });

    const list = (await (await fetch(`${base}/api/courts`)).json()) as Court[];
    assert.ok(list.some((c) => c.id === court.id && c.name === 'Glass Court'));
  });

  test('accepts a 50-character name', async () => {
    const res = await postJson('/api/courts', { name: 'c'.repeat(50) });
    assert.equal(res.status, 201);
    const court = (await res.json()) as Court;
    assert.equal(court.name, 'c'.repeat(50));
  });

  test('returns 400 for missing, empty, whitespace or too long names', async () => {
    await expectError(await postJson('/api/courts', {}), 400);
    await expectError(await postJson('/api/courts', { name: '' }), 400);
    await expectError(await postJson('/api/courts', { name: '   ' }), 400);
    await expectError(await postJson('/api/courts', { name: 'c'.repeat(51) }), 400);
  });

  test('returns 400 JSON for malformed JSON', async () => {
    const res = await fetch(`${base}/api/courts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"name": ',
    });
    await expectError(res, 400);
  });
});

describe('GET /api/slots', () => {
  test('returns the 14 slots in time order', async () => {
    const courtId = await firstCourtId();
    const res = await fetch(`${base}/api/slots?courtId=${courtId}&date=2030-01-10`);
    assert.equal(res.status, 200);
    const slots = (await res.json()) as Slot[];
    assert.equal(slots.length, 14);
    const starts = slots.map((s) => s.start);
    assert.equal(starts[0], '08:00');
    assert.equal(starts[13], '21:00');
    for (let i = 0; i < 14; i++) {
      const hour = 8 + i;
      const s = slots[i];
      assert.equal(s.start, `${String(hour).padStart(2, '0')}:00`);
      assert.equal(s.end, `${String(hour + 1).padStart(2, '0')}:00`);
      assert.equal(s.courtId, courtId);
      assert.equal(s.date, '2030-01-10');
      assert.equal(s.booked, false);
      assert.equal(s.bookingId, null);
    }
  });

  test('shows a booked slot with its bookingId', async () => {
    const courtId = await firstCourtId();
    const created = await postJson('/api/bookings', {
      courtId,
      date: '2030-01-11',
      start: '15:00',
      name: 'Slot Viewer',
    });
    assert.equal(created.status, 201);
    const booking = (await created.json()) as Booking;

    const res = await fetch(`${base}/api/slots?courtId=${courtId}&date=2030-01-11`);
    assert.equal(res.status, 200);
    const slots = (await res.json()) as Slot[];
    const slot = slots.find((s) => s.start === '15:00');
    assert.ok(slot);
    assert.equal(slot.booked, true);
    assert.equal(slot.bookingId, booking.id);
    assert.equal(slots.filter((s) => s.booked).length, 1);
  });

  test('returns 400 for a missing courtId or an invalid date', async () => {
    const courtId = await firstCourtId();
    await expectError(await fetch(`${base}/api/slots?date=2030-01-10`), 400);
    await expectError(await fetch(`${base}/api/slots?courtId=abc&date=2030-01-10`), 400);
    await expectError(await fetch(`${base}/api/slots?courtId=${courtId}`), 400);
    await expectError(await fetch(`${base}/api/slots?courtId=${courtId}&date=2030-13-01`), 400);
    await expectError(await fetch(`${base}/api/slots?courtId=${courtId}&date=2030-02-30`), 400);
    await expectError(await fetch(`${base}/api/slots?courtId=${courtId}&date=30-01-01`), 400);
  });

  test('returns 404 for an unknown court', async () => {
    await expectError(await fetch(`${base}/api/slots?courtId=999&date=2030-01-10`), 404);
  });
});

describe('bookings API', () => {
  test('POST /api/bookings creates a booking with 201 and the full shape', async () => {
    const courtId = await firstCourtId();
    const res = await postJson('/api/bookings', {
      courtId,
      date: '2030-02-01',
      start: '08:00',
      name: '  Alice  ',
    });
    assert.equal(res.status, 201);
    const b = (await res.json()) as Booking;
    assert.equal(typeof b.id, 'number');
    assert.deepEqual(b, {
      id: b.id,
      courtId,
      date: '2030-02-01',
      start: '08:00',
      end: '09:00',
      name: 'Alice',
    });
  });

  test('POST /api/bookings returns 409 for a taken slot', async () => {
    const courtId = await firstCourtId();
    const body = { courtId, date: '2030-02-02', start: '10:00', name: 'First' };
    assert.equal((await postJson('/api/bookings', body)).status, 201);
    await expectError(await postJson('/api/bookings', { ...body, name: 'Second' }), 409);

    const all = (await (await fetch(`${base}/api/bookings`)).json()) as Booking[];
    const matching = all.filter(
      (b) => b.courtId === courtId && b.date === '2030-02-02' && b.start === '10:00',
    );
    assert.equal(matching.length, 1);
    assert.equal(matching[0].name, 'First');
  });

  test('POST /api/bookings returns 404 for an unknown court', async () => {
    await expectError(
      await postJson('/api/bookings', { courtId: 999, date: '2030-02-03', start: '10:00', name: 'X' }),
      404,
    );
  });

  test('POST /api/bookings returns 400 for invalid input', async () => {
    const courtId = await firstCourtId();
    const valid = { courtId, date: '2030-02-04', start: '10:00', name: 'Valid' };
    const invalid: Record<string, unknown>[] = [
      { ...valid, name: undefined },
      { ...valid, name: '' },
      { ...valid, name: '   ' },
      { ...valid, name: 'n'.repeat(51) },
      { ...valid, date: '2030-13-01' },
      { ...valid, date: '2030-02-30' },
      { ...valid, date: '30-01-01' },
      { ...valid, start: '07:00' },
      { ...valid, start: '22:00' },
      { ...valid, start: '8:00' },
      { ...valid, start: '08:30' },
      { ...valid, courtId: undefined },
      { ...valid, courtId: 'abc' },
      // invalid input on an unknown court is still 400
      { ...valid, courtId: 999, name: '' },
    ];
    for (const body of invalid) {
      await expectError(await postJson('/api/bookings', body), 400);
    }
    await expectError(await postJson('/api/bookings', 'just a string'), 400);

    const slots = (await (
      await fetch(`${base}/api/slots?courtId=${courtId}&date=2030-02-04`)
    ).json()) as Slot[];
    assert.ok(slots.every((s) => !s.booked));
  });

  test('POST /api/bookings accepts a 50-character name', async () => {
    const courtId = await firstCourtId();
    const res = await postJson('/api/bookings', {
      courtId,
      date: '2030-02-05',
      start: '12:00',
      name: 'n'.repeat(50),
    });
    assert.equal(res.status, 201);
    const b = (await res.json()) as Booking;
    assert.equal(b.name, 'n'.repeat(50));
  });

  test('POST /api/bookings returns 400 JSON for malformed JSON', async () => {
    const res = await fetch(`${base}/api/bookings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{not json',
    });
    await expectError(res, 400);
  });

  test('GET /api/bookings lists bookings with the booking shape', async () => {
    const courtId = await firstCourtId();
    const created = (await (
      await postJson('/api/bookings', { courtId, date: '2030-02-06', start: '13:00', name: 'Lister' })
    ).json()) as Booking;

    const res = await fetch(`${base}/api/bookings`);
    assert.equal(res.status, 200);
    const all = (await res.json()) as Booking[];
    assert.ok(Array.isArray(all));
    const found = all.find((b) => b.id === created.id);
    assert.deepEqual(found, created);
    for (const b of all) {
      assert.deepEqual(Object.keys(b).sort(), ['courtId', 'date', 'end', 'id', 'name', 'start']);
    }
  });

  test('GET /api/bookings/:id returns one booking or 404', async () => {
    const courtId = await firstCourtId();
    const created = (await (
      await postJson('/api/bookings', { courtId, date: '2030-02-07', start: '14:00', name: 'Getter' })
    ).json()) as Booking;

    const res = await fetch(`${base}/api/bookings/${created.id}`);
    assert.equal(res.status, 200);
    assert.deepEqual((await res.json()) as Booking, created);

    await expectError(await fetch(`${base}/api/bookings/999`), 404);
    await expectError(await fetch(`${base}/api/bookings/abc`), 404);
  });

  test('DELETE /api/bookings/:id returns 204, frees the slot, then 404', async () => {
    const courtId = await firstCourtId();
    const body = { courtId, date: '2030-02-08', start: '16:00', name: 'Canceller' };
    const created = (await (await postJson('/api/bookings', body)).json()) as Booking;

    const del = await fetch(`${base}/api/bookings/${created.id}`, { method: 'DELETE' });
    assert.equal(del.status, 204);
    assert.equal(await del.text(), '');

    await expectError(await fetch(`${base}/api/bookings/${created.id}`), 404);
    await expectError(await fetch(`${base}/api/bookings/${created.id}`, { method: 'DELETE' }), 404);
    await expectError(await fetch(`${base}/api/bookings/999`, { method: 'DELETE' }), 404);

    const slots = (await (
      await fetch(`${base}/api/slots?courtId=${courtId}&date=2030-02-08`)
    ).json()) as Slot[];
    const slot = slots.find((s) => s.start === '16:00');
    assert.ok(slot);
    assert.equal(slot.booked, false);
    assert.equal(slot.bookingId, null);

    const rebook = await postJson('/api/bookings', { ...body, name: 'Next' });
    assert.equal(rebook.status, 201);
    await rebook.json();
  });

  test('two concurrent POSTs for the same slot give one 201 and one 409', async () => {
    const courtId = await firstCourtId();
    const body = { courtId, date: '2030-03-01', start: '19:00' };
    const [a, b] = await Promise.all([
      postJson('/api/bookings', { ...body, name: 'Racer A' }),
      postJson('/api/bookings', { ...body, name: 'Racer B' }),
    ]);
    const bodies = await Promise.all([a.json(), b.json()]);
    assert.deepEqual([a.status, b.status].sort(), [201, 409]);
    const errorBody = (a.status === 409 ? bodies[0] : bodies[1]) as ErrorBody;
    assert.equal(typeof errorBody.error, 'string');

    const all = (await (await fetch(`${base}/api/bookings`)).json()) as Booking[];
    const matching = all.filter(
      (x) => x.courtId === courtId && x.date === '2030-03-01' && x.start === '19:00',
    );
    assert.equal(matching.length, 1);
  });
});

describe('unknown API routes', () => {
  test('return 404 JSON', async () => {
    await expectError(await fetch(`${base}/api/nope`), 404);
  });
});