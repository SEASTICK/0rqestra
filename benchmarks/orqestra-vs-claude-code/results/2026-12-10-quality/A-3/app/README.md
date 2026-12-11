# Padel court booking

A small web app for booking padel courts in one-hour slots (08:00–22:00).
Node.js 24 + TypeScript (run directly via Node's type stripping), Express 5 and SQLite via `node:sqlite`.

## Install and run

Requires Node.js 24 or newer.

```sh
npm install
npm start
```

Then open http://localhost:3000.

Configuration (environment variables):

- `PORT` – HTTP port (default `3000`)
- `DB_PATH` – SQLite database file (default `./data/padel.db`; the folder is created if missing)

On first start three courts are created: "Court 1", "Court 2", "Court 3".

## Tests and type checking

```sh
npm test            # unit + API tests (node --test)
npm run typecheck   # tsc --noEmit
```

## API

| Method and path | Description |
|---|---|
| `GET /api/courts` | List courts |
| `POST /api/courts` `{ name }` | Create a court |
| `GET /api/slots?courtId=&date=YYYY-MM-DD` | The 14 slots for a court and date |
| `POST /api/bookings` `{ courtId, date, start, name }` | Book a slot (409 if already booked) |
| `GET /api/bookings` | List bookings |
| `GET /api/bookings/:id` | Get a booking |
| `DELETE /api/bookings/:id` | Cancel a booking |

Errors are returned as `{ "error": string }`. Double booking is prevented by a
`UNIQUE (court_id, date, start)` constraint in the database.

## Layout

- `src/server.ts` – entry point (config, startup)
- `src/app.ts` – Express routes and error handling
- `src/db.ts` – SQLite schema, booking rules and validation
- `public/` – the frontend (HTML, CSS, JS)
- `test/` – tests
