import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';

import {
  openDatabase,
  listCourts,
  createBooking,
  deleteBooking,
  getBooking,
  listSlots,
  SlotTakenError,
} from '../src/db.ts';
import type { Booking, Court, Slot } from '../src/db.ts';
import { isValidDate, isValidStart, validateName, SLOT_STARTS } from '../src/validation.ts';
import { createApp } from '../src/app.ts';

const ALL_STARTS = [
  '08:00', '09:00', '10:00', '11:00', '12:00', '13:00', '14:00',
  '15:00', '16:00', '17:00', '18:00', '19:00', '20:00', '21:00',
];

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

describe('validation', () => {
  it('isValidDate accepts real YYYY-MM-DD dates', () => {
    assert.equal(isValidDate('2026-03-01'), true);
    assert.equal(isValidDate('2024-02-29'), true);
  });

  it('isValidDate rejects impossible dates, bad formats and non-strings', () => {
    assert.equal(isValidDate('2026-02-30'), false);
    assert.equal(isValidDate('2025-13-01'), false);
    assert.equal(isValidDate('2026-3-1'), false);
    assert.equal(isValidDate('abc'), false);
    assert.equal(isValidDate(undefined), false);
  });

  it('isValidStart accepts all 14 slot starts', () => {
    assert.equal(ALL_STARTS.length, 14);
    for (const start of ALL_STARTS) {
      assert.equal(isValidStart(start), true, `expected ${start} to be valid`);
    }
  });

  it('isValidStart rejects times outside the slot list', () => {
    assert.equal(isValidStart('07:00'), false);
    assert.equal(isValidStart('22:00'), false);
    assert.equal(isValidStart('08:30'), false);
    assert.equal(isValidStart(undefined), false);
  });

  it('validateName rejects empty, blank, non-string and too long names', () => {
    assert.equal(validateName(''), null);
    assert.equal(validateName('   '), null);
    assert.equal(validateName(42), null);
    assert.equal(validateName(null), null);
    assert.equal(validateName(undefined), null);
    assert.equal(validateName('a'.repeat(51)), null);
  });

  it('validateName accepts 50 characters and trims', () => {
    const fifty = 'b'.repeat(50);
    assert.equal(validateName(fifty), fifty);
    assert.equal(validateName('  Anna  '), 'Anna');
  });
});

// ---------------------------------------------------------------------------
// Data layer
// ---------------------------------------------------------------------------

describe('data layer (in-memory database)', () => {
  let db: DatabaseSync;

  before(() => {
    db = openDatabase(':memory:');
  });

  after(() => {
    db.close();
  });

  it('seeds exactly three courts on a fresh database', () => {
    const courts: Court[] = listCourts(db);
    assert.deepEqual(
      courts.map((c) => c.name),
      ['Court 1', 'Court 2', 'Court 3'],
    );
  });

  it('rejects a second booking of the same slot with SlotTakenError', () => {
    const first = createBooking(db, { courtId: 1, date: '2026-04-01', start: '10:00', name: 'Anna' });
    assert.equal(typeof first.id, 'number');
    assert.equal(first.end, '11:00');
    assert.throws(
      () => createBooking(db, { courtId: 1, date: '2026-04-01', start: '10:00', name: 'Bo' }),
      (err: unknown) => err instanceof SlotTakenError,
    );
  });

  it('allows the same start on another court or another date', () => {
    const otherCourt = createBooking(db, { courtId: 2, date: '2026-04-01', start: '10:00', name: 'Cia' });
    const otherDate = createBooking(db, { courtId: 1, date: '2026-04-02', start: '10:00', name: 'Dan' });
    assert.equal(otherCourt.courtId, 2);
    assert.equal(otherDate.date, '2026-04-02');
  });

  it('deleteBooking frees the slot and returns false for an unknown id', () => {
    const b = createBooking(db, { courtId: 3, date: '2026-04-03', start: '15:00', name: 'Eva' });
    assert.equal(deleteBooking(db, b.id), true);
    assert.equal(getBooking(db, b.id), undefined);
    assert.equal(deleteBooking(db, b.id), false);
    assert.equal(deleteBooking(db, 999999), false);
    const again = createBooking(db, { courtId: 3, date: '2026-04-03', start: '15:00', name: 'Fia' });
    assert.equal(again.name, 'Fia');
  });

  it('listSlots returns the 14 slots in order with booked and bookingId set', () => {
    const b = createBooking(db, { courtId: 1, date: '2026-04-05', start: '12:00', name: 'Gus' });
    const slots: Slot[] = listSlots(db, 1, '2026-04-05');
    assert.equal(slots.length, 14);
    assert.deepEqual(slots.map((s) => s.start), ALL_STARTS);
    assert.deepEqual(slots.map((s) => s.start), [...SLOT_STARTS]);
    assert.equal(slots[0]?.end, '09:00');
    assert.equal(slots[13]?.end, '22:00');
    for (const slot of slots) {
      assert.equal(slot.courtId, 1);
      assert.equal(slot.date, '2026-04-05');
      if (slot.start === '12:00') {
        assert.equal(slot.booked, true);
        assert.equal(slot.bookingId, b.id);
      } else {
        assert.equal(slot.booked, false);
        assert.equal(slot.bookingId, null);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------

describe('persistence (file database)', () => {
  let dir = '';

  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'padel-test-'));
  });

  after(() => {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Cleanup of the temp folder is best effort (Windows may hold WAL files briefly).
    }
  });

  it('keeps bookings after close and reopen, and does not re-seed courts', () => {
    const file = join(dir, 'nested', 'padel.db');

    const first = openDatabase(file);
    assert.equal(listCourts(first).length, 3);
    const booking = createBooking(first, { courtId: 2, date: '2026-05-01', start: '18:00', name: 'Hanna' });
    first.close();

    const second = openDatabase(file);
    try {
      assert.equal(listCourts(second).length, 3, 'courts must not be seeded again');
      const found = getBooking(second, booking.id);
      assert.deepEqual(found, booking);
      assert.throws(
        () => createBooking(second, { courtId: 2, date: '2026-05-01', start: '18:00', name: 'Ivar' }),
        (err: unknown) => err instanceof SlotTakenError,
      );
    } finally {
      second.close();
    }
  });
});

// ---------------------------------------------------------------------------
// HTTP API
// ---------------------------------------------------------------------------

type Reply = { status: number; data: unknown; type: string };

describe('HTTP API', () => {
  let db: DatabaseSync;
  let server: Server;
  let baseUrl = '';

  async function call(method: string, path: string, body?: unknown, rawBody?: string): Promise<Reply> {
    const payload = rawBody ?? (body === undefined ? null : JSON.stringify(body));
    const res = await fetch(baseUrl + path, {
      method,
      headers: { 'content-type': 'application/json' },
      body: payload,
    });
    const text = await res.text();
    const data: unknown = text.length > 0 ? JSON.parse(text) : null;
    return { status: res.status, data, type: res.headers.get('content-type') ?? '' };
  }

  function assertError(reply: Reply, status: number): void {
    assert.equal(reply.status, status);
    assert.match(reply.type, /application\/json/);
    const d = reply.data as { error?: unknown } | null;
    assert.equal(typeof d?.error, 'string');
  }

  const validBooking = { courtId: 1, date: '2026-06-01', start: '09:00', name: 'Anna' };

  before(async () => {
    db = openDatabase(':memory:');
    server = createApp(db).listen(0);
    await once(server, 'listening');
    const { port } = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  });

  it('GET /api/courts answers 200 with the courts', async () => {
    const r = await call('GET', '/api/courts');
    assert.equal(r.status, 200);
    const courts = r.data as Court[];
    assert.ok(Array.isArray(courts));
    assert.equal(courts.length, 3);
    assert.deepEqual(courts[0], { id: 1, name: 'Court 1' });
  });

  it('POST /api/courts answers 201 for a valid name and 400 for 51 characters', async () => {
    const ok = await call('POST', '/api/courts', { name: '  Center court  ' });
    assert.equal(ok.status, 201);
    const court = ok.data as Court;
    assert.equal(court.name, 'Center court');
    assert.equal(typeof court.id, 'number');

    assertError(await call('POST', '/api/courts', { name: 'x'.repeat(51) }), 400);
    assertError(await call('POST', '/api/courts', {}), 400);
  });

  it('POST /api/bookings answers 201 with the full booking shape', async () => {
    const r = await call('POST', '/api/bookings', validBooking);
    assert.equal(r.status, 201);
    const b = r.data as Booking;
    assert.equal(typeof b.id, 'number');
    assert.deepEqual(
      { courtId: b.courtId, date: b.date, start: b.start, end: b.end, name: b.name },
      { courtId: 1, date: '2026-06-01', start: '09:00', end: '10:00', name: 'Anna' },
    );
  });

  it('POST /api/bookings answers 409 for an already booked slot', async () => {
    assertError(await call('POST', '/api/bookings', { ...validBooking, name: 'Bo' }), 409);
  });

  it('POST /api/bookings answers 400 for invalid input', async () => {
    const base = { courtId: 1, date: '2026-06-02', start: '10:00', name: 'Cia' };
    assertError(await call('POST', '/api/bookings', { courtId: 1, date: '2026-06-02', start: '10:00' }), 400);
    assertError(await call('POST', '/api/bookings', { ...base, name: '   ' }), 400);
    assertError(await call('POST', '/api/bookings', { ...base, name: 'n'.repeat(51) }), 400);
    assertError(await call('POST', '/api/bookings', { ...base, date: '2026-02-30' }), 400);
    assertError(await call('POST', '/api/bookings', { ...base, date: '2026-6-2' }), 400);
    assertError(await call('POST', '/api/bookings', { ...base, start: '22:00' }), 400);
    assertError(await call('POST', '/api/bookings', { ...base, start: '08:30' }), 400);
  });

  it('POST /api/bookings answers 404 for an unknown court', async () => {
    assertError(await call('POST', '/api/bookings', { ...validBooking, courtId: 999 }), 404);
  });

  it('POST with malformed JSON answers 400 with a JSON error', async () => {
    assertError(await call('POST', '/api/bookings', undefined, '{"courtId": 1,'), 400);
  });

  it('GET /api/slots returns 14 slots and validates its query', async () => {
    const r = await call('GET', '/api/slots?courtId=1&date=2026-06-01');
    assert.equal(r.status, 200);
    const slots = r.data as Slot[];
    assert.equal(slots.length, 14);
    assert.deepEqual(slots.map((s) => s.start), ALL_STARTS);
    const nine = slots.find((s) => s.start === '09:00');
    assert.equal(nine?.booked, true);
    assert.equal(typeof nine?.bookingId, 'number');

    assertError(await call('GET', '/api/slots?date=2026-06-01'), 400);
    assertError(await call('GET', '/api/slots?courtId=1&date=2026-02-30'), 400);
    assertError(await call('GET', '/api/slots?courtId=999&date=2026-06-01'), 404);
  });

  it('GET and DELETE /api/bookings/:id answer 404 for unknown ids', async () => {
    assertError(await call('GET', '/api/bookings/999999'), 404);
    assertError(await call('DELETE', '/api/bookings/999999'), 404);
    assertError(await call('GET', '/api/bookings/abc'), 404);
  });

  it('DELETE /api/bookings/:id answers 204, frees the slot, then 404', async () => {
    const created = await call('POST', '/api/bookings', { courtId: 2, date: '2026-06-03', start: '20:00', name: 'Dan' });
    assert.equal(created.status, 201);
    const id = (created.data as Booking).id;

    const got = await call('GET', `/api/bookings/${id}`);
    assert.equal(got.status, 200);
    assert.equal((got.data as Booking).id, id);

    const del = await call('DELETE', `/api/bookings/${id}`);
    assert.equal(del.status, 204);
    assert.equal(del.data, null);

    assertError(await call('DELETE', `/api/bookings/${id}`), 404);
    assertError(await call('GET', `/api/bookings/${id}`), 404);

    const rebook = await call('POST', '/api/bookings', { courtId: 2, date: '2026-06-03', start: '20:00', name: 'Eva' });
    assert.equal(rebook.status, 201);
  });

  it('two simultaneous POSTs for the same slot give exactly one 201 and one 409', async () => {
    const body = { courtId: 3, date: '2026-06-04', start: '14:00', name: 'Racer' };
    const replies = await Promise.all([
      call('POST', '/api/bookings', body),
      call('POST', '/api/bookings', { ...body, name: 'Other racer' }),
    ]);
    assert.deepEqual(replies.map((r) => r.status).sort((a, b) => a - b), [201, 409]);

    const all = await call('GET', '/api/bookings');
    assert.equal(all.status, 200);
    const matching = (all.data as Booking[]).filter(
      (b) => b.courtId === 3 && b.date === '2026-06-04' && b.start === '14:00',
    );
    assert.equal(matching.length, 1);
  });
});