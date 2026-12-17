import test from "node:test";
import assert from "node:assert/strict";
import {
  MARKET_TURSO_SYSTEM_SCHEMA,
  MARKET_TURSO_SEEDED_ROW_COUNTS
} from "../market-turso-schema.js";

test("KURO MARKET canonical Turso schema contains every current business and system table", () => {
  const names = MARKET_TURSO_SYSTEM_SCHEMA.map(table => table.name);
  assert.equal(names.length, new Set(names).size);
  for (const required of [
    "market_shared_state", "market_user_accounts", "market_exchange_orders",
    "market_exchange_orders_migrations", "market_exchange_auction_runs", "market_admin_audit",
    "market_bot_settings", "market_bot_portfolio", "market_bot_accounts", "market_bot_trades",
    "market_bot_runtime", "market_bot_batches", "market_bot_trigger_state",
    "market_ai_company_settings", "market_ai_companies",
    "market_ai_company_decisions", "market_ai_company_actions",
    "market_company_credentials", "market_company_sessions", "market_company_auth_attempts",
    "market_supply_review_queue", "market_supply_review_control",
    "market_news_runtime", "market_news_sns_state", "market_news_sns_outbox",
    "market_currency_exchanges", "market_restore_backups", "market_exchange_trades"
  ]) assert.ok(names.includes(required), "missing canonical schema: " + required);
});

test("canonical table and index statements are idempotent and never contain business-row seeds", () => {
  for (const table of MARKET_TURSO_SYSTEM_SCHEMA) {
    assert.match(table.createSql, /^CREATE TABLE IF NOT EXISTS /i, table.name);
    for (const sql of table.indexes || []) assert.match(sql, /^CREATE INDEX IF NOT EXISTS /i, table.name);
  }
  const auctionRuns = MARKET_TURSO_SYSTEM_SCHEMA.find(table => table.name === "market_exchange_auction_runs");
  assert.ok(auctionRuns);
  assert.match(auctionRuns.createSql, /event_key TEXT PRIMARY KEY/);
  assert.ok((auctionRuns.indexes || []).some(sql => sql.includes("business_date,auction_type")));
  const orderBook = MARKET_TURSO_SYSTEM_SCHEMA.find(table => table.name === "market_exchange_orders");
  assert.ok(orderBook);
  assert.equal((orderBook.indexes || []).length >= 2, true);
  assert.deepEqual((orderBook.triggers || []).map(sql => /CREATE TRIGGER IF NOT EXISTS/.test(sql)), [true, true, true]);
  assert.deepEqual(MARKET_TURSO_SEEDED_ROW_COUNTS, {
    market_shared_state: 1,
    market_bot_settings: 1,
    market_bot_portfolio: 1,
    market_bot_runtime: 1,
    market_bot_trigger_state: 1,
    market_ai_company_settings: 1,
    market_supply_review_control: 1,
    market_news_sns_state: 1
  });
  for (const notSeeded of [
    "market_user_accounts", "market_bot_accounts", "market_bot_trades",
    "market_ai_companies", "market_ai_company_decisions",
    "market_ai_company_actions", "market_company_credentials",
    "market_company_sessions", "market_currency_exchanges",
    "market_news_sns_outbox", "market_restore_backups", "market_exchange_trades"
  ]) assert.equal(MARKET_TURSO_SEEDED_ROW_COUNTS[notSeeded], undefined, notSeeded);
});
