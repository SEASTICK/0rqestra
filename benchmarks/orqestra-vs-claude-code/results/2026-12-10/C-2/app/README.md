# Padel court booking

A small web app for booking padel courts. Each court has 14 one-hour slots per day, from 08:00 to 22:00. A person picks a court and a date, types their name and books a free slot, or cancels a booked one. The same server provides a JSON REST API and a plain HTML, CSS and JavaScript booking page.

The database stops a slot from being booked twice, even when two requests arrive at the same moment. It does this with a unique constraint on court, date and start time. Bookings are stored in SQLite through Node's built-in `node:sqlite` module, so they survive a restart.

## Requirements

- Node.js 24 or newer. Node runs the TypeScript directly with its built-in type stripping, so there is no build step.
- npm, which comes with Node.

## Install and run

You run these commands yourself in the project folder.

```
npm install
npm start
```

Then open http://localhost:3000 in a browser.

On first start the server creates the database file and its folder. If there are no courts, it also adds three courts: Court 1, Court 2 and Court 3.

## Configuration

Table 1. Environment variables.

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | Port the HTTP server listens on |
| `DB_PATH` | `./data/padel.db` | Path of the SQLite database file; the folder is created if missing |

Example (bash): `PORT=8080 DB_PATH=./data/test.db npm start`

Example (PowerShell): `$env:PORT=8080; $env:DB_PATH="./data/test.db"; npm start`

## Tests and typecheck

```
npm test
npm run typecheck
```

`npm test` runs the unit tests in `test/` with Node's built-in test runner. They cover input validation, double booking, cancellation, persistence across a database reopen, every API status code and two simultaneous booking requests for the same slot. The tests use an in-memory database and a temporary file, so they do not touch `data/`.

`npm run typecheck` runs `tsc --noEmit` with the strict settings in `tsconfig.json`.

## API

All requests and responses use JSON. Errors answer `{ "error": "message" }` with the status code shown.

Table 2. REST API endpoints.

| Method and path | Success | Errors |
|---|---|---|
| `GET /api/courts` | 200, list of `{ id, name }` | |
| `POST /api/courts` with `{ name }` | 201, `{ id, name }` | 400 name missing, empty or over 50 characters |
| `GET /api/slots?courtId=&date=` | 200, the 14 slots in time order with `courtId, date, start, end, booked, bookingId` | 400 invalid date or missing courtId; 404 unknown court |
| `POST /api/bookings` with `{ courtId, date, start, name }` | 201, `{ id, courtId, date, start, end, name }` | 400 invalid input; 404 unknown court; 409 slot already booked |
| `GET /api/bookings` | 200, list of all bookings | |
| `GET /api/bookings/:id` | 200, one booking | 404 |
| `DELETE /api/bookings/:id` | 204 | 404 |

Dates use the format `YYYY-MM-DD`. Slot starts are `08:00`, `09:00` and so on up to `21:00`.

## Project layout

```
package.json        scripts and dependencies (express is the only runtime dependency)
tsconfig.json       strict TypeScript settings for typecheck
src/server.ts       entry point: reads PORT and DB_PATH, opens the database, starts the server
src/app.ts          Express app with the REST API, static files and JSON error handling
src/db.ts           SQLite schema, court seeding and booking queries
src/validation.ts   date, slot start, name and id validation
public/             booking page (index.html, CSS and browser script)
test/               unit tests (booking.test.ts)
data/               database file, created on first start
```