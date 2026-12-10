import { app } from './app.ts';

const envPort = process.env.PORT;
const parsed = envPort ? Number(envPort) : NaN;
const port = Number.isInteger(parsed) && parsed >= 0 ? parsed : 3000;

app.listen(port, () => {
  console.log(`Hello API listening on http://localhost:${port}`);
});