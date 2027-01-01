# Changelog

## 2.0.1

- The Home app now shows the real state of the relay. The plugin reads it at the start, every 30 seconds
  and after a failed command. Before, the lock could show as locked while the relay was on.
- When the Shelly does not answer or refuses the password, the lock state is unknown instead of locked,
  and the log says why.
- Locking now switches the relay off, and shows as locked only when that worked.
- A missing or wrong `locks` setting no longer removes locks from the Home app.
- A lock that is skipped because of a wrong setting now gives an error in the Home app. Before, unlocking
  it did nothing.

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
