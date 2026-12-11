# Padel court booking

A small web app for booking padel courts. Each court has fourteen one-hour slots per day, from 08:00 to 22:00. The app has a JSON REST API and a single booking page. Both are served by the same Express 5 server. Bookings are stored in SQLite through Node's built-in `node:sqlite` module. A unique constraint in the database prevents a slot from being booked twice.

## Requirements

- Node.js 24 or later. Node runs the TypeScript sources directly through its built-in type stripping, so there is no build step.
- npm, which comes with Node.js.

The app needs no native npm modules.

## Install

From the project folder, run:

```bash
npm install
```

## Run

Start the server with:

```bash
npm start
```

Then open http://localhost:3000 in a browser. On the page you can:

- choose a court and a date,
- enter your name,
- book a free slot or cancel a booked one.

The slot list updates without reloading the page.

On the first start the server creates three courts: Court 1, Court 2 and Court 3. Bookings are saved in the database file, so they remain after a restart.

### Configuration

Two environment variables control the server.

Tabell 1. Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | Port the HTTP server listens on |
| `DB_PATH` | `./data/padel.db` | Path to the SQLite database file; the folder is created if it is missing |

Example on macOS or Linux:

```bash
PORT=8080 DB_PATH=./data/test.db npm start
```

Example in Windows PowerShell:

```powershell
$env:PORT = "8080"; $env:DB_PATH = "./data/test.db"; npm start
```

## API

All endpoints take and return JSON. Errors are returned as `{ "error": "message" }`.

Tabell 2. REST endpoints

| Method and path | Description |
|---|---|
| `GET /api/courts` | List all courts |
| `POST /api/courts` | Create a court; send `{ "name": "Court 4" }` |
| `GET /api/slots?courtId=1&date=2026-12-11` | The 14 slots for a court and date, each marked booked or free |
| `POST /api/bookings` | Book a slot; send `{ "courtId": 1, "date": "2026-12-11", "start": "18:00", "name": "Alex" }` |
| `GET /api/bookings` | List all bookings |
| `GET /api/bookings/:id` | Get one booking |
| `DELETE /api/bookings/:id` | Cancel a booking and free its slot |

A booking request returns 409 if the slot is already booked. It returns 404 if the court does not exist. It returns 400 for invalid input, which includes:

- a missing name, or a name longer than 50 characters,
- an invalid date,
- a start time that is not one of the 14 slot starts.

## Tests

Run the unit tests with Node's built-in test runner:

```bash
npm test
```

The tests cover the booking rules: double booking, cancellation and input validation.

Check the TypeScript types with:

```bash
npm run typecheck
```

This runs `tsc --noEmit` and reports type errors without writing any output files.

## Project layout

- `src/` – server and database code (TypeScript, run directly by Node)
- `public/` – the booking page (HTML, CSS and browser JavaScript)
- `test/` – unit tests (`*.test.ts`)
- `data/` – default location of the SQLite database, created on first start