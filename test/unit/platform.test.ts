import { afterEach, beforeEach, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import type { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import type { API, Logging, PlatformAccessory } from 'homebridge';

import { parseLock } from '../../src/config.js';
import registerPlugin from '../../src/index.js';
import { ShellyDigestLockPlatform } from '../../src/platform.js';
import { PLATFORM_NAME, PLUGIN_NAME } from '../../src/settings.js';
import { FakeShelly } from './fakeShelly.js';

// Homebridge does not export its API class; load it by path, as Homebridge itself would.
const { HomebridgeAPI } = await import(new URL('../../../node_modules/homebridge/dist/api.js', import.meta.url).href);

const root = new URL('../../../', import.meta.url);
const readJson = async (name: string) => JSON.parse(await readFile(new URL(name, root), 'utf8'));

describe('ShellyDigestLockPlatform', () => {
  let shelly: FakeShelly;
  let api: API & EventEmitter;
  let registered: PlatformAccessory[];
  let removed: PlatformAccessory[];
  let lines: string[];

  function newApi() {
    // Stops the regular reads of the previous one.
    api?.emit('shutdown');
    api = new HomebridgeAPI();
    api.on('registerPlatformAccessories', (list: PlatformAccessory[]) => registered.push(...list));
    api.on('unregisterPlatformAccessories', (list: PlatformAccessory[]) => removed.push(...list));
  }

  beforeEach(async () => {
    shelly = new FakeShelly();
    shelly.password = 'secret';
    await shelly.start();
    registered = [];
    removed = [];
    lines = [];
    newApi();
  });

  afterEach(async () => {
    api.emit('shutdown');
    await shelly.stop();
  });

  function launch(locks: unknown, cached: PlatformAccessory[] = []) {
    const record = (...args: unknown[]) => void lines.push(args.join(' '));
    const log = { info: record, warn: record, error: record, debug: record } as unknown as Logging;
    const platform = new ShellyDigestLockPlatform(log, { platform: PLATFORM_NAME, locks }, api);
    cached.forEach(accessory => platform.configureAccessory(accessory));
    api.emit('didFinishLaunching');
  }

  /** Waits without timers, so it also works when those are mocked. */
  async function until(done: () => boolean) {
    const end = Date.now() + 5000;
    while (!done()) {
      assert.ok(Date.now() < end, 'waited too long');
      await new Promise(resolve => setImmediate(resolve));
    }
  }

  const lock = (extra = {}) => ({ name: 'Front Door', host: shelly.host, password: 'secret', ...extra });

  function characteristics(accessory = registered[0]) {
    const { Characteristic, Service } = api.hap;
    const service = accessory.getService(Service.LockMechanism)!;
    return {
      current: service.getCharacteristic(Characteristic.LockCurrentState),
      target: service.getCharacteristic(Characteristic.LockTargetState),
    };
  }

  test('unlocks through the Shelly, then shows as locked again', async () => {
    const { LockCurrentState, LockTargetState } = api.hap.Characteristic;
    launch([lock({ relockSeconds: 1 })]);
    const { current, target } = characteristics();
    assert.equal(await current.handleGetRequest(), LockCurrentState.SECURED);

    await target.handleSetRequest(LockTargetState.UNSECURED);
    assert.equal(shelly.pulses.length, 1);
    assert.equal(current.value, LockCurrentState.UNSECURED);
    assert.equal(await current.handleGetRequest(), LockCurrentState.UNSECURED);

    await sleep(1300);
    assert.equal(current.value, LockCurrentState.SECURED);
    assert.equal(target.value, LockTargetState.SECURED);
    assert.equal(shelly.pulses.length, 1);
  });

  test('reads the relay at the start and regularly, and tells the Home app', async () => {
    const { LockCurrentState } = api.hap.Characteristic;
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      launch([lock()]);
      const { current } = characteristics();
      assert.equal(current.value, LockCurrentState.UNKNOWN);
      await until(() => current.value === LockCurrentState.SECURED);

      // Somebody switches the relay on in the Shelly app. Nobody opens the Home app.
      shelly.relayOn = true;
      mock.timers.tick(30_000);
      await until(() => current.value === LockCurrentState.UNSECURED);
      shelly.relayOn = false;
      mock.timers.tick(2000);
      await until(() => current.value === LockCurrentState.SECURED);

      shelly.forceStatus = 500;
      mock.timers.tick(30_000);
      await until(() => current.value === LockCurrentState.UNKNOWN);
      mock.timers.tick(30_000);
      assert.equal(await current.handleGetRequest(), LockCurrentState.UNKNOWN);
      assert.equal(lines.filter(line => /can't read the lock state/.test(line)).length, 1);
    } finally {
      mock.timers.reset();
    }
  });

  test('one login answers both states', async () => {
    const { LockCurrentState, LockTargetState } = api.hap.Characteristic;
    launch([lock()]);
    const { current, target } = characteristics();
    await until(() => current.value === LockCurrentState.SECURED);
    shelly.relayOn = true;
    const before = shelly.requests;
    const states = await Promise.all([current.handleGetRequest(), target.handleGetRequest()]);
    assert.deepEqual(states, [LockCurrentState.UNSECURED, LockTargetState.UNSECURED]);
    assert.equal(shelly.requests - before, 2);
  });

  test('locking switches the relay off, and only then shows as locked', async () => {
    const { LockCurrentState, LockTargetState } = api.hap.Characteristic;
    shelly.relayOn = true;
    launch([lock()]);
    const { current, target } = characteristics();
    await until(() => current.value === LockCurrentState.UNSECURED);

    shelly.forceStatus = 500;
    await assert.rejects(async () => target.handleSetRequest(LockTargetState.SECURED));
    assert.notEqual(current.value, LockCurrentState.SECURED);
    assert.ok(lines.some(line => /lock failed: the Shelly answered 500/.test(line)));

    shelly.forceStatus = 0;
    await target.handleSetRequest(LockTargetState.SECURED);
    assert.equal(shelly.offs, 1);
    assert.equal(shelly.relayOn, false);
    assert.equal(current.value, LockCurrentState.SECURED);
  });

  test('a lock request right after an unlock is sent last and wins', async () => {
    const { LockCurrentState, LockTargetState } = api.hap.Characteristic;
    launch([lock()]);
    const { current, target } = characteristics();
    await Promise.all([target.handleSetRequest(LockTargetState.UNSECURED), target.handleSetRequest(LockTargetState.SECURED)]);
    assert.deepEqual([shelly.pulses.length, shelly.offs], [1, 1]);
    assert.ok(lines.indexOf('Front Door: unlocked') < lines.indexOf('Front Door: locked'));
    assert.equal(current.value, LockCurrentState.SECURED);
    assert.equal(await current.handleGetRequest(), LockCurrentState.SECURED);
  });

  test('a failed unlock is an error, then shows the real state', async () => {
    const { LockCurrentState, LockTargetState } = api.hap.Characteristic;
    launch([lock()]);
    const { current, target } = characteristics();
    await until(() => current.value === LockCurrentState.SECURED);
    shelly.forceStatus = 500;
    await assert.rejects(async () => target.handleSetRequest(LockTargetState.UNSECURED));
    // Only the answer got lost: the relay did switch on.
    shelly.forceStatus = 0;
    shelly.relayOn = true;
    await until(() => current.value === LockCurrentState.UNSECURED);
  });

  test('a wrong password is not tried again for the state', async () => {
    const { LockCurrentState, LockTargetState } = api.hap.Characteristic;
    launch([lock({ password: 'wrong' })]);
    const { current, target } = characteristics();
    await until(() => lines.some(line => /can't read the lock state: wrong Shelly password/.test(line)));
    const before = shelly.requests;
    assert.equal(await current.handleGetRequest(), LockCurrentState.UNKNOWN);
    assert.equal(shelly.requests, before);
    await assert.rejects(async () => target.handleSetRequest(LockTargetState.UNSECURED));
    assert.ok(lines.includes('Front Door: unlock failed: wrong Shelly password'));
    assert.ok(!lines.some(line => line.includes('secret')));

    shelly.password = 'wrong';
    await target.handleSetRequest(LockTargetState.UNSECURED);
    assert.equal(current.value, LockCurrentState.UNSECURED);
  });

  test('keeps cached locks, removes deleted ones and keeps the password out of the cache', () => {
    launch([lock(), lock({ name: 'Gate', switchId: 1 })]);
    assert.equal(registered.length, 2);
    assert.ok(!JSON.stringify(registered.map(a => a.context)).includes('secret'));

    const cached = registered;
    registered = [];
    newApi();
    launch([lock()], cached);
    assert.equal(registered.length, 0);
    assert.deepEqual(removed.map(a => a.displayName), ['Gate']);
  });

  test('a config mistake never removes a lock, but using it is an error', async () => {
    launch([lock()]);
    const cached = registered;
    for (const locks of [[lock({ host: 'http://192.168.1.50/' })], undefined, { name: 'Front Door' }]) {
      newApi();
      launch(locks, cached);
      assert.deepEqual(removed, []);
      const { current, target } = characteristics(cached[0]);
      await assert.rejects(async () => current.handleGetRequest());
      await assert.rejects(async () => target.handleSetRequest(api.hap.Characteristic.LockTargetState.UNSECURED));
    }
    assert.ok(lines.some(line => /Lock 1 is skipped: host must be only/.test(line)));
    assert.ok(lines.some(line => /"locks" is not a list/.test(line)));
    assert.equal(shelly.pulses.length, 0);

    newApi();
    launch([], cached);
    assert.equal(removed.length, 1);
  });

  test('skips a second lock on the same relay', () => {
    launch([lock(), lock({ name: 'Copy' })]);
    assert.equal(registered.length, 1);
    assert.ok(lines.some(line => /Copy is skipped/.test(line)));
  });
});

test('parseLock fills in the defaults that the settings form shows', async () => {
  const { properties } = (await readJson('config.schema.json')).schema.properties.locks.items;
  const lock = parseLock({ host: ' 192.168.1.50 ' });
  assert.deepEqual(lock, {
    name: properties.name.default, host: '192.168.1.50', password: '', switchId: properties.switchId.default,
    pulseSeconds: properties.pulseSeconds.default, relockSeconds: properties.relockSeconds.default,
  });
  assert.throws(() => parseLock({}), /host is missing/);
  assert.throws(() => parseLock({ host: 'a', pulseSeconds: 60 }), /pulseSeconds must be/);
  assert.throws(() => parseLock({ host: 'a', switchId: 0.5 }), /whole number/);
});

test('names match between the code, package.json and the settings form', async () => {
  assert.equal((await readJson('package.json')).name, PLUGIN_NAME);
  assert.equal((await readJson('config.schema.json')).pluginAlias, PLATFORM_NAME);
  let name = '';
  registerPlugin({ registerPlatform: (platform: string) => {
    name = platform;
  } } as unknown as API);
  assert.equal(name, PLATFORM_NAME);
});
