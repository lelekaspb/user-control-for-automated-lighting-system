import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import * as crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import * as jsxRuntime from "react/jsx-runtime";
import ts from "typescript";
import { formatTime } from "../lib/format-time.ts";

function createHarness() {
  const published = [];
  const clients = [];
  const env = { MQTT_URL: "mqtts://test" };
  let denied = null;
  let report = { payload: '["Home","Guest"]' };
  let currentReport = { payload: '{"ssid":"Home"}' };
  let switchResult = "connected";
  let liveChanges = true;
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
          this.emit("message", topic, Buffer.from(selected.payload), { retain: true });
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
      if (topic === "esp32/wifi/add" || topic === "esp32/wifi/forget") {
        const networks = JSON.parse(report.payload);
        const next = topic === "esp32/wifi/add"
          ? [...new Set([...networks, JSON.parse(value).ssid])]
          : value === "all" ? [] : networks.filter(name => name !== value);
        if (liveChanges) {
          report = { payload: JSON.stringify(next) };
          setImmediate(() => clients.at(-1).emit("message", "esp32/wifi/saved", Buffer.from(report.payload), { retain: false }));
        } else {
          setImmediate(() => {
            const client = clients.at(-1);
            client.emit("message", "esp32/wifi/saved", Buffer.from(JSON.stringify(next)), { retain: true });
            client.emit("message", "esp32/wifi/saved", Buffer.from("[]"), { retain: false });
          });
        }
        return;
      }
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
    exports, Buffer, setTimeout: (callback, delay) => setTimeout(callback, delay === 80000 || delay === 15000 ? 30 : delay), clearTimeout, process: { env },
    console: { error: () => {} },
    require: name => {
      assert.ok(Object.hasOwn(modules, name), `Unexpected module: ${name}`);
      return modules[name];
    },
  });
  return { actions: exports, published, clients, env, setDenied: value => { denied = value; }, setReport: value => { report = value; }, setCurrentReport: value => { currentReport = value; }, setSwitchResult: value => { switchResult = value; }, setLiveChanges: value => { liveChanges = value; } };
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

test("Wi-Fi changes wait for a live matching report and surface unconfirmed requests", async () => {
  const { actions, clients, published, setLiveChanges, setReport } = createHarness();
  const added = await actions.addWifiNetwork("New", "password");
  assert.equal(added.ok, true);
  assert.deepEqual(Array.from(added.networks), ["Home", "Guest", "New"]);
  const removed = await actions.forgetWifiNetwork("New");
  assert.equal(removed.ok, true);
  assert.deepEqual(Array.from(removed.networks), ["Home", "Guest"]);
  assert.deepEqual(Array.from((await actions.forgetAllWifiNetworks()).networks), []);
  setReport({ payload: '["Home"]' });
  setLiveChanges(false);
  const unconfirmed = await actions.addWifiNetwork("Home", "password");
  assert.equal(unconfirmed.ok, false);
  assert.equal(unconfirmed.published, true);
  assert.match(unconfirmed.error, /updated list was not received/);
  assert.equal(clients.at(-1).closed, true);
  setReport({ rejected: true });
  const count = published.length;
  assert.equal((await actions.forgetAllWifiNetworks()).ok, false);
  assert.equal(published.length, count);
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
  assert.equal(rolledBack.status, "rolled_back");
  assert.equal(rolledBack.current, "Home");
  assert.match(rolledBack.error, /connecting to Guest.*went back to Home/);
  assert.match(rolledBack.error, /password.*within range/);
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
  const effects = [];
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
    useCallback(callback) { return callback; },
    useEffect(effect) { effects.push(effect); },
  };
  const calls = [];
  const addCalls = [];
  let addSucceeds = false;
  let addUnconfirmed = false;
  let forgetSucceeds = false;
  let switchResponse = null;
  let passwordResponse = null;
  const passwordCalls = [];
  let savedReads = 0;
  let savedReport = { ok: true, networks: ["Guest", "Home", "all", " Space "] };
  const actions = {
    addWifiNetwork: async (name, password) => { addCalls.push([name, password]); return addUnconfirmed ? { ok: false, published: true, error: "The updated list was not received." } : addSucceeds ? { ok: true, networks: ["Guest", "Home", "all", " Space ", name] } : { ok: false }; },
    forgetWifiNetwork: async value => { calls.push(value); return forgetSucceeds ? { ok: true, networks: ["Guest", "all", " Space "] } : { ok: false }; },
    forgetAllWifiNetworks: async () => { calls.push("all"); return { ok: true, networks: [] }; },
    getSavedWifiNetworks: async () => { savedReads++; return savedReport; },
    getCurrentWifiNetwork: async () => ({ ok: true, current: "Guest" }),
    connectWifiNetwork: async value => { calls.push(`connect:${value}`); return switchResponse ?? { ok: true, current: value }; },
  };
  const source = readFileSync(new URL("../app/settings/WifiSettings.tsx", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  const passwordStates = [];
  let passwordIndex = 0;
  const passwordReact = {
    useState(initial) {
      const index = passwordIndex++;
      if (!(index in passwordStates)) passwordStates[index] = initial;
      return [passwordStates[index], value => { passwordStates[index] = typeof value === "function" ? value(passwordStates[index]) : value; }];
    },
  };
  const passwordSource = readFileSync(new URL("../app/settings/AccessPasswordSettings.tsx", import.meta.url), "utf8");
  const passwordCompiled = ts.transpileModule(passwordSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  const passwordExports = {};
  runInNewContext(passwordCompiled, { exports: passwordExports, require: name => {
    if (name === "react") return passwordReact;
    if (name === "react/jsx-runtime") return jsxRuntime;
    if (name === "../components/Icon") return { __esModule: true, default: () => null };
    if (name === "./password-actions") return { changeAccessPassword: async (...args) => { passwordCalls.push(args); return passwordResponse; } };
    throw new Error(`Unexpected module: ${name}`);
  } });
  const exports = {};
  runInNewContext(compiled, { exports, require: name => {
    if (name === "react") return react;
    if (name === "react/jsx-runtime") return jsxRuntime;
    if (name === "@/lib/format-time") return { formatTime };
    if (name === "./actions") return actions;
    if (name === "./AccessPasswordSettings") return { __esModule: true, default: passwordExports.default };
    if (name === "next/link" || name === "../components/Icon") return { __esModule: true, default: () => null };
    throw new Error(`Unexpected module: ${name}`);
  } });
  function render() { stateIndex = 0; return exports.default(); }
  function find(node, predicate) {
    if (Array.isArray(node)) return node.map(child => find(child, predicate)).find(Boolean);
    if (!node || !node.props) return null;
    if (predicate(node)) return node;
    return find(node.props.children, predicate);
  }
  function text(node) {
    if (Array.isArray(node)) return node.map(text).join("");
    if (typeof node === "string" || typeof node === "number") return String(node);
    return node?.props ? text(node.props.children) : "";
  }
  function renderPassword(root) {
    passwordIndex = 0;
    const component = find(root, node => node.type === passwordExports.default);
    return passwordExports.default(component.props);
  }
  const button = (root, label) => find(root, node => node.type === "button" && node.props.children === label);
  let root = render();
  const grid = find(root, node => node.props.className === "settings-grid");
  assert.deepEqual(Array.from(grid.props.children.slice(0, 2), section => section.props["aria-labelledby"]), [
    "wifi-add-title", "wifi-saved-title",
  ]);
  assert.ok(find(root, node => node.type === "p" && node.props.children === "Saved networks on your light"));
  assert.equal(find(root, node => node.type === "input" && node.props.id === "wifi-password").props.required, true);
  const input = (root, id) => find(root, node => node.type === "input" && node.props.id === id);
  const form = (root, id) => find(root, node => node.type === "form" && find(node, child => child.type === "input" && child.props.id === id));
  assert.ok(button(root, "Save network"));
  assert.ok(!button(root, "Forget all…"));
  assert.ok(button(root, "Refresh list"));
  effects[0]();
  await new Promise(setImmediate);
  root = render();
  assert.equal(savedReads, 1);
  assert.ok(button(root, "Forget all…"));
  savedReport = { ok: false, error: "Login required" };
  button(root, "Refresh list").props.onClick();
  await new Promise(setImmediate);
  root = render();
  assert.ok(!button(root, "Forget all…"));
  assert.ok(find(root, node => node.props.href === "/login"));
  savedReport = { ok: true, networks: [] };
  button(root, "Refresh list").props.onClick();
  await new Promise(setImmediate);
  root = render();
  assert.ok(!button(root, "Forget all…"));
  savedReport = { ok: true, networks: ["Guest", "Home", "all", " Space "] };
  button(root, "Refresh list").props.onClick();
  await new Promise(setImmediate);
  root = render();
  assert.ok(!find(root, node => node.props.role === "alert"));
  const hint = input(root, "wifi-ssid").props["aria-describedby"];
  assert.ok(find(root, node => node.type === "p" && node.props.id === hint));
  const passwordHint = input(root, "wifi-password").props["aria-describedby"];
  assert.equal(find(root, node => node.type === "p" && node.props.id === passwordHint).props.children, "8–63 characters, as set on your router.");
  input(root, "wifi-ssid").props.onChange({ target: { value: "New" } });
  input(root, "wifi-password").props.onChange({ target: { value: "password" } });
  root = render();
  assert.equal(input(root, "wifi-password").props.type, "password");
  find(root, node => node.props["aria-label"] === "Show Wi-Fi password").props.onClick();
  root = render();
  assert.equal(input(root, "wifi-password").props.type, "text");
  assert.equal(find(root, node => node.props["aria-label"] === "Hide Wi-Fi password").props["aria-pressed"], true);
  form(root, "wifi-ssid").props.onSubmit({ preventDefault() {} });
  await new Promise(setImmediate);
  root = render();
  assert.equal(input(root, "wifi-ssid").props.value, "New");
  assert.equal(input(root, "wifi-password").props.value, "password");
  addSucceeds = true;
  form(root, "wifi-ssid").props.onSubmit({ preventDefault() {} });
  await new Promise(setImmediate);
  root = render();
  assert.deepEqual(addCalls, [["New", "password"], ["New", "password"]]);
  assert.equal(input(root, "wifi-ssid").props.value, "");
  assert.equal(input(root, "wifi-password").props.value, "");
  assert.equal(input(root, "wifi-password").props.type, "password");
  const savedFeedback = find(root, node => node.props.role === "status" && node.props.className?.includes("settings-feedback"));
  assert.match(savedFeedback.props.children[1].props.children[0], /list updated/);
  assert.ok(find(root, node => node.type === "strong" && node.props.children === "Connected"));
  const loaded = find(root, node => node.type === "span" && Array.isArray(node.props.children) && node.props.children[0] === "Loaded ");
  assert.match(loaded.props.children[1], /^(?:[01]\d|2[0-3]):[0-5]\d$/);
  assert.equal(find(root, node => node.props["aria-label"] === "Forget all").props.disabled, true);
  assert.equal(find(root, node => node.props["aria-label"] === "Forget  Space ").props.disabled, true);
  const row = (tree, network) => find(tree, node => node.type === "li" && find(node, child => child.type === "span" && child.props.children === network));
  assert.ok(row(root, "New"));
  addUnconfirmed = true;
  input(root, "wifi-ssid").props.onChange({ target: { value: "Later" } });
  input(root, "wifi-password").props.onChange({ target: { value: "password" } });
  root = render();
  form(root, "wifi-ssid").props.onSubmit({ preventDefault() {} });
  await new Promise(setImmediate);
  root = render();
  assert.equal(input(root, "wifi-ssid").props.value, "");
  assert.ok(!row(root, "Later"));
  assert.ok(find(root, node => node.props.role === "alert"));
  button(root, "Refresh list").props.onClick();
  await new Promise(setImmediate);
  root = render();
  assert.ok(!find(root, node => node.props.role === "alert"));
  addUnconfirmed = false;
  assert.ok(!button(row(root, "Guest"), "Test now…"));
  button(row(root, "Guest"), "Forget…").props.onClick();
  root = render();
  assert.ok(find(root, node => node.type === "p" && typeof node.props.children === "string" && node.props.children.includes("until it restarts")));
  button(root, "Cancel").props.onClick();
  root = render();
  button(row(root, "Home"), "Forget…").props.onClick();
  root = render();
  assert.ok(button(root, "Confirm removal"));
  assert.deepEqual(calls, []);
  button(root, "Cancel").props.onClick();
  root = render();
  assert.ok(!button(root, "Confirm removal"));
  button(row(root, "Home"), "Forget…").props.onClick();
  root = render();
  button(root, "Confirm removal").props.onClick();
  await new Promise(setImmediate);
  root = render();
  assert.deepEqual(calls, ["Home"]);
  assert.ok(button(root, "Confirm removal"));
  forgetSucceeds = true;
  button(root, "Confirm removal").props.onClick();
  await new Promise(setImmediate);
  root = render();
  assert.deepEqual(calls, ["Home", "Home"]);
  assert.ok(!button(root, "Confirm removal"));
  assert.ok(!row(root, "Home"));
  button(root, "Refresh list").props.onClick();
  await new Promise(setImmediate);
  root = render();
  button(root, "Forget all…").props.onClick();
  root = render();
  assert.ok(find(root, node => node.type === "p" && typeof node.props.children === "string" && node.props.children.includes("setup portal")));
  button(root, "Confirm removal").props.onClick();
  await new Promise(setImmediate);
  root = render();
  assert.deepEqual(calls, ["Home", "Home", "all"]);
  assert.ok(!row(root, "Guest"));
  button(root, "Refresh list").props.onClick();
  await new Promise(setImmediate);
  root = render();
  const homeRow = row(root, "Home");
  const connect = button(homeRow, "Test now…");
  connect.props.onClick();
  root = render();
  assert.ok(button(root, "Test network"));
  assert.deepEqual(calls, ["Home", "Home", "all"]);
  button(root, "Test network").props.onClick();
  await new Promise(setImmediate);
  root = render();
  assert.deepEqual(calls, ["Home", "Home", "all", "connect:Home"]);
  const connectedRow = row(root, "Home");
  assert.ok(find(connectedRow, node => node.type === "strong" && node.props.children === "✓ Connected" && node.props.role === "status"));
  let passwordRoot = renderPassword(root);
  for (const [id, value] of [["access-current", "old-password"], ["access-new", "new-password"], ["access-confirm", "new-password"]]) {
    find(passwordRoot, node => node.type === "input" && node.props.id === id).props.onChange({ target: { value } });
  }
  passwordRoot = renderPassword(root);
  find(passwordRoot, node => node.type === "form").props.onSubmit({ preventDefault() {} });
  passwordRoot = renderPassword(root);
  const stalePasswordConfirm = button(passwordRoot, "Confirm password change").props.onClick;
  const guestRow = row(root, "Guest");
  button(guestRow, "Test now…").props.onClick();
  root = render();
  let resolveSwitch;
  switchResponse = new Promise(resolve => { resolveSwitch = resolve; });
  button(root, "Test network").props.onClick();
  root = render();
  const progress = find(row(root, "Guest"), node => node.props.role === "status");
  assert.ok(progress);
  assert.match(text(progress), /offline.*previous network.*Home/);
  const testingButton = find(row(root, "Guest"), node => node.props["aria-label"] === "Testing Guest");
  assert.equal(testingButton.props.disabled, true);
  assert.ok(find(testingButton, node => node.props.className === "wifi-spinner" && node.props["aria-hidden"] === "true"));
  assert.equal(button(row(root, "Home"), "Test now…").props.disabled, true);
  passwordRoot = renderPassword(root);
  assert.equal(button(passwordRoot, "Confirm password change").props.disabled, true);
  assert.equal(button(passwordRoot, "Change password…").props.disabled, true);
  stalePasswordConfirm();
  await new Promise(setImmediate);
  assert.equal(passwordCalls.length, 0);
  resolveSwitch({ ok: false, status: "rolled_back", current: "Home", error: "Could not finish connecting to Guest. Check the password." });
  await new Promise(setImmediate);
  root = render();
  assert.match(text(find(row(root, "Guest"), node => node.props.role === "alert")), /password/);
  assert.ok(find(row(root, "Home"), node => node.type === "strong" && node.props.children === "Connected"));
  assert.ok(!find(row(root, "Guest"), node => node.props.className === "wifi-spinner"));
  passwordRoot = renderPassword(root);
  assert.equal(button(passwordRoot, "Confirm password change").props.disabled, false);
  let resolvePassword;
  passwordResponse = new Promise(resolve => { resolvePassword = resolve; });
  const staleRefresh = button(root, "Refresh list").props.onClick;
  const readsBeforePassword = savedReads;
  button(passwordRoot, "Confirm password change").props.onClick();
  root = render();
  passwordRoot = renderPassword(root);
  assert.equal(button(root, "Save network").props.disabled, true);
  assert.equal(button(root, "Refresh list").props.disabled, true);
  assert.equal(button(passwordRoot, "Changing password…").props.disabled, true);
  staleRefresh();
  await new Promise(setImmediate);
  assert.equal(savedReads, readsBeforePassword);
  assert.equal(passwordCalls.length, 1);
  resolvePassword({ ok: false, error: "Password change failed." });
  await new Promise(setImmediate);
  root = render();
  passwordRoot = renderPassword(root);
  assert.equal(button(root, "Save network").props.disabled, false);
  assert.equal(button(passwordRoot, "Change password…").props.disabled, false);
  assert.equal(find(passwordRoot, node => node.props.role === "alert").props.children, "Password change failed.");
  find(passwordRoot, node => node.type === "form").props.onSubmit({ preventDefault() {} });
  passwordRoot = renderPassword(root);
  let rejectPassword;
  passwordResponse = new Promise((resolve, reject) => { rejectPassword = reject; });
  button(passwordRoot, "Confirm password change").props.onClick();
  rejectPassword(new Error("Connection failed"));
  await new Promise(setImmediate);
  root = render();
  passwordRoot = renderPassword(root);
  assert.equal(button(root, "Save network").props.disabled, false);
  assert.match(find(passwordRoot, node => node.props.role === "alert").props.children, /password may have changed/i);
  find(passwordRoot, node => node.type === "form").props.onSubmit({ preventDefault() {} });
  passwordRoot = renderPassword(root);
  passwordResponse = new Promise(resolve => { resolvePassword = resolve; });
  button(passwordRoot, "Confirm password change").props.onClick();
  root = render();
  assert.equal(button(root, "Save network").props.disabled, true);
  resolvePassword({ ok: true });
  await new Promise(setImmediate);
  root = render();
  passwordRoot = renderPassword(root);
  assert.equal(button(root, "Save network").props.disabled, false);
  assert.equal(button(passwordRoot, "Change password…").props.disabled, false);
  assert.match(find(passwordRoot, node => node.props.role === "status").props.children, /Password changed/);
  button(row(root, "Guest"), "Test now…").props.onClick();
  root = render();
  switchResponse = Promise.resolve({ ok: false, current: "Home", error: "The device rejected the switch. Refresh the saved network list and try again." });
  button(root, "Test network").props.onClick();
  await new Promise(setImmediate);
  root = render();
  assert.match(text(find(row(root, "Guest"), node => node.props.role === "alert")), /rejected/);
  button(row(root, "Guest"), "Test now…").props.onClick();
  root = render();
  switchResponse = Promise.resolve({ ok: false, error: "The switch could not be confirmed." });
  button(root, "Test network").props.onClick();
  await new Promise(setImmediate);
  root = render();
  assert.match(text(find(row(root, "Guest"), node => node.props.role === "alert")), /could not be confirmed/);
  button(root, "Refresh list").props.onClick();
  await new Promise(setImmediate);
  root = render();
  assert.ok(!find(root, node => node.props.role === "alert"));
});
