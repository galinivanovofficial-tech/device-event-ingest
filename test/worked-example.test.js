// The worked example from the spec, step by step, at the exact server times it lists.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';

const DAY = '2026-09-29T';
const ids = {
  a1: '00000000-0000-4000-8000-0000000000a1',
  h1: '00000000-0000-4000-8000-0000000000b1',
  b2: '00000000-0000-4000-8000-0000000000b2',
  h2: '00000000-0000-4000-8000-0000000000c2',
};

let app;
before(async () => {
  app = await startTestServer({ now: `${DAY}14:00:00Z` });
});
after(() => app.close());

async function postAt(time, event) {
  app.clock.set(`${DAY}${time}Z`);
  return app.request('POST', '/devices/panel-0042/events', { body: event });
}

async function getAt(time, path) {
  app.clock.set(`${DAY}${time}Z`);
  return app.request('GET', path);
}

test('worked example: panel-0042 from 14:00:00 to 14:08:00', async () => {
  let res = await postAt('14:00:00', {
    event_id: ids.a1, type: 'armed', occurred_at: `${DAY}14:00:00Z`, payload: { mode: 'away', user_id: 3 },
  });
  assert.equal(res.status, 201);

  res = await postAt('14:01:00', {
    event_id: ids.h1, type: 'heartbeat', occurred_at: `${DAY}14:01:00Z`, payload: { battery_pct: 87, rssi_dbm: -71 },
  });
  assert.equal(res.status, 201);

  const b2 = { event_id: ids.b2, type: 'sensor_opened', occurred_at: `${DAY}14:02:00Z`, payload: { sensor_id: 4 } };
  res = await postAt('14:02:00', b2);
  assert.equal(res.status, 201);
  assert.deepEqual(res.body, { device_id: 'panel-0042', ...b2 });

  res = await postAt('14:02:05', b2);
  assert.equal(res.status, 200, 'retry is a duplicate');
  assert.deepEqual(res.body, { device_id: 'panel-0042', ...b2 });

  res = await getAt('14:06:30', '/devices/panel-0042');
  assert.deepEqual(res.body, {
    device_id: 'panel-0042',
    status: 'online',
    last_seen_at: `${DAY}14:02:00Z`,
    arm_state: 'armed',
    arm_mode: 'away',
    open_sensors: [4],
  });

  res = await getAt('14:07:30', '/devices/panel-0042');
  assert.equal(res.body.status, 'offline');
  assert.equal(res.body.last_seen_at, `${DAY}14:02:00Z`, 'the duplicate did not move last seen');
  assert.equal(res.body.arm_state, 'armed');
  assert.deepEqual(res.body.open_sensors, [4]);

  res = await getAt('14:07:30', '/devices?status=offline');
  assert.deepEqual(res.body, {
    devices: [{ device_id: 'panel-0042', status: 'offline', last_seen_at: `${DAY}14:02:00Z` }],
  });

  res = await postAt('14:08:00', {
    event_id: ids.h2, type: 'heartbeat', occurred_at: `${DAY}14:08:00Z`, payload: { battery_pct: 86, rssi_dbm: -70 },
  });
  assert.equal(res.status, 201);

  res = await getAt('14:08:00', '/devices/panel-0042');
  assert.equal(res.body.status, 'online');

  const stored = app.db.prepare('SELECT event_id FROM events ORDER BY received_at').all().map((r) => r.event_id);
  assert.deepEqual(stored, [ids.a1, ids.h1, ids.b2, ids.h2]);
});
