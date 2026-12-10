# Padel court booking

A small web app for booking padel courts. It provides a JSON REST API and a single booking page where you pick a court and a date, see the 14 one-hour slots from 08:00 to 22:00, and book or cancel a slot. Bookings are stored in SQLite and survive a server restart. A slot can never be booked twice; this is enforced by a unique constraint in the database.

The app runs TypeScript directly with Node's built-in type stripping, so there is no build step. It uses Express 5, Node's built-in `node:sqlite` module and a plain HTML, CSS and JavaScript frontend.

## Requirements

- Node.js 24 or later (needed for type stripping and `node:sqlite`)
- npm

## Install and run

```sh
npm install
npm start
```

Then open http://localhost:3000 in your browser.

## Configuration

The server reads two environment variables:

- `PORT`: the port the server listens on. Default `3000`.
- `DB_PATH`: path to the SQLite database file. Default `./data/padel.db`. The folder is created automatically if it does not exist.

On the first start, when the database has no courts, three courts are created: "Court 1", "Court 2" and "Court 3".

Example with custom settings (macOS or Linux):

```sh
PORT=8080 DB_PATH=./data/test.db npm start
```

On Windows PowerShell:

```powershell
$env:PORT = "8080"; $env:DB_PATH = "./data/test.db"; npm start
```

## REST API

All requests and responses use JSON. Errors are answered with `{ "error": string }` and the status code listed below. Slots are one hour long and start at 08:00, 09:00 and so on up to 21:00. Dates use the format `YYYY-MM-DD` and slot starts use `HH:00`.

Table 1. API routes, success responses and error responses.

| Method and path | Success | Errors |
|---|---|---|
| `GET /api/courts` | 200, list of courts `[{ "id", "name" }]` | |
| `POST /api/courts` with body `{ "name" }` | 201, the new court `{ "id", "name" }` | 400 if the name is missing, empty or over 50 characters |
| `GET /api/slots?courtId=&date=` | 200, the 14 slots in time order `[{ "courtId", "date", "start", "end", "booked", "bookingId" }]` | 400 if the date is not a valid `YYYY-MM-DD` or `courtId` is missing; 404 if the court does not exist |
| `POST /api/bookings` with body `{ "courtId", "date", "start", "name" }` | 201, the booking `{ "id", "courtId", "date", "start", "end", "name" }` | 400 for invalid input (missing, empty or too long name, invalid date, start not one of the 14 slot starts); 404 if the court does not exist; 409 if the slot is already booked |
| `GET /api/bookings` | 200, list of all bookings | |
| `GET /api/bookings/:id` | 200, one booking | 404 if not found |
| `DELETE /api/bookings/:id` | 204, the booking is deleted and the slot is free again | 404 if not found |

`GET /` serves the booking page from `public/index.html`.

## Tests and typecheck

Run the unit and API tests with Node's built-in test runner:

```sh
npm test
```

Check the TypeScript types with the compiler (no files are emitted):

```sh
npm run typecheck
```

## Project layout

- `src/rules.ts`: booking rules and input validation (slot times, date format, names)
- `src/db.ts`: SQLite database setup, schema, court seeding and queries
- `src/app.ts`: the Express app with all API routes and static file serving
- `src/server.ts`: entry point that reads `PORT` and `DB_PATH` and starts the server
- `public/index.html`: the booking page
- `public/app.js`: browser code that loads courts and slots and books or cancels
- `public/style.css`: styles for the booking page
- `test/rules.test.ts`: unit tests for the booking rules
- `test/api.test.ts`: tests of the REST API, including double booking and cancellation