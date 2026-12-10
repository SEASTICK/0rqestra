import path from 'node:path';
import express from 'express';
import type { Express, Request, Response, NextFunction } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import {
  listCourts,
  createCourt,
  getCourt,
  listSlots,
  createBooking,
  listBookings,
  getBooking,
  deleteBooking,
  SlotTakenError,
} from './db.ts';
import { isValidDate, isValidStart, validateName, parseId } from './validation.ts';

const NAME_ERROR = 'Name is required and must be at most 50 characters';

function sendError(res: Response, status: number, message: string): void {
  res.status(status).json({ error: message });
}

function bodyOf(req: Request): Record<string, unknown> {
  const body: unknown = req.body;
  if (body !== null && typeof body === 'object' && !Array.isArray(body)) {
    return body as Record<string, unknown>;
  }
  return {};
}

export function createApp(db: DatabaseSync): Express {
  const app = express();

  app.use(express.json({ limit: '10kb' }));

  // ---- Courts ----
  app.get('/api/courts', (_req: Request, res: Response) => {
    res.status(200).json(listCourts(db));
  });

  app.post('/api/courts', (req: Request, res: Response) => {
    const name = validateName(bodyOf(req).name);
    if (name === null) {
      sendError(res, 400, NAME_ERROR);
      return;
    }
    res.status(201).json(createCourt(db, name));
  });

  // ---- Slots ----
  app.get('/api/slots', (req: Request, res: Response) => {
    const courtId = parseId(req.query.courtId);
    if (courtId === null) {
      sendError(res, 400, 'courtId is required and must be a positive integer');
      return;
    }
    const date: unknown = req.query.date;
    if (typeof date !== 'string' || !isValidDate(date)) {
      sendError(res, 400, 'date must be a valid date in YYYY-MM-DD format');
      return;
    }
    if (!getCourt(db, courtId)) {
      sendError(res, 404, 'Court not found');
      return;
    }
    res.status(200).json(listSlots(db, courtId, date));
  });

  // ---- Bookings ----
  app.post('/api/bookings', (req: Request, res: Response) => {
    const body = bodyOf(req);

    const courtId = parseId(body.courtId);
    if (courtId === null) {
      sendError(res, 400, 'courtId is required and must be a positive integer');
      return;
    }
    const name = validateName(body.name);
    if (name === null) {
      sendError(res, 400, NAME_ERROR);
      return;
    }
    const date: unknown = body.date;
    if (typeof date !== 'string' || !isValidDate(date)) {
      sendError(res, 400, 'date must be a valid date in YYYY-MM-DD format');
      return;
    }
    const start: unknown = body.start;
    if (typeof start !== 'string' || !isValidStart(start)) {
      sendError(res, 400, 'start must be one of the slot starts 08:00 to 21:00');
      return;
    }
    if (!getCourt(db, courtId)) {
      sendError(res, 404, 'Court not found');
      return;
    }

    try {
      const booking = createBooking(db, { courtId, date, start, name });
      res.status(201).json(booking);
    } catch (err) {
      if (err instanceof SlotTakenError) {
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

  // Unknown API paths answer JSON 404.
  app.use('/api', (_req: Request, res: Response) => {
    sendError(res, 404, 'Not found');
  });

  // ---- Frontend ----
  app.use(express.static(path.join(import.meta.dirname, '..', 'public')));

  // Anything else that was not a static file.
  app.use((_req: Request, res: Response) => {
    sendError(res, 404, 'Not found');
  });

  // ---- Final error handler (must keep 4 parameters) ----
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const e = (err !== null && typeof err === 'object' ? err : {}) as {
      type?: unknown;
      status?: unknown;
      statusCode?: unknown;
    };
    const status =
      typeof e.status === 'number' ? e.status : typeof e.statusCode === 'number' ? e.statusCode : undefined;

    if (e.type === 'entity.too.large' || status === 413) {
      sendError(res, 413, 'Request body too large');
      return;
    }
    if (e.type === 'entity.parse.failed' || status === 400) {
      sendError(res, 400, 'Invalid JSON');
      return;
    }
    console.error(err);
    sendError(res, 500, 'Internal server error');
  });

  return app;
}