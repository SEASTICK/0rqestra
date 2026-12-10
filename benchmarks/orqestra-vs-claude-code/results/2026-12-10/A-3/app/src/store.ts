import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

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

export const FIRST_HOUR = 8;
export const LAST_START_HOUR = 21;
export const SLOT_STARTS: readonly string[] = Array.from(
  { length: LAST_START_HOUR - FIRST_HOUR + 1 },
  (_, i) => `${String(FIRST_HOUR + i).padStart(2, '0')}:00`,
);
export const MAX_NAME_LENGTH = 50;

export class ValidationError extends Error {}
export class NotFoundError extends Error {}
export class ConflictError extends Error {}

export function slotEnd(start: string): string {
  const hour = Number(start.slice(0, 2)) + 1;
  return `${String(hour).padStart(2, '0')}:00`;
}

export function isValidDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

export function isValidSlotStart(value: unknown): value is string {
  return typeof value === 'string' && SLOT_STARTS.includes(value);
}

/** Returns the trimmed name, or throws ValidationError. */
export function validateName(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ValidationError('name is required');
  }
  const name = value.trim();
  if (name.length > MAX_NAME_LENGTH) {
    throw new ValidationError(`name must be at most ${MAX_NAME_LENGTH} characters`);
  }
  return name;
}

/** Parses a positive integer id from a number or numeric string; returns null if invalid. */
export function parseId(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  }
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
  readonly db: DatabaseSync;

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

  seedCourts(): void {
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

  getSlots(courtId: number, date: unknown): Slot[] {
    if (!isValidDate(date)) throw new ValidationError('date must be a valid YYYY-MM-DD date');
    if (!this.getCourt(courtId)) throw new NotFoundError('court not found');
    const rows = this.db
      .prepare('SELECT id, start FROM bookings WHERE court_id = ? AND date = ?')
      .all(courtId, date) as unknown as { id: number; start: string }[];
    const byStart = new Map(rows.map((r) => [r.start, r.id]));
    return SLOT_STARTS.map((start) => {
      const bookingId = byStart.get(start) ?? null;
      return { courtId, date, start, end: slotEnd(start), booked: bookingId !== null, bookingId };
    });
  }

  createBooking(input: { courtId: unknown; date: unknown; start: unknown; name: unknown }): Booking {
    const courtId = parseId(input.courtId);
    if (courtId === null) throw new ValidationError('courtId must be a positive integer');
    if (!isValidDate(input.date)) throw new ValidationError('date must be a valid YYYY-MM-DD date');
    if (!isValidSlotStart(input.start)) {
      throw new ValidationError(`start must be one of ${SLOT_STARTS.join(', ')}`);
    }
    const name = validateName(input.name);
    if (!this.getCourt(courtId)) throw new NotFoundError('court not found');
    try {
      const result = this.db
        .prepare('INSERT INTO bookings (court_id, date, start, name) VALUES (?, ?, ?, ?)')
        .run(courtId, input.date, input.start, name);
      return {
        id: Number(result.lastInsertRowid),
        courtId,
        date: input.date,
        start: input.start,
        end: slotEnd(input.start),
        name,
      };
    } catch (err) {
      if (err instanceof Error && /UNIQUE constraint failed/i.test(err.message)) {
        throw new ConflictError('slot already booked');
      }
      if (err instanceof Error && /FOREIGN KEY constraint failed/i.test(err.message)) {
        throw new NotFoundError('court not found');
      }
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
      .get(id) as unknown as BookingRow | undefined;
    return row ? toBooking(row) : undefined;
  }

  deleteBooking(id: number): boolean {
    const result = this.db.prepare('DELETE FROM bookings WHERE id = ?').run(id);
    return Number(result.changes) > 0;
  }

  close(): void {
    this.db.close();
  }
}
