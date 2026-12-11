import { createApp } from './app.ts';

const HOST = '0.0.0.0';
const DEFAULT_PORT = 3000;

function readPort(value: string | undefined): number {
  if (value === undefined || value.trim() === '') {
    return DEFAULT_PORT;
  }
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid PORT: ${value}`);
  }
  return port;
}

const port = readPort(process.env.PORT);
const app = createApp();

app.listen(port, HOST, (error?: Error) => {
  if (error) {
    console.error(`Could not start server: ${error.message}`);
    process.exit(1);
  }
  console.log(`Hello API listening on http://${HOST}:${port}`);
});