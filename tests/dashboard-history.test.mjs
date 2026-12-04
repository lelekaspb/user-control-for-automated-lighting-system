import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import * as jsxRuntime from "react/jsx-runtime";
import ts from "typescript";

const key = "balconylight:last-dashboard";
const components = [
  { id: "lighting", name: "LED lighting", icon: "bulb" },
  { id: "camera", name: "Camera", icon: "sensors" },
];

function harness(storage, unavailable = false) {
  const effects = [];
  const warnings = [];
  const events = new Map();
  let unsubscribe;
  const window = {
    localStorage: {
      getItem: name => { if (unavailable) throw new Error("storage unavailable"); return storage.get(name) ?? null; },
      setItem: (name, value) => { if (unavailable) throw new Error("storage unavailable"); storage.set(name, value); },
    },
    addEventListener: (name, callback) => events.set(name, callback),
    removeEventListener: name => events.delete(name),
  };
  const react = {
    useState: initial => [initial, () => {}],
    useEffect: effect => effects.push(effect),
    useSyncExternalStore(subscribe, snapshot, serverSnapshot) {
      assert.equal(serverSnapshot(), null);
      if (!unsubscribe) unsubscribe = subscribe(() => {});
      return snapshot();
    },
  };
  const source = readFileSync(new URL("../app/components/DashboardShell.tsx", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  const exports = {};
  const Link = () => null;
  runInNewContext(compiled, { exports, window, console: { warn: (...args) => warnings.push(args) }, require: name => {
    if (name === "react") return react;
    if (name === "react/jsx-runtime") return jsxRuntime;
    if (name === "next/link") return { __esModule: true, default: Link };
    if (name === "next/navigation") return { usePathname: () => "/dashboard" };
    if (name === "./Icon") return { __esModule: true, default: () => null };
    throw new Error(`Unexpected module: ${name}`);
  } });
  function find(node, predicate) {
    if (Array.isArray(node)) return node.map(child => find(child, predicate)).find(Boolean);
    if (!node || !node.props) return null;
    if (predicate(node)) return node;
    return find(node.props.children, predicate);
  }
  function dashboardLink() {
    const root = exports.default({ components, children: null, authNav: null });
    const nav = find(root, node => node.type === "nav" && node.props["aria-label"] === "Main navigation");
    return nav.props.children[1];
  }
  function remember(id) { exports.RememberDashboard({ id }); effects.shift()(); }
  return { dashboardLink, remember, warnings, events };
}

test("the sidebar remembers opened dashboards and handles stale browser history", () => {
  const storage = new Map();
  const first = harness(storage);
  assert.equal(first.dashboardLink().props.href, "/");
  assert.equal(first.dashboardLink().props.children[1].props.children, "Choose a component");

  first.remember("lighting");
  assert.equal(storage.get(key), "lighting");
  assert.equal(first.dashboardLink().props.href, "/dashboard?component=lighting");
  assert.equal(first.dashboardLink().props.children[1].props.children, "Last opened: LED lighting");
  first.remember("camera");
  assert.equal(first.dashboardLink().props.href, "/dashboard?component=camera");
  assert.equal(first.dashboardLink().props.children[1].props.children, "Last opened: Camera");

  const reloaded = harness(storage);
  assert.equal(reloaded.dashboardLink().props.href, "/dashboard?component=camera");
  reloaded.events.get("storage")({ key, newValue: "lighting" });
  assert.equal(reloaded.dashboardLink().props.href, "/dashboard?component=lighting");
  reloaded.events.get("storage")({ key, newValue: "removed-component" });
  assert.equal(reloaded.dashboardLink().props.href, "/");
  assert.equal(reloaded.dashboardLink().props.children[1].props.children, "Choose a component");
});

test("an opened dashboard wins over saved history and works without storage", () => {
  const storage = new Map([[key, "camera"]]);
  const direct = harness(storage);
  direct.remember("lighting");
  assert.equal(direct.dashboardLink().props.href, "/dashboard?component=lighting");

  const blocked = harness(new Map(), true);
  assert.equal(blocked.dashboardLink().props.href, "/");
  blocked.remember("lighting");
  assert.equal(blocked.dashboardLink().props.href, "/dashboard?component=lighting");
  assert.equal(blocked.warnings.length, 2);
});
