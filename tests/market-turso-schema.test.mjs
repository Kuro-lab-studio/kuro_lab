import test from "node:test";
import assert from "node:assert/strict";
import {
  MARKET_TURSO_SYSTEM_SCHEMA,
  MARKET_TURSO_SEEDED_TABLES
} from "../market-turso-schema.js";

test("KURO MARKET canonical Turso schema contains every current business and system table", () => {
  const names = MARKET_TURSO_SYSTEM_SCHEMA.map(table => table.name);
  assert.equal(names.length, new Set(names).size);
  for (const required of [
    "market_shared_state", "market_user_accounts", "market_admin_audit",
    "market_bot_settings", "market_bot_accounts", "market_bot_trades",
    "market_bot_runtime", "market_bot_batches", "market_bot_trigger_state",
    "market_ai_company_settings", "market_ai_companies",
    "market_ai_company_decisions", "market_ai_company_actions",
    "market_company_credentials", "market_company_sessions", "market_company_auth_attempts",
    "market_supply_review_queue", "market_supply_review_control",
    "market_news_runtime", "market_news_sns_state", "market_news_sns_outbox",
    "market_currency_exchanges", "market_restore_backups"
  ]) assert.ok(names.includes(required), "missing canonical schema: " + required);
});

test("canonical table and index statements are idempotent and never contain business-row seeds", () => {
  for (const table of MARKET_TURSO_SYSTEM_SCHEMA) {
    assert.match(table.createSql, /^CREATE TABLE IF NOT EXISTS /i, table.name);
    for (const sql of table.indexes || []) assert.match(sql, /^CREATE INDEX IF NOT EXISTS /i, table.name);
  }
  assert.deepEqual([...MARKET_TURSO_SEEDED_TABLES].sort(), [
    "market_ai_company_settings",
    "market_bot_runtime",
    "market_bot_settings",
    "market_bot_trigger_state",
    "market_news_sns_state",
    "market_shared_state",
    "market_supply_review_control"
  ]);
  for (const forbidden of [
    "market_user_accounts", "market_bot_accounts", "market_bot_trades",
    "market_ai_companies", "market_ai_company_decisions",
    "market_ai_company_actions", "market_company_credentials",
    "market_company_sessions", "market_currency_exchanges",
    "market_news_sns_outbox", "market_restore_backups"
  ]) assert.equal(MARKET_TURSO_SEEDED_TABLES.has(forbidden), false, forbidden);
});
