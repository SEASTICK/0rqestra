import type { DatabaseSync } from 'node:sqlite';

/** The 14 one-hour slot starts: 08:00 .. 21:00. */
export const SLOT_STARTS: readonly string[] = Array.from(
  { length: 14 },
  (_, i) => `${String(8 + i).padStart(2, '0')}:00`,
);

export const MAX_NAME_LENGTH = 50;

export class ServiceError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ServiceError';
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

export interface BookingInput {
  courtId: unknown;
  date: unknown;
  start: unknown;
  name: unknown;
}

interface CourtRow {
  id: number | bigint;
  name: string;
}

interface BookingRow {
  id: number | bigint;
  court_id: number | bigint;
  date: string;
  start: string;
  name: string;
}

/** True for a real calendar date written as YYYY-MM-DD (rejects e.g. 2026-02-30). */
export function isValidDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  const d = new Date(0);
  d.setUTCFullYear(year, month - 1, day);
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

function isValidStart(value: unknown): value is string {
  return typeof value === 'string' && SLOT_STARTS.includes(value);
}

function endOf(start: string): string {
  const hour = Number(start.slice(0, 2));
  return `${String(hour + 1).padStart(2, '0')}:00`;
}

/** Parses a positive integer id from a number or a digit string; null otherwise. */
function parseId(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const n = Number(value.trim());
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }
  return null;
}

function validateName(value: unknown): string {
  if (value === undefined || value === null) {
    throw new ServiceError(400, 'name is required');
  }
  if (typeof value !== 'string') {
    throw new ServiceError(400, 'name must be a string');
  }
  const name = value.trim();
  if (name.length === 0) {
    throw new ServiceError(400, 'name must not be empty');
  }
  if (name.length > MAX_NAME_LENGTH) {
    throw new ServiceError(400, `name must be at most ${MAX_NAME_LENGTH} characters`);
  }
  return name;
}

function requireCourtId(value: unknown, allowString: boolean): number {
  if (value === undefined || value === null || value === '') {
    throw new ServiceError(400, 'courtId is required');
  }
  const id = allowString || typeof value === 'number' ? parseId(value) : null;
  if (id === null) {
    throw new ServiceError(400, 'courtId must be a positive integer');
  }
  return id;
}

function requireDate(value: unknown): string {
  if (!isValidDate(value)) {
    throw new ServiceError(400, 'date must be a valid date in YYYY-MM-DD format');
  }
  return value;
}

function courtExists(db: DatabaseSync, courtId: number): boolean {
  return db.prepare('SELECT 1 AS ok FROM courts WHERE id = ?').get(courtId) !== undefined;
}

function toBooking(row: BookingRow): Booking {
  return {
    id: Number(row.id),
    courtId: Number(row.court_id),
    date: row.date,
    start: row.start,
    end: endOf(row.start),
    name: row.name,
  };
}

function isUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { errcode?: unknown; message?: unknown };
  // 2067 = SQLITE_CONSTRAINT_UNIQUE, 1555 = SQLITE_CONSTRAINT_PRIMARYKEY
  if (e.errcode === 2067 || e.errcode === 1555) return true;
  return typeof e.message === 'string' && e.message.includes('UNIQUE constraint failed');
}

export function listCourts(db: DatabaseSync): Court[] {
  const rows = db.prepare('SELECT id, name FROM courts ORDER BY id').all() as unknown as CourtRow[];
  return rows.map((r) => ({ id: Number(r.id), name: r.name }));
}

export function createCourt(db: DatabaseSync, name: unknown): Court {
  const clean = validateName(name);
  const result = db.prepare('INSERT INTO courts (name) VALUES (?)').run(clean);
  return { id: Number(result.lastInsertRowid), name: clean };
}

export function getSlots(db: DatabaseSync, courtId: unknown, date: unknown): Slot[] {
  const id = requireCourtId(courtId, true);
  const day = requireDate(date);
  if (!courtExists(db, id)) {
    throw new ServiceError(404, 'Court not found');
  }

  const rows = db
    .prepare('SELECT id, start FROM bookings WHERE court_id = ? AND date = ?')
    .all(id, day) as unknown as Array<{ id: number | bigint; start: string }>;
  const byStart = new Map<string, number>();
  for (const r of rows) byStart.set(r.start, Number(r.id));

  return SLOT_STARTS.map((start) => {
    const bookingId = byStart.get(start) ?? null;
    return {
      courtId: id,
      date: day,
      start,
      end: endOf(start),
      booked: bookingId !== null,
      bookingId,
    };
  });
}

export function createBooking(db: DatabaseSync, input: BookingInput): Booking {
  const { courtId, date, start, name } = input ?? ({} as BookingInput);
  const cleanName = validateName(name);
  const day = requireDate(date);
  if (!isValidStart(start)) {
    throw new ServiceError(400, `start must be one of ${SLOT_STARTS.join(', ')}`);
  }
  const id = requireCourtId(courtId, false);
  if (!courtExists(db, id)) {
    throw new ServiceError(404, 'Court not found');
  }

  try {
    const result = db
      .prepare('INSERT INTO bookings (court_id, date, start, name) VALUES (?, ?, ?, ?)')
      .run(id, day, start, cleanName);
    return {
      id: Number(result.lastInsertRowid),
      courtId: id,
      date: day,
      start,
      end: endOf(start),
      name: cleanName,
    };
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new ServiceError(409, 'Slot already booked');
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

export function getBooking(db: DatabaseSync, id: unknown): Booking {
  const bookingId = parseId(id);
  if (bookingId === null) {
    throw new ServiceError(404, 'Booking not found');
  }
  const row = db
    .prepare('SELECT id, court_id, date, start, name FROM bookings WHERE id = ?')
    .get(bookingId) as unknown as BookingRow | undefined;
  if (!row) {
    throw new ServiceError(404, 'Booking not found');
  }
  return toBooking(row);
}

export function deleteBooking(db: DatabaseSync, id: unknown): void {
  const bookingId = parseId(id);
  if (bookingId === null) {
    throw new ServiceError(404, 'Booking not found');
  }
  const result = db.prepare('DELETE FROM bookings WHERE id = ?').run(bookingId);
  if (Number(result.changes) === 0) {
    throw new ServiceError(404, 'Booking not found');
  }
}