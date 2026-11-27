// HTTP layer: routing, auth, JSON in and out, and mapping errors to status codes.
// No business rules here; those live in service.js.
import crypto from 'node:crypto';
import { ValidationError, validateDeviceId, validateEvent, validateStatus } from './validate.js';

const MAX_BODY_BYTES = 16 * 1024;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function tokenMatches(given, expected) {
  const a = Buffer.from(given ?? '');
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'body must be at most 16 KB');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new ValidationError('body must be valid JSON');
  }
}

export function createApp({ service, deviceToken }) {
  return async function handle(req, res) {
    try {
      if (!tokenMatches(req.headers['x-device-token'], deviceToken)) {
        throw new HttpError(401, 'missing or wrong X-Device-Token');
      }
      const url = new URL(req.url, 'http://localhost');
      const parts = url.pathname.split('/').filter(Boolean);

      // POST /devices/{id}/events
      if (req.method === 'POST' && parts.length === 3 && parts[0] === 'devices' && parts[2] === 'events') {
        const deviceId = validateDeviceId(parts[1]);
        const event = validateEvent(await readJson(req));
        const result = service.ingest(deviceId, event);
        return sendJson(res, result.created ? 201 : 200, result.event);
      }

      // GET /devices/{id}
      if (req.method === 'GET' && parts.length === 2 && parts[0] === 'devices') {
        const device = service.getDevice(validateDeviceId(parts[1]));
        if (!device) throw new HttpError(404, 'device not found');
        return sendJson(res, 200, device);
      }

      // GET /devices?status=online|offline
      if (req.method === 'GET' && parts.length === 1 && parts[0] === 'devices') {
        const status = validateStatus(url.searchParams.get('status'));
        return sendJson(res, 200, { devices: service.listDevices(status) });
      }

      throw new HttpError(404, 'not found');
    } catch (err) {
      if (err instanceof ValidationError) return sendJson(res, 400, { error: true, message: err.message });
      if (err instanceof HttpError) return sendJson(res, err.status, { error: true, message: err.message });
      console.error(err);
      return sendJson(res, 500, { error: true, message: 'internal error' });
    }
  };
}
