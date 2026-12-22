import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const workerSource = readFileSync(new URL("../worker.js", import.meta.url), "utf8");
const wranglerSource = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");

test("market BOT gets first access to the scheduled invocation subrequest budget", () => {
  const botIndex = workerSource.indexOf("marketBots = await handleKuroMarketScheduledBots(env");
  const statusIndex = workerSource.indexOf("await runKuroStatusMonitor(env, scheduledAt)");
  const newsIndex = workerSource.indexOf("marketNews = await handleKuroMarketScheduledNews(env");
  assert.ok(botIndex >= 0, "scheduled handler must call the market BOT");
  assert.ok(statusIndex > botIndex, "status maintenance must run after the market BOT");
  assert.ok(newsIndex > botIndex, "market news processing must run after the market BOT");
  assert.match(workerSource, /MARKET_BOT_PRIORITY_SCHEDULER/);
  assert.match(workerSource, /catch \(marketBotError\)/);
});

test("Free-plan Worker config does not contain unsupported custom resource limits", () => {
  assert.doesNotMatch(wranglerSource, /"limits"\s*:/);
  assert.doesNotMatch(wranglerSource, /"subrequests"\s*:/);
});
