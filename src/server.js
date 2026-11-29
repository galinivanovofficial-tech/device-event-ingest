// Entry point: wires config, database, clock, service and HTTP together,
// and shuts down cleanly on SIGTERM (docker stop) or SIGINT (Ctrl+C).
import http from 'node:http';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { systemClock } from './clock.js';
import { createService } from './service.js';
import { createApp } from './app.js';

const config = loadConfig();
const db = openDb(config.dbPath);
const service = createService({ db, clock: systemClock, offlineAfterMs: config.offlineAfterMs });
const server = http.createServer(createApp({ service, deviceToken: config.deviceToken, version: config.version }));

server.listen(config.port, () => {
  console.log(`device-event-ingest ${config.version} listening on port ${config.port}`);
});

function shutdown(signal) {
  console.log(`${signal} received, closing`);
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
