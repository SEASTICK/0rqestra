import express from 'express';
import type { Express, Request, Response } from 'express';
import path from 'node:path';

export type GreetResult = {
  status: number;
  body: { message: string } | { error: string };
};

export const MAX_NAME_LENGTH = 50;

export function greet(name: string | undefined): GreetResult {
  const trimmed = typeof name === 'string' ? name.trim() : '';
  if (trimmed === '') {
    return { status: 200, body: { message: 'hello' } };
  }
  if (trimmed.length > MAX_NAME_LENGTH) {
    return {
      status: 400,
      body: { error: `name must be at most ${MAX_NAME_LENGTH} characters` },
    };
  }
  return { status: 200, body: { message: `hello ${trimmed}` } };
}

function readName(value: unknown): string | undefined {
  if (Array.isArray(value)) {
    const first: unknown = value[0];
    return typeof first === 'string' ? first : undefined;
  }
  return typeof value === 'string' ? value : undefined;
}

export function createApp(): Express {
  const app = express();

  app.get('/api/hello', (req: Request, res: Response) => {
    const name = readName(req.query.name);
    const { status, body } = greet(name);
    res.status(status).json(body);
  });

  const publicDir = path.resolve(import.meta.dirname, '../public');
  app.use(express.static(publicDir));

  return app;
}