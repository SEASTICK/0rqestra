import { openDb, seedCourts } from './db.ts';
import { createApp } from './app.ts';

const port = Number(process.env.PORT) || 3000;
const dbPath = process.env.DB_PATH || './data/padel.db';

const db = openDb(dbPath);
seedCourts(db);

const app = createApp(db);
const server = app.listen(port, () => {
  console.log(`Padel booking app listening on http://localhost:${port} (db: ${dbPath})`);
});

function shutdown(): void {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
