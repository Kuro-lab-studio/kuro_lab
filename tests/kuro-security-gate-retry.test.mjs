import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const gate = readFileSync(new URL("../security/kuro-security-gate.js", import.meta.url), "utf8");
const worker = readFileSync(new URL("../worker.js", import.meta.url), "utf8");

test("Turnstile challenge errors keep the security gate closed and offer manual retry", () => {
  assert.match(gate, /retry:"never"/);
  assert.match(gate, /showHumanRetry\(/);
  assert.match(gate, /api\.reset\(widgetId\)/);
  assert.match(gate, /"error-callback":code=>\{[\s\S]*?return true;/);
  assert.match(gate, /fetch\("\/api\/turnstile\/verify"/);
  assert.match(gate, /result\?\.success!==true/);
  assert.match(gate, /if\(!data\|\|data\.allowed!==true\)/);
});

test("security gate asset version is refreshed when Turnstile retry behavior changes", () => {
  assert.match(worker, /FORCE_SECURITY_GATE_VERSION = "20261217-kurogame-relay-route1"/);
});
