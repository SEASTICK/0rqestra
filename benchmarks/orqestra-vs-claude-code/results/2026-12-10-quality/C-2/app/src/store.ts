import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export class AppError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'AppError';
    this.status = status;
  }
}

export type Court = { id: number; name: string };

export type Slot = {
  courtId: number;
  date: string;
  start: string;
  end: string;
  booked: boolean;
  bookingId: number | null;
};

export type Booking = {
  id: number;
  courtId: number;
  date: string;
  start: string;
  end: string;
  name: string;
};

export interface Store {
  listCourts(): Court[];
  createCourt(name: unknown): Court;
  listSlots(courtId: unknown, date: unknown): Slot[];
  createBooking(input: unknown): Booking;
  listBookings(): Booking[];
  getBooking(id: number): Booking;
  deleteBooking(id: number): void;
  close(): void;
}

const FIRST_HOUR = 8;
const LAST_HOUR = 21; // last slot start; slots run 08:00-22:00
const MAX_NAME_LENGTH = 50;

export const SLOT_STARTS: readonly string[] = Array.from(
  { length: LAST_HOUR - FIRST_HOUR + 1 },
  (_, i) => formatHour(FIRST_HOUR + i),
);

function formatHour(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`;
}

function endOf(start: string): string {
  return formatHour(Number(start.slice(0, 2)) + 1);
}

type CourtRow = { id: number; name: string };
type BookingRow = { id: number; court_id: number; date: string; start: string; name: string };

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

function validateName(value: unknown, label: string): string {
  if (typeof value !== 'string') {
    throw new AppError(400, `${label} is required`);
  }
  const name = value.trim();
  if (name.length === 0) {
    throw new AppError(400, `${label} must not be empty`);
  }
  if (name.length > MAX_NAME_LENGTH) {
    throw new AppError(400, `${label} must be at most ${MAX_NAME_LENGTH} characters`);
  }
  return name;
}

function validateCourtId(value: unknown): number {
  if (value === undefined || value === null || value === '') {
    throw new AppError(400, 'courtId is required');
  }
  let id: number;
  if (typeof value === 'number') {
    id = value;
  } else if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    id = Number(value.trim());
  } else {
    throw new AppError(400, 'courtId must be a positive integer');
  }
  if (!Number.isSafeInteger(id) || id < 1) {
    throw new AppError(400, 'courtId must be a positive integer');
  }
  return id;
}

export function isValidDate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

function validateDate(value: unknown): string {
  if (!isValidDate(value)) {
    throw new AppError(400, 'date must be a valid date in YYYY-MM-DD format');
  }
  return value;
}

function validateStart(value: unknown): string {
  if (typeof value !== 'string' || !SLOT_STARTS.includes(value)) {
    throw new AppError(400, `start must be one of ${SLOT_STARTS[0]}-${SLOT_STARTS[SLOT_STARTS.length - 1]} on the hour (HH:00)`);
  }
  return value;
}

function isUniqueViolation(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const e = err as { errcode?: unknown; message?: unknown };
  // 2067 = SQLITE_CONSTRAINT_UNIQUE, 1555 = SQLITE_CONSTRAINT_PRIMARYKEY
  if (e.errcode === 2067 || e.errcode === 1555) return true;
  return typeof e.message === 'string' && e.message.includes('UNIQUE constraint failed');
}

export function openStore(dbPath: string): Store {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(`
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

  const countCourts = db.prepare('SELECT COUNT(*) AS n FROM courts');
  const insertCourt = db.prepare('INSERT INTO courts (name) VALUES (?)');
  const selectCourts = db.prepare('SELECT id, name FROM courts ORDER BY id');
  const selectCourt = db.prepare('SELECT id, name FROM courts WHERE id = ?');
  const insertBooking = db.prepare(
    'INSERT INTO bookings (court_id, date, start, name) VALUES (?, ?, ?, ?)',
  );
  const selectBookings = db.prepare(
    'SELECT id, court_id, date, start, name FROM bookings ORDER BY id',
  );
  const selectBooking = db.prepare(
    'SELECT id, court_id, date, start, name FROM bookings WHERE id = ?',
  );
  const selectBookingsForDay = db.prepare(
    'SELECT id, court_id, date, start, name FROM bookings WHERE court_id = ? AND date = ?',
  );
  const removeBooking = db.prepare('DELETE FROM bookings WHERE id = ?');

  const countRow = countCourts.get() as unknown as { n: number } | undefined;
  if (!countRow || Number(countRow.n) === 0) {
    db.exec('BEGIN');
    try {
      for (const name of ['Court 1', 'Court 2', 'Court 3']) insertCourt.run(name);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  function requireCourt(id: number): Court {
    const row = selectCourt.get(id) as unknown as CourtRow | undefined;
    if (!row) throw new AppError(404, 'Court not found');
    return { id: Number(row.id), name: row.name };
  }

  function findBooking(id: number): Booking {
    if (!Number.isSafeInteger(id) || id < 1) throw new AppError(404, 'Booking not found');
    const row = selectBooking.get(id) as unknown as BookingRow | undefined;
    if (!row) throw new AppError(404, 'Booking not found');
    return toBooking(row);
  }

  return {
    listCourts(): Court[] {
      const rows = selectCourts.all() as unknown as CourtRow[];
      return rows.map((r) => ({ id: Number(r.id), name: r.name }));
    },

    createCourt(name: unknown): Court {
      const clean = validateName(name, 'name');
      const result = insertCourt.run(clean);
      return { id: Number(result.lastInsertRowid), name: clean };
    },

    listSlots(courtId: unknown, date: unknown): Slot[] {
      const id = validateCourtId(courtId);
      const day = validateDate(date);
      requireCourt(id);
      const rows = selectBookingsForDay.all(id, day) as unknown as BookingRow[];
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
    },

    createBooking(input: unknown): Booking {
      if (typeof input !== 'object' || input === null || Array.isArray(input)) {
        throw new AppError(400, 'Request body must be a JSON object');
      }
      const body = input as Record<string, unknown>;
      const courtId = validateCourtId(body.courtId);
      const date = validateDate(body.date);
      const start = validateStart(body.start);
      const name = validateName(body.name, 'name');
      requireCourt(courtId);
      try {
        const result = insertBooking.run(courtId, date, start, name);
        return {
          id: Number(result.lastInsertRowid),
          courtId,
          date,
          start,
          end: endOf(start),
          name,
        };
      } catch (err) {
        if (isUniqueViolation(err)) {
          throw new AppError(409, 'Slot is already booked');
        }
        throw err;
      }
    },

    listBookings(): Booking[] {
      const rows = selectBookings.all() as unknown as BookingRow[];
      return rows.map(toBooking);
    },

    getBooking(id: number): Booking {
      return findBooking(id);
    },

    deleteBooking(id: number): void {
      if (!Number.isSafeInteger(id) || id < 1) throw new AppError(404, 'Booking not found');
      const result = removeBooking.run(id);
      if (Number(result.changes) === 0) throw new AppError(404, 'Booking not found');
    },

    close(): void {
      db.close();
    },
  };
}