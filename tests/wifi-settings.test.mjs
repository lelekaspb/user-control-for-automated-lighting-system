import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import * as crypto from "node:crypto";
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
  let currentReport = { payload: '{"ssid":"Home"}' };
  let switchResult = "connected";
  const key = Buffer.alloc(32, 42);
  class Client extends EventEmitter {
    subscribe(topic, options, callback) {
      assert.equal(options.qos, 0);
      if (topic.startsWith("esp32/wifi/result/") && switchResult === "late-subscription") {
        setTimeout(() => callback(null, [{ topic, qos: 0 }]), 60);
        return;
      }
      setImmediate(() => {
        const selected = topic === "esp32/wifi/saved" ? report : currentReport;
        if (topic.startsWith("esp32/wifi/result/")) {
          callback(null, [{ topic, qos: 0 }]);
        } else if (selected.rejected) {
          callback(null, [{ topic, qos: 128 }]);
        } else {
          // A retained report can arrive before the subscription callback.
          this.emit("message", topic, Buffer.from(selected.payload));
          callback(null, [{ topic, qos: 0 }]);
        }
      });
    }
    async endAsync(force) { this.closed = force; }
  }
  const modules = {
    "node:crypto": crypto,
    mqtt: { connectAsync: async () => { const client = new Client(); clients.push(client); return client; } },
    "@/lib/auth": { requireCommandAccess: async () => denied, getDeviceKey: async () => Buffer.from(key) },
    "@/lib/mqtt-command": { publishMqttCommand: async (topic, value, retain) => {
      published.push({ topic, value, retain });
      if (topic !== "esp32/wifi/connect" || switchResult === "none") return;
      const request = JSON.parse(value);
      const { id } = request;
      const ssid = Buffer.from(request.ssid, "base64").toString("utf8");
      const responseTopic = `esp32/wifi/result/${id}`;
      const resultSsid = switchResult === "connected" ? ssid : "Home";
      const mac = crypto.createHmac("sha256", key).update(`${responseTopic}|${switchResult}|${resultSsid}`).digest("hex");
      setImmediate(() => {
        const client = clients.at(-1);
        const forged = { status: "connected", ssid, mac: "0".repeat(64) };
        const retainedMac = crypto.createHmac("sha256", key).update(`${responseTopic}|connected|${ssid}`).digest("hex");
        client.emit("message", responseTopic, Buffer.from(JSON.stringify(forged)), { retain: false });
        client.emit("message", responseTopic, Buffer.from(JSON.stringify({ ...forged, mac: retainedMac })), { retain: true });
        client.emit("message", responseTopic, Buffer.from(JSON.stringify({ status: switchResult, ssid: resultSsid, mac })), { retain: false });
      });
    } },
  };
  const source = readFileSync(new URL("../app/settings/actions.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText;
  const exports = {};
  runInNewContext(compiled, {
    exports, Buffer, setTimeout: (callback, delay) => setTimeout(callback, delay === 80000 ? 30 : delay), clearTimeout, process: { env },
    console: { error: () => {} },
    require: name => {
      assert.ok(Object.hasOwn(modules, name), `Unexpected module: ${name}`);
      return modules[name];
    },
  });
  return { actions: exports, published, clients, env, setDenied: value => { denied = value; }, setReport: value => { report = value; }, setCurrentReport: value => { currentReport = value; }, setSwitchResult: value => { switchResult = value; } };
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
  assert.equal((await actions.addWifiNetwork("x".repeat(32), "a".repeat(63))).ok, true);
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

test("Wi-Fi add respects the signed payload limit after JSON escaping", async () => {
  const { actions } = createHarness();
  const ssid = "x".repeat(32);
  const fits = '"'.repeat(58) + "a".repeat(5);
  const tooLong = '"'.repeat(59) + "a".repeat(4);
  assert.equal(Buffer.byteLength(JSON.stringify({ ssid, pass: fits })) + 2 + 15 + 64, 255);
  assert.equal(Buffer.byteLength(JSON.stringify({ ssid, pass: tooLong })) + 2 + 15 + 64, 256);
  assert.equal((await actions.addWifiNetwork(ssid, fits)).ok, true);
  assert.equal((await actions.addWifiNetwork(ssid, tooLong)).ok, false);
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
  assert.equal((await actions.getCurrentWifiNetwork()).error, "Login required");
  assert.equal((await actions.connectWifiNetwork("Home")).error, "Login required");
  assert.equal(published.length, 0);
  assert.equal(clients.length, 0);
});

test("current network report is validated and switch results are authenticated", async () => {
  const { actions, published, clients, setCurrentReport, setSwitchResult } = createHarness();
  assert.equal((await actions.getCurrentWifiNetwork()).current, "Home");
  setCurrentReport({ payload: '{"ssid":42}' });
  assert.equal((await actions.getCurrentWifiNetwork()).ok, false);
  assert.equal((await actions.connectWifiNetwork("")).ok, false);
  const result = await actions.connectWifiNetwork("Guest");
  assert.equal(result.ok, true);
  assert.equal(result.current, "Guest");
  assert.equal(published[0].topic, "esp32/wifi/connect");
  assert.equal(published[0].retain, false);
  assert.match(JSON.parse(published[0].value).id, /^[0-9a-f]{32}$/);
  assert.equal(clients.at(-1).closed, true);
  const specialName = 'é;"\\' + "x".repeat(26);
  assert.equal(Buffer.byteLength(specialName), 31);
  assert.equal((await actions.connectWifiNetwork(specialName)).current, specialName);
  assert.equal(Buffer.from(JSON.parse(published[1].value).ssid, "base64").toString(), specialName);
  setSwitchResult("rolled_back");
  const rolledBack = await actions.connectWifiNetwork("Guest");
  assert.equal(rolledBack.ok, false);
  assert.equal(rolledBack.current, "Home");
  assert.match(rolledBack.error, /returned/);
  setSwitchResult("rejected");
  assert.match((await actions.connectWifiNetwork("Guest")).error, /rejected/);
  setSwitchResult("none");
  assert.match((await actions.connectWifiNetwork("Guest")).error, /could not be confirmed/);
  setSwitchResult("late-subscription");
  const before = published.length;
  assert.match((await actions.connectWifiNetwork("Guest")).error, /could not be confirmed/);
  await new Promise(resolve => setTimeout(resolve, 70));
  assert.equal(published.length, before);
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
  const addCalls = [];
  let addSucceeds = false;
  let forgetSucceeds = false;
  const actions = {
    addWifiNetwork: async (name, password) => { addCalls.push([name, password]); return { ok: addSucceeds }; },
    forgetWifiNetwork: async value => { calls.push(value); return { ok: forgetSucceeds }; },
    forgetAllWifiNetworks: async () => { calls.push("all"); return { ok: true }; },
    getSavedWifiNetworks: async () => ({ ok: true, networks: ["Guest", "Home"] }),
    getCurrentWifiNetwork: async () => ({ ok: true, current: "Guest" }),
    connectWifiNetwork: async value => { calls.push(`connect:${value}`); return { ok: true, current: value }; },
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
  assert.ok(find(root, node => node.type === "p" && node.props.children === "Saved networks on your light"));
  assert.equal(find(root, node => node.type === "input" && node.props.id === "wifi-password").props.required, true);
  const input = (root, id) => find(root, node => node.type === "input" && node.props.id === id);
  const form = (root, id) => find(root, node => node.type === "form" && find(node, child => child.type === "input" && child.props.id === id));
  assert.ok(button(root, "Save network"));
  const hint = input(root, "wifi-ssid").props["aria-describedby"];
  assert.ok(find(root, node => node.type === "p" && node.props.id === hint));
  const passwordHint = input(root, "wifi-password").props["aria-describedby"];
  assert.equal(find(root, node => node.type === "p" && node.props.id === passwordHint).props.children, "8–63 characters, as set on your router.");
  input(root, "wifi-ssid").props.onChange({ target: { value: "Home" } });
  input(root, "wifi-password").props.onChange({ target: { value: "password" } });
  root = render();
  form(root, "wifi-ssid").props.onSubmit({ preventDefault() {} });
  await new Promise(setImmediate);
  root = render();
  assert.equal(input(root, "wifi-ssid").props.value, "Home");
  assert.equal(input(root, "wifi-password").props.value, "password");
  addSucceeds = true;
  form(root, "wifi-ssid").props.onSubmit({ preventDefault() {} });
  await new Promise(setImmediate);
  root = render();
  assert.deepEqual(addCalls, [["Home", "password"], ["Home", "password"]]);
  assert.equal(input(root, "wifi-ssid").props.value, "");
  assert.equal(input(root, "wifi-password").props.value, "");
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
  assert.equal(input(root, "wifi-forget").props.value, "Home");
  assert.ok(button(root, "Confirm removal"));
  forgetSucceeds = true;
  button(root, "Confirm removal").props.onClick();
  await new Promise(setImmediate);
  root = render();
  assert.deepEqual(calls, ["Home", "Home"]);
  assert.equal(input(root, "wifi-forget").props.value, "");
  input(root, "wifi-forget").props.onChange({ target: { value: "Other" } });
  root = render();
  button(root, "Forget all…").props.onClick();
  root = render();
  assert.deepEqual(calls, ["Home", "Home"]);
  button(root, "Confirm removal").props.onClick();
  await new Promise(setImmediate);
  assert.deepEqual(calls, ["Home", "Home", "all"]);
  root = render();
  assert.equal(input(root, "wifi-forget").props.value, "");
  assert.ok(!button(root, "Confirm removal"));
  button(root, "Load saved networks").props.onClick();
  await new Promise(setImmediate);
  root = render();
  assert.ok(find(root, node => node.type === "strong" && node.props.children === " (last reported current)"));
  let focused = false;
  find(root, node => node.type === "input" && node.props.id === "wifi-forget").props.ref.current = { focus() { focused = true; } };
  button(root, "Select for removal").props.onClick();
  root = render();
  assert.equal(focused, true);
  assert.equal(find(root, node => node.type === "input" && node.props.id === "wifi-forget").props.value, "Guest");
  assert.deepEqual(calls, ["Home", "Home", "all"]);
  const homeRow = find(root, node => node.type === "li" && find(node, child => child.type === "span" && child.props.children[0] === "Home"));
  const connect = button(homeRow, "Connect…");
  connect.props.onClick();
  root = render();
  assert.ok(button(root, "Confirm connection"));
  assert.deepEqual(calls, ["Home", "Home", "all"]);
  button(root, "Confirm connection").props.onClick();
  await new Promise(setImmediate);
  root = render();
  assert.deepEqual(calls, ["Home", "Home", "all", "connect:Home"]);
  const connectedRow = find(root, node => node.type === "li" && find(node, child => child.type === "span" && child.props.children[0] === "Home"));
  assert.ok(find(connectedRow, node => node.type === "strong" && node.props.children === " (last reported current)"));
});
