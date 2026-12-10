import express from 'express';
import type { ErrorRequestHandler } from 'express';
import { fileURLToPath } from 'node:url';
import { SlotTakenError } from './db.ts';
import type { openDb } from './db.ts';
import { isValidDate, isValidStart, parseId, validateName } from './rules.ts';

type Store = ReturnType<typeof openDb>;

const publicDirectory = fileURLToPath(new URL('../public/', import.meta.url));

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const handleError: ErrorRequestHandler = (err: unknown, _req, res, next) => {
  if (res.headersSent) {
    next(err);
    return;
  }

  if (isObject(err) && err.type === 'entity.parse.failed') {
    res.status(400).json({ error: 'Invalid JSON' });
    return;
  }

  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
};

export function createApp(store: Store): express.Express {
  const app = express();

  app.use(express.json({ strict: false }));

  app.get('/api/courts', (_req, res) => {
    res.json(store.listCourts());
  });

  app.post('/api/courts', (req, res) => {
    const body: unknown = req.body;
    const name = isObject(body) ? body.name : undefined;
    const nameError = validateName(name);

    if (nameError !== null || typeof name !== 'string') {
      res.status(400).json({ error: nameError ?? 'Name must be a string.' });
      return;
    }

    res.status(201).json(store.createCourt(name.trim()));
  });

  app.get('/api/slots', (req, res) => {
    const courtId = parseId(req.query.courtId);
    if (courtId === null) {
      res.status(400).json({ error: 'courtId is required' });
      return;
    }

    const { date } = req.query;
    if (!isValidDate(date)) {
      res.status(400).json({ error: 'Invalid date' });
      return;
    }

    if (!store.getCourt(courtId)) {
      res.status(404).json({ error: 'Court not found' });
      return;
    }

    res.json(store.listSlots(courtId, date));
  });

  app.post('/api/bookings', (req, res) => {
    const body: unknown = req.body;
    if (!isObject(body)) {
      res.status(400).json({ error: 'courtId is required' });
      return;
    }

    const courtId = parseId(body.courtId);
    if (courtId === null) {
      res.status(400).json({ error: 'courtId is required' });
      return;
    }

    const { name, date, start } = body;
    const nameError = validateName(name);
    if (nameError !== null || typeof name !== 'string') {
      res.status(400).json({ error: nameError ?? 'Name must be a string.' });
      return;
    }

    if (!isValidDate(date)) {
      res.status(400).json({ error: 'Invalid date' });
      return;
    }

    if (!isValidStart(start)) {
      res.status(400).json({ error: 'Invalid start' });
      return;
    }

    if (!store.getCourt(courtId)) {
      res.status(404).json({ error: 'Court not found' });
      return;
    }

    try {
      const booking = store.createBooking({ courtId, date, start, name: name.trim() });
      res.status(201).json(booking);
    } catch (error) {
      if (error instanceof SlotTakenError) {
        res.status(409).json({ error: 'Slot already booked' });
        return;
      }

      throw error;
    }
  });

  app.get('/api/bookings', (_req, res) => {
    res.json(store.listBookings());
  });

  app.get('/api/bookings/:id', (req, res) => {
    const id = parseId(req.params.id);
    const booking = id === null ? undefined : store.getBooking(id);

    if (!booking) {
      res.status(404).json({ error: 'Booking not found' });
      return;
    }

    res.json(booking);
  });

  app.delete('/api/bookings/:id', (req, res) => {
    const id = parseId(req.params.id);
    if (id === null || !store.deleteBooking(id)) {
      res.status(404).json({ error: 'Booking not found' });
      return;
    }

    res.status(204).end();
  });

  app.delete('/api/bookings', (_req, res) => {
    res.status(404).json({ error: 'Booking not found' });
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  app.use(express.static(publicDirectory));

  app.use((_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  app.use(handleError);
  return app;
}