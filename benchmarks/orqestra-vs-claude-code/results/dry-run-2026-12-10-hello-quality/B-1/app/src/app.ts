import express from 'express';
import { fileURLToPath } from 'node:url';

export function greeting(name: string | undefined): {
  status: number;
  body: { message: string } | { error: string };
} {
  if (name !== undefined && Array.from(name).length > 50) {
    return { status: 400, body: { error: 'Name must be at most 50 characters.' } };
  }

  return {
    status: 200,
    body: { message: name ? `hello ${name}` : 'hello' },
  };
}

export const app = express();

app.get('/api/hello', (request, response) => {
  const name = request.query.name;

  if (name !== undefined && typeof name !== 'string') {
    response.status(400).json({ error: 'Provide a single name.' });
    return;
  }

  const { status, body } = greeting(name);
  response.status(status).json(body);
});

app.use(express.static(fileURLToPath(new URL('../public/', import.meta.url))));