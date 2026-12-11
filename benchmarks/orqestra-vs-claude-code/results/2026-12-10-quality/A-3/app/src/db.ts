import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export const SLOT_STARTS: readonly string[] = Array.from({ length: 14 }, (_, i) =>
  `${String(8 + i).padStart(2, '0')}:00`,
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

/** Error carrying an HTTP status; thrown by the store for rule violations. */
export class StoreError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function slotEnd(start: string): string {
  const h = Number(start.slice(0, 2)) + 1;
  return `${String(h).padStart(2, '0')}:00`;
}

export function isValidDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function validateName(value: unknown, label = 'name'): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new StoreError(400, `${label} is required`);
  }
  const name = value.trim();
  if (name.length > 50) throw new StoreError(400, `${label} must be at most 50 characters`);
  return name;
}

/** Parses an id given as a number or an integer string; returns null if invalid. */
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

function toBooking(r: BookingRow): Booking {
  return { id: r.id, courtId: r.court_id, date: r.date, start: r.start, end: slotEnd(r.start), name: r.name };
}

export class Store {
  db: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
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
        court_id INTEGER NOT NULL REFERENCES courts(id),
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
    return this.db.prepare('SELECT id, name FROM courts WHERE id = ?').get(id) as Court | undefined;
  }

  createCourt(rawName: unknown): Court {
    const name = validateName(rawName);
    const r = this.db.prepare('INSERT INTO courts (name) VALUES (?)').run(name);
    return { id: Number(r.lastInsertRowid), name };
  }

  getSlots(rawCourtId: unknown, date: unknown): Slot[] {
    if (rawCourtId === undefined || rawCourtId === '') throw new StoreError(400, 'courtId is required');
    const courtId = parseId(rawCourtId);
    if (courtId === null) throw new StoreError(400, 'courtId must be a positive integer');
    if (!isValidDate(date)) throw new StoreError(400, 'date must be a valid YYYY-MM-DD date');
    if (!this.getCourt(courtId)) throw new StoreError(404, 'court not found');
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
    if (courtId === null) throw new StoreError(400, 'courtId must be a positive integer');
    if (!isValidDate(input.date)) throw new StoreError(400, 'date must be a valid YYYY-MM-DD date');
    const start = input.start;
    if (typeof start !== 'string' || !SLOT_STARTS.includes(start)) {
      throw new StoreError(400, 'start must be one of the slot starts 08:00 to 21:00');
    }
    const name = validateName(input.name);
    if (!this.getCourt(courtId)) throw new StoreError(404, 'court not found');
    try {
      const r = this.db
        .prepare('INSERT INTO bookings (court_id, date, start, name) VALUES (?, ?, ?, ?)')
        .run(courtId, input.date, start, name);
      return { id: Number(r.lastInsertRowid), courtId, date: input.date, start, end: slotEnd(start), name };
    } catch (err) {
      if (err instanceof Error && /UNIQUE constraint failed/.test(err.message)) {
        throw new StoreError(409, 'slot already booked');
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
    const r = this.db
      .prepare('SELECT id, court_id, date, start, name FROM bookings WHERE id = ?')
      .get(id) as BookingRow | undefined;
    return r ? toBooking(r) : undefined;
  }

  /** Returns true if a booking was deleted. */
  deleteBooking(id: number): boolean {
    return Number(this.db.prepare('DELETE FROM bookings WHERE id = ?').run(id).changes) > 0;
  }
}
