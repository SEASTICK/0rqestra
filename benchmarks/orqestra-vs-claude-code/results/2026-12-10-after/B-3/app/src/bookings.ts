import type { DatabaseSync } from 'node:sqlite';

export class BookingError extends Error {
  readonly status: 400 | 404 | 409;

  constructor(status: 400 | 404 | 409, message: string) {
    super(message);
    this.name = 'BookingError';
    this.status = status;
  }
}

function timeAt(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`;
}

export const SLOT_STARTS: readonly string[] = Object.freeze(
  Array.from({ length: 14 }, (_, index) => timeAt(index + 8)),
);

type Court = { id: number; name: string };
type BookingRow = { id: number; courtId: number; date: string; start: string; name: string };
type Booking = BookingRow & { end: string };
type BookingInput = { courtId?: unknown; date?: unknown; start?: unknown; name?: unknown };

const bookingColumns = 'id, court_id AS courtId, date, start, name';

function slotEnd(start: string): string {
  return timeAt(Number(start.slice(0, 2)) + 1);
}

function toBooking(row: BookingRow): Booking {
  return { ...row, end: slotEnd(row.start) };
}

function validateName(value: unknown): string {
  if (typeof value !== 'string' || value.length > 50 || value.trim() === '') {
    throw new BookingError(400, 'Name must contain 1 to 50 characters.');
  }
  return value.trim();
}

function validateDate(value: unknown): asserts value is string {
  if (
    typeof value !== 'string' ||
    value.length !== 10 ||
    !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) ||
    value.startsWith('0000-')
  ) {
    throw new BookingError(400, 'Date must be a valid calendar date in YYYY-MM-DD format.');
  }

  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new BookingError(400, 'Date must be a valid calendar date in YYYY-MM-DD format.');
  }
}

function validateCourtId(value: unknown): asserts value is number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new BookingError(400, 'Court ID must be an integer.');
  }
}

function requireCourt(db: DatabaseSync, id: number): void {
  if (!db.prepare('SELECT id FROM courts WHERE id = ?').get(id)) {
    throw new BookingError(404, 'Court not found.');
  }
}

function isBookingId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export function listCourts(db: DatabaseSync): Court[] {
  return db.prepare('SELECT id, name FROM courts ORDER BY id').all() as Court[];
}

export function createCourt(db: DatabaseSync, name: unknown): Court {
  const validatedName = validateName(name);
  const result = db.prepare('INSERT INTO courts (name) VALUES (?)').run(validatedName);
  return { id: Number(result.lastInsertRowid), name: validatedName };
}

export function getSlots(db: DatabaseSync, courtId: unknown, date: unknown) {
  validateCourtId(courtId);
  validateDate(date);
  requireCourt(db, courtId);

  const rows = db.prepare(`
    SELECT start, id FROM bookings WHERE court_id = ? AND date = ?
  `).all(courtId, date) as Pick<BookingRow, 'start' | 'id'>[];
  const bookingIds = new Map(rows.map(({ start, id }) => [start, id]));

  return SLOT_STARTS.map((start) => {
    const bookingId = bookingIds.get(start) ?? null;
    return { courtId, date, start, end: slotEnd(start), booked: bookingId !== null, bookingId };
  });
}

export function createBooking(db: DatabaseSync, input: unknown): Booking {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new BookingError(400, 'Booking input must be an object.');
  }

  const { courtId, date, start, name } = input as BookingInput;
  validateCourtId(courtId);
  validateDate(date);
  if (typeof start !== 'string' || !SLOT_STARTS.includes(start)) {
    throw new BookingError(400, 'Start must be a valid slot start.');
  }
  const validatedName = validateName(name);
  requireCourt(db, courtId);

  try {
    const result = db.prepare(`
      INSERT INTO bookings (court_id, date, start, name) VALUES (?, ?, ?, ?)
    `).run(courtId, date, start, validatedName);
    return toBooking({ id: Number(result.lastInsertRowid), courtId, date, start, name: validatedName });
  } catch (error) {
    // SQLITE_CONSTRAINT_UNIQUE is the slot constraint on this insert.
    if (error instanceof Error && 'errcode' in error && error.errcode === 2067) {
      throw new BookingError(409, 'Slot is already booked.');
    }
    throw error;
  }
}

export function listBookings(db: DatabaseSync): Booking[] {
  const rows = db.prepare(`SELECT ${bookingColumns} FROM bookings ORDER BY id`).all() as BookingRow[];
  return rows.map(toBooking);
}

export function getBooking(db: DatabaseSync, id: unknown): Booking {
  if (isBookingId(id)) {
    const row = db.prepare(`SELECT ${bookingColumns} FROM bookings WHERE id = ?`)
      .get(id) as BookingRow | undefined;
    if (row) {
      return toBooking(row);
    }
  }
  throw new BookingError(404, 'Booking not found.');
}

export function deleteBooking(db: DatabaseSync, id: unknown): void {
  if (isBookingId(id)) {
    const result = db.prepare('DELETE FROM bookings WHERE id = ?').run(id);
    if (Number(result.changes) > 0) {
      return;
    }
  }
  throw new BookingError(404, 'Booking not found.');
}