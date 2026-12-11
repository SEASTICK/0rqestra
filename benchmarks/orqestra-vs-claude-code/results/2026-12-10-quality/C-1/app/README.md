# Padel court booking

A small web app for booking padel courts. Each court has fourteen one-hour slots every day, from 08:00 to 22:00. A person picks a court and a date, types their name and books a free slot. They can also cancel a booking. Bookings are stored in SQLite, so they are still there after a restart.

## Stack

- Node.js 24. Node runs the TypeScript directly through its built-in type stripping, so there is no build step.
- Express 5 for the HTTP server.
- SQLite through Node's built-in `node:sqlite` module (`DatabaseSync`). No native npm modules are used.
- Plain HTML, CSS and browser JavaScript in `public/`, served by the same server.
- Node's built-in test runner (`node --test`) for the tests.

## Requirements

- Node.js 24 or newer. Check with `node --version`.
- npm, which comes with Node.js.

## Install

Run this in the project folder:

```bash
npm install
```

## Run

```bash
npm start
```

The server listens on port 3000 by default. Open http://localhost:3000 in a browser to use the booking page. The JSON API is under `/api`.

The first time the server starts, it creates the database file. If there are no courts yet, it also creates three: "Court 1", "Court 2" and "Court 3".

## Configuration

Two environment variables control the server.

Tabell 1. Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | The port the HTTP server listens on. |
| `DB_PATH` | `./data/padel.db` | The path of the SQLite database file. If the folder does not exist, the server creates it. |

Examples on macOS or Linux:

```bash
PORT=8080 DB_PATH=./data/test.db npm start
```

In Windows PowerShell:

```powershell
$env:PORT = "8080"; $env:DB_PATH = "./data/test.db"; npm start
```

## Tests and type checking

Run the unit tests:

```bash
npm test
```

The tests cover the booking rules: a slot cannot be booked twice, cancelling frees the slot, and invalid input is rejected.

Check the types:

```bash
npm run typecheck
```

This runs `tsc --noEmit`. It only checks the code and writes no files.

## Scripts

Tabell 2. npm scripts

| Script | Command | What it does |
|---|---|---|
| `npm start` | `node src/server.ts` | Starts the server. |
| `npm test` | `node --test "tests/**/*.test.ts"` | Runs the unit tests. |
| `npm run typecheck` | `tsc --noEmit` | Type-checks the source and the tests. |

## API

All requests and responses use JSON. On an error the body is `{ "error": "message" }`, sent with the status code shown below.

Tabell 3. REST endpoints

| Method and path | Success | Errors |
|---|---|---|
| `GET /api/courts` | 200, list of courts `{ id, name }` | |
| `POST /api/courts` with `{ name }` | 201, the new court | 400 if the name is missing, empty or over 50 characters |
| `GET /api/slots?courtId=&date=` | 200, the 14 slots in time order, each `{ courtId, date, start, end, booked, bookingId }` | 400 for an invalid date or a missing courtId, 404 for an unknown court |
| `POST /api/bookings` with `{ courtId, date, start, name }` | 201, the booking `{ id, courtId, date, start, end, name }` | 400 for invalid input, 404 for an unknown court, 409 if the slot is already booked |
| `GET /api/bookings` | 200, all bookings | |
| `GET /api/bookings/:id` | 200, one booking | 404 |
| `DELETE /api/bookings/:id` | 204 | 404 |

Dates use the format `YYYY-MM-DD`. Slot starts use the format `HH:00`, from `08:00` to `21:00`. A unique constraint in the database blocks double booking, so two requests for the same slot at the same moment cannot both succeed.

## Project layout

- `src/` holds the server, the database code and the booking rules.
- `public/` holds the booking page: `index.html` and its CSS and JavaScript.
- `tests/` holds the unit tests (`*.test.ts`).
- `data/` holds the SQLite database file. The server creates this folder.