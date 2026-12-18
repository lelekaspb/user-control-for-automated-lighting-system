import { createHmac, pbkdf2Sync, randomBytes, timingSafeEqual } from "node:crypto";
import mqtt, { type MqttClient } from "mqtt";

const REQUEST_TOPIC = "esp32/auth/request";
const RESPONSE_PREFIX = "esp32/auth/response/";
const STATE_REQUEST_TOPIC = "esp32/state/request";
const STATE_RESPONSE_PREFIX = "esp32/state/response/";
const RESPONSE_TIMEOUT_MS = 10000;

// A fresh request ID and challenge prevent response replay.
async function requestDeviceResponse(requestTopic: string, responsePrefix: string): Promise<{ request: string; response: string }> {
  const url = process.env.MQTT_URL;
  if (!url) throw new Error("MQTT_URL is not configured");
  const id = randomBytes(16).toString("hex");
  const challenge = randomBytes(32).toString("hex");
  const request = `${id}|${challenge}`;
  const responseTopic = responsePrefix + id;

  let client: MqttClient | undefined;
  try {
    client = await mqtt.connectAsync(url, {
      username: process.env.MQTT_USERNAME,
      password: process.env.MQTT_PASSWORD,
      connectTimeout: RESPONSE_TIMEOUT_MS,
      reconnectPeriod: 0,
    });
    const connectedClient = client;
    const response = await new Promise<string>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error("Device did not respond"));
      }, RESPONSE_TIMEOUT_MS);
      function cleanup() {
        clearTimeout(timer);
        connectedClient.removeListener("error", onError);
        connectedClient.removeListener("message", onMessage);
      }
      function onError(error: Error) {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      }
      function onMessage(topic: string, payload: Buffer, packet: { retain: boolean }) {
        if (topic !== responseTopic || packet.retain) return;
        if (payload.length > 256) return onError(new Error("Device response too large"));
        settled = true;
        cleanup();
        resolve(payload.toString("utf8"));
      }
      connectedClient.once("error", onError);
      connectedClient.on("message", onMessage);
      connectedClient.subscribe(responseTopic, { qos: 0 }, (error, granted) => {
        if (settled) return;
        if (error) return onError(error);
        if (!granted?.some((entry) => entry.topic === responseTopic && entry.qos !== 128)) {
          return onError(new Error("Device response subscription was rejected"));
        }
        connectedClient.publish(requestTopic, request, { qos: 0, retain: false }, (publishError) => {
          if (publishError) onError(publishError);
        });
      });
    });
    return { request, response };
  } finally {
    if (client) await client.endAsync(true);
  }
}

async function requestDeviceChallenge(): Promise<{ request: string; saltHex: string; macHex: string }> {
  const { request, response } = await requestDeviceResponse(REQUEST_TOPIC, RESPONSE_PREFIX);
  if (!/^[0-9a-f]{32}\|[0-9a-f]{64}$/.test(response)) {
    throw new Error("Invalid device authentication response");
  }
  const [saltHex, macHex] = response.split("|");
  return { request, saltHex, macHex };
}

function verifyChallenge(key: Buffer, request: string, macHex: string): boolean {
  const expected = createHmac("sha256", key).update(`login|${request}`).digest();
  return timingSafeEqual(expected, Buffer.from(macHex, "hex"));
}

// The device proves possession of the password-derived key without receiving the password.
export async function authenticateDevice(password: string): Promise<Buffer | null> {
  const { request, saltHex, macHex } = await requestDeviceChallenge();
  const key = pbkdf2Sync(password, Buffer.from(saltHex, "hex"), 10000, 32, "sha256");
  return verifyChallenge(key, request, macHex) ? key : null;
}

export async function verifyDeviceKey(key: Buffer): Promise<boolean> {
  const { request, macHex } = await requestDeviceChallenge();
  return verifyChallenge(key, request, macHex);
}

export async function readLightingState(key: Buffer): Promise<{ color: string; brightness: number; brightnessRaw: number; threshold: number; ldrEnabled: boolean | null }> {
  const { request, response } = await requestDeviceResponse(STATE_REQUEST_TOPIC, STATE_RESPONSE_PREFIX);
  const match = /^(\d{1,3}),(\d{1,3}),(\d{1,3})\|(\d{1,3})\|(\d{1,4})(?:\|([01]))?\|([0-9a-f]{64})$/.exec(response);
  if (!match) throw new Error("Invalid lighting state response");
  const [, red, green, blue, brightness, threshold, ldrEnabled, macHex] = match;
  const values = [red, green, blue, brightness, threshold].map(Number);
  if (values.slice(0, 4).some(value => value > 255) || values[4] > 3995) {
    throw new Error("Invalid lighting state values");
  }
  const payload = `${red},${green},${blue}|${brightness}|${threshold}${ldrEnabled === undefined ? "" : `|${ldrEnabled}`}`;
  const expected = createHmac("sha256", key).update(`state|${request}|${payload}`).digest();
  if (!timingSafeEqual(expected, Buffer.from(macHex, "hex"))) {
    throw new Error("Lighting state authentication failed");
  }
  return {
    color: `#${values.slice(0, 3).map(value => value.toString(16).padStart(2, "0")).join("")}`,
    brightness: Math.round(values[3] * 100 / 255),
    brightnessRaw: values[3],
    threshold: values[4],
    ldrEnabled: ldrEnabled === undefined ? null : ldrEnabled === "1",
  };
}
