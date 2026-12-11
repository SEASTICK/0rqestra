# Padel court booking

Use the booking page to choose a court and date, reserve an available slot, or cancel a booking. Bookings are stored in SQLite and survive server restarts.

## Install and run

Install Node.js 24, then run these commands from the project directory:

```sh
npm install
npm start
```

Open [the booking page](http://localhost:3000) in your browser. Node runs the TypeScript source directly with no build step.

## Configuration

Set these environment variables before running `npm start` to override the defaults.

- `PORT` sets the HTTP port. The default is `3000`.
- `DB_PATH` sets the SQLite database file. The default is `./data/padel.db`, relative to the working directory. The server creates the parent directory if it is missing.

If the database has no courts at startup, the server adds Court 1, Court 2, and Court 3.

## Tests and type checking

Run `npm test` to check the booking rules, including double booking, cancellation, and input validation. Run `npm run typecheck` to check the TypeScript source and tests.