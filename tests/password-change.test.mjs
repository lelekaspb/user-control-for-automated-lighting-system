import assert from "node:assert/strict";
import { createDecipheriv, createHmac, pbkdf2Sync, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import * as jsxRuntime from "react/jsx-runtime";
import ts from "typescript";
import { createPasswordChangePayload, PASSWORD_CHANGE_TOPIC } from "../lib/password-change.ts";

const oldKey = Buffer.alloc(32, 42);
const oldPassword = "old-password";
const newPassword = "new-password";

function decrypt(payload, key = oldKey) {
  const bytes = Buffer.from(payload, "base64");
  assert.equal(bytes.length, 76);
  const wrappingKey = createHmac("sha256", key).update(`${PASSWORD_CHANGE_TOPIC}|key`).digest();
  const decipher = createDecipheriv("aes-256-gcm", wrappingKey, bytes.subarray(0, 12));
  decipher.setAAD(Buffer.from(PASSWORD_CHANGE_TOPIC));
  decipher.setAuthTag(bytes.subarray(60));
  return Buffer.concat([decipher.update(bytes.subarray(12, 60)), decipher.final()]);
}

test("password change payload encrypts the derived key and authenticates its contents", () => {
  const payload = createPasswordChangePayload(newPassword, oldKey);
  assert.ok(Buffer.byteLength(payload) + 2 + 15 + 64 < 256);
  const credentials = decrypt(payload);
  assert.deepEqual(credentials.subarray(16), pbkdf2Sync(newPassword, credentials.subarray(0, 16), 10000, 32, "sha256"));
  assert.ok(!payload.includes(newPassword));
  assert.notEqual(payload, createPasswordChangePayload(newPassword, oldKey));
  assert.throws(() => decrypt(payload, Buffer.alloc(32, 1)));
  const tampered = Buffer.from(payload, "base64");
  tampered[20] ^= 1;
  assert.throws(() => decrypt(tampered.toString("base64")));
});

function createHarness() {
  const calls = [];
  let published;
  let session;
  let denied = null;
  let expectedCurrent = oldPassword;
  let sessionKey = oldKey;
  let deviceChanges = true;
  let publishFails = false;
  let sessionFails = false;
  let delayedChecks = 0;
  let newChecks = 0;
  const env = { MQTT_URL: "mqtts://test" };
  const auth = {
    requireCommandAccess: async () => denied,
    isLoginBlocked: () => false,
    clearLoginFailures: () => {},
    recordLoginFailure: () => calls.push("failed-password"),
    getDeviceKey: async () => Buffer.from(sessionKey),
    createSession: async key => {
      if (sessionFails) throw new Error("Session failed");
      session = Buffer.from(key);
    },
  };
  const modules = {
    "node:crypto": { timingSafeEqual },
    "next/headers": { headers: async () => ({ get: () => null }) },
    "@/lib/auth": auth,
    "@/lib/device-auth": {
      authenticateDevice: async password => {
        calls.push(password === oldPassword ? "current-check" : "new-check");
        if (password === expectedCurrent) return Buffer.from(oldKey);
        if (password === newPassword && published && deviceChanges) {
          if (newChecks++ < delayedChecks) return null;
          const credentials = decrypt(published.value);
          return pbkdf2Sync(password, credentials.subarray(0, 16), 10000, 32, "sha256");
        }
        return null;
      },
    },
    "@/lib/mqtt-command": {
      publishMqttCommand: async (topic, value, retain) => {
        published = { topic, value, retain };
        if (publishFails) throw new Error("Publish failed");
      },
    },
    "@/lib/password-change": { createPasswordChangePayload, PASSWORD_CHANGE_TOPIC },
  };
  const source = readFileSync(new URL("../app/settings/password-actions.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports = {};
  runInNewContext(compiled, {
    exports, Buffer, process: { env }, console: { error() {} },
    setTimeout: callback => { callback(); return 0; },
    require: name => {
      assert.ok(Object.hasOwn(modules, name), `Unexpected module: ${name}`);
      return modules[name];
    },
  });
  return {
    actions: exports, calls, env,
    getPublished: () => published,
    getSession: () => session,
    setDenied: value => { denied = value; },
    setSessionKey: value => { sessionKey = value; },
    setExpectedCurrent: value => { expectedCurrent = value; },
    setDeviceChanges: value => { deviceChanges = value; },
    setPublishFails: value => { publishFails = value; },
    setSessionFails: value => { sessionFails = value; },
    setDelayedChecks: value => { delayedChecks = value; },
  };
}

test("password change verifies the device before updating the current session", async () => {
  const harness = createHarness();
  const result = await harness.actions.changeAccessPassword(oldPassword, newPassword, newPassword);
  assert.equal(result.ok, true);
  const published = harness.getPublished();
  assert.equal(published.topic, PASSWORD_CHANGE_TOPIC);
  assert.equal(published.retain, false);
  assert.ok(!published.value.includes(oldPassword));
  assert.ok(!published.value.includes(newPassword));
  const credentials = decrypt(published.value);
  assert.deepEqual(harness.getSession(), credentials.subarray(16));
  assert.deepEqual(harness.calls, ["current-check", "new-check"]);
});

test("password change rejects invalid, unauthorized, insecure and stale requests before publishing", async () => {
  const harness = createHarness();
  assert.match((await harness.actions.changeAccessPassword(oldPassword, "", "")).error, /8–64 characters/);
  assert.match((await harness.actions.changeAccessPassword(oldPassword, "😀".repeat(17), "😀".repeat(17))).error, /count as more than one/);
  assert.equal((await harness.actions.changeAccessPassword(oldPassword, newPassword, "mismatch")).ok, false);
  assert.equal((await harness.actions.changeAccessPassword(oldPassword, oldPassword, oldPassword)).ok, false);
  harness.env.MQTT_URL = "mqtt://test";
  assert.equal((await harness.actions.changeAccessPassword(oldPassword, newPassword, newPassword)).ok, false);
  harness.env.MQTT_URL = "mqtts://test";
  harness.setDenied({ ok: false, error: "Login required" });
  assert.equal((await harness.actions.changeAccessPassword(oldPassword, newPassword, newPassword)).error, "Login required");
  harness.setDenied(null);
  harness.setExpectedCurrent("different-password");
  assert.equal((await harness.actions.changeAccessPassword(oldPassword, newPassword, newPassword)).error, "The current password is incorrect.");
  assert.ok(harness.calls.includes("failed-password"));
  harness.setExpectedCurrent(oldPassword);
  harness.setSessionKey(Buffer.alloc(32, 1));
  assert.match((await harness.actions.changeAccessPassword(oldPassword, newPassword, newPassword)).error, /session is out of date/i);
  assert.equal(harness.getPublished(), undefined);
  assert.equal(harness.getSession(), undefined);
});

test("an unconfirmed or failed publish does not replace the session", async () => {
  for (const failPublish of [false, true]) {
    const harness = createHarness();
    harness.setDeviceChanges(false);
    harness.setPublishFails(failPublish);
    const result = await harness.actions.changeAccessPassword(oldPassword, newPassword, newPassword);
    assert.equal(result.ok, false);
    assert.match(result.error, /may have changed/);
    assert.equal(harness.getSession(), undefined);
  }
});

test("verification retries after delivery and distinguishes a session update failure", async () => {
  const delayed = createHarness();
  delayed.setDelayedChecks(2);
  assert.equal((await delayed.actions.changeAccessPassword(oldPassword, newPassword, newPassword)).ok, true);
  assert.equal(delayed.calls.filter(call => call === "new-check").length, 3);

  const sessionFailure = createHarness();
  sessionFailure.setSessionFails(true);
  const result = await sessionFailure.actions.changeAccessPassword(oldPassword, newPassword, newPassword);
  assert.equal(result.ok, false);
  assert.match(result.error, /password changed.*log in/i);
  assert.equal(sessionFailure.getSession(), undefined);
});

test("the password form requires confirmation and clears fields after success", async () => {
  const states = [];
  let stateIndex = 0;
  const react = {
    useState(initial) {
      const index = stateIndex++;
      if (!(index in states)) states[index] = initial;
      return [states[index], value => { states[index] = typeof value === "function" ? value(states[index]) : value; }];
    },
  };
  const calls = [];
  let busy = false;
  let locked = false;
  const run = async operation => {
    if (locked) return;
    locked = true;
    try { await operation(); } finally { locked = false; }
  };
  const source = readFileSync(new URL("../app/settings/AccessPasswordSettings.tsx", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  const exports = {};
  runInNewContext(compiled, { exports, require: name => {
    if (name === "react") return react;
    if (name === "react/jsx-runtime") return jsxRuntime;
    if (name === "../components/Icon") return { __esModule: true, default: () => null };
    if (name === "./password-actions") return { changeAccessPassword: async (...args) => { calls.push(args); return { ok: true }; } };
    throw new Error(`Unexpected module: ${name}`);
  } });
  function render() { stateIndex = 0; return exports.default({ busy, run }); }
  function find(node, predicate) {
    if (Array.isArray(node)) return node.map(child => find(child, predicate)).find(Boolean);
    if (!node || !node.props) return null;
    if (predicate(node)) return node;
    return find(node.props.children, predicate);
  }
  let root = render();
  assert.equal(calls.length, 0);
  for (const [id, value] of [["access-current", oldPassword], ["access-new", newPassword], ["access-confirm", newPassword]]) {
    const input = find(root, node => node.type === "input" && node.props.id === id);
    assert.equal(input.props.required, true);
    input.props.onChange({ target: { value } });
  }
  root = render();
  for (const [id, label] of [["access-current", "current password"], ["access-new", "new password"], ["access-confirm", "password confirmation"]]) {
    find(root, node => node.props["aria-label"] === `Show ${label}`).props.onClick();
    root = render();
    assert.equal(find(root, node => node.type === "input" && node.props.id === id).props.type, "text");
  }
  find(root, node => node.type === "form").props.onSubmit({ preventDefault() {} });
  root = render();
  const button = (label) => find(root, node => node.type === "button" && node.props.children === label);
  assert.equal(calls.length, 0);
  assert.ok(button("Confirm password change"));
  busy = true;
  root = render();
  assert.equal(button("Confirm password change").props.disabled, true);
  assert.equal(button("Change password…").props.disabled, true);
  button("Confirm password change").props.onClick();
  assert.equal(calls.length, 0);
  busy = false;
  root = render();
  button("Cancel").props.onClick();
  root = render();
  assert.ok(!button("Confirm password change"));
  assert.equal(calls.length, 0);
  find(root, node => node.type === "form").props.onSubmit({ preventDefault() {} });
  root = render();
  find(root, node => node.type === "input" && node.props.id === "access-new").props.onChange({ target: { value: newPassword } });
  root = render();
  assert.ok(!button("Confirm password change"));
  find(root, node => node.type === "form").props.onSubmit({ preventDefault() {} });
  root = render();
  button("Confirm password change").props.onClick();
  button("Confirm password change").props.onClick();
  await new Promise(setImmediate);
  assert.deepEqual(calls, [[oldPassword, newPassword, newPassword]]);
  root = render();
  for (const id of ["access-current", "access-new", "access-confirm"]) {
    assert.equal(find(root, node => node.type === "input" && node.props.id === id).props.value, "");
    assert.equal(find(root, node => node.type === "input" && node.props.id === id).props.type, "password");
  }
  assert.equal(find(root, node => node.props.role === "status").props.children,
    "Password changed. Other browsers and devices must log in again with the new password to control the lights.");
});
