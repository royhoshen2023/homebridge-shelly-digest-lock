import type { CharacteristicValue, PlatformAccessory, Service } from 'homebridge';

import type { LockConfig } from './config.js';
import type { ShellyDigestLockPlatform } from './platform.js';
import { isRelayOn, pulseRelay, switchRelayOff, WrongPasswordError } from './shelly.js';

/** How often to read the relay. */
const POLL_MS = 30_000;
/** The same, while the lock is unlocked. */
const POLL_UNLOCKED_MS = 2000;

type State = 'locked' | 'unlocked' | 'unknown';

/** One lock in the Home app, backed by one Shelly relay. */
export class LockAccessory {
  private readonly service: Service;
  private timer: NodeJS.Timeout | undefined;
  /** Counts Home app requests, so a slow unlock can't overwrite a newer one. */
  private request = 0;
  /** An unlock keeps showing as unlocked until this time, also when the relay is already off. */
  private unlockedUntil = 0;
  private reading: Promise<boolean> | undefined;
  /** The last command, so that a lock request waits for an unlock that is still being sent. */
  private command: Promise<void> = Promise.resolve();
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

    this.show('unknown');
    void this.refresh();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  private currentState(state: State): number {
    const { LockCurrentState } = this.platform.Characteristic;
    return { locked: LockCurrentState.SECURED, unlocked: LockCurrentState.UNSECURED, unknown: LockCurrentState.UNKNOWN }[state];
  }

  /** HomeKit has no unknown target. The relay is meant to be off unless it was switched on. */
  private targetState(state: State): number {
    const { LockTargetState } = this.platform.Characteristic;
    return state === 'unlocked' ? LockTargetState.UNSECURED : LockTargetState.SECURED;
  }

  private show(state: State): void {
    const { LockCurrentState, LockTargetState } = this.platform.Characteristic;
    this.service.updateCharacteristic(LockTargetState, this.targetState(state));
    this.service.updateCharacteristic(LockCurrentState, this.currentState(state));
  }

  /** Reads the relay. Without an answer the state is unknown, never locked. */
  private async read(): Promise<State> {
    if (Date.now() < this.unlockedUntil) {
      return 'unlocked';
    }
    if (this.passwordRefused) {
      return 'unknown';
    }
    const { request } = this;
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
        // Once, not on every read.
        this.lastReadError = message;
        log.warn(`${name}: can't read the lock state: ${message}`);
      }
      return 'unknown';
    }
    if (request !== this.request) {
      // The relay may have been switched while the Shelly was answering.
      return this.read();
    }
    if (on) {
      this.refreshAfter(POLL_UNLOCKED_MS);
    }
    return on ? 'unlocked' : 'locked';
  }

  private refreshAfter(ms: number): void {
    clearTimeout(this.timer);
    if (!this.stopped) {
      this.timer = setTimeout(() => void this.refresh(), ms);
    }
  }

  /** Reads the state, tells the Home app, and plans the next read. */
  private async refresh(): Promise<void> {
    const { request } = this;
    const state = await this.read();
    if (request !== this.request || this.stopped) {
      // A newer lock or unlock shows its own result and plans the next read.
      return;
    }
    this.show(state);
    this.refreshAfter(state === 'unlocked' ? POLL_UNLOCKED_MS : POLL_MS);
  }

  private async setTarget(value: CharacteristicValue): Promise<void> {
    const request = ++this.request;
    const { log, api, Characteristic } = this.platform;
    const { name, host, password, switchId, pulseSeconds, relockSeconds } = this.config;
    const unlock = value === Characteristic.LockTargetState.UNSECURED;
    clearTimeout(this.timer);

    const command = this.command.then(() => unlock
      ? pulseRelay(host, password, switchId, pulseSeconds)
      : switchRelayOff(host, password, switchId));
    this.command = command.catch(() => undefined);
    try {
      await command;
    } catch (error) {
      this.passwordRefused ||= error instanceof WrongPasswordError;
      log.error(`${name}: ${unlock ? 'unlock' : 'lock'} failed: ${(error as Error).message}`);
      if (request === this.request) {
        // Let the Home app show the error before it gets the real state. Maybe only the answer got lost.
        this.reading = undefined;
        this.refreshAfter(500);
      }
      throw new api.hap.HapStatusError(api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
    }

    log.info(`${name}: ${unlock ? 'unlocked' : 'locked'}`);
    this.passwordRefused = false;
    if (request !== this.request) {
      return;
    }
    this.reading = undefined;
    if (unlock) {
      const ms = Math.max(relockSeconds, pulseSeconds) * 1000;
      this.unlockedUntil = Date.now() + ms;
      this.show('unlocked');
      // A little later, so that `unlockedUntil` has passed.
      this.refreshAfter(ms + 50);
    } else {
      this.unlockedUntil = 0;
      this.show('locked');
      this.refreshAfter(POLL_MS);
    }
  }
}
