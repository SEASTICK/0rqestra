# Padel court booking

A small web app for booking padel courts: Node.js 24 (TypeScript run directly via Node's type stripping), Express 5, and SQLite through the built-in `node:sqlite` module. The frontend is plain HTML/CSS/JS in `public/`.

## Requirements

- Node.js 24 or newer

## Install and run

```sh
npm install
npm start
```

Then open http://localhost:3000.

Configuration via environment variables:

| Variable  | Default            | Meaning                                   |
|-----------|--------------------|-------------------------------------------|
| `PORT`    | `3000`             | HTTP port                                 |
| `DB_PATH` | `./data/padel.db`  | SQLite database file (folder is created)  |

On first start, three courts ("Court 1", "Court 2", "Court 3") are created.

## Tests and type checking

```sh
npm test            # unit + API tests (node --test)
npm run typecheck   # tsc --noEmit
```

## Rules

- Each court has 14 one-hour slots per day, starting 08:00, 09:00, ... 21:00.
- A slot can only be booked once: a `UNIQUE (court_id, date, start)` constraint in SQLite enforces this, so simultaneous requests cannot double book (the loser gets `409`).
- Cancelling deletes the booking and frees the slot.

## API

| Method and path | Success | Errors |
|---|---|---|
| `GET /api/courts` | 200 list of `{ id, name }` | |
| `POST /api/courts` `{ name }` | 201 `{ id, name }` | 400 |
| `GET /api/slots?courtId=&date=` | 200 the 14 slots `{ courtId, date, start, end, booked, bookingId }` | 400, 404 |
| `POST /api/bookings` `{ courtId, date, start, name }` | 201 `{ id, courtId, date, start, end, name }` | 400, 404, 409 |
| `GET /api/bookings` | 200 all bookings | |
| `GET /api/bookings/:id` | 200 one booking | 404 |
| `DELETE /api/bookings/:id` | 204 | 404 |

Errors are returned as `{ "error": "message" }`.

## Layout

- `src/server.ts` – entry point (reads `PORT` / `DB_PATH`)
- `src/app.ts` – Express routes
- `src/store.ts` – SQLite schema, validation and booking rules
- `public/` – the booking page
- `test/` – tests
