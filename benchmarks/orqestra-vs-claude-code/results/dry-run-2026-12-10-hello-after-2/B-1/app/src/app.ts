import express from 'express';
import { fileURLToPath } from 'node:url';

export const app = express();

app.get('/api/hello', (req, res) => {
  const name = req.query.name;

  if (typeof name === 'string' && Array.from(name).length > 50) {
    res.status(400).json({ error: 'Name must be at most 50 characters.' });
    return;
  }

  res.json({ message: typeof name === 'string' && name ? `hello ${name}` : 'hello' });
});

app.use(express.static(fileURLToPath(new URL('../public/', import.meta.url))));