import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export const SLOT_STARTS: readonly string[] = Array.from(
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

/** Error carrying an HTTP status, thrown by the store for rule violations. */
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

export function isValidDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function isValidSlotStart(value: unknown): value is string {
  return typeof value === 'string' && SLOT_STARTS.includes(value);
}

/** Returns an error message if the name is invalid, otherwise null. */
export function validateName(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() === '') return 'name is required';
  if (value.trim().length > 50) return 'name must be at most 50 characters';
  return null;
}

/** Parses a positive integer id from a number or numeric string. */
export function parseId(value: unknown): number | null {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value;
  if (typeof value === 'string' && /^[1-9]\d*$/.test(value)) {
    const n = Number(value);
    return Number.isSafeInteger(n) ? n : null;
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

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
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
    const { n } = this.db.prepare('SELECT COUNT(*) AS n FROM courts').get() as { n: number };
    if (n === 0) {
      for (const name of ['Court 1', 'Court 2', 'Court 3']) this.createCourt(name);
    }
  }

  close(): void {
    this.db.close();
  }

  listCourts(): Court[] {
    return this.db.prepare('SELECT id, name FROM courts ORDER BY id').all() as unknown as Court[];
  }

  getCourt(id: number): Court | undefined {
    return this.db.prepare('SELECT id, name FROM courts WHERE id = ?').get(id) as
      | Court
      | undefined;
  }

  createCourt(name: unknown): Court {
    const err = validateName(name);
    if (err) throw new BookingError(400, err);
    const trimmed = (name as string).trim();
    const res = this.db.prepare('INSERT INTO courts (name) VALUES (?)').run(trimmed);
    return { id: Number(res.lastInsertRowid), name: trimmed };
  }

  getSlots(courtIdInput: unknown, date: unknown): Slot[] {
    const courtId = parseId(courtIdInput);
    if (courtId === null) throw new BookingError(400, 'courtId is required');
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

  createBooking(input: unknown): Booking {
    const body = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
    const courtId = parseId(body.courtId);
    if (courtId === null) throw new BookingError(400, 'courtId must be a positive integer');
    if (!isValidDate(body.date)) throw new BookingError(400, 'date must be a valid YYYY-MM-DD date');
    if (!isValidSlotStart(body.start)) {
      throw new BookingError(400, `start must be one of ${SLOT_STARTS.join(', ')}`);
    }
    const nameErr = validateName(body.name);
    if (nameErr) throw new BookingError(400, nameErr);
    if (!this.getCourt(courtId)) throw new BookingError(404, 'court not found');
    const name = (body.name as string).trim();
    try {
      const res = this.db
        .prepare('INSERT INTO bookings (court_id, date, start, name) VALUES (?, ?, ?, ?)')
        .run(courtId, body.date, body.start, name);
      return {
        id: Number(res.lastInsertRowid),
        courtId,
        date: body.date,
        start: body.start,
        end: slotEnd(body.start),
        name,
      };
    } catch (e) {
      // The UNIQUE (court_id, date, start) constraint is the real guard against double booking.
      if (/UNIQUE constraint failed/i.test((e as Error).message ?? '')) {
        throw new BookingError(409, 'slot already booked');
      }
      throw e;
    }
  }

  listBookings(): Booking[] {
    const rows = this.db
      .prepare('SELECT id, court_id, date, start, name FROM bookings ORDER BY date, start, court_id, id')
      .all() as unknown as BookingRow[];
    return rows.map(toBooking);
  }

  getBooking(idInput: unknown): Booking | undefined {
    const id = parseId(idInput);
    if (id === null) return undefined;
    const row = this.db
      .prepare('SELECT id, court_id, date, start, name FROM bookings WHERE id = ?')
      .get(id) as BookingRow | undefined;
    return row ? toBooking(row) : undefined;
  }

  /** Deletes the booking; returns false if it did not exist. */
  cancelBooking(idInput: unknown): boolean {
    const id = parseId(idInput);
    if (id === null) return false;
    const res = this.db.prepare('DELETE FROM bookings WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }
}
