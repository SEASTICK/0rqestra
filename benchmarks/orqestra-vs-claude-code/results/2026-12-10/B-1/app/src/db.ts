import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { SQLOutputValue } from 'node:sqlite';

export const SLOT_STARTS: readonly string[] = [
  '08:00', '09:00', '10:00', '11:00', '12:00', '13:00', '14:00',
  '15:00', '16:00', '17:00', '18:00', '19:00', '20:00', '21:00',
];

export function slotEnd(start: string): string {
  const endHour = Number(start.slice(0, 2)) + 1;
  return `${String(endHour).padStart(2, '0')}:00`;
}

export type Court = {
  id: number;
  name: string;
};

export type Booking = {
  id: number;
  courtId: number;
  date: string;
  start: string;
  end: string;
  name: string;
};

type NewBooking = Pick<Booking, 'courtId' | 'date' | 'start' | 'name'>;
type Row = Record<string, SQLOutputValue>;

export interface Db {
  listCourts(): Court[];
  getCourt(id: number): Court | undefined;
  createCourt(name: string): Court;
  listBookings(): Booking[];
  getBooking(id: number): Booking | undefined;
  bookingsFor(courtId: number, date: string): Booking[];
  createBooking(booking: NewBooking): Booking;
  deleteBooking(id: number): boolean;
  close(): void;
}

export class SlotTakenError extends Error {
  constructor() {
    super('Slot already booked');
    this.name = 'SlotTakenError';
  }
}

function toCourt(row: Row): Court {
  return { id: Number(row.id), name: String(row.name) };
}

function toBooking(row: Row): Booking {
  const start = String(row.start);
  return {
    id: Number(row.id),
    courtId: Number(row.court_id),
    date: String(row.date),
    start,
    end: slotEnd(start),
    name: String(row.name),
  };
}

export function openDb(path: string): Db {
  if (path !== ':memory:') {
    mkdirSync(dirname(path), { recursive: true });
  }

  const connection = new DatabaseSync(path);

  try {
    connection.exec('PRAGMA foreign_keys = ON');
    if (path !== ':memory:') {
      connection.exec('PRAGMA busy_timeout = 5000');
      connection.exec('PRAGMA journal_mode = WAL');
    }

    connection.exec('BEGIN IMMEDIATE');
    connection.exec(`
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

    const insertCourt = connection.prepare('INSERT INTO courts (name) VALUES (?)');
    if (connection.prepare('SELECT id FROM courts LIMIT 1').get() === undefined) {
      for (const name of ['Court 1', 'Court 2', 'Court 3']) {
        insertCourt.run(name);
      }
    }
    connection.exec('COMMIT');

    const selectCourts = connection.prepare('SELECT id, name FROM courts ORDER BY id');
    const selectCourt = connection.prepare('SELECT id, name FROM courts WHERE id = ?');
    const selectBookings = connection.prepare(`
      SELECT id, court_id, date, start, name
      FROM bookings
      ORDER BY date, start, court_id
    `);
    const selectBooking = connection.prepare(`
      SELECT id, court_id, date, start, name
      FROM bookings
      WHERE id = ?
    `);
    const selectBookingsFor = connection.prepare(`
      SELECT id, court_id, date, start, name
      FROM bookings
      WHERE court_id = ? AND date = ?
      ORDER BY start
    `);
    const insertBooking = connection.prepare(`
      INSERT INTO bookings (court_id, date, start, name)
      VALUES (?, ?, ?, ?)
    `);
    const deleteBooking = connection.prepare('DELETE FROM bookings WHERE id = ?');

    return {
      listCourts() {
        return selectCourts.all().map(toCourt);
      },

      getCourt(id) {
        const row = selectCourt.get(id);
        return row === undefined ? undefined : toCourt(row);
      },

      createCourt(name) {
        const { lastInsertRowid } = insertCourt.run(name);
        return { id: Number(lastInsertRowid), name };
      },

      listBookings() {
        return selectBookings.all().map(toBooking);
      },

      getBooking(id) {
        const row = selectBooking.get(id);
        return row === undefined ? undefined : toBooking(row);
      },

      bookingsFor(courtId, date) {
        return selectBookingsFor.all(courtId, date).map(toBooking);
      },

      createBooking({ courtId, date, start, name }) {
        let id: number;
        try {
          const { lastInsertRowid } = insertBooking.run(courtId, date, start, name);
          id = Number(lastInsertRowid);
        } catch (error) {
          if (
            error instanceof Error &&
            (error.message.includes('UNIQUE constraint failed') ||
              ('errcode' in error && error.errcode === 2067))
          ) {
            throw new SlotTakenError();
          }
          throw error;
        }

        return { id, courtId, date, start, end: slotEnd(start), name };
      },

      deleteBooking(id) {
        return Number(deleteBooking.run(id).changes) > 0;
      },

      close() {
        connection.close();
      },
    };
  } catch (error) {
    connection.close();
    throw error;
  }
}