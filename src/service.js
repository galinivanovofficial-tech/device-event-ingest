// Business rules: record each event once and keep each device's current state.
// Knows nothing about HTTP; it gets the database and the clock passed in.

export function createService({ db, clock, offlineAfterMs }) {
  const insertEvent = db.prepare(`
    INSERT INTO events (device_id, event_id, type, occurred_at, payload, received_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (device_id, event_id) DO NOTHING
  `);
  const findEvent = db.prepare(`
    SELECT event_id, type, occurred_at, payload FROM events
    WHERE device_id = ? AND event_id = ?
  `);
  const touchDevice = db.prepare(`
    INSERT INTO devices (device_id, last_seen_at) VALUES (?, ?)
    ON CONFLICT (device_id) DO UPDATE SET last_seen_at = excluded.last_seen_at
  `);
  const setArmed = db.prepare(`UPDATE devices SET arm_state = 'armed', arm_mode = ? WHERE device_id = ?`);
  const setDisarmed = db.prepare(`UPDATE devices SET arm_state = 'disarmed', arm_mode = NULL WHERE device_id = ?`);
  const openSensor = db.prepare(`
    INSERT INTO open_sensors (device_id, sensor_id) VALUES (?, ?)
    ON CONFLICT (device_id, sensor_id) DO NOTHING
  `);
  const closeSensor = db.prepare(`DELETE FROM open_sensors WHERE device_id = ? AND sensor_id = ?`);
  const findDevice = db.prepare(`
    SELECT device_id, last_seen_at, arm_state, arm_mode FROM devices WHERE device_id = ?
  `);
  const findOpenSensors = db.prepare(`
    SELECT sensor_id FROM open_sensors WHERE device_id = ? ORDER BY sensor_id
  `);
  const listAll = db.prepare(`SELECT device_id, last_seen_at FROM devices ORDER BY device_id`);
  const listOffline = db.prepare(`
    SELECT device_id, last_seen_at FROM devices WHERE last_seen_at < ? ORDER BY device_id
  `);
  const listOnline = db.prepare(`
    SELECT device_id, last_seen_at FROM devices WHERE last_seen_at >= ? ORDER BY device_id
  `);
  const selectOne = db.prepare('SELECT 1');

  function applyToState(deviceId, { type, payload }) {
    switch (type) {
      case 'armed':
        setArmed.run(payload.mode, deviceId);
        break;
      case 'disarmed':
        setDisarmed.run(deviceId);
        break;
      case 'sensor_opened':
        openSensor.run(deviceId, payload.sensor_id);
        break;
      case 'sensor_closed':
        closeSensor.run(deviceId, payload.sensor_id);
        break;
      // heartbeat: last seen is already updated, nothing else changes
    }
  }

  function storedEvent(deviceId, eventId) {
    const row = findEvent.get(deviceId, eventId);
    return {
      device_id: deviceId,
      event_id: row.event_id,
      type: row.type,
      occurred_at: row.occurred_at,
      payload: JSON.parse(row.payload),
    };
  }

  // Returns { created: true } for a new event, { created: false } for a duplicate.
  function ingest(deviceId, event) {
    const receivedAt = clock.now().getTime();
    db.exec('BEGIN IMMEDIATE');
    try {
      const { changes } = insertEvent.run(
        deviceId, event.event_id, event.type, event.occurred_at,
        JSON.stringify(event.payload), receivedAt,
      );
      const created = changes === 1;
      if (created) {
        touchDevice.run(deviceId, receivedAt);
        applyToState(deviceId, event);
      }
      const stored = storedEvent(deviceId, event.event_id);
      db.exec('COMMIT');
      return { created, event: stored };
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  // Offline once MORE than offlineAfterMs has passed; exactly at the threshold is still online.
  function statusOf(lastSeenAt, now) {
    return now - lastSeenAt > offlineAfterMs ? 'offline' : 'online';
  }

  // Milliseconds -> "2026-09-29T14:02:00Z" (second precision, like the spec).
  function toIso(ms) {
    return new Date(ms).toISOString().slice(0, 19) + 'Z';
  }

  // Returns null for a device that has never sent an event.
  function getDevice(deviceId) {
    const row = findDevice.get(deviceId);
    if (!row) return null;
    const now = clock.now().getTime();
    return {
      device_id: row.device_id,
      status: statusOf(row.last_seen_at, now),
      last_seen_at: toIso(row.last_seen_at),
      arm_state: row.arm_state,
      arm_mode: row.arm_mode,
      open_sensors: findOpenSensors.all(deviceId).map((r) => r.sensor_id),
    };
  }

  // status is 'online', 'offline' or null (all devices).
  function listDevices(status) {
    const now = clock.now().getTime();
    const cutoff = now - offlineAfterMs;
    let rows;
    if (status === 'offline') rows = listOffline.all(cutoff);
    else if (status === 'online') rows = listOnline.all(cutoff);
    else rows = listAll.all();
    return rows.map((r) => ({
      device_id: r.device_id,
      status: statusOf(r.last_seen_at, now),
      last_seen_at: toIso(r.last_seen_at),
    }));
  }
  
 // Cheapest query that proves the database answers; used by GET /health.
  function ping() {
    selectOne.get();
  }

  return { ingest, getDevice, listDevices, ping };
}
