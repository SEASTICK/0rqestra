import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { openDb } from './db.ts';
import { createApp } from './app.ts';

const rawPort = process.env.PORT;
const parsedPort = rawPort !== undefined && rawPort !== '' ? Number(rawPort) : 3000;
const port =
  Number.isInteger(parsedPort) && parsedPort >= 0 && parsedPort <= 65535 ? parsedPort : 3000;

const dbPath = process.env.DB_PATH !== undefined && process.env.DB_PATH !== ''
  ? process.env.DB_PATH
  : './data/padel.db';

// Create the database folder if it is missing (harmless if openDb also does it).
if (dbPath !== ':memory:') {
  fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
}

const db = openDb(dbPath);
const app = createApp(db);

const server = app.listen(port, '0.0.0.0', () => {
  const address = server.address() as AddressInfo | null;
  const actualPort = address !== null ? address.port : port;
  console.log(`Padel booking app listening on http://localhost:${actualPort}`);
});

server.on('error', (err: Error) => {
  console.error(`Failed to start server: ${err.message}`);
  process.exit(1);
});