// Starts the real app on a random port with an in-memory database and a fake clock.
// Tests talk to it over HTTP, exactly like a device would.
import http from 'node:http';
import { once } from 'node:events';
import { openDb } from '../src/db.js';
import { createFakeClock } from '../src/clock.js';
import { createService } from '../src/service.js';
import { createApp } from '../src/app.js';

export const TOKEN = 'test-token';

export async function startTestServer({ now = '2026-09-29T14:00:00Z', offlineAfterMs = 300_000 } = {}) {
  const db = openDb(':memory:');
  const clock = createFakeClock(now);
  const service = createService({ db, clock, offlineAfterMs });
  const server = http.createServer(createApp({ service, deviceToken: TOKEN, version: 'test-version' }));
  server.listen(0);
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;

  async function request(method, path, { body, token = TOKEN } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (token !== null) headers['X-Device-Token'] = token;
    const res = await fetch(base + path, {
      method,
      headers,
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  }

  async function close() {
    server.close();
    await once(server, 'close');
    if (db.isOpen) db.close(); // a test may close it on purpose
  }

  // Plain-text GET, for /metrics.
  async function getText(path) {
    const res = await fetch(base + path);
    return { status: res.status, type: res.headers.get('content-type'), text: await res.text() };
  }

  return { clock, db, request, getText, close };
}

// A valid event; override any field per test.
export function event(overrides = {}) {
  return {
    event_id: crypto.randomUUID(),
    type: 'heartbeat',
    occurred_at: '2026-09-29T14:00:00Z',
    payload: { battery_pct: 87, rssi_dbm: -71 },
    ...overrides,
  };
}
