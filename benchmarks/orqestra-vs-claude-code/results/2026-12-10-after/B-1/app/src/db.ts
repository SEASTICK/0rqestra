import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * Opens (or creates) the SQLite database at `path`, creates the schema if
 * missing and seeds "Court 1".."Court 3" when there are no courts yet.
 * Pass ':memory:' for an in-memory database (used by tests).
 */
export function openDb(path: string): DatabaseSync {
  if (path !== ':memory:') {
    mkdirSync(dirname(path), { recursive: true });
  }

  const db = new DatabaseSync(path);

  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;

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
  `);

  db.exec('BEGIN IMMEDIATE');
  try {
    const row = db.prepare('SELECT COUNT(*) AS n FROM courts').get() as unknown as
      | { n: number | bigint }
      | undefined;

    if (!row || Number(row.n) === 0) {
      const insert = db.prepare('INSERT INTO courts (name) VALUES (?)');
      for (const name of ['Court 1', 'Court 2', 'Court 3']) {
        insert.run(name);
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return db;
}