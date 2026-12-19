import test from "node:test";
import assert from "node:assert/strict";
import { deriveKuroStatus, summarizeKuroStatus } from "../status-monitor.js";

test("status monitor requires three consecutive failures before declaring an outage", () => {
  let state = { status: "operational", consecutive_failures: 0, consecutive_successes: 3 };
  for (let attempt = 1; attempt <= 2; attempt++) {
    const next = deriveKuroStatus(state, { status: "failed" });
    state = { status: next.status, consecutive_failures: next.failures, consecutive_successes: next.successes };
    assert.equal(state.status, "degraded");
  }
  const third = deriveKuroStatus(state, { status: "failed" });
  assert.equal(third.status, "outage");
});

test("status monitor requires two successful checks to clear an outage", () => {
  const outage = { status: "outage", consecutive_failures: 3, consecutive_successes: 0 };
  const first = deriveKuroStatus(outage, { status: "operational" });
  assert.equal(first.status, "outage");
  assert.equal(first.successes, 1);
  const intermediate = { status: first.status, consecutive_failures: first.failures, consecutive_successes: first.successes };
  const second = deriveKuroStatus(intermediate, { status: "operational" });
  assert.equal(second.status, "operational");
  assert.equal(second.successes, 2);
});

test("provider maintenance is degraded and does not accumulate failures", () => {
  const result = deriveKuroStatus(
    { status: "operational", consecutive_failures: 0, consecutive_successes: 4 },
    { status: "degraded" }
  );
  assert.deepEqual(result, { status: "degraded", failures: 0, successes: 5 });
});

test("unconfigured infrastructure is not misreported as healthy or failed", () => {
  const result = deriveKuroStatus(
    { status: "unknown", consecutive_failures: 0, consecutive_successes: 0 },
    { status: "unconfigured" }
  );
  assert.deepEqual(result, { status: "unconfigured", failures: 0, successes: 0 });
});

test("overall status is unknown when monitor data is stale", () => {
  const result = summarizeKuroStatus(
    [{ status: "operational" }],
    new Date(0).toISOString(),
    Date.now()
  );
  assert.equal(result.status, "unknown");
  assert.equal(result.fresh, false);
});

test("overall status prioritizes outage over degraded state", () => {
  const now = Date.now();
  const result = summarizeKuroStatus(
    [{ status: "degraded" }, { status: "outage" }, { status: "operational" }],
    new Date(now).toISOString(),
    now
  );
  assert.equal(result.status, "outage");
  assert.equal(result.fresh, true);
});
