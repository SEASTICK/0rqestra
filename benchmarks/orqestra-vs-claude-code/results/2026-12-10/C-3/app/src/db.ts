import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

// ---------------------------------------------------------------------------
// Constants and helpers
// ---------------------------------------------------------------------------

/** Hourly slot start times, '08:00' through '21:00' (14 entries). */
export const SLOT_STARTS: string[] = Array.from({ length: 14 }, (_, i) =>
  `${String(8 + i).padStart(2, '0')}:00`,
);

/** End time of a one-hour slot: '08:00' -> '09:00'. */
export function slotEnd(start: string): string {
  const [h, m] = start.split(':');
  const hour = Number(h) + 1;
  return `${String(hour).padStart(2, '0')}:${m ?? '00'}`;
}

/** True if s is YYYY-MM-DD and a real calendar date (2025-02-30 is false). */
export function isValidDate(s: string): boolean {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const year = Number(s.slice(0, 4));
  const month = Number(s.slice(5, 7));
  const day = Number(s.slice(8, 10));
  if (month < 1 || month > 12 || day < 1) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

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

export class ConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConflictError';
  }
}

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
  return {
    id: Number(row.id),
    courtId: Number(row.court_id),
    date: String(row.date),
    start: String(row.start),
    end: slotEnd(String(row.start)),
    name: String(row.name),
  };
}

// ---------------------------------------------------------------------------
// Opening / schema
// ---------------------------------------------------------------------------

export function openDb(dbPath: string): DatabaseSync {
  const inMemory = dbPath === ':memory:';
  if (!inMemory) {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON');
  if (!inMemory) {
    db.exec('PRAGMA journal_mode = WAL');
  }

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

  const countRow = db.prepare('SELECT COUNT(*) AS n FROM courts').get() as
    | { n: number | bigint }
    | undefined;
  if (!countRow || Number(countRow.n) === 0) {
    const insert = db.prepare('INSERT INTO courts (name) VALUES (?)');
    db.exec('BEGIN');
    try {
      for (const name of ['Court 1', 'Court 2', 'Court 3']) insert.run(name);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  return db;
}

// ---------------------------------------------------------------------------
// Courts
// ---------------------------------------------------------------------------

export function listCourts(db: DatabaseSync): Court[] {
  const rows = db
    .prepare('SELECT id, name FROM courts ORDER BY id')
    .all() as unknown as CourtRow[];
  return rows.map(toCourt);
}

export function createCourt(db: DatabaseSync, name: string): Court {
  const result = db.prepare('INSERT INTO courts (name) VALUES (?)').run(name);
  return { id: Number(result.lastInsertRowid), name };
}

export function getCourt(db: DatabaseSync, id: number): Court | undefined {
  const row = db
    .prepare('SELECT id, name FROM courts WHERE id = ?')
    .get(id) as unknown as CourtRow | undefined;
  return row ? toCourt(row) : undefined;
}

// ---------------------------------------------------------------------------
// Slots
// ---------------------------------------------------------------------------

export function listSlots(db: DatabaseSync, courtId: number, date: string): Slot[] {
  const rows = db
    .prepare('SELECT id, start FROM bookings WHERE court_id = ? AND date = ?')
    .all(courtId, date) as unknown as { id: number | bigint; start: string }[];
  const byStart = new Map<string, number>();
  for (const r of rows) byStart.set(String(r.start), Number(r.id));

  return SLOT_STARTS.map((start) => {
    const bookingId = byStart.get(start);
    return {
      courtId,
      date,
      start,
      end: slotEnd(start),
      booked: bookingId !== undefined,
      bookingId: bookingId ?? null,
    };
  });
}

// ---------------------------------------------------------------------------
// Bookings
// ---------------------------------------------------------------------------

function isUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { message?: unknown; errcode?: unknown };
  return (
    (typeof e.message === 'string' && e.message.includes('UNIQUE constraint failed')) ||
    e.errcode === 2067
  );
}

export function createBooking(
  db: DatabaseSync,
  input: { courtId: number; date: string; start: string; name: string },
): Booking {
  try {
    const result = db
      .prepare('INSERT INTO bookings (court_id, date, start, name) VALUES (?, ?, ?, ?)')
      .run(input.courtId, input.date, input.start, input.name);
    return {
      id: Number(result.lastInsertRowid),
      courtId: input.courtId,
      date: input.date,
      start: input.start,
      end: slotEnd(input.start),
      name: input.name,
    };
  } catch (err) {
    if (isUniqueViolation(err)) throw new ConflictError('Slot already booked');
    throw err;
  }
}

export function listBookings(db: DatabaseSync): Booking[] {
  const rows = db
    .prepare(
      'SELECT id, court_id, date, start, name FROM bookings ORDER BY date, start, court_id',
    )
    .all() as unknown as BookingRow[];
  return rows.map(toBooking);
}

export function getBooking(db: DatabaseSync, id: number): Booking | undefined {
  const row = db
    .prepare('SELECT id, court_id, date, start, name FROM bookings WHERE id = ?')
    .get(id) as unknown as BookingRow | undefined;
  return row ? toBooking(row) : undefined;
}

export function deleteBooking(db: DatabaseSync, id: number): boolean {
  const result = db.prepare('DELETE FROM bookings WHERE id = ?').run(id);
  return Number(result.changes) > 0;
}