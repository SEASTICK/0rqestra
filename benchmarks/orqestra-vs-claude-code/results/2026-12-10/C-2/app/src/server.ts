import fs from 'node:fs';
import path from 'node:path';
import { openDatabase, listCourts, createCourt } from './db.ts';
import { createApp } from './app.ts';

const port = Number(process.env.PORT) || 3000;
const dbPath = process.env.DB_PATH || './data/padel.db';
const host = '0.0.0.0';

// Create the database folder if missing (harmless if openDatabase also does it).
if (dbPath !== ':memory:') {
  fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
}

const db = openDatabase(dbPath);

// SPEC: on start, if there are no courts, create three (no-op if openDatabase already seeded).
if (listCourts(db).length === 0) {
  for (const name of ['Court 1', 'Court 2', 'Court 3']) {
    createCourt(db, name);
  }
}

const app = createApp(db);

app.listen(port, host, (error?: Error) => {
  if (error) {
    console.error(`Could not start server: ${error.message}`);
    process.exit(1);
  }
  console.log(`Padel booking server running at http://localhost:${port} (listening on ${host}:${port})`);
});