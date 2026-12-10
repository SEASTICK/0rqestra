# Padel court booking app

Build a small web app for booking padel courts. Put every file in this folder.

## Stack (fixed)
- Node.js 24, TypeScript run directly by Node (`node src/server.ts`, Node's built-in type stripping; no build step).
- Express 5 for the HTTP server.
- SQLite through Node's built-in `node:sqlite` module (`DatabaseSync`). No native npm modules.
- Frontend: plain HTML, CSS and browser JavaScript served by the same server from `public/`. No framework, no bundler.
- Tests: Node's built-in test runner (`node --test`).

## package.json scripts (required)
- `npm start` starts the server.
- `npm test` runs your unit tests.
- `npm run typecheck` runs `tsc --noEmit` with no errors (add `typescript` and `@types/express` as devDependencies).

## Configuration
- Port from the `PORT` environment variable, default 3000.
- Database file from the `DB_PATH` environment variable, default `./data/padel.db` (create the folder if missing).
- On start, if there are no courts, create three: "Court 1", "Court 2", "Court 3".

## Data rules
- Each court has bookable one-hour slots every day from 08:00 to 22:00: starts 08:00, 09:00, ... 21:00 (14 slots).
- A booking is for one court, one date (`YYYY-MM-DD`) and one slot start (`HH:00`), with the booker's name.
- A slot can never be booked twice, even when two requests arrive at the same time. Enforce it in the database (unique constraint), not only in code.
- Cancelling a booking deletes it and frees the slot.
- Bookings survive a server restart.

## REST API (JSON in and out)
| Method and path | Success | Errors |
|---|---|---|
| `GET /api/courts` | 200 `[{ "id": number, "name": string }]` | |
| `POST /api/courts` body `{ "name": string }` | 201 `{ "id", "name" }` | 400 if name is missing, empty or over 50 characters |
| `GET /api/slots?courtId=&date=` | 200, the 14 slots in time order: `[{ "courtId", "date", "start": "08:00", "end": "09:00", "booked": boolean, "bookingId": number or null }]` | 400 if date is not a valid `YYYY-MM-DD` or courtId is missing; 404 if the court does not exist |
| `POST /api/bookings` body `{ "courtId": number, "date": string, "start": string, "name": string }` | 201 `{ "id", "courtId", "date", "start", "end", "name" }` | 400 invalid input (missing or empty name, name over 50 characters, invalid date, start not one of the 14 slot starts); 404 court does not exist; 409 slot already booked |
| `GET /api/bookings` | 200 list of all bookings (same shape as above) | |
| `GET /api/bookings/:id` | 200 one booking | 404 |
| `DELETE /api/bookings/:id` | 204 | 404 |

Errors answer with JSON `{ "error": string }` and the status above.

## Frontend (`GET /` serves `public/index.html`)
One page where a person can:
- choose a court in a `<select id="court">` (one option per court, value = court id),
- choose a date in `<input type="date" id="date">` (default today),
- type their name in `<input id="name">`,
- see the 14 slots for that court and date in an element with `id="slots"`; each slot is an element with the attribute `data-slot="HH:00"`,
- book a free slot with a `<button class="book">` inside that slot's element,
- cancel a booked slot with a `<button class="cancel">` inside that slot's element.
After booking or cancelling, the list updates without reloading the page. Show errors (for example a missing name) on the page.

## Also required
- Unit tests of your own for the booking rules (double booking, cancellation, validation).
- `README.md` that says how to install and run the app (`npm install`, then `npm start`) and how to run the tests.

## Done means
`npm install && npm start` serves the API and page above on `PORT`, `npm test` and `npm run typecheck` pass, and the README explains how to run it.
