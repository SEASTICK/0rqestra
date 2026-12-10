import { createApp } from './app.ts';
import { openDb } from './db.ts';

const port = Number(process.env.PORT ?? 3000) || 3000;
const dbPath = process.env.DB_PATH || './data/padel.db';

// openDb creates the parent folder (unless ':memory:'), the schema and the seed courts.
const db = openDb(dbPath);
const app = createApp(db);

const server = app.listen(port, () => {
  console.log(`Padel booking server listening on http://localhost:${port}`);
});

function shutdown(): void {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);