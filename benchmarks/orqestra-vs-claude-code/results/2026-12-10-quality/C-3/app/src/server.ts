import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';
import express from 'express';
import type { ErrorRequestHandler, Request, Response } from 'express';
import { openDb } from './db.ts';
import {
  AppError,
  listCourts,
  createCourt,
  getSlots,
  createBooking,
  listBookings,
  getBooking,
  deleteBooking,
} from './bookings.ts';

const publicDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');

function bodyOf(req: Request): Record<string, unknown> {
  const b: unknown = req.body;
  return b !== null && typeof b === 'object' && !Array.isArray(b) ? (b as Record<string, unknown>) : {};
}

export function createApp(db: DatabaseSync): express.Express {
  const app = express();

  app.use(express.json());

  app.get('/api/courts', (_req: Request, res: Response) => {
    res.status(200).json(listCourts(db));
  });

  app.post('/api/courts', (req: Request, res: Response) => {
    const court = createCourt(db, bodyOf(req).name);
    res.status(201).json(court);
  });

  app.get('/api/slots', (req: Request, res: Response) => {
    // bookings.ts validates courtId (missing/invalid -> 400) and date (400), and checks the court exists (404).
    const rawCourtId = req.query.courtId;
    if (typeof rawCourtId !== 'string') {
      throw new AppError(400, 'courtId is required');
    }
    const date = typeof req.query.date === 'string' ? req.query.date : '';
    res.status(200).json(getSlots(db, rawCourtId, date));
  });

  app.post('/api/bookings', (req: Request, res: Response) => {
    const booking = createBooking(db, bodyOf(req));
    res.status(201).json(booking);
  });

  app.get('/api/bookings', (_req: Request, res: Response) => {
    res.status(200).json(listBookings(db));
  });

  app.get('/api/bookings/:id', (req: Request, res: Response) => {
    // bookings.ts answers an invalid or unknown id with a 404 AppError.
    const booking: unknown = getBooking(db, String(req.params.id));
    if (booking === undefined || booking === null) throw new AppError(404, 'Booking not found');
    res.status(200).json(booking);
  });

  app.delete('/api/bookings/:id', (req: Request, res: Response) => {
    // deleteBooking returns nothing; it throws a 404 AppError for an invalid or unknown id.
    deleteBooking(db, String(req.params.id));
    res.status(204).end();
  });

  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'Not found' });
  });

  app.get('/', (_req: Request, res: Response) => {
    res.sendFile(join(publicDir, 'index.html'));
  });

  app.use(express.static(publicDir));

  const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
    if (err instanceof AppError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    // Errors from express.json(), e.g. malformed JSON (type 'entity.parse.failed') or too large bodies.
    const e = err as { status?: unknown; statusCode?: unknown; type?: unknown; message?: unknown };
    const status = typeof e.status === 'number' ? e.status : typeof e.statusCode === 'number' ? e.statusCode : 500;
    if (status >= 400 && status < 500) {
      const message = e.type === 'entity.parse.failed' ? 'Malformed JSON body' : String(e.message ?? 'Bad request');
      res.status(status).json({ error: message });
      return;
    }
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  };
  app.use(errorHandler);

  return app;
}

function seedCourts(db: DatabaseSync): void {
  if (listCourts(db).length === 0) {
    for (const name of ['Court 1', 'Court 2', 'Court 3']) createCourt(db, name);
  }
}

function main(): void {
  const port = Number(process.env.PORT) || 3000;
  const dbPath = resolve(process.env.DB_PATH || './data/padel.db');
  mkdirSync(dirname(dbPath), { recursive: true });

  const db = openDb(dbPath);
  seedCourts(db);

  const app = createApp(db);
  app.listen(port, '0.0.0.0', () => {
    console.log(`Padel booking server listening on http://localhost:${port}`);
  });
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main();