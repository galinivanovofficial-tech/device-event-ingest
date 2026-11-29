// Edge cases beyond the happy path: auth, validation, 404s, the offline boundary, state changes.
import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, event } from './helpers.js';

let app;
beforeEach(async () => {
  app = await startTestServer();
});
afterEach(() => app.close());

const post = (body, device = 'panel-1') => app.request('POST', `/devices/${device}/events`, { body });
const getDevice = (device = 'panel-1') => app.request('GET', `/devices/${device}`);

describe('auth', () => {
  test('missing token is 401', async () => {
    const res = await app.request('GET', '/devices', { token: null });
    assert.equal(res.status, 401);
    assert.deepEqual(res.body, { error: true, message: 'missing or wrong X-Device-Token' });
  });

  test('wrong token is 401, even on a POST', async () => {
    const res = await app.request('POST', '/devices/panel-1/events', { body: event(), token: 'nope' });
    assert.equal(res.status, 401);
  });
});

describe('validation returns 400 with a message', () => {
  const cases = [
    ['body is not JSON', '{bad', /valid JSON/],
    ['missing event_id', event({ event_id: undefined }), /event_id/],
    ['event_id is not a UUID', event({ event_id: 'abc' }), /event_id/],
    ['unknown type', event({ type: 'fire' }), /type must be one of/],
    ['timestamp without Z', event({ occurred_at: '2026-09-29T14:00:00' }), /occurred_at/],
    ['impossible date', event({ occurred_at: '2026-02-30T00:00:00Z' }), /occurred_at/],
    ['sensor_id 0', event({ type: 'sensor_opened', payload: { sensor_id: 0 } }), /sensor_id/],
    ['sensor_id 65', event({ type: 'sensor_opened', payload: { sensor_id: 65 } }), /sensor_id/],
    ['armed without mode', event({ type: 'armed', payload: { user_id: 3 } }), /mode/],
  ];
  for (const [name, body, message] of cases) {
    test(name, async () => {
      const res = await post(body);
      assert.equal(res.status, 400);
      assert.equal(res.body.error, true);
      assert.match(res.body.message, message);
    });
  }

  test('unknown status filter', async () => {
    const res = await app.request('GET', '/devices?status=sleeping');
    assert.equal(res.status, 400);
  });

  test('a rejected event changes nothing', async () => {
    await post(event({ type: 'sensor_opened', payload: { sensor_id: 99 } }));
    assert.equal((await getDevice()).status, 404);
  });

  test('a body over 16 KB is 413', async () => {
    const res = await post(event({ payload: { battery_pct: 87, rssi_dbm: -71, note: 'x'.repeat(17 * 1024) } }));
    assert.equal(res.status, 413);
    assert.deepEqual(res.body, { error: true, message: 'body must be at most 16 KB' });
  });

  test('unknown payload fields are dropped, not stored', async () => {
    const res = await post(event({ payload: { battery_pct: 87, rssi_dbm: -71, firmware: '2.1' } }));
    assert.equal(res.status, 201);
    assert.deepEqual(res.body.payload, { battery_pct: 87, rssi_dbm: -71 });
  });
});

describe('not found', () => {
  test('device that never sent an event is 404', async () => {
    const res = await getDevice('panel-unknown');
    assert.equal(res.status, 404);
    assert.equal(res.body.error, true);
  });

  test('unknown route is 404', async () => {
    assert.equal((await app.request('GET', '/nope')).status, 404);
  });
});

describe('duplicates', () => {
  test('the first version wins, even if a retry has a different payload', async () => {
    const first = event({ type: 'sensor_opened', payload: { sensor_id: 4 } });
    await post(first);
    const res = await post({ ...first, payload: { sensor_id: 9 } });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.payload, { sensor_id: 4 });
    assert.deepEqual((await getDevice()).body.open_sensors, [4]);
  });

  test('the same event_id on another device is a different event', async () => {
    const shared = event();
    assert.equal((await post(shared, 'panel-1')).status, 201);
    assert.equal((await post(shared, 'panel-2')).status, 201);
  });
});

describe('offline threshold', () => {
  test('exactly 5 minutes is still online, one second more is offline', async () => {
    await post(event());
    app.clock.advance(300_000);
    assert.equal((await getDevice()).body.status, 'online');
    app.clock.advance(1_000);
    assert.equal((await getDevice()).body.status, 'offline');
  });

  test('status filter lists online and offline devices separately', async () => {
    await post(event(), 'panel-old');
    app.clock.advance(400_000);
    await post(event(), 'panel-new');

    const offline = await app.request('GET', '/devices?status=offline');
    const online = await app.request('GET', '/devices?status=online');
    assert.deepEqual(offline.body.devices.map((d) => d.device_id), ['panel-old']);
    assert.deepEqual(online.body.devices.map((d) => d.device_id), ['panel-new']);
  });

  test('no matching devices gives an empty list', async () => {
    const res = await app.request('GET', '/devices?status=offline');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { devices: [] });
  });
});

describe('state', () => {
  test('disarm clears arm_mode', async () => {
    await post(event({ type: 'armed', payload: { mode: 'stay', user_id: 1 } }));
    assert.equal((await getDevice()).body.arm_mode, 'stay');
    await post(event({ type: 'disarmed', payload: { user_id: 1 } }));
    const { body } = await getDevice();
    assert.equal(body.arm_state, 'disarmed');
    assert.equal(body.arm_mode, null);
  });

  test('open sensors are sorted, and closing one removes it', async () => {
    for (const id of [7, 2, 4]) await post(event({ type: 'sensor_opened', payload: { sensor_id: id } }));
    assert.deepEqual((await getDevice()).body.open_sensors, [2, 4, 7]);
    await post(event({ type: 'sensor_closed', payload: { sensor_id: 4 } }));
    assert.deepEqual((await getDevice()).body.open_sensors, [2, 7]);
  });

  test('a heartbeat only updates last seen', async () => {
    await post(event({ type: 'armed', payload: { mode: 'away', user_id: 1 } }));
    app.clock.advance(60_000);
    await post(event());
    const { body } = await getDevice();
    assert.equal(body.arm_state, 'armed');
    assert.equal(body.last_seen_at, '2026-09-29T14:01:00Z');
  });
});
