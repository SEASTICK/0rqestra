import fs from 'node:fs';
import path from 'node:path';
import { openDb } from './db.ts';
import { createApp } from './app.ts';

const port = Number(process.env.PORT ?? '3000');
const dbPath = process.env.DB_PATH || './data/padel.db';

if (dbPath !== ':memory:') {
  fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
}

const db = openDb(dbPath);
const app = createApp(db);

const server = app.listen(port, () => {
  console.log(`Padel booking app listening on http://localhost:${port} (database: ${dbPath})`);
});

server.on('error', (err: Error) => {
  console.error(err);
  process.exit(1);
});

function shutdown(): void {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);