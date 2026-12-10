import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function openDb(path: string): DatabaseSync {
  if (path !== ':memory:') {
    mkdirSync(dirname(path), { recursive: true });
  }

  const db = new DatabaseSync(path);
  try {
    db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS courts (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL
      ) STRICT;

      CREATE TABLE IF NOT EXISTS bookings (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        court_id INTEGER NOT NULL REFERENCES courts(id),
        date TEXT NOT NULL,
        start TEXT NOT NULL,
        name TEXT NOT NULL,
        UNIQUE (court_id, date, start)
      ) STRICT;

      WITH seed(name) AS (
        VALUES ('Court 1'), ('Court 2'), ('Court 3')
      )
      INSERT INTO courts (name)
      SELECT name FROM seed
      WHERE NOT EXISTS (SELECT 1 FROM courts);
    `);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}