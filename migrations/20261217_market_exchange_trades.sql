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
