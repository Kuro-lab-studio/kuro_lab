import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const workerSource = readFileSync(new URL("../worker.js", import.meta.url), "utf8");
const wranglerSource = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
const payrollSource = readFileSync(new URL("../kuro-market-d1.js", import.meta.url), "utf8");
const botSource = readFileSync(new URL("../market-bots-d1.js", import.meta.url), "utf8");

test("market BOT gets first access to the scheduled invocation subrequest budget", () => {
  const botDispatchIndex = workerSource.indexOf("const botRunnerNamespace = env?.KURO_MARKET_BOT_RUNNER");
  const botFallbackIndex = workerSource.indexOf('marketBots = await withKuroMarketTursoUsageScope("SCHEDULED market bots fallback"');
  const botIndex = Math.min(botDispatchIndex, botFallbackIndex);
  const statusIndex = workerSource.indexOf('withKuroMarketTursoUsageScope("SCHEDULED status monitor"');
  const newsIndex = workerSource.indexOf('withKuroMarketTursoUsageScope("SCHEDULED market news"');
  assert.ok(botIndex >= 0, "scheduled handler must call the market BOT");
  assert.ok(statusIndex > botIndex, "status maintenance must run after the market BOT");
  assert.ok(newsIndex > botIndex, "market news processing must run after the market BOT");
  assert.match(workerSource, /MARKET_BOT_PRIORITY_SCHEDULER/);
  assert.match(workerSource, /catch \(marketBotError\)/);
});
 
test("heavy KURO MARKET scheduled jobs use exclusive minute lanes", () => {
  assert.match(workerSource, /const runMarketNews = isHourlyMaintenance \|\| minuteOfHour % 5 === 1;/);
  assert.match(workerSource, /const runMarketPayroll = minuteOfHour % 5 === 2;/);
  assert.match(workerSource, /const runMarketSupplyReview = minuteOfHour % 5 === 3;/);
  assert.match(workerSource, /const runMarketEconomy = minuteOfHour % 15 === 10;/);
  assert.match(workerSource, /const runMarketAiCompanies = minuteOfHour === 5 \|\| minuteOfHour === 35;/);
  assert.match(workerSource, /const runMarketSnapshot = minuteOfHour % 10 === 9;/);
  assert.match(workerSource, /if \(runMarketNews\) \{/);
  assert.match(workerSource, /runMarketAiCompanies\s*\?/);
  assert.match(workerSource, /runMarketPayroll\s*\?/);
  assert.match(workerSource, /runMarketSupplyReview\s*\?/);
  assert.match(workerSource, /runMarketEconomy\s*\?/);
  assert.match(workerSource, /if \(runMarketSnapshot\) \{/);

  for (let minute = 0; minute < 60; minute++) {
    const lanes = [
      minute === 0 || minute % 5 === 1,
      minute % 5 === 2,
      minute % 5 === 3,
      minute % 15 === 10,
      minute === 5 || minute === 35,
      minute % 10 === 9
    ].filter(Boolean).length;
    assert.ok(lanes <= 1, `more than one heavy market lane at minute ${minute}`);
  }
});

test("scheduled payroll processes one due employee per lane and BOT reports its storage source", () => {
  assert.match(payrollSource, /last_attempt_at<=\?\) ORDER BY next_pay_at ASC LIMIT 1/);
  assert.match(botSource, /databaseSource:db\?\.__kuroMarketDatabaseSource==="turso"\?"turso":"d1"/);
  assert.match(botSource, /databaseSource,/);
});

test("Free-plan Worker config does not contain unsupported custom resource limits", () => {
  assert.doesNotMatch(wranglerSource, /"limits"\s*:/);
  assert.doesNotMatch(wranglerSource, /"subrequests"\s*:/);
});
