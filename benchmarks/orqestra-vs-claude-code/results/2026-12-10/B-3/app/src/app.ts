import { resolve } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import express from 'express'
import type { ErrorRequestHandler, Response } from 'express'
import {
  createBooking,
  createCourt,
  deleteBooking,
  getBooking,
  listBookings,
  listCourts,
  listSlots,
} from './db.ts'
import type { Result } from './db.ts'
import { parseId } from './validation.ts'

function objectBody(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return {}
  }
  return body as Record<string, unknown>
}

function sendResult<T>(res: Response, result: Result<T>, successStatus: 200 | 201): void {
  if (result.ok) {
    res.status(successStatus).json(result.value)
  } else {
    res.status(result.status).json({ error: result.error })
  }
}

const handleError: ErrorRequestHandler = (err: unknown, _req, res, next) => {
  if (res.headersSent) {
    next(err)
    return
  }

  if (typeof err === 'object' && err !== null &&
      'type' in err && err.type === 'entity.parse.failed') {
    res.status(400).json({ error: 'Invalid JSON' })
    return
  }

  res.status(500).json({ error: 'Internal server error' })
}

export function createApp(db: DatabaseSync): express.Express {
  const app = express()

  app.use(express.json({ strict: false }))

  app.get('/api/courts', (_req, res) => {
    res.json(listCourts(db))
  })

  app.post('/api/courts', (req, res) => {
    const { name } = objectBody(req.body)
    sendResult(res, createCourt(db, name), 201)
  })

  app.get('/api/slots', (req, res) => {
    const { courtId, date } = req.query
    sendResult(res, listSlots(db, courtId, date), 200)
  })

  app.post('/api/bookings', (req, res) => {
    const { courtId, date, start, name } = objectBody(req.body)
    sendResult(res, createBooking(db, { courtId, date, start, name }), 201)
  })

  app.get('/api/bookings', (_req, res) => {
    res.json(listBookings(db))
  })

  app.get('/api/bookings/:id', (req, res) => {
    const id = parseId(req.params.id)
    const booking = id === null ? null : getBooking(db, id)
    if (booking === null) {
      res.status(404).json({ error: 'Booking not found' })
      return
    }

    res.json(booking)
  })

  app.delete('/api/bookings/:id', (req, res) => {
    const id = parseId(req.params.id)
    if (id === null || !deleteBooking(db, id)) {
      res.status(404).json({ error: 'Booking not found' })
      return
    }

    res.status(204).end()
  })

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Not found' })
  })

  app.use(express.static(resolve(import.meta.dirname, '../public')))
  app.use(handleError)

  return app
}