import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { AppError, BookingService } from './booking-service.ts';

const publicDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');

export function createApp(db: DatabaseSync): express.Express {
  const service = new BookingService(db);
  const app = express();

  app.use(express.json());

  app.get('/api/courts', (_req, res) => {
    res.json(service.listCourts());
  });

  app.post('/api/courts', (req, res) => {
    res.status(201).json(service.createCourt(req.body ?? {}));
  });

  app.get('/api/slots', (req, res) => {
    res.json(service.getSlots(req.query.courtId, req.query.date));
  });

  app.get('/api/bookings', (_req, res) => {
    res.json(service.listBookings());
  });

  app.post('/api/bookings', (req, res) => {
    res.status(201).json(service.createBooking(req.body ?? {}));
  });

  app.get('/api/bookings/:id', (req, res) => {
    res.json(service.getBooking(req.params.id));
  });

  app.delete('/api/bookings/:id', (req, res) => {
    service.cancelBooking(req.params.id);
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
