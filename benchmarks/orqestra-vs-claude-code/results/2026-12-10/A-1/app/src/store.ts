import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export const SLOT_STARTS: readonly string[] = Array.from(
  { length: 14 },
  (_, i) => `${String(8 + i).padStart(2, '0')}:00`,
);

export const MAX_NAME_LENGTH = 50;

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

/** Error carrying an HTTP status, thrown by store operations. */
export class BookingError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function slotEnd(start: string): string {
  const hour = Number(start.slice(0, 2)) + 1;
  return `${String(hour).padStart(2, '0')}:00`;
}

/** True for a real calendar date in strict YYYY-MM-DD form. */
export function isValidDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function isValidSlotStart(value: unknown): value is string {
  return typeof value === 'string' && SLOT_STARTS.includes(value);
}

/** Returns the trimmed name, or throws a 400 BookingError. */
export function validateName(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new BookingError(400, 'name is required');
  }
  const name = value.trim();
  if (name.length > MAX_NAME_LENGTH) {
    throw new BookingError(400, `name must be at most ${MAX_NAME_LENGTH} characters`);
  }
  return name;
}

/** Parses a positive integer id from a number or numeric string; null if invalid. */
export function parseId(value: unknown): number | null {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 ? value : null;
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    const n = Number(value);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }
  return null;
}

interface BookingRow {
  id: number;
  court_id: number;
  date: string;
  start: string;
  name: string;
}

function toBooking(row: BookingRow): Booking {
  return {
    id: row.id,
    courtId: row.court_id,
    date: row.date,
    start: row.start,
    end: slotEnd(row.start),
    name: row.name,
  };
}

export class Store {
  db: DatabaseSync;

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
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
  }

  seedDefaultCourts(): void {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM courts').get() as { n: number };
    if (row.n === 0) {
      for (const name of ['Court 1', 'Court 2', 'Court 3']) this.createCourt(name);
    }
  }

  listCourts(): Court[] {
    return this.db.prepare('SELECT id, name FROM courts ORDER BY id').all() as unknown as Court[];
  }

  getCourt(id: number): Court | undefined {
    return this.db.prepare('SELECT id, name FROM courts WHERE id = ?').get(id) as unknown as
      | Court
      | undefined;
  }

  createCourt(rawName: unknown): Court {
    const name = validateName(rawName);
    const result = this.db.prepare('INSERT INTO courts (name) VALUES (?)').run(name);
    return { id: Number(result.lastInsertRowid), name };
  }

  getSlots(rawCourtId: unknown, date: unknown): Slot[] {
    const courtId = parseId(rawCourtId);
    if (courtId === null) throw new BookingError(400, 'courtId is required and must be a positive integer');
    if (!isValidDate(date)) throw new BookingError(400, 'date must be a valid YYYY-MM-DD date');
    if (!this.getCourt(courtId)) throw new BookingError(404, 'court not found');
    const rows = this.db
      .prepare('SELECT id, start FROM bookings WHERE court_id = ? AND date = ?')
      .all(courtId, date) as unknown as { id: number; start: string }[];
    const byStart = new Map(rows.map((r) => [r.start, r.id]));
    return SLOT_STARTS.map((start) => {
      const bookingId = byStart.get(start) ?? null;
      return { courtId, date, start, end: slotEnd(start), booked: bookingId !== null, bookingId };
    });
  }

  createBooking(input: { courtId?: unknown; date?: unknown; start?: unknown; name?: unknown }): Booking {
    const courtId = parseId(input.courtId);
    if (courtId === null) throw new BookingError(400, 'courtId is required and must be a positive integer');
    if (!isValidDate(input.date)) throw new BookingError(400, 'date must be a valid YYYY-MM-DD date');
    if (!isValidSlotStart(input.start)) {
      throw new BookingError(400, `start must be one of ${SLOT_STARTS.join(', ')}`);
    }
    const name = validateName(input.name);
    if (!this.getCourt(courtId)) throw new BookingError(404, 'court not found');
    const { date, start } = input;
    try {
      // The UNIQUE (court_id, date, start) constraint is the real guard against double booking.
      const result = this.db
        .prepare('INSERT INTO bookings (court_id, date, start, name) VALUES (?, ?, ?, ?)')
        .run(courtId, date, start, name);
      return { id: Number(result.lastInsertRowid), courtId, date, start, end: slotEnd(start), name };
    } catch (err) {
      if (isUniqueViolation(err)) throw new BookingError(409, 'slot already booked');
      throw err;
    }
  }

  listBookings(): Booking[] {
    const rows = this.db
      .prepare('SELECT id, court_id, date, start, name FROM bookings ORDER BY date, start, court_id')
      .all() as unknown as BookingRow[];
    return rows.map(toBooking);
  }

  getBooking(rawId: unknown): Booking {
    const id = parseId(rawId);
    const row =
      id === null
        ? undefined
        : (this.db
            .prepare('SELECT id, court_id, date, start, name FROM bookings WHERE id = ?')
            .get(id) as unknown as BookingRow | undefined);
    if (!row) throw new BookingError(404, 'booking not found');
    return toBooking(row);
  }

  deleteBooking(rawId: unknown): void {
    const id = parseId(rawId);
    const changes =
      id === null ? 0 : Number(this.db.prepare('DELETE FROM bookings WHERE id = ?').run(id).changes);
    if (changes === 0) throw new BookingError(404, 'booking not found');
  }

  close(): void {
    if (this.db.isOpen) this.db.close();
  }
}

function isUniqueViolation(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const e = err as Error & { errcode?: number };
  // SQLITE_CONSTRAINT_UNIQUE = 2067, SQLITE_CONSTRAINT_PRIMARYKEY = 1555
  return e.errcode === 2067 || e.errcode === 1555 || /UNIQUE constraint failed/i.test(e.message);
}
