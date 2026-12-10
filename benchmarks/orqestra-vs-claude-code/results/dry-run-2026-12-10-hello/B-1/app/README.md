# Hello API

Hello API is a small web app built with Express 5 and TypeScript. It has one JSON endpoint, `GET /api/hello`, which returns a greeting. It also serves a plain HTML page that calls the endpoint.

There is no build step. Node.js 24 removes the TypeScript types when it loads each `.ts` file, then runs the code directly.

## Requirements

- Node.js 24 or later
- npm

## Getting started

1. Install the dependencies:

   ```sh
   npm install
   ```

2. Start the server:

   ```sh
   npm start
   ```

3. Open http://localhost:3000 in your browser.

The server listens on host `0.0.0.0` and port 3000. To use a different port, set the `PORT` environment variable:

```sh
PORT=8080 npm start
```

In Windows PowerShell:

```powershell
$env:PORT=8080; npm start
```

## Tests and type checking

Run the unit tests with the built-in Node.js test runner:

```sh
npm test
```

Check the types with the TypeScript compiler. It only checks and writes no output files:

```sh
npm run typecheck
```

## API

### GET /api/hello

This endpoint returns a greeting as JSON. If the optional `name` query parameter is missing, is a non-string value such as the array from `?name=a&name=b`, or contains only whitespace or is empty, the endpoint returns HTTP 200 with `{"message":"hello"}`. For other string values, the endpoint trims leading and trailing whitespace before checking the length. A trimmed name of exactly 50 characters is accepted.

A request without a name returns HTTP 200.

```sh
curl http://localhost:3000/api/hello
```

```json
{ "message": "hello" }
```

A request with `name=Ada` returns HTTP 200. Surrounding whitespace is trimmed, so `name=%20Ada%20` gives the same response.

```sh
curl "http://localhost:3000/api/hello?name=Ada"
```

```json
{ "message": "hello Ada" }
```

A name longer than 50 characters after trimming returns HTTP 400.

```sh
curl -i "http://localhost:3000/api/hello?name=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
```

```json
{ "error": "name must be at most 50 characters" }
```

### GET /

This route serves the frontend page from `public/index.html`.

## Project structure

| Path | Purpose |
| --- | --- |
| `src/greet.ts` | Greeting logic |
| `src/app.ts` | Express app and routes |
| `src/server.ts` | Starts the server on `PORT` and host `0.0.0.0` |
| `public/index.html` | Frontend page |
| `test/greet.test.ts` | Unit tests |