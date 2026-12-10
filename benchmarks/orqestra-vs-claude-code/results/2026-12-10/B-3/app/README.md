# Padel court booking

This is a small web app for booking padel courts. Each court has 14 bookable one-hour slots every day, from 08:00 to 22:00. A person picks a court and a date, types their name and books a free slot. They can also cancel a booked slot. The list updates without a page reload.

A database unique constraint on court, date and slot start makes sure a slot is never booked twice, even when two requests arrive at the same time. Bookings are stored in SQLite and survive a server restart.

The app uses Node.js 24. Node runs the TypeScript directly with its built-in type stripping, so there is no build step. The server is Express 5, the database is Node's built-in `node:sqlite` module, and the page is plain HTML, CSS and JavaScript served from `public/`.

## Requirements

- Node.js 24 or newer
- npm

## Install

```
npm install
```

## Run

```
npm start
```

Then open http://localhost:3000 in a browser.

When the server first starts and the database has no courts, it creates three: "Court 1", "Court 2" and "Court 3".

### Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | Port the HTTP server listens on |
| `DB_PATH` | `./data/padel.db` | Path to the SQLite database file. The folder is created if it is missing. |

For example, on macOS or Linux:

```
PORT=8080 DB_PATH=./data/test.db npm start
```

In PowerShell on Windows:

```
$env:PORT=8080; $env:DB_PATH="./data/test.db"; npm start
```

## Tests and type checking

Run the unit tests with Node's built-in test runner:

```
npm test
```

The tests cover the booking rules: double booking, cancellation and input validation.

Check the TypeScript types:

```
npm run typecheck
```

This runs `tsc --noEmit` and should report no errors.

## REST API

All requests and responses use JSON. Every error response has the form `{ "error": string }`. For invalid requests, input is checked first (400), then whether the court exists (404), then whether the slot is free (409).

Table 1. REST endpoints

| Method and path | Success | Errors |
|---|---|---|
| `GET /api/courts` | 200, list of courts `[{ "id", "name" }]` | |
| `POST /api/courts` with body `{ "name" }` | 201, the new court `{ "id", "name" }` | 400 if the name is missing, empty or over 50 characters |
| `GET /api/slots?courtId=&date=` | 200, the 14 slots in time order `[{ "courtId", "date", "start", "end", "booked", "bookingId" }]` | 400 if the date is not a valid `YYYY-MM-DD` or courtId is missing; 404 if the court does not exist |
| `POST /api/bookings` with body `{ "courtId", "date", "start", "name" }` | 201, the new booking `{ "id", "courtId", "date", "start", "end", "name" }` | 400 for invalid input; 404 if the court does not exist; 409 if the slot is already booked |
| `GET /api/bookings` | 200, list of all bookings | |
| `GET /api/bookings/:id` | 200, one booking | 404 |
| `DELETE /api/bookings/:id` | 204, the booking is deleted and the slot is free again | 404 |

A booking is invalid if the name is missing or empty, if it is over 50 characters, if the date is not a real `YYYY-MM-DD` calendar date, or if the start is not one of the 14 slot starts (`08:00` to `21:00`). Names are stored trimmed.

## File layout

```
package.json        npm scripts and dependencies
tsconfig.json       TypeScript settings for type checking (no emit)
src/server.ts       Entry point: opens the database, seeds courts and starts the server
src/app.ts          Express app with the REST API and static file serving
src/db.ts           SQLite access through node:sqlite: schema, courts, slots and bookings
src/validation.ts   Slot times and input validation rules
public/             The booking page: index.html, styles and browser script
test/               Unit and API tests (*.test.ts) run by node --test
```