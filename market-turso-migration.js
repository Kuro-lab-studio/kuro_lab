import { verifyKuroMarketAdmin } from "./kuro-market-admin-auth.js";
import { MARKET_TURSO_SYSTEM_SCHEMA, MARKET_TURSO_SEEDED_ROW_COUNTS } from "./market-turso-schema.js";

const PROGRESS_TABLE = "market_turso_migration_progress";

function httpUrl(value) {
  const raw = String(value || "").trim();
  if (!raw) throw new Error("TURSO_DATABASE_URL is missing");
  const parsed = new URL(raw.replace(/^libsql:/i, "https:"));
  if (parsed.protocol !== "https:" || !parsed.hostname) throw new Error("Invalid Turso database URL");
  parsed.pathname = "/v3/pipeline";
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString();
}

function hranaValue(value) {
  if (value === null || value === undefined) return { type: "null" };
  if (typeof value === "boolean") return { type: "integer", value: value ? "1" : "0" };
  if (typeof value === "number") {
    return Number.isSafeInteger(value)
      ? { type: "integer", value: String(value) }
      : { type: "float", value };
  }
  return { type: "text", value: String(value) };
}

function fromHranaValue(value) {
  if (!value || value.type === "null") return null;
  if (value.type === "integer") {
    const number = Number(value.value);
    return Number.isSafeInteger(number) ? number : String(value.value);
  }
  if (value.type === "float") return Number(value.value);
  return String(value.value ?? "");
}

function parseRows(result) {
  const inner = result?.response?.result || result?.result || {};
  const columns = Array.isArray(inner.cols) ? inner.cols.map(column => column?.name || "") : [];
  const rows = Array.isArray(inner.rows) ? inner.rows : [];
  return rows.map(row => Object.fromEntries(columns.map((name, index) => [name, fromHranaValue(row[index])])));
}

async function tursoPipeline(env, requests) {
  const token = String(env?.TURSO_AUTH_TOKEN || "").trim();
  if (!token) throw new Error("TURSO_AUTH_TOKEN is missing");
  const response = await fetch(httpUrl(env?.TURSO_DATABASE_URL), {
    method: "POST",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
      Accept: "application/json"
    },
    body: JSON.stringify({ baton: null, requests: [...requests, { type: "close" }] }),
    signal: AbortSignal.timeout(20000)
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload || !Array.isArray(payload.results)) {
    throw new Error("Turso pipeline request failed (" + response.status + ")");
  }
  const failed = payload.results.find(item => item?.type === "error");
  if (failed) throw new Error(String(failed.error?.message || "Turso SQL operation failed").slice(0, 180));
  return payload.results;
}

async function tursoExec(env, sql, args = []) {
  const requests = await tursoPipeline(env, [{
    type: "execute",
    stmt: { sql, args: args.map(hranaValue), want_rows: true }
  }]);
  return requests[0];
}

async function tursoExecBatch(env, statements) {
  const list = Array.isArray(statements) ? statements : [];
  if (!list.length) return [];
  return tursoPipeline(env, list.map(statement => ({
    type: "execute",
    stmt: {
      sql: String(statement.sql || ""),
      args: (Array.isArray(statement.args) ? statement.args : []).map(hranaValue),
      want_rows: statement.wantRows !== false
    }
  })));
}

async function tursoRows(env, sql, args = []) {
  return parseRows(await tursoExec(env, sql, args));
}

async function ensureProgressSchema(env) {
  const results = await tursoExecBatch(env, [
    {
      sql: `
        CREATE TABLE IF NOT EXISTS ${PROGRESS_TABLE} (
          id INTEGER PRIMARY KEY CHECK(id=1),
          status TEXT NOT NULL,
          tables_json TEXT NOT NULL,
          table_index INTEGER NOT NULL DEFAULT 0,
          last_rowid INTEGER NOT NULL DEFAULT 0,
          migrated_rows INTEGER NOT NULL DEFAULT 0,
          completed_tables INTEGER NOT NULL DEFAULT 0,
          current_table TEXT,
          last_error TEXT,
          started_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          cleanup_status TEXT NOT NULL DEFAULT 'pending',
          cleanup_at TEXT
        )
      `
    },
    { sql: "PRAGMA table_info(" + '"' + PROGRESS_TABLE + '"' + ")" }
  ]);
  const columns = parseRows(results[1]);
  const names = new Set(columns.map(column => String(column.name || "")));
  const alterations = [];
  if (!names.has("cleanup_status")) {
    alterations.push({
      sql: "ALTER TABLE " + '"' + PROGRESS_TABLE + '"' +
        " ADD COLUMN cleanup_status TEXT NOT NULL DEFAULT 'pending'"
    });
  }
  if (!names.has("cleanup_at")) {
    alterations.push({
      sql: "ALTER TABLE " + '"' + PROGRESS_TABLE + '"' + " ADD COLUMN cleanup_at TEXT"
    });
  }
  if (alterations.length) await tursoExecBatch(env, alterations);
}

function safeTableName(value) {
  const name = String(value || "");
  if (!/^market_[a-z0-9_]+$/i.test(name)) throw new Error("Unexpected market table name");
  return '"' + name.replace(/"/g, '""') + '"';
}

async function createDestinationTable(env, table) {
  const ddl = String(table.createSql || "").trim();
  if (!/^CREATE TABLE(?: IF NOT EXISTS)? /i.test(ddl)) {
    throw new Error("Invalid table schema for " + table.name);
  }
  const normalized = ddl.replace(/^CREATE TABLE(?: IF NOT EXISTS)? /i, "CREATE TABLE IF NOT EXISTS ");
  await tursoExec(env, normalized);
}

async function createDestinationIndexes(env, table) {
  for (const ddl of table.indexes || []) {
    await tursoExec(env, String(ddl));
  }
}

async function readProgress(env) {
  await ensureProgressSchema(env);
  const row = (await tursoRows(env,
    "SELECT status,tables_json,table_index,last_rowid,migrated_rows,completed_tables,current_table,last_error,started_at,updated_at,cleanup_status,cleanup_at " +
    "FROM " + PROGRESS_TABLE + " WHERE id=1 LIMIT 1"
  ))[0];
  if (!row) return { status: "not_started", completedTables: 0, totalTables: 0, migratedRows: 0, cleanupStatus: "pending", cleanupAt: null };
  let tables = [];
  try { tables = JSON.parse(String(row.tables_json || "[]")); } catch (_) {}
  return {
    status: row.status,
    completedTables: Number(row.completed_tables) || 0,
    totalTables: Array.isArray(tables) ? tables.length : 0,
    migratedRows: Number(row.migrated_rows) || 0,
    seededRows: Object.values(MARKET_TURSO_SEEDED_ROW_COUNTS).reduce((sum, count) => sum + Number(count || 0), 0),
    currentTable: row.current_table || null,
    lastError: row.last_error || null,
    startedAt: row.started_at || null,
    updatedAt: row.updated_at || null,
    cleanupStatus: row.cleanup_status || "pending",
    cleanupAt: row.cleanup_at || null
  };
}

async function updateProgress(env, fields) {
  const status = String(fields.status || "reset_failed");
  const updatedAt = new Date().toISOString();
  await tursoExec(env,
    "UPDATE " + PROGRESS_TABLE + " SET status=?,last_error=?,updated_at=?,cleanup_status=COALESCE(?,cleanup_status),cleanup_at=COALESCE(?,cleanup_at) WHERE id=1",
    [status, fields.lastError == null ? null : String(fields.lastError).slice(0, 220), updatedAt,
      fields.cleanupStatus ?? null, fields.cleanupAt ?? null]
  );
}

async function verifyInitialRowCounts(env, tables) {
  for (const table of tables) {
    const row = (await tursoRows(env, "SELECT COUNT(*) AS row_count FROM " + safeTableName(table.name)))[0];
    const actual = Number(row?.row_count) || 0;
    const target = Number(MARKET_TURSO_SEEDED_ROW_COUNTS[table.name] || 0);
    if (actual !== target) {
      throw new Error("Unexpected initial row count for " + table.name +
        " (expected " + target + ", got " + actual + ")");
    }
  }
}
async function seedKuroMarketDefaultInvestors(env, now) {
  const starters = [
    ["kuro-bot-momentum-01","トレンド観測01","momentum"],
    ["kuro-bot-momentum-02","トレンド観測02","momentum"],
    ["kuro-bot-momentum-03","トレンド観測03","momentum"],
    ["kuro-bot-value-01","バリュー調査01","value"],
    ["kuro-bot-value-02","バリュー調査02","value"],
    ["kuro-bot-value-03","バリュー調査03","value"],
    ["kuro-bot-contrarian-01","逆張り分析01","contrarian"],
    ["kuro-bot-contrarian-02","逆張り分析02","contrarian"],
    ["kuro-bot-contrarian-03","逆張り分析03","contrarian"],
    ["kuro-bot-news-01","ニュース読解01","news"],
    ["kuro-bot-news-02","ニュース読解02","news"],
    ["kuro-bot-news-03","ニュース読解03","news"],
    ["kuro-bot-balanced-01","市場バランス01","balanced"],
    ["kuro-bot-balanced-02","市場バランス02","balanced"],
    ["kuro-bot-balanced-03","市場バランス03","balanced"]
  ];
  const values = starters.flatMap(([botId,name,strategy]) => [
    botId,name,strategy,1,10000,"{}","[]",0,null,"",1,now,now
  ]);
  const tuple = "(?,?,?,?,?,?,?,?,?,?,?,?,?)";
  await tursoExecBatch(env, [
    {
      sql: "INSERT OR IGNORE INTO market_bot_accounts(" +
        "bot_id,name,strategy,enabled,cash,holdings_json,history_json,trade_count,last_trade_at,last_error,version,created_at,updated_at) VALUES " +
        starters.map(() => tuple).join(","),
      args: values
    },
    {
      sql: `
        WITH digits(d) AS (VALUES(0),(1),(2),(3),(4),(5),(6),(7),(8),(9)),
        generated AS (
          SELECT a.d*1000+b.d*100+c.d*10+d.d+1 AS seq
          FROM digits a CROSS JOIN digits b CROSS JOIN digits c CROSS JOIN digits d
        )
        INSERT OR IGNORE INTO market_bot_accounts(
          bot_id,name,strategy,enabled,cash,holdings_json,history_json,trade_count,
          last_trade_at,last_error,version,created_at,updated_at
        )
        SELECT
          'kuro-bot-' ||
          CASE ((seq-16)%5)
            WHEN 0 THEN 'momentum'
            WHEN 1 THEN 'value'
            WHEN 2 THEN 'contrarian'
            WHEN 3 THEN 'news'
            ELSE 'balanced'
          END || '-' || printf('%05d',seq),
          '投資家 ' || printf('%05d',seq),
          CASE ((seq-16)%5)
            WHEN 0 THEN 'momentum'
            WHEN 1 THEN 'value'
            WHEN 2 THEN 'contrarian'
            WHEN 3 THEN 'news'
            ELSE 'balanced'
          END,
          1,
          5000 + ((seq*7919)%15001),
          '{}','[]',0,NULL,'',1,?,?
        FROM generated
        WHERE seq BETWEEN 16 AND 10000
      `,
      args: [now, now]
    }
  ]);
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Vary": "Origin" }
  });
}

async function requireMarketAdmin(request) {
  const access = await verifyKuroMarketAdmin(request);
  if (!access.ok) return json({ error: access.error }, access.status);
  return null;
}

/**
 * Rebuilds the KURO MARKET database from code-defined and D1-discovered schema only.
 * No legacy market rows are read or copied from D1. D1 cleanup is a separate
 * post-cutover action gated by a confirmed backup and explicit approval.
 * Supabase Auth, shared KUROLAB profiles, follows and admin_users are never touched.
 */
export async function runKuroMarketTursoMigration(env, options = {}) {
  if (!env?.KURO_BACKEND_DB || !env?.KURO_ADMIN_DB) {
    return { skipped: true, reason: "source_database_unavailable" };
  }
  // A broad readonly token was previously exposed to browsers. Never reuse this DB
  // until its old token has been revoked in Turso and the operator confirms that.
  if (String(env?.TURSO_PUBLIC_READONLY_TOKEN || "").trim()) {
    return { ok: false, status: "blocked", reason: "legacy_public_token_still_configured" };
  }
  if (env?.KURO_MARKET_TURSO_PUBLIC_TOKEN_REVOKED !== "true" &&
      env?.KURO_MARKET_TURSO_PUBLIC_TOKEN_REVOCATION_CONFIRMED !== "true") {
    return { ok: false, status: "blocked", reason: "public_token_revocation_not_confirmed" };
  }
  if (!String(env?.TURSO_DATABASE_URL || "").trim() || !String(env?.TURSO_AUTH_TOKEN || "").trim()) {
    return { ok: false, status: "blocked", reason: "turso_connection_not_configured" };
  }
  if (!String(env?.TURSO_PRIVATE_DATA_KEY || "").trim()) {
    return { ok: false, status: "blocked", reason: "private_data_key_missing" };
  }

  const priorProgress = await readProgress(env);
  if (["prepared", "tested", "verified"].includes(String(priorProgress?.status || "")) && options?.forceReset !== true) {
    return { skipped: true, status: priorProgress.status };
  }

  const tables = MARKET_TURSO_SYSTEM_SCHEMA.map(table => ({
    source: "system",
    name: table.name,
    createSql: table.createSql,
    indexes: Array.isArray(table.indexes) ? table.indexes : []
  })).sort((left, right) => left.name.localeCompare(right.name));
  if (!tables.length) return { ok: false, status: "blocked", reason: "no_market_schema_found" };
  const schemasByName = new Map();
  for (const table of tables) {
    const previous = schemasByName.get(table.name);
    if (previous && previous !== table.createSql) {
      return { ok: false, status: "blocked", reason: "duplicate_table_schema_conflict", table: table.name };
    }
    schemasByName.set(table.name, table.createSql);
  }

  const now = new Date().toISOString();
  const tableNames = tables.map(table => table.source + "." + table.name);
  try {
    await ensureProgressSchema(env);
    await tursoExec(env,
      "INSERT INTO " + PROGRESS_TABLE +
      "(id,status,tables_json,table_index,last_rowid,migrated_rows,completed_tables,current_table,last_error,started_at,updated_at,cleanup_status,cleanup_at) " +
      "VALUES(1,'resetting',?,0,0,0,0,NULL,NULL,?,?, 'pending',NULL) " +
      "ON CONFLICT(id) DO UPDATE SET status='resetting',tables_json=excluded.tables_json,table_index=0,last_rowid=0," +
      "migrated_rows=0,completed_tables=0,current_table=NULL,last_error=NULL,started_at=excluded.started_at,updated_at=excluded.updated_at," +
      "cleanup_status='pending',cleanup_at=NULL",
      [JSON.stringify(tableNames), now, now]
    );

    // Drop old market-only tables in one Hrana request batch, preserving the
    // migration ledger and all non-market objects.
    const existing = await tursoRows(env,
      "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'market_%' AND name<>'" +
      PROGRESS_TABLE + "' ORDER BY name"
    );
    const dropStatements = existing
      .map(row => String(row.name || ""))
      .filter(name => /^market_[a-z0-9_]+$/i.test(name))
      .map(name => ({ sql: "DROP TABLE IF EXISTS " + safeTableName(name), wantRows: false }));
    if (dropStatements.length) await tursoExecBatch(env, dropStatements);

    // Recreate the canonical schema and all indexes in a single network subrequest.
    const schemaStatements = [];
    for (const table of tables) {
      const ddl = String(table.createSql || "").trim();
      if (!/^CREATE TABLE(?: IF NOT EXISTS)? /i.test(ddl)) {
        throw new Error("Invalid table schema for " + table.name);
      }
      schemaStatements.push({
        sql: ddl.replace(/^CREATE TABLE(?: IF NOT EXISTS)? /i, "CREATE TABLE IF NOT EXISTS "),
        wantRows: false
      });
      for (const indexSql of table.indexes || []) {
        schemaStatements.push({ sql: String(indexSql), wantRows: false });
      }
    }
    await tursoExecBatch(env, schemaStatements);

    const initialState = {
      cos: [], fx: [], news: [], newsArticles: [],
      newsSettings: {
        autoGenerate: false, intervalHours: 2, capacityVersion: 2,
        lastAttemptAt: 0, lastGeneratedAt: 0, lastEventGeneratedAt: 0,
        monitorEnabled: true, eventDriven: true, eventCooldownMinutes: 2,
        dailyArticleLimit: 120, lastStatus: "未生成", lastError: ""
      },
      notice: null, halt: false, peg: { c: "USD", n: 1 },
      corp: {}, fxUpdatedAt: 0, chartEpoch: 0, priceHistory: {}
    };
    const seedStatements = [
      {
        sql: "CREATE TABLE IF NOT EXISTS market_public_snapshot (id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, updated_at TEXT NOT NULL, payload TEXT NOT NULL)",
        wantRows: false
      },
      {
        sql: "INSERT INTO market_shared_state(id,state_json,version,config_version,last_tick_ms,updated_at,updated_by) " +
          "VALUES(1,?,1,1,0,?,NULL) ON CONFLICT(id) DO UPDATE SET state_json=excluded.state_json," +
          "version=1,config_version=1,last_tick_ms=0,updated_at=excluded.updated_at,updated_by=NULL",
        args: [JSON.stringify(initialState), now],
        wantRows: false
      },
      {
        sql: "INSERT INTO market_bot_settings(id,enabled,max_trades_per_tick,cooldown_seconds,updated_at,updated_by) " +
          "VALUES(1,0,3,180,?,NULL) ON CONFLICT(id) DO UPDATE SET enabled=0,max_trades_per_tick=3,cooldown_seconds=180,updated_at=excluded.updated_at,updated_by=NULL",
        args: [now],
        wantRows: false
      },
      {
        sql: "INSERT INTO market_ai_company_settings(id,enabled,interval_minutes,max_runs_per_tick,updated_at,updated_by) " +
          "VALUES(1,0,360,1,?,NULL) ON CONFLICT(id) DO UPDATE SET enabled=0,interval_minutes=360,max_runs_per_tick=1,updated_at=excluded.updated_at,updated_by=NULL",
        args: [now],
        wantRows: false
      },
      {
        sql: "INSERT INTO market_supply_review_control(id,next_allowed_at) VALUES(1,0) " +
          "ON CONFLICT(id) DO UPDATE SET next_allowed_at=0",
        wantRows: false
      },
      {
        sql: "INSERT INTO market_bot_runtime(id,cursor_bot_id,last_run_at,last_batch_id,version,updated_at) " +
          "VALUES(1,'',NULL,NULL,1,?) ON CONFLICT(id) DO UPDATE SET cursor_bot_id='',last_run_at=NULL,last_batch_id=NULL,version=1,updated_at=excluded.updated_at",
        args: [now],
        wantRows: false
      },
      {
        sql: "INSERT INTO market_bot_trigger_state(id,market_signature,last_event_run_at_ms,version,updated_at) " +
          "VALUES(1,'',0,1,?) ON CONFLICT(id) DO UPDATE SET market_signature='',last_event_run_at_ms=0,version=1,updated_at=excluded.updated_at",
        args: [now],
        wantRows: false
      },
      {
        sql: "INSERT INTO market_news_sns_state(id,enabled_at,enabled,chat_enabled,delivery_version) " +
          "VALUES(1,?,0,1,1) ON CONFLICT(id) DO UPDATE SET enabled_at=excluded.enabled_at,enabled=0,chat_enabled=1,delivery_version=1",
        args: [Date.now()],
        wantRows: false
      }
    ];
    await tursoExecBatch(env, seedStatements);
    // New system BOT investors are seeded in a separate batched statement. These are
    // generated defaults, not old user, company, balance or trade records.
    await seedKuroMarketDefaultInvestors(env, now);

    // Validate table definitions and indexes in batches to stay within Cloudflare
    // Free's per-invocation subrequest budget.
    const tablePragmas = await tursoExecBatch(env,
      tables.map(table => ({ sql: "PRAGMA table_info(" + safeTableName(table.name) + ")" }))
    );
    for (let index = 0; index < tables.length; index++) {
      if (!parseRows(tablePragmas[index]).length) {
        throw new Error("Canonical system table schema missing for " + tables[index].name);
      }
    }

    const expectedIndexes = tables.flatMap(table =>
      (table.indexes || []).map(sql => String(sql).match(/CREATE INDEX IF NOT EXISTS\s+([A-Za-z0-9_]+)/i)?.[1])
    ).filter(Boolean);
    if (expectedIndexes.length) {
      const quotedIndexes = expectedIndexes.map(name => "'" + name.replace(/'/g, "''") + "'").join(",");
      const actualIndexes = await tursoRows(env,
        "SELECT name FROM sqlite_master WHERE type='index' AND name IN (" + quotedIndexes + ")"
      );
      const actualIndexNames = new Set(actualIndexes.map(row => String(row.name || "")));
      for (const name of expectedIndexes) {
        if (!actualIndexNames.has(name)) throw new Error("Canonical index missing: " + name);
      }
    }

    const rowCountsSql = tables.map(table =>
      "SELECT '" + table.name + "' AS table_name, COUNT(*) AS row_count FROM " + safeTableName(table.name)
    ).join(" UNION ALL ");
    const rowCounts = await tursoRows(env, rowCountsSql);
    const rowCountMap = new Map(rowCounts.map(row => [String(row.table_name), Number(row.row_count) || 0]));
    for (const table of tables) {
      const actual = rowCountMap.get(table.name) || 0;
      const target = Number(MARKET_TURSO_SEEDED_ROW_COUNTS[table.name] || 0);
      if (actual !== target) {
        throw new Error("Unexpected initial row count for " + table.name +
          " (expected " + target + ", got " + actual + ")");
      }
    }

    // This status flips the active database adapter from D1 to Turso only after schema verification.
    await tursoExec(env,
      "INSERT INTO " + PROGRESS_TABLE +
      "(id,status,tables_json,table_index,last_rowid,migrated_rows,completed_tables,current_table,last_error,started_at,updated_at,cleanup_status,cleanup_at) " +
      "VALUES(1,'prepared',?, ?,0,0,?,NULL,NULL,?,?,'pending',NULL) " +
      "ON CONFLICT(id) DO UPDATE SET status='prepared',tables_json=excluded.tables_json,table_index=excluded.table_index," +
      "last_rowid=0,migrated_rows=0,completed_tables=excluded.completed_tables,current_table=NULL,last_error=NULL," +
      "updated_at=excluded.updated_at,cleanup_status='pending',cleanup_at=NULL",
      [JSON.stringify(tableNames), tables.length, tables.length, now, now]
    );

    // Keep D1 intact during cutover and functional testing. Its rows are removed only
    // by the separate cleanup action after backup confirmation and explicit approval.
    return {
      ok: true,
      status: "prepared",
      mode: "schema_only_reset",
      migratedRows: 0,
      completedTables: tables.length,
      totalTables: tables.length,
      seededRows: Object.values(MARKET_TURSO_SEEDED_ROW_COUNTS).reduce((sum, count) => sum + Number(count || 0), 0),
      d1Cleanup: "pending"
    };
  } catch (error) {
    const message = String(error?.message || error).slice(0, 220);
    console.error("[KURO MARKET TURSO RESET]", message);
    try { await updateProgress(env, { status: "prepare_failed", lastError: message }); } catch (_) {}
    return { ok: false, status: "reset_failed", error: message };
  }
}

export async function verifyKuroMarketTursoPrepared(env) {
  if (!env?.TURSO_DATABASE_URL || !env?.TURSO_AUTH_TOKEN || !env?.TURSO_PRIVATE_DATA_KEY) {
    return { ok: false, status: "blocked", reason: "turso_connection_not_configured" };
  }
  const progress = await readProgress(env);
  if (progress.status === "tested") return { ok: true, status: "tested", skipped: true };
  if (progress.status !== "prepared") {
    return { ok: false, status: "blocked", reason: "turso_schema_not_prepared" };
  }

  try {
    const rows = (await tursoRows(env,
      "SELECT tables_json FROM " + PROGRESS_TABLE + " WHERE id=1 LIMIT 1"
    ))[0];
    let tableNames = [];
    try { tableNames = JSON.parse(String(rows?.tables_json || "[]")); } catch (_) {}
    if (!Array.isArray(tableNames) || !tableNames.length) throw new Error("Prepared schema table list is empty.");

    const names = new Set(tableNames.map(value => {
      const parts = String(value || "").split(".");
      const name = parts[parts.length - 1];
      safeTableName(name);
      return name;
    }));
    for (const required of MARKET_TURSO_SYSTEM_SCHEMA.map(table => table.name)) {
      if (!names.has(required)) throw new Error("Required market table is missing: " + required);
    }

    const countSql = Array.from(names).map(name =>
      "SELECT '" + name + "' AS table_name, COUNT(*) AS row_count FROM " + safeTableName(name)
    ).join(" UNION ALL ");
    const countRows = await tursoRows(env, countSql);
    const counts = new Map(countRows.map(row => [String(row.table_name), Number(row.row_count) || 0]));
    for (const name of names) {
      const actual = counts.get(name) || 0;
      const expected = Number(MARKET_TURSO_SEEDED_ROW_COUNTS[name] || 0);
      if (actual !== expected) throw new Error("Unexpected row count in " + name + " (expected " + expected + ", got " + actual + ").");
    }

    const initialStateResults = await tursoExecBatch(env, [
      { sql: "SELECT state_json FROM market_shared_state WHERE id=1 LIMIT 1" },
      { sql: "SELECT enabled FROM market_bot_settings WHERE id=1 LIMIT 1" },
      { sql: "SELECT enabled FROM market_ai_company_settings WHERE id=1 LIMIT 1" },
      { sql: "SELECT cursor_bot_id,last_run_at,last_batch_id FROM market_bot_runtime WHERE id=1 LIMIT 1" },
      { sql: "SELECT market_signature,last_event_run_at_ms FROM market_bot_trigger_state WHERE id=1 LIMIT 1" },
      { sql: "SELECT enabled,chat_enabled,delivery_version FROM market_news_sns_state WHERE id=1 LIMIT 1" },
      { sql: "SELECT COUNT(*) AS row_count FROM market_public_snapshot" },
      { sql: "SELECT COUNT(*) AS row_count FROM market_bot_accounts" }
    ]);
    const stateRow = parseRows(initialStateResults[0])[0];
    const state = JSON.parse(String(stateRow?.state_json || "{}"));
    if (["cos", "fx", "news", "newsArticles"].some(key => !Array.isArray(state?.[key]) || state[key].length !== 0) ||
        !state?.corp || Object.keys(state.corp).length !== 0 ||
        !state?.priceHistory || Object.keys(state.priceHistory).length !== 0) {
      throw new Error("The new shared market state is not empty.");
    }

    const bot = parseRows(initialStateResults[1])[0];
    const ai = parseRows(initialStateResults[2])[0];
    const botRuntime = parseRows(initialStateResults[3])[0];
    const botTrigger = parseRows(initialStateResults[4])[0];
    const sns = parseRows(initialStateResults[5])[0];
    const snapshot = parseRows(initialStateResults[6])[0];
    const botInvestors = parseRows(initialStateResults[7])[0];
    if (Number(botInvestors?.row_count) !== 10000 ||
        Number(bot?.enabled) !== 0 || Number(ai?.enabled) !== 0 ||
        String(botRuntime?.cursor_bot_id || "") !== "" || botRuntime?.last_run_at || botRuntime?.last_batch_id ||
        String(botTrigger?.market_signature || "") !== "" || Number(botTrigger?.last_event_run_at_ms) !== 0 ||
        Number(sns?.enabled) !== 0 || Number(sns?.chat_enabled) !== 1 || Number(sns?.delivery_version) !== 1 ||
        Number(snapshot?.row_count) !== 0) {
      throw new Error("Market automation, SNS or snapshot initial state verification failed.");
    }

    await updateProgress(env, { status: "tested", lastError: null });
    return {
      ok: true,
      status: "tested",
      checkedTables: names.size,
      migratedRows: 0,
      seededRows: Object.values(MARKET_TURSO_SEEDED_ROW_COUNTS).reduce((sum, count) => sum + Number(count || 0), 0)
    };
  } catch (error) {
    const message = String(error?.message || error).slice(0, 220);
    try { await updateProgress(env, { status: "prepare_failed", lastError: message }); } catch (_) {}
    return { ok: false, status: "prepare_failed", error: message };
  }
}

export async function activateKuroMarketTurso(env) {
  if (!env?.TURSO_DATABASE_URL || !env?.TURSO_AUTH_TOKEN || !env?.TURSO_PRIVATE_DATA_KEY) {
    return { ok: false, status: "blocked", reason: "turso_connection_not_configured" };
  }
  const progress = await readProgress(env);
  if (progress.status !== "tested") {
    return { ok: false, status: "blocked", reason: "turso_validation_not_passed" };
  }
  await updateProgress(env, { status: "verified", lastError: null });
  return { ok: true, status: "verified", mode: "activate_turso" };
}

export async function cleanupKuroMarketD1AfterCutover(env) {
  if (!env?.KURO_BACKEND_DB || !env?.KURO_ADMIN_DB) {
    return { ok: false, status: "blocked", reason: "source_database_unavailable" };
  }
  if (env?.KURO_MARKET_D1_BACKUP_CONFIRMED !== "true") {
    return { ok: false, status: "blocked", reason: "d1_backup_not_confirmed" };
  }
  if (env?.KURO_MARKET_D1_CLEANUP_APPROVED !== "true") {
    return { ok: false, status: "blocked", reason: "d1_cleanup_not_approved" };
  }
  if (String(env?.TURSO_PUBLIC_READONLY_TOKEN || "").trim() ||
      (env?.KURO_MARKET_TURSO_PUBLIC_TOKEN_REVOKED !== "true" &&
       env?.KURO_MARKET_TURSO_PUBLIC_TOKEN_REVOCATION_CONFIRMED !== "true")) {
    return { ok: false, status: "blocked", reason: "public_token_revocation_not_confirmed" };
  }
  if (!String(env?.TURSO_DATABASE_URL || "").trim() ||
      !String(env?.TURSO_AUTH_TOKEN || "").trim() ||
      !String(env?.TURSO_PRIVATE_DATA_KEY || "").trim()) {
    return { ok: false, status: "blocked", reason: "turso_connection_not_configured" };
  }
  const progress = await readProgress(env);
  if (progress.status !== "verified") {
    return { ok: false, status: "blocked", reason: "turso_cutover_not_verified" };
  }
  if (progress.cleanupStatus === "completed") {
    return { ok: true, status: "completed", skipped: true, sourceCleanup: {} };
  }

  const sourceCleanup = {};
  const knownMarketTables = [
    ...MARKET_TURSO_SYSTEM_SCHEMA.map(table => table.name),
    "market_public_snapshot"
  ];
  for (const [sourceName, sourceDb] of [
    ["backend", env.KURO_BACKEND_DB],
    ["admin", env.KURO_ADMIN_DB]
  ]) {
    let deletedRows = 0;
    let existingTables = 0;
    let missingTables = 0;
    const failures = [];
    for (const name of knownMarketTables) {
      try {
        const result = await sourceDb.prepare("DELETE FROM " + safeTableName(name)).run();
        existingTables += 1;
        deletedRows += Number(result?.meta?.changes) || 0;
      } catch (error) {
        const message = String(error?.message || error);
        if (/no such table|does not exist/i.test(message)) {
          missingTables += 1;
          continue;
        }
        failures.push(name + ": " + message.slice(0, 120));
      }
    }
    sourceCleanup[sourceName] = {
      tables: existingTables,
      missingTables,
      deletedRows,
      cleared: failures.length === 0,
      ...(failures.length ? { errors: failures.slice(0, 5) } : {})
    };
  }

  const complete = Object.values(sourceCleanup).every(result => result.cleared === true);
  const partial = Object.values(sourceCleanup).some(result => result.cleared === true);
  const cleanupStatus = complete ? "completed" : partial ? "partial" : "failed";
  const cleanupAt = complete ? new Date().toISOString() : null;
  await tursoExec(env,
    "UPDATE " + PROGRESS_TABLE + " SET cleanup_status=?,cleanup_at=?,updated_at=? WHERE id=1",
    [cleanupStatus, cleanupAt, new Date().toISOString()]
  );
  return {
    ok: complete,
    status: cleanupStatus,
    sourceCleanup
  };
}

export async function handleKuroMarketTursoMigrationAdmin(request, env) {
  if (request.method !== "GET" && request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  const denied = await requireMarketAdmin(request, env);
  if (denied) return denied;
  try {
    if (request.method === "GET") {
      return json({
        ok: true,
        migration: await readProgress(env),
        cleanup: {
          backupConfirmed: env?.KURO_MARKET_D1_BACKUP_CONFIRMED === "true",
          approved: env?.KURO_MARKET_D1_CLEANUP_APPROVED === "true",
          available: env?.KURO_MARKET_D1_BACKUP_CONFIRMED === "true" &&
            env?.KURO_MARKET_D1_CLEANUP_APPROVED === "true"
        }
      });
    }
    const body = await request.json().catch(() => ({}));
    const action = String(body?.action || "");
    if (action === "verify") {
      const result = await verifyKuroMarketTursoPrepared(env);
      return json({ ok: result.ok, result, migration: await readProgress(env) }, result.ok ? 200 : 409);
    }
    if (action === "activate") {
      const result = await activateKuroMarketTurso(env);
      return json({ ok: result.ok, result, migration: await readProgress(env) }, result.ok ? 200 : 409);
    }
    if (action === "cleanup") {
      const result = await cleanupKuroMarketD1AfterCutover(env);
      return json({ ok: result.ok, result, migration: await readProgress(env) }, result.ok ? 200 : 409);
    }
    if (!["run", "reset", "initialize"].includes(action)) return json({ error: "unsupported_action" }, 400);
    const forceReset = ["reset", "initialize"].includes(action);
    const result = await runKuroMarketTursoMigration(env, { forceReset });
    return json({ ok: true, result, migration: await readProgress(env) });
  } catch (error) {
    console.error("[KURO MARKET TURSO MIGRATION]", String(error?.message || error).slice(0, 180));
    return json({ ok: false, error: "turso_migration_failed" }, 503);
  }
}
