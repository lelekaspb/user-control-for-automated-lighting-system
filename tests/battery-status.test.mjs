import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import * as jsxRuntime from "react/jsx-runtime";
import ts from "typescript";
import { formatTime } from "../lib/format-time.ts";

function createActionsHarness() {
  const now = 1700001000;
  let mode = "report";
  let report = { voltage: 3.85, percent: 58, current_mA: -12.5, timestamp: now };
  let authMode = "protect-all";
  let loggedIn = true;
  const clients = [];
  class Client extends EventEmitter {
    subscribe(topic, options, callback) {
      assert.equal(topic, "esp32/battery");
      assert.equal(options.qos, 0);
      setImmediate(() => {
        if (mode === "error") return this.emit("error", new Error("Connection lost"));
        if (mode === "rejected") return callback(null, [{ topic, qos: 128 }]);
        if (mode === "report") this.emit("message", topic, Buffer.from(JSON.stringify(report)));
        callback(null, [{ topic, qos: 0 }]);
      });
    }
    async endAsync(force) { this.closed = force; }
  }
  const modules = {
    mqtt: { connectAsync: async () => { const client = new Client(); clients.push(client); return client; } },
    "@/lib/auth": { getAuthMode: () => authMode, isLoggedIn: async () => loggedIn, LOGIN_REQUIRED: "Login required" },
    "@/lib/device-auth": {},
    "@/lib/mqtt-command": {},
  };
  const source = readFileSync(new URL("../app/dashboard/actions.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText;
  const exports = {};
  runInNewContext(compiled, {
    exports, Buffer, process: { env: { MQTT_URL: "mqtts://test" } },
    Date: { now: () => now * 1000 },
    setTimeout: (callback, ms) => setTimeout(callback, ms === 5000 ? 20 : ms),
    clearTimeout, console: { error() {} },
    require: name => {
      assert.ok(Object.hasOwn(modules, name), `Unexpected module: ${name}`);
      return modules[name];
    },
  });
  return {
    actions: exports, clients, now,
    setMode: value => { mode = value; },
    setReport: value => { report = value; },
    setAuth: (modeValue, loggedInValue) => { authMode = modeValue; loggedIn = loggedInValue; },
  };
}

test("battery reports distinguish recent, old, missing and future timestamps", async () => {
  const harness = createActionsHarness();
  const { now } = harness;
  const report = { voltage: 3.85, percent: 58, current_mA: -12.5, timestamp: now };
  harness.setReport(report);
  let result = await harness.actions.getBatteryStatus();
  assert.equal(result.ok, true);
  assert.equal(result.voltage, 3.85);
  assert.equal(result.currentMa, -12.5);
  assert.equal(result.stale, false);
  assert.equal(harness.clients[0].closed, true);
  harness.setReport({ ...report, timestamp: now - 120 });
  assert.equal((await harness.actions.getBatteryStatus()).stale, false);
  harness.setReport({ ...report, timestamp: now - 121 });
  assert.equal((await harness.actions.getBatteryStatus()).stale, true);
  harness.setReport({ ...report, timestamp: now + 60 });
  assert.equal((await harness.actions.getBatteryStatus()).stale, false);
  harness.setReport({ ...report, timestamp: now + 61 });
  assert.equal((await harness.actions.getBatteryStatus()).stale, true);
  const { timestamp: ignored, ...legacyReport } = report;
  assert.ok(ignored);
  harness.setReport(legacyReport);
  result = await harness.actions.getBatteryStatus();
  assert.equal(result.timestamp, null);
  assert.equal(result.stale, true);
});

test("low voltage is reported as uncertain without charge values", async () => {
  const harness = createActionsHarness();
  harness.setReport({ status: "low_voltage", timestamp: harness.now });
  let result = await harness.actions.getBatteryStatus();
  assert.equal(result.ok, true);
  assert.equal(result.status, "low_voltage");
  assert.equal(result.stale, false);
  assert.equal(result.voltage, undefined);
  harness.setReport({ status: "low_voltage", timestamp: harness.now - 121 });
  assert.equal((await harness.actions.getBatteryStatus()).stale, true);
  const legacy = { voltage: 2.499, percent: 0, current_mA: 0, timestamp: harness.now };
  harness.setReport(legacy);
  result = await harness.actions.getBatteryStatus();
  assert.equal(result.status, "low_voltage");
  assert.equal(result.percent, undefined);
  harness.setReport({ ...legacy, status: "measured", voltage: 2.5 });
  result = await harness.actions.getBatteryStatus();
  assert.equal(result.status, "measured");
  assert.equal(result.voltage, 2.5);
  harness.setReport({ status: "low_voltage", timestamp: "invalid" });
  assert.equal((await harness.actions.getBatteryStatus()).ok, false);
  harness.setReport({ ...legacy, status: "unknown" });
  assert.equal((await harness.actions.getBatteryStatus()).ok, false);
});

test("battery reports reject invalid data and surface broker and access failures", async () => {
  const harness = createActionsHarness();
  const valid = { voltage: 3.8, percent: 50, current_mA: 10, timestamp: harness.now };
  for (const invalid of [
    { ...valid, percent: 101 }, { ...valid, voltage: -1 }, { ...valid, current_mA: "10" },
    { ...valid, timestamp: "invalid" },
  ]) {
    harness.setReport(invalid);
    assert.equal((await harness.actions.getBatteryStatus()).ok, false);
    assert.equal(harness.clients.at(-1).closed, true);
  }
  for (const mode of ["rejected", "error", "timeout"]) {
    harness.setMode(mode);
    assert.equal((await harness.actions.getBatteryStatus()).ok, false);
    assert.equal(harness.clients.at(-1).closed, true);
  }
  harness.setAuth("protect-all", false);
  const count = harness.clients.length;
  assert.equal((await harness.actions.getBatteryStatus()).error, "Login required");
  assert.equal(harness.clients.length, count);
  harness.setMode("report");
  harness.setReport(valid);
  harness.setAuth("protect-commands", false);
  assert.equal((await harness.actions.getBatteryStatus()).ok, true);
});

test("battery card displays report age and errors without claiming online status", async () => {
  const now = 1700001000;
  const states = [];
  let stateIndex = 0;
  let effect;
  const react = {
    useCallback(callback) { return callback; },
    useState(initial) {
      const index = stateIndex++;
      if (!(index in states)) states[index] = initial;
      return [states[index], value => { states[index] = value; }];
    },
    useRef(initial) { return { current: initial }; },
    useEffect(callback) { effect = callback; },
  };
  let result = { ok: true, status: "measured", voltage: 3.8, percent: 50, currentMa: -10, timestamp: null, stale: true };
  const source = readFileSync(new URL("../app/dashboard/LightControls.tsx", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  const exports = {};
  runInNewContext(compiled, {
    exports, setTimeout: () => 1, clearTimeout() {},
    Date: class extends Date { static now() { return now * 1000; } },
    require: name => {
      if (name === "react") return react;
      if (name === "react/jsx-runtime") return jsxRuntime;
      if (name === "next/link" || name === "../components/Icon") return { __esModule: true, default: () => null };
      if (name === "./thresholdSimulation") return {};
      if (name === "@/lib/format-time") return { formatTime };
      if (name === "./actions") return { getBatteryStatus: async () => result };
      throw new Error(`Unexpected module: ${name}`);
    },
  });
  function find(node, predicate) {
    if (Array.isArray(node)) return node.map(child => find(child, predicate)).find(Boolean);
    if (!node?.props) return null;
    if (predicate(node)) return node;
    return find(node.props.children, predicate);
  }
  function text(node) {
    if (Array.isArray(node)) return node.map(text).join("");
    if (typeof node === "string" || typeof node === "number") return String(node);
    return node?.props ? text(node.props.children) : "";
  }
  const root = exports.default();
  const battery = find(root, node => typeof node.type === "function" && node.type.name === "BatteryStatus");
  states.length = 0;
  function render() { stateIndex = 0; return battery.type(); }
  render();
  const cleanup = effect();
  await new Promise(setImmediate);
  let card = render();
  assert.ok(find(card, node => node.type === "h3" && node.props.children === "Battery"));
  assert.doesNotMatch(text(card), /ESP32/);
  assert.ok(find(card, node => node.type === "strong" && node.props.children.includes(50)));
  assert.match(text(card), /Last update time unavailable\. The device may be offline or out of battery\./);
  assert.match(text(card), /The charge is estimated from the battery voltage/);
  result = { ok: true, status: "measured", voltage: 3.8, percent: 50, currentMa: -10, timestamp: now - 60, stale: false };
  cleanup();
  render();
  let nextCleanup = effect();
  await new Promise(setImmediate);
  card = render();
  assert.match(text(card), /Updated 1 min ago/);
  assert.ok(text(card).includes(new Date((now - 60) * 1000).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })));
  assert.doesNotMatch(text(card), /may be offline/);
  result = { ...result, timestamp: now };
  nextCleanup();
  render();
  nextCleanup = effect();
  await new Promise(setImmediate);
  card = render();
  assert.match(text(card), /Updated just now/);
  result = { ...result, timestamp: now - 7200, stale: true };
  nextCleanup();
  render();
  nextCleanup = effect();
  await new Promise(setImmediate);
  card = render();
  assert.match(text(card), /Last update 2 hours ago.*The device may be offline\./);
  result = { ...result, timestamp: now + 120 };
  nextCleanup();
  render();
  nextCleanup = effect();
  await new Promise(setImmediate);
  card = render();
  assert.match(text(card), /Last update time is in the future/);
  assert.match(text(card), /Check the device clock/);
  for (const [percent, level, message] of [
    [0, "critical", "Battery empty. Charge it to use the light."],
    [1, "critical", "Battery almost empty. The light may switch off soon."],
    [9, "critical", "Battery almost empty. The light may switch off soon."],
    [10, "low", "Battery low. The light needs sun or charging soon."],
    [19, "low", "Battery low. The light needs sun or charging soon."],
    [20, null, null],
    [100, null, null],
  ]) {
    result = { ok: true, status: "measured", voltage: 3.8, percent, currentMa: -10, timestamp: now, stale: false };
    nextCleanup();
    render();
    nextCleanup = effect();
    await new Promise(setImmediate);
    card = render();
    const warning = find(card, node => node.props.className?.includes("battery-warning"));
    if (level) {
      assert.equal(warning.props.className, `battery-warning battery-warning--${level}`);
      assert.equal(text(warning), message);
    } else {
      assert.ok(!warning);
    }
    assert.ok(find(card, node => node.type === "strong" && node.props.children.includes(percent)));
  }
  for (const [percent, level, normalMessage] of [
    [0, "critical", "Battery empty. Charge it to use the light."],
    [9, "critical", "Battery almost empty. The light may switch off soon."],
    [10, "low", "Battery low. The light needs sun or charging soon."],
    [20, null, null],
  ]) {
    for (const ageSeconds of [179, 180, 600, 601]) {
      result = { ...result, percent, timestamp: now - ageSeconds, stale: true };
      nextCleanup();
      render();
      nextCleanup = effect();
      await new Promise(setImmediate);
      card = render();
      const probablySwitchedOff = ageSeconds > 600 && percent < 10;
      const warning = find(card, node => node.props.className?.includes("battery-warning"));
      if (level) {
        assert.equal(warning.props.className, `battery-warning battery-warning--${level}`);
        assert.equal(text(warning), probablySwitchedOff
          ? "Last report showed an almost empty battery. The light has probably switched off."
          : normalMessage);
      } else {
        assert.ok(!warning);
      }
      const content = text(card);
      assert.equal(content.includes("The light has probably switched off."), probablySwitchedOff);
      if (ageSeconds < 180) {
        assert.match(content, /Updated 2 min ago/);
        assert.doesNotMatch(content, /The device may be offline/);
      } else {
        assert.match(content, /Last update/);
        if (!probablySwitchedOff) {
          assert.ok(content.includes(ageSeconds > 600
            ? "The device may be offline."
            : "The device may be offline or out of battery."));
        }
      }
    }
  }
  for (const timestamp of [null, now + 120]) {
    result = { ...result, percent: 9, timestamp, stale: true };
    nextCleanup();
    render();
    nextCleanup = effect();
    await new Promise(setImmediate);
    card = render();
    assert.equal(text(find(card, node => node.props.className === "battery-warning battery-warning--critical")),
      "Battery almost empty. The light may switch off soon.");
    assert.doesNotMatch(text(card), /probably switched off/);
  }
  result = { ok: true, status: "low_voltage", timestamp: now - 601, stale: true };
  nextCleanup();
  render();
  nextCleanup = effect();
  await new Promise(setImmediate);
  card = render();
  assert.match(text(card), /Battery not detected\. Check the battery and wiring\./);
  assert.match(text(card), /The device may be offline\./);
  assert.doesNotMatch(text(card), /probably switched off/);
  result = { ok: true, status: "low_voltage", timestamp: null, stale: true };
  nextCleanup();
  render();
  nextCleanup = effect();
  await new Promise(setImmediate);
  card = render();
  assert.equal(find(card, node => node.props.className === "battery-error battery-warning battery-warning--critical").props.children, "Battery not detected. Check the battery and wiring.");
  assert.ok(!find(card, node => node.props.className === "battery-values"));
  assert.match(text(card), /Last update time unavailable/);
  result = { ok: false, error: "No report" };
  nextCleanup();
  render();
  const errorCleanup = effect();
  await new Promise(setImmediate);
  card = render();
  assert.equal(find(card, node => node.props.className === "battery-error").props.children, "No report");
  errorCleanup();
});
