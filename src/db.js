// SQLite storage: opens the database file and creates the tables.
// devices = current state, events = history (each event once), open_sensors = what's open now.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS devices (
    device_id    TEXT PRIMARY KEY,
    last_seen_at INTEGER NOT NULL,
    arm_state    TEXT NOT NULL DEFAULT 'disarmed',
    arm_mode     TEXT
  );

  CREATE TABLE IF NOT EXISTS events (
    device_id   TEXT NOT NULL,
    event_id    TEXT NOT NULL,
    type        TEXT NOT NULL,
    occurred_at TEXT NOT NULL,
    payload     TEXT NOT NULL,
    received_at INTEGER NOT NULL,
    PRIMARY KEY (device_id, event_id)
  );

  CREATE TABLE IF NOT EXISTS open_sensors (
    device_id TEXT NOT NULL,
    sensor_id INTEGER NOT NULL,
    PRIMARY KEY (device_id, sensor_id)
  );

  CREATE INDEX IF NOT EXISTS devices_last_seen ON devices (last_seen_at);
`;

export function openDb(path) {
  if (path !== ':memory:') {
    mkdirSync(dirname(path), { recursive: true });
  }
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec(SCHEMA);
  return db;
}
