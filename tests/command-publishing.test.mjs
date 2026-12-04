import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

test("lighting commands publish authenticated payloads and reject invalid inputs", async () => {
  const key = Buffer.alloc(32, 42);
  const published = [];
  const client = {
    publishAsync: async (topic, payload, options) => published.push({ topic, payload, options }),
    endAsync: async () => {},
  };
  const modules = {
    mqtt: { connectAsync: async () => client },
    "node:crypto": { createHmac },
    "@/lib/auth": {
      getDeviceKey: async () => key,
      requireCommandAccess: async () => null,
    },
  };
  const source = readFileSync(new URL("../app/dashboard/actions.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText;
  const exports = {};
  runInNewContext(compiled, {
    exports,
    require: (name) => {
      assert.ok(Object.hasOwn(modules, name), `Unexpected module: ${name}`);
      return modules[name];
    },
    process: { env: {
      MQTT_URL: "mqtt://test",
      MQTT_COLOR_TOPIC: "esp32/led/color",
      MQTT_BRIGHTNESS_TOPIC: "esp32/led/brightness",
    } },
    console,
  });

  assert.equal((await exports.setColor("#ff8001")).ok, true);
  assert.equal((await exports.setBrightness(50)).ok, true);
  assert.equal((await exports.setLdrThreshold(0)).ok, true);
  assert.equal((await exports.setLdrThreshold(3995)).ok, true);
  assert.equal((await exports.setLdrThreshold(3996)).ok, false);
  assert.equal((await exports.setLdrThreshold(1.5)).ok, false);
  assert.equal((await exports.setLdrEnabled(true)).ok, true);
  assert.equal((await exports.setLdrEnabled(false)).ok, true);
  assert.equal((await exports.setLdrEnabled("false")).ok, false);
  assert.equal((await exports.setLdrEnabled(null)).ok, false);
  assert.equal(published.length, 6);

  for (const [index, expected] of [
    ["esp32/led/color", "255, 128, 1"],
    ["esp32/led/brightness", "128"],
    ["esp32/ldr/threshold", "0"],
    ["esp32/ldr/threshold", "3995"],
    ["esp32/ldr/enabled", "1"],
    ["esp32/ldr/enabled", "0"],
  ].entries()) {
    const { topic, payload, options } = published[index];
    const [value, counter, signature] = payload.split(";");
    assert.equal(topic, expected[0]);
    assert.equal(value, expected[1]);
    assert.match(counter, /^\d+$/);
    assert.equal(signature, createHmac("sha256", key).update(`${topic}|${value}|${counter}`).digest("hex"));
    assert.equal(options.qos, 1);
    assert.equal(options.retain, true);
  }

  modules["@/lib/auth"].requireCommandAccess = async () => ({ ok: false, error: "Login required" });
  assert.equal((await exports.setLdrEnabled(true)).error, "Login required");
  assert.equal(published.length, 6);
});
