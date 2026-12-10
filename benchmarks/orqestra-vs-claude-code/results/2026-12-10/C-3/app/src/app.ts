import express from 'express';
import type { Express, Request, Response, NextFunction } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import {
  ConflictError,
  SLOT_STARTS,
  createBooking,
  createCourt,
  deleteBooking,
  getBooking,
  getCourt,
  isValidDate,
  listBookings,
  listCourts,
  listSlots,
} from './db.ts';

const MAX_NAME_LENGTH = 50;
const POSITIVE_INT_RE = /^[1-9]\d*$/;

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Returns the trimmed name if it is a non-empty string of at most 50 chars. */
function parseName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_NAME_LENGTH) return undefined;
  return trimmed;
}

/** Parses a positive integer given as a decimal string like '12'. */
function parsePositiveIntString(value: unknown): number | undefined {
  if (typeof value !== 'string' || !POSITIVE_INT_RE.test(value)) return undefined;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : undefined;
}

/** Accepts a positive integer number, or an integer numeric string. */
function parsePositiveInt(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? value : undefined;
  }
  return parsePositiveIntString(value);
}

function sendError(res: Response, status: number, message: string): void {
  res.status(status).json({ error: message });
}

function hasProp(err: unknown, key: string): err is Record<string, unknown> {
  return typeof err === 'object' && err !== null && key in err;
}

// ---------------------------------------------------------------------------
// App factory
// ---------------------------------------------------------------------------

export function createApp(db: DatabaseSync): Express {
  const app = express();

  app.use(express.json());

  const publicDir = fileURLToPath(new URL('../public', import.meta.url));
  app.use(express.static(publicDir));

  // ----- Courts -----------------------------------------------------------

  app.get('/api/courts', (_req: Request, res: Response) => {
    res.status(200).json(listCourts(db));
  });

  app.post('/api/courts', (req: Request, res: Response) => {
    const body: unknown = req.body;
    if (!isRecord(body)) {
      sendError(res, 400, 'Request body must be a JSON object');
      return;
    }
    const name = parseName(body.name);
    if (name === undefined) {
      sendError(res, 400, `name must be a non-empty string of at most ${MAX_NAME_LENGTH} characters`);
      return;
    }
    res.status(201).json(createCourt(db, name));
  });

  // ----- Slots ------------------------------------------------------------

  app.get('/api/slots', (req: Request, res: Response) => {
    const courtId = parsePositiveIntString(req.query.courtId);
    if (courtId === undefined) {
      sendError(res, 400, 'courtId is required and must be a positive integer');
      return;
    }
    const date = req.query.date;
    if (typeof date !== 'string' || !isValidDate(date)) {
      sendError(res, 400, 'date must be a valid YYYY-MM-DD date');
      return;
    }
    if (getCourt(db, courtId) === undefined) {
      sendError(res, 404, 'Court not found');
      return;
    }
    res.status(200).json(listSlots(db, courtId, date));
  });

  // ----- Bookings ---------------------------------------------------------

  app.post('/api/bookings', (req: Request, res: Response) => {
    const body: unknown = req.body;
    if (!isRecord(body)) {
      sendError(res, 400, 'Request body must be a JSON object');
      return;
    }
    const name = parseName(body.name);
    if (name === undefined) {
      sendError(res, 400, `name must be a non-empty string of at most ${MAX_NAME_LENGTH} characters`);
      return;
    }
    const courtId = parsePositiveInt(body.courtId);
    if (courtId === undefined) {
      sendError(res, 400, 'courtId must be a positive integer');
      return;
    }
    const date = body.date;
    if (typeof date !== 'string' || !isValidDate(date)) {
      sendError(res, 400, 'date must be a valid YYYY-MM-DD date');
      return;
    }
    const start = body.start;
    if (typeof start !== 'string' || !SLOT_STARTS.includes(start)) {
      sendError(res, 400, 'start must be one of the slot starts 08:00 to 21:00');
      return;
    }
    if (getCourt(db, courtId) === undefined) {
      sendError(res, 404, 'Court not found');
      return;
    }
    try {
      const booking = createBooking(db, { courtId, date, start, name });
      res.status(201).json(booking);
    } catch (err) {
      if (err instanceof ConflictError) {
        sendError(res, 409, 'Slot already booked');
        return;
      }
      throw err;
    }
  });

  app.get('/api/bookings', (_req: Request, res: Response) => {
    res.status(200).json(listBookings(db));
  });

  app.get('/api/bookings/:id', (req: Request, res: Response) => {
    const id = parsePositiveIntString(req.params.id);
    const booking = id === undefined ? undefined : getBooking(db, id);
    if (booking === undefined) {
      sendError(res, 404, 'Booking not found');
      return;
    }
    res.status(200).json(booking);
  });

  app.delete('/api/bookings/:id', (req: Request, res: Response) => {
    const id = parsePositiveIntString(req.params.id);
    if (id === undefined || !deleteBooking(db, id)) {
      sendError(res, 404, 'Booking not found');
      return;
    }
    res.status(204).end();
  });

  // ----- Fallbacks --------------------------------------------------------

  app.use('/api', (_req: Request, res: Response) => {
    sendError(res, 404, 'Not found');
  });

  // Error middleware: must keep four parameters so Express treats it as one.
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const type = hasProp(err, 'type') ? err.type : undefined;
    const status = hasProp(err, 'status') ? err.status : undefined;
    if (type === 'entity.parse.failed' || status === 400) {
      sendError(res, 400, 'Invalid JSON');
      return;
    }
    if (type === 'entity.too.large' || status === 413) {
      sendError(res, 413, 'Payload too large');
      return;
    }
    console.error(err);
    sendError(res, 500, 'Internal server error');
  });

  return app;
}