import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import * as jsxRuntime from "react/jsx-runtime";
import ts from "typescript";

function createHarness() {
  const published = [];
  const clients = [];
  const env = { MQTT_URL: "mqtts://test" };
  let denied = null;
  let report = { payload: '["Home","Guest"]' };
  class Client extends EventEmitter {
    subscribe(topic, options, callback) {
      assert.equal(topic, "esp32/wifi/saved");
      assert.equal(options.qos, 0);
      setImmediate(() => {
        if (report.rejected) {
          callback(null, [{ topic, qos: 128 }]);
        } else {
          // A retained report can arrive before the subscription callback.
          this.emit("message", topic, Buffer.from(report.payload));
          callback(null, [{ topic, qos: 0 }]);
        }
      });
    }
    async endAsync(force) { this.closed = force; }
  }
  const modules = {
    mqtt: { connectAsync: async () => { const client = new Client(); clients.push(client); return client; } },
    "@/lib/auth": { requireCommandAccess: async () => denied },
    "@/lib/mqtt-command": { publishMqttCommand: async (topic, value, retain) => published.push({ topic, value, retain }) },
  };
  const source = readFileSync(new URL("../app/settings/actions.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText;
  const exports = {};
  runInNewContext(compiled, {
    exports, Buffer, setTimeout, clearTimeout, process: { env },
    console: { error: () => {} },
    require: name => {
      assert.ok(Object.hasOwn(modules, name), `Unexpected module: ${name}`);
      return modules[name];
    },
  });
  return { actions: exports, published, clients, env, setDenied: value => { denied = value; }, setReport: value => { report = value; } };
}

test("Wi-Fi commands validate inputs and never retain credentials or removal commands", async () => {
  const { actions, published, env } = createHarness();
  assert.equal((await actions.addWifiNetwork("Home", "password;123")).ok, true);
  assert.equal(published[0].topic, "esp32/wifi/add");
  assert.equal(published[0].value, JSON.stringify({ ssid: "Home", pass: "password;123" }));
  assert.equal(published[0].retain, false);
  assert.equal((await actions.addWifiNetwork("Home", "")).ok, false);
  assert.equal((await actions.addWifiNetwork("Home", "1234567")).ok, false);
  assert.equal((await actions.addWifiNetwork("Home", "12345678")).ok, true);
  assert.equal((await actions.addWifiNetwork("Home", "a".repeat(64))).ok, false);
  assert.equal((await actions.addWifiNetwork("é".repeat(17), "password")).ok, false);
  assert.equal((await actions.addWifiNetwork("Home", "short")).ok, false);
  assert.equal((await actions.addWifiNetwork("x".repeat(32), "a".repeat(25))).ok, true);
  assert.equal((await actions.addWifiNetwork("x".repeat(32), "a".repeat(26))).ok, false);
  env.MQTT_URL = "mqtt://test";
  assert.equal((await actions.addWifiNetwork("Home", "password")).ok, false);
  assert.equal((await actions.forgetWifiNetwork("all")).ok, false);
  assert.equal((await actions.forgetWifiNetwork(" Home ")).ok, false);
  assert.equal((await actions.forgetWifiNetwork("Home")).ok, true);
  assert.equal((await actions.forgetAllWifiNetworks()).ok, true);
  assert.equal(published.length, 5);
  assert.equal(published[3].topic, "esp32/wifi/forget");
  assert.equal(published[3].value, "Home");
  assert.equal(published[3].retain, false);
  assert.equal(published[4].value, "all");
  assert.equal(published[4].retain, false);
});

test("saved network report is validated and the subscription is closed", async () => {
  const { actions, clients, setReport } = createHarness();
  const result = await actions.getSavedWifiNetworks();
  assert.equal(result.ok, true);
  assert.deepEqual(Array.from(result.networks), ["Home", "Guest"]);
  assert.equal(clients[0].closed, true);
  setReport({ payload: "[]" });
  assert.equal((await actions.getSavedWifiNetworks()).networks.length, 0);
  setReport({ payload: '["Home",123]' });
  assert.equal((await actions.getSavedWifiNetworks()).ok, false);
  assert.equal(clients[2].closed, true);
  setReport({ rejected: true });
  assert.equal((await actions.getSavedWifiNetworks()).ok, false);
  assert.equal(clients[3].closed, true);
});

test("Wi-Fi settings actions require command access", async () => {
  const { actions, published, clients, setDenied } = createHarness();
  setDenied({ ok: false, error: "Login required" });
  assert.equal((await actions.addWifiNetwork("Home", "password")).error, "Login required");
  assert.equal((await actions.forgetWifiNetwork("Home")).error, "Login required");
  assert.equal((await actions.forgetAllWifiNetworks()).error, "Login required");
  assert.equal((await actions.getSavedWifiNetworks()).error, "Login required");
  assert.equal(published.length, 0);
  assert.equal(clients.length, 0);
});

test("the UI requires a password and confirmation before removing networks", async () => {
  const states = [];
  let stateIndex = 0;
  const react = {
    useState(initial) {
      const index = stateIndex++;
      if (!(index in states)) states[index] = initial;
      return [states[index], value => { states[index] = typeof value === "function" ? value(states[index]) : value; }];
    },
    useRef(initial) {
      const index = stateIndex++;
      if (!(index in states)) states[index] = { current: initial };
      return states[index];
    },
  };
  const calls = [];
  const actions = {
    forgetWifiNetwork: async value => { calls.push(value); return { ok: true }; },
    forgetAllWifiNetworks: async () => { calls.push("all"); return { ok: true }; },
    getSavedWifiNetworks: async () => ({ ok: true, networks: ["Guest"] }),
  };
  const source = readFileSync(new URL("../app/settings/WifiSettings.tsx", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  const exports = {};
  runInNewContext(compiled, { exports, require: name => {
    if (name === "react") return react;
    if (name === "react/jsx-runtime") return jsxRuntime;
    if (name === "./actions") return actions;
    if (name === "next/link" || name === "../components/Icon" || name === "./AccessPasswordSettings") return { __esModule: true, default: () => null };
    throw new Error(`Unexpected module: ${name}`);
  } });
  function render() { stateIndex = 0; return exports.default(); }
  function find(node, predicate) {
    if (Array.isArray(node)) return node.map(child => find(child, predicate)).find(Boolean);
    if (!node || !node.props) return null;
    if (predicate(node)) return node;
    return find(node.props.children, predicate);
  }
  const button = (root, label) => find(root, node => node.type === "button" && node.props.children === label);
  let root = render();
  const grid = find(root, node => node.props.className === "settings-grid");
  assert.deepEqual(Array.from(grid.props.children.slice(0, 3), section => section.props["aria-labelledby"]), [
    "wifi-add-title", "wifi-forget-title", "wifi-saved-title",
  ]);
  assert.equal(find(root, node => node.type === "input" && node.props.id === "wifi-password").props.required, true);
  find(root, node => node.type === "input" && node.props.id === "wifi-forget").props.onChange({ target: { value: "Home" } });
  root = render();
  find(root, node => node.type === "form" && find(node, child => child.type === "input" && child.props.id === "wifi-forget")).props.onSubmit({ preventDefault() {} });
  root = render();
  assert.ok(button(root, "Confirm removal"));
  assert.equal(calls.length, 0);
  button(root, "Cancel").props.onClick();
  root = render();
  assert.ok(!button(root, "Confirm removal"));
  find(root, node => node.type === "form" && find(node, child => child.type === "input" && child.props.id === "wifi-forget")).props.onSubmit({ preventDefault() {} });
  root = render();
  button(root, "Confirm removal").props.onClick();
  await new Promise(setImmediate);
  assert.deepEqual(calls, ["Home"]);
  root = render();
  button(root, "Forget all…").props.onClick();
  root = render();
  assert.deepEqual(calls, ["Home"]);
  button(root, "Confirm removal").props.onClick();
  await new Promise(setImmediate);
  assert.deepEqual(calls, ["Home", "all"]);
  root = render();
  assert.ok(!button(root, "Confirm removal"));
  button(root, "Load saved networks").props.onClick();
  await new Promise(setImmediate);
  root = render();
  let focused = false;
  find(root, node => node.type === "input" && node.props.id === "wifi-forget").props.ref.current = { focus() { focused = true; } };
  button(root, "Select for removal").props.onClick();
  root = render();
  assert.equal(focused, true);
  assert.equal(find(root, node => node.type === "input" && node.props.id === "wifi-forget").props.value, "Guest");
  assert.deepEqual(calls, ["Home", "all"]);
});
