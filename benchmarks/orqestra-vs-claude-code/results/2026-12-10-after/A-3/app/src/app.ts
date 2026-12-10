import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AppError, Store } from './store.ts';

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

export function createApp(store: Store): express.Express {
  const app = express();
  app.use(express.json());

  app.get('/api/courts', (_req, res) => {
    res.json(store.listCourts());
  });

  app.post('/api/courts', (req, res) => {
    res.status(201).json(store.createCourt(req.body?.name));
  });

  app.get('/api/slots', (req, res) => {
    res.json(store.getSlots(req.query.courtId, req.query.date));
  });

  app.get('/api/bookings', (_req, res) => {
    res.json(store.listBookings());
  });

  app.post('/api/bookings', (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    res.status(201).json(store.createBooking(body));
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
    if (err instanceof AppError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    const e = err as { type?: string; status?: number };
    if (e && e.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'invalid JSON body' });
      return;
    }
    if (e && typeof e.status === 'number' && e.status >= 400 && e.status < 500) {
      res.status(e.status).json({ error: 'bad request' });
      return;
    }
    console.error(err);
    res.status(500).json({ error: 'internal server error' });
  });

  return app;
}
