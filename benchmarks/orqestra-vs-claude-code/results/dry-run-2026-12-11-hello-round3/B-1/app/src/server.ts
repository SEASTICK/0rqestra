import express from 'express';
import { fileURLToPath } from 'node:url';
import { hello } from './hello.ts';

const app = express();
const port = Number(process.env.PORT ?? '3000');

app.get('/api/hello', (req, res) => {
  const name = req.query.name;
  const { status, body } = hello(typeof name === 'string' ? name : undefined);
  res.status(status).json(body);
});

app.use(express.static(fileURLToPath(new URL('../public/', import.meta.url))));

app.listen(port, '0.0.0.0');