import path from 'node:path';
import express from 'express';
import type { Request, Response } from 'express';
import { greet } from './greet.ts';

export const app = express();

app.get('/api/hello', (req: Request, res: Response) => {
  const { status, body } = greet(req.query.name);
  res.status(status).json(body);
});

app.use(express.static(path.join(import.meta.dirname, '..', 'public')));