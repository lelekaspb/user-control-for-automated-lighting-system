import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import * as jsxRuntime from "react/jsx-runtime";
import { Suspense } from "react";
import ts from "typescript";

function load(path, modules) {
  const source = readFileSync(new URL(path, import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  const exports = {};
  runInNewContext(compiled, { exports, require: name => {
    if (name === "react/jsx-runtime") return jsxRuntime;
    if (name in modules) return modules[name];
    throw new Error(`Unexpected module: ${name}`);
  } });
  return exports;
}

test("registered components appear on home and open their own dashboard", async () => {
  const Lighting = () => null;
  const Camera = () => null;
  const Link = () => null;
  const registry = load("../app/dashboard/components.ts", {
    "./LightControls": { __esModule: true, default: Lighting },
  });
  registry.dashboardComponents.push({
    id: "camera", name: "Camera", description: "Test camera", icon: "sensors", Dashboard: Camera,
  });
  const home = load("../app/page.tsx", {
    "next/link": { __esModule: true, default: Link },
    "./components/Icon": { __esModule: true, default: () => null },
    "./dashboard/components": registry,
  }).default();
  const cards = home.props.children[1].props.children;
  assert.deepEqual(Array.from(cards, card => card.props.href.query.component), ["lighting", "camera"]);
  assert.ok(cards.every(card => card.type === Link && card.props.href.pathname === "/dashboard"));

  const page = load("../app/dashboard/page.tsx", {
    react: { Suspense },
    "next/navigation": { notFound: () => { throw new Error("not found"); } },
    "../components/DashboardShell": { RememberDashboard: () => null },
    "./components": registry,
  }).default;
  async function selected(params) {
    const boundary = page({ searchParams: Promise.resolve(params) });
    const child = boundary.props.children;
    return child.type(child.props);
  }
  assert.equal((await selected({})).props.children[1].type, Lighting);
  assert.equal((await selected({ component: "lighting" })).props.children[1].type, Lighting);
  const camera = await selected({ component: "camera" });
  assert.equal(camera.props.children[1].type, Camera);
  assert.equal(camera.props.children[0].props.id, "camera");
  await assert.rejects(selected({ component: "unknown" }), /not found/);
  await assert.rejects(selected({ component: "" }), /not found/);
  await assert.rejects(selected({ component: ["lighting", "camera"] }), /not found/);
});
