import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { openDb, SLOT_STARTS } from '../src/db.ts';
import { createApp } from '../src/app.ts';

const EXPECTED_STARTS = [
  '08:00', '09:00', '10:00', '11:00', '12:00', '13:00', '14:00',
  '15:00', '16:00', '17:00', '18:00', '19:00', '20:00', '21:00',
];

let server: Server;
let baseUrl = '';
let db: ReturnType<typeof openDb>;
let courtId = 0;

// Each test uses its own date so tests do not affect each other.
let dayCounter = 0;
function freshDate(): string {
  dayCounter += 1;
  const d = new Date(Date.UTC(2030, 0, 1) + dayCounter * 86_400_000);
  return d.toISOString().slice(0, 10);
}

async function api(method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(baseUrl + path, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: any = null;
  if (text.length > 0) {
    try {
      json = JSON.parse(text);
    } catch {
      json = text;
    }
  }
  return { status: res.status, json };
}

function assertErrorBody(json: any): void {
  assert.equal(typeof json, 'object');
  assert.notEqual(json, null);
  assert.equal(typeof json.error, 'string');
  assert.ok(json.error.length > 0);
}

before(async () => {
  db = openDb(':memory:');
  const app = createApp(db);
  server = await new Promise<Server>((resolve, reject) => {
    const s = app.listen(0, (err?: Error) => (err ? reject(err) : resolve(s)));
  });
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;

  // Do not depend on seeding: create a court for the tests.
  const created = await api('POST', '/api/courts', { name: 'Test Court' });
  assert.equal(created.status, 201);
  assert.equal(typeof created.json.id, 'number');
  assert.equal(created.json.name, 'Test Court');
  courtId = created.json.id;
});

after(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  const closable = db as unknown as { close?: () => void };
  try {
    closable.close?.();
  } catch {
    // already closed
  }
});

describe('courts', () => {
  it('lists courts including the created one', async () => {
    const { status, json } = await api('GET', '/api/courts');
    assert.equal(status, 200);
    assert.ok(Array.isArray(json));
    const court = json.find((c: any) => c.id === courtId);
    assert.deepEqual(court, { id: courtId, name: 'Test Court' });
  });

  it('rejects missing, empty, blank and too long court names with 400', async () => {
    for (const body of [{}, { name: '' }, { name: '   ' }, { name: 'x'.repeat(51) }]) {
      const { status, json } = await api('POST', '/api/courts', body);
      assert.equal(status, 400, `body ${JSON.stringify(body)}`);
      assertErrorBody(json);
    }
  });

  it('trims the court name', async () => {
    const { status, json } = await api('POST', '/api/courts', { name: '  Trimmed Court  ' });
    assert.equal(status, 201);
    assert.equal(typeof json.id, 'number');
    assert.equal(json.name, 'Trimmed Court');
  });
});

describe('slot starts constant', () => {
  it('exports the 14 slot starts 08:00..21:00 in order', () => {
    assert.deepEqual([...SLOT_STARTS], EXPECTED_STARTS);
  });
});

describe('slot list', () => {
  it('returns the 14 slots in time order with the specified shape', async () => {
    const date = freshDate();
    const { status, json } = await api('GET', `/api/slots?courtId=${courtId}&date=${date}`);
    assert.equal(status, 200);
    assert.ok(Array.isArray(json));
    assert.equal(json.length, 14);
    json.forEach((slot: any, i: number) => {
      const start = EXPECTED_STARTS[i];
      const end = `${String(8 + i + 1).padStart(2, '0')}:00`;
      assert.deepEqual(slot, { courtId, date, start, end, booked: false, bookingId: null });
    });
  });

  it('marks a booked slot with its booking id', async () => {
    const date = freshDate();
    const booked = await api('POST', '/api/bookings', { courtId, date, start: '10:00', name: 'Ana' });
    assert.equal(booked.status, 201);
    const { json } = await api('GET', `/api/slots?courtId=${courtId}&date=${date}`);
    const slot = json.find((s: any) => s.start === '10:00');
    assert.equal(slot.booked, true);
    assert.equal(slot.bookingId, booked.json.id);
    assert.equal(json.filter((s: any) => s.booked).length, 1);
  });

  it('answers 400 for a missing or invalid courtId or an invalid date', async () => {
    const date = freshDate();
    const cases = [
      `/api/slots?date=${date}`,
      `/api/slots?courtId=&date=${date}`,
      `/api/slots?courtId=abc&date=${date}`,
      `/api/slots?courtId=0&date=${date}`,
      `/api/slots?courtId=-1&date=${date}`,
      `/api/slots?courtId=1.5&date=${date}`,
      `/api/slots?courtId=${courtId}`,
      `/api/slots?courtId=${courtId}&date=not-a-date`,
      `/api/slots?courtId=${courtId}&date=2030-13-01`,
      `/api/slots?courtId=${courtId}&date=2030-02-30`,
      `/api/slots?courtId=${courtId}&date=2030-1-5`,
    ];
    for (const path of cases) {
      const { status, json } = await api('GET', path);
      assert.equal(status, 400, path);
      assertErrorBody(json);
    }
  });

  it('answers 404 for an unknown court', async () => {
    const { status, json } = await api('GET', `/api/slots?courtId=999999&date=${freshDate()}`);
    assert.equal(status, 404);
    assertErrorBody(json);
  });
});

describe('booking', () => {
  it('creates a booking with 201 and the specified shape', async () => {
    const date = freshDate();
    const { status, json } = await api('POST', '/api/bookings', { courtId, date, start: '21:00', name: 'Bo' });
    assert.equal(status, 201);
    assert.equal(typeof json.id, 'number');
    assert.deepEqual(json, { id: json.id, courtId, date, start: '21:00', end: '22:00', name: 'Bo' });

    const one = await api('GET', `/api/bookings/${json.id}`);
    assert.equal(one.status, 200);
    assert.deepEqual(one.json, json);

    const all = await api('GET', '/api/bookings');
    assert.equal(all.status, 200);
    assert.ok(Array.isArray(all.json));
    assert.deepEqual(all.json.find((b: any) => b.id === json.id), json);
  });

  it('answers 409 for a second booking of the same slot', async () => {
    const date = freshDate();
    const first = await api('POST', '/api/bookings', { courtId, date, start: '09:00', name: 'First' });
    assert.equal(first.status, 201);
    const second = await api('POST', '/api/bookings', { courtId, date, start: '09:00', name: 'Second' });
    assert.equal(second.status, 409);
    assertErrorBody(second.json);
  });

  it('lets exactly one of two simultaneous requests for the same slot succeed', async () => {
    const date = freshDate();
    const results = await Promise.all([
      api('POST', '/api/bookings', { courtId, date, start: '18:00', name: 'Racer A' }),
      api('POST', '/api/bookings', { courtId, date, start: '18:00', name: 'Racer B' }),
    ]);
    const statuses = results.map((r) => r.status).sort();
    assert.deepEqual(statuses, [201, 409]);

    const { json } = await api('GET', `/api/slots?courtId=${courtId}&date=${date}`);
    const slot = json.find((s: any) => s.start === '18:00');
    const winner = results.find((r) => r.status === 201)!;
    assert.equal(slot.booked, true);
    assert.equal(slot.bookingId, winner.json.id);
  });

  it('allows the same start on another date', async () => {
    const a = await api('POST', '/api/bookings', { courtId, date: freshDate(), start: '12:00', name: 'X' });
    const b = await api('POST', '/api/bookings', { courtId, date: freshDate(), start: '12:00', name: 'Y' });
    assert.equal(a.status, 201);
    assert.equal(b.status, 201);
  });

  it('answers 400 for missing, empty or too long names', async () => {
    const date = freshDate();
    const bodies = [
      { courtId, date, start: '08:00' },
      { courtId, date, start: '08:00', name: '' },
      { courtId, date, start: '08:00', name: 'x'.repeat(51) },
    ];
    for (const body of bodies) {
      const { status, json } = await api('POST', '/api/bookings', body);
      assert.equal(status, 400, JSON.stringify(body));
      assertErrorBody(json);
    }
    const ok = await api('POST', '/api/bookings', { courtId, date, start: '08:00', name: 'x'.repeat(50) });
    assert.equal(ok.status, 201);
  });

  it('answers 400 for an invalid date', async () => {
    for (const date of ['2030-02-30', '2030-13-01', '30-01-01', 'tomorrow', '']) {
      const { status, json } = await api('POST', '/api/bookings', { courtId, date, start: '08:00', name: 'D' });
      assert.equal(status, 400, `date ${date}`);
      assertErrorBody(json);
    }
  });

  it('answers 400 for a start that is not one of the 14 slot starts', async () => {
    const date = freshDate();
    for (const start of ['07:00', '22:00', '08:30', '8:00', 'noon', '']) {
      const { status, json } = await api('POST', '/api/bookings', { courtId, date, start, name: 'S' });
      assert.equal(status, 400, `start ${start}`);
      assertErrorBody(json);
    }
  });

  it('answers 400 when courtId is not a JSON number', async () => {
    const date = freshDate();
    for (const bad of [String(courtId), null, undefined, true]) {
      const body: Record<string, unknown> = { date, start: '08:00', name: 'T' };
      if (bad !== undefined) body.courtId = bad;
      const { status, json } = await api('POST', '/api/bookings', body);
      assert.equal(status, 400, `courtId ${JSON.stringify(bad)}`);
      assertErrorBody(json);
    }
  });

  it('answers 404 for booking an unknown court', async () => {
    const { status, json } = await api('POST', '/api/bookings', {
      courtId: 999999, date: freshDate(), start: '08:00', name: 'N',
    });
    assert.equal(status, 404);
    assertErrorBody(json);
  });
});

describe('cancellation', () => {
  it('deletes with 204, frees the slot and allows rebooking', async () => {
    const date = freshDate();
    const booked = await api('POST', '/api/bookings', { courtId, date, start: '15:00', name: 'C' });
    assert.equal(booked.status, 201);

    const del = await api('DELETE', `/api/bookings/${booked.json.id}`);
    assert.equal(del.status, 204);

    const { json } = await api('GET', `/api/slots?courtId=${courtId}&date=${date}`);
    const slot = json.find((s: any) => s.start === '15:00');
    assert.equal(slot.booked, false);
    assert.equal(slot.bookingId, null);

    const gone = await api('GET', `/api/bookings/${booked.json.id}`);
    assert.equal(gone.status, 404);
    assertErrorBody(gone.json);

    const again = await api('POST', '/api/bookings', { courtId, date, start: '15:00', name: 'D' });
    assert.equal(again.status, 201);
  });

  it('answers 404 for unknown booking ids', async () => {
    const del = await api('DELETE', '/api/bookings/999999');
    assert.equal(del.status, 404);
    assertErrorBody(del.json);

    const get = await api('GET', '/api/bookings/999999');
    assert.equal(get.status, 404);
    assertErrorBody(get.json);
  });

  it('answers 404 for non-numeric booking ids', async () => {
    for (const id of ['abc', '1.5', '-1', '0']) {
      const get = await api('GET', `/api/bookings/${id}`);
      assert.equal(get.status, 404, `GET ${id}`);
      assertErrorBody(get.json);
      const del = await api('DELETE', `/api/bookings/${id}`);
      assert.equal(del.status, 404, `DELETE ${id}`);
      assertErrorBody(del.json);
    }
  });

  it('answers 404 when deleting the same booking twice', async () => {
    const booked = await api('POST', '/api/bookings', { courtId, date: freshDate(), start: '20:00', name: 'E' });
    assert.equal(booked.status, 201);
    assert.equal((await api('DELETE', `/api/bookings/${booked.json.id}`)).status, 204);
    assert.equal((await api('DELETE', `/api/bookings/${booked.json.id}`)).status, 404);
  });
});