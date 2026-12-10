import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  BookingError,
  listCourts,
  createCourt,
  getSlots,
  createBooking,
  listBookings,
  getBooking,
  deleteBooking,
} from './bookings.ts';

const publicDir = path.join(import.meta.dirname, '..', 'public');

/** Turns a body into a plain object so missing or odd bodies reach validation as missing fields. */
function bodyOf(req: Request): Record<string, unknown> {
  const body: unknown = req.body;
  if (body !== null && typeof body === 'object' && !Array.isArray(body)) {
    return body as Record<string, unknown>;
  }
  return {};
}

/** Booking ids in the path must be positive safe integers. */
function bookingIdOf(req: Request): number {
  const raw: unknown = req.params.id;
  if (typeof raw !== 'string' || !/^[1-9]\d*$/.test(raw)) {
    throw new BookingError(404, 'Booking not found');
  }
  const id = Number(raw);
  if (!Number.isSafeInteger(id)) {
    throw new BookingError(404, 'Booking not found');
  }
  return id;
}

/** A query value as a string, or undefined if it is missing, empty or repeated. */
function queryString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

function isBodyParseError(err: unknown): boolean {
  return (
    err !== null &&
    typeof err === 'object' &&
    'type' in err &&
    (err as { type: unknown }).type === 'entity.parse.failed'
  );
}

export function createApp(db: DatabaseSync): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json());

  // Courts
  app.get('/api/courts', (_req: Request, res: Response) => {
    res.status(200).json(listCourts(db));
  });

  app.post('/api/courts', (req: Request, res: Response) => {
    const court = createCourt(db, bodyOf(req).name);
    res.status(201).json(court);
  });

  // Slots
  app.get('/api/slots', (req: Request, res: Response) => {
    const courtIdRaw = queryString(req.query.courtId);
    const courtId = courtIdRaw === undefined ? undefined : Number(courtIdRaw);
    const date = req.query.date;
    if (typeof date !== 'string' || date.length !== 10 || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw new BookingError(400, 'Date must be a valid YYYY-MM-DD');
    }
    res.status(200).json(getSlots(db, courtId, date));
  });

  // Bookings
  app.get('/api/bookings', (_req: Request, res: Response) => {
    res.status(200).json(listBookings(db));
  });

  app.post('/api/bookings', (req: Request, res: Response) => {
    const body = bodyOf(req);
    const booking = createBooking(db, {
      courtId: body.courtId,
      date: body.date,
      start: body.start,
      name: body.name,
    });
    res.status(201).json(booking);
  });

  app.get('/api/bookings/:id', (req: Request, res: Response) => {
    res.status(200).json(getBooking(db, bookingIdOf(req)));
  });

  app.delete('/api/bookings/:id', (req: Request, res: Response) => {
    deleteBooking(db, bookingIdOf(req));
    res.status(204).end();
  });

  // Unknown API routes answer with JSON, not the HTML fallback
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'Not found' });
  });

  // Frontend: GET / serves public/index.html
  app.use(express.static(publicDir));

  app.use((_req: Request, res: Response) => {
    res.status(404).json({ error: 'Not found' });
  });

  // Errors: BookingError -> its status, malformed JSON -> 400, anything else -> 500
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    if (err instanceof BookingError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    if (isBodyParseError(err)) {
      res.status(400).json({ error: 'Request body is not valid JSON' });
      return;
    }
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}