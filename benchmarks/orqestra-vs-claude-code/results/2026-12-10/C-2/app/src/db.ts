// Data layer on node:sqlite. No input validation here; callers validate.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SLOT_STARTS, slotEnd } from './validation.ts';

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

export class SlotTakenError extends Error {
  constructor(message: string = 'This slot is already booked') {
    super(message);
    this.name = 'SlotTakenError';
  }
}

type Row = Record<string, unknown>;

const SQLITE_CONSTRAINT_UNIQUE = 2067;

function isUniqueViolation(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const e = err as { errcode?: unknown; errstr?: unknown; message?: unknown };
  if (Number(e.errcode) === SQLITE_CONSTRAINT_UNIQUE) return true;
  const text = `${typeof e.errstr === 'string' ? e.errstr : ''} ${typeof e.message === 'string' ? e.message : ''}`;
  return text.includes('UNIQUE constraint failed');
}

function rowToCourt(row: Row): Court {
  return { id: Number(row.id), name: String(row.name) };
}

function rowToBooking(row: Row): Booking {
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

export function openDatabase(path: string): DatabaseSync {
  const inMemory = path === ':memory:';
  if (!inMemory) {
    mkdirSync(dirname(path), { recursive: true });
  }
  const db = new DatabaseSync(path);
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
      UNIQUE (court_id, date, start)
    );
  `);

  const countRow = db.prepare('SELECT COUNT(*) AS n FROM courts').get() as Row | undefined;
  if (Number(countRow?.n ?? 0) === 0) {
    const insert = db.prepare('INSERT INTO courts (name) VALUES (?)');
    db.exec('BEGIN');
    try {
      for (const name of ['Court 1', 'Court 2', 'Court 3']) {
        insert.run(name);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
  return db;
}

export function listCourts(db: DatabaseSync): Court[] {
  const rows = db.prepare('SELECT id, name FROM courts ORDER BY id').all() as Row[];
  return rows.map(rowToCourt);
}

export function createCourt(db: DatabaseSync, name: string): Court {
  const result = db.prepare('INSERT INTO courts (name) VALUES (?)').run(name);
  return { id: Number(result.lastInsertRowid), name };
}

export function getCourt(db: DatabaseSync, id: number): Court | undefined {
  const row = db.prepare('SELECT id, name FROM courts WHERE id = ?').get(id) as Row | undefined;
  return row ? rowToCourt(row) : undefined;
}

export function listSlots(db: DatabaseSync, courtId: number, date: string): Slot[] {
  const rows = db
    .prepare('SELECT id, start FROM bookings WHERE court_id = ? AND date = ?')
    .all(courtId, date) as Row[];
  const bookedByStart = new Map<string, number>();
  for (const row of rows) {
    bookedByStart.set(String(row.start), Number(row.id));
  }
  return SLOT_STARTS.map((start): Slot => {
    const bookingId = bookedByStart.get(start);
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
  } catch (err: unknown) {
    if (isUniqueViolation(err)) {
      throw new SlotTakenError();
    }
    throw err;
  }
}

export function listBookings(db: DatabaseSync): Booking[] {
  const rows = db
    .prepare('SELECT id, court_id, date, start, name FROM bookings ORDER BY date, start, court_id')
    .all() as Row[];
  return rows.map(rowToBooking);
}

export function getBooking(db: DatabaseSync, id: number): Booking | undefined {
  const row = db
    .prepare('SELECT id, court_id, date, start, name FROM bookings WHERE id = ?')
    .get(id) as Row | undefined;
  return row ? rowToBooking(row) : undefined;
}

export function deleteBooking(db: DatabaseSync, id: number): boolean {
  const result = db.prepare('DELETE FROM bookings WHERE id = ?').run(id);
  return Number(result.changes) > 0;
}