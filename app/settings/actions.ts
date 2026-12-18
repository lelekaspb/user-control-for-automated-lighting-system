"use server";

import mqtt, { type MqttClient } from "mqtt";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { getDeviceKey, requireCommandAccess } from "@/lib/auth";
import { publishMqttCommand } from "@/lib/mqtt-command";

const SAVED_TOPIC = "esp32/wifi/saved";
const CURRENT_TOPIC = "esp32/wifi/current";
const CONNECT_TOPIC = "esp32/wifi/connect";
const RESULT_PREFIX = "esp32/wifi/result/";
const WIFI_CONNECTION_OPTIONS = { connectTimeout: 10000, reconnectPeriod: 0 };

export async function addWifiNetwork(ssid: string, password: string) {
  const denied = await requireCommandAccess();
  if (denied) return denied;
  if (typeof ssid !== "string" || typeof password !== "string" ||
      ssid.includes("\0") || password.includes("\0") ||
      Buffer.byteLength(ssid) < 1 || Buffer.byteLength(ssid) > 32 ||
      Buffer.byteLength(password) < 8 || Buffer.byteLength(password) > 63) {
    return { ok: false, error: "Use a network name of 1–32 characters and a password of 8–63 characters. Accented letters and emoji count as more than one." };
  }
  const value = JSON.stringify({ ssid, pass: password });
  // The firmware's 256-byte buffer includes the signed payload and terminator.
  if (Buffer.byteLength(value) + 2 + 15 + 64 > 255) {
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

export async function connectWifiNetwork(ssid: string) {
  const denied = await requireCommandAccess();
  if (denied) return denied;
  if (typeof ssid !== "string" || !ssid || ssid.includes("\0") || Buffer.byteLength(ssid) > 32) {
    return { ok: false, error: "Invalid network name." };
  }
  const url = process.env.MQTT_URL;
  if (!url) return { ok: false, error: "MQTT is not configured." };

  let client: MqttClient | undefined;
  let key: Buffer | undefined;
  try {
    key = await getDeviceKey();
    const deviceKey = key;
    const id = randomBytes(16).toString("hex");
    const topic = RESULT_PREFIX + id;
    client = await mqtt.connectAsync(url, {
      username: process.env.MQTT_USERNAME,
      password: process.env.MQTT_PASSWORD,
      ...WIFI_CONNECTION_OPTIONS,
    });
    const connectedClient = client;
    const result = await new Promise<{ status: string; ssid: string }>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => finish(new Error("Wi-Fi switch confirmation timed out.")), 80000);
      function cleanup() {
        clearTimeout(timer);
        connectedClient.removeListener("error", onError);
        connectedClient.removeListener("message", onMessage);
      }
      function finish(error: Error | null, result?: { status: string; ssid: string }) {
        if (settled) return;
        settled = true;
        cleanup();
        if (error) reject(error);
        else if (result) resolve(result);
      }
      function onError(error: Error) { finish(error); }
      function onMessage(messageTopic: string, payload: Buffer, packet: { retain: boolean }) {
        if (messageTopic !== topic || packet.retain || payload.length > 384) return;
        try {
          const value: unknown = JSON.parse(payload.toString("utf8"));
          if (!value || typeof value !== "object" || !("status" in value) || !("ssid" in value) ||
              !("mac" in value) || typeof value.status !== "string" || typeof value.ssid !== "string" ||
              typeof value.mac !== "string" || !/^[0-9a-f]{64}$/.test(value.mac) ||
              !["connected", "rolled_back", "rejected"].includes(value.status) ||
              Buffer.byteLength(value.ssid) > 32) return;
          const expected = createHmac("sha256", deviceKey)
            .update(`${topic}|${value.status}|${value.ssid}`).digest();
          if (!timingSafeEqual(expected, Buffer.from(value.mac, "hex"))) return;
          if (value.status === "connected" && value.ssid !== ssid) return;
          finish(null, { status: value.status, ssid: value.ssid });
        } catch {
          console.error("[mqtt] Invalid Wi-Fi switch result");
        }
      }
      connectedClient.once("error", onError);
      connectedClient.on("message", onMessage);
      connectedClient.subscribe(topic, { qos: 0 }, (error, granted) => {
        if (settled) return;
        if (error) return onError(error);
        if (!granted?.some((entry) => entry.topic === topic && entry.qos !== 128)) {
          return onError(new Error("Wi-Fi switch result subscription was rejected."));
        }
        publishMqttCommand(CONNECT_TOPIC, JSON.stringify({ id, ssid: Buffer.from(ssid).toString("base64") }), false, WIFI_CONNECTION_OPTIONS)
          .catch(onError);
      });
    });
    if (result.status === "connected") return { ok: true, current: result.ssid };
    if (result.status === "rolled_back") {
      return { ok: false, current: result.ssid, error: "The switch failed; the device returned to its previous network." };
    }
    return { ok: false, current: result.ssid, error: "The device rejected the switch. Refresh the saved network list and try again." };
  } catch (error) {
    console.error("[mqtt] Could not confirm Wi-Fi switch", error);
    return { ok: false, error: "The switch could not be confirmed. The device may still be switching or trying to reconnect." };
  } finally {
    key?.fill(0);
    if (client) await client.endAsync(true);
  }
}

export async function getCurrentWifiNetwork() {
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
    const current = await new Promise<string>((resolve, reject) => {
      let subscribed = false;
      let received: string | undefined;
      const timer = setTimeout(() => finish(new Error("No current network report received.")), 5000);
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
      function onMessage(topic: string, payload: Buffer) {
        if (topic !== CURRENT_TOPIC) return;
        try {
          if (payload.length > 256) throw new Error("Current network report too large.");
          const value: unknown = JSON.parse(payload.toString("utf8"));
          if (!value || typeof value !== "object" || !("ssid" in value) ||
              typeof value.ssid !== "string" || !value.ssid || Buffer.byteLength(value.ssid) > 32) {
            throw new Error("Invalid current network report.");
          }
          received = value.ssid;
          finish();
        } catch {
          finish(new Error("Invalid current network report."));
        }
      }
      connectedClient.once("error", onError);
      connectedClient.on("message", onMessage);
      connectedClient.subscribe(CURRENT_TOPIC, { qos: 0 }, (error, granted) => {
        if (error) return finish(error);
        if (!granted?.some((entry) => entry.topic === CURRENT_TOPIC && entry.qos !== 128)) {
          return finish(new Error("Current network subscription was rejected."));
        }
        subscribed = true;
        finish();
      });
    });
    return { ok: true, current };
  } catch (error) {
    console.error("[mqtt] Could not read current Wi-Fi network", error);
    return { ok: false, error: "Could not read the last reported current network." };
  } finally {
    if (client) await client.endAsync(true);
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
