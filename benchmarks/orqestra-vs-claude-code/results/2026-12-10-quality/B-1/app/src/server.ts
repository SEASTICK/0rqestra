import { createApp } from './app.ts';
import { openStore } from './store.ts';

const portSetting = process.env.PORT ?? '3000';
const port = Number(portSetting);
if (!/^\d+$/.test(portSetting) || !Number.isInteger(port) || port < 0 || port > 65535) {
  throw new Error('PORT must be an integer from 0 to 65535');
}

const store = openStore();
const server = createApp(store).listen(port);

server.once('listening', () => {
  const address = server.address();
  if (address && typeof address === 'object') {
    console.log(`Padel court booking app listening on port ${address.port}`);
  }
});

server.once('close', () => {
  store.close();
});

server.once('error', (error) => {
  store.close();
  console.error(error.message);
  process.exitCode = 1;
});