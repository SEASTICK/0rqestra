import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { openDb } from './db.ts';
import { listCourts, createCourt } from './bookings.ts';
import { createApp } from './app.ts';

const port = Number(process.env.PORT ?? '3000');
const dbPath = process.env.DB_PATH || './data/padel.db';

if (dbPath !== ':memory:') {
  mkdirSync(dirname(resolve(dbPath)), { recursive: true });
}

const db = openDb(dbPath);

// Seed the three default courts if none exist (no-op if openDb already seeded).
if (listCourts(db).length === 0) {
  for (const name of ['Court 1', 'Court 2', 'Court 3']) {
    createCourt(db, name);
  }
}

const app = createApp(db);

const server = app.listen(port, () => {
  const address = server.address();
  if (address && typeof address === 'object') {
    console.log(`Padel booking server listening on http://localhost:${address.port}`);
  }
});