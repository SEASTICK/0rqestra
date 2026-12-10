import express from 'express';
import type { Request, Response, NextFunction, Express } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import {
  ServiceError,
  isValidDate,
  listCourts,
  createCourt,
  getSlots,
  createBooking,
  listBookings,
  getBooking,
  deleteBooking,
} from './bookings.ts';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
const indexFile = fileURLToPath(new URL('../public/index.html', import.meta.url));

/** Parses a path/query id; returns null unless it is a positive integer string. */
function parseId(value: unknown): number | null {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function sendError(res: Response, status: number, message: string): void {
  res.status(status).json({ error: message });
}

export function createApp(db: DatabaseSync): Express {
  const app = express();

  app.use(express.json());

  // Courts
  app.get('/api/courts', (_req: Request, res: Response) => {
    res.status(200).json(listCourts(db));
  });

  app.post('/api/courts', (req: Request, res: Response) => {
    const body: unknown = req.body;
    const name =
      body !== null && typeof body === 'object' ? (body as Record<string, unknown>).name : undefined;
    res.status(201).json(createCourt(db, name));
  });

  // Slots
  app.get('/api/slots', (req: Request, res: Response) => {
    const rawCourtId = req.query.courtId;
    const rawDate = req.query.date;

    if (typeof rawCourtId !== 'string' || rawCourtId.trim() === '') {
      sendError(res, 400, 'courtId is required');
      return;
    }
    if (typeof rawDate !== 'string' || !isValidDate(rawDate)) {
      sendError(res, 400, 'date must be a valid YYYY-MM-DD date');
      return;
    }
    const courtId = parseId(rawCourtId);
    if (courtId === null) {
      sendError(res, 404, 'Court not found');
      return;
    }
    res.status(200).json(getSlots(db, courtId, rawDate));
  });

  // Bookings
  app.get('/api/bookings', (_req: Request, res: Response) => {
    res.status(200).json(listBookings(db));
  });

  app.post('/api/bookings', (req: Request, res: Response) => {
    const body: unknown = req.body ?? {};
    res.status(201).json(createBooking(db, body));
  });

  app.get('/api/bookings/:id', (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    const booking = id === null ? undefined : getBooking(db, id);
    if (!booking) {
      sendError(res, 404, 'Booking not found');
      return;
    }
    res.status(200).json(booking);
  });

  app.delete('/api/bookings/:id', (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (id === null || !deleteBooking(db, id)) {
      sendError(res, 404, 'Booking not found');
      return;
    }
    res.status(204).end();
  });

  // Unknown API routes answer JSON, not HTML
  app.use('/api', (_req: Request, res: Response) => {
    sendError(res, 404, 'Not found');
  });

  // Frontend
  app.get('/', (_req: Request, res: Response) => {
    res.sendFile(indexFile);
  });
  app.use(express.static(publicDir));

  app.use((_req: Request, res: Response) => {
    sendError(res, 404, 'Not found');
  });

  // Preserve known error statuses and use public messages for generic errors.
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    if (err instanceof ServiceError) {
      sendError(res, err.status, err.message);
      return;
    }
    const e = err as { type?: string; status?: number; statusCode?: number } | null;
    if (e && e.type === 'entity.parse.failed') {
      sendError(res, 400, 'Invalid JSON body');
      return;
    }
    const status = e?.status ?? e?.statusCode;
    if (typeof status === 'number' && status >= 400 && status < 500) {
      sendError(res, status, status === 404 ? 'Not found' : 'Request rejected');
      return;
    }
    console.error(err);
    sendError(res, 500, 'Internal server error');
  });

  return app;
}