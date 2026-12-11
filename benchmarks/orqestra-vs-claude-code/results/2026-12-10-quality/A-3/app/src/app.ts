import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store, StoreError, parseId } from './db.ts';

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

  app.post('/api/bookings', (req, res) => {
    res.status(201).json(store.createBooking(req.body ?? {}));
  });

  app.get('/api/bookings', (_req, res) => {
    res.json(store.listBookings());
  });

  app.get('/api/bookings/:id', (req, res) => {
    const id = parseId(req.params.id);
    const booking = id === null ? undefined : store.getBooking(id);
    if (!booking) throw new StoreError(404, 'booking not found');
    res.json(booking);
  });

  app.delete('/api/bookings/:id', (req, res) => {
    const id = parseId(req.params.id);
    if (id === null || !store.deleteBooking(id)) throw new StoreError(404, 'booking not found');
    res.status(204).end();
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'not found' });
  });

  app.use(express.static(publicDir));

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof StoreError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    const e = err as { status?: number; type?: string };
    if (e && e.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'invalid JSON body' });
      return;
    }
    if (e && typeof e.status === 'number' && e.status >= 400 && e.status < 500) {
      res.status(e.status).json({ error: String((err as Error).message ?? 'bad request') });
      return;
    }
    console.error(err);
    res.status(500).json({ error: 'internal server error' });
  });

  return app;
}
