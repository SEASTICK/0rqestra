import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { openDb } from "./db.ts";
import { listCourts, createCourt } from "./bookings.ts";
import { createApp } from "./app.ts";

const port = Number(process.env.PORT || "3000");
const dbPath = process.env.DB_PATH || "./data/padel.db";

if (dbPath !== ":memory:") {
  mkdirSync(dirname(dbPath), { recursive: true });
}

const db = openDb(dbPath);

// Seed three courts on first start (no-op if openDb already seeded them).
if (listCourts(db).length === 0) {
  for (const name of ["Court 1", "Court 2", "Court 3"]) {
    createCourt(db, name);
  }
}

const app = createApp(db);

const server = app.listen(port, (error?: Error) => {
  if (error) {
    console.error(error);
    process.exit(1);
  }
  console.log(`Padel booking app listening on http://localhost:${port}`);
});

function shutdown() {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);