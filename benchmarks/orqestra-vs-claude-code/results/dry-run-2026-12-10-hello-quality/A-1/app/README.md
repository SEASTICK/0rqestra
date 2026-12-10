# Hello API

A tiny Express 5 app written in TypeScript and run directly by Node 24.

## Run

```sh
npm install
npm start
```

Then open http://localhost:3000 (set `PORT` to use another port).

## Other scripts

- `npm test` runs the unit tests (`node --test`).
- `npm run typecheck` runs `tsc --noEmit`.

## API

- `GET /api/hello` → `200 { "message": "hello" }`
- `GET /api/hello?name=Ada` → `200 { "message": "hello Ada" }`
- A name longer than 50 characters → `400 { "error": "..." }`
