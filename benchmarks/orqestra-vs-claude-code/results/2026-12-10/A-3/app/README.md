# Padel court booking

A small web app for booking padel courts: Node.js 24 (TypeScript run directly via Node's type stripping), Express 5, SQLite via the built-in `node:sqlite`, and a plain HTML/CSS/JS frontend.

## Install and run

Requires Node.js 24 or newer.

```sh
npm install
npm start
```

Then open http://localhost:3000.

Configuration via environment variables:

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `DB_PATH` | `./data/padel.db` | SQLite database file (folder is created if missing) |

On first start three courts are created: "Court 1", "Court 2", "Court 3".

## Tests and type checking

```sh
npm test            # unit + API tests with node --test
npm run typecheck   # tsc --noEmit
```

## API

| Method and path | Description |
|---|---|
| `GET /api/courts` | list courts |
| `POST /api/courts` `{ name }` | create a court |
| `GET /api/slots?courtId=&date=YYYY-MM-DD` | the 14 one-hour slots (08:00–22:00) with booking state |
| `POST /api/bookings` `{ courtId, date, start, name }` | book a slot (409 if already booked) |
| `GET /api/bookings` | list all bookings |
| `GET /api/bookings/:id` | one booking |
| `DELETE /api/bookings/:id` | cancel a booking |

Errors are returned as `{ "error": string }`. Double bookings are prevented by a `UNIQUE (court_id, date, start)` constraint in the database.

## Project layout

- `src/server.ts` – entry point (reads `PORT`/`DB_PATH`, seeds courts, starts server)
- `src/app.ts` – Express routes and error handling
- `src/store.ts` – SQLite schema, validation and booking rules
- `public/` – frontend (`index.html`, `app.js`, `style.css`)
- `test/` – tests
