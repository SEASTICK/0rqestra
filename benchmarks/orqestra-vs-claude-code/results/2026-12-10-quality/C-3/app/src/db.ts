import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * Opens (or creates) the SQLite database, creates the schema and seeds
 * the default courts when the courts table is empty.
 */
export function openDb(path: string): DatabaseSync {
  if (path !== ':memory:') {
    mkdirSync(dirname(resolve(path)), { recursive: true });
  }

  const db = new DatabaseSync(path);

  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS courts (
      id   INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS bookings (
      id       INTEGER PRIMARY KEY AUTOINCREMENT,
      court_id INTEGER NOT NULL REFERENCES courts(id),
      date     TEXT NOT NULL,
      start    TEXT NOT NULL,
      name     TEXT NOT NULL,
      UNIQUE (court_id, date, start)
    );
  `);

  const row = db.prepare('SELECT COUNT(*) AS n FROM courts').get();
  const count = row ? Number(row.n) : 0;
  if (count === 0) {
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

export default openDb;