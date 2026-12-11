# Padel court booking app

Book and cancel padel court reservations from a single web page. Bookings are stored in SQLite and survive server restarts.

## Stack

- Node.js 24 runs TypeScript directly with built-in type stripping, so there is no build step.
- Express 5 serves the JSON REST API and the plain HTML, CSS, and browser JavaScript in `public/`.
- Node’s built-in `node:sqlite` module provides SQLite through `DatabaseSync`.
- Node’s built-in test runner executes the unit tests.

## Install and run

From the project directory, run `npm install`, then run `npm start`. Open `http://localhost:3000` with the default configuration.

## Configuration

Set these environment variables before starting the server to override the defaults.

- `PORT` sets the HTTP port. It defaults to `3000`.
- `DB_PATH` sets the SQLite database file. It defaults to `./data/padel.db`. The app creates the containing directory if it is missing.

When the database has no courts at startup, the app creates Court 1, Court 2, and Court 3.

## Tests and type checking

- Run `npm test` to execute the booking-rule unit tests in `test/`.
- Run `npm run typecheck` to check the application and test TypeScript without emitting files.