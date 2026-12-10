# Padel court booking

Use the booking page to choose a court and date, view available slots, and make or cancel a booking. Bookings are stored in SQLite and survive server restarts.

## Install and start

With Node.js 24 or later, run these commands from the project directory.

```sh
npm install
npm start
```

Open [the booking page](http://localhost:3000) in your browser. Node.js runs the TypeScript source directly.

## Configuration

Set these environment variables before starting the server to override the defaults.

- `PORT` sets the HTTP port. It defaults to `3000`.
- `DB_PATH` sets the SQLite database file. It defaults to `./data/padel.db`, relative to the project directory when started as shown above. The app creates the containing directory if needed.

## Tests and type checking

Run `npm test` to check the booking rules, including double booking, cancellation, and input validation. Run `npm run typecheck` to check the application and test types.