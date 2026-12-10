import { createApp } from './app.ts';

const port = Number(process.env.PORT) || 3000;
const host = '0.0.0.0';

const app = createApp();

app.listen(port, host, (error?: Error) => {
  if (error) {
    throw error;
  }
  console.log(`Hello API listening on http://localhost:${port} (bound to ${host})`);
});