import type { CharacteristicValue, PlatformAccessory, Service } from 'homebridge';

import type { LockConfig } from './config.js';
import type { ShellyDigestLockPlatform } from './platform.js';
import { isRelayOn, pulseRelay, WrongPasswordError } from './shelly.js';

/** How often to ask again while the Home app shows the lock as unlocked. */
const RECHECK_MS = 2000;

/** One lock in the Home app, backed by one Shelly relay. */
export class LockAccessory {
  private readonly service: Service;
  private timer: NodeJS.Timeout | undefined;
  /** Counts Home app requests, so a slow unlock can't overwrite a newer one. */
  private request = 0;
  /** An unlock keeps showing as unlocked until this time, also when the relay is already off. */
  private unlockedUntil = 0;
  /** The Home app asked to lock while the relay was still on. */
  private locking = false;
  private reading: Promise<boolean> | undefined;
  /** Reading the state again with a wrong password would make the Shelly block all logins. */
  private passwordRefused = false;
  private lastReadError = '';
  private stopped = false;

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
    this.service.getCharacteristic(Characteristic.LockCurrentState).onGet(async () => this.currentState(await this.read()));
    this.service.getCharacteristic(Characteristic.LockTargetState)
      .onGet(async () => this.targetState(await this.read()))
      .onSet(this.setTarget.bind(this));
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  private currentState(unlocked: boolean): number {
    const { LockCurrentState } = this.platform.Characteristic;
    return unlocked ? LockCurrentState.UNSECURED : LockCurrentState.SECURED;
  }

  private targetState(unlocked: boolean): number {
    const { LockTargetState } = this.platform.Characteristic;
    return unlocked && !this.locking ? LockTargetState.UNSECURED : LockTargetState.SECURED;
  }

  private show(unlocked: boolean): void {
    const { LockCurrentState, LockTargetState } = this.platform.Characteristic;
    this.service.updateCharacteristic(LockTargetState, this.targetState(unlocked));
    this.service.updateCharacteristic(LockCurrentState, this.currentState(unlocked));
  }

  private unreachable(): Error {
    const { hap } = this.platform.api;
    return new hap.HapStatusError(hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
  }

  /** Whether the lock is unlocked. Fails when the Shelly can't tell, so the Home app shows "No Response". */
  private async read(): Promise<boolean> {
    if (Date.now() < this.unlockedUntil) {
      return true;
    }
    if (this.passwordRefused) {
      throw this.unreachable();
    }
    const { log } = this.platform;
    const { name, host, password, switchId } = this.config;
    // The Home app asks for both states at once; one request answers both.
    this.reading ??= isRelayOn(host, password, switchId).finally(() => {
      this.reading = undefined;
    });

    let on: boolean;
    try {
      on = await this.reading;
      this.lastReadError = '';
    } catch (error) {
      this.passwordRefused ||= error instanceof WrongPasswordError;
      const { message } = error as Error;
      if (message !== this.lastReadError) {
        // Once, not every time someone opens the Home app.
        this.lastReadError = message;
        log.warn(`${name}: can't read the lock state: ${message}`);
      }
      throw this.unreachable();
    }
    if (Date.now() < this.unlockedUntil) {
      // Unlocked while the Shelly was answering.
      return true;
    }
    if (on) {
      this.refreshAfter(RECHECK_MS);
    } else {
      this.locking = false;
    }
    return on;
  }

  /** Reads the state later and tells the Home app, which does not ask again by itself. */
  private refreshAfter(ms: number): void {
    clearTimeout(this.timer);
    if (!this.stopped) {
      this.timer = setTimeout(() => void this.refresh(), ms);
    }
  }

  private async refresh(): Promise<void> {
    const { request } = this;
    try {
      const unlocked = await this.read();
      if (request === this.request) {
        this.show(unlocked);
      }
    } catch {
      // read() has logged it. Keep trying, so the lock does not stay shown as unlocked.
      if (request === this.request && !this.passwordRefused) {
        this.refreshAfter(RECHECK_MS * 5);
      }
    }
  }

  private async setTarget(value: CharacteristicValue): Promise<void> {
    const request = ++this.request;
    const { log, Characteristic } = this.platform;
    const { name, host, password, switchId, pulseSeconds, relockSeconds } = this.config;
    clearTimeout(this.timer);

    if (value === Characteristic.LockTargetState.SECURED) {
      // The relay switches off by itself, so there is nothing to switch, only to check.
      this.unlockedUntil = 0;
      this.locking = true;
      let unlocked: boolean;
      try {
        unlocked = await this.read();
      } catch (error) {
        if (request === this.request) {
          this.locking = false;
          this.refreshAfter(RECHECK_MS * 5);
        }
        throw error;
      }
      if (request === this.request) {
        this.show(unlocked);
      }
      return;
    }

    this.locking = false;
    try {
      await pulseRelay(host, password, switchId, pulseSeconds);
    } catch (error) {
      this.passwordRefused ||= error instanceof WrongPasswordError;
      log.error(`${name}: unlock failed: ${(error as Error).message}`);
      if (request === this.request) {
        // Let the Home app show the error before it gets the real state.
        this.refreshAfter(500);
      }
      throw this.unreachable();
    }

    log.info(`${name}: unlocked`);
    this.passwordRefused = false;
    if (request === this.request) {
      const ms = Math.max(relockSeconds, pulseSeconds) * 1000;
      this.unlockedUntil = Date.now() + ms;
      this.show(true);
      // A little later, so that `unlockedUntil` has passed.
      this.refreshAfter(ms + 50);
    }
  }
}
