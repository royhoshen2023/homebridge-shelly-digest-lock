# homebridge-shelly-digest-lock

Open a door from the Apple Home app with a Shelly relay that has a password.

Shelly Gen2 and newer devices only accept a SHA-256 digest login, which HTTP lock plugins often don't
support, so turning the password on makes them fail with `401 Unauthorized`. This plugin does the
login itself. The door shows up as a real **lock**, not a switch.

Tested on a **Shelly 1 Gen4**. Other Gen2 and newer relays should work the same way. If something doesn't
work on yours, please [open an issue](https://github.com/royhoshen2023/homebridge-shelly-digest-lock/issues)
with the model and the lines from the Homebridge log.

This project is not affiliated with or endorsed by Shelly.

## Requirements

- Homebridge 1.8 or later (Homebridge 2 works)
- Node.js 22 (22.12 or later), 24 or 26
- A Shelly Gen2 or newer device with a relay (it must support `Switch.Set` and `Switch.GetStatus`), wired to a door opener
  that opens on a short pulse

## Setup

1. In the Homebridge UI, open **Plugins**, search for `homebridge-shelly-digest-lock` and install it.
2. In the plugin's settings, add a lock with the Shelly's IP address and password. Give the Shelly a
   fixed IP address in your router.
3. Restart Homebridge.

Or in `config.json`:

```json
{
  "platforms": [
    {
      "platform": "ShellyDigestLock",
      "name": "Shelly Digest Lock",
      "locks": [
        {
          "name": "Front Door",
          "host": "192.168.1.50",
          "password": "your Shelly password"
        }
      ]
    }
  ]
}
```

| Setting | Default | |
| --- | --- | --- |
| `name` | `Front Door` | Name in the Home app |
| `host` | | IP address or hostname of the Shelly |
| `password` | | Leave out if the Shelly has none |
| `switchId` | `0` | Relay number |
| `pulseSeconds` | `0.9` | How long the relay stays on |
| `relockSeconds` | `5` | When the Home app shows the lock as locked again |

## Good to know

- **The lock state is the state of the relay.** Locked means that the relay is off. The Shelly can't
  tell whether the door is closed. The plugin reads the relay when it starts, every 30 seconds, and
  when you open the Home app. After an unlock, the Home app shows Unlocked for `relockSeconds`, or
  longer if the relay is still on.
- **Without an answer from the Shelly, the state is unknown**, and the Home app doesn't show Locked.
  The Homebridge log says why.
- **Locking switches the relay off**, and shows Locked only when that worked.
- **The password is stored as plain text** in the Homebridge config, so treat Homebridge backups as
  private. It is never sent over the network or written to the log.
- **Changing the IP address or relay number** makes a new accessory, which you have to add to its room
  and automations again.

## If unlocking fails or the lock state is unknown

| Log line | What to do |
| --- | --- |
| `wrong Shelly password` | Correct the password in the plugin settings and restart Homebridge |
| `the Shelly needs a password` | Enter the password in the plugin settings |
| `refusing logins for a while` | Too many wrong passwords. Correct it, wait, and try again |
| `no answer from …` | Check the IP address, and that Homebridge can reach the Shelly |
| `did not offer SHA-256 digest login` | The device is probably a Gen1 Shelly, which this plugin doesn't support |

## Development

```bash
npm install
npm run lint
npm run build
npm test
```

## License

[Apache-2.0](LICENSE)
