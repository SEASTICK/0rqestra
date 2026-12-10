import { createApp } from './app.ts';
import { openDatabase } from './db.ts';

const port = Number(process.env.PORT ?? '3000');
const db = openDatabase(process.env.DB_PATH ?? './data/padel.db');

const server = createApp(db).listen(port);
server.once('listening', () => {
  const address = server.address();
  if (address && typeof address === 'object') {
    console.log(`Padel court booking app listening on port ${address.port}`);
  }
});