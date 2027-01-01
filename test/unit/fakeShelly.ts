import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

/** A Shelly Gen2 device as far as Switch.Set, Switch.GetStatus and digest login go. */
export class FakeShelly {
  password = '';
  /** Answers every request with this status instead. */
  forceStatus = 0;
  /** Accepts requests but never answers. */
  silent = false;
  /** What Switch.GetStatus says. Tests set it; a pulse does not, but switching off does. */
  relayOn = false;
  requests = 0;
  /** How often the relay was switched off. */
  offs = 0;
  /** URLs that switched the relay on. */
  readonly pulses: string[] = [];
  private readonly nonces = new Set<string>();
  private readonly server = http.createServer((req, res) => this.handle(req, res));

  get host(): string {
    return `127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  start(): Promise<void> {
    return new Promise(resolve => this.server.listen(0, '127.0.0.1', resolve));
  }

  stop(): Promise<void> {
    this.server.closeAllConnections();
    return new Promise(resolve => this.server.close(() => resolve()));
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse): void {
    this.requests++;
    if (this.silent) {
      return;
    }
    if (this.forceStatus) {
      res.writeHead(this.forceStatus).end('forced');
      return;
    }
    if (this.password && !this.authorized(req)) {
      const nonce = randomBytes(24).toString('base64');
      this.nonces.add(nonce);
      res.writeHead(401, {
        'WWW-Authenticate': `Digest qop="auth", realm="shelly1g4-aabbcc", nonce="${nonce}", algorithm=SHA-256`,
      }).end();
      return;
    }
    if (req.url!.startsWith('/rpc/Switch.GetStatus?')) {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ id: 0, output: this.relayOn }));
      return;
    }
    if (req.url!.includes('&on=false')) {
      this.relayOn = false;
      this.offs++;
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"was_on":true}');
      return;
    }
    this.pulses.push(req.url!);
    res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"was_on":false}');
  }

  private authorized(req: http.IncomingMessage): boolean {
    const field = (name: string) => new RegExp(`\\b${name}="?([^",]+)`).exec(req.headers.authorization ?? '')?.[1] ?? '';
    const nonce = field('nonce');
    if (!this.nonces.delete(nonce) || field('username') !== 'admin' || field('uri') !== req.url) {
      return false;
    }
    const expected = sha256([
      sha256(`admin:shelly1g4-aabbcc:${this.password}`), nonce, field('nc'), field('cnonce'), 'auth', sha256(`${req.method}:${req.url}`),
    ].join(':'));
    return field('response') === expected;
  }
}
