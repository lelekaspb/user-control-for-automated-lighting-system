import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const source = readFileSync(new URL("../app/dashboard/thresholdSimulation.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;
const exports = {};
runInNewContext(compiled, { exports });
const { simulateLightsOn } = exports;

test("preview switches at the firmware's strict thresholds and preserves state in between", () => {
  assert.equal(simulateLightsOn(false, 219, 220), true);
  assert.equal(simulateLightsOn(true, 321, 220), false);
  for (const ambient of [220, 270, 320]) {
    assert.equal(simulateLightsOn(true, ambient, 220), true);
    assert.equal(simulateLightsOn(false, ambient, 220), false);
  }
});

test("preview respects the sensor range at threshold endpoints", () => {
  assert.equal(simulateLightsOn(false, 0, 0), false);
  assert.equal(simulateLightsOn(true, 4095, 3995), true);
});
