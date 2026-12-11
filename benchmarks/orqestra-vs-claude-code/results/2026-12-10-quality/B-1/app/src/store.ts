import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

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

export interface BookingInput {
  courtId: number;
  date: string;
  start: string;
  name: string;
}

export interface Store {
  listCourts(): Court[];
  createCourt(name: string): Court;
  listSlots(courtId: number, date: string): Slot[];
  createBooking(input: BookingInput): Booking;
  listBookings(): Booking[];
  getBooking(id: number): Booking;
  cancelBooking(id: number): void;
  close(): void;
}

export class StoreError extends Error {
  readonly status: 400 | 404 | 409;

  constructor(status: 400 | 404 | 409, message: string) {
    super(message);
    this.name = 'StoreError';
    this.status = status;
  }
}

const openingHour = 8;
const closingHour = 22;

function formatHour(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`;
}

const slotTimes = Array.from({ length: closingHour - openingHour }, (_, index) => ({
  start: formatHour(openingHour + index),
  end: formatHour(openingHour + index + 1),
}));

function validateName(value: unknown): string {
  if (typeof value !== 'string' || value.length > 50 || value.trim() === '') {
    throw new StoreError(400, 'Name must contain 1 to 50 characters');
  }
  return value.trim();
}

function validateCourtId(value: unknown): void {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new StoreError(400, 'courtId must be an integer');
  }
}

function validateDate(value: unknown): void {
  if (typeof value !== 'string' || value.length !== 10 || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new StoreError(400, 'Date must be a valid YYYY-MM-DD date');
  }
  const timestamp = Date.parse(`${value}T00:00:00Z`);
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== value) {
    throw new StoreError(400, 'Date must be a valid YYYY-MM-DD date');
  }
}

export function openStore(dbPath = process.env.DB_PATH ?? './data/padel.db'): Store {
  if (dbPath !== ':memory:' && dbPath !== '') {
    mkdirSync(dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath, { enableForeignKeyConstraints: true });
  try {
    db.exec(`
      PRAGMA busy_timeout = 5000;
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS courts (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS bookings (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        court_id INTEGER NOT NULL REFERENCES courts(id),
        date TEXT NOT NULL CHECK (
          date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
          AND date(date, '+0 days') IS date
        ),
        start TEXT NOT NULL CHECK (
          start GLOB '[0-9][0-9]:00' AND start >= '08:00' AND start <= '21:00'
        ),
        name TEXT NOT NULL,
        UNIQUE (court_id, date, start)
      ) STRICT;
    `);
    db.prepare(`
      INSERT INTO courts (name)
      SELECT name FROM (SELECT ? AS name UNION ALL SELECT ? UNION ALL SELECT ?)
      WHERE NOT EXISTS (SELECT 1 FROM courts)
    `).run('Court 1', 'Court 2', 'Court 3');
    db.exec('COMMIT');

    const selectCourts = db.prepare('SELECT id, name FROM courts ORDER BY id');
    const insertCourt = db.prepare('INSERT INTO courts (name) VALUES (?) RETURNING id, name');
    const selectCourt = db.prepare('SELECT id FROM courts WHERE id = ?');
    const selectDay = db.prepare('SELECT id, start FROM bookings WHERE court_id = ? AND date = ?');
    const bookingColumns = "id, court_id AS courtId, date, start, time(start, '+1 hour', 'subsec') AS endTime, name";
    const selectBookings = db.prepare(`SELECT ${bookingColumns} FROM bookings ORDER BY date, start, court_id, id`);
    const selectBooking = db.prepare(`SELECT ${bookingColumns} FROM bookings WHERE id = ?`);
    const insertBooking = db.prepare(`
      INSERT INTO bookings (court_id, date, start, name) VALUES (?, ?, ?, ?)
      ON CONFLICT (court_id, date, start) DO NOTHING
      RETURNING ${bookingColumns}
    `);
    const deleteBooking = db.prepare('DELETE FROM bookings WHERE id = ?');

    function requireCourt(courtId: number): void {
      if (!selectCourt.get(courtId)) {
        throw new StoreError(404, 'Court not found');
      }
    }

    function toBooking(row: NonNullable<ReturnType<typeof selectBooking.get>>): Booking {
      return {
        id: row.id as number,
        courtId: row.courtId as number,
        date: row.date as string,
        start: row.start as string,
        end: (row.endTime as string).slice(0, 5),
        name: row.name as string,
      };
    }

    return {
      listCourts() {
        return selectCourts.all() as unknown as Court[];
      },
      createCourt(name) {
        return insertCourt.get(validateName(name)) as unknown as Court;
      },
      listSlots(courtId, date) {
        validateCourtId(courtId);
        validateDate(date);
        requireCourt(courtId);
        const bookings = new Map(
          selectDay.all(courtId, date).map((row) => [row.start as string, row.id as number]),
        );
        return slotTimes.map(({ start, end }) => {
          const bookingId = bookings.get(start) ?? null;
          return { courtId, date, start, end, booked: bookingId !== null, bookingId };
        });
      },
      createBooking(input) {
        if (input === null || typeof input !== 'object') {
          throw new StoreError(400, 'Booking input must be an object');
        }
        const { courtId, date, start } = input;
        const name = validateName(input.name);
        validateCourtId(courtId);
        validateDate(date);
        if (!slotTimes.some((slot) => slot.start === start)) {
          throw new StoreError(400, 'Start must be an hourly slot from 08:00 through 21:00');
        }
        requireCourt(courtId);
        const row = insertBooking.get(courtId, date, start, name);
        if (!row) {
          throw new StoreError(409, 'Slot already booked');
        }
        return toBooking(row);
      },
      listBookings() {
        return selectBookings.all().map(toBooking);
      },
      getBooking(id) {
        const row = Number.isSafeInteger(id) ? selectBooking.get(id) : undefined;
        if (!row) {
          throw new StoreError(404, 'Booking not found');
        }
        return toBooking(row);
      },
      cancelBooking(id) {
        if (!Number.isSafeInteger(id) || Number(deleteBooking.run(id).changes) === 0) {
          throw new StoreError(404, 'Booking not found');
        }
      },
      close() {
        db.close();
      },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}