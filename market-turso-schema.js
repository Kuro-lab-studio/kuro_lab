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
      ai_instruction TEXT NOT NULL DEFAULT '',
      ai_instruction_config_json TEXT NOT NULL DEFAULT '{}',
      ai_instruction_active INTEGER NOT NULL DEFAULT 0,
      ai_instruction_updated_at TEXT,
      ai_control_mode TEXT NOT NULL DEFAULT 'manual',
      ai_control_locks_json TEXT NOT NULL DEFAULT '[]',
      ai_control_goal TEXT NOT NULL DEFAULT '',
      ai_control_interval_minutes INTEGER NOT NULL DEFAULT 5,
      ai_control_last_run_at TEXT,
      ai_control_next_review_at TEXT,
      ai_control_last_summary TEXT NOT NULL DEFAULT '',
      ai_control_last_error TEXT NOT NULL DEFAULT '',
      ai_control_last_config_json TEXT NOT NULL DEFAULT '{}',
      ai_control_last_changed_json TEXT NOT NULL DEFAULT '[]',
      ai_control_lock_until INTEGER NOT NULL DEFAULT 0,
      maker_spread_bps INTEGER NOT NULL DEFAULT 80,
      maker_quote_size_percent INTEGER NOT NULL DEFAULT 100,
      trader_order_size_percent INTEGER NOT NULL DEFAULT 100,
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
      orders_json TEXT NOT NULL DEFAULT '[]',
      trade_count INTEGER NOT NULL DEFAULT 0,
      last_trade_at TEXT,
      version INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    )`
  },
  {
    name: "market_bot_portfolios",
    createSql: `CREATE TABLE IF NOT EXISTS market_bot_portfolios (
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
    )`,
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_market_bot_portfolios_updated ON market_bot_portfolios(updated_at DESC)"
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
      created_at TEXT NOT NULL,
      match_id TEXT NOT NULL DEFAULT '',
      counterparty_bot_id TEXT NOT NULL DEFAULT '',
      trade_type TEXT NOT NULL DEFAULT 'bot_user'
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
    name: "market_company_employees",
    createSql: `CREATE TABLE IF NOT EXISTS market_company_employees (
      id TEXT PRIMARY KEY,
      company_symbol TEXT NOT NULL,
      company_name TEXT NOT NULL,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT '一般社員',
      salary REAL NOT NULL DEFAULT 0 CHECK(salary >= 0),
      pay_frequency TEXT NOT NULL CHECK(pay_frequency IN ('weekly','monthly')),
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','terminated','resigned')),
      hired_at TEXT NOT NULL,
      next_pay_at INTEGER NOT NULL,
      last_paid_at TEXT,
      last_attempt_at INTEGER NOT NULL DEFAULT 0,
      last_error TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL,
      UNIQUE(company_symbol,user_id)
    )`,
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_market_company_employees_company_status ON market_company_employees(company_symbol,status)",
      "CREATE INDEX IF NOT EXISTS idx_market_company_employees_due ON market_company_employees(status,next_pay_at,last_attempt_at)",
      "CREATE INDEX IF NOT EXISTS idx_market_company_employees_user ON market_company_employees(user_id,status)"
    ]
  },
  {
    name: "market_company_work_invites",
    createSql: `CREATE TABLE IF NOT EXISTS market_company_work_invites (
      id TEXT PRIMARY KEY,
      company_symbol TEXT NOT NULL,
      company_name TEXT NOT NULL,
      inviter_user_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL,
      salary REAL NOT NULL DEFAULT 0 CHECK(salary >= 0),
      pay_frequency TEXT NOT NULL CHECK(pay_frequency IN ('weekly','monthly')),
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','declined','cancelled')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      accepted_at TEXT
    )`,
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_market_company_work_invites_user ON market_company_work_invites(user_id,status,created_at DESC)",
      "CREATE INDEX IF NOT EXISTS idx_market_company_work_invites_company ON market_company_work_invites(company_symbol,status)"
    ]
  },
  {
    name: "market_company_payroll_ledger",
    createSql: `CREATE TABLE IF NOT EXISTS market_company_payroll_ledger (
      id TEXT PRIMARY KEY,
      company_symbol TEXT NOT NULL,
      company_name TEXT NOT NULL,
      employee_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      period_key TEXT NOT NULL,
      role TEXT NOT NULL,
      amount REAL NOT NULL CHECK(amount > 0),
      reason TEXT NOT NULL DEFAULT '',
      paid_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(employee_id,period_key)
    )`,
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_market_company_payroll_user ON market_company_payroll_ledger(user_id,paid_at DESC)",
      "CREATE INDEX IF NOT EXISTS idx_market_company_payroll_company ON market_company_payroll_ledger(company_symbol,paid_at DESC)"
    ]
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
  },
  {
    name: "market_user_trade_ledger",
    createSql: `CREATE TABLE IF NOT EXISTS market_user_trade_ledger (
      event_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      trade_date TEXT NOT NULL,
      symbol TEXT NOT NULL,
      company_name TEXT NOT NULL DEFAULT '',
      side TEXT NOT NULL CHECK(side IN ('buy','sell')),
      quantity REAL NOT NULL,
      price REAL NOT NULL,
      notional REAL NOT NULL,
      fee REAL NOT NULL DEFAULT 0,
      trade_type TEXT NOT NULL DEFAULT 'secondary',
      traded_at TEXT NOT NULL,
      metadata_json TEXT NOT NULL DEFAULT '{}'
    )`,
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_market_user_trade_ledger_user_time ON market_user_trade_ledger(user_id,traded_at DESC,event_id)",
      "CREATE INDEX IF NOT EXISTS idx_market_user_trade_ledger_archive ON market_user_trade_ledger(traded_at,trade_date,symbol,event_id)"
    ],
    triggers: [
      `CREATE TRIGGER IF NOT EXISTS market_capture_user_stock_trade_insert
        AFTER INSERT ON market_user_accounts
        WHEN json_valid(NEW.history_json)
          AND json_type(NEW.history_json,'$[0]')='object'
          AND json_extract(NEW.history_json,'$[0].eventId') IS NOT NULL
        BEGIN
          INSERT OR IGNORE INTO market_user_trade_ledger(
            event_id,user_id,trade_date,symbol,company_name,side,quantity,price,notional,fee,
            trade_type,traded_at,metadata_json
          )
          SELECT
            CAST(json_extract(NEW.history_json,'$[0].eventId') AS TEXT),NEW.user_id,
            CAST(json_extract(NEW.history_json,'$[0].tradeDate') AS TEXT),
            UPPER(CAST(json_extract(NEW.history_json,'$[0].sym') AS TEXT)),
            COALESCE(CAST(json_extract(NEW.history_json,'$[0].n') AS TEXT),''),
            CAST(json_extract(NEW.history_json,'$[0].side') AS TEXT),
            CAST(json_extract(NEW.history_json,'$[0].q') AS REAL),
            CAST(json_extract(NEW.history_json,'$[0].p') AS REAL),
            CAST(json_extract(NEW.history_json,'$[0].q') AS REAL) *
              CAST(json_extract(NEW.history_json,'$[0].p') AS REAL),
            COALESCE(CAST(json_extract(NEW.history_json,'$[0].fee') AS REAL),0),
            COALESCE(CAST(json_extract(NEW.history_json,'$[0].tradeType') AS TEXT),'secondary'),
            CAST(json_extract(NEW.history_json,'$[0].at') AS TEXT),
            COALESCE(json_extract(NEW.history_json,'$[0]'),'{}')
          WHERE json_extract(NEW.history_json,'$[0].tradeDate') IS NOT NULL
            AND json_extract(NEW.history_json,'$[0].sym') IS NOT NULL
            AND json_extract(NEW.history_json,'$[0].side') IN ('buy','sell')
            AND CAST(json_extract(NEW.history_json,'$[0].q') AS REAL)>0
            AND CAST(json_extract(NEW.history_json,'$[0].p') AS REAL)>0;
        END`,
      `CREATE TRIGGER IF NOT EXISTS market_capture_user_stock_trade
        AFTER UPDATE OF history_json ON market_user_accounts
        WHEN json_valid(NEW.history_json)
          AND json_type(NEW.history_json,'$[0]')='object'
          AND json_extract(NEW.history_json,'$[0].eventId') IS NOT NULL
          AND COALESCE(json_extract(OLD.history_json,'$[0].eventId'),'') <>
              COALESCE(json_extract(NEW.history_json,'$[0].eventId'),'')
        BEGIN
          INSERT OR IGNORE INTO market_user_trade_ledger(
            event_id,user_id,trade_date,symbol,company_name,side,quantity,price,notional,fee,
            trade_type,traded_at,metadata_json
          )
          SELECT
            CAST(json_extract(NEW.history_json,'$[0].eventId') AS TEXT),NEW.user_id,
            CAST(json_extract(NEW.history_json,'$[0].tradeDate') AS TEXT),
            UPPER(CAST(json_extract(NEW.history_json,'$[0].sym') AS TEXT)),
            COALESCE(CAST(json_extract(NEW.history_json,'$[0].n') AS TEXT),''),
            CAST(json_extract(NEW.history_json,'$[0].side') AS TEXT),
            CAST(json_extract(NEW.history_json,'$[0].q') AS REAL),
            CAST(json_extract(NEW.history_json,'$[0].p') AS REAL),
            CAST(json_extract(NEW.history_json,'$[0].q') AS REAL) *
              CAST(json_extract(NEW.history_json,'$[0].p') AS REAL),
            COALESCE(CAST(json_extract(NEW.history_json,'$[0].fee') AS REAL),0),
            COALESCE(CAST(json_extract(NEW.history_json,'$[0].tradeType') AS TEXT),'secondary'),
            CAST(json_extract(NEW.history_json,'$[0].at') AS TEXT),
            COALESCE(json_extract(NEW.history_json,'$[0]'),'{}')
          WHERE json_extract(NEW.history_json,'$[0].tradeDate') IS NOT NULL
            AND json_extract(NEW.history_json,'$[0].sym') IS NOT NULL
            AND json_extract(NEW.history_json,'$[0].side') IN ('buy','sell')
            AND CAST(json_extract(NEW.history_json,'$[0].q') AS REAL)>0
            AND CAST(json_extract(NEW.history_json,'$[0].p') AS REAL)>0;
        END`
    ]
  },
  {
    name: "market_trade_archive",
    createSql: `CREATE TABLE IF NOT EXISTS market_trade_archive (
      archive_id TEXT PRIMARY KEY,
      source TEXT NOT NULL CHECK(source IN ('user','bot')),
      trade_date TEXT NOT NULL,
      symbol TEXT NOT NULL,
      row_count INTEGER NOT NULL,
      compression TEXT NOT NULL,
      payload BLOB NOT NULL,
      created_at TEXT NOT NULL
    )`,
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_market_trade_archive_date ON market_trade_archive(source,trade_date DESC,symbol)"
    ]
  },
  {
    name: "market_user_trade_daily_parts",
    createSql: `CREATE TABLE IF NOT EXISTS market_user_trade_daily_parts (
      archive_id TEXT NOT NULL,
      trade_date TEXT NOT NULL,
      user_id TEXT NOT NULL,
      symbol TEXT NOT NULL,
      side TEXT NOT NULL,
      trade_type TEXT NOT NULL,
      trade_count INTEGER NOT NULL,
      quantity REAL NOT NULL,
      notional REAL NOT NULL,
      fees REAL NOT NULL,
      first_at TEXT NOT NULL,
      last_at TEXT NOT NULL,
      PRIMARY KEY(archive_id,user_id,symbol,side,trade_type)
    )`,
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_market_user_trade_daily_user_date ON market_user_trade_daily_parts(user_id,trade_date DESC,symbol)",

    ]
  },
  {
    name: "market_bot_trade_daily_stats",
    createSql: `CREATE TABLE IF NOT EXISTS market_bot_trade_daily_stats (
      archive_id TEXT PRIMARY KEY,
      trade_date TEXT NOT NULL,
      symbol TEXT NOT NULL,
      trade_count INTEGER NOT NULL,
      volume REAL NOT NULL,
      notional REAL NOT NULL,
      bot_to_bot_count INTEGER NOT NULL,
      bot_user_count INTEGER NOT NULL,
      inventory_seed_count INTEGER NOT NULL,
      fees REAL NOT NULL
    )`,
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_market_bot_trade_daily_date ON market_bot_trade_daily_stats(trade_date DESC,symbol)"
    ]
  },
  {
    name: "market_trade_archive_state",
    createSql: `CREATE TABLE IF NOT EXISTS market_trade_archive_state (
      id INTEGER PRIMARY KEY CHECK(id=1),
      user_backfill_cursor TEXT NOT NULL DEFAULT '',
      user_backfill_complete INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    )`
  },

];

export const MARKET_TURSO_SEEDED_ROW_COUNTS = Object.freeze({
  market_shared_state: 1,
  market_bot_settings: 1,
  market_bot_portfolio: 1,
  market_bot_portfolios: 2,
  market_bot_runtime: 1,
  market_ai_company_settings: 1,
  market_supply_review_control: 1,
  market_news_sns_state: 1
});
