# Hello API

A small Express 5 server written in TypeScript. It has a greeting endpoint and a web page that calls it.

## Requirements

Node.js 24. Node runs the TypeScript directly, so there is no build step.

## Getting started

1. Install the dependencies:

   ```
   npm install
   ```

2. Start the server:

   ```
   npm start
   ```

The server listens on the port in the `PORT` environment variable, or on port 3000 if `PORT` is not set. Open http://localhost:3000/ in a browser, type a name and click the button.

## API

- `GET /api/hello` answers 200 with `{ "message": "hello" }`.
- `GET /api/hello?name=Ada` answers 200 with `{ "message": "hello Ada" }`.
- A name longer than 50 characters answers 400 with `{ "error": "..." }`.

## Other scripts

- `npm test` runs the unit tests with `node --test`.
- `npm run typecheck` checks the types with `tsc --noEmit`.