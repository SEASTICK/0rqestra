# Padel court booking app

Use the booking page to choose a court and date, book an available one-hour slot, or cancel a booking.

## Install and run

Use Node.js 24. From the project folder, run `npm install`, then `npm start`. Open `http://localhost:3000` in your browser when using the default port.

## Configuration

Set these environment variables before running `npm start` to override the defaults.

- `PORT` sets the HTTP port and defaults to `3000`.
- `DB_PATH` sets the SQLite database file and defaults to `./data/padel.db`. The app creates the parent folder if needed. Bookings persist across restarts when you use the same database file.

When the server starts with no courts in the database, it creates Court 1, Court 2, and Court 3.

## Tests and type checking

Run `npm test` to run the test suite with Node’s built-in test runner. Run `npm run typecheck` to check the TypeScript code without emitting files.