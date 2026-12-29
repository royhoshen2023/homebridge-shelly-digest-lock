import type { CharacteristicValue, PlatformAccessory, Service } from 'homebridge';

import type { LockConfig } from './config.js';
import type { ShellyDigestLockPlatform } from './platform.js';
import { pulseRelay } from './shelly.js';

/** One lock in the Home app, backed by one Shelly relay. */
export class LockAccessory {
  private readonly service: Service;
  private timer: NodeJS.Timeout | undefined;
  /** Counts Home app requests, so a slow unlock can't overwrite a newer one. */
  private request = 0;

  constructor(
    private readonly platform: ShellyDigestLockPlatform,
    accessory: PlatformAccessory,
    private readonly config: LockConfig,
  ) {
    const { Service, Characteristic } = platform;

    accessory.getService(Service.AccessoryInformation)!
      .setCharacteristic(Characteristic.Manufacturer, 'Shelly')
      .setCharacteristic(Characteristic.Model, 'Digest Lock')
      .setCharacteristic(Characteristic.SerialNumber, `${config.host}-${config.switchId}`);

    this.service = accessory.getService(Service.LockMechanism) || accessory.addService(Service.LockMechanism);
    this.service.setCharacteristic(Characteristic.Name, config.name);
    this.service.getCharacteristic(Characteristic.LockTargetState).onSet(this.setTarget.bind(this));

    // The relay is only ever on for a moment, so after a restart the lock is locked.
    this.show(false);
  }

  stop(): void {
    clearTimeout(this.timer);
  }

  private show(unlocked: boolean): void {
    const { LockCurrentState, LockTargetState } = this.platform.Characteristic;
    this.service.updateCharacteristic(LockTargetState, unlocked ? LockTargetState.UNSECURED : LockTargetState.SECURED);
    this.service.updateCharacteristic(LockCurrentState, unlocked ? LockCurrentState.UNSECURED : LockCurrentState.SECURED);
  }

  private showLockedAfter(ms: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.show(false), ms);
  }

  private async setTarget(value: CharacteristicValue): Promise<void> {
    const request = ++this.request;
    const { log, api, Characteristic } = this.platform;
    const { name, host, password, switchId, pulseSeconds, relockSeconds } = this.config;
    clearTimeout(this.timer);

    if (value === Characteristic.LockTargetState.SECURED) {
      // The relay switches off by itself, so there is nothing to send.
      this.show(false);
      return;
    }

    try {
      await pulseRelay(host, password, switchId, pulseSeconds);
    } catch (error) {
      log.error(`${name}: unlock failed: ${(error as Error).message}`);
      if (request === this.request) {
        // Let the Home app show the error before the lock goes back to locked.
        this.showLockedAfter(500);
      }
      throw new api.hap.HapStatusError(api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
    }

    log.info(`${name}: unlocked`);
    if (request === this.request) {
      this.show(true);
      this.showLockedAfter(Math.max(relockSeconds, pulseSeconds) * 1000);
    }
  }
}
