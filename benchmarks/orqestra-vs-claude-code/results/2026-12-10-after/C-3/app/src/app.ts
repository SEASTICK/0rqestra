import express from 'express';
import type { Request, Response, NextFunction, Express } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { SLOT_STARTS } from './db.ts';

const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));
const MAX_NAME = 50;

interface CourtRow {
  id: number;
  name: string;
}

interface BookingRow {
  id: number;
  court_id: number;
  date: string;
  start: string;
  name: string;
}

export interface Booking {
  id: number;
  courtId: number;
  date: string;
  start: string;
  end: string;
  name: string;
}

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function slotEnd(start: string): string {
  const hour = Number(start.slice(0, 2)) + 1;
  return `${String(hour).padStart(2, '0')}:00`;
}

/** True only for a real calendar date written as YYYY-MM-DD. */
export function isValidDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function isSlotStart(value: unknown): value is string {
  return typeof value === 'string' && (SLOT_STARTS as readonly string[]).includes(value);
}

/** Returns the trimmed name or throws 400. */
function validName(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new HttpError(400, `${label} is required`);
  }
  const name = value.trim();
  if (name.length > MAX_NAME) {
    throw new HttpError(400, `${label} must be at most ${MAX_NAME} characters`);
  }
  return name;
}

/** Parses a path/query id; returns null if it is not a positive integer. */
function parseId(value: unknown): number | null {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function bodyOf(req: Request): Record<string, unknown> {
  const body: unknown = req.body;
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'Request body must be a JSON object');
  }
  return body as Record<string, unknown>;
}

function isUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { errcode?: number; message?: string };
  // 2067 = SQLITE_CONSTRAINT_UNIQUE, 1555 = SQLITE_CONSTRAINT_PRIMARYKEY
  if (e.errcode === 2067 || e.errcode === 1555) return true;
  return typeof e.message === 'string' && e.message.includes('UNIQUE constraint failed');
}

function toBooking(row: BookingRow): Booking {
  return {
    id: Number(row.id),
    courtId: Number(row.court_id),
    date: row.date,
    start: row.start,
    end: slotEnd(row.start),
    name: row.name,
  };
}

export function createApp(db: DatabaseSync): Express {
  const stmt = {
    listCourts: db.prepare('SELECT id, name FROM courts ORDER BY id'),
    getCourt: db.prepare('SELECT id, name FROM courts WHERE id = ?'),
    insertCourt: db.prepare('INSERT INTO courts (name) VALUES (?)'),
    slotBookings: db.prepare('SELECT id, start FROM bookings WHERE court_id = ? AND date = ?'),
    listBookings: db.prepare(
      'SELECT id, court_id, date, start, name FROM bookings ORDER BY date, start, court_id, id',
    ),
    getBooking: db.prepare('SELECT id, court_id, date, start, name FROM bookings WHERE id = ?'),
    insertBooking: db.prepare(
      'INSERT INTO bookings (court_id, date, start, name) VALUES (?, ?, ?, ?)',
    ),
    deleteBooking: db.prepare('DELETE FROM bookings WHERE id = ?'),
  };

  const courtExists = (id: number): boolean => stmt.getCourt.get(id) !== undefined;

  const app = express();
  app.use(express.json());

  // ---- Courts ----
  app.get('/api/courts', (_req: Request, res: Response) => {
    const rows = stmt.listCourts.all() as unknown as CourtRow[];
    res.status(200).json(rows.map((r) => ({ id: Number(r.id), name: r.name })));
  });

  app.post('/api/courts', (req: Request, res: Response) => {
    const name = validName(bodyOf(req).name, 'name');
    const result = stmt.insertCourt.run(name);
    res.status(201).json({ id: Number(result.lastInsertRowid), name });
  });

  // ---- Slots ----
  app.get('/api/slots', (req: Request, res: Response) => {
    const { courtId: rawCourtId, date } = req.query;
    if (rawCourtId === undefined || rawCourtId === '') {
      throw new HttpError(400, 'courtId is required');
    }
    const courtId = parseId(rawCourtId);
    if (courtId === null) throw new HttpError(400, 'courtId must be a positive integer');
    if (!isValidDate(date)) throw new HttpError(400, 'date must be a valid YYYY-MM-DD date');
    if (!courtExists(courtId)) throw new HttpError(404, 'Court not found');

    const rows = stmt.slotBookings.all(courtId, date) as unknown as { id: number; start: string }[];
    const byStart = new Map(rows.map((r) => [r.start, Number(r.id)]));
    res.status(200).json(
      SLOT_STARTS.map((start) => {
        const bookingId = byStart.get(start) ?? null;
        return {
          courtId,
          date,
          start,
          end: slotEnd(start),
          booked: bookingId !== null,
          bookingId,
        };
      }),
    );
  });

  // ---- Bookings ----
  app.get('/api/bookings', (_req: Request, res: Response) => {
    const rows = stmt.listBookings.all() as unknown as BookingRow[];
    res.status(200).json(rows.map(toBooking));
  });

  app.get('/api/bookings/:id', (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    const row = id === null ? undefined : (stmt.getBooking.get(id) as unknown as BookingRow | undefined);
    if (!row) throw new HttpError(404, 'Booking not found');
    res.status(200).json(toBooking(row));
  });

  app.post('/api/bookings', (req: Request, res: Response) => {
    const body = bodyOf(req);
    const { courtId, date, start } = body;
    if (typeof courtId !== 'number' || !Number.isSafeInteger(courtId) || courtId <= 0) {
      throw new HttpError(400, 'courtId must be a positive integer');
    }
    if (!isValidDate(date)) throw new HttpError(400, 'date must be a valid YYYY-MM-DD date');
    if (!isSlotStart(start)) {
      throw new HttpError(400, `start must be one of ${SLOT_STARTS.join(', ')}`);
    }
    const name = validName(body.name, 'name');
    if (!courtExists(courtId)) throw new HttpError(404, 'Court not found');

    let result;
    try {
      result = stmt.insertBooking.run(courtId, date, start, name);
    } catch (err) {
      if (isUniqueViolation(err)) throw new HttpError(409, 'Slot already booked');
      throw err;
    }
    res.status(201).json({
      id: Number(result.lastInsertRowid),
      courtId,
      date,
      start,
      end: slotEnd(start),
      name,
    } satisfies Booking);
  });

  app.delete('/api/bookings/:id', (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    const changes = id === null ? 0 : Number(stmt.deleteBooking.run(id).changes);
    if (changes === 0) throw new HttpError(404, 'Booking not found');
    res.status(204).end();
  });

  // Unknown API routes answer JSON, not HTML.
  app.use('/api', (_req: Request, _res: Response) => {
    throw new HttpError(404, 'Not found');
  });

  // ---- Frontend ----
  app.get('/', (_req: Request, res: Response) => {
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
  });
  app.use(express.static(PUBLIC_DIR));

  // ---- Errors: always JSON { error } ----
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    const e = err as { type?: string; status?: number; statusCode?: number; message?: string };
    if (e?.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'Invalid JSON' });
      return;
    }
    const status = e?.status ?? e?.statusCode;
    if (typeof status === 'number' && status >= 400 && status < 500) {
      res.status(status).json({ error: e.message || 'Bad request' });
      return;
    }
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}