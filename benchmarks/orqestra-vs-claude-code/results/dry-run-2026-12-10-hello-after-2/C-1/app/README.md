# Hello API

A tiny Express 5 and TypeScript app with a greeting endpoint and a static frontend. Node.js 24 runs the TypeScript directly, so there is no build step.

## Getting started

First install the dependencies:

```
npm install
```

Then start the server:

```
npm start
```

The server listens on the port given by the `PORT` environment variable, or on port 3000 by default. Open http://localhost:3000 in a browser, type a name and click the button to see the greeting.

## API

- `GET /api/hello` answers `{ "message": "hello" }`.
- `GET /api/hello?name=Ada` answers `{ "message": "hello Ada" }`.
- A name longer than 50 characters answers status 400 with `{ "error": "..." }`.

## Other scripts

- `npm test` runs the unit tests with Node's built-in test runner.
- `npm run typecheck` checks the types with `tsc --noEmit`.