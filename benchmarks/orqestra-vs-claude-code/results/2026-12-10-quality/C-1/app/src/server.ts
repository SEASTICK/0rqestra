import express, { type NextFunction, type Request, type Response } from "express";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { DatabaseSync } from "node:sqlite";
import { openDb } from "./db.ts";
import {
  BookingError,
  listCourts,
  createCourt,
  getSlots,
  createBooking,
  listBookings,
  getBooking,
  deleteBooking,
} from "./service.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(here, "..", "public");

/** Parses a route or query id; returns null when it is not a positive integer. */
function parseId(value: unknown): number | null {
  if (typeof value !== "string" || !/^\d+$/.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export function createApp(db: DatabaseSync): express.Express {
  const app = express();

  app.use(express.json());

  app.get("/", (_req: Request, res: Response) => {
    res.sendFile(path.join(publicDir, "index.html"));
  });
  app.use(express.static(publicDir));

  app.get("/api/courts", (_req: Request, res: Response) => {
    res.status(200).json(listCourts(db));
  });

  app.post("/api/courts", (req: Request, res: Response) => {
    const body: unknown = req.body;
    const name =
      body !== null && typeof body === "object" ? (body as Record<string, unknown>).name : undefined;
    res.status(201).json(createCourt(db, name as string));
  });

  app.get("/api/slots", (req: Request, res: Response) => {
    const rawCourtId = req.query.courtId;
    if (rawCourtId === undefined || rawCourtId === "") {
      res.status(400).json({ error: "courtId is required" });
      return;
    }
    const courtId = parseId(rawCourtId);
    if (courtId === null) {
      res.status(400).json({ error: "courtId must be a positive integer" });
      return;
    }
    const date = typeof req.query.date === "string" ? req.query.date : "";
    res.status(200).json(getSlots(db, courtId, date));
  });

  app.post("/api/bookings", (req: Request, res: Response) => {
    res.status(201).json(createBooking(db, req.body ?? {}));
  });

  app.get("/api/bookings", (_req: Request, res: Response) => {
    res.status(200).json(listBookings(db));
  });

  app.get("/api/bookings/:id", (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (id === null) {
      res.status(404).json({ error: "Booking not found" });
      return;
    }
    res.status(200).json(getBooking(db, id));
  });

  app.delete("/api/bookings/:id", (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (id === null) {
      res.status(404).json({ error: "Booking not found" });
      return;
    }
    deleteBooking(db, id);
    res.status(204).end();
  });

  app.use("/api", (_req: Request, res: Response) => {
    res.status(404).json({ error: "Not found" });
  });

  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    if (err instanceof BookingError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    const e = err as { type?: string; status?: number } | null;
    if (e && (e.type === "entity.parse.failed" || (e.status === 400 && "body" in e))) {
      res.status(400).json({ error: "Invalid JSON body" });
      return;
    }
    console.error(err);
    res.status(500).json({ error: "Internal server error" });
  });

  return app;
}

function main(): void {
  const port = Number(process.env.PORT) || 3000;
  const dbPath = process.env.DB_PATH || "./data/padel.db";

  if (dbPath !== ":memory:") {
    mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }

  const db = openDb(dbPath);

  // Seed the three default courts if none exist (harmless if openDb already did it).
  if (listCourts(db).length === 0) {
    for (const name of ["Court 1", "Court 2", "Court 3"]) createCourt(db, name);
  }

  const app = createApp(db);
  app.listen(port, () => {
    console.log(`Padel booking app listening on http://localhost:${port}`);
  });
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(path.resolve(entry)).href) {
  main();
}