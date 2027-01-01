import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { digestHeader, isRelayOn, pulseRelay } from '../../src/shelly.js';
import { FakeShelly } from './fakeShelly.js';

describe('pulseRelay', () => {
  let shelly: FakeShelly;

  beforeEach(async () => {
    shelly = new FakeShelly();
    await shelly.start();
  });
  afterEach(() => shelly.stop());

  test('logs in with the password and switches the relay on once', async () => {
    shelly.password = 'pä:ss "word"';
    await pulseRelay(shelly.host, shelly.password, 0, 0.9);
    assert.deepEqual(shelly.pulses, ['/rpc/Switch.Set?id=0&on=true&toggle_after=0.9']);
    assert.equal(shelly.requests, 2);
  });

  test('needs one request when the Shelly has no password', async () => {
    await pulseRelay(shelly.host, '', 1, 2);
    assert.deepEqual(shelly.pulses, ['/rpc/Switch.Set?id=1&on=true&toggle_after=2']);
    assert.equal(shelly.requests, 1);
  });

  test('explains each failure and does not retry', async () => {
    shelly.password = 'right';
    await assert.rejects(pulseRelay(shelly.host, 'wrong', 0, 0.9), /wrong Shelly password/);
    assert.equal(shelly.requests, 2);
    await assert.rejects(pulseRelay(shelly.host, '', 0, 0.9), /needs a password/);
    shelly.forceStatus = 429;
    await assert.rejects(pulseRelay(shelly.host, 'right', 0, 0.9), /too many wrong passwords/);
    shelly.forceStatus = 500;
    await assert.rejects(pulseRelay(shelly.host, 'right', 0, 0.9), /answered 500: forced/);
    shelly.forceStatus = 401;
    await assert.rejects(pulseRelay(shelly.host, 'right', 0, 0.9), /did not offer SHA-256 digest/);
    assert.deepEqual(shelly.pulses, []);
  });

  test('gives up on a device that does not answer', async () => {
    shelly.silent = true;
    await assert.rejects(pulseRelay(shelly.host, '', 0, 0.9), /no answer from .* within 3 seconds/);
  });
});

test('isRelayOn reads the relay, and fails when there is no clear answer', async () => {
  const shelly = new FakeShelly();
  shelly.password = 'right';
  await shelly.start();
  try {
    assert.equal(await isRelayOn(shelly.host, 'right', 0), false);
    shelly.relayOn = true;
    assert.equal(await isRelayOn(shelly.host, 'right', 0), true);
    assert.deepEqual(shelly.pulses, []);
    shelly.relayOn = undefined as unknown as boolean;
    await assert.rejects(isRelayOn(shelly.host, 'right', 0), /did not say whether the relay is on/);
    shelly.silent = true;
    await assert.rejects(isRelayOn(shelly.host, 'right', 0), /no answer from .* within 2 seconds/);
  } finally {
    await shelly.stop();
  }
});

test('digestHeader builds every field a Shelly needs', () => {
  const header = digestHeader('Digest qop="auth", realm="r", nonce="n", algorithm=SHA-256', '/x', 'p', 'c');
  assert.match(header, /^Digest username="admin", realm="r", nonce="n", uri="\/x", qop=auth, nc=00000001, cnonce="c", response="[0-9a-f]{64}", /);
});
