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
CREATE TABLE IF NOT EXISTS market_exchange_orders (
  order_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('buy','sell')),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  limit_price REAL NOT NULL CHECK (limit_price > 0),
  created_at_ms INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_market_exchange_orders_symbol_side_price_time
  ON market_exchange_orders(symbol,side,limit_price,created_at_ms,order_id);
CREATE INDEX IF NOT EXISTS idx_market_exchange_orders_user_symbol
  ON market_exchange_orders(user_id,symbol);
CREATE TABLE IF NOT EXISTS market_exchange_orders_migrations (
  version TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS market_exchange_orders_account_delete
  AFTER DELETE ON market_user_accounts
  BEGIN
    DELETE FROM market_exchange_orders WHERE user_id=OLD.user_id;
  END;
CREATE TABLE IF NOT EXISTS market_exchange_trades (
  trade_id TEXT PRIMARY KEY,
  symbol TEXT NOT NULL,
  buyer_user_id TEXT NOT NULL,
  seller_user_id TEXT NOT NULL,
  buy_order_id TEXT,
  sell_order_id TEXT,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  price REAL NOT NULL CHECK (price > 0),
  notional REAL NOT NULL,
  buyer_fee REAL NOT NULL DEFAULT 0,
  seller_fee REAL NOT NULL DEFAULT 0,
  mechanism TEXT NOT NULL CHECK (mechanism IN ('continuous','market','auction')),
  executed_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_market_exchange_trades_symbol_time
  ON market_exchange_trades(symbol, executed_at DESC);
CREATE INDEX IF NOT EXISTS idx_market_exchange_trades_time
  ON market_exchange_trades(executed_at DESC);
CREATE TABLE IF NOT EXISTS market_exchange_auction_runs (
  event_key TEXT PRIMARY KEY,
  business_date TEXT NOT NULL,
  auction_type TEXT NOT NULL CHECK (auction_type IN ('daily_reset','morning_open','afternoon_open','afternoon_close')),
  status TEXT NOT NULL CHECK (status IN ('running','completed','failed')),
  lease_until_ms INTEGER NOT NULL DEFAULT 0,
  executed_at TEXT,
  result_json TEXT,
  last_error TEXT
);
CREATE INDEX IF NOT EXISTS idx_market_exchange_auction_runs_date
  ON market_exchange_auction_runs(business_date,auction_type);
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


-- One aggregate market BOT portfolio and per-symbol execution history.
-- market_bot_accounts is retained only as an empty one-time legacy migration source.
CREATE TABLE IF NOT EXISTS market_bot_settings (
 id INTEGER PRIMARY KEY CHECK (id=1), enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
 max_trades_per_tick INTEGER NOT NULL DEFAULT 3 CHECK (max_trades_per_tick BETWEEN 1 AND 6),
 cooldown_seconds INTEGER NOT NULL DEFAULT 180 CHECK (cooldown_seconds BETWEEN 120 AND 3600),
 updated_at TEXT NOT NULL, updated_by TEXT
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
CREATE TABLE IF NOT EXISTS market_bot_accounts (
 bot_id TEXT PRIMARY KEY, name TEXT NOT NULL, strategy TEXT NOT NULL,
 enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)), cash REAL NOT NULL DEFAULT 10000,
 holdings_json TEXT NOT NULL DEFAULT '{}', history_json TEXT NOT NULL DEFAULT '[]',
 trade_count INTEGER NOT NULL DEFAULT 0, last_trade_at TEXT, last_error TEXT NOT NULL DEFAULT '',
 version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS market_bot_trades (
 id TEXT PRIMARY KEY, bot_id TEXT NOT NULL, symbol TEXT NOT NULL,
 side TEXT NOT NULL CHECK (side IN ('buy','sell')), quantity INTEGER NOT NULL,
 price REAL NOT NULL, notional REAL NOT NULL, fee REAL NOT NULL DEFAULT 0, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_market_bots_schedule ON market_bot_accounts(enabled,last_trade_at,bot_id);
CREATE INDEX IF NOT EXISTS idx_market_bot_trades_created ON market_bot_trades(created_at DESC);
