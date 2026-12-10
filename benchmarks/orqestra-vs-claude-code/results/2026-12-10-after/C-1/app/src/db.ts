import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

/** The 14 bookable one-hour slot starts: 08:00 ... 21:00. */
export const SLOT_STARTS: readonly string[] = Object.freeze(
  Array.from({ length: 14 }, (_, i) => `${String(8 + i).padStart(2, '0')}:00`),
);

export class HttpError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
  }
}

export interface Court {
  id: number;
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

export interface Slot {
  courtId: number;
  date: string;
  start: string;
  end: string;
  booked: boolean;
  bookingId: number | null;
}

/** Input for a booking. app.ts validates HTTP input first; db.ts validates again as the last line of defence. */
export interface BookingInput {
  courtId: number;
  date: string;
  start: string;
  name: string;
}

interface BookingRow {
  id: number;
  court_id: number;
  date: string;
  start: string;
  name: string;
}

const MAX_NAME_LENGTH = 50;
const SQLITE_CONSTRAINT_UNIQUE = 2067;
const SQLITE_CONSTRAINT_PRIMARYKEY = 1555;

// ---------- helpers ----------

function slotEnd(start: string): string {
  const hour = Number(start.slice(0, 2)) + 1;
  return `${String(hour).padStart(2, '0')}:00`;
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

export function isValidDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  if (month < 1 || month > 12 || day < 1) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function validateName(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new HttpError(400, 'name is required');
  }
  const name = value.trim();
  if (name.length > MAX_NAME_LENGTH) {
    throw new HttpError(400, `name must be at most ${MAX_NAME_LENGTH} characters`);
  }
  return name;
}

function validateDate(value: unknown): string {
  if (!isValidDate(value)) {
    throw new HttpError(400, 'date must be a valid date in YYYY-MM-DD format');
  }
  return value;
}

function validateCourtId(value: unknown): number {
  if (!isPositiveInteger(value)) {
    throw new HttpError(400, 'courtId is required and must be a positive integer');
  }
  return value;
}

function validateStart(value: unknown): string {
  if (typeof value !== 'string' || !SLOT_STARTS.includes(value)) {
    throw new HttpError(400, 'start must be one of the slot starts 08:00 to 21:00');
  }
  return value;
}

function isUniqueViolation(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const errcode = (err as Error & { errcode?: unknown }).errcode;
  return (
    errcode === SQLITE_CONSTRAINT_UNIQUE ||
    errcode === SQLITE_CONSTRAINT_PRIMARYKEY ||
    err.message.includes('UNIQUE constraint failed')
  );
}

function courtExists(db: DatabaseSync, courtId: number): boolean {
  return db.prepare('SELECT 1 AS found FROM courts WHERE id = ?').get(courtId) !== undefined;
}

// ---------- setup ----------

export function openDb(path: string): DatabaseSync {
  if (path !== ':memory:' && path !== '') {
    mkdirSync(dirname(path), { recursive: true });
  }
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec(`
    CREATE TABLE IF NOT EXISTS courts (
      id   INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS bookings (
      id       INTEGER PRIMARY KEY AUTOINCREMENT,
      court_id INTEGER NOT NULL REFERENCES courts(id) ON DELETE CASCADE,
      date     TEXT NOT NULL,
      start    TEXT NOT NULL,
      name     TEXT NOT NULL,
      UNIQUE (court_id, date, start)
    );
  `);

  db.exec('BEGIN IMMEDIATE');
  try {
    const row = db.prepare('SELECT COUNT(*) AS n FROM courts').get() as { n: number } | undefined;
    if (!row || Number(row.n) === 0) {
      const insert = db.prepare('INSERT INTO courts (name) VALUES (?)');
      for (const name of ['Court 1', 'Court 2', 'Court 3']) insert.run(name);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return db;
}

// ---------- courts ----------

export function listCourts(db: DatabaseSync): Court[] {
  const rows = db.prepare('SELECT id, name FROM courts ORDER BY id').all() as unknown as Court[];
  return rows.map((r) => ({ id: Number(r.id), name: r.name }));
}

export function createCourt(db: DatabaseSync, name: string): Court {
  const clean = validateName(name);
  const result = db.prepare('INSERT INTO courts (name) VALUES (?)').run(clean);
  return { id: Number(result.lastInsertRowid), name: clean };
}

// ---------- slots ----------

export function getSlots(db: DatabaseSync, courtId: number, date: string): Slot[] {
  const id = validateCourtId(courtId);
  const day = validateDate(date);
  if (!courtExists(db, id)) throw new HttpError(404, 'Court not found');

  const rows = db
    .prepare('SELECT id, start FROM bookings WHERE court_id = ? AND date = ?')
    .all(id, day) as unknown as { id: number; start: string }[];
  const byStart = new Map(rows.map((r) => [r.start, Number(r.id)]));

  return SLOT_STARTS.map((start) => {
    const bookingId = byStart.get(start) ?? null;
    return {
      courtId: id,
      date: day,
      start,
      end: slotEnd(start),
      booked: bookingId !== null,
      bookingId,
    };
  });
}

// ---------- bookings ----------

export function listBookings(db: DatabaseSync): Booking[] {
  const rows = db
    .prepare('SELECT id, court_id, date, start, name FROM bookings ORDER BY date, start, court_id, id')
    .all() as unknown as BookingRow[];
  return rows.map(toBooking);
}

/** Returns the booking, or undefined when it does not exist (app.ts answers 404). */
export function getBooking(db: DatabaseSync, id: number): Booking | undefined {
  if (!isPositiveInteger(id)) return undefined;
  const row = db
    .prepare('SELECT id, court_id, date, start, name FROM bookings WHERE id = ?')
    .get(id) as unknown as BookingRow | undefined;
  return row ? toBooking(row) : undefined;
}

export function createBooking(db: DatabaseSync, input: BookingInput): Booking {
  const courtId = validateCourtId(input.courtId);
  const date = validateDate(input.date);
  const start = validateStart(input.start);
  const name = validateName(input.name);
  if (!courtExists(db, courtId)) throw new HttpError(404, 'Court not found');

  try {
    const result = db
      .prepare('INSERT INTO bookings (court_id, date, start, name) VALUES (?, ?, ?, ?)')
      .run(courtId, date, start, name);
    return {
      id: Number(result.lastInsertRowid),
      courtId,
      date,
      start,
      end: slotEnd(start),
      name,
    };
  } catch (err) {
    if (isUniqueViolation(err)) throw new HttpError(409, 'Slot already booked');
    throw err;
  }
}

/** Deletes the booking; throws HttpError(404) when it does not exist. */
export function deleteBooking(db: DatabaseSync, id: number): void {
  if (!isPositiveInteger(id)) throw new HttpError(404, 'Booking not found');
  const result = db.prepare('DELETE FROM bookings WHERE id = ?').run(id);
  if (Number(result.changes) === 0) throw new HttpError(404, 'Booking not found');
}