# Hello API

A tiny Express 5 app run directly by Node 24 (TypeScript type stripping, no build step).

## Run

```sh
npm install
npm start
```

Then open http://localhost:3000 (set `PORT` to use another port).

## Other scripts

- `npm test` — run the unit tests (`node --test`)
- `npm run typecheck` — run `tsc --noEmit`

## API

- `GET /api/hello` → `200 { "message": "hello" }`
- `GET /api/hello?name=Ada` → `200 { "message": "hello Ada" }`
- name longer than 50 characters → `400 { "error": "..." }`
