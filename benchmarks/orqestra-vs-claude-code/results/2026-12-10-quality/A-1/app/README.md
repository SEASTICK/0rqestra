# Padel court booking

A small web app for booking padel courts in one-hour slots (08:00–22:00).
Node.js 24 + TypeScript (run directly via Node's type stripping), Express 5 and SQLite via `node:sqlite`.

## Requirements

- Node.js 24 or newer

## Install and run

```sh
npm install
npm start
```

Then open <http://localhost:3000>.

Configuration through environment variables:

| Variable  | Default           | Meaning                                         |
|-----------|-------------------|-------------------------------------------------|
| `PORT`    | `3000`            | HTTP port                                       |
| `DB_PATH` | `./data/padel.db` | SQLite database file (folder created if missing) |

On first start three courts ("Court 1", "Court 2", "Court 3") are created.

## Tests and type checking

```sh
npm test            # unit + HTTP API tests (node --test)
npm run typecheck   # tsc --noEmit
```

## API

| Method and path | Description |
|---|---|
| `GET /api/courts` | List courts |
| `POST /api/courts` `{ name }` | Create a court |
| `GET /api/slots?courtId=&date=YYYY-MM-DD` | The 14 slots for a court and date |
| `POST /api/bookings` `{ courtId, date, start, name }` | Book a slot (409 if already booked) |
| `GET /api/bookings` | List all bookings |
| `GET /api/bookings/:id` | One booking |
| `DELETE /api/bookings/:id` | Cancel a booking |

Errors are returned as `{ "error": string }`. Double booking is prevented by a
`UNIQUE (court_id, date, start)` constraint in the database.

## Layout

- `src/server.ts` – entry point (config, seeding, listen)
- `src/app.ts` – Express routes and error handling
- `src/store.ts` – SQLite schema, validation and booking rules
- `public/` – the single-page frontend
- `test/` – tests
