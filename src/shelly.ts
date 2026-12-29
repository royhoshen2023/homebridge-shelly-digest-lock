import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';

const TIMEOUT_MS = 3000;
/** Shelly devices have one fixed user. */
const USERNAME = 'admin';

interface Reply {
  status: number;
  challenge: string;
  body: string;
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

function get(host: string, uri: string, headers: http.OutgoingHttpHeaders = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const fail = (error: Error) => reject(error.name === 'AbortError' || error.name === 'TimeoutError'
      ? new Error(`no answer from ${host} within ${TIMEOUT_MS / 1000} seconds`)
      : error);
    const request = http.get(`http://${host}${uri}`, { headers, agent: false, signal: AbortSignal.timeout(TIMEOUT_MS) }, response => {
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

/**
 * Switches a relay on for `pulseSeconds`; the Shelly switches it off by itself.
 *
 * Without a password on the device the first request is enough. Otherwise the device refuses it
 * with a one-time nonce, and the second request carries the answer. Every pulse asks for a new
 * nonce, so an expired one never has to be handled.
 */
export async function pulseRelay(host: string, password: string, switchId: number, pulseSeconds: number): Promise<void> {
  const uri = `/rpc/Switch.Set?id=${switchId}&on=true&toggle_after=${pulseSeconds}`;
  let reply = await get(host, uri);
  if (reply.status === 401) {
    if (!password) {
      throw new Error('the Shelly needs a password, but none is set in the plugin');
    }
    reply = await get(host, uri, { Authorization: digestHeader(reply.challenge, uri, password) });
    if (reply.status === 401) {
      throw new Error('wrong Shelly password');
    }
  }
  if (reply.status === 429) {
    throw new Error('the Shelly is refusing logins for a while after too many wrong passwords');
  }
  if (reply.status !== 200) {
    throw new Error(`the Shelly answered ${reply.status}: ${reply.body.slice(0, 200)}`);
  }
}
