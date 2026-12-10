import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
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

function bodyObject(req: Request): Record<string, unknown> {
  const body: unknown = req.body;
  if (body !== null && typeof body === 'object' && !Array.isArray(body)) {
    return body as Record<string, unknown>;
  }
  return {};
}

function parseId(raw: unknown): number | null {
  if (typeof raw !== 'string' || !/^[1-9]\d*$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) ? id : null;
}

function queryString(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
  return undefined;
}

export function createApp(db: DatabaseSync): express.Express {
  const app = express();

  app.use(express.json());

  app.get('/api/courts', (_req: Request, res: Response) => {
    res.status(200).json(listCourts(db));
  });

  app.post('/api/courts', (req: Request, res: Response) => {
    const court = createCourt(db, bodyObject(req).name);
    res.status(201).json(court);
  });

  app.get('/api/slots', (req: Request, res: Response) => {
    const courtIdRaw = queryString(req.query.courtId);
    const date = queryString(req.query.date) ?? '';
    if (courtIdRaw === undefined || courtIdRaw.trim() === '') {
      throw new BookingError(400, 'courtId is required');
    }
    const courtId = parseId(courtIdRaw.trim());
    if (courtId === null) {
      throw new BookingError(400, 'courtId must be a positive integer');
    }
    res.status(200).json(getSlots(db, courtId, date));
  });

  app.post('/api/bookings', (req: Request, res: Response) => {
    const body = bodyObject(req);
    const booking = createBooking(db, {
      courtId: body.courtId,
      date: body.date,
      start: body.start,
      name: body.name,
    });
    res.status(201).json(booking);
  });

  app.get('/api/bookings', (_req: Request, res: Response) => {
    res.status(200).json(listBookings(db));
  });

  app.get('/api/bookings/:id', (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    const booking = id === null ? undefined : getBooking(db, id);
    if (!booking) {
      res.status(404).json({ error: 'Booking not found' });
      return;
    }
    res.status(200).json(booking);
  });

  app.delete('/api/bookings/:id', (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    const deleted = id === null ? false : deleteBooking(db, id);
    if (!deleted) {
      res.status(404).json({ error: 'Booking not found' });
      return;
    }
    res.status(204).end();
  });

  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'Not found' });
  });

  app.get('/', (_req: Request, res: Response) => {
    res.sendFile(path.join(publicDir, 'index.html'));
  });

  app.use(express.static(publicDir));

  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    if (err instanceof BookingError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    const e = err as { type?: unknown; status?: unknown; statusCode?: unknown } | null;
    if (e && e.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'Malformed JSON body' });
      return;
    }
    const status =
      e && typeof e.status === 'number' ? e.status :
      e && typeof e.statusCode === 'number' ? e.statusCode : 500;
    if (status >= 400 && status < 500) {
      const message = err instanceof Error && err.message ? err.message : 'Bad request';
      res.status(status).json({ error: message });
      return;
    }
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}