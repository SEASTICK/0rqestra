import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export type Db = DatabaseSync;

export const SLOT_STARTS: string[] = Array.from(
  { length: 14 },
  (_, i) => `${String(8 + i).padStart(2, '0')}:00`,
);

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

export interface NewBooking {
  courtId: unknown;
  date: unknown;
  start: unknown;
  name: unknown;
}

export class HttpError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
  }
}

const SQLITE_CONSTRAINT_UNIQUE = 2067;
const SQLITE_CONSTRAINT_PRIMARYKEY = 1555;
const MAX_NAME_LENGTH = 50;

interface BookingRow {
  id: number;
  court_id: number;
  date: string;
  start: string;
  name: string;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS courts (
  id   INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND ${MAX_NAME_LENGTH})
);

CREATE TABLE IF NOT EXISTS bookings (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  court_id INTEGER NOT NULL REFERENCES courts(id) ON DELETE CASCADE,
  date     TEXT NOT NULL CHECK (date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  start    TEXT NOT NULL CHECK (start GLOB '[0-9][0-9]:00'),
  name     TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND ${MAX_NAME_LENGTH}),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (court_id, date, start)
);
`;

export function openDatabase(path: string): Db {
  if (path.startsWith('file:')) {
    const uri = new URL(path);
    const [filename = ''] = path.slice('file:'.length).split(/[?#]/, 1);
    const decodedFilename = decodeURIComponent(filename);
    if (decodedFilename && decodedFilename !== ':memory:' && uri.searchParams.get('mode') !== 'memory') {
      const filePath = filename.startsWith('/') ? fileURLToPath(uri) : decodedFilename;
      mkdirSync(dirname(filePath), { recursive: true });
    }
  } else if (path !== ':memory:') {
    mkdirSync(dirname(path), { recursive: true });
  }
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  seedCourts(db);
  return db;
}

function seedCourts(db: Db): void {
  db.exec('BEGIN IMMEDIATE');
  try {
    const row = db.prepare('SELECT COUNT(*) AS n FROM courts').get() as unknown as { n: number };
    if (Number(row.n) === 0) {
      const insert = db.prepare('INSERT INTO courts (name) VALUES (?)');
      for (const name of ['Court 1', 'Court 2', 'Court 3']) insert.run(name);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

// ---------- validation helpers ----------

function slotEnd(start: string): string {
  const hour = Number(start.slice(0, 2)) + 1;
  return `${String(hour).padStart(2, '0')}:00`;
}

export function isValidDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return date.toISOString().slice(0, 10) === value;
}

function parseId(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  }
  if (typeof value === 'string' && /^[1-9]\d*$/.test(value.trim())) {
    const n = Number(value.trim());
    return Number.isSafeInteger(n) ? n : null;
  }
  return null;
}

function requireName(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new HttpError(400, 'name is required');
  }
  const name = value.trim();
  if (name.length > MAX_NAME_LENGTH) {
    throw new HttpError(400, `name must be at most ${MAX_NAME_LENGTH} characters`);
  }
  return name;
}

function requireCourtId(value: unknown): number {
  if (value === undefined || value === null || value === '') {
    throw new HttpError(400, 'courtId is required');
  }
  const id = parseId(value);
  if (id === null) throw new HttpError(400, 'courtId must be a positive integer');
  return id;
}

function requireDate(value: unknown): string {
  if (!isValidDate(value)) throw new HttpError(400, 'date must be a valid YYYY-MM-DD date');
  return value;
}

function requireExistingCourt(db: Db, id: number): Court {
  const court = getCourt(db, id);
  if (!court) throw new HttpError(404, 'court not found');
  return court;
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

function isUniqueViolation(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const e = err as Error & { errcode?: number };
  return (
    e.errcode === SQLITE_CONSTRAINT_UNIQUE ||
    e.errcode === SQLITE_CONSTRAINT_PRIMARYKEY ||
    /UNIQUE constraint failed/i.test(e.message)
  );
}

// ---------- courts ----------

export function listCourts(db: Db): Court[] {
  const rows = db.prepare('SELECT id, name FROM courts ORDER BY id').all() as unknown as Court[];
  return rows.map((r) => ({ id: Number(r.id), name: r.name }));
}

export function getCourt(db: Db, id: unknown): Court | undefined {
  const courtId = parseId(id);
  if (courtId === null) return undefined;
  const row = db.prepare('SELECT id, name FROM courts WHERE id = ?').get(courtId) as unknown as
    | Court
    | undefined;
  return row ? { id: Number(row.id), name: row.name } : undefined;
}

export function createCourt(db: Db, name: unknown): Court {
  const clean = requireName(name);
  const result = db.prepare('INSERT INTO courts (name) VALUES (?)').run(clean);
  return { id: Number(result.lastInsertRowid), name: clean };
}

// ---------- slots ----------

export function listSlots(db: Db, courtId: unknown, date: unknown): Slot[] {
  const id = requireCourtId(courtId);
  const day = requireDate(date);
  requireExistingCourt(db, id);

  const rows = db
    .prepare('SELECT id, start FROM bookings WHERE court_id = ? AND date = ?')
    .all(id, day) as unknown as { id: number; start: string }[];
  const byStart = new Map<string, number>();
  for (const r of rows) byStart.set(r.start, Number(r.id));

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

export function createBooking(db: Db, input: NewBooking): Booking {
  const data = (input ?? {}) as Partial<NewBooking>;
  if (typeof data.courtId === 'string' && data.courtId !== '') {
    throw new HttpError(400, 'courtId must be a positive integer');
  }
  const courtId = requireCourtId(data.courtId);
  const date = requireDate(data.date);
  if (typeof data.start !== 'string' || !SLOT_STARTS.includes(data.start)) {
    throw new HttpError(400, 'start must be one of the slot starts 08:00 to 21:00');
  }
  const start = data.start;
  const name = requireName(data.name);
  requireExistingCourt(db, courtId);

  try {
    const result = db
      .prepare('INSERT INTO bookings (court_id, date, start, name) VALUES (?, ?, ?, ?)')
      .run(courtId, date, start, name);
    return { id: Number(result.lastInsertRowid), courtId, date, start, end: slotEnd(start), name };
  } catch (err) {
    if (isUniqueViolation(err)) throw new HttpError(409, 'slot already booked');
    throw err;
  }
}

export function listBookings(db: Db): Booking[] {
  const rows = db
    .prepare('SELECT id, court_id, date, start, name FROM bookings ORDER BY date, start, court_id, id')
    .all() as unknown as BookingRow[];
  return rows.map(toBooking);
}

export function getBooking(db: Db, id: unknown): Booking | undefined {
  const bookingId = parseId(id);
  if (bookingId === null) return undefined;
  const row = db
    .prepare('SELECT id, court_id, date, start, name FROM bookings WHERE id = ?')
    .get(bookingId) as unknown as BookingRow | undefined;
  return row ? toBooking(row) : undefined;
}

export function deleteBooking(db: Db, id: unknown): boolean {
  const bookingId = parseId(id);
  if (bookingId === null) return false;
  const result = db.prepare('DELETE FROM bookings WHERE id = ?').run(bookingId);
  return Number(result.changes) > 0;
}