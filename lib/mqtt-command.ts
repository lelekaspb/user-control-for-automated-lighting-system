import mqtt from "mqtt";
import { createHmac } from "node:crypto";
import { getDeviceKey } from "@/lib/auth";

let lastCounter = 0;

export async function publishMqttCommand(
  topic: string | undefined,
  value: string,
  retain: boolean,
  connectionOptions?: { connectTimeout: number; reconnectPeriod: number },
) {
  const url = process.env.MQTT_URL;
  if (!url || !topic) throw new Error("MQTT is not configured in .env");
  lastCounter = Math.max(Date.now(), lastCounter + 1);
  const counter = lastCounter;
  const mac = createHmac("sha256", await getDeviceKey())
    .update(`${topic}|${value}|${counter}`)
    .digest("hex");
  const payload = `${value};${counter};${mac}`;

  const client = await mqtt.connectAsync(url, {
    username: process.env.MQTT_USERNAME,
    password: process.env.MQTT_PASSWORD,
    ...connectionOptions,
  });
  try {
    await client.publishAsync(topic, payload, { qos: 1, retain });
  } finally {
    await client.endAsync();
  }
}
