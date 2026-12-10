import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Store, ValidationError, NotFoundError, ConflictError, parseId } from './store.ts';

const publicDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');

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
    const { courtId: rawCourtId, date } = req.query;
    if (rawCourtId === undefined || rawCourtId === '') {
      throw new ValidationError('courtId is required');
    }
    const courtId = parseId(rawCourtId);
    if (courtId === null) throw new ValidationError('courtId must be a positive integer');
    res.json(store.getSlots(courtId, date));
  });

  app.post('/api/bookings', (req, res) => {
    const body = req.body ?? {};
    const booking = store.createBooking({
      courtId: body.courtId,
      date: body.date,
      start: body.start,
      name: body.name,
    });
    res.status(201).json(booking);
  });

  app.get('/api/bookings', (_req, res) => {
    res.json(store.listBookings());
  });

  app.get('/api/bookings/:id', (req, res) => {
    const id = parseId(req.params.id);
    const booking = id === null ? undefined : store.getBooking(id);
    if (!booking) throw new NotFoundError('booking not found');
    res.json(booking);
  });

  app.delete('/api/bookings/:id', (req, res) => {
    const id = parseId(req.params.id);
    if (id === null || !store.deleteBooking(id)) throw new NotFoundError('booking not found');
    res.status(204).end();
  });

  app.use('/api', () => {
    throw new NotFoundError('not found');
  });

  app.use(express.static(publicDir));

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ValidationError) return void res.status(400).json({ error: err.message });
    if (err instanceof NotFoundError) return void res.status(404).json({ error: err.message });
    if (err instanceof ConflictError) return void res.status(409).json({ error: err.message });
    const e = err as { status?: number; type?: string; message?: string };
    if (e?.type === 'entity.parse.failed') {
      return void res.status(400).json({ error: 'invalid JSON body' });
    }
    if (typeof e?.status === 'number' && e.status >= 400 && e.status < 500) {
      return void res.status(e.status).json({ error: e.message || 'bad request' });
    }
    console.error(err);
    res.status(500).json({ error: 'internal server error' });
  });

  return app;
}
