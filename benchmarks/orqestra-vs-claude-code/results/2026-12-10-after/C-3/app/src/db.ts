import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

/** The 14 bookable one-hour slot starts: '08:00' .. '21:00'. */
export const SLOT_STARTS: readonly string[] = Object.freeze(
  Array.from({ length: 14 }, (_, i) => `${String(8 + i).padStart(2, '0')}:00`),
);

/** End time of a slot, e.g. '08:00' -> '09:00'. */
export function slotEnd(start: string): string {
  const hour = Number(start.slice(0, 2)) + 1;
  return `${String(hour).padStart(2, '0')}:00`;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS courts (
  id   INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS bookings (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  court_id   INTEGER NOT NULL REFERENCES courts(id) ON DELETE CASCADE,
  date       TEXT    NOT NULL,
  start      TEXT    NOT NULL,
  name       TEXT    NOT NULL,
  created_at TEXT    NOT NULL DEFAULT (datetime('now')),
  UNIQUE (court_id, date, start)
);
`;

/**
 * Opens (or creates) the SQLite database at `path`, ensures the schema exists
 * and seeds three courts when the courts table is empty.
 * Use ':memory:' for an in-memory database (e.g. in tests).
 */
export function openDatabase(path: string): DatabaseSync {
  if (path !== ':memory:') {
    mkdirSync(dirname(path), { recursive: true });
  }

  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  if (path !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  db.exec(SCHEMA);

  const row = db.prepare('SELECT COUNT(*) AS n FROM courts').get() as { n: number } | undefined;
  if (!row || Number(row.n) === 0) {
    const insert = db.prepare('INSERT INTO courts (name) VALUES (?)');
    db.exec('BEGIN');
    try {
      for (const name of ['Court 1', 'Court 2', 'Court 3']) {
        insert.run(name);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  return db;
}