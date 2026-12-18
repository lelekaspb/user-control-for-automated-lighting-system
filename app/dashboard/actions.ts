"use server";

import mqtt, { type MqttClient } from "mqtt";
import { getAuthMode, getDeviceKey, isLoggedIn, LOGIN_REQUIRED, requireCommandAccess } from "@/lib/auth";
import { readLightingState, verifyDeviceKey } from "@/lib/device-auth";
import { publishMqttCommand } from "@/lib/mqtt-command";

export async function checkDeviceOnline() {
  const denied = await requireCommandAccess();
  if (denied) return denied;
  let key: Buffer;
  try {
    key = await getDeviceKey();
  } catch {
    return { ok: false, error: "Log in to check the device connection." };
  }
  try {
    if (!await verifyDeviceKey(key)) {
      return { ok: false, error: "The device response could not be verified. Try logging in again." };
    }
    return { ok: true };
  } catch (error) {
    console.error("[mqtt] device connection check failed", error);
    return { ok: false, error: "Could not reach the device. Check that your light is powered on and connected to Wi-Fi. The lighting service may also be unavailable." };
  } finally {
    key.fill(0);
  }
}

export async function getLightingState() {
  let key: Buffer;
  try {
    key = await getDeviceKey();
  } catch {
    return { ok: false, error: "Log in to read device settings." };
  }
  try {
    const state = await readLightingState(key);
    return { ok: true, state };
  } catch (error) {
    console.error("[mqtt] Could not read lighting state", error);
    return { ok: false, error: "Could not verify device settings. Check the device connection and firmware." };
  } finally {
    key.fill(0);
  }
}

// Server Actions are public POST endpoints, so validate everything.
export async function setColor(color: string) {
  const denied = await requireCommandAccess();
  if (denied) return denied;
  if (!/^#[0-9a-fA-F]{6}$/.test(color)) return { ok: false, error: "Invalid color" };
  try {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
    await publishMqttCommand(process.env.MQTT_COLOR_TOPIC, `${r}, ${g}, ${b}`, true);
    return { ok: true };
  } catch (err) {
    console.error("[mqtt] color publish failed", err);
    return { ok: false, error: "Could not reach the broker" };
  }
}

export async function setBrightness(brightness: number) {
  const denied = await requireCommandAccess();
  if (denied) return denied;
  if (!Number.isInteger(brightness) || brightness < 0 || brightness > 100) {
    return { ok: false, error: "Invalid brightness" };
  }
  try {
    await publishMqttCommand(process.env.MQTT_BRIGHTNESS_TOPIC, String(Math.round(brightness * 255 / 100)), true);
    return { ok: true };
  } catch (err) {
    console.error("[mqtt] brightness publish failed", err);
    return { ok: false, error: "Could not reach the broker" };
  }
}

export async function setLdrThreshold(threshold: number) {
  const denied = await requireCommandAccess();
  if (denied) return denied;
  if (!Number.isInteger(threshold) || threshold < 0 || threshold > 3995) {
    return { ok: false, error: "Invalid LDR threshold" };
  }
  try {
    await publishMqttCommand("esp32/ldr/threshold", String(threshold), true);
    return { ok: true };
  } catch (err) {
    console.error("[mqtt] LDR threshold publish failed", err);
    return { ok: false, error: "Could not reach the broker" };
  }
}

export async function setLdrEnabled(enabled: boolean) {
  const denied = await requireCommandAccess();
  if (denied) return denied;
  if (typeof enabled !== "boolean") {
    return { ok: false, error: "Invalid automatic lighting setting" };
  }
  try {
    await publishMqttCommand("esp32/ldr/enabled", enabled ? "1" : "0", false);
    return { ok: true };
  } catch (err) {
    console.error("[mqtt] automatic lighting publish failed", err);
    return { ok: false, error: "Could not reach the broker" };
  }
}

const BATTERY_TOPIC = "esp32/battery";
export async function getBatteryStatus() {
  if (getAuthMode() === "protect-all" && !(await isLoggedIn())) {
    return { ok: false, error: LOGIN_REQUIRED };
  }
  const url = process.env.MQTT_URL;
  if (!url) return { ok: false, error: "MQTT is not configured." };

  let client: MqttClient | undefined;
  try {
    client = await mqtt.connectAsync(url, {
      username: process.env.MQTT_USERNAME,
      password: process.env.MQTT_PASSWORD,
      connectTimeout: 10000,
      reconnectPeriod: 0,
    });
    const connectedClient = client;
    const payload = await new Promise<string>((resolve, reject) => {
      let subscribed = false;
      let received: string | undefined;
      const timer = setTimeout(() => finish(new Error("No battery report received.")), 5000);
      function cleanup() {
        clearTimeout(timer);
        connectedClient.removeListener("error", onError);
        connectedClient.removeListener("message", onMessage);
      }
      function finish(error?: Error) {
        if (error) {
          cleanup();
          reject(error);
        } else if (subscribed && received !== undefined) {
          cleanup();
          resolve(received);
        }
      }
      function onError(error: Error) { finish(error); }
      function onMessage(topic: string, message: Buffer) {
        if (topic !== BATTERY_TOPIC) return;
        if (message.length > 256) return finish(new Error("Battery report too large."));
        received = message.toString("utf8");
        finish();
      }
      connectedClient.once("error", onError);
      connectedClient.on("message", onMessage);
      connectedClient.subscribe(BATTERY_TOPIC, { qos: 0 }, (error, granted) => {
        if (error) return finish(error);
        if (!granted?.some(entry => entry.topic === BATTERY_TOPIC && entry.qos !== 128)) {
          return finish(new Error("Battery report subscription was rejected."));
        }
        subscribed = true;
        finish();
      });
    });
    const value: unknown = JSON.parse(payload);
    if (typeof value !== "object" || value === null) throw new Error("Invalid report");
    const timestamp = "timestamp" in value ? value.timestamp : null;
    if (timestamp !== null && (typeof timestamp !== "number" ||
        !Number.isSafeInteger(timestamp) || timestamp <= 0 || timestamp > 253402300799)) {
      throw new Error("Invalid report timestamp");
    }
    const ageMs = timestamp === null ? null : Date.now() - timestamp * 1000;
    const stale = ageMs === null || ageMs > 120000 || ageMs < -60000;
    if ("status" in value && value.status !== "low_voltage" && value.status !== "measured") {
      throw new Error("Invalid battery status");
    }
    if ("status" in value && value.status === "low_voltage") {
      return { ok: true, status: "low_voltage" as const, timestamp, stale };
    }
    if (!("voltage" in value) || !("percent" in value) || !("current_mA" in value) ||
        typeof value.voltage !== "number" || !Number.isFinite(value.voltage) || value.voltage < 0 ||
        typeof value.percent !== "number" || !Number.isInteger(value.percent) || value.percent < 0 || value.percent > 100 ||
        typeof value.current_mA !== "number" || !Number.isFinite(value.current_mA)) {
      throw new Error("Invalid report");
    }
    if (value.voltage < 2.5) {
      return { ok: true, status: "low_voltage" as const, timestamp, stale };
    }
    return { ok: true, status: "measured" as const, voltage: value.voltage, percent: value.percent, currentMa: value.current_mA, timestamp, stale };
  } catch (error) {
    console.error("[mqtt] Could not read battery status", error);
    return { ok: false, error: "Could not read a battery report. Check the device and broker connection." };
  } finally {
    if (client) await client.endAsync(true);
  }
}