import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BookingError, parseId } from './store.ts';
import type { Store } from './store.ts';

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

export function createApp(store: Store): express.Express {
  const app = express();
  app.use(express.json());

  app.get('/api/courts', (_req, res) => {
    res.json(store.listCourts());
  });

  app.post('/api/courts', (req, res) => {
    const court = store.createCourt(req.body?.name);
    res.status(201).json(court);
  });

  app.get('/api/slots', (req, res) => {
    res.json(store.getSlots(req.query.courtId, req.query.date));
  });

  app.get('/api/bookings', (_req, res) => {
    res.json(store.listBookings());
  });

  app.post('/api/bookings', (req, res) => {
    const booking = store.createBooking(req.body);
    res.status(201).json(booking);
  });

  app.get('/api/bookings/:id', (req, res) => {
    const id = parseId(req.params.id);
    const booking = id === null ? undefined : store.getBooking(id);
    if (!booking) throw new BookingError(404, 'booking not found');
    res.json(booking);
  });

  app.delete('/api/bookings/:id', (req, res) => {
    const id = parseId(req.params.id);
    if (id === null || !store.deleteBooking(id)) throw new BookingError(404, 'booking not found');
    res.status(204).end();
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'not found' });
  });

  app.use(express.static(publicDir));

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof BookingError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    const e = err as { type?: string; status?: number };
    if (e?.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'invalid JSON body' });
      return;
    }
    console.error(err);
    res.status(e?.status && e.status >= 400 && e.status < 600 ? e.status : 500).json({
      error: 'internal server error',
    });
  });

  return app;
}
