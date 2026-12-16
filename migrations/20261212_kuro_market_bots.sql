-- Dedicated KURO MARKET BOT investor pool and batched runtime.
-- This file is intentionally idempotent because the deploy workflow reapplies it.

CREATE TABLE IF NOT EXISTS market_bot_settings (
 id INTEGER PRIMARY KEY CHECK (id=1),
 enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
 max_trades_per_tick INTEGER NOT NULL DEFAULT 3 CHECK (max_trades_per_tick BETWEEN 1 AND 6),
 cooldown_seconds INTEGER NOT NULL DEFAULT 180 CHECK (cooldown_seconds BETWEEN 120 AND 3600),
 updated_at TEXT NOT NULL,
 updated_by TEXT
);
INSERT OR IGNORE INTO market_bot_settings(id,enabled,max_trades_per_tick,cooldown_seconds,updated_at,updated_by)
VALUES(1,1,3,180,CURRENT_TIMESTAMP,NULL);

CREATE TABLE IF NOT EXISTS market_bot_accounts (
 bot_id TEXT PRIMARY KEY,
 name TEXT NOT NULL,
 strategy TEXT NOT NULL,
 enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
 cash REAL NOT NULL DEFAULT 10000,
 holdings_json TEXT NOT NULL DEFAULT '{}',
 history_json TEXT NOT NULL DEFAULT '[]',
 trade_count INTEGER NOT NULL DEFAULT 0,
 last_trade_at TEXT,
 last_error TEXT NOT NULL DEFAULT '',
 version INTEGER NOT NULL DEFAULT 1,
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS market_bot_portfolio (
 id INTEGER PRIMARY KEY CHECK (id=1),
 cash REAL NOT NULL DEFAULT 125000000,
 holdings_json TEXT NOT NULL DEFAULT '{}',
 trade_count INTEGER NOT NULL DEFAULT 0,
 last_trade_at TEXT,
 version INTEGER NOT NULL DEFAULT 1,
 updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS market_bot_trades (
 id TEXT PRIMARY KEY,
 bot_id TEXT NOT NULL,
 symbol TEXT NOT NULL,
 side TEXT NOT NULL CHECK (side IN ('buy','sell')),
 quantity INTEGER NOT NULL,
 price REAL NOT NULL,
 notional REAL NOT NULL,
 fee REAL NOT NULL DEFAULT 0,
 created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_market_bots_schedule
 ON market_bot_accounts(enabled,last_trade_at,bot_id);
CREATE INDEX IF NOT EXISTS idx_market_bots_cursor
 ON market_bot_accounts(enabled,bot_id,last_trade_at);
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
