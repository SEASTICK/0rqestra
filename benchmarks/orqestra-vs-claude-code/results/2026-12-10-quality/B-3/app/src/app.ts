import express from "express";
import type { Request, Response, NextFunction, Express } from "express";
import type { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import {
  BookingError,
  listCourts,
  createCourt,
  getSlots,
  createBooking,
  listBookings,
  getBooking,
  deleteBooking,
} from "./bookings.ts";

const publicDir = fileURLToPath(new URL("../public", import.meta.url));

function parseId(raw: unknown): number | null {
  if (typeof raw !== "string" || !/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : null;
}

function bodyOf(req: Request): Record<string, unknown> {
  const b: unknown = req.body;
  return b !== null && typeof b === "object" && !Array.isArray(b)
    ? (b as Record<string, unknown>)
    : {};
}

export function createApp(db: DatabaseSync): Express {
  const app = express();

  app.use(express.json());

  app.get("/api/courts", (_req: Request, res: Response) => {
    res.status(200).json(listCourts(db));
  });

  app.post("/api/courts", (req: Request, res: Response) => {
    const body = bodyOf(req);
    const court = createCourt(db, body.name as any);
    res.status(201).json(court);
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
    res.status(200).json(getSlots(db, courtId, date as any));
  });

  app.post("/api/bookings", (req: Request, res: Response) => {
    const body = bodyOf(req);
    const booking = createBooking(db, {
      courtId: body.courtId as any,
      date: body.date as any,
      start: body.start as any,
      name: body.name as any,
    });
    res.status(201).json(booking);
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
    const booking: unknown = getBooking(db, id);
    if (booking === undefined || booking === null) {
      res.status(404).json({ error: "Booking not found" });
      return;
    }
    res.status(200).json(booking);
  });

  app.delete("/api/bookings/:id", (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (id === null) {
      res.status(404).json({ error: "Booking not found" });
      return;
    }
    const result: unknown = deleteBooking(db, id);
    if (result === false || result === 0) {
      res.status(404).json({ error: "Booking not found" });
      return;
    }
    res.status(204).end();
  });

  // Unknown API routes answer with JSON instead of the default HTML page.
  app.use("/api", (_req: Request, res: Response) => {
    res.status(404).json({ error: "Not found" });
  });

  // GET / serves public/index.html
  app.use(express.static(publicDir));

  app.use((_req: Request, res: Response) => {
    res.status(404).json({ error: "Not found" });
  });

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    if (err instanceof BookingError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    const e = err as { type?: string } | null | undefined;
    if (e?.type === "entity.parse.failed") {
      res.status(400).json({ error: "Malformed JSON body" });
      return;
    }
    console.error(err);
    res.status(500).json({ error: "Internal server error" });
  });

  return app;
}