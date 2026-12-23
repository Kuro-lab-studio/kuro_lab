-- KURO MARKET aggregate BOT portfolio and batched runtime.
-- This file is intentionally idempotent because the deploy workflow reapplies it.

CREATE TABLE IF NOT EXISTS market_bot_settings (
 id INTEGER PRIMARY KEY CHECK (id=1),
 enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
 max_trades_per_tick INTEGER NOT NULL DEFAULT 3 CHECK (max_trades_per_tick BETWEEN 1 AND 6),
 cooldown_seconds INTEGER NOT NULL DEFAULT 180 CHECK (cooldown_seconds BETWEEN 120 AND 3600),
 min_interval_seconds INTEGER NOT NULL DEFAULT 300,
 max_symbols_per_tick INTEGER NOT NULL DEFAULT 3,
 activity_percent INTEGER NOT NULL DEFAULT 100,
 max_order_value_kco REAL NOT NULL DEFAULT 625000,
 level INTEGER NOT NULL DEFAULT 50,
 strategy_mode TEXT NOT NULL DEFAULT 'balanced',
 strategy_levels_json TEXT NOT NULL DEFAULT '{"balanced":50,"active":500,"trend":50,"volatility":50,"defensive":50,"news":50}',
 timing_mode TEXT NOT NULL DEFAULT 'interval',
 adaptive_frequency INTEGER NOT NULL DEFAULT 1,
 trading_start_minute INTEGER NOT NULL DEFAULT 0,
 trading_end_minute INTEGER NOT NULL DEFAULT 1439,
 updated_at TEXT NOT NULL,
 updated_by TEXT
);
-- Seed only columns shared with the pre-existing D1 schema.
-- The Worker adds newer settings columns idempotently using PRAGMA table_info
-- before reading or updating the expanded settings row.
INSERT OR IGNORE INTO market_bot_settings(
 id,enabled,max_trades_per_tick,cooldown_seconds,updated_at,updated_by
) VALUES(1,1,3,180,CURRENT_TIMESTAMP,NULL);

CREATE TABLE IF NOT EXISTS market_bot_portfolio (
 id INTEGER PRIMARY KEY CHECK (id=1),
 cash REAL NOT NULL DEFAULT 125000000,
 holdings_json TEXT NOT NULL DEFAULT '{}',
 orders_json TEXT NOT NULL DEFAULT '[]',
 trade_count INTEGER NOT NULL DEFAULT 0,
 last_trade_at TEXT,
 version INTEGER NOT NULL DEFAULT 1,
 updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS market_bot_portfolios (
 bot_id TEXT PRIMARY KEY,
 bot_name TEXT NOT NULL,
 role TEXT NOT NULL,
 cash REAL NOT NULL DEFAULT 0,
 holdings_json TEXT NOT NULL DEFAULT '{}',
 orders_json TEXT NOT NULL DEFAULT '[]',
 trade_count INTEGER NOT NULL DEFAULT 0,
 last_trade_at TEXT,
 version INTEGER NOT NULL DEFAULT 1,
 updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_market_bot_portfolios_updated
 ON market_bot_portfolios(updated_at DESC);

CREATE TABLE IF NOT EXISTS market_bot_trades (
 id TEXT PRIMARY KEY,
 bot_id TEXT NOT NULL,
 symbol TEXT NOT NULL,
 side TEXT NOT NULL CHECK (side IN ('buy','sell')),
 quantity INTEGER NOT NULL,
 price REAL NOT NULL,
 notional REAL NOT NULL,
 fee REAL NOT NULL DEFAULT 0,
 created_at TEXT NOT NULL,
 match_id TEXT NOT NULL DEFAULT '',
 counterparty_bot_id TEXT NOT NULL DEFAULT '',
 trade_type TEXT NOT NULL DEFAULT 'bot_user'
);
CREATE TABLE IF NOT EXISTS market_bot_portfolios (
 bot_id TEXT PRIMARY KEY,
 bot_name TEXT NOT NULL,
 role TEXT NOT NULL,
 cash REAL NOT NULL DEFAULT 0,
 holdings_json TEXT NOT NULL DEFAULT '{}',
 orders_json TEXT NOT NULL DEFAULT '[]',
 trade_count INTEGER NOT NULL DEFAULT 0,
 last_trade_at TEXT,
 version INTEGER NOT NULL DEFAULT 1,
 updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_market_bot_portfolios_updated
 ON market_bot_portfolios(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_market_bot_trades_created
 ON market_bot_trades(created_at DESC);

CREATE TABLE IF NOT EXISTS market_bot_runtime (
 id INTEGER PRIMARY KEY CHECK (id=1),
 cursor_bot_id TEXT NOT NULL DEFAULT '',
 last_run_at TEXT,
 last_batch_id TEXT,
 version INTEGER NOT NULL DEFAULT 1,
 updated_at TEXT NOT NULL
);
INSERT OR IGNORE INTO market_bot_runtime(id,cursor_bot_id,last_run_at,last_batch_id,version,updated_at)
VALUES(1,'',NULL,NULL,1,CURRENT_TIMESTAMP);

CREATE TABLE IF NOT EXISTS market_bot_batches (
 batch_id TEXT PRIMARY KEY,
 scheduled_at_ms INTEGER NOT NULL,
 evaluated_count INTEGER NOT NULL DEFAULT 0,
 trade_count INTEGER NOT NULL DEFAULT 0,
 volume INTEGER NOT NULL DEFAULT 0,
 notional REAL NOT NULL DEFAULT 0,
 created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_market_bot_batches_created
 ON market_bot_batches(scheduled_at_ms DESC);

-- Convert the old 10,000 per-investor rows into one aggregate portfolio once.
-- Cash and weighted-average acquisition prices are preserved; individual accounts are removed.
WITH holding_totals AS (
 SELECT
  holding.key AS symbol,
  SUM(CASE WHEN CAST(COALESCE(json_extract(holding.value,'$.q'),0) AS REAL)>0
      THEN CAST(json_extract(holding.value,'$.q') AS REAL) ELSE 0 END) AS quantity,
  SUM(CASE WHEN CAST(COALESCE(json_extract(holding.value,'$.q'),0) AS REAL)>0
      THEN CAST(json_extract(holding.value,'$.q') AS REAL) *
        MAX(0,CAST(COALESCE(json_extract(holding.value,'$.a'),0) AS REAL))
      ELSE 0 END) AS cost_basis
 FROM market_bot_accounts AS account,
      json_each(CASE WHEN json_valid(account.holdings_json)=1 THEN account.holdings_json ELSE '{}' END) AS holding
 GROUP BY holding.key
 HAVING quantity>0
)
INSERT OR IGNORE INTO market_bot_portfolio(
 id,cash,holdings_json,trade_count,last_trade_at,version,updated_at
)
SELECT
 1,
 COALESCE((SELECT SUM(MAX(0,CAST(cash AS REAL))) FROM market_bot_accounts),125000000),
 COALESCE((
   SELECT json_group_object(symbol,json_object(
     'q',quantity,'a',CASE WHEN quantity>0 THEN cost_basis/quantity ELSE 0 END
   )) FROM holding_totals
 ),'{}'),
 COALESCE((SELECT SUM(trade_count) FROM market_bot_accounts),0),
 (SELECT MAX(last_trade_at) FROM market_bot_accounts),
 1,
 CURRENT_TIMESTAMP;

DELETE FROM market_bot_accounts;
