import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import * as jsxRuntime from "react/jsx-runtime";
import ts from "typescript";
import { simulateLightsOn } from "../app/dashboard/thresholdSimulation.ts";
import { formatTime } from "../lib/format-time.ts";

test("displayed times use 24-hour hours and minutes", () => {
  assert.equal(formatTime(new Date(2026, 0, 1, 0, 5)), "00:05");
  assert.equal(formatTime(new Date(2026, 0, 1, 12, 9)), "12:09");
  assert.equal(formatTime(new Date(2026, 0, 1, 22, 59)), "22:59");
});

test("colour selection is previewed until applied and reports publishing failures", async () => {
  const states = [];
  let stateIndex = 0;
  const react = {
    useCallback(callback) { return callback; },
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
    useEffect() {},
  };
  const calls = [];
  const pending = [];
  const source = readFileSync(new URL("../app/dashboard/LightControls.tsx", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  const exports = {};
  runInNewContext(compiled, { exports, require: name => {
    if (name === "react") return react;
    if (name === "react/jsx-runtime") return jsxRuntime;
    if (name === "next/link" || name === "../components/Icon") return { __esModule: true, default: () => null };
    if (name === "@/lib/format-time") return { formatTime };
    if (name === "./thresholdSimulation") return { simulateLightsOn };
    if (name === "./actions") return {
      setColor: value => { calls.push(value); return new Promise(resolve => pending.push(resolve)); },
      setBrightness: value => { calls.push(value); return new Promise(resolve => pending.push(resolve)); },
    };
    throw new Error(`Unexpected module: ${name}`);
  } });
  function render() { stateIndex = 0; return exports.default(); }
  function find(node, predicate) {
    if (Array.isArray(node)) return node.map(child => find(child, predicate)).find(Boolean);
    if (!node?.props) return null;
    return predicate(node) ? node : find(node.props.children, predicate);
  }
  const button = root => find(root, node => node.type === "button" &&
    Array.isArray(node.props.children) && node.props.children.includes("Apply colour"));
  let root = render();
  find(root, node => node.type === "input" && node.props.id === "light-color").props.onChange({ target: { value: "#123456" } });
  root = render();
  assert.equal(find(root, node => node.props.className === "color-preview").props.style.background, "#123456");
  assert.equal(find(root, node => node.type === "code" && node.props.children === "#123456").props.children, "#123456");
  assert.deepEqual(calls, []);
  const apply = button(root).props.onClick;
  apply();
  apply();
  root = render();
  assert.deepEqual(calls, ["#123456"]);
  assert.equal(find(root, node => node.type === "input" && node.props.id === "light-color").props.disabled, true);
  pending.shift()({ ok: true });
  await new Promise(setImmediate);
  root = render();
  assert.equal(button(root).props.disabled, false);
  assert.equal(find(root, node => node.props.className === "feedback success").props.children[1].props.children[0], "Colour sent. Select Refresh under Your light to check the setting.");
  find(root, node => node.type === "input" && node.props.id === "light-color").props.onChange({ target: { value: "#abcdef" } });
  root = render();
  button(root).props.onClick();
  pending.shift()({ ok: false, error: "Could not confirm the colour was sent. Please try again." });
  await new Promise(setImmediate);
  root = render();
  assert.deepEqual(calls, ["#123456", "#abcdef"]);
  assert.equal(find(root, node => node.props.role === "alert").props.children[1].props.children[0], "Could not confirm the colour was sent. Please try again.");
  assert.equal(button(root).props.disabled, false);
  find(root, node => node.type === "button" && Array.isArray(node.props.children) && node.props.children.includes("Apply brightness")).props.onClick();
  pending.shift()({ ok: true });
  await new Promise(setImmediate);
  root = render();
  assert.equal(find(root, node => node.props.className === "feedback success").props.children[1].props.children[0],
    "Brightness sent. Select Refresh under Your light to check the setting.");
});

test("light status follows the authenticated settings read", async () => {
  const states = [];
  const effects = [];
  let stateIndex = 0;
  const react = {
    useCallback(callback) { return callback; },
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
    useEffect(effect) { effects.push(effect); },
  };
  const pending = [];
  const source = readFileSync(new URL("../app/dashboard/LightControls.tsx", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  const exports = {};
  runInNewContext(compiled, { exports, require: name => {
    if (name === "react") return react;
    if (name === "react/jsx-runtime") return jsxRuntime;
    if (name === "@/lib/format-time") return { formatTime };
    if (name === "next/link" || name === "../components/Icon") return { __esModule: true, default: () => null };
    if (name === "./thresholdSimulation") return { simulateLightsOn: previous => previous };
    if (name === "./actions") return {
      getLightingState: () => new Promise(resolve => pending.push(resolve)),
    };
    throw new Error(`Unexpected module: ${name}`);
  } });
  function render() { stateIndex = 0; effects.length = 0; return exports.default(); }
  function find(node, predicate) {
    if (Array.isArray(node)) return node.map(child => find(child, predicate)).find(Boolean);
    if (!node || !node.props) return null;
    if (predicate(node)) return node;
    return find(node.props.children, predicate);
  }
  const button = (root, label) => find(root, node => node.type === "button" &&
    Array.isArray(node.props.children) && node.props.children.includes(label));
  const status = root => find(root, node => node.type === "span" && node.props.role === "status");

  let root = render();
  const cleanup = effects[0]();
  assert.match(status(root).props.children[1], /Checking light/);
  assert.equal(button(root, "Reading…").props.disabled, true);
  assert.ok(!button(root, "Check device"));
  pending.shift()({ ok: true, state: { color: "#123456", brightness: 25, brightnessRaw: 64, threshold: 150, ldrEnabled: true } });
  await new Promise(setImmediate);
  root = render();
  assert.match(status(root).props.children[1], /^Online at last check · (?:[01]\d|2[0-3]):[0-5]\d$/);
  assert.ok(find(root, node => node.type === "h3" && node.props.children === "Your light"));
  button(root, "Refresh").props.onClick();
  root = render();
  assert.match(status(root).props.children[1], /Checking light/);
  assert.equal(button(root, "Reading…").props.disabled, true);
  pending.shift()({ ok: false, error: "Device unavailable" });
  await new Promise(setImmediate);
  root = render();
  assert.equal(status(root).props.children[1], "Not confirmed");
  assert.equal(find(root, node => node.props.role === "alert").props.children, "Device unavailable");
  button(root, "Refresh").props.onClick();
  pending.shift()({ ok: false, error: "Log in to read device settings." });
  await new Promise(setImmediate);
  root = render();
  assert.ok(find(find(root, node => node.props.role === "alert"), node => node.props.href === "/login"));
  button(root, "Refresh").props.onClick();
  pending.shift()({ ok: true, state: { color: "#abcdef", brightness: 50, brightnessRaw: 128, threshold: 250, ldrEnabled: false } });
  await new Promise(setImmediate);
  root = render();
  assert.match(status(root).props.children[1], /^Online at last check/);
  assert.ok(!find(root, node => node.props.role === "alert"));
  cleanup();
});

test("lighting settings load from the device without overwriting edits made while waiting", async () => {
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
  const pending = [];
  const source = readFileSync(new URL("../app/dashboard/LightControls.tsx", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  const exports = {};
  runInNewContext(compiled, { exports, require: name => {
    if (name === "react") return react;
    if (name === "react/jsx-runtime") return jsxRuntime;
    if (name === "@/lib/format-time") return { formatTime };
    if (name === "next/link" || name === "../components/Icon") return { __esModule: true, default: () => null };
    if (name === "./thresholdSimulation") return { simulateLightsOn: previous => previous };
    if (name === "./actions") return { getLightingState: () => new Promise(resolve => pending.push(resolve)) };
    throw new Error(`Unexpected module: ${name}`);
  } });
  function render() { stateIndex = 0; effects.length = 0; return exports.default(); }
  function find(node, predicate) {
    if (Array.isArray(node)) return node.map(child => find(child, predicate)).find(Boolean);
    if (!node?.props) return null;
    if (predicate(node)) return node;
    return find(node.props.children, predicate);
  }
  const input = (root, id) => find(root, node => node.type === "input" && node.props.id === id);
  let root = render();
  const cleanup = effects[0]();
  assert.equal(pending.length, 1);
  input(root, "brightness").props.onChange({ target: { value: "75" } });
  input(root, "ldr-threshold").props.onChange({ target: { value: "300" } });
  pending.shift()({ ok: true, state: { color: "#123456", brightness: 25, brightnessRaw: 64, threshold: 150 } });
  await new Promise(setImmediate);
  root = render();
  assert.equal(input(root, "light-color").props.value, "#123456");
  assert.equal(input(root, "brightness").props.value, 75);
  assert.equal(input(root, "ldr-threshold").props.value, 300);
  const refresh = find(root, node => node.type === "button" &&
    Array.isArray(node.props.children) && node.props.children.includes("Refresh"));
  refresh.props.onClick();
  pending.shift()({ ok: true, state: { color: "#abcdef", brightness: 50, brightnessRaw: 128, threshold: 250 } });
  await new Promise(setImmediate);
  root = render();
  assert.equal(input(root, "light-color").props.value, "#abcdef");
  assert.equal(input(root, "brightness").props.value, 50);
  assert.equal(input(root, "ldr-threshold").props.value, 250);
  find(root, node => node.type === "button" && Array.isArray(node.props.children) &&
    node.props.children.includes("Refresh")).props.onClick();
  pending.shift()({ ok: false, error: "Device unavailable" });
  await new Promise(setImmediate);
  root = render();
  assert.equal(find(root, node => node.props.role === "alert").props.children, "Device unavailable");
  assert.equal(input(root, "brightness").props.value, 50);
  cleanup();
});

test("automatic lighting buttons follow verified device mode, not published commands", async () => {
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
  const pending = [];
  const commands = [];
  let commandResult = { ok: true };
  const source = readFileSync(new URL("../app/dashboard/LightControls.tsx", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  const exports = {};
  runInNewContext(compiled, { exports, require: name => {
    if (name === "react") return react;
    if (name === "react/jsx-runtime") return jsxRuntime;
    if (name === "@/lib/format-time") return { formatTime };
    if (name === "next/link" || name === "../components/Icon") return { __esModule: true, default: () => null };
    if (name === "./thresholdSimulation") return { simulateLightsOn: previous => previous };
    if (name === "./actions") return {
      getLightingState: () => new Promise(resolve => pending.push(resolve)),
      setLdrEnabled: async enabled => { commands.push(enabled); return commandResult; },
    };
    throw new Error(`Unexpected module: ${name}`);
  } });
  function render() { stateIndex = 0; effects.length = 0; return exports.default(); }
  function find(node, predicate) {
    if (Array.isArray(node)) return node.map(child => find(child, predicate)).find(Boolean);
    if (!node?.props) return null;
    return predicate(node) ? node : find(node.props.children, predicate);
  }
  const button = (root, label) => find(root, node => node.type === "button" &&
    (node.props.children === label || (Array.isArray(node.props.children) && node.props.children.includes(label))));
  const snapshot = ldrEnabled => ({ ok: true, state: { color: "#123456", brightness: 25, brightnessRaw: 64, threshold: 150, ldrEnabled } });
  const enabled = root => button(root, "Enable automatic lighting");
  const disabled = root => button(root, "Disable automatic lighting");
  let root = render();
  const cleanup = effects[0]();
  assert.equal(enabled(root).props.disabled, true);
  assert.equal(disabled(root).props.disabled, true);
  pending.shift()(snapshot(true));
  await new Promise(setImmediate);
  root = render();
  assert.equal(enabled(root).props.disabled, true);
  assert.equal(disabled(root).props.disabled, false);

  disabled(root).props.onClick();
  await new Promise(setImmediate);
  root = render();
  assert.deepEqual(commands, [false]);
  assert.equal(enabled(root).props.disabled, true);
  assert.equal(disabled(root).props.disabled, true);
  assert.equal(find(root, node => node.props.className?.startsWith("automation-feedback")).props.children[0], "Automatic lighting setting sent. Checking your light…");
  pending.shift()(snapshot(false));
  await new Promise(setImmediate);
  root = render();
  assert.equal(enabled(root).props.disabled, false);
  assert.equal(disabled(root).props.disabled, true);
  assert.equal(find(root, node => node.props.className?.startsWith("automation-feedback")).props.children[0], "Automatic lighting disabled. Your light confirmed the setting.");

  enabled(root).props.onClick();
  await new Promise(setImmediate);
  pending.shift()(snapshot(false));
  await new Promise(setImmediate);
  root = render();
  assert.equal(enabled(root).props.disabled, false);
  assert.equal(disabled(root).props.disabled, true);
  assert.match(find(root, node => node.props.role === "alert").props.children[0], /different setting/);

  commandResult = { ok: false, error: "Could not confirm the automatic lighting setting was sent. Please try again." };
  enabled(root).props.onClick();
  await new Promise(setImmediate);
  pending.shift()(snapshot(false));
  await new Promise(setImmediate);
  root = render();
  assert.equal(enabled(root).props.disabled, false);
  assert.equal(disabled(root).props.disabled, true);
  assert.match(find(root, node => node.props.role === "alert").props.children[0], /Could not confirm the automatic lighting setting was sent/);

  commandResult = { ok: true };
  enabled(root).props.onClick();
  await new Promise(setImmediate);
  pending.shift()({ ok: false, error: "Device unavailable" });
  await new Promise(setImmediate);
  root = render();
  assert.equal(find(root, node => node.props.className === "automation-feedback error").props.children[0],
    "Automatic lighting setting sent, but your light could not confirm it. Select Refresh to try again.");
  assert.equal(enabled(root).props.disabled, true);
  assert.equal(disabled(root).props.disabled, true);
  button(root, "Refresh").props.onClick();
  pending.shift()(snapshot(null));
  await new Promise(setImmediate);
  root = render();
  assert.equal(enabled(root).props.disabled, true);
  assert.equal(disabled(root).props.disabled, true);
  cleanup();
});

test("dark level preview and save follow the last verified device setting", async () => {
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
  const pending = [];
  const commands = [];
  let commandResult = { ok: true };
  const source = readFileSync(new URL("../app/dashboard/LightControls.tsx", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  const exports = {};
  runInNewContext(compiled, { exports, require: name => {
    if (name === "react") return react;
    if (name === "react/jsx-runtime") return jsxRuntime;
    if (name === "@/lib/format-time") return { formatTime };
    if (name === "next/link" || name === "../components/Icon") return { __esModule: true, default: () => null };
    if (name === "./thresholdSimulation") return { simulateLightsOn };
    if (name === "./actions") return {
      getLightingState: () => new Promise(resolve => pending.push(resolve)),
      setLdrThreshold: async value => { commands.push(value); return commandResult; },
    };
    throw new Error(`Unexpected module: ${name}`);
  } });
  function render() { stateIndex = 0; effects.length = 0; return exports.default(); }
  function find(node, predicate) {
    if (Array.isArray(node)) return node.map(child => find(child, predicate)).find(Boolean);
    if (!node?.props) return null;
    return predicate(node) ? node : find(node.props.children, predicate);
  }
  function text(node) {
    if (Array.isArray(node)) return node.map(text).join("");
    if (typeof node === "string" || typeof node === "number") return String(node);
    return node?.props ? text(node.props.children) : "";
  }
  const input = (root, id) => find(root, node => node.type === "input" && node.props.id === id);
  const button = (root, label) => find(root, node => node.type === "button" &&
    (node.props.children === label || (Array.isArray(node.props.children) && node.props.children.includes(label))));
  const marker = root => find(root, node => node.props.className === "preview-range-marker");
  const snapshot = (threshold, ldrEnabled = true) => ({ ok: true, state: {
    color: "#123456", brightness: 25, brightnessRaw: 64, threshold, ldrEnabled,
  } });
  let root = render();
  const cleanup = effects[0]();
  assert.equal(button(root, "Save dark level").props.disabled, true);
  assert.ok(!marker(root));
  pending.shift()(snapshot(220));
  await new Promise(setImmediate);
  root = render();
  const content = find(root, node => node.props.className === "threshold-content");
  const saveIndex = content.props.children.findIndex(node => node?.props?.className === "threshold-save-row");
  const previewIndex = content.props.children.findIndex(node => node?.props?.className === "ambient-preview");
  assert.ok(saveIndex < previewIndex);
  assert.ok(!text(root).includes("Not saved yet"));
  const initialMarker = marker(root).props.style.left;
  input(root, "ldr-threshold").props.onChange({ target: { value: "500" } });
  root = render();
  input(root, "preview-ambient").props.onChange({ target: { value: "350" } });
  root = render();
  assert.match(text(root), /Not saved yet/);
  assert.match(text(find(root, node => node.props.className?.startsWith("ambient-status"))), /Preview: lights off/);
  assert.equal(marker(root).props.style.left, initialMarker);
  button(root, "Save dark level").props.onClick();
  await new Promise(setImmediate);
  root = render();
  assert.deepEqual(commands, [500]);
  assert.equal(button(root, "Sending…").props.disabled, true);
  pending.shift()(snapshot(220, false));
  await new Promise(setImmediate);
  root = render();
  assert.equal(input(root, "ldr-threshold").props.value, 500);
  assert.match(text(root), /Not saved yet/);
  assert.match(text(root), /Dark level sent, but your light reported a different setting/);
  assert.ok(find(root, node => node.type === "a" && node.props.href === "#enable-automatic-lighting"));
  assert.match(text(find(root, node => node.props.className?.startsWith("ambient-status"))), /Preview: lights off/);
  button(root, "Save dark level").props.onClick();
  await new Promise(setImmediate);
  pending.shift()(snapshot(500));
  await new Promise(setImmediate);
  root = render();
  assert.ok(!text(root).includes("Not saved yet"));
  assert.ok(!find(root, node => node.type === "a" && node.props.href === "#enable-automatic-lighting"));
  assert.notEqual(marker(root).props.style.left, initialMarker);
  assert.match(text(find(root, node => node.props.className?.startsWith("ambient-status"))), /Preview: lights on/);
  assert.match(text(root), /Dark level saved\. Your light confirmed the setting\./);
  assert.ok(!text(root).includes("Device confirmation is not available"));
  input(root, "ldr-threshold").props.onChange({ target: { value: "600" } });
  root = render();
  commandResult = { ok: false, error: "Could not confirm the dark level was sent. Please try again." };
  button(root, "Save dark level").props.onClick();
  await new Promise(setImmediate);
  root = render();
  assert.match(text(root), /Not saved yet/);
  assert.match(text(root), /Could not confirm the dark level was sent/);
  commandResult = { ok: true };
  button(root, "Save dark level").props.onClick();
  await new Promise(setImmediate);
  pending.shift()({ ok: false, error: "Device unavailable" });
  await new Promise(setImmediate);
  root = render();
  assert.ok(!marker(root));
  assert.ok(!text(root).includes("Not saved yet"));
  assert.match(text(root), /Dark level sent, but your light could not confirm the setting\. Select Refresh to try again\./);
  button(root, "Save dark level").props.onClick();
  await new Promise(setImmediate);
  root = render();
  assert.match(text(root), /Checking light/);
  assert.ok(!text(root).includes("Device unavailable"));
  pending.shift()(snapshot(600));
  await new Promise(setImmediate);
  cleanup();
});
