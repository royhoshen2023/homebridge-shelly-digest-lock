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
    const entries: unknown[] = Array.isArray(this.config.locks) ? this.config.locks : [];
    if (entries.length === 0) {
      this.log.warn('No locks are set up. Add one in the plugin settings.');
    }

    let invalid = false;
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

    if (invalid) {
      // A typo should not make the Home app forget a lock's room and automations.
      return;
    }
    for (const [uuid, accessory] of this.accessories) {
      if (!this.locks.has(uuid)) {
        this.log.info('Removing lock:', accessory.displayName);
        this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
      }
    }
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
