# Hello API

A tiny web app built with Express 5 on Node.js 24. The TypeScript server runs directly with Node's built-in type stripping, so there is no build step.

## Run

Install the dependencies:

```
npm install
```

Then start the server:

```
npm start
```

Open http://localhost:3000 in a browser. Set the `PORT` environment variable to use a different port.

## API

- `GET /api/hello` returns `{ "message": "hello" }`.
- `GET /api/hello?name=Ada` returns `{ "message": "hello Ada" }`.
- A name longer than 50 characters returns status 400 with `{ "error": "..." }`.

## Other scripts

- `npm test` runs the unit tests with `node --test`.
- `npm run typecheck` runs `tsc --noEmit`.