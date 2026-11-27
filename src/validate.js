// Checks untrusted input (path, query, body) and returns clean values.
// Any problem throws ValidationError; the HTTP layer turns it into a 400.

export class ValidationError extends Error {}

export const EVENT_TYPES = ['armed', 'disarmed', 'sensor_opened', 'sensor_closed', 'heartbeat'];
const STATUSES = ['online', 'offline'];

const DEVICE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

function fail(message) {
  throw new ValidationError(message);
}

const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const isIntIn = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;

function isRealUtcTime(s) {
  if (typeof s !== 'string' || !ISO_UTC_RE.test(s)) return false;
  const t = Date.parse(s);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 19) === s.slice(0, 19);
}

export function validateDeviceId(id) {
  if (!DEVICE_ID_RE.test(id)) fail('device id must be 1 to 64 letters, digits, - or _');
  return id;
}

export function validateStatus(status) {
  if (status === null) return null;
  if (!STATUSES.includes(status)) fail('status must be online or offline');
  return status;
}

export function validateEvent(body) {
  if (!isObject(body)) fail('body must be a JSON object');
  const { event_id, type, occurred_at, payload } = body;

  if (typeof event_id !== 'string' || !UUID_RE.test(event_id)) fail('event_id must be a UUID');
  if (!EVENT_TYPES.includes(type)) fail(`type must be one of ${EVENT_TYPES.join(', ')}`);
  if (!isRealUtcTime(occurred_at)) {
    fail('occurred_at must be an ISO 8601 UTC timestamp, like 2026-09-29T14:02:00Z');
  }
  if (!isObject(payload)) fail('payload must be an object');

  return { event_id, type, occurred_at, payload: validatePayload(type, payload) };
}

function validatePayload(type, p) {
  switch (type) {
    case 'armed':
      if (p.mode !== 'away' && p.mode !== 'stay') fail('payload.mode must be away or stay');
      if (!isIntIn(p.user_id, 1, Number.MAX_SAFE_INTEGER)) fail('payload.user_id must be a positive integer');
      return { mode: p.mode, user_id: p.user_id };
    case 'disarmed':
      if (!isIntIn(p.user_id, 1, Number.MAX_SAFE_INTEGER)) fail('payload.user_id must be a positive integer');
      return { user_id: p.user_id };
    case 'sensor_opened':
    case 'sensor_closed':
      if (!isIntIn(p.sensor_id, 1, 64)) fail('payload.sensor_id must be an integer from 1 to 64');
      return { sensor_id: p.sensor_id };
    case 'heartbeat':
      if (!isIntIn(p.battery_pct, 0, 100)) fail('payload.battery_pct must be an integer from 0 to 100');
      if (!isIntIn(p.rssi_dbm, -150, 0)) fail('payload.rssi_dbm must be an integer from -150 to 0');
      return { battery_pct: p.battery_pct, rssi_dbm: p.rssi_dbm };
  }
}
