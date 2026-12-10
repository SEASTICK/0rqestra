# Padel court booking app

Use the booking page to choose a court and date, reserve an available one-hour slot, or cancel a booking. The first slot starts at 08:00 and the last ends at 22:00. A fresh database starts with Court 1, Court 2, and Court 3. SQLite stores bookings across server restarts.

## Requirements

Install Node.js 24 or later with npm. Node runs the TypeScript directly with built-in type stripping.

## Install and start

```sh
npm install
npm start
```

Open [the booking page](http://localhost:3000) when using the default port.

Table 1. Server environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `DB_PATH` | `./data/padel.db` | SQLite database file. The server creates its parent directory if needed. |

## API

Send JSON bodies with `Content-Type: application/json`. Use `YYYY-MM-DD` for dates and `HH:00` for slot start times. Names must contain one to fifty characters after trimming. API errors have the shape `{ "error": string }`.

Table 2. Booking API endpoints and responses

| Method and path | Request | Success | Errors |
| --- | --- | --- | --- |
| `GET /api/courts` | | `200` with the list of courts | |
| `POST /api/courts` | JSON with `name` | `201` with the new court | `400` invalid name |
| `GET /api/slots` | Query parameters `courtId` and `date` | `200` with fourteen slots in time order, each with `courtId`, `date`, `start`, `end`, `booked`, and `bookingId` | `400` invalid input, `404` unknown court |
| `POST /api/bookings` | JSON with `courtId` as a number, plus `date`, `start`, and `name` | `201` with the new booking | `400` invalid input, `404` unknown court, `409` slot already booked |
| `GET /api/bookings` | | `200` with all bookings | |
| `GET /api/bookings/:id` | Booking ID in the path | `200` with the booking | `404` unknown booking |
| `DELETE /api/bookings/:id` | Booking ID in the path | `204` with an empty body | `404` unknown booking |

Courts have `id` and `name`. Bookings have `id`, `courtId`, `date`, `start`, `end`, and `name`. A free slot has a `bookingId` of `null`.

## Testing

After installing dependencies, run these commands yourself from the project directory.

```sh
npm test
npm run typecheck
```

The tests use temporary databases and start their own HTTP server on an available local port. Run `npm start` and open the booking page to check the browser flow.