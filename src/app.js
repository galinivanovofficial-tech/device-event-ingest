// HTTP layer: routing, auth, JSON in and out, and mapping errors to status codes.
// No business rules here; those live in service.js.
import crypto from 'node:crypto';
import { ValidationError, validateDeviceId, validateEvent, validateStatus } from './validate.js';
import { createMetrics } from './metrics.js';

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

// A route is the URL pattern, not the raw path, so metric labels stay few
// (one per endpoint, not one per device).
function matchRoute(method, parts) {
  if (method === 'POST' && parts.length === 3 && parts[0] === 'devices' && parts[2] === 'events') {
    return 'POST /devices/:id/events';
  }
  if (method === 'GET' && parts.length === 2 && parts[0] === 'devices') return 'GET /devices/:id';
  if (method === 'GET' && parts.length === 1 && parts[0] === 'devices') return 'GET /devices';
  if (method === 'GET' && parts.length === 1 && parts[0] === 'health') return 'GET /health';
  if (method === 'GET' && parts.length === 1 && parts[0] === 'metrics') return 'GET /metrics';
  return 'unmatched';
}

export function createApp({ service, deviceToken, metrics = createMetrics(), version = 'dev' }) {
  return async function handle(req, res) {
    const started = process.hrtime.bigint();
    let route = 'unmatched';
    res.on('finish', () => {
      const seconds = Number(process.hrtime.bigint() - started) / 1e9;
      metrics.observeRequest({ route, status: res.statusCode, seconds });
    });

    try {
      const url = new URL(req.url, 'http://localhost');
      const parts = url.pathname.split('/').filter(Boolean);
      route = matchRoute(req.method, parts);

      // For load balancers, uptime checks and scrapers: no token, no device data.
      if (route === 'GET /health') {
        try {
          service.ping();
        } catch (err) {
          console.error(err);
          return sendJson(res, 503, { status: 'error', version });
        }
        return sendJson(res, 200, { status: 'ok', version });
      }
      if (route === 'GET /metrics') {
        res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4' });
        return res.end(metrics.render());
      }

      if (!tokenMatches(req.headers['x-device-token'], deviceToken)) {
        throw new HttpError(401, 'missing or wrong X-Device-Token');
      }

      if (route === 'POST /devices/:id/events') {
        const deviceId = validateDeviceId(parts[1]);
        const event = validateEvent(await readJson(req));
        const result = service.ingest(deviceId, event);
        metrics.observeEvent(event.type, result.created);
        return sendJson(res, result.created ? 201 : 200, result.event);
      }

      if (route === 'GET /devices/:id') {
        const device = service.getDevice(validateDeviceId(parts[1]));
        if (!device) throw new HttpError(404, 'device not found');
        return sendJson(res, 200, device);
      }

      if (route === 'GET /devices') {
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
