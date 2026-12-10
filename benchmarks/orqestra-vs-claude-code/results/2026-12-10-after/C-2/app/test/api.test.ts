import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { openDb } from '../src/db.ts';
import { createApp } from '../src/app.ts';

type Db = ReturnType<typeof openDb>;

interface ApiResponse {
  status: number;
  json: any;
}

let dir: string;
let db: Db;
let server: Server;
let baseUrl: string;

async function api(method: string, path: string, body?: unknown): Promise<ApiResponse> {
  const init: RequestInit = { method, headers: {} };
  if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' };
    init.body = JSON.stringify(body);
  }
  const res = await fetch(baseUrl + path, init);
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

function assertError(res: ApiResponse, status: number): void {
  assert.equal(res.status, status, `expected ${status}, got ${res.status}: ${JSON.stringify(res.json)}`);
  assert.equal(typeof res.json?.error, 'string');
}

async function newCourt(name: string): Promise<number> {
  const res = await api('POST', '/api/courts', { name });
  assert.equal(res.status, 201);
  return res.json.id;
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'padel-api-'));
  db = openDb(join(dir, 'padel.db'));
  const app = createApp(db);
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
});

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
    server.closeAllConnections();
  });
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('courts API', () => {
  test('POST /api/courts creates a court and GET lists it', async () => {
    const created = await api('POST', '/api/courts', { name: 'API Court' });
    assert.equal(created.status, 201);
    assert.equal(typeof created.json.id, 'number');
    assert.equal(created.json.name, 'API Court');

    const list = await api('GET', '/api/courts');
    assert.equal(list.status, 200);
    assert.ok(Array.isArray(list.json));
    assert.deepEqual(
      list.json.find((c: { id: number }) => c.id === created.json.id),
      { id: created.json.id, name: 'API Court' },
    );
  });

  test('POST /api/courts with missing, empty or too long name is 400', async () => {
    assertError(await api('POST', '/api/courts', {}), 400);
    assertError(await api('POST', '/api/courts', { name: '' }), 400);
    assertError(await api('POST', '/api/courts', { name: 'x'.repeat(51) }), 400);
  });
});

describe('slots API', () => {
  let courtId: number;
  const date = '2030-07-01';

  before(async () => {
    courtId = await newCourt('Slots Court');
  });

  test('GET /api/slots returns 14 slots in order', async () => {
    const res = await api('GET', `/api/slots?courtId=${courtId}&date=${date}`);
    assert.equal(res.status, 200);
    assert.equal(res.json.length, 14);
    assert.deepEqual(res.json[0], { courtId, date, start: '08:00', end: '09:00', booked: false, bookingId: null });
    assert.equal(res.json[13].start, '21:00');
    assert.equal(res.json[13].end, '22:00');
    const starts = res.json.map((s: { start: string }) => s.start);
    assert.deepEqual(starts, [...starts].sort());
  });

  test('GET /api/slots shows a booking', async () => {
    const b = await api('POST', '/api/bookings', { courtId, date, start: '18:00', name: 'Ana' });
    assert.equal(b.status, 201);
    const res = await api('GET', `/api/slots?courtId=${courtId}&date=${date}`);
    const slot = res.json.find((s: { start: string }) => s.start === '18:00');
    assert.equal(slot.booked, true);
    assert.equal(slot.bookingId, b.json.id);
  });

  test('GET /api/slots with missing courtId is 400', async () => {
    assertError(await api('GET', `/api/slots?date=${date}`), 400);
  });

  test('GET /api/slots with invalid or missing date is 400', async () => {
    assertError(await api('GET', `/api/slots?courtId=${courtId}`), 400);
    assertError(await api('GET', `/api/slots?courtId=${courtId}&date=2030-13-01`), 400);
    assertError(await api('GET', `/api/slots?courtId=${courtId}&date=2030-02-30`), 400);
    assertError(await api('GET', `/api/slots?courtId=${courtId}&date=abc`), 400);
  });

  test('GET /api/slots for an unknown court is 404', async () => {
    assertError(await api('GET', `/api/slots?courtId=999999&date=${date}`), 404);
  });
});

describe('bookings API', () => {
  let courtId: number;
  const date = '2030-08-01';

  before(async () => {
    courtId = await newCourt('Bookings Court');
  });

  test('POST, GET one, GET list return the booking shape', async () => {
    const created = await api('POST', '/api/bookings', { courtId, date, start: '08:00', name: 'Ana' });
    assert.equal(created.status, 201);
    const b = created.json;
    assert.equal(typeof b.id, 'number');
    assert.deepEqual(b, { id: b.id, courtId, date, start: '08:00', end: '09:00', name: 'Ana' });

    const one = await api('GET', `/api/bookings/${b.id}`);
    assert.equal(one.status, 200);
    assert.deepEqual(one.json, b);

    const list = await api('GET', '/api/bookings');
    assert.equal(list.status, 200);
    assert.deepEqual(list.json.find((x: { id: number }) => x.id === b.id), b);
  });

  test('double booking is 409', async () => {
    const first = await api('POST', '/api/bookings', { courtId, date, start: '09:00', name: 'Ana' });
    assert.equal(first.status, 201);
    assertError(await api('POST', '/api/bookings', { courtId, date, start: '09:00', name: 'Bo' }), 409);
  });

  test('concurrent requests for the same slot: exactly one wins', async () => {
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        api('POST', '/api/bookings', { courtId, date, start: '10:00', name: `P${i}` }),
      ),
    );
    const statuses = results.map((r) => r.status).sort();
    assert.deepEqual(statuses, [201, 409, 409, 409, 409]);
  });

  test('cancelling frees the slot', async () => {
    const created = await api('POST', '/api/bookings', { courtId, date, start: '11:00', name: 'Ana' });
    assert.equal(created.status, 201);
    const id = created.json.id;

    const del = await api('DELETE', `/api/bookings/${id}`);
    assert.equal(del.status, 204);
    assert.equal(del.json, null);

    assertError(await api('GET', `/api/bookings/${id}`), 404);
    const slots = await api('GET', `/api/slots?courtId=${courtId}&date=${date}`);
    const slot = slots.json.find((s: { start: string }) => s.start === '11:00');
    assert.equal(slot.booked, false);
    assert.equal(slot.bookingId, null);

    const again = await api('POST', '/api/bookings', { courtId, date, start: '11:00', name: 'Bo' });
    assert.equal(again.status, 201);
  });

  test('POST /api/bookings name missing, empty or too long is 400', async () => {
    assertError(await api('POST', '/api/bookings', { courtId, date, start: '12:00' }), 400);
    assertError(await api('POST', '/api/bookings', { courtId, date, start: '12:00', name: '' }), 400);
    assertError(await api('POST', '/api/bookings', { courtId, date, start: '12:00', name: 'n'.repeat(51) }), 400);
  });

  test('POST /api/bookings invalid date is 400', async () => {
    for (const d of ['', '2030-8-01', '2030-02-30', 'soon']) {
      assertError(await api('POST', '/api/bookings', { courtId, date: d, start: '12:00', name: 'Ana' }), 400);
    }
  });

  test('POST /api/bookings start not a slot start is 400', async () => {
    for (const start of ['07:00', '22:00', '12:30', '9:00']) {
      assertError(await api('POST', '/api/bookings', { courtId, date, start, name: 'Ana' }), 400);
    }
  });

  test('POST /api/bookings unknown court is 404', async () => {
    assertError(await api('POST', '/api/bookings', { courtId: 999999, date, start: '12:00', name: 'Ana' }), 404);
  });

  test('GET and DELETE unknown booking are 404', async () => {
    assertError(await api('GET', '/api/bookings/999999'), 404);
    assertError(await api('DELETE', '/api/bookings/999999'), 404);
  });
});