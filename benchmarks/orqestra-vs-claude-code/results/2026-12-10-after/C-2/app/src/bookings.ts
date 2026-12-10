import type { DatabaseSync } from 'node:sqlite';

export class BookingError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'BookingError';
    this.status = status;
  }
}

export interface Court {
  id: number;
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

export interface Booking {
  id: number;
  courtId: number;
  date: string;
  start: string;
  end: string;
  name: string;
}

/** Raw (unvalidated) input for createBooking, e.g. a parsed JSON request body. */
export interface BookingInput {
  courtId: unknown;
  date: unknown;
  start: unknown;
  name: unknown;
}

/** The 14 one-hour slot starts: '08:00', '09:00', ... '21:00'. */
export const SLOT_STARTS: readonly string[] = Object.freeze(
  Array.from({ length: 14 }, (_, i) => `${String(8 + i).padStart(2, '0')}:00`),
);

const MAX_NAME_LENGTH = 50;

// SQLite extended result codes
const SQLITE_CONSTRAINT_UNIQUE = 2067;
const SQLITE_CONSTRAINT_PRIMARYKEY = 1555;
const SQLITE_CONSTRAINT_FOREIGNKEY = 787;

interface BookingRow {
  id: number | bigint;
  court_id: number | bigint;
  date: string;
  start: string;
  name: string;
}

interface CourtRow {
  id: number | bigint;
  name: string;
}

// ---------- helpers ----------

function endOf(start: string): string {
  const hour = Number(start.slice(0, 2)) + 1;
  return `${String(hour).padStart(2, '0')}:00`;
}

function toBooking(row: BookingRow): Booking {
  return {
    id: Number(row.id),
    courtId: Number(row.court_id),
    date: String(row.date),
    start: String(row.start),
    end: endOf(String(row.start)),
    name: String(row.name),
  };
}

function toCourt(row: CourtRow): Court {
  return { id: Number(row.id), name: String(row.name) };
}

function validateName(raw: unknown): string {
  if (raw === undefined || raw === null) {
    throw new BookingError(400, 'name is required');
  }
  if (typeof raw !== 'string') {
    throw new BookingError(400, 'name must be a string');
  }
  const name = raw.trim();
  if (name.length === 0) {
    throw new BookingError(400, 'name must not be empty');
  }
  if (name.length > MAX_NAME_LENGTH) {
    throw new BookingError(400, `name must be at most ${MAX_NAME_LENGTH} characters`);
  }
  return name;
}

function isValidDate(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(0);
  d.setUTCFullYear(year, month - 1, day);
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

function validateDate(raw: unknown): string {
  if (typeof raw !== 'string' || !isValidDate(raw)) {
    throw new BookingError(400, 'date must be a valid YYYY-MM-DD date');
  }
  return raw;
}

function validateStart(raw: unknown): string {
  if (typeof raw !== 'string' || !SLOT_STARTS.includes(raw)) {
    throw new BookingError(400, `start must be one of ${SLOT_STARTS.join(', ')}`);
  }
  return raw;
}

/** Accepts a positive integer number or a numeric string (e.g. from a query string). */
function parsePositiveInt(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isSafeInteger(raw) && raw > 0 ? raw : null;
  }
  if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
    const n = Number(raw.trim());
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }
  return null;
}

function validateCourtId(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') {
    throw new BookingError(400, 'courtId is required');
  }
  const id = parsePositiveInt(raw);
  if (id === null) {
    throw new BookingError(400, 'courtId must be a positive integer');
  }
  return id;
}

function courtExists(db: DatabaseSync, courtId: number): boolean {
  return db.prepare('SELECT 1 AS one FROM courts WHERE id = ?').get(courtId) !== undefined;
}

function requireCourt(db: DatabaseSync, courtId: number): void {
  if (!courtExists(db, courtId)) {
    throw new BookingError(404, 'court not found');
  }
}

function sqliteErrcode(err: unknown): number | undefined {
  if (typeof err === 'object' && err !== null && 'errcode' in err) {
    const code = (err as { errcode: unknown }).errcode;
    if (typeof code === 'number') return code;
  }
  return undefined;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// ---------- courts ----------

export function listCourts(db: DatabaseSync): Court[] {
  const rows = db.prepare('SELECT id, name FROM courts ORDER BY id').all() as unknown as CourtRow[];
  return rows.map(toCourt);
}

export function createCourt(db: DatabaseSync, name: unknown): Court {
  const clean = validateName(name);
  const result = db.prepare('INSERT INTO courts (name) VALUES (?)').run(clean);
  return { id: Number(result.lastInsertRowid), name: clean };
}

// ---------- slots ----------

export function getSlots(db: DatabaseSync, courtId: number, date: string): Slot[] {
  // The app has already checked courtId; validate again defensively (400 on bad input).
  const id = validateCourtId(courtId);
  const day = validateDate(date);
  requireCourt(db, id);

  const rows = db
    .prepare('SELECT id, start FROM bookings WHERE court_id = ? AND date = ?')
    .all(id, day) as unknown as { id: number | bigint; start: string }[];

  const byStart = new Map<string, number>();
  for (const row of rows) byStart.set(String(row.start), Number(row.id));

  return SLOT_STARTS.map((start) => {
    const bookingId = byStart.get(start);
    return {
      courtId: id,
      date: day,
      start,
      end: endOf(start),
      booked: bookingId !== undefined,
      bookingId: bookingId ?? null,
    };
  });
}

// ---------- bookings ----------

export function createBooking(db: DatabaseSync, input: BookingInput): Booking {
  // Callers may pass an untyped request body; guard against non-objects at runtime.
  const rawInput: unknown = input;
  if (typeof rawInput !== 'object' || rawInput === null || Array.isArray(rawInput)) {
    throw new BookingError(400, 'request body must be a JSON object');
  }
  const body = rawInput as Partial<BookingInput>;

  const courtId = validateCourtId(body.courtId);
  const date = validateDate(body.date);
  const start = validateStart(body.start);
  const name = validateName(body.name);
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
      end: endOf(start),
      name,
    };
  } catch (err) {
    const code = sqliteErrcode(err);
    const msg = errorMessage(err);
    if (
      code === SQLITE_CONSTRAINT_UNIQUE ||
      code === SQLITE_CONSTRAINT_PRIMARYKEY ||
      /UNIQUE constraint failed/i.test(msg)
    ) {
      throw new BookingError(409, 'slot already booked');
    }
    if (code === SQLITE_CONSTRAINT_FOREIGNKEY || /FOREIGN KEY constraint failed/i.test(msg)) {
      throw new BookingError(404, 'court not found');
    }
    throw err;
  }
}

export function listBookings(db: DatabaseSync): Booking[] {
  const rows = db
    .prepare('SELECT id, court_id, date, start, name FROM bookings ORDER BY date, start, court_id, id')
    .all() as unknown as BookingRow[];
  return rows.map(toBooking);
}

export function getBooking(db: DatabaseSync, id: unknown): Booking {
  const bookingId = parsePositiveInt(id);
  if (bookingId === null) {
    throw new BookingError(404, 'booking not found');
  }
  const row = db
    .prepare('SELECT id, court_id, date, start, name FROM bookings WHERE id = ?')
    .get(bookingId) as unknown as BookingRow | undefined;
  if (!row) {
    throw new BookingError(404, 'booking not found');
  }
  return toBooking(row);
}

export function deleteBooking(db: DatabaseSync, id: unknown): void {
  const bookingId = parsePositiveInt(id);
  if (bookingId === null) {
    throw new BookingError(404, 'booking not found');
  }
  const result = db.prepare('DELETE FROM bookings WHERE id = ?').run(bookingId);
  if (Number(result.changes) === 0) {
    throw new BookingError(404, 'booking not found');
  }
}