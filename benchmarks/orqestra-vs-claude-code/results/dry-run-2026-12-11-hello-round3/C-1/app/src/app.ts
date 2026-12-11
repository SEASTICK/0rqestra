import path from 'node:path';
import express from 'express';
import type { Express, NextFunction, Request, Response } from 'express';

/** Maximum number of characters (Unicode code points) allowed in a name. */
export const MAX_NAME_LENGTH = 50;

/** Letters (any script), combining marks, spaces, hyphens and apostrophes. */
const NAME_PATTERN = /^[\p{L}\p{M}' -]+$/u;

export type NameCheck =
  | { ok: true; name: string }
  | { ok: false; error: string };

/**
 * Validates an optional name from the query string.
 * A missing or blank name is valid and gives an empty string.
 * Error messages never contain the input.
 */
export function validateName(raw: unknown): NameCheck {
  if (raw === undefined) {
    return { ok: true, name: '' };
  }
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Name must be a single text value.' };
  }
  const name = raw.trim();
  if (name.length === 0) {
    return { ok: true, name: '' };
  }
  if ([...name].length > MAX_NAME_LENGTH) {
    return {
      ok: false,
      error: `Name must be at most ${MAX_NAME_LENGTH} characters.`,
    };
  }
  if (!NAME_PATTERN.test(name)) {
    return {
      ok: false,
      error: 'Name may only contain letters, spaces, hyphens and apostrophes.',
    };
  }
  return { ok: true, name };
}

/** "hello" without a name, "hello <name>" with one. */
export function greeting(name: string): string {
  return name === '' ? 'hello' : `hello ${name}`;
}

const publicDir = path.join(import.meta.dirname, '..', 'public');

export function createApp(): Express {
  const app = express();
  app.disable('x-powered-by');

  // Serves public/index.html at GET /.
  app.use(express.static(publicDir));

  // GET /api/hello            -> 200 { message: "hello" }
  // GET /api/hello?name=Ada   -> 200 { message: "hello Ada" }
  // invalid or too-long name  -> 400 { error: "..." }
  app.get('/api/hello', (req: Request, res: Response) => {
    const check = validateName(req.query.name);
    if (!check.ok) {
      res.status(400).json({ error: check.error });
      return;
    }
    res.json({ message: greeting(check.name) });
  });

  // Unknown routes: JSON 404.
  app.use((_req: Request, res: Response) => {
    res.status(404).json({ error: 'Not found.' });
  });

  // Error handler: never sends stack traces or input back to the client.
  app.use(
    (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
      const status =
        typeof err === 'object' &&
        err !== null &&
        'status' in err &&
        typeof err.status === 'number' &&
        err.status >= 400 &&
        err.status < 500
          ? err.status
          : 500;
      if (status === 500) {
        console.error(err);
      }
      res
        .status(status)
        .json({ error: status === 500 ? 'Internal server error.' : 'Bad request.' });
    },
  );

  return app;
}