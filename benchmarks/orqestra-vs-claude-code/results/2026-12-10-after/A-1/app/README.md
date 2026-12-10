# Padel court booking

A small web app for booking padel courts. Node.js 24 runs the TypeScript directly with its built-in type stripping, Express 5 serves the API and the page, and the data lives in SQLite through `node:sqlite`.

## Requirements

- Node.js 24 or newer

## Install and run

```sh
npm install
npm start
```

Then open http://localhost:3000.

Configuration (environment variables):

| Variable  | Default            | Meaning                                       |
|-----------|--------------------|-----------------------------------------------|
| `PORT`    | `3000`             | HTTP port                                     |
| `DB_PATH` | `./data/padel.db`  | SQLite database file (folder created if missing) |

On first start, three courts are created: "Court 1", "Court 2", "Court 3".

## Tests and type checking

```sh
npm test            # unit + HTTP tests (node --test)
npm run typecheck   # tsc --noEmit
```

## Rules

- Each court has 14 one-hour slots per day, starting 08:00 through 21:00.
- A slot (court + date + start) can be booked only once; this is enforced by a `UNIQUE` constraint in the database, and a duplicate gets `409`.
- Cancelling a booking deletes it and frees the slot.

## API

| Method and path | Success | Errors |
|---|---|---|
| `GET /api/courts` | 200 list of courts | |
| `POST /api/courts` `{ name }` | 201 court | 400 |
| `GET /api/slots?courtId=&date=` | 200 the 14 slots | 400, 404 |
| `POST /api/bookings` `{ courtId, date, start, name }` | 201 booking | 400, 404, 409 |
| `GET /api/bookings` | 200 all bookings | |
| `GET /api/bookings/:id` | 200 booking | 404 |
| `DELETE /api/bookings/:id` | 204 | 404 |

Errors are JSON: `{ "error": "message" }`.

## Layout

- `src/server.ts` – entry point (config, DB, listen)
- `src/app.ts` – Express app and routes
- `src/booking-service.ts` – booking rules and validation
- `src/db.ts` – schema and seeding
- `public/` – the frontend (HTML, CSS, JS)
- `test/` – tests
