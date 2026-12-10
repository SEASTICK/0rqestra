import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SLOT_STARTS, slotEnd } from './rules.ts';

export type Court = { id: number; name: string };

export type Booking = {
  id: number;
  courtId: number;
  date: string;
  start: string;
  end: string;
  name: string;
};

export type Slot = {
  courtId: number;
  date: string;
  start: string;
  end: string;
  booked: boolean;
  bookingId: number | null;
};

type BookingInput = { courtId: number; date: string; start: string; name: string };

type Store = {
  listCourts(): Court[];
  getCourt(id: number): Court | undefined;
  createCourt(name: string): Court;
  listSlots(courtId: number, date: string): Slot[];
  createBooking(input: BookingInput): Booking;
  listBookings(): Booking[];
  getBooking(id: number): Booking | undefined;
  deleteBooking(id: number): boolean;
  close(): void;
};

type BookingRow = {
  id: number;
  court_id: number;
  date: string;
  start: string;
  name: string;
};

export class SlotTakenError extends Error {
  constructor() {
    super('This slot is already booked.');
    this.name = 'SlotTakenError';
  }
}

function toBooking(row: BookingRow): Booking {
  return {
    id: row.id,
    courtId: row.court_id,
    date: row.date,
    start: row.start,
    end: slotEnd(row.start),
    name: row.name,
  };
}

export function openDb(path: string): Store {
  if (path !== ':memory:') {
    mkdirSync(dirname(path), { recursive: true });
  }

  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA foreign_keys = ON');
    if (path !== ':memory:') {
      db.exec('PRAGMA journal_mode = WAL');
    }

    db.exec(`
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
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(court_id, date, start)
      );
    `);

    db.prepare(`
      INSERT INTO courts (name)
      SELECT column1
      FROM (VALUES (?), (?), (?))
      WHERE NOT EXISTS (SELECT 1 FROM courts)
    `).run('Court 1', 'Court 2', 'Court 3');

    const selectCourts = db.prepare('SELECT id, name FROM courts ORDER BY id');
    const selectCourt = db.prepare('SELECT id, name FROM courts WHERE id = ?');
    const insertCourt = db.prepare('INSERT INTO courts (name) VALUES (?)');
    const selectBookedSlots = db.prepare(`
      SELECT id, start FROM bookings WHERE court_id = ? AND date = ?
    `);
    const insertBooking = db.prepare(`
      INSERT INTO bookings (court_id, date, start, name) VALUES (?, ?, ?, ?)
    `);
    const selectBookings = db.prepare(`
      SELECT id, court_id, date, start, name
      FROM bookings
      ORDER BY date, start, court_id
    `);
    const selectBooking = db.prepare(`
      SELECT id, court_id, date, start, name FROM bookings WHERE id = ?
    `);
    const removeBooking = db.prepare('DELETE FROM bookings WHERE id = ?');

    return {
      listCourts() {
        return selectCourts.all() as Court[];
      },

      getCourt(id) {
        return selectCourt.get(id) as Court | undefined;
      },

      createCourt(name) {
        const trimmedName = name.trim();
        const { lastInsertRowid } = insertCourt.run(trimmedName);
        return { id: Number(lastInsertRowid), name: trimmedName };
      },

      listSlots(courtId, date) {
        const rows = selectBookedSlots.all(courtId, date) as Pick<BookingRow, 'id' | 'start'>[];
        const bookingIds = new Map<string, number>();
        for (const row of rows) {
          bookingIds.set(row.start, row.id);
        }

        return SLOT_STARTS.map((start) => {
          const bookingId = bookingIds.get(start) ?? null;
          return {
            courtId,
            date,
            start,
            end: slotEnd(start),
            booked: bookingId !== null,
            bookingId,
          };
        });
      },

      createBooking({ courtId, date, start, name }) {
        let lastInsertRowid: number | bigint;
        try {
          ({ lastInsertRowid } = insertBooking.run(courtId, date, start, name));
        } catch (error) {
          if (
            error instanceof Error
            && (
              error.message.includes('UNIQUE constraint failed')
              || ('errcode' in error && error.errcode === 2067)
            )
          ) {
            throw new SlotTakenError();
          }
          throw error;
        }

        return { id: Number(lastInsertRowid), courtId, date, start, end: slotEnd(start), name };
      },

      listBookings() {
        return (selectBookings.all() as BookingRow[]).map(toBooking);
      },

      getBooking(id) {
        const row = selectBooking.get(id) as BookingRow | undefined;
        return row === undefined ? undefined : toBooking(row);
      },

      deleteBooking(id) {
        return Number(removeBooking.run(id).changes) > 0;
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