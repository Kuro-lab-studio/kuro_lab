import test from "node:test";
import assert from "node:assert/strict";
import {
  MARKET_TURSO_SYSTEM_SCHEMA,
  MARKET_TURSO_SEEDED_ROW_COUNTS
} from "../market-turso-schema.js";

test("KURO MARKET canonical Turso schema contains one market AI engine and current business tables",()=>{
 const names=MARKET_TURSO_SYSTEM_SCHEMA.map(table=>table.name);
 assert.equal(names.length,new Set(names).size);
 for(const required of [
  "market_shared_state","market_user_accounts","market_admin_audit",
  "market_bot_settings","market_bot_portfolio","market_bot_portfolios","market_bot_trades",
  "market_bot_runtime","market_bot_batches",
  "market_ai_company_settings","market_ai_companies",
  "market_ai_company_decisions","market_ai_company_actions",
  "market_company_credentials","market_company_sessions","market_company_auth_attempts",
  "market_supply_review_queue","market_supply_review_control",
  "market_news_runtime","market_news_sns_state","market_news_sns_outbox",
  "market_currency_exchanges","market_restore_backups",
  "market_user_trade_ledger","market_trade_archive","market_user_trade_daily_parts",
  "market_bot_trade_daily_stats","market_trade_archive_state"
 ])assert.ok(names.includes(required),"missing canonical schema: "+required);
 const ledger=MARKET_TURSO_SYSTEM_SCHEMA.find(table=>table.name==="market_user_trade_ledger");
 assert.ok(Array.isArray(ledger.triggers)&&ledger.triggers.length>=2,"stock trade INSERT and UPDATE capture triggers must be registered");
 for(const sql of ledger.triggers)assert.match(sql,/^CREATE TRIGGER IF NOT EXISTS /i);
 assert.equal(names.includes("market_bot_accounts"),false,"participant account table must not be created");
 assert.equal(names.includes("market_bot_trigger_state"),false,"obsolete trigger state must not be created");
});

test("market BOT settings schema supports cadence, activity, order sizing, timing and levels",()=>{
 const settings=MARKET_TURSO_SYSTEM_SCHEMA.find(table=>table.name==="market_bot_settings");
 assert.ok(settings);
 for(const column of [
  "min_interval_seconds","max_symbols_per_tick","activity_percent","max_order_value_kco",
  "level","strategy_mode","strategy_levels_json","timing_mode","adaptive_frequency","trading_start_minute","trading_end_minute",
  "ai_instruction","ai_instruction_config_json","ai_instruction_active","ai_instruction_updated_at",
  "ai_control_mode","ai_control_locks_json","ai_control_goal","ai_control_interval_minutes",
  "ai_control_last_run_at","ai_control_next_review_at","ai_control_last_summary","ai_control_last_error",
  "ai_control_last_config_json","ai_control_last_changed_json","ai_control_lock_until",
  "maker_spread_bps","maker_quote_size_percent","trader_order_size_percent"
 ])assert.ok(settings.createSql.includes(column),"missing setting column "+column);
});

test("canonical table and index statements are idempotent and only seed system rows",()=>{
 for(const table of MARKET_TURSO_SYSTEM_SCHEMA){
  assert.match(table.createSql,/^CREATE TABLE IF NOT EXISTS /i,table.name);
  for(const sql of table.indexes||[])assert.match(sql,/^CREATE INDEX IF NOT EXISTS /i,table.name);
 }
 assert.deepEqual(MARKET_TURSO_SEEDED_ROW_COUNTS,{
  market_shared_state:1,
  market_bot_settings:1,
  market_bot_portfolio:1,
  market_bot_portfolios:2,
  market_bot_runtime:1,
  market_ai_company_settings:1,
  market_supply_review_control:1,
  market_news_sns_state:1
 });
 for(const notSeeded of [
  "market_user_accounts","market_bot_accounts","market_bot_trades",
  "market_ai_companies","market_ai_company_decisions","market_ai_company_actions",
  "market_company_credentials","market_company_sessions","market_currency_exchanges",
  "market_news_sns_outbox","market_restore_backups"
 ])assert.equal(MARKET_TURSO_SEEDED_ROW_COUNTS[notSeeded],undefined,notSeeded);
});
