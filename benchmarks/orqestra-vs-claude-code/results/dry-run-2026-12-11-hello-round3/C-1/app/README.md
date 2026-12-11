# Hello API

Hello API is a tiny Express 5 web app. It answers greetings over a JSON API and serves a small page where you can greet someone by name. Node.js 24 runs the TypeScript directly with its built-in type stripping, so there is no build step.

## Requirements

You need Node.js 24 or newer.

## Getting started

1. Install the dependencies:

   ```sh
   npm install
   ```

2. Start the server:

   ```sh
   npm start
   ```

3. Open http://localhost:3000 in your browser, type a name and click the button.

The server listens on the port in the `PORT` environment variable. If `PORT` is not set, it uses 3000.

## API

- `GET /api/hello` answers 200 with `{ "message": "hello" }`.
- `GET /api/hello?name=Ada` answers 200 with `{ "message": "hello Ada" }`.
- A name longer than 50 characters answers 400 with `{ "error": "..." }`.

## Other scripts

- `npm test` runs the unit tests in `test/` with Node's built-in test runner.
- `npm run typecheck` checks the TypeScript with `tsc --noEmit`.

## Project layout

- `src/app.ts` builds the Express app: the API routes and the static files in `public/`.
- `src/server.ts` starts the app on the configured port.
- `public/` holds the greeting page (plain HTML and browser JavaScript).
- `test/` holds the unit tests.