# Padel court booking

A small web app for booking padel courts: Express 5 + SQLite (`node:sqlite`) on Node.js 24,
TypeScript run directly by Node (no build step), and a plain HTML/CSS/JS frontend.

## Requirements

- Node.js 24 or newer

## Install and run

```sh
npm install
npm start
```

Then open <http://localhost:3000>.

Configuration through environment variables:

| Variable  | Default            | Meaning                                  |
|-----------|--------------------|------------------------------------------|
| `PORT`    | `3000`             | HTTP port                                |
| `DB_PATH` | `./data/padel.db`  | SQLite database file (folder is created) |

On first start, three courts are created: "Court 1", "Court 2", "Court 3".

## Tests and type checking

```sh
npm test            # unit + HTTP tests (node --test)
npm run typecheck   # tsc --noEmit
```

## API

| Method and path | Description |
|---|---|
| `GET /api/courts` | List courts |
| `POST /api/courts` `{ name }` | Create a court |
| `GET /api/slots?courtId=&date=YYYY-MM-DD` | The 14 one-hour slots (08:00–22:00) with booking state |
| `POST /api/bookings` `{ courtId, date, start, name }` | Book a slot (409 if already booked) |
| `GET /api/bookings` | List all bookings |
| `GET /api/bookings/:id` | Get one booking |
| `DELETE /api/bookings/:id` | Cancel a booking |

Errors are returned as `{ "error": "..." }`. Double booking is prevented by a
`UNIQUE (court_id, date, start)` constraint in the database.

## Project layout

- `src/server.ts` – entry point (reads `PORT` / `DB_PATH`, seeds courts)
- `src/app.ts` – Express routes
- `src/store.ts` – SQLite storage and booking rules
- `public/` – frontend
- `test/` – tests
