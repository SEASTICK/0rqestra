import { fileURLToPath } from 'node:url';
import express, { type ErrorRequestHandler } from 'express';
import { StoreError, type Store } from './store.ts';

const publicDirectory = fileURLToPath(new URL('../public/', import.meta.url));

function parseId(value: unknown): number {
  return typeof value === 'string' && /^-?\d+$/.test(value)
    ? Number(value)
    : NaN;
}

const handleError: ErrorRequestHandler = (error: unknown, _req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }

  if (error instanceof StoreError) {
    res.status(error.status).json({ error: error.message });
    return;
  }

  if (error instanceof URIError) {
    res.status(400).json({ error: 'Invalid URL encoding' });
    return;
  }

  if (typeof error === 'object' && error !== null && 'status' in error) {
    const status = error.status;
    if (typeof status === 'number' && Number.isInteger(status) && status >= 400 && status < 500) {
      res.status(status).json({ error: status === 400 ? 'Invalid request' : 'Request rejected' });
      return;
    }
  }

  res.status(500).json({ error: 'Internal server error' });
};

export function createApp(store: Store) {
  const app = express();
  const api = express.Router();

  api.use(express.json());

  api.get('/courts', (_req, res) => {
    res.json(store.listCourts());
  });

  api.post('/courts', (req, res) => {
    const court = store.createCourt(req.body?.name);
    res.status(201).json(court);
  });

  api.get('/slots', (req, res) => {
    const courtId = parseId(req.query.courtId);
    const date = req.query.date;
    if (typeof date !== 'string') {
      throw new StoreError(400, 'Date must be a valid YYYY-MM-DD date');
    }
    res.json(store.listSlots(courtId, date));
  });

  api.post('/bookings', (req, res) => {
    const booking = store.createBooking(req.body);
    res.status(201).json(booking);
  });

  api.get('/bookings', (_req, res) => {
    res.json(store.listBookings());
  });

  api.get('/bookings/:id', (req, res) => {
    res.json(store.getBooking(parseId(req.params.id)));
  });

  api.delete('/bookings/:id', (req, res) => {
    store.cancelBooking(parseId(req.params.id));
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