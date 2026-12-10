import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { fileURLToPath } from 'node:url';
import { BookingError, Store } from './store.ts';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));

export function createApp(store: Store): express.Express {
  const app = express();
  app.use(express.json());

  const body = (req: Request): Record<string, unknown> =>
    req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};

  app.get('/api/courts', (_req, res) => {
    res.json(store.listCourts());
  });

  app.post('/api/courts', (req, res) => {
    res.status(201).json(store.createCourt(body(req).name));
  });

  app.get('/api/slots', (req, res) => {
    res.json(store.getSlots(req.query.courtId, req.query.date));
  });

  app.post('/api/bookings', (req, res) => {
    res.status(201).json(store.createBooking(body(req)));
  });

  app.get('/api/bookings', (_req, res) => {
    res.json(store.listBookings());
  });

  app.get('/api/bookings/:id', (req, res) => {
    res.json(store.getBooking(req.params.id));
  });

  app.delete('/api/bookings/:id', (req, res) => {
    store.deleteBooking(req.params.id);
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
    const e = err as { status?: number; type?: string; message?: string };
    if (e && e.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'invalid JSON body' });
      return;
    }
    if (e && typeof e.status === 'number' && e.status >= 400 && e.status < 500) {
      res.status(e.status).json({ error: e.message ?? 'bad request' });
      return;
    }
    console.error(err);
    res.status(500).json({ error: 'internal server error' });
  });

  return app;
}
