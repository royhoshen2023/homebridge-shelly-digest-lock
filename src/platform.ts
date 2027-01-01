import type { API, Characteristic, DynamicPlatformPlugin, Logging, PlatformAccessory, PlatformConfig, Service } from 'homebridge';

import { ConfigError, LockConfig, parseLock } from './config.js';
import { LockAccessory } from './platformAccessory.js';
import { PLATFORM_NAME, PLUGIN_NAME } from './settings.js';

/** Keeps one HomeKit lock per entry of `locks` in the config. */
export class ShellyDigestLockPlatform implements DynamicPlatformPlugin {
  public readonly Service: typeof Service;
  public readonly Characteristic: typeof Characteristic;

  /** Accessories restored from the cache, by UUID. */
  private readonly accessories = new Map<string, PlatformAccessory>();
  private readonly locks = new Map<string, LockAccessory>();

  constructor(
    public readonly log: Logging,
    public readonly config: PlatformConfig,
    public readonly api: API,
  ) {
    this.Service = api.hap.Service;
    this.Characteristic = api.hap.Characteristic;

    api.on('didFinishLaunching', () => this.setUpLocks());
    api.on('shutdown', () => this.locks.forEach(lock => lock.stop()));
  }

  /** Called by Homebridge for each accessory it restores from its cache at startup. */
  configureAccessory(accessory: PlatformAccessory): void {
    this.accessories.set(accessory.UUID, accessory);
  }

  private setUpLocks(): void {
    const isList = Array.isArray(this.config.locks);
    const entries: unknown[] = isList ? this.config.locks : [];
    if (!isList && this.config.locks !== undefined) {
      this.log.error('The setting "locks" is not a list, so no lock is set up.');
    } else if (entries.length === 0) {
      this.log.warn('No locks are set up. Add one in the plugin settings.');
    }

    // A typo should not make the Home app forget a lock's room and automations.
    let invalid = !isList;
    entries.forEach((entry, index) => {
      let lock: LockConfig;
      try {
        lock = parseLock(entry);
      } catch (error) {
        if (!(error instanceof ConfigError)) {
          throw error;
        }
        invalid = true;
        this.log.error(`Lock ${index + 1} is skipped: ${error.message}.`);
        return;
      }
      this.setUpLock(lock);
    });

    for (const [uuid, accessory] of this.accessories) {
      if (this.locks.has(uuid)) {
        continue;
      }
      if (invalid) {
        this.disable(accessory);
      } else {
        this.log.info('Removing lock:', accessory.displayName);
        this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
      }
    }
  }

  /** Without this, a saved lock that is not set up would accept an unlock and do nothing. */
  private disable(accessory: PlatformAccessory): void {
    const { LockCurrentState, LockTargetState } = this.Characteristic;
    const fail = () => {
      throw new this.api.hap.HapStatusError(this.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
    };
    const service = accessory.getService(this.Service.LockMechanism);
    service?.updateCharacteristic(LockCurrentState, LockCurrentState.UNKNOWN);
    service?.getCharacteristic(LockCurrentState).onGet(fail);
    service?.getCharacteristic(LockTargetState).onGet(fail).onSet(fail);
    this.log.warn(`${accessory.displayName} stays in the Home app, but does not work until the settings are correct.`);
  }

  private setUpLock(lock: LockConfig): void {
    const uuid = this.api.hap.uuid.generate(`${PLUGIN_NAME}:${lock.host}:${lock.switchId}`);
    if (this.locks.has(uuid)) {
      this.log.error(`${lock.name} is skipped: another lock already uses relay ${lock.switchId} on ${lock.host}.`);
      return;
    }

    const cached = this.accessories.get(uuid);
    const accessory = cached ?? new this.api.platformAccessory(lock.name, uuid, this.api.hap.Categories.DOOR_LOCK);
    // The password stays out of accessory.context, which Homebridge writes to its cache.
    this.locks.set(uuid, new LockAccessory(this, accessory, lock));
    if (cached) {
      this.log.info('Restored lock:', lock.name);
    } else {
      this.log.info('Adding lock:', lock.name);
      this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
    }
  }
}
