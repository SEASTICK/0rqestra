import path from 'node:path';
import express from 'express';
import type { Request, Response } from 'express';

export const MAX_NAME_LENGTH = 50;

export const app = express();

app.get('/api/hello', (req: Request, res: Response) => {
  const raw = req.query.name;

  if (raw === undefined || raw === '') {
    res.status(200).json({ message: 'hello' });
    return;
  }

  if (typeof raw !== 'string') {
    res.status(400).json({ error: 'name must be a single string' });
    return;
  }

  if (raw.length > MAX_NAME_LENGTH) {
    res
      .status(400)
      .json({ error: `name must be at most ${MAX_NAME_LENGTH} characters` });
    return;
  }

  res.status(200).json({ message: `hello ${raw}` });
});

app.use(express.static(path.join(import.meta.dirname, '..', 'public')));