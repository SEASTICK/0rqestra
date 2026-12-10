# Padel court booking

A small web app for booking padel courts. Each court has 14 one-hour slots per day, from 08:00 to 22:00. You choose a court and a date, enter your name, and book or cancel a slot on a single page. The server is Express 5. TypeScript runs directly through Node's built-in type stripping, with no build step. Data is stored in SQLite through Node's built-in `node:sqlite` module.

## Requirements

- Node.js 24 or later, which includes type stripping and `node:sqlite`
- npm, which comes with Node.js

## Install and run

```sh
npm install
npm start
```

Then open http://localhost:3000 in your browser.

## Configuration

The server reads two environment variables:

- `PORT`: the HTTP port. The default is 3000.
- `DB_PATH`: the path to the SQLite database file. The default is `./data/padel.db`. The folder is created if it is missing.

On the first start, when the database has no courts, the server creates three courts: "Court 1", "Court 2" and "Court 3".

Example with a different port and database file:

```sh
PORT=8080 DB_PATH=./data/other.db npm start
```

## Tests and type checking

```sh
npm test
npm run typecheck
```

`npm test` runs the unit tests with Node's built-in test runner (`node --test`). The tests cover double booking, cancellation and input validation. `npm run typecheck` runs `tsc --noEmit` against the project's `tsconfig.json`.

## REST API

All requests and responses use JSON. Errors return a JSON body `{ "error": string }` with the status code shown below.

Table 1. REST endpoints

| Method and path | Success | Errors |
|---|---|---|
| `GET /api/courts` | 200, list of `{ id, name }` | |
| `POST /api/courts` with body `{ name }` | 201, `{ id, name }` | 400 if name is missing, empty or over 50 characters |
| `GET /api/slots?courtId=&date=` | 200, the 14 slots in time order as `{ courtId, date, start, end, booked, bookingId }` | 400 if date is invalid or courtId is missing; 404 if the court does not exist |
| `POST /api/bookings` with body `{ courtId, date, start, name }` | 201, `{ id, courtId, date, start, end, name }` | 400 for invalid input; 404 if the court does not exist; 409 if the slot is already booked |
| `GET /api/bookings` | 200, list of all bookings | |
| `GET /api/bookings/:id` | 200, one booking | 404 |
| `DELETE /api/bookings/:id` | 204 | 404 |

Dates use the format `YYYY-MM-DD`. Slot starts are `08:00`, `09:00` and so on up to `21:00`.

## Data and double booking

A unique constraint in the database, on court, date and slot start, prevents double booking. If two requests try to book the same slot at the same moment, only one succeeds and the other gets 409. Cancelling a booking deletes it and frees the slot. Bookings are stored in the SQLite file at `DB_PATH`, so they persist when the server restarts.