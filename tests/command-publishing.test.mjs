import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

test("lighting and Wi-Fi commands publish authenticated payloads with the correct retain flag", async () => {
  const key = Buffer.alloc(32, 42);
  const published = [];
  let networks = [];
  const client = Object.assign(new EventEmitter(), {
    subscribe: (topic, options, callback) => setImmediate(() => callback(null, [{ topic, qos: 0 }])),
    publishAsync: async (topic, payload, options) => {
      published.push({ topic, payload, options });
      if (topic === "esp32/wifi/add") networks = [JSON.parse(payload.split(";")[0]).ssid];
      if (topic === "esp32/wifi/forget") networks = [];
      if (topic === "esp32/wifi/add" || topic === "esp32/wifi/forget") {
        setImmediate(() => client.emit("message", "esp32/wifi/saved", Buffer.from(JSON.stringify(networks)), { retain: false }));
      }
    },
    endAsync: async () => {},
  });
  const modules = {
    mqtt: { connectAsync: async () => client },
    "node:crypto": { createHmac },
    "@/lib/auth": {
      getDeviceKey: async () => Buffer.from(key),
      requireCommandAccess: async () => null,
    },
    "@/lib/device-auth": {},
  };
  const commandSource = readFileSync(new URL("../lib/mqtt-command.ts", import.meta.url), "utf8");
  const commandCompiled = ts.transpileModule(commandSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText;
  const commandExports = {};
  const env = {
    MQTT_URL: "mqtt://test",
    MQTT_COLOR_TOPIC: "esp32/led/color",
    MQTT_BRIGHTNESS_TOPIC: "esp32/led/brightness",
  };
  function load(name) {
    assert.ok(Object.hasOwn(modules, name), `Unexpected module: ${name}`);
    return modules[name];
  }
  runInNewContext(commandCompiled, { exports: commandExports, require: load, process: { env }, console });
  modules["@/lib/mqtt-command"] = commandExports;
  const source = readFileSync(new URL("../app/dashboard/actions.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText;
  const exports = {};
  runInNewContext(compiled, {
    exports,
    require: load,
    process: { env },
    console: { error() {} },
  });
  const wifiSource = readFileSync(new URL("../app/settings/actions.ts", import.meta.url), "utf8");
  const wifiCompiled = ts.transpileModule(wifiSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText;
  const wifiExports = {};
  runInNewContext(wifiCompiled, { exports: wifiExports, require: load, process: { env }, Buffer, console, setTimeout, clearTimeout });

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
  env.MQTT_URL = "mqtts://test";
  assert.equal((await wifiExports.addWifiNetwork("Home", "password")).ok, true);
  assert.equal((await wifiExports.forgetWifiNetwork("Home")).ok, true);
  assert.equal((await wifiExports.forgetAllWifiNetworks()).ok, true);
  assert.equal(published.length, 9);

  for (const [index, expected] of [
    ["esp32/led/color", "255, 128, 1"],
    ["esp32/led/brightness", "128"],
    ["esp32/ldr/threshold", "0"],
    ["esp32/ldr/threshold", "3995"],
    ["esp32/ldr/enabled", "1"],
    ["esp32/ldr/enabled", "0"],
    ["esp32/wifi/add", '{"ssid":"Home","pass":"password"}'],
    ["esp32/wifi/forget", "Home"],
    ["esp32/wifi/forget", "all"],
  ].entries()) {
    const { topic, payload, options } = published[index];
    const [value, counter, signature] = payload.split(";");
    assert.equal(topic, expected[0]);
    assert.equal(value, expected[1]);
    assert.match(counter, /^\d+$/);
    assert.equal(signature, createHmac("sha256", key).update(`${topic}|${value}|${counter}`).digest("hex"));
    assert.equal(options.qos, 1);
    assert.equal(options.retain, index < 4);
  }

  env.MQTT_URL = "";
  assert.equal((await exports.setColor("#ff8001")).error, "Could not confirm the colour was sent. Please try again.");
  assert.equal((await exports.setBrightness(50)).error, "Could not confirm the brightness was sent. Please try again.");
  assert.equal((await exports.setLdrThreshold(100)).error, "Could not confirm the dark level was sent. Please try again.");
  assert.equal((await exports.setLdrEnabled(true)).error, "Could not confirm the automatic lighting setting was sent. Please try again.");
  modules["@/lib/auth"].requireCommandAccess = async () => ({ ok: false, error: "Login required" });
  assert.equal((await exports.setLdrEnabled(true)).error, "Login required");
  assert.equal(published.length, 9);
});
