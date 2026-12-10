import express from 'express';
import type { ErrorRequestHandler } from 'express';
import { fileURLToPath } from 'node:url';
import {
  HttpError,
  createBooking,
  createCourt,
  deleteBooking,
  getBooking,
  listBookings,
  listCourts,
  listSlots,
} from './db.ts';
import type { Db } from './db.ts';

const publicDirectory = fileURLToPath(new URL('../public/', import.meta.url));

const handleError: ErrorRequestHandler = (error: unknown, _req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }

  if (error instanceof HttpError) {
    res.status(error.status).json({ error: error.message });
    return;
  }

  const status = (error as { status?: unknown } | null)?.status;
  if (typeof status === 'number' && Number.isInteger(status) && status >= 400 && status < 500) {
    const message = status === 400 ? 'Invalid request or JSON body' : 'Request rejected';
    res.status(status).json({ error: message });
    return;
  }

  res.status(500).json({ error: 'Internal server error' });
};

export function createApp(db: Db) {
  const app = express();
  const api = express.Router();
  api.use(express.json());

  api.get('/courts', (_req, res) => {
    res.json(listCourts(db));
  });

  api.post('/courts', (req, res) => {
    res.status(201).json(createCourt(db, req.body?.name));
  });

  api.get('/slots', (req, res) => {
    res.json(listSlots(db, req.query.courtId, req.query.date));
  });

  api.post('/bookings', (req, res) => {
    const { courtId, date, start, name } = req.body ?? {};
    res.status(201).json(createBooking(db, { courtId, date, start, name }));
  });

  api.get('/bookings', (_req, res) => {
    res.json(listBookings(db));
  });

  api.get('/bookings/:id', (req, res) => {
    const booking = getBooking(db, req.params.id);
    if (!booking) throw new HttpError(404, 'booking not found');
    res.json(booking);
  });

  api.delete('/bookings/:id', (req, res) => {
    if (!deleteBooking(db, req.params.id)) throw new HttpError(404, 'booking not found');
    res.status(204).end();
  });

  api.use((_req, res) => {
    res.status(404).json({ error: 'API route not found' });
  });

  app.use('/api', api);
  app.use(express.static(publicDirectory));
  app.use(handleError);
  return app;
}