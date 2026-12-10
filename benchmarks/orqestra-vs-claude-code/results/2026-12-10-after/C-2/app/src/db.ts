import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS courts (
  id   INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS bookings (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  court_id INTEGER NOT NULL REFERENCES courts(id) ON DELETE CASCADE,
  date     TEXT NOT NULL,
  start    TEXT NOT NULL,
  name     TEXT NOT NULL,
  UNIQUE (court_id, date, start)
);
`;

const DEFAULT_COURTS = ['Court 1', 'Court 2', 'Court 3'];

/**
 * Opens (or creates) the SQLite database at `path`, creates the folder if it
 * is missing, ensures the schema exists and seeds three courts when the
 * courts table is empty. Pass ':memory:' for an in-memory database (tests).
 */
export function openDb(path: string): DatabaseSync {
  if (path !== ':memory:' && path !== '') {
    mkdirSync(dirname(path), { recursive: true });
  }

  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);

  const row = db.prepare('SELECT COUNT(*) AS n FROM courts').get() as
    | { n: number | bigint }
    | undefined;
  const count = row ? Number(row.n) : 0;

  if (count === 0) {
    const insert = db.prepare('INSERT INTO courts (name) VALUES (?)');
    db.exec('BEGIN');
    try {
      for (const name of DEFAULT_COURTS) insert.run(name);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  return db;
}