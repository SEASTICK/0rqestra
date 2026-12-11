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

/** Error carrying an HTTP status code, thrown by store operations. */
export class AppError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export const MAX_NAME_LENGTH = 50;

export function slotEnd(start: string): string {
  const hour = Number(start.slice(0, 2)) + 1;
  return `${String(hour).padStart(2, '0')}:00`;
}

export function isValidDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1) return false;
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return d <= daysInMonth;
}

export function isValidStart(value: unknown): value is string {
  return typeof value === 'string' && SLOT_STARTS.includes(value);
}

/** Returns the trimmed name, or throws a 400 AppError. */
export function validateName(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new AppError(400, 'Name is required');
  }
  const name = value.trim();
  if (name.length > MAX_NAME_LENGTH) {
    throw new AppError(400, `Name must be at most ${MAX_NAME_LENGTH} characters`);
  }
  return name;
}

/** Parses a positive integer id from a number or numeric string; returns null if invalid. */
export function parseId(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const n = Number(value.trim());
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
    id: Number(row.id),
    courtId: Number(row.court_id),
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
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE (court_id, date, start)
      );
    `);
    if (path !== ':memory:') this.db.exec('PRAGMA journal_mode = WAL;');
  }

  close(): void {
    this.db.close();
  }

  seedCourts(): void {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM courts').get() as { n: number };
    if (Number(row.n) === 0) {
      for (const name of ['Court 1', 'Court 2', 'Court 3']) this.createCourt(name);
    }
  }

  listCourts(): Court[] {
    const rows = this.db.prepare('SELECT id, name FROM courts ORDER BY id').all() as unknown as Court[];
    return rows.map((r) => ({ id: Number(r.id), name: r.name }));
  }

  getCourt(id: number): Court | undefined {
    const row = this.db.prepare('SELECT id, name FROM courts WHERE id = ?').get(id) as unknown as
      | Court
      | undefined;
    return row ? { id: Number(row.id), name: row.name } : undefined;
  }

  createCourt(rawName: unknown): Court {
    const name = validateName(rawName);
    const result = this.db.prepare('INSERT INTO courts (name) VALUES (?)').run(name);
    return { id: Number(result.lastInsertRowid), name };
  }

  getSlots(rawCourtId: unknown, date: unknown): Slot[] {
    const courtId = parseId(rawCourtId);
    if (courtId === null) throw new AppError(400, 'courtId is required and must be a positive integer');
    if (!isValidDate(date)) throw new AppError(400, 'date must be a valid YYYY-MM-DD date');
    if (!this.getCourt(courtId)) throw new AppError(404, 'Court not found');
    const rows = this.db
      .prepare('SELECT id, start FROM bookings WHERE court_id = ? AND date = ?')
      .all(courtId, date) as unknown as { id: number; start: string }[];
    const byStart = new Map(rows.map((r) => [r.start, Number(r.id)]));
    return SLOT_STARTS.map((start) => {
      const bookingId = byStart.get(start) ?? null;
      return { courtId, date, start, end: slotEnd(start), booked: bookingId !== null, bookingId };
    });
  }

  createBooking(input: unknown): Booking {
    const body = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
    const courtId = parseId(body.courtId);
    if (courtId === null) throw new AppError(400, 'courtId is required and must be a positive integer');
    if (!isValidDate(body.date)) throw new AppError(400, 'date must be a valid YYYY-MM-DD date');
    if (!isValidStart(body.start)) {
      throw new AppError(400, `start must be one of ${SLOT_STARTS.join(', ')}`);
    }
    const name = validateName(body.name);
    if (!this.getCourt(courtId)) throw new AppError(404, 'Court not found');
    try {
      const result = this.db
        .prepare('INSERT INTO bookings (court_id, date, start, name) VALUES (?, ?, ?, ?)')
        .run(courtId, body.date, body.start, name);
      return {
        id: Number(result.lastInsertRowid),
        courtId,
        date: body.date,
        start: body.start,
        end: slotEnd(body.start),
        name,
      };
    } catch (err) {
      if (isUniqueViolation(err)) throw new AppError(409, 'This slot is already booked');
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
    if (!row) throw new AppError(404, 'Booking not found');
    return toBooking(row);
  }

  deleteBooking(rawId: unknown): void {
    const id = parseId(rawId);
    const changes = id === null ? 0 : Number(this.db.prepare('DELETE FROM bookings WHERE id = ?').run(id).changes);
    if (changes === 0) throw new AppError(404, 'Booking not found');
  }
}

function isUniqueViolation(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const e = err as Error & { errcode?: number; errstr?: string };
  // SQLITE_CONSTRAINT_UNIQUE = 2067, SQLITE_CONSTRAINT_PRIMARYKEY = 1555
  return e.errcode === 2067 || e.errcode === 1555 || /UNIQUE constraint failed/i.test(e.message);
}
