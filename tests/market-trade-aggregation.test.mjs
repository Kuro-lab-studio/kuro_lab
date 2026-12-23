import test from "node:test";
import assert from "node:assert/strict";
import {
  ensureMarketTradeAggregationSchema,
  marketTradeDateJst
} from "../market-trade-aggregation.js";

test("Japan-market trade dates use JST rather than the Worker UTC date", () => {
  assert.equal(marketTradeDateJst("2026-12-22T15:00:00.000Z"), "2026-12-23");
  assert.equal(marketTradeDateJst("not-a-date"), "");
});

test("trade aggregation schema creates append-only ledgers, rollups and an atomic capture trigger", async () => {
  const executed = [];
  const db = {
    prepare(sql) {
      return {
        sql: String(sql),
        async run() {
          executed.push(String(sql));
          return { success: true };
        }
      };
    },
    async batch(statements) {
      for (const statement of statements) executed.push(statement.sql);
      return statements.map(() => ({ success: true }));
    }
  };

  await ensureMarketTradeAggregationSchema(db);
  const sql = executed.join("\n");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS market_user_trade_ledger/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS market_trade_archive/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS market_user_trade_daily_parts/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS market_bot_trade_daily_stats/);
  assert.match(sql, /CREATE TRIGGER IF NOT EXISTS market_capture_user_stock_trade_insert/);
  assert.match(sql, /CREATE TRIGGER IF NOT EXISTS market_capture_user_stock_trade/);
  assert.match(sql, /json_extract\(NEW\.history_json,'\$\[0\]\.eventId'\)/);
  assert.equal(executed.length, 13, "schema and triggers should be installed in one database batch");
  assert.match(sql, /INSERT OR IGNORE INTO market_user_trade_ledger/);

  const firstCount = executed.length;
  await ensureMarketTradeAggregationSchema(db);
  assert.equal(executed.length, firstCount, "schema setup should be memoized per database instance");
});

test("failed schema setup can be retried on the same database instance", async () => {
  let shouldFail = true;
  let attempts = 0;
  const db = {
    prepare() {
      return {
        async run() {
          attempts++;
          if (shouldFail) {
            shouldFail = false;
            throw new Error("temporary schema failure");
          }
          return { success: true };
        }
      };
    }
  };

  await assert.rejects(ensureMarketTradeAggregationSchema(db), /temporary schema failure/);
  await assert.doesNotReject(ensureMarketTradeAggregationSchema(db));
  assert.ok(attempts > 1);
});
