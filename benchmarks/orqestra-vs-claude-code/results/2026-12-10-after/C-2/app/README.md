# Padel court booking

A small web app for booking padel courts. Each court has fourteen one-hour slots per day, from 08:00 to 22:00. Visitors pick a court and a date, enter their name and book or cancel a slot on a single page. Bookings are stored in SQLite and survive a server restart.

## Stack

- Node.js 24. The TypeScript source is run directly by Node using its built-in type stripping (`node src/server.ts`), so there is no build step.
- Express 5 for the HTTP server and JSON API.
- SQLite through Node's built-in `node:sqlite` module (`DatabaseSync`). No native npm modules are needed.
- Frontend in plain HTML, CSS and browser JavaScript, served from `public/` by the same server.
- Tests with Node's built-in test runner (`node --test`).

## Requirements

Node.js 24 or later and npm. Check your version with:

```sh
node --version
```

## Install

From the project folder, install the dependencies:

```sh
npm install
```

## Run

Start the server:

```sh
npm start
```

Then open http://localhost:3000 in a browser. The page lets you choose a court and a date, type your name, and book or cancel slots. The JSON API is available under `/api` on the same port.

On the first start, when the database has no courts, three courts are created: "Court 1", "Court 2" and "Court 3".

## Configuration

The server is configured with environment variables.

Tabell 1. Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | Port the HTTP server listens on |
| `DB_PATH` | `./data/padel.db` | Path to the SQLite database file; the folder is created if it is missing |

Example on macOS or Linux:

```sh
PORT=8080 DB_PATH=./data/test.db npm start
```

Example in Windows PowerShell:

```powershell
$env:PORT = "8080"; $env:DB_PATH = "./data/test.db"; npm start
```

## API overview

Tabell 2. REST endpoints

| Method and path | Purpose |
|---|---|
| `GET /api/courts` | List all courts |
| `POST /api/courts` | Create a court with body `{ "name": string }` |
| `GET /api/slots?courtId=&date=` | The 14 slots for a court and date, with booking status |
| `POST /api/bookings` | Book a slot with body `{ "courtId", "date", "start", "name" }` |
| `GET /api/bookings` | List all bookings |
| `GET /api/bookings/:id` | Get one booking |
| `DELETE /api/bookings/:id` | Cancel a booking and free the slot |

Errors are returned as JSON `{ "error": string }` with status 400 for invalid input, 404 when a court or booking does not exist, and 409 when a slot is already booked. Double booking is prevented by a unique constraint in the database, so it holds even when two requests arrive at the same time.

## Test

Run the unit tests:

```sh
npm test
```

Run the TypeScript type check:

```sh
npm run typecheck
```

Both commands should finish without errors.