import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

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

/** Error carrying an HTTP status code, thrown by the store for rule violations. */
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
  const date = new Date(Date.UTC(y, m - 1, d));
  return (
    date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d
  );
}

export function isValidStart(value: unknown): value is string {
  return typeof value === 'string' && SLOT_STARTS.includes(value);
}

/** Returns the trimmed name, or throws a 400 BookingError. */
export function validateName(value: unknown, label = 'name'): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new BookingError(400, `${label} is required`);
  }
  const name = value.trim();
  if (name.length > 50) throw new BookingError(400, `${label} must be at most 50 characters`);
  return name;
}

/** Parses a positive integer id from a number or numeric string; returns null if invalid. */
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

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA journal_mode = WAL;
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
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE (court_id, date, start)
      );
    `);
  }

  seedDefaultCourts(): void {
    const { n } = this.db.prepare('SELECT COUNT(*) AS n FROM courts').get() as { n: number };
    if (n > 0) return;
    const insert = this.db.prepare('INSERT INTO courts (name) VALUES (?)');
    for (const name of ['Court 1', 'Court 2', 'Court 3']) insert.run(name);
  }

  listCourts(): Court[] {
    return this.db.prepare('SELECT id, name FROM courts ORDER BY id').all() as unknown as Court[];
  }

  getCourt(id: number): Court | undefined {
    return this.db.prepare('SELECT id, name FROM courts WHERE id = ?').get(id) as
      | Court
      | undefined;
  }

  createCourt(rawName: unknown): Court {
    const name = validateName(rawName);
    const result = this.db.prepare('INSERT INTO courts (name) VALUES (?)').run(name);
    return { id: Number(result.lastInsertRowid), name };
  }

  getSlots(rawCourtId: unknown, date: unknown): Slot[] {
    if (rawCourtId === undefined || rawCourtId === null || rawCourtId === '') {
      throw new BookingError(400, 'courtId is required');
    }
    const courtId = parseId(rawCourtId);
    if (courtId === null) throw new BookingError(400, 'courtId must be a positive integer');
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
    const body = (typeof input === 'object' && input !== null ? input : {}) as Record<
      string,
      unknown
    >;
    const name = validateName(body.name);
    const courtId = parseId(body.courtId);
    if (courtId === null) throw new BookingError(400, 'courtId must be a positive integer');
    if (!isValidDate(body.date)) {
      throw new BookingError(400, 'date must be a valid YYYY-MM-DD date');
    }
    if (!isValidStart(body.start)) {
      throw new BookingError(400, `start must be one of ${SLOT_STARTS.join(', ')}`);
    }
    if (!this.getCourt(courtId)) throw new BookingError(404, 'court not found');

    try {
      const result = this.db
        .prepare('INSERT INTO bookings (court_id, date, start, name) VALUES (?, ?, ?, ?)')
        .run(courtId, body.date, body.start, name);
      return toBooking({
        id: Number(result.lastInsertRowid),
        court_id: courtId,
        date: body.date,
        start: body.start,
        name,
      });
    } catch (err) {
      const e = err as { code?: string; errcode?: number; message?: string };
      // SQLITE_CONSTRAINT_UNIQUE = 2067
      if (e.errcode === 2067 || /UNIQUE constraint failed/.test(e.message ?? '')) {
        throw new BookingError(409, 'slot already booked');
      }
      // SQLITE_CONSTRAINT_FOREIGNKEY = 787 (court deleted concurrently)
      if (e.errcode === 787) throw new BookingError(404, 'court not found');
      throw err;
    }
  }

  listBookings(): Booking[] {
    const rows = this.db
      .prepare('SELECT id, court_id, date, start, name FROM bookings ORDER BY date, start, court_id')
      .all() as unknown as BookingRow[];
    return rows.map(toBooking);
  }

  getBooking(id: number): Booking | undefined {
    const row = this.db
      .prepare('SELECT id, court_id, date, start, name FROM bookings WHERE id = ?')
      .get(id) as BookingRow | undefined;
    return row ? toBooking(row) : undefined;
  }

  /** Returns true if a booking was deleted. */
  cancelBooking(id: number): boolean {
    const result = this.db.prepare('DELETE FROM bookings WHERE id = ?').run(id);
    return Number(result.changes) > 0;
  }

  close(): void {
    this.db.close();
  }
}
