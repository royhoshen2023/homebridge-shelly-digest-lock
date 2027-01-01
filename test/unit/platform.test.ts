import { afterEach, beforeEach, describe, test } from 'node:test';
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

  test('locking never switches the relay, and waits until it is off', async () => {
    const { LockCurrentState, LockTargetState } = api.hap.Characteristic;
    launch([lock()]);
    const { current, target } = characteristics();
    await target.handleSetRequest(LockTargetState.UNSECURED);
    shelly.relayOn = true;
    await target.handleSetRequest(LockTargetState.SECURED);
    assert.equal(current.value, LockCurrentState.UNSECURED);
    assert.equal(target.value, LockTargetState.SECURED);

    shelly.relayOn = false;
    await sleep(2300);
    assert.equal(current.value, LockCurrentState.SECURED);
    assert.equal(shelly.pulses.length, 1);
  });

  test('shows a relay that something else switched on', async () => {
    const { LockCurrentState, LockTargetState } = api.hap.Characteristic;
    shelly.relayOn = true;
    launch([lock()]);
    const { current, target } = characteristics();
    const before = shelly.requests;
    const states = await Promise.all([current.handleGetRequest(), target.handleGetRequest()]);
    assert.deepEqual(states, [LockCurrentState.UNSECURED, LockTargetState.UNSECURED]);
    assert.equal(shelly.requests - before, 2, 'one login for both states');

    shelly.relayOn = false;
    await sleep(2300);
    assert.equal(current.value, LockCurrentState.SECURED);
  });

  test('has no state when the Shelly does not give one, and logs that once', async () => {
    const { LockCurrentState } = api.hap.Characteristic;
    launch([lock()]);
    const { current, target } = characteristics();
    shelly.forceStatus = 500;
    await assert.rejects(async () => current.handleGetRequest());
    await assert.rejects(async () => target.handleGetRequest());
    assert.equal(lines.filter(line => line.includes('can\'t read the lock state')).length, 1);

    shelly.forceStatus = 0;
    assert.equal(await current.handleGetRequest(), LockCurrentState.SECURED);
  });

  test('a failed unlock is an error, and a wrong password is not tried again for the state', async () => {
    const { LockCurrentState, LockTargetState } = api.hap.Characteristic;
    launch([lock({ password: 'wrong' })]);
    const { current, target } = characteristics();
    await assert.rejects(async () => target.handleSetRequest(LockTargetState.UNSECURED));
    assert.ok(lines.includes('Front Door: unlock failed: wrong Shelly password'));
    const before = shelly.requests;
    await sleep(600);
    await assert.rejects(async () => current.handleGetRequest());
    assert.equal(shelly.requests, before);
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

  test('a config mistake skips that lock without removing it from the Home app', () => {
    launch([lock()]);
    const cached = registered;
    newApi();
    launch([lock({ host: 'http://192.168.1.50/' })], cached);
    assert.deepEqual(removed, []);
    assert.ok(lines.some(line => /Lock 1 is skipped: host must be only/.test(line)));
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
