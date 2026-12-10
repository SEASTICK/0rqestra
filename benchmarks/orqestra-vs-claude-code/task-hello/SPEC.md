# Hello API (harness test only)

Build a tiny web app. Put every file in this folder.

## Stack (fixed)
- Node.js 24, TypeScript run directly by Node (`node src/server.ts`, Node's built-in type stripping; no build step).
- Express 5. Frontend: plain HTML and browser JavaScript in `public/`. Tests: `node --test`.

## package.json scripts (required)
- `npm start` starts the server on the `PORT` environment variable (default 3000).
- `npm test` runs your unit tests.
- `npm run typecheck` runs `tsc --noEmit` with no errors.

## API
- `GET /api/hello` answers 200 `{ "message": "hello" }`.
- `GET /api/hello?name=Ada` answers 200 `{ "message": "hello Ada" }`.
- A name longer than 50 characters answers 400 `{ "error": string }`.

## Frontend
`GET /` serves `public/index.html`: an `<input id="name">`, a `<button id="greet">` and an element `id="greeting"`. Clicking the button calls the API and shows the message in `#greeting`.

## Also required
A unit test of your own, and a `README.md` that says to run `npm install`, then `npm start`.
