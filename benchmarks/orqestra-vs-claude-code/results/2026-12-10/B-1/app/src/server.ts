import { createApp } from './app.ts';
import { openDb } from './db.ts';

const port = Number(process.env.PORT ?? '3000');
const db = openDb(process.env.DB_PATH ?? './data/padel.db');
const app = createApp(db);

const server = app.listen(port, '0.0.0.0', (error?: Error) => {
  if (error) {
    db.close();
    console.error(error.message);
    process.exitCode = 1;
    return;
  }

  const address = server.address();
  const listeningPort = address && typeof address === 'object' ? address.port : port;
  console.log(`Padel court booking is listening at http://0.0.0.0:${listeningPort}`);
});

let shuttingDown = false;

function shutdown() {
  if (shuttingDown || !server.listening) {
    return;
  }
  shuttingDown = true;

  server.close(() => {
    db.close();
  });
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);