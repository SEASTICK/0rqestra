# Padel court booking

This is a small web app for booking padel courts. Each court has 14 one-hour slots every day, starting at 08:00, 09:00 and so on up to 21:00, with the last slot ending at 22:00. You choose a court and a date, type your name, and book a free slot. You can also cancel a booking, which frees the slot again.

The server is written in TypeScript and Node runs it directly through its built-in type stripping, so there is no build step. It uses Express 5 for HTTP and Node's built-in `node:sqlite` module for storage. The frontend is plain HTML, CSS and JavaScript served from `public/`.

The database stores bookings, so they are still there after the server restarts. A unique constraint in the database makes sure a slot can never be booked twice, even when two requests arrive at the same time.

## Requirements

- Node.js 24 or newer. The app needs Node's type stripping and `node:sqlite`.
- npm, which comes with Node.

## Install and run

```sh
npm install
npm start
```

Then open http://localhost:3000 in your browser.

The first time the server starts with no courts in the database, it creates three courts: "Court 1", "Court 2" and "Court 3".

## Configuration

You configure the app with environment variables.

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | The port the HTTP server listens on |
| `DB_PATH` | `./data/padel.db` | The path to the SQLite database file. The server creates the folder if it is missing. |

For example, on macOS or Linux:

```sh
PORT=8080 DB_PATH=./data/other.db npm start
```

On Windows PowerShell:

```powershell
$env:PORT=8080; $env:DB_PATH="./data/other.db"; npm start
```

## Tests and typecheck

To run the unit tests with Node's built-in test runner:

```sh
npm test
```

To check the types with the TypeScript compiler, without emitting any files:

```sh
npm run typecheck
```

## API

Every endpoint takes and returns JSON. When a request fails, the response has the status listed below and a body of the form `{ "error": "message" }`.

| Method and path | Success | Errors |
|---|---|---|
| `GET /api/courts` | 200, a list of courts `[{ "id", "name" }]` | |
| `POST /api/courts` with body `{ "name" }` | 201, the new court | 400 if the name is missing, empty or longer than 50 characters |
| `GET /api/slots?courtId=&date=` | 200, the 14 slots in time order, each `{ "courtId", "date", "start", "end", "booked", "bookingId" }` | 400 if the date is not a valid `YYYY-MM-DD` or `courtId` is missing; 404 if the court does not exist |
| `POST /api/bookings` with body `{ "courtId", "date", "start", "name" }` | 201, the booking `{ "id", "courtId", "date", "start", "end", "name" }` | 400 if the input is invalid; 404 if the court does not exist; 409 if the slot is already booked |
| `GET /api/bookings` | 200, a list of all bookings | |
| `GET /api/bookings/:id` | 200, one booking | 404 if the booking does not exist |
| `DELETE /api/bookings/:id` | 204, the booking is deleted | 404 if the booking does not exist |

The page at `GET /` uses this API to show the slots and to book and cancel them.