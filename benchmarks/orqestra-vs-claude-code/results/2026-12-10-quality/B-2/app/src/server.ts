import { createApp } from './app.ts';
import { openDb } from './db.ts';

const port = Number(process.env.PORT ?? '3000');
const dbPath = process.env.DB_PATH ?? './data/padel.db';

if (!Number.isInteger(port) || port < 0 || port > 65535) {
  throw new Error('PORT must be an integer between 0 and 65535');
}

const db = openDb(dbPath);
const server = createApp(db).listen(port, () => {
  const address = server.address();
  if (address && typeof address !== 'string') {
    console.log(`Padel booking app listening on port ${address.port}`);
  }
});