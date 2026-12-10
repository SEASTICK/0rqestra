import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import { createApp } from '../src/app.ts';
import { openDb } from '../src/db.ts';

const DATE = '2030-06-15';
const SLOT_STARTS = Array.from({ length: 14 }, (_, i) => `${String(8 + i).padStart(2, '0')}:00`);

interface Ctx {
  server: Server;
  db: DatabaseSync;
  base: string;
}

interface ApiResponse {
  status: number;
  contentType: string | null;
  text: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
}

async function startServer(db: DatabaseSync): Promise<Ctx> {
  const app = createApp(db);
  const server = app.listen(0);
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return { server, db, base: `http://127.0.0.1:${port}` };
}

async function stopServer(ctx: Ctx): Promise<void> {
  ctx.server.closeAllConnections();
  await new Promise<void>((resolve, reject) => {
    ctx.server.close((err) => (err ? reject(err) : resolve()));
  });
  ctx.db.close();
}

async function call(
  base: string,
  method: string,
  path: string,
  body?: unknown,
  rawBody?: string,
): Promise<ApiResponse> {
  const init: RequestInit = { method, headers: {} };
  if (rawBody !== undefined) {
    init.headers = { 'Content-Type': 'application/json' };
    init.body = rawBody;
  } else if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' };
    init.body = JSON.stringify(body);
  }
  const res = await fetch(base + path, init);
  const text = await res.text();
  const contentType = res.headers.get('content-type');
  let parsed: unknown = undefined;
  if (text.length > 0 && contentType !== null && contentType.includes('application/json')) {
    parsed = JSON.parse(text);
  }
  return { status: res.status, contentType, text, body: parsed };
}

function assertError(res: ApiResponse, status: number): void {
  assert.equal(res.status, status, `expected ${status}, got ${res.status}: ${res.text}`);
  assert.ok(res.contentType?.includes('application/json'), 'error must be JSON');
  assert.equal(typeof res.body?.error, 'string', 'error body must be { error: string }');
  assert.ok(res.body.error.length > 0, 'error message must not be empty');
}

let ctx: Ctx;

async function api(method: string, path: string, body?: unknown): Promise<ApiResponse> {
  return call(ctx.base, method, path, body);
}

async function book(overrides: Record<string, unknown> = {}): Promise<ApiResponse> {
  return api('POST', '/api/bookings', {
    courtId: 1,
    date: DATE,
    start: '10:00',
    name: 'Alice',
    ...overrides,
  });
}

describe('API', () => {
  beforeEach(async () => {
    ctx = await startServer(openDb(':memory:'));
  });

  afterEach(async () => {
    await stopServer(ctx);
  });

  describe('GET /api/courts', () => {
    test('200 with the three seeded courts', async () => {
      const res = await api('GET', '/api/courts');
      assert.equal(res.status, 200);
      assert.ok(Array.isArray(res.body));
      assert.equal(res.body.length, 3);
      assert.deepEqual(
        res.body.map((c: { name: string }) => c.name),
        ['Court 1', 'Court 2', 'Court 3'],
      );
      for (const court of res.body) {
        assert.equal(typeof court.id, 'number');
        assert.equal(typeof court.name, 'string');
        assert.deepEqual(Object.keys(court).sort(), ['id', 'name']);
      }
    });
  });

  describe('POST /api/courts', () => {
    test('201 with { id, name } and the court is listed afterwards', async () => {
      const res = await api('POST', '/api/courts', { name: 'Center Court' });
      assert.equal(res.status, 201);
      assert.equal(typeof res.body.id, 'number');
      assert.equal(res.body.name, 'Center Court');

      const list = await api('GET', '/api/courts');
      assert.equal(list.body.length, 4);
      assert.deepEqual(
        list.body.find((c: { id: number }) => c.id === res.body.id),
        { id: res.body.id, name: 'Center Court' },
      );
    });

    test('201 for a name of exactly 50 characters', async () => {
      const res = await api('POST', '/api/courts', { name: 'x'.repeat(50) });
      assert.equal(res.status, 201);
      assert.equal(res.body.name, 'x'.repeat(50));
    });

    test('400 when name is missing', async () => {
      assertError(await api('POST', '/api/courts', {}), 400);
    });

    test('400 when there is no body at all', async () => {
      assertError(await api('POST', '/api/courts'), 400);
    });

    test('400 when name is empty', async () => {
      assertError(await api('POST', '/api/courts', { name: '' }), 400);
    });

    test('400 when name is only whitespace', async () => {
      assertError(await api('POST', '/api/courts', { name: '   ' }), 400);
    });

    test('400 when name is over 50 characters', async () => {
      assertError(await api('POST', '/api/courts', { name: 'x'.repeat(51) }), 400);
    });

    test('400 when name is not a string', async () => {
      assertError(await api('POST', '/api/courts', { name: 42 }), 400);
    });

    test('400 for malformed JSON', async () => {
      assertError(await call(ctx.base, 'POST', '/api/courts', undefined, '{"name":'), 400);
    });

    test('invalid courts are not stored', async () => {
      await api('POST', '/api/courts', { name: '' });
      await api('POST', '/api/courts', { name: 'x'.repeat(51) });
      const list = await api('GET', '/api/courts');
      assert.equal(list.body.length, 3);
    });
  });

  describe('GET /api/slots', () => {
    test('200 with the 14 free slots in time order', async () => {
      const res = await api('GET', `/api/slots?courtId=1&date=${DATE}`);
      assert.equal(res.status, 200);
      assert.ok(Array.isArray(res.body));
      assert.equal(res.body.length, 14);
      assert.deepEqual(
        res.body.map((s: { start: string }) => s.start),
        SLOT_STARTS,
      );
      assert.deepEqual(res.body[0], {
        courtId: 1,
        date: DATE,
        start: '08:00',
        end: '09:00',
        booked: false,
        bookingId: null,
      });
      assert.equal(res.body[13].start, '21:00');
      assert.equal(res.body[13].end, '22:00');
      for (const slot of res.body) {
        assert.equal(slot.booked, false);
        assert.equal(slot.bookingId, null);
      }
    });

    test('shows a booked slot with its bookingId, only on that court and date', async () => {
      const created = await book({ start: '12:00' });
      assert.equal(created.status, 201);

      const res = await api('GET', `/api/slots?courtId=1&date=${DATE}`);
      assert.equal(res.status, 200);
      const slot = res.body.find((s: { start: string }) => s.start === '12:00');
      assert.equal(slot.booked, true);
      assert.equal(slot.bookingId, created.body.id);
      const others = res.body.filter((s: { start: string }) => s.start !== '12:00');
      assert.ok(others.every((s: { booked: boolean }) => s.booked === false));

      const otherCourt = await api('GET', `/api/slots?courtId=2&date=${DATE}`);
      assert.ok(otherCourt.body.every((s: { booked: boolean }) => s.booked === false));

      const otherDate = await api('GET', '/api/slots?courtId=1&date=2030-06-16');
      assert.ok(otherDate.body.every((s: { booked: boolean }) => s.booked === false));
    });

    test('400 when courtId is missing', async () => {
      assertError(await api('GET', `/api/slots?date=${DATE}`), 400);
    });

    test('400 when courtId is empty', async () => {
      assertError(await api('GET', `/api/slots?courtId=&date=${DATE}`), 400);
    });

    test('400 when date is missing', async () => {
      assertError(await api('GET', '/api/slots?courtId=1'), 400);
    });

    test('400 when date is not YYYY-MM-DD', async () => {
      for (const date of ['15-06-2030', '2030-6-15', '2030/06/15', 'tomorrow', '']) {
        assertError(await api('GET', `/api/slots?courtId=1&date=${encodeURIComponent(date)}`), 400);
      }
    });

    test('400 when date is not a real calendar date', async () => {
      for (const date of ['2030-13-01', '2030-02-30', '2030-00-10', '2030-04-31']) {
        assertError(await api('GET', `/api/slots?courtId=1&date=${date}`), 400);
      }
    });

    test('404 when the court does not exist', async () => {
      assertError(await api('GET', `/api/slots?courtId=9999&date=${DATE}`), 404);
    });
  });

  describe('POST /api/bookings', () => {
    test('201 with { id, courtId, date, start, end, name }', async () => {
      const res = await book({ courtId: 2, start: '21:00', name: 'Bob' });
      assert.equal(res.status, 201);
      assert.equal(typeof res.body.id, 'number');
      assert.deepEqual(res.body, {
        id: res.body.id,
        courtId: 2,
        date: DATE,
        start: '21:00',
        end: '22:00',
        name: 'Bob',
      });
    });

    test('accepts every one of the 14 slot starts', async () => {
      for (const start of SLOT_STARTS) {
        const res = await book({ start });
        assert.equal(res.status, 201, `start ${start}: ${res.text}`);
      }
    });

    test('409 when the slot is already booked', async () => {
      assert.equal((await book()).status, 201);
      const res = await book({ name: 'Someone else' });
      assertError(res, 409);

      const all = await api('GET', '/api/bookings');
      assert.equal(all.body.length, 1);
      assert.equal(all.body[0].name, 'Alice');
    });

    test('two simultaneous requests for one slot: exactly one 201 and one 409', async () => {
      const results = await Promise.all([book({ name: 'First' }), book({ name: 'Second' })]);
      const statuses = results.map((r) => r.status).sort();
      assert.deepEqual(statuses, [201, 409]);
      const all = await api('GET', '/api/bookings');
      assert.equal(all.body.length, 1);
    });

    test('the same start on another court or another date is not a conflict', async () => {
      assert.equal((await book()).status, 201);
      assert.equal((await book({ courtId: 2 })).status, 201);
      assert.equal((await book({ date: '2030-06-16' })).status, 201);
    });

    test('400 when name is missing', async () => {
      assertError(await book({ name: undefined }), 400);
    });

    test('400 when name is empty or whitespace', async () => {
      assertError(await book({ name: '' }), 400);
      assertError(await book({ name: '   ' }), 400);
    });

    test('400 when name is over 50 characters', async () => {
      assertError(await book({ name: 'x'.repeat(51) }), 400);
    });

    test('201 when name is exactly 50 characters', async () => {
      const res = await book({ name: 'x'.repeat(50) });
      assert.equal(res.status, 201);
    });

    test('400 when date is missing or invalid', async () => {
      assertError(await book({ date: undefined }), 400);
      assertError(await book({ date: '2030-02-30' }), 400);
      assertError(await book({ date: '15/06/2030' }), 400);
    });

    test('400 when start is not one of the 14 slot starts', async () => {
      for (const start of ['07:00', '22:00', '08:30', '8:00', '10', '', undefined]) {
        assertError(await book({ start }), 400);
      }
    });

    test('400 when courtId is missing or not a number', async () => {
      assertError(await book({ courtId: undefined }), 400);
      assertError(await book({ courtId: 'abc' }), 400);
      assertError(await book({ courtId: -1 }), 400);
    });

    test('400 when there is no body at all', async () => {
      assertError(await api('POST', '/api/bookings'), 400);
    });

    test('400 for malformed JSON', async () => {
      assertError(await call(ctx.base, 'POST', '/api/bookings', undefined, '{oops'), 400);
    });

    test('404 when the court does not exist', async () => {
      assertError(await book({ courtId: 9999 }), 404);
    });

    test('rejected bookings are not stored', async () => {
      await book({ name: '' });
      await book({ courtId: 9999 });
      await book({ start: '07:00' });
      const all = await api('GET', '/api/bookings');
      assert.deepEqual(all.body, []);
    });
  });

  describe('GET /api/bookings', () => {
    test('200 with an empty list on a fresh database', async () => {
      const res = await api('GET', '/api/bookings');
      assert.equal(res.status, 200);
      assert.deepEqual(res.body, []);
    });

    test('200 with all bookings in the booking shape', async () => {
      const a = await book({ start: '09:00', name: 'Alice' });
      const b = await book({ courtId: 3, start: '15:00', name: 'Bob' });
      const res = await api('GET', '/api/bookings');
      assert.equal(res.status, 200);
      assert.equal(res.body.length, 2);
      const byId = new Map(res.body.map((x: { id: number }) => [x.id, x]));
      assert.deepEqual(byId.get(a.body.id), a.body);
      assert.deepEqual(byId.get(b.body.id), b.body);
    });
  });

  describe('GET /api/bookings/:id', () => {
    test('200 with the booking', async () => {
      const created = await book();
      const res = await api('GET', `/api/bookings/${created.body.id}`);
      assert.equal(res.status, 200);
      assert.deepEqual(res.body, created.body);
    });

    test('404 for an unknown id', async () => {
      assertError(await api('GET', '/api/bookings/9999'), 404);
    });

    test('404 for a non-numeric id', async () => {
      assertError(await api('GET', '/api/bookings/abc'), 404);
    });
  });

  describe('DELETE /api/bookings/:id', () => {
    test('204 with no body, and the slot is free again', async () => {
      const created = await book();
      const res = await api('DELETE', `/api/bookings/${created.body.id}`);
      assert.equal(res.status, 204, `expected 204, got ${res.status}: ${res.text}`);
      assert.equal(res.text, '');

      assertError(await api('GET', `/api/bookings/${created.body.id}`), 404);

      const slots = await api('GET', `/api/slots?courtId=1&date=${DATE}`);
      const slot = slots.body.find((s: { start: string }) => s.start === '10:00');
      assert.equal(slot.booked, false);
      assert.equal(slot.bookingId, null);

      assert.equal((await book({ name: 'Rebooker' })).status, 201);
    });

    test('404 for an unknown id', async () => {
      assertError(await api('DELETE', '/api/bookings/9999'), 404);
    });

    test('404 for a non-numeric id', async () => {
      assertError(await api('DELETE', '/api/bookings/abc'), 404);
    });

    test('404 when deleting the same booking twice', async () => {
      const created = await book();
      await api('DELETE', `/api/bookings/${created.body.id}`);
      assertError(await api('DELETE', `/api/bookings/${created.body.id}`), 404);
    });
  });

  describe('unknown API routes', () => {
    test('404 with a JSON error', async () => {
      assertError(await api('GET', '/api/nope'), 404);
    });
  });
});

describe('persistence', () => {
  test('bookings survive a server restart and courts are not seeded twice', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'padel-api-'));
    const file = join(dir, 'data', 'padel.db');
    try {
      const first = await startServer(openDb(file));
      let created: ApiResponse;
      try {
        created = await call(first.base, 'POST', '/api/bookings', {
          courtId: 1,
          date: DATE,
          start: '18:00',
          name: 'Persistent',
        });
        assert.equal(created.status, 201);
      } finally {
        await stopServer(first);
      }

      const second = await startServer(openDb(file));
      try {
        const res = await call(second.base, 'GET', `/api/bookings/${created.body.id}`);
        assert.equal(res.status, 200);
        assert.deepEqual(res.body, created.body);

        const courts = await call(second.base, 'GET', '/api/courts');
        assert.equal(courts.body.length, 3);
      } finally {
        await stopServer(second);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});