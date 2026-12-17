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
-- Central record of every completed secondary-market execution.
-- This ledger is append-only; balances and holdings remain in the existing account store.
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
