import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  isValidDate,
  isValidStart,
  parseId,
  slotEnd,
  SLOT_STARTS,
  validateName,
} from './validation.ts';

export type Db = DatabaseSync;

export type Court = { id: number; name: string };

export type Booking = {
  id: number;
  courtId: number;
  date: string;
  start: string;
  end: string;
  name: string;
};

export type Slot = {
  courtId: number;
  date: string;
  start: string;
  end: string;
  booked: boolean;
  bookingId: number | null;
};

export type Result<T> =
  | { ok: true; value: T }
  | { ok: false; status: 400 | 404 | 409; error: string };

export type BookingInput = {
  courtId: unknown;
  date: unknown;
  start: unknown;
  name: unknown;
};

type CourtRow = { id: number | bigint; name: string };
type BookingRow = {
  id: number | bigint;
  court_id: number | bigint;
  date: string;
  start: string;
  name: string;
};

function toCourt(row: CourtRow): Court {
  return { id: Number(row.id), name: String(row.name) };
}

function toBooking(row: BookingRow): Booking {
  const start = String(row.start);
  return {
    id: Number(row.id),
    courtId: Number(row.court_id),
    date: String(row.date),
    start,
    end: slotEnd(start),
    name: String(row.name),
  };
}

function fail(status: 400 | 404 | 409, error: string): { ok: false; status: 400 | 404 | 409; error: string } {
  return { ok: false, status, error };
}

export function openDb(path: string): DatabaseSync {
  if (path !== ':memory:' && !path.startsWith('file:')) {
    mkdirSync(dirname(resolve(path)), { recursive: true });
  }
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(`
    CREATE TABLE IF NOT EXISTS courts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS bookings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      court_id INTEGER NOT NULL REFERENCES courts(id) ON DELETE CASCADE,
      date TEXT NOT NULL,
      start TEXT NOT NULL,
      name TEXT NOT NULL,
      UNIQUE(court_id, date, start)
    );
  `);
  db.prepare(`
    INSERT INTO courts (name)
    SELECT defaults.column1
    FROM (VALUES (?), (?), (?)) AS defaults
    WHERE NOT EXISTS (SELECT 1 FROM courts)
  `).run('Court 1', 'Court 2', 'Court 3');
  return db;
}

function courtExists(db: DatabaseSync, id: number): boolean {
  return db.prepare('SELECT 1 AS x FROM courts WHERE id = ?').get(id) !== undefined;
}

export function listCourts(db: DatabaseSync): Court[] {
  const rows = db.prepare('SELECT id, name FROM courts ORDER BY id').all() as unknown as CourtRow[];
  return rows.map(toCourt);
}

export function createCourt(db: DatabaseSync, name: unknown): Result<Court> {
  const clean = validateName(name);
  if (clean === null) {
    return fail(400, 'Name is required and must be at most 50 characters');
  }
  const info = db.prepare('INSERT INTO courts (name) VALUES (?)').run(clean);
  return { ok: true, value: { id: Number(info.lastInsertRowid), name: clean } };
}

export function listSlots(db: DatabaseSync, courtId: unknown, date: unknown): Result<Slot[]> {
  const id = parseId(courtId);
  if (id === null) return fail(400, 'courtId is missing or invalid');
  if (!isValidDate(date)) return fail(400, 'date must be a valid YYYY-MM-DD date');
  if (!courtExists(db, id)) return fail(404, 'Court not found');

  const rows = db
    .prepare('SELECT id, start FROM bookings WHERE court_id = ? AND date = ?')
    .all(id, date) as unknown as { id: number | bigint; start: string }[];
  const byStart = new Map<string, number>();
  for (const row of rows) byStart.set(String(row.start), Number(row.id));

  const slots: Slot[] = SLOT_STARTS.map((start) => {
    const bookingId = byStart.get(start) ?? null;
    return {
      courtId: id,
      date,
      start,
      end: slotEnd(start),
      booked: bookingId !== null,
      bookingId,
    };
  });
  return { ok: true, value: slots };
}

export function createBooking(db: DatabaseSync, input: BookingInput): Result<Booking> {
  const courtId = parseId(input.courtId);
  if (courtId === null) return fail(400, 'courtId is missing or invalid');
  if (!isValidDate(input.date)) return fail(400, 'date must be a valid YYYY-MM-DD date');
  if (!isValidStart(input.start)) return fail(400, 'start must be one of the 14 slot starts');
  const name = validateName(input.name);
  if (name === null) return fail(400, 'Name is required and must be at most 50 characters');
  if (!courtExists(db, courtId)) return fail(404, 'Court not found');

  const date = input.date;
  const start = input.start;
  try {
    const info = db
      .prepare('INSERT INTO bookings (court_id, date, start, name) VALUES (?, ?, ?, ?)')
      .run(courtId, date, start, name);
    return {
      ok: true,
      value: {
        id: Number(info.lastInsertRowid),
        courtId,
        date,
        start,
        end: slotEnd(start),
        name,
      },
    };
  } catch (err) {
    if (err instanceof Error && err.message.includes('UNIQUE constraint failed')) {
      return fail(409, 'Slot already booked');
    }
    throw err;
  }
}

export function listBookings(db: DatabaseSync): Booking[] {
  const rows = db
    .prepare('SELECT id, court_id, date, start, name FROM bookings ORDER BY date, start, court_id, id')
    .all() as unknown as BookingRow[];
  return rows.map(toBooking);
}

export function getBooking(db: DatabaseSync, id: number): Booking | null {
  const row = db
    .prepare('SELECT id, court_id, date, start, name FROM bookings WHERE id = ?')
    .get(id) as unknown as BookingRow | undefined;
  return row ? toBooking(row) : null;
}

export function deleteBooking(db: DatabaseSync, id: number): boolean {
  const info = db.prepare('DELETE FROM bookings WHERE id = ?').run(id);
  return Number(info.changes) > 0;
}