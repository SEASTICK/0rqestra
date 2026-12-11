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
  UNIQUE(court_id, date, start)
);
`;

function isMemoryPath(path: string): boolean {
  return path === ':memory:' || path === '' || path.startsWith('file:');
}

/**
 * Opens (or creates) the SQLite database, ensures the schema exists and
 * seeds "Court 1".."Court 3" when there are no courts yet.
 * Accepts ':memory:' for tests; for file paths the parent folder is created.
 */
export function openDb(path: string): DatabaseSync {
  if (!isMemoryPath(path)) {
    mkdirSync(dirname(path), { recursive: true });
  }

  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON;');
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