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

function parseSavedNetworks(payload: Buffer): string[] {
  if (payload.length > 512) throw new Error("Saved network report too large.");
  const value: unknown = JSON.parse(payload.toString("utf8"));
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    throw new Error("Invalid saved network report.");
  }
  return value;
}

async function publishWifiChange(topic: string, value: string, matches: (networks: string[]) => boolean) {
  const url = process.env.MQTT_URL;
  if (!url) return { ok: false, error: "MQTT is not configured." };
  let client: MqttClient | undefined;
  let publishStarted = false;
  let published = false;
  try {
    client = await mqtt.connectAsync(url, {
      username: process.env.MQTT_USERNAME,
      password: process.env.MQTT_PASSWORD,
      ...WIFI_CONNECTION_OPTIONS,
    });
    const connectedClient = client;
    const networks = await new Promise<string[]>((resolve, reject) => {
      let settled = false;
      let received: string[] | undefined;
      const timer = setTimeout(() => finish(new Error("No updated saved network report received.")), 15000);
      function finish(error?: Error) {
        if (settled || (!error && (!published || received === undefined))) return;
        settled = true;
        clearTimeout(timer);
        connectedClient.removeListener("error", onError);
        connectedClient.removeListener("message", onMessage);
        if (error) reject(error);
        else if (received !== undefined) resolve(received);
      }
      function onError(error: Error) { finish(error); }
      function onMessage(messageTopic: string, payload: Buffer, packet: { retain: boolean }) {
        if (!publishStarted || messageTopic !== SAVED_TOPIC || packet.retain) return;
        try {
          const report = parseSavedNetworks(payload);
          if (matches(report)) {
            received = report;
            finish();
          }
        } catch {
          finish(new Error("Invalid saved network report."));
        }
      }
      connectedClient.once("error", onError);
      connectedClient.on("message", onMessage);
      connectedClient.subscribe(SAVED_TOPIC, { qos: 0 }, (error, granted) => {
        if (settled) return;
        if (error) return onError(error);
        if (!granted?.some((entry) => entry.topic === SAVED_TOPIC && entry.qos !== 128)) {
          return onError(new Error("Saved network subscription was rejected."));
        }
        publishStarted = true;
        publishMqttCommand(topic, value, false, WIFI_CONNECTION_OPTIONS).then(() => {
          published = true;
          finish();
        }).catch(onError);
      });
    });
    return { ok: true, networks };
  } catch (error) {
    console.error("[mqtt] Could not update saved Wi-Fi networks", error);
    return {
      ok: false,
      published,
      error: publishStarted
        ? "The request may have been sent, but the updated list was not received. Refresh the list to check."
        : "Could not send the Wi-Fi request. Please try again.",
    };
  } finally {
    if (client) await client.endAsync(true);
  }
}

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
  return publishWifiChange("esp32/wifi/add", value, networks => networks.includes(ssid));
}

export async function forgetWifiNetwork(ssid: string) {
  const denied = await requireCommandAccess();
  if (denied) return denied;
  if (typeof ssid !== "string" || !ssid || ssid !== ssid.trim() ||
      ssid === "all" || ssid.includes("\0") || Buffer.byteLength(ssid) > 32) {
    return { ok: false, error: "This network name cannot be forgotten individually by the device." };
  }
  return publishWifiChange("esp32/wifi/forget", ssid, networks => !networks.includes(ssid));
}

export async function forgetAllWifiNetworks() {
  const denied = await requireCommandAccess();
  if (denied) return denied;
  return publishWifiChange("esp32/wifi/forget", "all", networks => networks.length === 0);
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
      return { ok: false, status: "rolled_back" as const, current: result.ssid, error: `Couldn't finish connecting to ${ssid}, so your light went back to ${result.ssid || "its previous network"}. Check the password and that the light is within range.` };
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
          received = parseSavedNetworks(payload);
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
