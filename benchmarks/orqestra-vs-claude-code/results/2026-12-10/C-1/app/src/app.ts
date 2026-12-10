import path from 'node:path';
import express from 'express';
import type { ErrorRequestHandler, Express, Request, Response, NextFunction } from 'express';
import { createStore, SlotTakenError } from './db.ts';
import { isValidDate, isValidStart, validateName, parseId } from './rules.ts';

/** The database handle accepted by createStore (what openDb returns). */
export type AppDb = Parameters<typeof createStore>[0];

type JsonObject = Record<string, unknown>;

function isPlainObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sendError(res: Response, status: number, message: string): void {
  res.status(status).json({ error: message });
}

export function createApp(db: AppDb): Express {
  const store = createStore(db);
  const app = express();

  app.use(express.json());
  app.use(express.static(path.join(import.meta.dirname, '..', 'public')));

  // ---- Courts ----

  app.get('/api/courts', (_req: Request, res: Response) => {
    res.status(200).json(store.listCourts());
  });

  app.post('/api/courts', (req: Request, res: Response) => {
    const body: unknown = req.body;
    if (!isPlainObject(body)) {
      sendError(res, 400, 'Request body must be a JSON object');
      return;
    }
    const nameError = validateName(body.name);
    if (nameError !== null) {
      sendError(res, 400, nameError);
      return;
    }
    const court = store.addCourt(body.name as string);
    res.status(201).json({ id: court.id, name: court.name });
  });

  // ---- Slots ----

  app.get('/api/slots', (req: Request, res: Response) => {
    const courtId = parseId(req.query.courtId);
    if (courtId === null) {
      sendError(res, 400, 'courtId is required and must be a positive integer');
      return;
    }
    const date: unknown = req.query.date;
    if (!isValidDate(date)) {
      sendError(res, 400, 'date must be a valid date in YYYY-MM-DD format');
      return;
    }
    if (store.getCourt(courtId) === null) {
      sendError(res, 404, 'Court not found');
      return;
    }
    res.status(200).json(store.getSlots(courtId, date as string));
  });

  // ---- Bookings ----

  app.get('/api/bookings', (_req: Request, res: Response) => {
    res.status(200).json(store.listBookings());
  });

  app.get('/api/bookings/:id', (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (id === null) {
      sendError(res, 404, 'Booking not found');
      return;
    }
    const booking = store.getBooking(id);
    if (booking === null) {
      sendError(res, 404, 'Booking not found');
      return;
    }
    res.status(200).json(booking);
  });

  app.post('/api/bookings', (req: Request, res: Response) => {
    const body: unknown = req.body;
    if (!isPlainObject(body)) {
      sendError(res, 400, 'Request body must be a JSON object');
      return;
    }

    const nameError = validateName(body.name);
    if (nameError !== null) {
      sendError(res, 400, nameError);
      return;
    }
    if (!isValidDate(body.date)) {
      sendError(res, 400, 'date must be a valid date in YYYY-MM-DD format');
      return;
    }
    if (!isValidStart(body.start)) {
      sendError(res, 400, 'start must be one of the slot starts 08:00 to 21:00 (HH:00)');
      return;
    }
    const courtId = parseId(body.courtId);
    if (courtId === null) {
      sendError(res, 400, 'courtId is required and must be a positive integer');
      return;
    }

    // createBooking does not check court existence (an unknown court would
    // raise a FOREIGN KEY error), so check it first and answer 404.
    if (store.getCourt(courtId) === null) {
      sendError(res, 404, 'Court not found');
      return;
    }

    try {
      const booking = store.createBooking({
        courtId,
        date: body.date as string,
        start: body.start as string,
        name: body.name as string,
      });
      res.status(201).json(booking);
    } catch (err) {
      if (err instanceof SlotTakenError) {
        sendError(res, 409, 'Slot already booked');
        return;
      }
      throw err;
    }
  });

  app.delete('/api/bookings/:id', (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (id === null || !store.deleteBooking(id)) {
      sendError(res, 404, 'Booking not found');
      return;
    }
    res.status(204).end();
  });

  // ---- Unknown API paths ----

  app.use('/api', (_req: Request, res: Response) => {
    sendError(res, 404, 'Not found');
  });

  // ---- Final error handler ----

  const errorHandler: ErrorRequestHandler = (
    err: unknown,
    _req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const info = isPlainObject(err) ? err : {};
    const isParseError =
      info.type === 'entity.parse.failed' || info.status === 400 || info.statusCode === 400;
    if (isParseError) {
      sendError(res, 400, 'Invalid JSON');
      return;
    }
    console.error(err);
    sendError(res, 500, 'Internal server error');
  };
  app.use(errorHandler);

  return app;
}