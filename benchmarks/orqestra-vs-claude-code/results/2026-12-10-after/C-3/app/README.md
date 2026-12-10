# Padel court booking

A small web app for booking padel courts. Each court has fourteen one-hour slots every day, from 08:00 to 22:00. A person picks a court and a date, types their name and books a free slot, or cancels an existing booking. The same server provides a JSON REST API under `/api` and the booking page at `/`.

## Requirements

- Node.js 24 or later. The TypeScript source runs directly through Node's built-in type stripping, so there is no build step.
- npm, which comes with Node.js.

The database is SQLite through Node's built-in `node:sqlite` module, so no native modules need to be compiled.

## Installation

Run this in the project folder:

```sh
npm install
```

## Running the app

```sh
npm start
```

This runs `node src/server.ts`. The server listens on port 3000 by default; open http://localhost:3000 in a browser to use the booking page.

On the first start the database is created and three courts are added: "Court 1", "Court 2" and "Court 3". Bookings are stored in the database file, so they survive a restart.

## Configuration

The app is configured with two environment variables.

Tabell 1. Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | Port the HTTP server listens on |
| `DB_PATH` | `./data/padel.db` | Path to the SQLite database file; the folder is created if it is missing |

Example on macOS or Linux:

```sh
PORT=8080 DB_PATH=./data/other.db npm start
```

Example in Windows PowerShell:

```powershell
$env:PORT = "8080"; $env:DB_PATH = "./data/other.db"; npm start
```

## Running the tests

```sh
npm test
```

This runs the unit tests in the `test` folder with Node's built-in test runner (`node --test`). The tests cover the booking rules: double booking is rejected, cancelling frees the slot, and invalid input is refused.

To check the TypeScript types:

```sh
npm run typecheck
```

This runs `tsc --noEmit` and reports any type errors without producing output files.

## REST API

All endpoints take and return JSON. Errors are answered with `{ "error": "message" }` and a matching status code.

Tabell 2. API endpoints

| Method and path | Description |
|---|---|
| `GET /api/courts` | List all courts |
| `POST /api/courts` | Create a court, body `{ "name": "Court 4" }` |
| `GET /api/slots?courtId=1&date=2026-12-10` | The 14 slots for a court and date, with booking status |
| `POST /api/bookings` | Book a slot, body `{ "courtId": 1, "date": "2026-12-10", "start": "18:00", "name": "Alex" }` |
| `GET /api/bookings` | List all bookings |
| `GET /api/bookings/:id` | Get one booking |
| `DELETE /api/bookings/:id` | Cancel a booking |

Booking a slot that is already taken answers with status 409. Each slot can only be booked once, which is enforced by a unique constraint in the database, so it holds even when two requests arrive at the same time.

### Validation and errors

- Names, for both courts and bookings, are trimmed of surrounding spaces and must then be 1 to 50 characters long.
- In `POST /api/bookings`, `courtId` must be a JSON integer greater than 0, `date` must be a real calendar date in the form `YYYY-MM-DD`, and `start` must be one of the 14 slot starts `08:00` to `21:00`.
- `POST /api/bookings` checks its input in this order: `courtId`, `date`, `start`, `name` (400 for the first invalid field), then that the court exists (404), and finally that the slot is free (409).
- `GET /api/slots` answers 400 if `courtId` is missing or not a positive integer, or if `date` is not a valid `YYYY-MM-DD` date, and 404 if the court does not exist.
- `GET /api/bookings/:id` and `DELETE /api/bookings/:id` answer 404 if no booking has that id, including when the id is not a number.
- A request body that is not valid JSON answers 400 with `{ "error": "Invalid JSON" }`.
- Unknown paths under `/api` answer 404 with a JSON error.

## Project layout

- `src/` contains the server, the database layer and the API (TypeScript; files import each other with `.ts` extensions).
- `public/` contains the booking page (plain HTML, CSS and JavaScript).
- `test/` contains the unit tests.
- `data/` holds the default database file and is created on first start.