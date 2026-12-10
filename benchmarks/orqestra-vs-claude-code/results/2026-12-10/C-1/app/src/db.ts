import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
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

export type NewBooking = { courtId: number; date: string; start: string; name: string };

export class SlotTakenError extends Error {
  constructor(message = 'Slot is already booked') {
    super(message);
    this.name = 'SlotTakenError';
  }
}

export function openDb(path: string): DatabaseSync {
  if (path !== ':memory:') {
    mkdirSync(dirname(path), { recursive: true });
  }
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON');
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
      UNIQUE(court_id, date, start)
    );
  `);
  const countRow = db.prepare('SELECT COUNT(*) AS n FROM courts').get();
  if (Number(countRow?.n ?? 0) === 0) {
    const insert = db.prepare('INSERT INTO courts (name) VALUES (?)');
    for (const name of ['Court 1', 'Court 2', 'Court 3']) {
      insert.run(name);
    }
  }
  return db;
}

type Row = Record<string, unknown>;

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

function isUniqueViolation(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const e = err as { errcode?: unknown; message?: unknown };
  if (e.errcode === 2067) return true;
  return typeof e.message === 'string' && e.message.includes('UNIQUE constraint failed');
}

export function createStore(db: DatabaseSync) {
  const stmts = {
    listCourts: db.prepare('SELECT id, name FROM courts ORDER BY id'),
    getCourt: db.prepare('SELECT id, name FROM courts WHERE id = ?'),
    addCourt: db.prepare('INSERT INTO courts (name) VALUES (?)'),
    listBookings: db.prepare(
      'SELECT id, court_id, date, start, name FROM bookings ORDER BY date, start, court_id'
    ),
    getBooking: db.prepare('SELECT id, court_id, date, start, name FROM bookings WHERE id = ?'),
    bookingsFor: db.prepare('SELECT id, start FROM bookings WHERE court_id = ? AND date = ?'),
    insertBooking: db.prepare(
      'INSERT INTO bookings (court_id, date, start, name) VALUES (?, ?, ?, ?)'
    ),
    deleteBooking: db.prepare('DELETE FROM bookings WHERE id = ?'),
  };

  return {
    listCourts(): Court[] {
      return stmts.listCourts.all().map((r) => toCourt(r as Row));
    },

    getCourt(id: number): Court | null {
      const row = stmts.getCourt.get(id);
      return row ? toCourt(row as Row) : null;
    },

    addCourt(name: string): Court {
      const trimmed = name.trim();
      const result = stmts.addCourt.run(trimmed);
      return { id: Number(result.lastInsertRowid), name: trimmed };
    },

    listBookings(): Booking[] {
      return stmts.listBookings.all().map((r) => toBooking(r as Row));
    },

    getBooking(id: number): Booking | null {
      const row = stmts.getBooking.get(id);
      return row ? toBooking(row as Row) : null;
    },

    getSlots(courtId: number, date: string): Slot[] {
      const taken = new Map<string, number>();
      for (const r of stmts.bookingsFor.all(courtId, date)) {
        const row = r as Row;
        taken.set(String(row.start), Number(row.id));
      }
      return SLOT_STARTS.map((start) => {
        const bookingId = taken.get(start);
        return {
          courtId,
          date,
          start,
          end: slotEnd(start),
          booked: bookingId !== undefined,
          bookingId: bookingId ?? null,
        };
      });
    },

    createBooking(input: NewBooking): Booking {
      const name = input.name.trim();
      let result;
      try {
        result = stmts.insertBooking.run(input.courtId, input.date, input.start, name);
      } catch (err) {
        if (isUniqueViolation(err)) throw new SlotTakenError();
        throw err;
      }
      return {
        id: Number(result.lastInsertRowid),
        courtId: input.courtId,
        date: input.date,
        start: input.start,
        end: slotEnd(input.start),
        name,
      };
    },

    deleteBooking(id: number): boolean {
      const result = stmts.deleteBooking.run(id);
      return Number(result.changes) > 0;
    },
  };
}

export type Store = ReturnType<typeof createStore>;