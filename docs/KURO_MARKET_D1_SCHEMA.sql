-- KURO MARKET shared economy schema.
-- Applied to the production KURO_BACKEND_DB (kuro-backend-data).
CREATE TABLE IF NOT EXISTS market_shared_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  state_json TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  config_version INTEGER NOT NULL DEFAULT 1,
  last_tick_ms INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  updated_by TEXT
);
CREATE TABLE IF NOT EXISTS market_user_accounts (
  user_id TEXT PRIMARY KEY,
  cash REAL NOT NULL DEFAULT 0,
  holdings_json TEXT NOT NULL DEFAULT '{}',
  wallets_json TEXT NOT NULL DEFAULT '{}',
  orders_json TEXT NOT NULL DEFAULT '[]',
  history_json TEXT NOT NULL DEFAULT '[]',
  fx_history_json TEXT NOT NULL DEFAULT '[]',
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS market_admin_audit (
  id TEXT PRIMARY KEY,
  actor_user_id TEXT NOT NULL,
  action TEXT NOT NULL,
  target_user_id TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_market_accounts_updated ON market_user_accounts(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_market_audit_created ON market_admin_audit(created_at DESC);
CREATE TABLE IF NOT EXISTS market_tx_guard (
  ok INTEGER NOT NULL CHECK (ok = 1)
);


-- One background market AI engine, one consolidated portfolio, and per-symbol fills.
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
-- Legacy single-row shadow. The live capital is held only in the two portfolios below.
CREATE TABLE IF NOT EXISTS market_bot_portfolio (
 id INTEGER PRIMARY KEY CHECK (id=1),
 cash REAL NOT NULL DEFAULT 0,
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
CREATE INDEX IF NOT EXISTS idx_market_bot_portfolios_updated ON market_bot_portfolios(updated_at DESC);
CREATE TABLE IF NOT EXISTS market_bot_trades (
 id TEXT PRIMARY KEY, bot_id TEXT NOT NULL, symbol TEXT NOT NULL,
 side TEXT NOT NULL CHECK (side IN ('buy','sell')), quantity INTEGER NOT NULL,
 price REAL NOT NULL, notional REAL NOT NULL, fee REAL NOT NULL DEFAULT 0, created_at TEXT NOT NULL,
 match_id TEXT NOT NULL DEFAULT '', counterparty_bot_id TEXT NOT NULL DEFAULT '',
 trade_type TEXT NOT NULL DEFAULT 'bot_user'
);
CREATE INDEX IF NOT EXISTS idx_market_bot_trades_created ON market_bot_trades(created_at DESC);
