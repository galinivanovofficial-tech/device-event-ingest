// Reads settings from environment variables and checks them once, at startup.
// A function (not a constant) so tests can pass their own values.

export function loadConfig(env = process.env) {
  const deviceToken = env.DEVICE_TOKEN;
  if (!deviceToken) {
    throw new Error('DEVICE_TOKEN is required');
  }

  const offlineAfterSec = Number(env.OFFLINE_AFTER_SECONDS ?? 300);
  if (!Number.isInteger(offlineAfterSec) || offlineAfterSec <= 0) {
    throw new Error('OFFLINE_AFTER_SECONDS must be a positive whole number');
  }

  return {
    deviceToken,
    offlineAfterMs: offlineAfterSec * 1000,
    port: Number(env.PORT ?? 3000),
    dbPath: env.DB_PATH ?? 'data/events.db',
    version: env.APP_VERSION ?? 'dev',
  };
}
