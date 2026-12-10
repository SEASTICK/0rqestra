# Hello API

A tiny Hello API web app built with Express 5 on Node 24, using TypeScript that runs directly through Node's built-in type stripping.

## Requirements

- Node.js 24 or newer

## Setup

1. Install the dependencies:

   ```sh
   npm install
   ```

2. Start the server:

   ```sh
   npm start
   ```

   The app opens on http://localhost:3000. Set the `PORT` environment variable to use a different port, for example `PORT=8080 npm start`. The server listens on host 0.0.0.0.

## Tests and type checking

Run the unit tests with Node's built-in test runner:

```sh
npm test
```

Check the TypeScript types without emitting any files:

```sh
npm run typecheck
```

There is no build step. Node runs the `.ts` files in `src/` and `test/` directly.

## API endpoints

- `GET /` serves the HTML page from `public/`.
- `GET /api/hello` returns a JSON greeting.

## Project layout

- `src/` contains the Express app and server.
- `test/` contains the unit tests, named `*.test.ts`.
- `public/` contains the plain HTML and JavaScript page.