import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import * as jsxRuntime from "react/jsx-runtime";
import ts from "typescript";

test("device status is checked only on request, not when publishing light commands", async () => {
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
    useEffect(effect) { effect(); },
  };
  let checks = 0;
  let result = { ok: true };
  const source = readFileSync(new URL("../app/dashboard/LightControls.tsx", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  const exports = {};
  runInNewContext(compiled, { exports, require: name => {
    if (name === "react") return react;
    if (name === "react/jsx-runtime") return jsxRuntime;
    if (name === "next/link" || name === "../components/Icon") return { __esModule: true, default: () => null };
    if (name === "./thresholdSimulation") return { simulateLightsOn: previous => previous };
    if (name === "./actions") return {
      checkDeviceOnline: async () => { checks++; return result; },
      setBrightness: async () => ({ ok: true }),
    };
    throw new Error(`Unexpected module: ${name}`);
  } });
  function render() { stateIndex = 0; return exports.default(); }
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
  assert.equal(checks, 0);
  assert.ok(status(root).props.children.includes("Not checked"));
  button(root, "Apply brightness").props.onClick();
  await new Promise(setImmediate);
  root = render();
  assert.equal(checks, 0);
  assert.ok(status(root).props.children.includes("Not checked"));

  button(root, "Check device").props.onClick();
  await new Promise(setImmediate);
  root = render();
  assert.equal(checks, 1);
  assert.match(status(root).props.children[1], /^Online at last check/);

  result = { ok: false, error: "Could not reach the device." };
  button(root, "Check device").props.onClick();
  await new Promise(setImmediate);
  root = render();
  assert.equal(checks, 2);
  assert.match(status(root).props.children[1], /^Not confirmed/);
  assert.equal(find(root, node => node.props.role === "alert").props.children[0], result.error);
});
