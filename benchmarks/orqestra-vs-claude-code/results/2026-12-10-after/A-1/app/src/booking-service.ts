import type { DatabaseSync } from 'node:sqlite';

export const SLOT_STARTS: readonly string[] = Array.from(
  { length: 14 },
  (_, i) => `${String(8 + i).padStart(2, '0')}:00`,
);

export const MAX_NAME_LENGTH = 50;

export class AppError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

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

export function slotEnd(start: string): string {
  const hour = Number(start.slice(0, 2)) + 1;
  return `${String(hour).padStart(2, '0')}:00`;
}

export function isValidDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function isValidSlotStart(value: unknown): value is string {
  return typeof value === 'string' && SLOT_STARTS.includes(value);
}

/** Validates a name; returns the trimmed name or throws a 400 AppError. */
export function validateName(value: unknown, label = 'name'): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new AppError(400, `${label} is required`);
  }
  const trimmed = value.trim();
  if (trimmed.length > MAX_NAME_LENGTH) {
    throw new AppError(400, `${label} must be at most ${MAX_NAME_LENGTH} characters`);
  }
  return trimmed;
}

/** Parses a court id from a number or a numeric string; returns null if invalid. */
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

function isUniqueViolation(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const e = err as Error & { errcode?: number; errstr?: string };
  // SQLITE_CONSTRAINT_UNIQUE = 2067, SQLITE_CONSTRAINT_PRIMARYKEY = 1555
  return e.errcode === 2067 || e.errcode === 1555 || /UNIQUE constraint failed/i.test(e.message);
}

export class BookingService {
  db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  listCourts(): Court[] {
    const rows = this.db.prepare('SELECT id, name FROM courts ORDER BY id').all() as unknown as Court[];
    return rows.map((r) => ({ id: Number(r.id), name: r.name }));
  }

  getCourt(id: number): Court | null {
    const row = this.db.prepare('SELECT id, name FROM courts WHERE id = ?').get(id) as unknown as
      | Court
      | undefined;
    return row ? { id: Number(row.id), name: row.name } : null;
  }

  createCourt(input: { name?: unknown }): Court {
    const name = validateName(input?.name);
    const result = this.db.prepare('INSERT INTO courts (name) VALUES (?)').run(name);
    return { id: Number(result.lastInsertRowid), name };
  }

  getSlots(courtIdRaw: unknown, date: unknown): Slot[] {
    if (courtIdRaw === undefined || courtIdRaw === null || courtIdRaw === '') {
      throw new AppError(400, 'courtId is required');
    }
    const courtId = parseId(courtIdRaw);
    if (courtId === null) throw new AppError(400, 'courtId must be a positive integer');
    if (!isValidDate(date)) throw new AppError(400, 'date must be a valid YYYY-MM-DD date');
    if (!this.getCourt(courtId)) throw new AppError(404, 'court not found');

    const rows = this.db
      .prepare('SELECT id, start FROM bookings WHERE court_id = ? AND date = ?')
      .all(courtId, date) as unknown as { id: number; start: string }[];
    const byStart = new Map(rows.map((r) => [r.start, Number(r.id)]));
    return SLOT_STARTS.map((start) => {
      const bookingId = byStart.get(start) ?? null;
      return { courtId, date, start, end: slotEnd(start), booked: bookingId !== null, bookingId };
    });
  }

  createBooking(input: { courtId?: unknown; date?: unknown; start?: unknown; name?: unknown }): Booking {
    if (!input || typeof input !== 'object') throw new AppError(400, 'request body must be a JSON object');
    if (input.courtId === undefined || input.courtId === null || input.courtId === '') {
      throw new AppError(400, 'courtId is required');
    }
    const courtId = parseId(input.courtId);
    if (courtId === null) throw new AppError(400, 'courtId must be a positive integer');
    if (!isValidDate(input.date)) throw new AppError(400, 'date must be a valid YYYY-MM-DD date');
    if (!isValidSlotStart(input.start)) {
      throw new AppError(400, `start must be one of ${SLOT_STARTS.join(', ')}`);
    }
    const name = validateName(input.name);
    if (!this.getCourt(courtId)) throw new AppError(404, 'court not found');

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
      if (isUniqueViolation(err)) throw new AppError(409, 'slot is already booked');
      throw err;
    }
  }

  listBookings(): Booking[] {
    const rows = this.db
      .prepare('SELECT id, court_id, date, start, name FROM bookings ORDER BY date, start, court_id')
      .all() as unknown as BookingRow[];
    return rows.map(toBooking);
  }

  getBooking(idRaw: unknown): Booking {
    const id = parseId(idRaw);
    if (id === null) throw new AppError(404, 'booking not found');
    const row = this.db
      .prepare('SELECT id, court_id, date, start, name FROM bookings WHERE id = ?')
      .get(id) as unknown as BookingRow | undefined;
    if (!row) throw new AppError(404, 'booking not found');
    return toBooking(row);
  }

  cancelBooking(idRaw: unknown): void {
    const id = parseId(idRaw);
    if (id === null) throw new AppError(404, 'booking not found');
    const result = this.db.prepare('DELETE FROM bookings WHERE id = ?').run(id);
    if (Number(result.changes) === 0) throw new AppError(404, 'booking not found');
  }
}
