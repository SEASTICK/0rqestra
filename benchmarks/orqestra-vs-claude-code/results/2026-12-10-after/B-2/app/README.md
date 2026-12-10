# Padel court booking

Use the booking page to choose a court and date, reserve an available slot, or cancel an existing booking.

## Install and run

Install Node.js 24 and run these commands from the project directory.

```sh
npm install
npm start
```

Open [the booking page](http://localhost:3000/) in your browser. Node runs the TypeScript source directly with no build step.

## Configuration

Set these environment variables before running `npm start` to override the defaults.

- `PORT` sets the HTTP port. The default is `3000`.
- `DB_PATH` sets the SQLite database file. The default is `./data/padel.db`, relative to the working directory. The server creates the parent directory if needed. Keep the database file between restarts to retain bookings.

## Tests and type checking

Run the unit tests and the TypeScript checker from the project directory.

```sh
npm test
npm run typecheck
```