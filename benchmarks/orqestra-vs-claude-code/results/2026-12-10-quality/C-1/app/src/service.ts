import type { DatabaseSync } from 'node:sqlite';

export class BookingError extends Error {
  status: number;

  constructor(status: number, message: string) {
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

/** The 14 one-hour slot starts: 08:00 ... 21:00. */
export const SLOT_STARTS: readonly string[] = Array.from(
  { length: 14 },
  (_, i) => `${String(8 + i).padStart(2, '0')}:00`,
);

const MAX_NAME_LENGTH = 50;

type CourtRow = { id: number; name: string };
type BookingRow = { id: number; court_id: number; date: string; start: string; name: string };

// ---------- helpers ----------

function slotEnd(start: string): string {
  const hour = Number(start.slice(0, 2)) + 1;
  return `${String(hour).padStart(2, '0')}:00`;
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

/** Parses a positive integer from a number or a digit-only string; returns null otherwise. */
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

/** True when value is a 'YYYY-MM-DD' string that is a real calendar date. */
export function isValidDate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

function validateName(value: unknown): string {
  if (typeof value !== 'string') throw new BookingError(400, 'name is required');
  const name = value.trim();
  if (name.length === 0) throw new BookingError(400, 'name must not be empty');
  if (name.length > MAX_NAME_LENGTH) {
    throw new BookingError(400, `name must be at most ${MAX_NAME_LENGTH} characters`);
  }
  return name;
}

function findCourt(db: DatabaseSync, id: number): Court | undefined {
  const row = db.prepare('SELECT id, name FROM courts WHERE id = ?').get(id) as unknown as
    | CourtRow
    | undefined;
  return row ? { id: Number(row.id), name: row.name } : undefined;
}

function isUniqueViolation(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const e = err as Error & { errcode?: number };
  // 2067 = SQLITE_CONSTRAINT_UNIQUE, 1555 = SQLITE_CONSTRAINT_PRIMARYKEY
  return e.errcode === 2067 || e.errcode === 1555 || /UNIQUE constraint failed/i.test(e.message);
}

// ---------- courts ----------

export function listCourts(db: DatabaseSync): Court[] {
  const rows = db.prepare('SELECT id, name FROM courts ORDER BY id').all() as unknown as CourtRow[];
  return rows.map((r) => ({ id: Number(r.id), name: r.name }));
}

export function createCourt(db: DatabaseSync, name: unknown): Court {
  const clean = validateName(name);
  const result = db.prepare('INSERT INTO courts (name) VALUES (?)').run(clean);
  return { id: Number(result.lastInsertRowid), name: clean };
}

// ---------- slots ----------

export function getSlots(db: DatabaseSync, courtId: unknown, date: unknown): Slot[] {
  // server.ts passes Number(query.courtId), so a missing courtId arrives as NaN.
  if (
    courtId === undefined ||
    courtId === null ||
    courtId === '' ||
    (typeof courtId === 'number' && Number.isNaN(courtId))
  ) {
    throw new BookingError(400, 'courtId is required');
  }
  const id = parseId(courtId);
  if (id === null) throw new BookingError(400, 'courtId must be a positive integer');
  if (!isValidDate(date)) throw new BookingError(400, 'date must be a valid YYYY-MM-DD date');
  const day: string = date;
  if (!findCourt(db, id)) throw new BookingError(404, 'court not found');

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

export function createBooking(db: DatabaseSync, input: unknown): Booking {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new BookingError(400, 'request body must be a JSON object');
  }
  const body = input as Record<string, unknown>;

  const courtId = parseId(body.courtId);
  if (courtId === null) throw new BookingError(400, 'courtId must be a positive integer');
  const rawDate = body.date;
  if (!isValidDate(rawDate)) throw new BookingError(400, 'date must be a valid YYYY-MM-DD date');
  const date: string = rawDate;
  const rawStart = body.start;
  if (typeof rawStart !== 'string' || !SLOT_STARTS.includes(rawStart)) {
    throw new BookingError(400, 'start must be one of 08:00 to 21:00 on the hour');
  }
  const start: string = rawStart;
  const name = validateName(body.name);

  if (!findCourt(db, courtId)) throw new BookingError(404, 'court not found');

  let id: number;
  try {
    const result = db
      .prepare('INSERT INTO bookings (court_id, date, start, name) VALUES (?, ?, ?, ?)')
      .run(courtId, date, start, name);
    id = Number(result.lastInsertRowid);
  } catch (err) {
    if (isUniqueViolation(err)) throw new BookingError(409, 'slot already booked');
    throw err;
  }

  return { id, courtId, date, start, end: slotEnd(start), name };
}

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

export function deleteBooking(db: DatabaseSync, id: unknown): void {
  const bookingId = parseId(id);
  if (bookingId === null) throw new BookingError(404, 'booking not found');
  const result = db.prepare('DELETE FROM bookings WHERE id = ?').run(bookingId);
  if (Number(result.changes) === 0) throw new BookingError(404, 'booking not found');
}