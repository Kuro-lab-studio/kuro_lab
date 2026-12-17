import test from "node:test";
import assert from "node:assert/strict";
import {
  chooseAggregateSide,
  handleKuroMarketBotsRequest,
  handleKuroMarketScheduledBots,
  getKuroMarketRandomBotSchedule,
  MARKET_BOT_VIRTUAL_POPULATION,
  MARKET_BOT_ACTIVE_PARTICIPANTS_PER_TICK
} from "../market-bots-d1.js";

function makeAggregateDb({ enabled = 1, companies = null } = {}) {
  const now = Date.UTC(2026, 11, 17, 1, 0, 0); // 10:00 JST, regular session
  const state = {
    cos: companies || [{
      s: "KRTC", n: "KURO TECH", sec: "Technology",
      p: 110, o: 100, op: 100, h: 110, l: 100, sh: 1000000, vol: 0
    }],
    fx: [], news: [], newsArticles: [], notice: null, halt: false,
    peg: { c: "USD", n: 1 },
    corp: { KRTC: { cash: 0, treasury: 0, primaryAvailableShares: 0, secondaryAvailableShares: 1000000, auth: 1000000 } },
    priceHistory: {}
  };
  const shared = {
    id: 1, state_json: JSON.stringify(state), version: 1,
    config_version: 1, last_tick_ms: now, updated_at: new Date(now).toISOString()
  };
  const portfolio = {
    id: 1, cash: 125000000, holdings_json: "{}", trade_count: 0,
    last_trade_at: null, version: 1
  };
  const runtime = { cursor_bot_id: "", last_run_at: null, last_batch_id: null, version: 1 };
  const triggerState = { market_signature: "", last_event_run_at_ms: 0, version: 1 };
  const settings = { enabled };
  const savedBatches = new Map();
  const trades = [];
  const calls = { portfolioUpdates: 0, accountReads: 0, legacyBotReads: 0, batches: 0, batchStatements: 0, legacyDeletes: 0 };

  function statement(sql, values = []) {
    return {
      sql, values,
      bind(...args) { return statement(sql, args); },
      async first() {
        if (/FROM market_bot_settings/.test(sql)) {
          return { enabled: settings.enabled, max_trades_per_tick: 6, cooldown_seconds: 120 };
        }
        if (/FROM market_bot_portfolio/.test(sql)) return portfolio;
        if (/FROM market_bot_runtime/.test(sql)) return runtime;
        if (/FROM market_bot_trigger_state/.test(sql)) return triggerState;
        if (/FROM market_bot_batches WHERE batch_id/.test(sql)) {
          return savedBatches.has(values[0]) ? { batch_id: values[0] } : null;
        }
        if (/FROM market_user_accounts/.test(sql) && /SUM\(/i.test(sql)) return { total: 0 };
        if (/FROM market_bot_accounts/.test(sql)) {
          calls.legacyBotReads++;
          return { total: 0 };
        }
        if (/FROM market_shared_state/.test(sql)) return shared;
        return null;
      },
      async all() {
        if (/FROM market_user_accounts/.test(sql) && /orders_json/.test(sql)) {
          calls.accountReads++;
          return { results: [] };
        }
        return { results: [] };
      },
      async run() {
        if (/CREATE TABLE IF NOT EXISTS market_bot_portfolio/.test(sql)) return { meta: { changes: 0 } };
        if (/INSERT OR IGNORE INTO market_bot_portfolio/.test(sql)) return { meta: { changes: 0 } };
        if (/DELETE FROM market_bot_accounts/.test(sql)) { calls.legacyDeletes++; return { meta: { changes: 0 } }; }
        if (/INSERT INTO market_bot_batches/.test(sql)) {
          if (savedBatches.has(values[0])) throw new Error("UNIQUE constraint failed: market_bot_batches.batch_id");
          savedBatches.set(values[0], { batch_id: values[0] });
          return { meta: { changes: 1 } };
        }
        if (/UPDATE market_bot_runtime SET/.test(sql)) {
          if (settings.enabled !== 1) return { meta: { changes: 0 } };
          runtime.cursor_bot_id = values[0];
          runtime.last_run_at = values[1];
          runtime.last_batch_id = values[2];
          runtime.version++;
          return { meta: { changes: 1 } };
        }
        if (/UPDATE market_bot_trigger_state SET/.test(sql)) {
          triggerState.market_signature = values[0];
          triggerState.last_event_run_at_ms = values[1];
          triggerState.version++;
          return { meta: { changes: 1 } };
        }
        if (/UPDATE market_bot_portfolio SET/.test(sql)) {
          portfolio.cash = values[0];
          portfolio.holdings_json = values[1];
          portfolio.trade_count += values[2];
          portfolio.last_trade_at = values[3];
          portfolio.version++;
          calls.portfolioUpdates++;
          return { meta: { changes: 1 } };
        }
        if (/UPDATE market_shared_state SET state_json=/.test(sql)) {
          shared.state_json = values[0];
          shared.version++;
          return { meta: { changes: 1 } };
        }
        if (/INSERT INTO market_bot_trades/.test(sql)) {
          trades.push({
            id: values[0], bot_id: values[1], symbol: values[2], side: values[3],
            quantity: values[4], price: values[5], notional: values[6], fee: values[7]
          });
          return { meta: { changes: 1 } };
        }
        if (/INSERT INTO market_tx_guard/.test(sql)) {
          return { meta: { changes: 1 } };
        }
        if (/DELETE FROM market_tx_guard/.test(sql)) return { meta: { changes: 0 } };
        return { meta: { changes: 1 } };
      }
    };
  }

  const db = {
    calls,
    prepare(sql) { return statement(sql); },
    async batch(statements) {
      calls.batches++;
      calls.batchStatements += statements.length;
      const results = [];
      for (const item of statements) results.push(await item.run());
      return results;
    }
  };

  return { db, shared, portfolio, runtime, triggerState, settings, savedBatches, trades, calls, now };
}

test("one aggregate BOT represents the 10,000-person pool without individual account rows", () => {
  assert.equal(MARKET_BOT_VIRTUAL_POPULATION, 10000);
  assert.equal(MARKET_BOT_ACTIVE_PARTICIPANTS_PER_TICK, 250);
  const company = { s: "KRTC", p: 110, o: 100 };
  assert.equal(chooseAggregateSide(company, { newsArticles: [] }, {}), "buy");
  assert.equal(chooseAggregateSide(company, { newsArticles: [] }, { q: 10, a: 100 }), "sell");
});


test("unauthorized BOT API requests do not run the legacy-account migration", async () => {
  const fixture = makeAggregateDb();
  const response = await handleKuroMarketBotsRequest(
    new Request("https://kurolab.cc.cd/api/kuro-market/bots", { method: "GET" }),
    { KURO_BACKEND_DB: fixture.db }
  );
  assert.equal(response.status, 401);
  assert.equal(fixture.calls.batches, 0);
  assert.equal(fixture.calls.legacyDeletes, 0);
});

test("scheduled BOT runs one batch and writes its aggregate portfolio once", async () => {
  const fixture = makeAggregateDb();
  const result = await handleKuroMarketScheduledBots(
    { KURO_BACKEND_DB: fixture.db },
    { scheduledTime: fixture.now, triggerType: "scheduled" }
  );
  assert.equal(result.virtualPopulation, 10000);
  assert.equal(result.evaluated, 10000);
  assert.equal(result.executed, 1);
  assert.equal(result.portfolioWrites, 1);
  assert.equal(fixture.calls.portfolioUpdates, 1);
  assert.equal(fixture.trades.length, 1);
  assert.equal(fixture.trades[0].bot_id, "kuro-market-aggregate");
  assert.equal(fixture.runtime.cursor_bot_id, "kuro-market-aggregate");
  assert.equal(fixture.portfolio.trade_count, 1);
  assert.ok(fixture.portfolio.cash < 125000000);
  const holdings = JSON.parse(fixture.portfolio.holdings_json);
  assert.ok(holdings.KRTC.q > 0);
  assert.equal(fixture.calls.legacyBotReads, 0);

  const retry = await handleKuroMarketScheduledBots(
    { KURO_BACKEND_DB: fixture.db },
    { scheduledTime: fixture.now, triggerType: "scheduled" }
  );
  assert.equal(retry.reason, "duplicate_batch");
  assert.equal(fixture.calls.portfolioUpdates, 1);
  assert.equal(fixture.trades.length, 1);
});

test("aggregate BOT honors stop switch before creating trades", async () => {
  const fixture = makeAggregateDb({ enabled: 0 });
  const result = await handleKuroMarketScheduledBots(
    { KURO_BACKEND_DB: fixture.db },
    { scheduledTime: fixture.now, triggerType: "scheduled" }
  );
  assert.equal(result.skipped, true);
  assert.equal(result.reason, "market_bots_disabled");
  assert.equal(fixture.calls.portfolioUpdates, 0);
  assert.equal(fixture.trades.length, 0);
});

test("large price movement can request one extra aggregate batch and deduplicates it", async () => {
  const fixture = makeAggregateDb();
  const options = {
    scheduledTime: fixture.now, triggerType: "scheduled",
    enableExtraTriggers: true
  };
  const first = await handleKuroMarketScheduledBots({ KURO_BACKEND_DB: fixture.db }, options);
  assert.equal(first.eventExtra?.skipped, false);
  assert.equal(fixture.savedBatches.size, 2);
  assert.equal(fixture.calls.portfolioUpdates, 1);
});

test("daily random BOT schedule is stable, sparse and avoids regular five-minute slots", () => {
  const scheduledAt = Date.UTC(2026, 11, 12, 0, 0, 0) - 9 * 60 * 60 * 1000;
  const first = getKuroMarketRandomBotSchedule(scheduledAt);
  const second = getKuroMarketRandomBotSchedule(scheduledAt + 12 * 60 * 60 * 1000);
  assert.equal(first.dayKey, "2026-12-12");
  assert.equal(first.count, first.slots.length);
  assert.ok(first.count === 2 || first.count === 3);
  assert.deepEqual(first.slots, second.slots);
  assert.ok(first.slots.every(minute => minute % 5 !== 0));
  for (let i = 0; i < first.slots.length; i++) {
    for (let j = i + 1; j < first.slots.length; j++) {
      const distance = Math.abs(first.slots[i] - first.slots[j]);
      assert.ok(Math.min(distance, 1440 - distance) >= 180);
    }
  }
});
