"use server";

import mqtt, { type MqttClient } from "mqtt";
import { requireCommandAccess } from "@/lib/auth";
import { publishMqttCommand } from "@/lib/mqtt-command";

const SAVED_TOPIC = "esp32/wifi/saved";
const WIFI_CONNECTION_OPTIONS = { connectTimeout: 10000, reconnectPeriod: 0 };

export async function addWifiNetwork(ssid: string, password: string) {
  const denied = await requireCommandAccess();
  if (denied) return denied;
  if (typeof ssid !== "string" || typeof password !== "string" ||
      ssid.includes("\0") || password.includes("\0") ||
      Buffer.byteLength(ssid) < 1 || Buffer.byteLength(ssid) > 32 ||
      Buffer.byteLength(password) < 8 || Buffer.byteLength(password) > 63) {
    return { ok: false, error: "Use a network name of 1–32 bytes and a password of 8–63 bytes." };
  }
  const value = JSON.stringify({ ssid, pass: password });
  // The firmware's 160-byte buffer includes the signed payload and terminator.
  if (Buffer.byteLength(value) + 2 + 15 + 64 > 159) {
    return { ok: false, error: "The network name and password are too long to send together to this firmware." };
  }
  if (!/^(mqtts|wss):\/\//i.test(process.env.MQTT_URL ?? "")) {
    return { ok: false, error: "Your Wi-Fi details cannot be sent securely. Ask your system administrator to enable a secure connection to the device service." };
  }
  try {
    await publishMqttCommand("esp32/wifi/add", value, false, WIFI_CONNECTION_OPTIONS);
    return { ok: true };
  } catch {
    console.error("[mqtt] Wi-Fi add publish failed");
    return { ok: false, error: "Could not publish the Wi-Fi command." };
  }
}

export async function forgetWifiNetwork(ssid: string) {
  const denied = await requireCommandAccess();
  if (denied) return denied;
  if (typeof ssid !== "string" || !ssid || ssid !== ssid.trim() ||
      ssid === "all" || ssid.includes("\0") || Buffer.byteLength(ssid) > 32) {
    return { ok: false, error: "This network name cannot be forgotten individually by the device." };
  }
  try {
    await publishMqttCommand("esp32/wifi/forget", ssid, false, WIFI_CONNECTION_OPTIONS);
    return { ok: true };
  } catch {
    console.error("[mqtt] Wi-Fi forget publish failed");
    return { ok: false, error: "Could not publish the Wi-Fi command." };
  }
}

export async function forgetAllWifiNetworks() {
  const denied = await requireCommandAccess();
  if (denied) return denied;
  try {
    await publishMqttCommand("esp32/wifi/forget", "all", false, WIFI_CONNECTION_OPTIONS);
    return { ok: true };
  } catch {
    console.error("[mqtt] Wi-Fi forget-all publish failed");
    return { ok: false, error: "Could not publish the Wi-Fi command." };
  }
}

export async function getSavedWifiNetworks() {
  const denied = await requireCommandAccess();
  if (denied) return denied;
  const url = process.env.MQTT_URL;
  if (!url) return { ok: false, error: "MQTT is not configured." };

  let client: MqttClient | undefined;
  try {
    client = await mqtt.connectAsync(url, {
      username: process.env.MQTT_USERNAME,
      password: process.env.MQTT_PASSWORD,
      ...WIFI_CONNECTION_OPTIONS,
    });
    const connectedClient = client;
    const networks = await new Promise<string[]>((resolve, reject) => {
      let subscribed = false;
      let received: string[] | undefined;
      const timer = setTimeout(() => finish(new Error("No saved network report received.")), 5000);
      function cleanup() {
        clearTimeout(timer);
        connectedClient.removeListener("error", onError);
        connectedClient.removeListener("message", onMessage);
      }
      function finish(error?: Error) {
        if (error) {
          cleanup();
          reject(error);
        } else if (subscribed && received) {
          cleanup();
          resolve(received);
        }
      }
      function onError(error: Error) { finish(error); }
      function onMessage(topic: string, payload: Buffer) {
        if (topic !== SAVED_TOPIC) return;
        try {
          if (payload.length > 512) throw new Error("Saved network report too large.");
          const value: unknown = JSON.parse(payload.toString("utf8"));
          if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
            throw new Error("Invalid saved network report.");
          }
          received = value;
          finish();
        } catch {
          finish(new Error("Invalid saved network report."));
        }
      }
      connectedClient.once("error", onError);
      connectedClient.on("message", onMessage);
      connectedClient.subscribe(SAVED_TOPIC, { qos: 0 }, (error, granted) => {
        if (error) return finish(error);
        if (!granted?.some((entry) => entry.topic === SAVED_TOPIC && entry.qos !== 128)) {
          return finish(new Error("Saved network subscription was rejected."));
        }
        subscribed = true;
        finish();
      });
    });
    return { ok: true, networks };
  } catch (error) {
    console.error("[mqtt] Could not read saved Wi-Fi networks", error);
    return { ok: false, error: "Could not read a saved network report. The device may not have published one yet." };
  } finally {
    if (client) await client.endAsync(true);
  }
}
