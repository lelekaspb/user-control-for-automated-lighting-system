"use server";

import { getDeviceKey, requireCommandAccess } from "@/lib/auth";
import { verifyDeviceKey } from "@/lib/device-auth";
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
    return { ok: false, error: "Could not reach the device. It may be offline, or the connection to the service may have failed." };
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
    await publishMqttCommand("esp32/ldr/enabled", enabled ? "1" : "0", true);
    return { ok: true };
  } catch (err) {
    console.error("[mqtt] automatic lighting publish failed", err);
    return { ok: false, error: "Could not reach the broker" };
  }
}
