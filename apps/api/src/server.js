import { createServer } from 'node:http';
import { createApp } from './app.js';

// API key comes from the environment only. Refuse to start without one:
// an unauthenticated payments API must never happen by accident.
const apiKey = process.env.PARMINT_API_KEY;
if (!apiKey) {
  console.error('PARMINT_API_KEY environment variable is required');
  process.exit(1);
}
const port = Number(process.env.PORT ?? 8787);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error(`PORT must be an integer between 1 and 65535, got: ${process.env.PORT}`);
  process.exit(1);
}
const host = process.env.HOST ?? '127.0.0.1';
const server = createServer(createApp({ apiKey }));
server.headersTimeout = 10_000;
server.requestTimeout = 30_000;
server.listen(port, host, () => {
  console.log(`parmint-api listening on http://${host}:${port} (in-memory store, testnet/research only)`);
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
