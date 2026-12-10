import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import express, {
  type ErrorRequestHandler,
  type Request,
  type Response,
} from 'express';
import {
  SLOT_STARTS,
  HttpError,
  listCourts,
  createCourt,
  getSlots,
  listBookings,
  getBooking,
  createBooking,
  deleteBooking,
  isValidDate,
} from './db.ts';

const MAX_NAME_LENGTH = 50;
const PUBLIC_DIR = path.join(import.meta.dirname, '..', 'public');

type JsonObject = Record<string, unknown>;

function asObject(value: unknown): JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as JsonObject)
    : {};
}

/** Parses a positive integer from a number or a decimal string; returns null otherwise. */
function parsePositiveInt(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  }
  if (typeof value === 'string' && /^[1-9]\d*$/.test(value)) {
    const n = Number(value);
    return Number.isSafeInteger(n) ? n : null;
  }
  return null;
}


/** Returns the trimmed name or throws 400. */
function requireName(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new HttpError(400, 'name is required');
  }
  const name = value.trim();
  if (name.length > MAX_NAME_LENGTH) {
    throw new HttpError(400, `name must be at most ${MAX_NAME_LENGTH} characters`);
  }
  return name;
}

function isSlotStart(value: unknown): value is string {
  return typeof value === 'string' && SLOT_STARTS.includes(value);
}

/** Booking ids in the path: anything that is not a positive integer cannot exist, so 404. */
function bookingIdParam(req: Request): number {
  const id = parsePositiveInt(req.params.id);
  if (id === null) throw new HttpError(404, 'booking not found');
  return id;
}

export function createApp(db: DatabaseSync): express.Express {
  const app = express();

  app.use(express.json());

  // Courts
  app.get('/api/courts', (_req: Request, res: Response) => {
    res.status(200).json(listCourts(db));
  });

  app.post('/api/courts', (req: Request, res: Response) => {
    const body = asObject(req.body);
    const name = requireName(body.name);
    res.status(201).json(createCourt(db, name));
  });

  // Slots
  app.get('/api/slots', (req: Request, res: Response) => {
    const rawCourtId = req.query.courtId;
    if (rawCourtId === undefined || rawCourtId === '') {
      throw new HttpError(400, 'courtId is required');
    }
    const courtId = parsePositiveInt(rawCourtId);
    if (courtId === null) {
      throw new HttpError(400, 'courtId must be a positive integer');
    }
    const date = req.query.date;
    if (!isValidDate(date)) {
      throw new HttpError(400, 'date must be a valid YYYY-MM-DD date');
    }
    res.status(200).json(getSlots(db, courtId, date));
  });

  // Bookings
  app.get('/api/bookings', (_req: Request, res: Response) => {
    res.status(200).json(listBookings(db));
  });

  app.post('/api/bookings', (req: Request, res: Response) => {
    const body = asObject(req.body);
    const name = requireName(body.name);
    const courtId = parsePositiveInt(body.courtId);
    if (courtId === null) {
      throw new HttpError(400, 'courtId must be a positive integer');
    }
    if (!isValidDate(body.date)) {
      throw new HttpError(400, 'date must be a valid YYYY-MM-DD date');
    }
    if (!isSlotStart(body.start)) {
      throw new HttpError(400, `start must be one of ${SLOT_STARTS.join(', ')}`);
    }
    const booking = createBooking(db, { courtId, date: body.date, start: body.start, name });
    res.status(201).json(booking);
  });

  app.get('/api/bookings/:id', (req: Request, res: Response) => {
    const booking = getBooking(db, bookingIdParam(req));
    if (!booking) throw new HttpError(404, 'booking not found');
    res.status(200).json(booking);
  });

  app.delete('/api/bookings/:id', (req: Request, res: Response) => {
    // deleteBooking throws HttpError(404) when no booking was deleted.
    deleteBooking(db, bookingIdParam(req));
    res.status(204).end();
  });

  // Unknown API routes answer JSON, not the HTML fallback.
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'not found' });
  });

  // Frontend (GET / serves public/index.html)
  app.use(express.static(PUBLIC_DIR));

  const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    const e = asObject(err);
    if (e.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'malformed JSON body' });
      return;
    }
    // Other body-parser client errors (e.g. payload too large, bad charset).
    const status = typeof e.status === 'number' ? e.status : e.statusCode;
    if (typeof status === 'number' && status >= 400 && status < 500 && e.expose === true) {
      res.status(status).json({ error: typeof e.message === 'string' ? e.message : 'bad request' });
      return;
    }
    console.error(err);
    res.status(500).json({ error: 'internal server error' });
  };
  app.use(errorHandler);

  return app;
}