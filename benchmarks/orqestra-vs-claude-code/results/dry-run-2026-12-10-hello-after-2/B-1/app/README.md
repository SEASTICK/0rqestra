# Hello API

A tiny Express 5 and TypeScript app with a greeting endpoint and a static frontend. Node runs the TypeScript directly through its built-in type stripping, so there is no build step.

## Requirements

Node.js 24 or later.

## Getting started

Install the dependencies:

```
npm install
```

Then start the server:

```
npm start
```

The server listens on the port in the `PORT` environment variable, or on port 3000 by default. Open http://localhost:3000/ in a browser, type a name and click Greet.

## API

- `GET /api/hello` answers 200 with `{ "message": "hello" }`.
- `GET /api/hello?name=Ada` answers 200 with `{ "message": "hello Ada" }`.
- A name longer than 50 characters answers 400 with `{ "error": "..." }`.

## Tests and type checking

Run the unit tests with Node's built-in test runner:

```
npm test
```

Check the types with the TypeScript compiler:

```
npm run typecheck
```