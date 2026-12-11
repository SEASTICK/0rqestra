# Padel court booking

A small web app for booking padel courts in one-hour slots (08:00–22:00).
Node.js 24 runs the TypeScript directly (no build step), Express 5 serves the API and page,
and bookings are stored in SQLite via Node's built-in `node:sqlite`.

## Requirements

- Node.js 24 or newer

## Install and run

```sh
npm install
npm start
```

Then open <http://localhost:3000>.

Configuration (environment variables):

| Variable  | Default            | Meaning                                    |
|-----------|--------------------|--------------------------------------------|
| `PORT`    | `3000`             | HTTP port                                  |
| `DB_PATH` | `./data/padel.db`  | SQLite database file (folder is created)   |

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
| `POST /api/bookings` `{ courtId, date, start, name }` | Book a slot (409 if taken) |
| `GET /api/bookings` | List all bookings |
| `GET /api/bookings/:id` | Get one booking |
| `DELETE /api/bookings/:id` | Cancel a booking |

Errors are returned as `{ "error": "..." }`. Double booking is prevented by a
`UNIQUE (court_id, date, start)` constraint in the database.

## Layout

- `src/store.ts` – database schema, validation and booking rules
- `src/app.ts` – Express routes and error handling
- `src/server.ts` – entry point (reads `PORT` / `DB_PATH`, seeds courts)
- `public/` – frontend (HTML, CSS, JS)
- `test/` – tests
