# Hello API

A tiny Express 5 app: `GET /api/hello?name=Ada` answers `{ "message": "hello Ada" }`, and `/` serves a page that calls it.

Requires Node.js 24 (TypeScript runs directly via Node's type stripping, no build step).

## Run

```sh
npm install
npm start
```

Then open http://localhost:3000 (set `PORT` to use another port).

## Other scripts

- `npm test` runs the unit tests (`node --test`).
- `npm run typecheck` runs `tsc --noEmit`.
