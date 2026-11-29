// Observability: /health for uptime checks, /metrics for scrapers.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, event } from './helpers.js';

let app;
beforeEach(async () => {
  app = await startTestServer();
});
afterEach(() => app.close());

test('/health answers without a token and reports the running version', async () => {
  const res = await app.request('GET', '/health', { token: null });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { status: 'ok', version: 'test-version' });
});

test('/health is 503 when the database does not answer', async () => {
  app.db.close();
  const res = await app.request('GET', '/health', { token: null });
  assert.equal(res.status, 503);
  assert.equal(res.body.status, 'error');
});

test('/metrics counts new and duplicate events by type', async () => {
  const e = event();
  await app.request('POST', '/devices/panel-1/events', { body: e });
  await app.request('POST', '/devices/panel-1/events', { body: e });
  await app.request('POST', '/devices/panel-1/events', { body: event({ type: 'disarmed', payload: { user_id: 3 } }) });

  const res = await app.getText('/metrics');
  assert.equal(res.status, 200);
  assert.match(res.type, /^text\/plain/);
  assert.match(res.text, /^device_events_total\{type="heartbeat",result="created"\} 1$/m);
  assert.match(res.text, /^device_events_total\{type="heartbeat",result="duplicate"\} 1$/m);
  assert.match(res.text, /^device_events_total\{type="disarmed",result="created"\} 1$/m);
});

test('/metrics counts requests by route pattern and status, with latency', async () => {
  await app.request('GET', '/devices/panel-1');
  await app.request('GET', '/devices/panel-2');
  await app.request('GET', '/devices', { token: 'wrong' });

  const { text } = await app.getText('/metrics');
  assert.match(text, /^http_requests_total\{route="GET \/devices\/:id",status="404"\} 2$/m);
  assert.match(text, /^http_requests_total\{route="GET \/devices",status="401"\} 1$/m);
  assert.match(text, /^http_request_duration_seconds_count\{route="GET \/devices\/:id"\} 2$/m);
  assert.match(text, /^http_request_duration_seconds_bucket\{route="GET \/devices\/:id",le="\+Inf"\} 2$/m);
  assert.doesNotMatch(text, /panel-1/, 'device ids must not become labels');
});
