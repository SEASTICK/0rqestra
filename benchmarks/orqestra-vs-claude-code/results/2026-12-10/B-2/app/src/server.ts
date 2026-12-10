import { createApp } from './app.ts';
import { openDb } from './db.ts';

const port = Number(process.env.PORT ?? '3000');
const host = '0.0.0.0';
const dbPath = process.env.DB_PATH ?? './data/padel.db';

const store = openDb(dbPath);
const app = createApp(store);
const server = app.listen(port, host, (error?: Error) => {
  if (error) {
    store.close();
    console.error(error);
    process.exitCode = 1;
    return;
  }

  const address = server.address();
  const listeningPort = address && typeof address === 'object' ? address.port : port;
  console.log(`Padel court booking app listening at http://${host}:${listeningPort}`);
});

let shuttingDown = false;

function shutdown(): void {
  if (shuttingDown) {
    return;
  }

  shuttingDown = true;
  server.close(() => {
    store.close();
  });
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);