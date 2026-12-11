import express from 'express';
import type { ErrorRequestHandler, Express } from 'express';
import { fileURLToPath } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';
import {
  BookingError,
  createBooking,
  createCourt,
  deleteBooking,
  getBooking,
  getSlots,
  listBookings,
  listCourts,
} from './bookings.ts';

const publicDirectory = fileURLToPath(new URL('../public/', import.meta.url));
const indexFile = fileURLToPath(new URL('../public/index.html', import.meta.url));

function parseBookingId(value: string): number {
  return /^\d+$/.test(value) ? Number(value) : NaN;
}

const handleError: ErrorRequestHandler = (error: unknown, _request, response, next) => {
  if (response.headersSent) {
    next(error);
    return;
  }

  if (error instanceof BookingError) {
    response.status(error.status).json({ error: error.message });
    return;
  }

  if (
    error instanceof SyntaxError &&
    'type' in error &&
    error.type === 'entity.parse.failed'
  ) {
    response.status(400).json({ error: 'Malformed JSON body' });
    return;
  }

  response.status(500).json({ error: 'Internal server error' });
};

export function createApp(db: DatabaseSync): Express {
  const app = express();
  const api = express.Router();

  api.use(express.json());

  api.get('/courts', (_request, response) => {
    response.json(listCourts(db));
  });

  api.post('/courts', (request, response) => {
    const body = request.body as { name?: unknown } | undefined;
    response.status(201).json(createCourt(db, body?.name));
  });

  api.get('/slots', (request, response) => {
    const { courtId, date } = request.query;
    response.json(getSlots(db, courtId, date));
  });

  api.post('/bookings', (request, response) => {
    const body = request.body as {
      courtId?: unknown;
      date?: unknown;
      start?: unknown;
      name?: unknown;
    } | undefined;

    const { courtId, date, start, name } = body ?? {};
    response.status(201).json(createBooking(db, { courtId, date, start, name }));
  });

  api.get('/bookings', (_request, response) => {
    response.json(listBookings(db));
  });

  api.get('/bookings/:id', (request, response) => {
    response.json(getBooking(db, parseBookingId(request.params.id)));
  });

  api.delete('/bookings/:id', (request, response) => {
    deleteBooking(db, parseBookingId(request.params.id));
    response.status(204).end();
  });

  api.use((_request, response) => {
    response.status(404).json({ error: 'Not found' });
  });

  app.use('/api', api);
  app.get('/', (_request, response) => {
    response.sendFile(indexFile);
  });
  app.use(express.static(publicDirectory));
  app.use(handleError);

  return app;
}