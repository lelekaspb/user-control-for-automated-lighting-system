# Lighting control web app

Next.js app for controlling the ESP32 + NeoPixel lighting system over MQTT.

## Package manager: pnpm only

This project uses **pnpm**. Do **not** use `npm install`, `npm i`, `yarn` or `bun`.
They create a different lockfile and leave `pnpm-lock.yaml` out of date, which makes the Vercel build fail
(`ERR_PNPM_OUTDATED_LOCKFILE`). Never create or commit `package-lock.json`, `yarn.lock` or `bun.lock`.

| Task | Command |
|---|---|
| Install dependencies | `pnpm install` |
| Add a dependency | `pnpm add <package>` |
| Add a dev dependency | `pnpm add -D <package>` |
| Remove a dependency | `pnpm remove <package>` |
| Run dev server | `pnpm dev` |
| Build / lint | `pnpm build` / `pnpm lint` |

Always commit `pnpm-lock.yaml` together with any change to `package.json`.

## Getting started

1. `pnpm install`
2. Create a `.env` file in the project root (it is git-ignored):

   ```
   MQTT_URL=mqtts://<broker-host>:8883
   MQTT_USERNAME=<username>
   MQTT_PASSWORD=<password>
   MQTT_COLOR_TOPIC=esp32/led/color
   MQTT_BRIGHTNESS_TOPIC=esp32/led/brightness
   AUTH_MODE=protect-all
   AUTH_SECRET=<random-secret-at-least-32-characters>
   ```

   These are read only on the server. Never prefix them with `NEXT_PUBLIC_`, or they will be exposed to the browser.
3. Generate `AUTH_SECRET` once with
   `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
   Keep it private and unchanged across deployments.
4. `pnpm dev` and open [http://localhost:3000](http://localhost:3000).

## Device login

Set the access password on the ESP32 Wi-Fi setup page. The same password is used
to log in to the app; no device salt or derived key needs to be configured on
the server. The ESP32 must be online and connected to the same MQTT broker when
logging in. The server sends a fresh challenge over MQTT and verifies the
device's response using a key derived from the entered password. The password
is not sent to the ESP32 over MQTT. The derived key is kept in an encrypted,
HTTP-only session cookie and used to sign device commands. Changing the server
secret invalidates existing sessions.

The login topics are `esp32/auth/request` and `esp32/auth/response/<random-id>`;
broker permissions must allow the ESP32 to subscribe to requests and publish
responses, and the web app to do the reverse. Use separate broker credentials
and ACLs so **only the intended ESP32 can publish responses**: otherwise another
broker client can impersonate the device and authorize its own password. This
configuration assumes one device per set of topics. Restrict broker access and
use TLS: someone able to observe challenges can attempt offline password
guessing. Use a strong access password.

The settings page can change the access password while the device is online.
Upload firmware supporting `esp32/auth/change` first. The app verifies the
current password, encrypts the newly derived key and salt under the current
device key, and sends a signed, non-retained command. It then verifies the new
password with a fresh device challenge before updating the current session.
Use HTTPS, a TLS MQTT connection and broker ACLs for `esp32/auth/#`.
If confirmation fails, the change may still have taken effect: try logging in
with the new password, then the old one. Other existing web sessions can view
pages until they expire, but their old keys cannot authenticate device commands.
In `AUTH_MODE=open`, update any configured `DEVICE_KEY_HEX` for other clients.

The settings page can switch the ESP32 to a saved Wi-Fi network. The switch is
temporary: startup still tries saved networks in their existing order. The
saved-network list offers this as a test when the light is in range; success
leaves it on the tested network. After 30 seconds without Wi-Fi and MQTT, the
device attempts to return to its previous network, but reconnecting is not
guaranteed and may take longer. If no saved network works at startup, the setup
portal opens so Wi-Fi can be configured again. The
current-network marker uses the broker's last retained report and may be stale.
The list's displayed time is when the app loaded that report, not when the
device published it. The list loads when the settings page opens. After saving
or forgetting a network, the app waits for a new saved-network report and
updates the list. If no report arrives, the outcome is uncertain; refresh the
list to check. Saving credentials for an existing network name replaces its
password, but does not test it.
While a settings request is pending, the page disables other Wi-Fi and access
password controls. This only coordinates requests in the same page, not other
tabs or clients; a timed-out request may still be in progress on the light.
Upload firmware supporting `esp32/wifi/connect`, `esp32/wifi/current`, and
`esp32/wifi/result/<id>`, and allow these topics in the broker ACLs. The app
waits for a signed device result; a timeout means the result is unknown.

Run the MQTT challenge integration tests with Node.js 24:
`node --test tests/device-auth.test.mjs`.

## Pages

- `/` lists the available components; select one to open its dashboard.
- The sidebar links to the last opened component dashboard, remembered locally
  in the browser. Before one is opened, it links to the component list. If
  browser storage is unavailable, the selection lasts only for the current page session.
- `/dashboard?component=lighting` shows color, brightness and automatic lighting controls (publish to MQTT through server actions). `/dashboard` defaults to lighting for existing links. On opening and when **Refresh** is selected, the app requests an authenticated snapshot of the device's color, brightness, LDR threshold and automatic lighting mode. A verified snapshot confirms the light was reachable at that moment; a failed read does not distinguish an offline device from broker, authorization or network problems. The snapshot is not a live update. Brightness is displayed as an approximate percentage; the snapshot also shows the exact device value from 0 to 255. The device saves these settings across restarts.
- Colour changes update the preview immediately and are sent only when **Apply colour** is selected. Publishing a colour command does not verify that the device applied it.
- Settings reads require the updated firmware and a device key (a logged-in session, or `DEVICE_KEY_HEX` in open mode). The broker must allow the ESP32 to subscribe to `esp32/state/request` and publish to `esp32/state/response/+`, and the web app to do the reverse. Restrict response publishing to the intended device and use TLS.
- The battery card reads the retained `esp32/battery` report every minute. Reports at least three minutes old, from a clock over one minute ahead, or without a timestamp are shown as old or uncertain. Charge percentage is an estimate based on voltage, not a safety monitor; a retained report does not prove that the ESP32 is online. Restrict battery-topic publishing to the intended device using broker ACLs.
- The battery card shows an amber warning for 10–19% charge and red warnings below 10%, with a separate message at 0%. For a report older than ten minutes with under 10% charge, the card says the light has probably switched off; other reports that old indicate it may be offline. The update time comes from the device report.
- Below 2.5 V, the battery card shows a warning instead of charge values. This may indicate no battery, a low battery, or a sensor/wiring problem; voltage alone cannot determine whether a battery is connected.
- The automatic lighting mode buttons publish non-retained `1` or `0` commands to `esp32/ldr/enabled`. Enabled lets the sensor control the strip; disabled keeps the strip off. The button for the last verified mode is disabled, and the app reads the device again after a command. Both buttons are disabled if the mode cannot be verified; update older firmware and refresh settings. The snapshot can become stale if the setting changes elsewhere. Updated firmware saves the mode before applying it and restores it at startup. Remove any older retained message on that topic through the broker, as an accepted retained command can overwrite the restored mode.
- The automatic lighting preview uses the last verified dark level and simulates sensor readings and the device's 100-point hysteresis. Its marker shows that level, not an unsaved selection. It reflects the last verified disabled mode and does not read the sensor or control the device. Saving a dark level requests a fresh device snapshot to verify the applied setting.
- `/settings` manages the Wi-Fi topics. Add and forget commands are signed and published without retain; the saved list is the broker's last retained report and may be stale or untrusted. Publishing does not confirm that the ESP32 accepted a command or can connect to a network.

To add a component, create its dashboard and register its unique URL-safe ID,
name, description, icon and dashboard component in `app/dashboard/components.ts`.
The registry supplies both the home-page card and the dashboard selection.
Unknown IDs and repeated `component` query parameters are rejected. Only register components that
are ready for users; the registry does not discover devices automatically.

Wi-Fi passwords are sent through the MQTT broker (a signature does not encrypt
them). Use HTTPS for the app, `mqtts://` or `wss://` for the server-to-broker
connection, TLS for the ESP32-to-broker connection, a trusted broker, and ACLs
that restrict access to `esp32/wifi/#`. Wi-Fi settings and the saved list require
command access. The web app limits signed Wi-Fi messages to 255 bytes to fit the
firmware's buffer, so some otherwise valid SSID/password combinations containing
JSON-escaped characters cannot be sent together. A Wi-Fi password must be
8–63 bytes; open networks are not supported.
Removing the last usable network can require the device's setup portal after a
restart. Because the firmware treats `all` specially and trims names, an SSID
named `all` or with leading/trailing whitespace cannot be forgotten individually.

## Deploy on Vercel

Vercel detects `pnpm-lock.yaml` and installs with pnpm. Add the `MQTT_*`,
`AUTH_MODE` and `AUTH_SECRET` variables under Project Settings → Environment
Variables, since `.env` is not deployed. The secret and broker settings are
one-time deployment configuration; the device password is not an environment
variable.
