/**
 * Canonical KURO MARKET storage schema.
 *
 * These are structures only. The reset process never seeds prior users,
 * companies, shares, BOT investors, AI companies, products, orders or histories.
 */
export const MARKET_TURSO_SYSTEM_SCHEMA = [
  {
    name: "market_shared_state",
    createSql: `CREATE TABLE IF NOT EXISTS market_shared_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      state_json TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      config_version INTEGER NOT NULL DEFAULT 1,
      last_tick_ms INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      updated_by TEXT
    )`
  },
  {
    name: "market_user_accounts",
    createSql: `CREATE TABLE IF NOT EXISTS market_user_accounts (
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
    )`,
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_market_accounts_updated ON market_user_accounts(updated_at DESC)"
    ]
  },
  {
    name: "market_exchange_orders",
    createSql: `CREATE TABLE IF NOT EXISTS market_exchange_orders (
      order_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      symbol TEXT NOT NULL,
      side TEXT NOT NULL CHECK (side IN ('buy','sell')),
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      limit_price REAL NOT NULL CHECK (limit_price > 0),
      created_at_ms INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    )`,
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_market_exchange_orders_symbol_side_price_time ON market_exchange_orders(symbol,side,limit_price,created_at_ms,order_id)",
      "CREATE INDEX IF NOT EXISTS idx_market_exchange_orders_user_symbol ON market_exchange_orders(user_id,symbol)"
    ],
    triggers: [
      `CREATE TRIGGER IF NOT EXISTS market_exchange_orders_account_insert
       AFTER INSERT ON market_user_accounts
       BEGIN
         INSERT OR REPLACE INTO market_exchange_orders(
           order_id,user_id,symbol,side,quantity,limit_price,created_at_ms,updated_at
         )
         SELECT
           CAST(json_extract(item.value,'$.id') AS TEXT),
           NEW.user_id,
           UPPER(TRIM(CAST(json_extract(item.value,'$.sym') AS TEXT))),
           LOWER(TRIM(CAST(json_extract(item.value,'$.side') AS TEXT))),
           CAST(json_extract(item.value,'$.q') AS INTEGER),
           CAST(json_extract(item.value,'$.lp') AS REAL),
           CAST(COALESCE(json_extract(item.value,'$.createdAtMs'),0) AS INTEGER),
           NEW.updated_at
         FROM json_each(CASE WHEN json_valid(NEW.orders_json)=1 THEN NEW.orders_json ELSE '[]' END) AS item
         WHERE COALESCE(CAST(json_extract(item.value,'$.id') AS TEXT),'')<>''
           AND UPPER(TRIM(CAST(json_extract(item.value,'$.sym') AS TEXT)))<>''
           AND LOWER(TRIM(CAST(json_extract(item.value,'$.side') AS TEXT))) IN ('buy','sell')
           AND CAST(COALESCE(json_extract(item.value,'$.q'),0) AS INTEGER)>0
           AND CAST(COALESCE(json_extract(item.value,'$.lp'),0) AS REAL)>0;
       END`,
      `CREATE TRIGGER IF NOT EXISTS market_exchange_orders_account_update
       AFTER UPDATE OF orders_json ON market_user_accounts
       BEGIN
         DELETE FROM market_exchange_orders WHERE user_id=NEW.user_id;
         INSERT OR REPLACE INTO market_exchange_orders(
           order_id,user_id,symbol,side,quantity,limit_price,created_at_ms,updated_at
         )
         SELECT
           CAST(json_extract(item.value,'$.id') AS TEXT),
           NEW.user_id,
           UPPER(TRIM(CAST(json_extract(item.value,'$.sym') AS TEXT))),
           LOWER(TRIM(CAST(json_extract(item.value,'$.side') AS TEXT))),
           CAST(json_extract(item.value,'$.q') AS INTEGER),
           CAST(json_extract(item.value,'$.lp') AS REAL),
           CAST(COALESCE(json_extract(item.value,'$.createdAtMs'),0) AS INTEGER),
           NEW.updated_at
         FROM json_each(CASE WHEN json_valid(NEW.orders_json)=1 THEN NEW.orders_json ELSE '[]' END) AS item
         WHERE COALESCE(CAST(json_extract(item.value,'$.id') AS TEXT),'')<>''
           AND UPPER(TRIM(CAST(json_extract(item.value,'$.sym') AS TEXT)))<>''
           AND LOWER(TRIM(CAST(json_extract(item.value,'$.side') AS TEXT))) IN ('buy','sell')
           AND CAST(COALESCE(json_extract(item.value,'$.q'),0) AS INTEGER)>0
           AND CAST(COALESCE(json_extract(item.value,'$.lp'),0) AS REAL)>0;
       END`,
      `CREATE TRIGGER IF NOT EXISTS market_exchange_orders_account_delete
       AFTER DELETE ON market_user_accounts
       BEGIN
         DELETE FROM market_exchange_orders WHERE user_id=OLD.user_id;
       END`
    ]
  },
  {
    name: "market_exchange_orders_migrations",
    createSql: `CREATE TABLE IF NOT EXISTS market_exchange_orders_migrations (
      version TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    )`
  },
  {
    name: "market_exchange_trades",
    createSql: `CREATE TABLE IF NOT EXISTS market_exchange_trades (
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
    )`,
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_market_exchange_trades_symbol_time ON market_exchange_trades(symbol,executed_at DESC)",
      "CREATE INDEX IF NOT EXISTS idx_market_exchange_trades_time ON market_exchange_trades(executed_at DESC)"
    ]
  },
  {
    name: "market_exchange_auction_runs",
    createSql: `CREATE TABLE IF NOT EXISTS market_exchange_auction_runs (
      event_key TEXT PRIMARY KEY,
      business_date TEXT NOT NULL,
      auction_type TEXT NOT NULL CHECK (auction_type IN ('morning_open','afternoon_open','afternoon_close')),
      status TEXT NOT NULL CHECK (status IN ('running','completed','failed')),
      lease_until_ms INTEGER NOT NULL DEFAULT 0,
      executed_at TEXT,
      result_json TEXT,
      last_error TEXT
    )`,
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_market_exchange_auction_runs_date ON market_exchange_auction_runs(business_date,auction_type)"
    ]
  },
  {
    name: "market_admin_audit",
    createSql: `CREATE TABLE IF NOT EXISTS market_admin_audit (
      id TEXT PRIMARY KEY,
      actor_user_id TEXT NOT NULL,
      action TEXT NOT NULL,
      target_user_id TEXT,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    )`,
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_market_audit_created ON market_admin_audit(created_at DESC)"
    ]
  },
  {
    name: "market_tx_guard",
    createSql: "CREATE TABLE IF NOT EXISTS market_tx_guard (ok INTEGER NOT NULL CHECK (ok = 1))"
  },
  {
    name: "market_bot_settings",
    createSql: `CREATE TABLE IF NOT EXISTS market_bot_settings (
      id INTEGER PRIMARY KEY CHECK (id=1),
      enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
      max_trades_per_tick INTEGER NOT NULL DEFAULT 3 CHECK (max_trades_per_tick BETWEEN 1 AND 6),
      cooldown_seconds INTEGER NOT NULL DEFAULT 180 CHECK (cooldown_seconds BETWEEN 120 AND 3600),
      updated_at TEXT NOT NULL,
      updated_by TEXT
    )`
  },
  {
    name: "market_bot_portfolio",
    createSql: `CREATE TABLE IF NOT EXISTS market_bot_portfolio (
      id INTEGER PRIMARY KEY CHECK (id=1),
      cash REAL NOT NULL DEFAULT 125000000,
      holdings_json TEXT NOT NULL DEFAULT '{}',
      trade_count INTEGER NOT NULL DEFAULT 0,
      last_trade_at TEXT,
      version INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    )`
  },
  {
    name: "market_bot_accounts",
    createSql: `CREATE TABLE IF NOT EXISTS market_bot_accounts (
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
    )`,
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_market_bots_schedule ON market_bot_accounts(enabled,last_trade_at,bot_id)",
      "CREATE INDEX IF NOT EXISTS idx_market_bots_cursor ON market_bot_accounts(enabled,bot_id,last_trade_at)"
    ]
  },
  {
    name: "market_bot_trades",
    createSql: `CREATE TABLE IF NOT EXISTS market_bot_trades (
      id TEXT PRIMARY KEY,
      bot_id TEXT NOT NULL,
      symbol TEXT NOT NULL,
      side TEXT NOT NULL CHECK (side IN ('buy','sell')),
      quantity INTEGER NOT NULL,
      price REAL NOT NULL,
      notional REAL NOT NULL,
      fee REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    )`,
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_market_bot_trades_created ON market_bot_trades(created_at DESC)"
    ]
  },
  {
    name: "market_bot_runtime",
    createSql: `CREATE TABLE IF NOT EXISTS market_bot_runtime (
      id INTEGER PRIMARY KEY CHECK (id=1),
      cursor_bot_id TEXT NOT NULL DEFAULT '',
      last_run_at TEXT,
      last_batch_id TEXT,
      version INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    )`
  },
  {
    name: "market_bot_batches",
    createSql: `CREATE TABLE IF NOT EXISTS market_bot_batches (
      batch_id TEXT PRIMARY KEY,
      scheduled_at_ms INTEGER NOT NULL,
      evaluated_count INTEGER NOT NULL DEFAULT 0,
      trade_count INTEGER NOT NULL DEFAULT 0,
      volume INTEGER NOT NULL DEFAULT 0,
      notional REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    )`,
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_market_bot_batches_created ON market_bot_batches(scheduled_at_ms DESC)"
    ]
  },
  {
    name: "market_bot_trigger_state",
    createSql: `CREATE TABLE IF NOT EXISTS market_bot_trigger_state (
      id INTEGER PRIMARY KEY CHECK (id=1),
      market_signature TEXT NOT NULL DEFAULT '',
      last_event_run_at_ms INTEGER NOT NULL DEFAULT 0,
      version INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    )`
  },
  {
    name: "market_ai_company_settings",
    createSql: `CREATE TABLE IF NOT EXISTS market_ai_company_settings (
      id INTEGER PRIMARY KEY CHECK (id=1),
      enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),
      interval_minutes INTEGER NOT NULL DEFAULT 360 CHECK (interval_minutes IN (360,720,1440)),
      max_runs_per_tick INTEGER NOT NULL DEFAULT 1 CHECK (max_runs_per_tick BETWEEN 1 AND 2),
      updated_at TEXT NOT NULL,
      updated_by TEXT
    )`
  },
  {
    name: "market_ai_companies",
    createSql: `CREATE TABLE IF NOT EXISTS market_ai_companies (
      symbol TEXT PRIMARY KEY,
      company_name TEXT NOT NULL,
      persona TEXT NOT NULL CHECK (persona IN ('growth','stability','efficiency','innovation','value')),
      enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
      cash REAL NOT NULL DEFAULT 100000,
      revenue REAL NOT NULL DEFAULT 24000,
      expenses REAL NOT NULL DEFAULT 18000,
      net_profit REAL NOT NULL DEFAULT 6000,
      cumulative_revenue REAL NOT NULL DEFAULT 0,
      cumulative_expenses REAL NOT NULL DEFAULT 0,
      reputation REAL NOT NULL DEFAULT 50,
      research_points REAL NOT NULL DEFAULT 0,
      decision_count INTEGER NOT NULL DEFAULT 0,
      last_action TEXT NOT NULL DEFAULT '',
      last_summary TEXT NOT NULL DEFAULT '',
      last_decision_at TEXT,
      next_run_at TEXT,
      last_error TEXT NOT NULL DEFAULT '',
      version INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_market_ai_companies_schedule ON market_ai_companies(enabled,next_run_at,symbol)"
    ]
  },
  {
    name: "market_ai_company_decisions",
    createSql: `CREATE TABLE IF NOT EXISTS market_ai_company_decisions (
      id TEXT PRIMARY KEY,
      symbol TEXT NOT NULL,
      action TEXT NOT NULL CHECK (action IN ('marketing','research','expansion','efficiency','hold')),
      budget_kco REAL NOT NULL DEFAULT 0,
      revenue REAL NOT NULL DEFAULT 0,
      expenses REAL NOT NULL DEFAULT 0,
      net_profit REAL NOT NULL DEFAULT 0,
      headline TEXT NOT NULL,
      summary TEXT NOT NULL,
      rationale TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`,
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_market_ai_company_decisions_created ON market_ai_company_decisions(created_at DESC)",
      "CREATE INDEX IF NOT EXISTS idx_market_ai_company_decisions_symbol_created ON market_ai_company_decisions(symbol,created_at DESC)"
    ]
  },
  {
    name: "market_ai_company_actions",
    createSql: `CREATE TABLE IF NOT EXISTS market_ai_company_actions (
      id TEXT PRIMARY KEY,
      symbol TEXT NOT NULL,
      action_type TEXT NOT NULL CHECK (action_type IN ('company_update','share_issue')),
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    )`,
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_market_ai_company_actions_created ON market_ai_company_actions(created_at DESC)",
      "CREATE INDEX IF NOT EXISTS idx_market_ai_company_actions_symbol_created ON market_ai_company_actions(symbol,created_at DESC)"
    ]
  },
  {
    name: "market_company_credentials",
    createSql: `CREATE TABLE IF NOT EXISTS market_company_credentials (
      company_symbol TEXT PRIMARY KEY,
      password_salt TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      password_iterations INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      updated_by TEXT NOT NULL
    )`
  },
  {
    name: "market_company_sessions",
    createSql: `CREATE TABLE IF NOT EXISTS market_company_sessions (
      token_hash TEXT PRIMARY KEY,
      company_symbol TEXT NOT NULL,
      user_id TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    )`,
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_market_company_sessions_lookup ON market_company_sessions(company_symbol,user_id,expires_at)"
    ]
  },
  {
    name: "market_company_auth_attempts",
    createSql: `CREATE TABLE IF NOT EXISTS market_company_auth_attempts (
      company_symbol TEXT NOT NULL,
      user_id TEXT NOT NULL,
      fail_count INTEGER NOT NULL,
      window_started_at INTEGER NOT NULL,
      blocked_until INTEGER,
      PRIMARY KEY(company_symbol,user_id)
    )`
  },
  {
    name: "market_supply_review_queue",
    createSql: `CREATE TABLE IF NOT EXISTS market_supply_review_queue (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      job_id TEXT NOT NULL UNIQUE,
      symbol TEXT NOT NULL,
      offer_id TEXT NOT NULL,
      review_key TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_at INTEGER NOT NULL DEFAULT 0,
      locked_until INTEGER,
      last_error TEXT,
      result_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(symbol,offer_id,review_key)
    )`,
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_market_supply_review_queue_ready ON market_supply_review_queue(status,next_attempt_at,seq)"
    ]
  },
  {
    name: "market_supply_review_control",
    createSql: `CREATE TABLE IF NOT EXISTS market_supply_review_control (
      id INTEGER PRIMARY KEY CHECK(id=1),
      next_allowed_at INTEGER NOT NULL DEFAULT 0
    )`
  },
  {
    name: "market_news_runtime",
    createSql: `CREATE TABLE IF NOT EXISTS market_news_runtime (
      id TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`
  },
  {
    name: "market_news_sns_state",
    createSql: `CREATE TABLE IF NOT EXISTS market_news_sns_state (
      id INTEGER PRIMARY KEY CHECK(id=1),
      enabled_at INTEGER NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 0,
      chat_enabled INTEGER NOT NULL DEFAULT 1,
      delivery_version INTEGER NOT NULL DEFAULT 1
    )`
  },
  {
    name: "market_news_sns_outbox",
    createSql: `CREATE TABLE IF NOT EXISTS market_news_sns_outbox (
      article_id TEXT PRIMARY KEY,
      article_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_at INTEGER NOT NULL DEFAULT 0,
      last_error TEXT NOT NULL DEFAULT '',
      post_id TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`
  },
  {
    name: "market_currency_exchanges",
    createSql: `CREATE TABLE IF NOT EXISTS market_currency_exchanges (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      direction TEXT NOT NULL CHECK(direction IN ('kc_to_kco','kco_to_kc')),
      kc_amount INTEGER NOT NULL,
      kco_amount INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`
  },
  {
    name: "market_restore_backups",
    createSql: `CREATE TABLE IF NOT EXISTS market_restore_backups (
      id TEXT PRIMARY KEY,
      actor_user_id TEXT NOT NULL,
      target_user_id TEXT NOT NULL,
      shared_state_json TEXT NOT NULL,
      shared_version INTEGER NOT NULL,
      shared_config_version INTEGER NOT NULL,
      account_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`,
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_market_restore_backups_created ON market_restore_backups(created_at DESC)"
    ]
  }
];

export const MARKET_TURSO_SEEDED_ROW_COUNTS = Object.freeze({
  market_shared_state: 1,
  market_bot_settings: 1,
  market_bot_portfolio: 1,
  market_bot_runtime: 1,
  market_bot_trigger_state: 1,
  market_ai_company_settings: 1,
  market_supply_review_control: 1,
  market_news_sns_state: 1
});
