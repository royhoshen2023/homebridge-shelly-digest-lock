# Changelog

## 2.0.1

- The Home app now shows the real state of the relay. Before, the lock always showed as locked after a
  restart or a failed unlock, even when the Shelly could not be reached.
- When the Shelly can't be reached or refuses the password, the lock shows **No Response**, and the log
  says why.
- The lock shows as unlocked when something else switches the relay on, as soon as the Home app asks.

## 2.0.0

First public version, rebuilt on the
[Homebridge plugin template](https://github.com/homebridge/homebridge-plugin-template) in TypeScript.

- The plugin is now a platform, so one entry in the config can hold several locks.
- Wrong settings and repeated wrong passwords get a clear line in the log.
- The lock never shows as locked while the relay is still on.

**If you installed the 1.0.0 file by hand:** its accessory settings no longer apply. Remove the old
entry from `accessories`, set the lock up again in the plugin settings, and add it to its room and
automations in the Home app again.

## 1.0.0

Never published. A single lock, installed from a file.
