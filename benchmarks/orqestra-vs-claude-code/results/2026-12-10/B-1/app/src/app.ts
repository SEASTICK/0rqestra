import express from 'express';
import type { ErrorRequestHandler } from 'express';
import { resolve } from 'node:path';
import { SLOT_STARTS, SlotTakenError, slotEnd } from './db.ts';
import type { Db } from './db.ts';

export function isValidDate(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    value.length !== 10 ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value)
  ) {
    return false;
  }

  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(0);
  // setUTCFullYear uses years below 100 as written.
  date.setUTCFullYear(year, month - 1, day);

  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

export function isValidStart(value: unknown): value is string {
  return typeof value === 'string' && SLOT_STARTS.includes(value);
}

export function validateName(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const name = value.trim();
  return name.length >= 1 && name.length <= 50 ? name : null;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function parseId(value: unknown): number | undefined {
  if (typeof value !== 'string' || value.length === 0 || /\D/.test(value)) {
    return undefined;
  }

  const id = Number(value);
  return isPositiveInteger(id) ? id : undefined;
}

const handleError: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }

  if (error?.type === 'entity.parse.failed' || error?.status === 400) {
    res.status(400).json({ error: 'Invalid JSON' });
    return;
  }

  res.status(500).json({ error: 'Internal server error' });
};

export function createApp(db: Db) {
  const app = express();

  app.use(express.json());
  app.use(express.static(resolve(import.meta.dirname, '..', 'public')));

  app.get('/api/courts', (_req, res) => {
    res.json(db.listCourts());
  });

  app.post('/api/courts', (req, res) => {
    const { name: rawName } = req.body ?? {};
    const name = validateName(rawName);
    if (name === null) {
      res.status(400).json({ error: 'Name must contain 1 to 50 characters' });
      return;
    }

    res.status(201).json(db.createCourt(name));
  });

  app.get('/api/slots', (req, res) => {
    const courtId = parseId(req.query.courtId);
    const { date } = req.query;

    if (courtId === undefined) {
      res.status(400).json({ error: 'Court ID must be a positive integer' });
      return;
    }
    if (!isValidDate(date)) {
      res.status(400).json({ error: 'Date must be a valid YYYY-MM-DD date' });
      return;
    }
    if (!db.getCourt(courtId)) {
      res.status(404).json({ error: 'Court not found' });
      return;
    }

    const bookingIds = new Map(
      db.bookingsFor(courtId, date).map((booking) => [booking.start, booking.id]),
    );
    const slots = SLOT_STARTS.map((start) => {
      const bookingId = bookingIds.get(start) ?? null;
      return {
        courtId,
        date,
        start,
        end: slotEnd(start),
        booked: bookingId !== null,
        bookingId,
      };
    });

    res.json(slots);
  });

  app.post('/api/bookings', (req, res) => {
    const { courtId, date, start, name: rawName } = req.body ?? {};
    const name = validateName(rawName);

    if (!isPositiveInteger(courtId)) {
      res.status(400).json({ error: 'Court ID must be a positive integer' });
      return;
    }
    if (!isValidDate(date)) {
      res.status(400).json({ error: 'Date must be a valid YYYY-MM-DD date' });
      return;
    }
    if (!isValidStart(start)) {
      res.status(400).json({ error: 'Invalid slot start' });
      return;
    }
    if (name === null) {
      res.status(400).json({ error: 'Name must contain 1 to 50 characters' });
      return;
    }
    if (!db.getCourt(courtId)) {
      res.status(404).json({ error: 'Court not found' });
      return;
    }

    try {
      res.status(201).json(db.createBooking({ courtId, date, start, name }));
    } catch (error) {
      if (!(error instanceof SlotTakenError)) {
        throw error;
      }
      res.status(409).json({ error: 'Slot already booked' });
    }
  });

  app.get('/api/bookings', (_req, res) => {
    res.json(db.listBookings());
  });

  app.get('/api/bookings/:id', (req, res) => {
    const id = parseId(req.params.id);
    const booking = id === undefined ? undefined : db.getBooking(id);

    if (booking === undefined) {
      res.status(404).json({ error: 'Booking not found' });
      return;
    }

    res.json(booking);
  });

  app.delete('/api/bookings/:id', (req, res) => {
    const id = parseId(req.params.id);
    if (id === undefined || !db.deleteBooking(id)) {
      res.status(404).json({ error: 'Booking not found' });
      return;
    }

    res.status(204).end();
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  app.use(handleError);
  return app;
}