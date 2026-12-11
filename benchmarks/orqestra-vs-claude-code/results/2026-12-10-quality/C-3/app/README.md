# Padel court booking

A small web app for booking padel courts. An Express 5 server provides a JSON API and serves a plain HTML booking page. Data is stored in SQLite through Node's built-in `node:sqlite` module.

## Requirements

- Node.js 24 or later. The server runs TypeScript directly with Node's built-in type stripping, so there is no build step.
- npm, which comes with Node.js.

No native npm modules are used.

## Install

```
npm install
```

## Start

```
npm start
```

This runs `node src/server.ts`. The booking page is then available at http://localhost:3000/ and the API under http://localhost:3000/api/.

On the first start, if the database has no courts, the server creates three: "Court 1", "Court 2" and "Court 3".

## Configuration

The server reads two environment variables.

Table 1. Environment variables and their defaults

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | Port the HTTP server listens on |
| `DB_PATH` | `./data/padel.db` | Path to the SQLite database file. The folder is created if it is missing. |

Example on macOS or Linux:

```
PORT=8080 DB_PATH=./data/test.db npm start
```

Example in Windows PowerShell:

```
$env:PORT = "8080"; $env:DB_PATH = "./data/test.db"; npm start
```

Bookings are stored in the database file, so they survive a server restart.

## Tests and type checking

Run the unit tests with Node's built-in test runner:

```
npm test
```

The tests cover the booking rules: double booking, cancellation and input validation.

Check the TypeScript types without emitting any files:

```
npm run typecheck
```

This runs `tsc --noEmit` and should finish with no errors.

## Booking page

`GET /` serves `public/index.html`. On the page you choose a court and a date (today by default), type your name and see the 14 one-hour slots from 08:00 to 22:00. A free slot has a Book button and a booked slot has a Cancel button. The list updates without reloading the page, and errors such as a missing name are shown on the page.

## API

All routes take and return JSON. Errors are returned as `{ "error": "message" }` with the matching status code.

Table 2. API routes

| Method and path | Success | Errors |
|---|---|---|
| `GET /api/courts` | 200, list of courts `{ id, name }` | |
| `POST /api/courts` with `{ name }` | 201, the new court | 400 if the name is missing, empty or over 50 characters |
| `GET /api/slots?courtId=&date=` | 200, the 14 slots for that court and date, each `{ courtId, date, start, end, booked, bookingId }` | 400 for a missing courtId or a date that is not a valid `YYYY-MM-DD`; 404 if the court does not exist |
| `POST /api/bookings` with `{ courtId, date, start, name }` | 201, the booking `{ id, courtId, date, start, end, name }` | 400 for invalid input; 404 if the court does not exist; 409 if the slot is already booked |
| `GET /api/bookings` | 200, list of all bookings | |
| `GET /api/bookings/:id` | 200, one booking | 404 |
| `DELETE /api/bookings/:id` | 204, the booking is deleted and the slot is free again | 404 |

Slot starts are `08:00`, `09:00` and so on up to `21:00`. A slot cannot be booked twice, even by simultaneous requests, because the database has a unique constraint on court, date and start time.