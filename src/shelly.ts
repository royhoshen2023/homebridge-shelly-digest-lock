import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';

const COMMAND_TIMEOUT_MS = 3000;
/** Shorter, because the Home app waits for the answer and Homebridge warns after 3 seconds. */
const STATUS_TIMEOUT_MS = 2000;
/** Shelly devices have one fixed user. */
const USERNAME = 'admin';

interface Reply {
  status: number;
  challenge: string;
  body: string;
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

function get(host: string, uri: string, timeoutMs: number, headers: http.OutgoingHttpHeaders = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const fail = (error: Error) => reject(error.name === 'AbortError' || error.name === 'TimeoutError'
      ? new Error(`no answer from ${host} within ${timeoutMs / 1000} seconds`)
      : error);
    const request = http.get(`http://${host}${uri}`, { headers, agent: false, signal: AbortSignal.timeout(timeoutMs) }, response => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', chunk => {
        body += chunk;
      });
      response.on('end', () => resolve({
        status: response.statusCode ?? 0,
        challenge: String(response.headers['www-authenticate'] ?? ''),
        body,
      }));
      response.on('error', fail);
    });
    request.on('error', fail);
  });
}

/** The Authorization header that answers a Shelly's digest challenge (RFC 7616, SHA-256, qop=auth). */
export function digestHeader(challenge: string, uri: string, password: string, cnonce = randomBytes(8).toString('hex')): string {
  const realm = /realm="([^"]+)"/i.exec(challenge)?.[1];
  const nonce = /nonce="([^"]+)"/i.exec(challenge)?.[1];
  if (!/^digest /i.test(challenge) || !/SHA-256/i.test(challenge) || !realm || !nonce) {
    throw new Error('the device did not offer SHA-256 digest login; is it a Shelly Gen2 or newer?');
  }
  const nc = '00000001';
  const ha1 = sha256(`${USERNAME}:${realm}:${password}`);
  const ha2 = sha256(`GET:${uri}`);
  const response = sha256([ha1, nonce, nc, cnonce, 'auth', ha2].join(':'));
  return `Digest username="${USERNAME}", realm="${realm}", nonce="${nonce}", uri="${uri}", `
    + `qop=auth, nc=${nc}, cnonce="${cnonce}", response="${response}", algorithm=SHA-256`;
}

/** The Shelly refused the password. */
export class WrongPasswordError extends Error {
  constructor() {
    super('wrong Shelly password');
  }
}

/**
 * Sends one request and returns the body of the answer.
 *
 * Without a password on the device the first request is enough. Otherwise the device refuses it
 * with a one-time nonce, and the second request carries the answer. Every call asks for a new
 * nonce, so an expired one never has to be handled.
 */
async function call(host: string, password: string, uri: string, timeoutMs: number): Promise<string> {
  let reply = await get(host, uri, timeoutMs);
  if (reply.status === 401) {
    if (!password) {
      throw new Error('the Shelly needs a password, but none is set in the plugin');
    }
    reply = await get(host, uri, timeoutMs, { Authorization: digestHeader(reply.challenge, uri, password) });
    if (reply.status === 401) {
      throw new WrongPasswordError();
    }
  }
  if (reply.status === 429) {
    throw new Error('the Shelly is refusing logins for a while after too many wrong passwords');
  }
  if (reply.status !== 200) {
    throw new Error(`the Shelly answered ${reply.status}: ${reply.body.slice(0, 200)}`);
  }
  return reply.body;
}

/** Switches a relay on for `pulseSeconds`; the Shelly switches it off by itself. */
export async function pulseRelay(host: string, password: string, switchId: number, pulseSeconds: number): Promise<void> {
  await call(host, password, `/rpc/Switch.Set?id=${switchId}&on=true&toggle_after=${pulseSeconds}`, COMMAND_TIMEOUT_MS);
}

/** Switches a relay off. */
export async function switchRelayOff(host: string, password: string, switchId: number): Promise<void> {
  await call(host, password, `/rpc/Switch.Set?id=${switchId}&on=false`, COMMAND_TIMEOUT_MS);
}

/** Asks the Shelly whether a relay is on. */
export async function isRelayOn(host: string, password: string, switchId: number): Promise<boolean> {
  const body = await call(host, password, `/rpc/Switch.GetStatus?id=${switchId}`, STATUS_TIMEOUT_MS);
  let output: unknown;
  try {
    output = JSON.parse(body)?.output;
  } catch {
    // Handled below, like any other answer without a relay state.
  }
  if (typeof output !== 'boolean') {
    throw new Error('the Shelly did not say whether the relay is on');
  }
  return output;
}
