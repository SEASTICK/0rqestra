import { Store } from './store.ts';
import { createApp } from './app.ts';

const port = Number(process.env.PORT) || 3000;
const dbPath = process.env.DB_PATH || './data/padel.db';

const store = new Store(dbPath);
store.seedDefaultCourts();

const app = createApp(store);
const server = app.listen(port, () => {
  console.log(`Padel booking app listening on http://localhost:${port} (db: ${dbPath})`);
});

function shutdown(): void {
  server.close(() => {
    store.close();
    process.exit(0);
  });
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
