import { handleKuroD1AdminCheck } from "./kuro-security-d1.js";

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

async function tursoRows(env, sql, args = []) {
  return parseRows(await tursoExec(env, sql, args));
}

async function ensureProgressSchema(env) {
  await tursoExec(env, `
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
      updated_at TEXT NOT NULL
    )
  `);
}

function safeTableName(value) {
  const name = String(value || "");
  if (!/^market_[a-z0-9_]+$/i.test(name)) throw new Error("Unexpected market table name");
  return '"' + name.replace(/"/g, '""') + '"';
}

async function sourceTables(db, sourceName) {
  if (!db) return [];
  const result = await db.prepare(
    "SELECT name,sql FROM sqlite_master WHERE type='table' AND name LIKE 'market_%' " +
    "AND name<>'market_public_snapshot' AND sql IS NOT NULL ORDER BY name"
  ).all();
  const rows = Array.isArray(result?.results) ? result.results : [];
  return rows
    .filter(row => /^market_[a-z0-9_]+$/i.test(String(row.name || "")))
    .map(row => ({ source: sourceName, name: String(row.name), createSql: String(row.sql || "") }));
}

async function createDestinationTable(env, table) {
  const ddl = String(table.createSql || "").trim();
  if (!/^CREATE TABLE /i.test(ddl)) throw new Error("Invalid table schema for " + table.name);
  await tursoExec(env, ddl.replace(/^CREATE TABLE /i, "CREATE TABLE IF NOT EXISTS "));
}

async function createDestinationIndexes(env, sourceDb, table) {
  const result = await sourceDb.prepare(
    "SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name=? AND sql IS NOT NULL ORDER BY name"
  ).bind(table.name).all();
  for (const row of (Array.isArray(result?.results) ? result.results : [])) {
    const ddl = String(row.sql || "").trim();
    if (!/^CREATE (UNIQUE )?INDEX /i.test(ddl)) continue;
    await tursoExec(env, ddl.replace(/^CREATE (UNIQUE )?INDEX /i, match => match + "IF NOT EXISTS "));
  }
}

async function readProgress(env) {
  await ensureProgressSchema(env);
  const row = (await tursoRows(env,
    "SELECT status,tables_json,table_index,last_rowid,migrated_rows,completed_tables,current_table,last_error,started_at,updated_at " +
    "FROM " + PROGRESS_TABLE + " WHERE id=1 LIMIT 1"
  ))[0];
  if (!row) return { status: "not_started", completedTables: 0, totalTables: 0, migratedRows: 0 };
  let tables = [];
  try { tables = JSON.parse(String(row.tables_json || "[]")); } catch (_) {}
  return {
    status: row.status,
    completedTables: Number(row.completed_tables) || 0,
    totalTables: Array.isArray(tables) ? tables.length : 0,
    migratedRows: Number(row.migrated_rows) || 0,
    currentTable: row.current_table || null,
    lastError: row.last_error || null,
    startedAt: row.started_at || null,
    updatedAt: row.updated_at || null
  };
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Vary": "Origin" }
  });
}

async function requireMarketAdmin(request, env) {
  const checkRequest = new Request(request.url, { method: "GET", headers: request.headers });
  const checked = await handleKuroD1AdminCheck(checkRequest, env);
  if (!checked.ok) return checked;
  const auth = await checked.json().catch(() => null);
  const userId = String(auth?.userId || auth?.user?.id || "");
  const roleRow = userId && env?.KURO_ADMIN_DB
    ? await env.KURO_ADMIN_DB.prepare("SELECT role FROM admin_users WHERE user_id=? LIMIT 1").bind(userId).first()
    : null;
  const level = ({ support: 1, moderator: 2, admin: 3, owner: 4 })[String(roleRow?.role || auth?.role || "").toLowerCase()] || 0;
  if (!userId || level < 3) return json({ error: "forbidden" }, 403);
  return null;
}

/**
 * Rebuilds the KURO MARKET database from schema only.
 * No market rows are read or copied from D1. Once Turso is verified, only
 * market_* rows are deleted from the two source D1 databases. Supabase Auth,
 * shared KUROLAB profiles, and admin_users are deliberately not touched.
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
  if (env?.KURO_MARKET_TURSO_PUBLIC_TOKEN_REVOKED !== "true") {
    return { ok: false, status: "blocked", reason: "public_token_revocation_not_confirmed" };
  }
  if (!String(env?.TURSO_DATABASE_URL || "").trim() || !String(env?.TURSO_AUTH_TOKEN || "").trim()) {
    return { ok: false, status: "blocked", reason: "turso_connection_not_configured" };
  }
  if (!String(env?.TURSO_PRIVATE_DATA_KEY || "").trim()) {
    return { ok: false, status: "blocked", reason: "private_data_key_missing" };
  }

  const priorProgress = await readProgress(env);
  if (String(priorProgress?.status || "") === "verified" && options?.forceReset !== true) {
    return { skipped: true, status: "verified" };
  }

  const backendTables = await sourceTables(env.KURO_BACKEND_DB, "backend");
  const adminTables = await sourceTables(env.KURO_ADMIN_DB, "admin");
  const tables = [...backendTables, ...adminTables].sort((left, right) =>
    (left.source + "." + left.name).localeCompare(right.source + "." + right.name)
  );
  if (!tables.length) return { ok: false, status: "blocked", reason: "no_market_schema_found" };

  const now = new Date().toISOString();
  const tableNames = tables.map(table => table.source + "." + table.name);
  try {
    await ensureProgressSchema(env);

    // Drop all prior market-prefixed tables except this migration ledger.
    const existing = await tursoRows(env,
      "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'market_%' AND name<>'" +
      PROGRESS_TABLE + "' ORDER BY name"
    );
    for (const row of existing) {
      const name = String(row.name || "");
      if (/^market_[a-z0-9_]+$/i.test(name)) {
        await tursoExec(env, "DROP TABLE IF EXISTS " + safeTableName(name));
      }
    }

    // Recreate every current market table and its indexes, but never copy legacy rows.
    for (const table of tables) await createDestinationTable(env, table);
    for (const table of tables) {
      const sourceDb = table.source === "admin" ? env.KURO_ADMIN_DB : env.KURO_BACKEND_DB;
      await createDestinationIndexes(env, sourceDb, table);
    }

    // Public snapshot is an output cache, not source data. Recreate it empty.
    await tursoExec(env,
      "CREATE TABLE IF NOT EXISTS market_public_snapshot (id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, updated_at TEXT NOT NULL, payload TEXT NOT NULL)"
    );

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
    await tursoExec(env,
      "INSERT INTO market_shared_state(id,state_json,version,config_version,last_tick_ms,updated_at,updated_by) " +
      "VALUES(1,?,1,1,0,?,NULL) ON CONFLICT(id) DO UPDATE SET state_json=excluded.state_json," +
      "version=1,config_version=1,last_tick_ms=0,updated_at=excluded.updated_at,updated_by=NULL",
      [JSON.stringify(initialState), now]
    );

    // Keep the features but leave BOT and AI-company execution disabled and empty.
    await tursoExec(env,
      "INSERT INTO market_bot_settings(id,enabled,max_trades_per_tick,cooldown_seconds,updated_at,updated_by) " +
      "VALUES(1,0,3,180,?,NULL) ON CONFLICT(id) DO UPDATE SET enabled=0,max_trades_per_tick=3,cooldown_seconds=180,updated_at=excluded.updated_at,updated_by=NULL",
      [now]
    );
    await tursoExec(env,
      "INSERT INTO market_ai_company_settings(id,enabled,interval_minutes,max_runs_per_tick,updated_at,updated_by) " +
      "VALUES(1,0,360,1,?,NULL) ON CONFLICT(id) DO UPDATE SET enabled=0,interval_minutes=360,max_runs_per_tick=1,updated_at=excluded.updated_at,updated_by=NULL",
      [now]
    );
    await tursoExec(env,
      "INSERT INTO market_supply_review_control(id,next_allowed_at) VALUES(1,0) " +
      "ON CONFLICT(id) DO UPDATE SET next_allowed_at=0"
    );

    // This status flips the active database adapter from D1 to Turso.
    await tursoExec(env,
      "INSERT INTO " + PROGRESS_TABLE +
      "(id,status,tables_json,table_index,last_rowid,migrated_rows,completed_tables,current_table,last_error,started_at,updated_at) " +
      "VALUES(1,'verified',?, ?,0,0,?,NULL,NULL,?,?) " +
      "ON CONFLICT(id) DO UPDATE SET status='verified',tables_json=excluded.tables_json,table_index=excluded.table_index," +
      "last_rowid=0,migrated_rows=0,completed_tables=excluded.completed_tables,current_table=NULL,last_error=NULL,updated_at=excluded.updated_at",
      [JSON.stringify(tableNames), tables.length, tables.length, now, now]
    );

    // Only after the new Turso schema is active, purge the old market rows from D1.
    // Do not delete admin_users, Supabase Auth users, KUROLAB profiles, or other products.
    const sourceCleanup = {};
    for (const [sourceName, sourceDb, sourceRows] of [
      ["backend", env.KURO_BACKEND_DB, backendTables],
      ["admin", env.KURO_ADMIN_DB, adminTables]
    ]) {
      try {
        const statements = sourceRows.map(table => sourceDb.prepare("DELETE FROM " + safeTableName(table.name)));
        const results = statements.length ? await sourceDb.batch(statements) : [];
        sourceCleanup[sourceName] = {
          tables: sourceRows.length,
          deletedRows: (Array.isArray(results) ? results : []).reduce((sum, result) =>
            sum + (Number(result?.meta?.changes) || 0), 0),
          cleared: true
        };
      } catch (cleanupError) {
        sourceCleanup[sourceName] = {
          tables: sourceRows.length,
          cleared: false,
          error: String(cleanupError?.message || cleanupError).slice(0, 180)
        };
      }
    }

    return {
      ok: true,
      status: "verified",
      mode: "schema_only_reset",
      migratedRows: 0,
      completedTables: tables.length,
      totalTables: tables.length,
      sourceCleanup
    };
  } catch (error) {
    const message = String(error?.message || error).slice(0, 220);
    console.error("[KURO MARKET TURSO RESET]", message);
    return { ok: false, status: "reset_failed", error: message };
  }
}

export async function handleKuroMarketTursoMigrationAdmin(request, env) {
  if (request.method !== "GET" && request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  const denied = await requireMarketAdmin(request, env);
  if (denied) return denied;
  try {
    if (request.method === "GET") return json({ ok: true, migration: await readProgress(env) });
    const body = await request.json().catch(() => ({}));
    if (!["run", "reset", "initialize"].includes(String(body?.action || ""))) return json({ error: "unsupported_action" }, 400);
    const forceReset = ["reset", "initialize"].includes(String(body?.action || ""));
    const result = await runKuroMarketTursoMigration(env, { forceReset });
    return json({ ok: true, result, migration: await readProgress(env) });
  } catch (error) {
    console.error("[KURO MARKET TURSO MIGRATION]", String(error?.message || error).slice(0, 180));
    return json({ ok: false, error: "turso_migration_failed" }, 503);
  }
}
