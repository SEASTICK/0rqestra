import path from 'node:path';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import { AppError, type Store } from './store.ts';

/** Parses a route :id; returns null unless it is a positive safe integer. */
function parseId(raw: unknown): number | null {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export function createApp(store: Store): express.Express {
  const app = express();
  const publicDir = path.join(import.meta.dirname, '..', 'public');

  app.use(express.json());

  app.get('/api/courts', (_req: Request, res: Response) => {
    res.status(200).json(store.listCourts());
  });

  app.post('/api/courts', (req: Request, res: Response) => {
    const body: unknown = req.body;
    const name = body && typeof body === 'object' ? (body as Record<string, unknown>).name : undefined;
    res.status(201).json(store.createCourt(name));
  });

  app.get('/api/slots', (req: Request, res: Response) => {
    res.status(200).json(store.listSlots(req.query.courtId, req.query.date));
  });

  app.post('/api/bookings', (req: Request, res: Response) => {
    res.status(201).json(store.createBooking(req.body));
  });

  app.get('/api/bookings', (_req: Request, res: Response) => {
    res.status(200).json(store.listBookings());
  });

  app.get('/api/bookings/:id', (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (id === null) throw new AppError(404, 'Booking not found');
    res.status(200).json(store.getBooking(id));
  });

  app.delete('/api/bookings/:id', (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (id === null) throw new AppError(404, 'Booking not found');
    store.deleteBooking(id);
    res.status(204).end();
  });

  // Unknown API routes answer with JSON instead of the default HTML page.
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'Not found' });
  });

  // GET / serves public/index.html.
  app.use(express.static(publicDir));

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    const e = err as { type?: unknown; status?: unknown; statusCode?: unknown } | null;
    if (e && e.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'Malformed JSON body' });
      return;
    }
    const status = typeof e?.status === 'number' ? e.status : typeof e?.statusCode === 'number' ? e.statusCode : 500;
    if (status >= 400 && status < 500) {
      res.status(status).json({ error: err instanceof Error ? err.message : 'Bad request' });
      return;
    }
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}