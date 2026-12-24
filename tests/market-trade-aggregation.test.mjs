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
  assert.match(sql, /CREATE TABLE IF NOT EXISTS market_trade_requests/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS market_user_trade_ledger/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS market_trade_archive/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS market_user_trade_daily_parts/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS market_bot_trade_daily_stats/);
  assert.match(sql, /CREATE TRIGGER IF NOT EXISTS market_capture_user_stock_trade_insert/);
  assert.match(sql, /CREATE TRIGGER IF NOT EXISTS market_capture_user_stock_trade/);
  assert.match(sql, /json_extract\(NEW\.history_json,'\$\[0\]\.eventId'\)/);
  assert.equal(executed.length, 14, "schema and triggers should be installed in one database batch");
  assert.match(sql, /INSERT OR IGNORE INTO market_user_trade_ledger/);

  const firstCount = executed.length;
  await ensureMarketTradeAggregationSchema(db);
  assert.equal(executed.length, firstCount, "schema setup should be memoized per database instance");
});

test("recent personal trade history reads individual rows from the ledger instead of the 100-item account cache", async () => {
  const db = {
    prepare(sql) {
      return {
        sql: String(sql),
        args: [],
        bind(...args) { this.args=args; return this; },
        async all() {
          return { results: [{
            event_id:"trade-1",user_id:"user-1",trade_date:"2026-12-23",
            symbol:"KRT",company_name:"KURO TEST",side:"buy",quantity:3,
            price:125.5,notional:376.5,fee:0.3765,trade_type:"secondary",
            traded_at:"2026-12-23T03:00:00.000Z",
            metadata_json:'{"primaryQ":0,"secondaryQ":3}'
          }] };
        }
      };
    },
    async batch() { return []; }
  };
  const { readKuroMarketRecentTradeHistory } = await import("../market-trade-aggregation.js");
  const rows = await readKuroMarketRecentTradeHistory(db,"user-1",2000);
  assert.equal(rows.length,1);
  assert.equal(rows[0].eventId,"trade-1");
  assert.equal(rows[0].sym,"KRT");
  assert.equal(rows[0].q,3);
  assert.equal(rows[0].p,125.5);
  assert.equal(rows[0].tradeDate,"2026-12-23");
  assert.equal(rows[0].secondaryQ,3);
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
