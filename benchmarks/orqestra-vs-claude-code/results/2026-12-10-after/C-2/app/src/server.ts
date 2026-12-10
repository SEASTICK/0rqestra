import fs from 'node:fs';
import path from 'node:path';
import { openDb } from './db.ts';
import { listCourts, createCourt } from './bookings.ts';
import { createApp } from './app.ts';

const portRaw = process.env.PORT;
const parsedPort = portRaw !== undefined && portRaw.trim() !== '' ? Number(portRaw) : 3000;
const port = Number.isInteger(parsedPort) && parsedPort >= 0 ? parsedPort : 3000;

const dbPath = process.env.DB_PATH && process.env.DB_PATH.trim() !== ''
  ? process.env.DB_PATH
  : './data/padel.db';

fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });

const db = openDb(dbPath);

if (listCourts(db).length === 0) {
  for (const name of ['Court 1', 'Court 2', 'Court 3']) {
    createCourt(db, name);
  }
}

const app = createApp(db);

app.listen(port, () => {
  console.log(`Padel booking server listening on http://localhost:${port}`);
});