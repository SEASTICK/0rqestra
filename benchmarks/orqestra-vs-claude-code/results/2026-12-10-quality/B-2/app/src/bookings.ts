import type { DatabaseSync } from 'node:sqlite';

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

export class BookingError extends Error {
  status: 400 | 404 | 409;

  constructor(status: 400 | 404 | 409, message: string) {
    super(message);
    this.name = 'BookingError';
    this.status = status;
  }
}

/** The 14 slot starts: 08:00 .. 21:00. */
const SLOT_STARTS: readonly string[] = Array.from({ length: 14 }, (_, i) => pad(8 + i) + ':00');

const MAX_NAME_LENGTH = 50;

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function endOf(start: string): string {
  return pad(Number(start.slice(0, 2)) + 1) + ':00';
}

// ---------- validation ----------

function validateName(name: unknown, label = 'name'): string {
  if (typeof name !== 'string') {
    throw new BookingError(400, `${label} is required`);
  }
  if (name.length > MAX_NAME_LENGTH) {
    throw new BookingError(400, `${label} must be at most ${MAX_NAME_LENGTH} characters`);
  }
  const trimmed = name.trim();
  if (trimmed.length === 0) {
    throw new BookingError(400, `${label} must not be empty`);
  }
  return trimmed;
}

function validateDate(date: unknown): string {
  if (typeof date !== 'string' || date.length !== 10 || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new BookingError(400, 'date must be a valid YYYY-MM-DD date');
  }
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  const day = Number(date.slice(8, 10));
  const d = new Date(0);
  d.setUTCFullYear(year, month - 1, day);
  if (
    month < 1 ||
    month > 12 ||
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== month - 1 ||
    d.getUTCDate() !== day
  ) {
    throw new BookingError(400, 'date must be a valid YYYY-MM-DD date');
  }
  return date;
}

function validateStart(start: unknown): string {
  if (typeof start !== 'string' || !SLOT_STARTS.includes(start)) {
    throw new BookingError(400, `start must be one of ${SLOT_STARTS[0]} .. ${SLOT_STARTS[SLOT_STARTS.length - 1]}`);
  }
  return start;
}

/** Accepts a positive integer, or a string of digits (e.g. from a query string). */
function validateCourtId(courtId: unknown): number {
  if (courtId === undefined || courtId === null || courtId === '') {
    throw new BookingError(400, 'courtId is required');
  }
  let n: number;
  if (typeof courtId === 'number') {
    n = courtId;
  } else if (typeof courtId === 'string' && /^\d+$/.test(courtId.trim())) {
    n = Number(courtId.trim());
  } else {
    throw new BookingError(400, 'courtId must be a positive integer');
  }
  if (!Number.isSafeInteger(n) || n <= 0) {
    throw new BookingError(400, 'courtId must be a positive integer');
  }
  return n;
}

function requireCourt(db: DatabaseSync, courtId: number): void {
  const row = db.prepare('SELECT id FROM courts WHERE id = ?').get(courtId);
  if (!row) {
    throw new BookingError(404, `court ${courtId} not found`);
  }
}

function isUniqueViolation(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const e = err as Error & { errcode?: number };
  // 2067 = SQLITE_CONSTRAINT_UNIQUE, 1555 = SQLITE_CONSTRAINT_PRIMARYKEY
  return e.errcode === 2067 || e.errcode === 1555 || /UNIQUE constraint failed/i.test(e.message);
}

// ---------- rows ----------

type BookingRow = { id: number | bigint; courtId: number | bigint; date: string; start: string; name: string };

const BOOKING_COLUMNS = 'id, court_id AS courtId, date, start, name';

function toBooking(row: BookingRow): Booking {
  return {
    id: Number(row.id),
    courtId: Number(row.courtId),
    date: row.date,
    start: row.start,
    end: endOf(row.start),
    name: row.name,
  };
}

// ---------- courts ----------

export function listCourts(db: DatabaseSync): Court[] {
  const rows = db.prepare('SELECT id, name FROM courts ORDER BY id').all() as unknown as {
    id: number | bigint;
    name: string;
  }[];
  return rows.map((r) => ({ id: Number(r.id), name: r.name }));
}

export function createCourt(db: DatabaseSync, name: unknown): Court {
  const valid = validateName(name);
  const result = db.prepare('INSERT INTO courts (name) VALUES (?)').run(valid);
  return { id: Number(result.lastInsertRowid), name: valid };
}

// ---------- slots ----------

export function getSlots(db: DatabaseSync, courtId: unknown, date: unknown): Slot[] {
  const id = validateCourtId(courtId);
  const day = validateDate(date);
  requireCourt(db, id);

  const rows = db
    .prepare('SELECT id, start FROM bookings WHERE court_id = ? AND date = ?')
    .all(id, day) as unknown as { id: number | bigint; start: string }[];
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

// ---------- bookings ----------

export function createBooking(
  db: DatabaseSync,
  input: { courtId: unknown; date: unknown; start: unknown; name: unknown },
): Booking {
  const src = (input ?? {}) as { courtId?: unknown; date?: unknown; start?: unknown; name?: unknown };
  if (typeof src.courtId !== 'number') {
    throw new BookingError(400, 'courtId must be a positive integer');
  }
  const courtId = validateCourtId(src.courtId);
  const date = validateDate(src.date);
  const start = validateStart(src.start);
  const name = validateName(src.name);
  requireCourt(db, courtId);

  try {
    const result = db
      .prepare('INSERT INTO bookings (court_id, date, start, name) VALUES (?, ?, ?, ?)')
      .run(courtId, date, start, name);
    return { id: Number(result.lastInsertRowid), courtId, date, start, end: endOf(start), name };
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new BookingError(409, `slot ${start} on ${date} is already booked`);
    }
    throw err;
  }
}

export function listBookings(db: DatabaseSync): Booking[] {
  const rows = db
    .prepare(`SELECT ${BOOKING_COLUMNS} FROM bookings ORDER BY date, start, court_id, id`)
    .all() as unknown as BookingRow[];
  return rows.map(toBooking);
}

export function getBooking(db: DatabaseSync, id: number): Booking {
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new BookingError(404, 'booking not found');
  }
  const row = db.prepare(`SELECT ${BOOKING_COLUMNS} FROM bookings WHERE id = ?`).get(id) as unknown as
    | BookingRow
    | undefined;
  if (!row) {
    throw new BookingError(404, 'booking not found');
  }
  return toBooking(row);
}

export function deleteBooking(db: DatabaseSync, id: number): void {
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new BookingError(404, 'booking not found');
  }
  const result = db.prepare('DELETE FROM bookings WHERE id = ?').run(id);
  if (Number(result.changes) === 0) {
    throw new BookingError(404, 'booking not found');
  }
}