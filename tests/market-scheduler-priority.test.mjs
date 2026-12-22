import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const workerSource = readFileSync(new URL("../worker.js", import.meta.url), "utf8");
const scheduledStart = workerSource.indexOf("async scheduled(controller, env, ctx) {");
assert.notEqual(scheduledStart, -1, "Worker scheduled handler must exist");
const scheduledEnd = workerSource.indexOf("\n  },", scheduledStart);
assert.notEqual(scheduledEnd, -1, "Worker scheduled handler must close");
const scheduledSource = workerSource.slice(scheduledStart, scheduledEnd);

test("market BOT gets first access to the scheduled invocation subrequest budget", () => {
  const botIndex = scheduledSource.indexOf("handleKuroMarketScheduledBots(env");
  const statusIndex = scheduledSource.indexOf("runKuroStatusMonitor(env, scheduledAt)");
  const newsIndex = scheduledSource.indexOf("handleKuroMarketScheduledNews(env");
  assert.ok(botIndex >= 0, "scheduled handler must call the market BOT");
  assert.ok(statusIndex > botIndex, "status maintenance must run after the market BOT");
  assert.ok(newsIndex > botIndex, "market news processing must run after the market BOT");
  assert.match(scheduledSource, /MARKET_BOT_PRIORITY_SCHEDULER/);
  assert.match(scheduledSource, /catch \(marketBotError\)/);
});
