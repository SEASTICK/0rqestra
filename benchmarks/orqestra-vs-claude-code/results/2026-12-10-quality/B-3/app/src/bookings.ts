import type { DatabaseSync } from 'node:sqlite';

export type BookingStatus = 400 | 404 | 409;

export class BookingError extends Error {
  status: BookingStatus;

  constructor(status: BookingStatus, message: string) {
    super(message);
    this.name = 'BookingError';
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

export type NewBooking = {
  courtId: unknown;
  date: unknown;
  start: unknown;
  name: unknown;
};

/** The 14 slot starts: "08:00" .. "21:00". */
export const SLOT_STARTS: readonly string[] = Array.from(
  { length: 14 },
  (_, i) => `${String(8 + i).padStart(2, '0')}:00`,
);

const MAX_NAME_LENGTH = 50;

type BookingRow = { id: number; court_id: number; date: string; start: string; name: string };
type CourtRow = { id: number; name: string };

// ---------- validation helpers ----------

export function slotEnd(start: string): string {
  const hour = Number(start.slice(0, 2));
  return `${String(hour + 1).padStart(2, '0')}:00`;
}

export function isValidDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(0);
  dt.setUTCFullYear(y, m - 1, d);
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function validateName(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new BookingError(400, `${label} is required`);
  }
  if (value.length > MAX_NAME_LENGTH) {
    throw new BookingError(400, `${label} must be at most ${MAX_NAME_LENGTH} characters`);
  }
  return value.trim();
}

function validateDate(value: unknown): string {
  if (!isValidDate(value)) {
    throw new BookingError(400, 'date must be a valid YYYY-MM-DD date');
  }
  return value;
}

function validateStart(value: unknown): string {
  if (typeof value !== 'string' || !SLOT_STARTS.includes(value)) {
    throw new BookingError(400, 'start must be one of 08:00 .. 21:00');
  }
  return value;
}

/** Accepts a positive integer or a string of digits (e.g. from a query string). */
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

function validateCourtId(value: unknown): number {
  if (value === undefined || value === null || value === '') {
    throw new BookingError(400, 'courtId is required');
  }
  const id = parseId(value);
  if (id === null) {
    throw new BookingError(400, 'courtId must be a positive integer');
  }
  return id;
}

function requireCourt(db: DatabaseSync, courtId: number): void {
  const row = db.prepare('SELECT id FROM courts WHERE id = ?').get(courtId);
  if (!row) throw new BookingError(404, 'court not found');
}

function isUniqueViolation(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const e = err as { errcode?: unknown; message?: unknown };
  // 2067 = SQLITE_CONSTRAINT_UNIQUE, 1555 = SQLITE_CONSTRAINT_PRIMARYKEY
  if (e.errcode === 2067 || e.errcode === 1555) return true;
  return typeof e.message === 'string' && e.message.includes('UNIQUE constraint failed');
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

// ---------- courts ----------

export function listCourts(db: DatabaseSync): Court[] {
  const rows = db.prepare('SELECT id, name FROM courts ORDER BY id').all() as unknown as CourtRow[];
  return rows.map((r) => ({ id: Number(r.id), name: r.name }));
}

export function createCourt(db: DatabaseSync, name: unknown): Court {
  const clean = validateName(name, 'name');
  const result = db.prepare('INSERT INTO courts (name) VALUES (?)').run(clean);
  return { id: Number(result.lastInsertRowid), name: clean };
}

// ---------- slots ----------

export function getSlots(db: DatabaseSync, courtId: unknown, date: unknown): Slot[] {
  const id = validateCourtId(courtId);
  const day = validateDate(date);
  requireCourt(db, id);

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

export function listBookings(db: DatabaseSync): Booking[] {
  const rows = db
    .prepare('SELECT id, court_id, date, start, name FROM bookings ORDER BY date, start, court_id, id')
    .all() as unknown as BookingRow[];
  return rows.map(toBooking);
}

export function getBooking(db: DatabaseSync, id: unknown): Booking {
  const bookingId = parseId(id);
  if (bookingId === null) throw new BookingError(404, 'booking not found');
  const row = db
    .prepare('SELECT id, court_id, date, start, name FROM bookings WHERE id = ?')
    .get(bookingId) as unknown as BookingRow | undefined;
  if (!row) throw new BookingError(404, 'booking not found');
  return toBooking(row);
}

export function createBooking(db: DatabaseSync, input: NewBooking): Booking {
  if (typeof input !== 'object' || input === null) {
    throw new BookingError(400, 'request body must be a JSON object');
  }
  const name = validateName(input.name, 'name');
  const date = validateDate(input.date);
  const start = validateStart(input.start);
  const courtId = input.courtId;
  if (courtId === undefined || courtId === null || courtId === '') {
    throw new BookingError(400, 'courtId is required');
  }
  if (typeof courtId !== 'number' || !Number.isSafeInteger(courtId) || courtId <= 0) {
    throw new BookingError(400, 'courtId must be a positive integer');
  }
  requireCourt(db, courtId);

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
    if (isUniqueViolation(err)) {
      throw new BookingError(409, 'slot already booked');
    }
    throw err;
  }
}

export function cancelBooking(db: DatabaseSync, id: unknown): void {
  const bookingId = parseId(id);
  if (bookingId === null) throw new BookingError(404, 'booking not found');
  const result = db.prepare('DELETE FROM bookings WHERE id = ?').run(bookingId);
  if (Number(result.changes) === 0) throw new BookingError(404, 'booking not found');
}