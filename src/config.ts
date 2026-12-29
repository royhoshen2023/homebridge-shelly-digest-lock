export interface LockConfig {
  name: string;
  host: string;
  password: string;
  switchId: number;
  pulseSeconds: number;
  relockSeconds: number;
}

export class ConfigError extends Error {}

function number(value: unknown, field: string, fallback: number, min: number, max: number): number {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    throw new ConfigError(`${field} must be a number from ${min} to ${max}`);
  }
  return parsed;
}

/** Checks one entry of `locks` and fills in the defaults. */
export function parseLock(raw: unknown): LockConfig {
  if (typeof raw !== 'object' || raw === null) {
    throw new ConfigError('a lock must be an object with a name and a host');
  }
  const lock = raw as Record<string, unknown>;
  const host = typeof lock.host === 'string' ? lock.host.trim() : '';
  if (!host) {
    throw new ConfigError('host is missing');
  }
  if (!/^[A-Za-z0-9._-]+(:\d{1,5})?$/.test(host)) {
    throw new ConfigError('host must be only an IP address or hostname, without http:// or a path');
  }
  const switchId = number(lock.switchId, 'switchId', 0, 0, 255);
  if (!Number.isInteger(switchId)) {
    throw new ConfigError('switchId must be a whole number');
  }
  return {
    name: typeof lock.name === 'string' && lock.name.trim() ? lock.name.trim() : 'Front Door',
    host,
    password: typeof lock.password === 'string' ? lock.password : '',
    switchId,
    pulseSeconds: number(lock.pulseSeconds, 'pulseSeconds', 0.9, 0.1, 30),
    relockSeconds: number(lock.relockSeconds, 'relockSeconds', 5, 1, 3600),
  };
}
