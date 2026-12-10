import { openDatabase } from './db.ts';
import { createApp } from './app.ts';

const dbPath = process.env.DB_PATH || './data/padel.db';
const portEnv = Number(process.env.PORT);
const port = Number.isInteger(portEnv) && portEnv > 0 ? portEnv : 3000;
const host = '0.0.0.0';

const db = openDatabase(dbPath);
const app = createApp(db);

const server = app.listen(port, host, () => {
  console.log(`Padel booking app listening on http://localhost:${port} (host ${host}, database: ${dbPath})`);
});

server.on('error', (err) => {
  console.error('Failed to start server:', err);
  db.close();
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