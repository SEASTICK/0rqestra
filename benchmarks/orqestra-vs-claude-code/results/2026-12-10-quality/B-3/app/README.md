# Padel court booking

Choose a court and date to see available times, then book or cancel a slot from the same page.

## Install and run

Use Node.js 24. From the project folder, run `npm install` and then `npm start`. Open `http://localhost:3000` in your browser when using the default port. The same server serves the page and the REST API. Node runs the TypeScript source directly with no build step.

## Configuration

- `PORT` sets the HTTP port and defaults to `3000`.
- `DB_PATH` sets the SQLite database file and defaults to `./data/padel.db`. The app creates the parent directory if needed. Keep the same database file across restarts to retain bookings.

On startup, if the database contains no courts, the app creates Court 1, Court 2, and Court 3.

## Tests and type checking

Run `npm test` to check booking rules, including double booking, cancellation, and input validation. Run `npm run typecheck` to check the application and test sources.