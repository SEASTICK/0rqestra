import { openDb } from './db.ts';
import { createApp } from './app.ts';

function readPort(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return 3000;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > 65535) {
    console.warn(`Invalid PORT "${raw}", using 3000`);
    return 3000;
  }
  return n;
}

const port = readPort(process.env.PORT);
const dbPath =
  process.env.DB_PATH && process.env.DB_PATH.trim() !== ''
    ? process.env.DB_PATH
    : './data/padel.db';

const db = openDb(dbPath);
const app = createApp(db);

const server = app.listen(port, '0.0.0.0', (err?: Error) => {
  if (err) {
    console.error(`Failed to start server: ${err.message}`);
    db.close();
    process.exit(1);
  }
  console.log(`Padel booking server listening on http://localhost:${port} (db: ${dbPath})`);
});

function shutdown(): void {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);