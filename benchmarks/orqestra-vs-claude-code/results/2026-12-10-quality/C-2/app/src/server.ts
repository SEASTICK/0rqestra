import fs from 'node:fs';
import path from 'node:path';
import { openStore } from './store.ts';
import { createApp } from './app.ts';

const port = Number(process.env.PORT) || 3000;
const dbPath = process.env.DB_PATH || './data/padel.db';

if (dbPath !== ':memory:') {
  fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
}

const store = openStore(dbPath);

// Seed three courts on first start (harmless if the store already seeded them).
if (store.listCourts().length === 0) {
  for (const name of ['Court 1', 'Court 2', 'Court 3']) store.createCourt(name);
}

const app = createApp(store);

app.listen(port, '0.0.0.0', (error?: Error) => {
  if (error) {
    console.error(`Could not start server: ${error.message}`);
    process.exit(1);
  }
  console.log(`Padel booking app listening on http://localhost:${port}`);
});