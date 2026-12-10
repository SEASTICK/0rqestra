# Padel court booking

A small web app for booking padel courts. It has a REST API and a single booking page, served by the same Express 5 server. Data is stored in SQLite through Node's built-in `node:sqlite` module, so bookings survive a server restart.

## Requirements

- **Node.js 24 is required.** The server runs TypeScript directly with Node's built-in type stripping (`node src/server.ts`). There is no build step and there are no native npm modules.
- npm (comes with Node.js).

Check your version with:

```sh
node --version
```

## Install

```sh
npm install
```

## Run

```sh
npm start
```

Then open http://localhost:3000 in a browser to use the booking page.

On first start, if the database has no courts, three are created: "Court 1", "Court 2" and "Court 3".

### Configuration

The server is configured with two environment variables.

Tabell 1. Environment variables and their defaults

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | Port the HTTP server listens on |
| `DB_PATH` | `./data/padel.db` | Path to the SQLite database file; the folder is created if it is missing |

Examples in a POSIX shell (macOS, Linux, Git Bash):

```sh
PORT=8080 DB_PATH=./data/test.db npm start
```

Examples in PowerShell (Windows):

```powershell
$env:PORT = "8080"
$env:DB_PATH = "./data/test.db"
npm start
```

## Tests

The unit tests use Node's built-in test runner (`node --test`) and cover the booking rules: double booking, cancellation and input validation.

```sh
npm test
```

## Typecheck

Runs `tsc --noEmit` over the project and should finish with no errors.

```sh
npm run typecheck
```

## Booking rules

- Every court has 14 one-hour slots each day, starting at 08:00, 09:00, and so on up to 21:00 (the last slot ends at 22:00).
- A booking is for one court, one date (`YYYY-MM-DD`) and one slot start (`HH:00`), with the booker's name (1 to 50 characters).
- A slot can never be booked twice. This is enforced by a unique constraint in the database, so it holds even when two requests arrive at the same time.
- Cancelling a booking deletes it and frees the slot.

## API summary

All endpoints take and return JSON. Errors are returned as `{ "error": string }` with the status code listed below.

Tabell 2. REST API endpoints

| Method and path | Success | Errors |
|---|---|---|
| `GET /api/courts` | 200 `[{ "id", "name" }]` | |
| `POST /api/courts` body `{ "name" }` | 201 `{ "id", "name" }` | 400 if the name is missing, empty or over 50 characters |
| `GET /api/slots?courtId=&date=` | 200, the 14 slots in time order: `[{ "courtId", "date", "start", "end", "booked", "bookingId" }]` | 400 if the date is not a valid `YYYY-MM-DD` or `courtId` is missing; 404 if the court does not exist |
| `POST /api/bookings` body `{ "courtId", "date", "start", "name" }` | 201 `{ "id", "courtId", "date", "start", "end", "name" }` | 400 invalid input; 404 court does not exist; 409 slot already booked |
| `GET /api/bookings` | 200 list of all bookings | |
| `GET /api/bookings/:id` | 200 one booking | 404 if not found |
| `DELETE /api/bookings/:id` | 204 | 404 if not found |

Example: book the 18:00 slot on court 1.

```sh
curl -X POST http://localhost:3000/api/bookings \
  -H "Content-Type: application/json" \
  -d '{"courtId": 1, "date": "2026-12-24", "start": "18:00", "name": "Alex"}'
```

## Booking page

`GET /` serves `public/index.html`. On the page you choose a court and a date (today by default), type your name, and see the 14 slots for that court and day. Free slots have a **Book** button and booked slots have a **Cancel** button. The list updates without reloading the page, and errors such as a missing name are shown on the page.