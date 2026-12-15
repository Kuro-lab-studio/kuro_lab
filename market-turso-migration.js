import { handleKuroD1AdminCheck } from "./kuro-security-d1.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const PAGE_SIZE = 500;
const MAX_ROWS_PER_TICK = 30000;
const PRIVATE_VAULT_TABLE = "market_user_accounts_vault";
const PROGRESS_TABLE = "market_turso_migration_progress";

function httpUrl(value) {
  const raw = String(value || "").trim();
  if (!raw) throw new Error("Turso URL is missing");
  const parsed = new URL(raw.replace(/^libsql:/i, "https:"));
  if (parsed.protocol !== "https:" || !parsed.hostname) throw new Error("Invalid Turso URL");
  parsed.pathname = "/v3/pipeline";
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString();
}
function bytesToBase64(bytes) {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}
function base64ToBytes(value) {
  const binary = atob(String(value || ""));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}
function hranaValue(value) {
  if (value === null || value === undefined) return { type: "null" };
  if (typeof value === "boolean") return { type: "integer", value: value ? "1" : "0" };
  if (typeof value === "number") {
    return Number.isSafeInteger(value)
      ? { type: "integer", value: String(value) }
      : { type: "float", value };
  }
  if (value instanceof Uint8Array) return { type: "blob", base64: bytesToBase64(value) };
  return { type: "text", value: String(value) };
}
function fromHranaValue(value) {
  if (!value || value.type === "null") return null;
  if (value.type === "integer") {
    const number = Number(value.value);
    return Number.isSafeInteger(number) ? number : value.value;
  }
  if (value.type === "float") return Number(value.value);
  if (value.type === "blob") return base64ToBytes(value.base64);
  return String(value.value ?? "");
}
function parseRows(result) {
  const inner = result?.response?.result || result?.result || {};
  const columns = Array.isArray(inner.cols) ? inner.cols.map(column => column.name) : [];
  const rows = Array.isArray(inner.rows) ? inner.rows : [];
  return rows.map(row => Object.fromEntries(columns.map((name, index) => [name, fromHranaValue(row[index])])));
}
async function tursoPipeline(env, requests) {
  const url = httpUrl(env?.TURSO_DATABASE_URL);
  const token = String(env?.TURSO_AUTH_TOKEN || "").trim();
  if (!token) throw new Error("TURSO_AUTH_TOKEN is missing");
  const response = await fetch(url, {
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
async function derivePrivateKeys(env) {
  const secret = String(env?.TURSO_PRIVATE_DATA_KEY || "").trim();
  if (!secret) throw new Error("TURSO_PRIVATE_DATA_KEY is missing");
  const raw = base64ToBytes(secret);
  if (raw.byteLength !== 32) throw new Error("TURSO_PRIVATE_DATA_KEY must contain 32 bytes");
  const master = await crypto.subtle.importKey("raw", raw, "HKDF", false, ["deriveKey"]);
  const salt = encoder.encode("kuromarket-private-data-v1");
  const encryptionKey = await crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt, info: encoder.encode("account-payload-encryption") },
    master,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
  const identityKey = await crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt, info: encoder.encode("account-pseudonymous-key") },
    master,
    { name: "HMAC", hash: "SHA-256", length: 256 },
    false,
    ["sign"]
  );
  return { encryptionKey, identityKey };
}
function canonicalJson(value) {
  if (value instanceof Uint8Array) return JSON.stringify({ __blob: bytesToBase64(value) });
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + canonicalJson(value[key])).join(",") + "}";
  }
  return JSON.stringify(value);
}
async function decryptAccount(encryptedPayload, keys) {
  const payload = base64ToBytes(encryptedPayload);
  if (payload.byteLength < 29) throw new Error("Encrypted market account payload is invalid");
  const iv = payload.slice(0, 12);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, keys.encryptionKey, payload.slice(12));
  return JSON.parse(decoder.decode(plain));
}
async function encryptBackupAccountJson(backupId, value, keys) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const additionalData = encoder.encode("market-restore-backup:" + String(backupId));
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData },
    keys.encryptionKey,
    encoder.encode(String(value ?? ""))
  ));
  return "ENCv1:" + bytesToBase64(new Uint8Array([...iv, ...ciphertext]));
}
async function decryptBackupAccountJson(backupId, storedValue, keys) {
  const value = String(storedValue || "");
  if (!value.startsWith("ENCv1:")) throw new Error("Market restore backup row is not encrypted");
  const payload = base64ToBytes(value.slice(6));
  if (payload.byteLength < 29) throw new Error("Encrypted market restore backup payload is invalid");
  const iv = payload.slice(0, 12);
  const additionalData = encoder.encode("market-restore-backup:" + String(backupId));
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv, additionalData },
    keys.encryptionKey,
    payload.slice(12)
  );
  return decoder.decode(plain);
}
async function encryptAccount(row, keys) {
  const userId = String(row?.user_id || "");
  if (!userId) throw new Error("A market account is missing its user ID");
  const userDigest = new Uint8Array(await crypto.subtle.sign("HMAC", keys.identityKey, encoder.encode(userId)));
  const userKey = Array.from(userDigest, byte => byte.toString(16).padStart(2, "0")).join("");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    keys.encryptionKey,
    encoder.encode(JSON.stringify(row))
  ));
  return {
    userKey,
    encryptedPayload: bytesToBase64(new Uint8Array([...iv, ...ciphertext]))
  };
}
function safeTableName(value) {
  const name = String(value || "");
  if (!/^market_[a-z0-9_]+$/i.test(name)) throw new Error("Unexpected market table name");
  return '"' + name.replace(/"/g, '""') + '"';
}
async function sourceTables(db, sourceName) {
  if (!db) return [];
  const result = await db.prepare(
    "SELECT name,sql FROM sqlite_master WHERE type='table' AND name LIKE 'market_%' AND name<>'market_public_snapshot' AND sql IS NOT NULL ORDER BY name"
  ).all();
  const rows = Array.isArray(result?.results) ? result.results : [];
  return rows
    .filter(row => /^market_[a-z0-9_]+$/i.test(String(row.name || "")))
    .map(row => ({ source: sourceName, name: String(row.name), createSql: String(row.sql || "") }));
}
async function assertPublicTokenIsScoped(env) {
  const publicToken = String(env?.TURSO_PUBLIC_READONLY_TOKEN || "").trim();
  if (!publicToken) return;
  // The browser token must not be able to read any private market table.
  // Probe a private-only table before copying credentials, audit data or account records.
  await tursoExec(env, "CREATE TABLE IF NOT EXISTS kuro_private_access_probe (id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL)");
  const response = await fetch(httpUrl(env.TURSO_DATABASE_URL), {
    method: "POST",
    headers: {
      Authorization: "Bearer " + publicToken,
      "Content-Type": "application/json",
      Accept: "application/json"
    },
    body: JSON.stringify({
      baton: null,
      requests: [
        { type: "execute", stmt: { sql: "SELECT value FROM kuro_private_access_probe WHERE id=1", want_rows: true } },
        { type: "close" }
      ]
    }),
    signal: AbortSignal.timeout(10000)
  });
  const payload = await response.json().catch(() => null);
  const result = payload?.results?.[0];
  if (response.ok && result?.type !== "error") {
    throw new Error("TURSO_PUBLIC_READONLY_TOKEN can read a private-only table; scope it to market_public_snapshot SELECT before migration");
  }
  if (!response.ok && response.status !== 401 && response.status !== 403) {
    throw new Error("Could not verify public Turso token permissions");
  }
  const writeProbe = await fetch(httpUrl(env.TURSO_DATABASE_URL), {
    method: "POST",
    headers: {
      Authorization: "Bearer " + publicToken,
      "Content-Type": "application/json",
      Accept: "application/json"
    },
    body: JSON.stringify({
      baton: null,
      requests: [
        { type: "execute", stmt: { sql: "INSERT INTO kuro_private_access_probe(id,value) VALUES(1,'public-token-write-probe')", want_rows: false } },
        { type: "close" }
      ]
    }),
    signal: AbortSignal.timeout(10000)
  });
  const writePayload = await writeProbe.json().catch(() => null);
  const writeResult = writePayload?.results?.[0];
  if (writeProbe.ok && writeResult?.type !== "error") {
    await tursoExec(env, "DELETE FROM kuro_private_access_probe WHERE id=1").catch(() => {});
    throw new Error("TURSO_PUBLIC_READONLY_TOKEN can write to a private-only table; restrict it to market_public_snapshot SELECT");
  }
  if (!writeProbe.ok && writeProbe.status !== 401 && writeProbe.status !== 403) {
    throw new Error("Could not verify public Turso token write permissions");
  }
}
async function ensureSourceBackupTable(db) {
  await db.prepare(
    "CREATE TABLE IF NOT EXISTS market_restore_backups (" +
    "id TEXT PRIMARY KEY,actor_user_id TEXT NOT NULL,target_user_id TEXT NOT NULL," +
    "shared_state_json TEXT NOT NULL,shared_version INTEGER NOT NULL," +
    "shared_config_version INTEGER NOT NULL,account_json TEXT NOT NULL,created_at TEXT NOT NULL)"
  ).run();
  await db.prepare(
    "CREATE INDEX IF NOT EXISTS idx_market_restore_backups_created ON market_restore_backups(created_at DESC)"
  ).run();
}
async function loadOrCreateProgress(env) {
  await ensureProgressSchema(env);
  await ensureSourceBackupTable(env.KURO_BACKEND_DB);
  const existing = (await tursoRows(env, `SELECT * FROM ${PROGRESS_TABLE} WHERE id=1 LIMIT 1`))[0];
  if (existing) {
    let tables = [];
    try { tables = JSON.parse(String(existing.tables_json || "[]")); } catch (_) {}
    return { ...existing, tables: Array.isArray(tables) ? tables : [] };
  }
  const backendTables = await sourceTables(env?.KURO_BACKEND_DB, "backend");
  const adminTables = await sourceTables(env?.KURO_ADMIN_DB, "admin");
  const tables = [...backendTables, ...adminTables].sort((left, right) =>
    (left.source + "." + left.name).localeCompare(right.source + "." + right.name)
  );
  const now = new Date().toISOString();
  await tursoExec(env,
    `INSERT INTO ${PROGRESS_TABLE}(id,status,tables_json,table_index,last_rowid,migrated_rows,completed_tables,current_table,last_error,started_at,updated_at)
     VALUES(1,'copying',?,0,0,0,0,NULL,NULL,?,?)`,
    [JSON.stringify(tables), now, now]
  );
  return {
    id: 1, status: "copying", tables_json: JSON.stringify(tables), tables,
    table_index: 0, last_rowid: 0, migrated_rows: 0, completed_tables: 0,
    current_table: null, last_error: null, started_at: now, updated_at: now
  };
}
async function createDestinationTable(env, table) {
  const ddl = String(table.createSql || "").trim();
  if (!ddl.toUpperCase().startsWith("CREATE TABLE ")) {
    throw new Error("Invalid table schema for " + table.name);
  }
  const safeDdl = ddl.replace(/^CREATE TABLE /i, "CREATE TABLE IF NOT EXISTS ");
  await tursoExec(env, safeDdl);
}
async function createDestinationIndexes(env, sourceDb, table) {
  const result = await sourceDb.prepare(
    "SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name=? AND sql IS NOT NULL ORDER BY name"
  ).bind(table.name).all();
  for (const row of (Array.isArray(result?.results) ? result.results : [])) {
    const ddl = String(row.sql || "").trim();
    if (!/^CREATE (UNIQUE )?INDEX /i.test(ddl)) continue;
    const safeDdl = ddl.replace(/^CREATE (UNIQUE )?INDEX /i, match => match + "IF NOT EXISTS ");
    await tursoExec(env, safeDdl);
  }
}
async function copyPage(env, sourceDb, table, cursor, limit, privateKeys, verify = false) {
  const quotedName = safeTableName(table.name);
  const sourceResult = await sourceDb.prepare(
    "SELECT rowid AS __migration_rowid,* FROM " + quotedName +
    " WHERE rowid>? ORDER BY rowid ASC LIMIT ?"
  ).bind(cursor, limit).all();
  const rows = Array.isArray(sourceResult?.results) ? sourceResult.results : [];
  if (!rows.length) return { rows: 0, lastRowid: cursor };
  const requests = [];
  const normalizedSourceRows = [];
  const accountKeys = [];

  for (const sourceRow of rows) {
    const row = { ...sourceRow };
    const sourceRowid = Number(row.__migration_rowid);
    delete row.__migration_rowid;
    normalizedSourceRows.push({ rowid: sourceRowid, row });
    if (table.name === "market_user_accounts") {
      const encrypted = await encryptAccount(row, privateKeys);
      accountKeys.push(encrypted.userKey);
      requests.push({
        type: "execute",
        stmt: {
          sql: `INSERT INTO ${PRIVATE_VAULT_TABLE}(user_key,encrypted_payload,version,source_rowid,created_at,updated_at)
                VALUES(?,?,?,?,?,?)
                ON CONFLICT(user_key) DO UPDATE SET encrypted_payload=excluded.encrypted_payload,
                  version=excluded.version,source_rowid=excluded.source_rowid,updated_at=excluded.updated_at`,
          args: [
            hranaValue(encrypted.userKey),
            hranaValue(encrypted.encryptedPayload),
            hranaValue(Number(row.version) || 1),
            hranaValue(sourceRowid),
            hranaValue(String(row.created_at || "")),
            hranaValue(String(row.updated_at || ""))
          ],
          want_rows: false
        }
      });
    } else {
      const storageRow = { ...row };
      if (table.name === "market_restore_backups") {
        storageRow.account_json = await encryptBackupAccountJson(
          String(row.id || ""),
          String(row.account_json || ""),
          privateKeys
        );
      }
      const columns = Object.keys(storageRow);
      if (!columns.length) continue;
      const hasIntegerPrimaryKey = /\bINTEGER\s+PRIMARY\s+KEY\b/i.test(String(table.createSql || ""));
      const insertColumns = (hasIntegerPrimaryKey ? columns : ["rowid", ...columns])
        .map(column => '"' + column.replace(/"/g, '""') + '"').join(",");
      const placeholders = Array(hasIntegerPrimaryKey ? columns.length : columns.length + 1).fill("?").join(",");
      const args = hasIntegerPrimaryKey
        ? columns.map(column => hranaValue(storageRow[column]))
        : [hranaValue(sourceRowid), ...columns.map(column => hranaValue(storageRow[column]))];
      requests.push({
        type: "execute",
        stmt: {
          sql: "INSERT OR REPLACE INTO " + quotedName + "(" + insertColumns + ") VALUES(" + placeholders + ")",
          args,
          want_rows: false
        }
      });
    }
  }
  if (requests.length) await tursoPipeline(env, requests);

  if (verify) {
    if (table.name === "market_user_accounts") {
      const placeholders = accountKeys.map(() => "?").join(",");
      const targetRows = await tursoRows(env,
        "SELECT user_key,encrypted_payload FROM " + PRIVATE_VAULT_TABLE + " WHERE user_key IN (" + placeholders + ")",
        accountKeys
      );
      const targetByKey = new Map(targetRows.map(row => [String(row.user_key), row.encrypted_payload]));
      for (const item of normalizedSourceRows) {
        const encrypted = await encryptAccount(item.row, privateKeys);
        const saved = targetByKey.get(encrypted.userKey);
        if (!saved) throw new Error("Encrypted account row missing after copy");
        const decoded = await decryptAccount(saved, privateKeys);
        if (canonicalJson(decoded) !== canonicalJson(item.row)) {
          throw new Error("Encrypted account row verification failed");
        }
      }
    } else {
      const first = normalizedSourceRows[0].rowid;
      const last = normalizedSourceRows[normalizedSourceRows.length - 1].rowid;
      const targetRows = await tursoRows(env,
        "SELECT rowid AS __migration_rowid,* FROM " + quotedName +
        " WHERE rowid>=? AND rowid<=? ORDER BY rowid ASC",
        [first, last]
      );
      if (targetRows.length !== normalizedSourceRows.length) {
        throw new Error("Row page verification count mismatch for " + table.name);
      }
      for (let index = 0; index < normalizedSourceRows.length; index++) {
        const target = { ...targetRows[index] };
        const targetRowid = Number(target.__migration_rowid);
        delete target.__migration_rowid;
        const source = normalizedSourceRows[index];
        if (table.name === "market_restore_backups") {
          target.account_json = await decryptBackupAccountJson(
            String(target.id || ""),
            target.account_json,
            privateKeys
          );
        }
        if (targetRowid !== source.rowid || canonicalJson(target) !== canonicalJson(source.row)) {
          throw new Error("Row content verification failed for " + table.name + " at rowid " + source.rowid);
        }
      }
    }
  }
  return { rows: rows.length, lastRowid: Number(rows[rows.length - 1].__migration_rowid) || cursor };
}
async function countRows(env, sourceDb, table) {
  const source = await sourceDb.prepare("SELECT COUNT(*) AS total FROM " + safeTableName(table.name)).first();
  const targetName = table.name === "market_user_accounts" ? PRIVATE_VAULT_TABLE : table.name;
  const target = (await tursoRows(env, "SELECT COUNT(*) AS total FROM " + safeTableName(targetName)))[0];
  return { source: Number(source?.total) || 0, target: Number(target?.total) || 0 };
}
async function clearDestinationTables(env, tables) {
  for (const table of tables) {
    await createDestinationTable(env, table);
    const sourceDb = table.source === "admin" ? env.KURO_ADMIN_DB : env.KURO_BACKEND_DB;
    await createDestinationIndexes(env, sourceDb, table);
    const targetName = table.name === "market_user_accounts" ? PRIVATE_VAULT_TABLE : table.name;
    await tursoExec(env, "DELETE FROM " + safeTableName(targetName));
  }
}
async function saveProgress(env, progress, updates = {}) {
  const next = { ...progress, ...updates, updated_at: new Date().toISOString() };
  await tursoExec(env,
    `UPDATE ${PROGRESS_TABLE}
       SET status=?,table_index=?,last_rowid=?,migrated_rows=?,completed_tables=?,current_table=?,last_error=?,updated_at=?
     WHERE id=1`,
    [
      String(next.status || "copying"),
      Number(next.table_index) || 0,
      Number(next.last_rowid) || 0,
      Number(next.migrated_rows) || 0,
      Number(next.completed_tables) || 0,
      next.current_table || null,
      next.last_error || null,
      next.updated_at
    ]
  );
  return next;
}
export async function runKuroMarketTursoMigration(env, options = {}) {
  if (!env?.KURO_BACKEND_DB || !env?.KURO_ADMIN_DB) {
    return { skipped: true, reason: "source_database_unavailable" };
  }
  if (!String(env?.TURSO_DATABASE_URL || "").trim() || !String(env?.TURSO_AUTH_TOKEN || "").trim()) {
    return { ok: false, status: "blocked", reason: "turso_connection_not_configured" };
  }
  if (!String(env?.TURSO_PRIVATE_DATA_KEY || "").trim()) {
    return { ok: false, status: "blocked", reason: "private_data_key_missing" };
  }
  // This database previously had a broad readonly token exposed to browsers.
  // Do not clear or reinitialize it until that token is confirmed revoked.
  if (String(env?.TURSO_PUBLIC_READONLY_TOKEN || "").trim()) {
    return { ok: false, status: "blocked", reason: "legacy_public_token_still_configured" };
  }
  if (env?.KURO_MARKET_TURSO_PUBLIC_TOKEN_REVOKED !== "true") {
    return { ok: false, status: "blocked", reason: "public_token_revocation_not_confirmed" };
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

    // Remove every old market-prefixed table from the inactive Turso target first.
    // The migration progress row is intentionally retained until the new schema is ready.
    const existing = await tursoRows(env,
      "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'market_%' AND name<>'" + PROGRESS_TABLE + "' ORDER BY name"
    );
    for (const row of existing) {
      const name = String(row.name || "");
      if (!/^market_[a-z0-9_]+$/i.test(name)) continue;
      await tursoExec(env, "DROP TABLE IF EXISTS " + safeTableName(name));
    }

    // Rebuild schema only. No SELECT of business rows and no INSERT of legacy records.
    for (const table of tables) {
      await createDestinationTable(env, table);
    }
    for (const table of tables) {
      const sourceDb = table.source === "admin" ? env.KURO_ADMIN_DB : env.KURO_BACKEND_DB;
      await createDestinationIndexes(env, sourceDb, table);
    }

    // Internal/public support tables are recreated empty; they do not contain business state.
    await tursoExec(env,
      "CREATE TABLE IF NOT EXISTS market_public_snapshot (id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, updated_at TEXT NOT NULL, payload TEXT NOT NULL)"
    );

    const initialState = {
      cos: [],
      fx: [],
      news: [],
      newsArticles: [],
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

    // Create clean default control rows, not previous BOT/AI company profiles or balances.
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

    // A successful schema-only reset is the cutover marker. From this point forward
    // KURO MARKET reads/writes use Turso; Supabase Auth and admin_users remain untouched.
    await tursoExec(env,
      "INSERT INTO " + PROGRESS_TABLE +
      "(id,status,tables_json,table_index,last_rowid,migrated_rows,completed_tables,current_table,last_error,started_at,updated_at) " +
      "VALUES(1,'verified',?, ?,0,0,?,NULL,NULL,?,?) " +
      "ON CONFLICT(id) DO UPDATE SET status='verified',tables_json=excluded.tables_json,table_index=excluded.table_index," +
      "last_rowid=0,migrated_rows=0,completed_tables=excluded.completed_tables,current_table=NULL,last_error=NULL,updated_at=excluded.updated_at",
      [JSON.stringify(tableNames), tables.length, tables.length, now, now]
    );

    // Clear old D1 rows only after the new empty Turso schema is ready and active.
    // Only market_* tables are touched; admin_users, Supabase Auth, profiles and KUROLAB data are preserved.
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

async function readProgress(env) {
  await ensureProgressSchema(env);
  const row = (await tursoRows(env, `SELECT status,tables_json,table_index,last_rowid,migrated_rows,completed_tables,current_table,last_error,started_at,updated_at FROM ${PROGRESS_TABLE} WHERE id=1 LIMIT 1`))[0];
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
