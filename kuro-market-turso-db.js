const encoder = new TextEncoder();
const decoder = new TextDecoder();
const VAULT_TABLE = "market_user_accounts_vault";
const PROGRESS_TABLE = "market_turso_migration_progress";
const PAGE_SIZE = 400;
const adapters = new WeakMap();
const migrationStatusCache = new WeakMap();
const MIGRATION_STATUS_CACHE_MS = 15000;

export function clearKuroMarketMigrationStatusCache(env) {
  if (env && typeof env === "object") migrationStatusCache.delete(env);
}

function pipelineUrl(value) {
  const raw = String(value || "").trim();
  if (!raw) throw new Error("TURSO_DATABASE_URL is missing");
  const parsed = new URL(raw.replace(/^libsql:/i, "https:"));
  if (parsed.protocol !== "https:" || !parsed.hostname) throw new Error("Invalid Turso database URL");
  parsed.pathname = "/v3/pipeline";
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString();
}
function toBase64(bytes) {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}
function fromBase64(value) {
  const binary = atob(String(value || ""));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}
function encodeValue(value) {
  if (value === null || value === undefined) return { type: "null" };
  if (typeof value === "boolean") return { type: "integer", value: value ? "1" : "0" };
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return { type: "null" };
    return Number.isSafeInteger(value)
      ? { type: "integer", value: String(value) }
      : { type: "float", value };
  }
  if (typeof value === "bigint") return { type: "integer", value: value.toString() };
  if (value instanceof Uint8Array) return { type: "blob", base64: toBase64(value) };
  return { type: "text", value: String(value) };
}
function decodeValue(value) {
  if (!value || value.type === "null") return null;
  if (value.type === "integer") {
    const number = Number(value.value);
    return Number.isSafeInteger(number) ? number : String(value.value);
  }
  if (value.type === "float") return value.value === null ? NaN : Number(value.value);
  if (value.type === "blob") return fromBase64(value.base64);
  return String(value.value ?? "");
}
function errorFromHrana(value) {
  const message = String(value?.message || value?.error?.message || "Turso SQL request failed").slice(0, 220);
  const error = new Error(message);
  error.code = value?.code || value?.error?.code || "TURSO_SQL_ERROR";
  if (/unique constraint|constraint failed|already exists/i.test(message)) error.status = 409;
  else error.status = 503;
  return error;
}
function resultFromHrana(result) {
  const columns = Array.isArray(result?.cols) ? result.cols.map(column => column?.name || "") : [];
  const rows = Array.isArray(result?.rows) ? result.rows.map(values =>
    Object.fromEntries(columns.map((name, index) => [name, decodeValue(values[index])]))
  ) : [];
  const lastRowId = result?.last_insert_rowid == null ? null : Number(result.last_insert_rowid);
  return {
    results: rows,
    success: true,
    meta: {
      changes: Number(result?.affected_row_count) || 0,
      last_row_id: Number.isFinite(lastRowId) ? lastRowId : null,
      rows_read: Number(result?.rows_read) || 0,
      rows_written: Number(result?.rows_written) || 0,
      duration: Number(result?.query_duration_ms) || 0
    }
  };
}
async function postPipeline(env, requests) {
  const token = String(env?.TURSO_AUTH_TOKEN || "").trim();
  if (!token) throw Object.assign(new Error("TURSO_AUTH_TOKEN is missing"), { status: 503 });
  const response = await fetch(pipelineUrl(env?.TURSO_DATABASE_URL), {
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
    throw Object.assign(new Error("Turso HTTP request failed (" + response.status + ")"), { status: 503 });
  }
  return payload.results;
}
function buildStatement(sql, args = [], wantRows = true) {
  return { sql, args: args.map(encodeValue), want_rows: wantRows };
}
class TursoStatement {
  constructor(db, sql, args = []) {
    this.db = db;
    this.sql = String(sql);
    this.args = args;
  }
  bind(...args) { return new TursoStatement(this.db, this.sql, args); }
  async all() {
    const response = await postPipeline(this.db.env, [{
      type: "execute",
      stmt: buildStatement(this.sql, this.args, true)
    }]);
    const result = response[0];
    if (result?.type === "error") throw errorFromHrana(result.error);
    const normalized = resultFromHrana(result?.response?.result);
    return normalized;
  }
  async first(column) {
    const result = await this.all();
    const row = result.results[0] || null;
    return column && row ? row[column] ?? null : row;
  }
  async run() {
    const response = await postPipeline(this.db.env, [{
      type: "execute",
      stmt: buildStatement(this.sql, this.args, false)
    }]);
    const result = response[0];
    if (result?.type === "error") throw errorFromHrana(result.error);
    return resultFromHrana(result?.response?.result);
  }
  toBatchStep() {
    return { stmt: buildStatement(this.sql, this.args, false) };
  }
}
class KuroMarketTursoDatabase {
  constructor(env) {
    this.env = env;
    this.__kuroMarketDatabaseSource = "turso";
    this.marketAccounts = {
      get: userId => this.getPrivateAccount(userId),
      all: () => this.getAllPrivateAccounts(),
      withOpenOrders: () => this.getPrivateAccountsWithOpenOrders(),
      prepareInsert: row => this.preparePrivateAccountInsert(row),
      prepareUpdate: (row, expectedVersion) => this.preparePrivateAccountUpdate(row, expectedVersion),
      prepareUpsert: (row, expectedVersion) => this.preparePrivateAccountUpsert(row, expectedVersion),
      encryptBackup: (backupId, value) => this.encryptBackup(backupId, value),
      decryptBackup: (backupId, value) => this.decryptBackup(backupId, value)
    };
  }
  prepare(sql) { return new TursoStatement(this, sql); }
  async batch(statements) {
    if (!Array.isArray(statements) || !statements.length) return [];
    const statementSteps = statements.map(statement => {
      if (!(statement instanceof TursoStatement) || statement.db !== this) {
        throw Object.assign(new Error("Turso batch contains a statement from another database"), { status: 400 });
      }
      return statement.toBatchStep();
    });
    const steps = [
      { stmt: buildStatement("BEGIN IMMEDIATE", [], false) },
      ...statementSteps.map((step, index) => ({
        condition: { type: "ok", step: index },
        ...step
      }))
    ];
    const commitIndex = steps.length;
    steps.push({
      condition: { type: "ok", step: commitIndex - 1 },
      stmt: buildStatement("COMMIT", [], false)
    });
    steps.push({
      condition: { type: "not", cond: { type: "ok", step: commitIndex } },
      stmt: buildStatement("ROLLBACK", [], false)
    });

    const response = await postPipeline(this.env, [{
      type: "batch",
      batch: { steps }
    }]);
    const outer = response[0];
    if (outer?.type === "error") throw errorFromHrana(outer.error);
    if (outer?.response?.type !== "batch") {
      throw Object.assign(new Error("Turso returned an invalid transaction batch response"), { status: 503 });
    }
    const batch = outer.response.result;
    const stepErrors = Array.isArray(batch?.step_errors) ? batch.step_errors : [];
    const stepResults = Array.isArray(batch?.step_results) ? batch.step_results : [];
    if (stepErrors.length !== steps.length || stepResults.length !== steps.length) {
      throw Object.assign(new Error("Turso returned an incomplete transaction result"), { status: 503 });
    }
    if (stepErrors[0]) throw errorFromHrana(stepErrors[0]);
    for (let index = 0; index < statementSteps.length; index++) {
      const error = stepErrors[index + 1];
      if (error) throw errorFromHrana(error);
      if (!stepResults[index + 1]) {
        throw Object.assign(new Error("Turso skipped a required transaction statement"), { status: 409 });
      }
    }
    if (stepErrors[commitIndex]) throw errorFromHrana(stepErrors[commitIndex]);
    if (!stepResults[commitIndex]) {
      throw Object.assign(new Error("Turso transaction did not commit"), { status: 409 });
    }
    return stepResults.slice(1, 1 + statements.length).map(result => resultFromHrana(result));
  }
  async privateKeys() {
    const secret = String(this.env?.TURSO_PRIVATE_DATA_KEY || "").trim();
    if (!secret) throw Object.assign(new Error("TURSO_PRIVATE_DATA_KEY is missing"), { status: 503 });
    const raw = fromBase64(secret);
    if (raw.byteLength !== 32) throw Object.assign(new Error("TURSO_PRIVATE_DATA_KEY must contain 32 bytes"), { status: 503 });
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
  async encryptBackup(backupId, value) {
    const keys = await this.privateKeys();
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const additionalData = encoder.encode("market-restore-backup:" + String(backupId));
    const plainText = typeof value === "string" ? value : JSON.stringify(value);
    const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData }, keys.encryptionKey, encoder.encode(plainText)
    ));
    return "ENCv1:" + toBase64(new Uint8Array([...iv, ...ciphertext]));
  }
  async decryptBackup(backupId, storedValue) {
    const value = String(storedValue || "");
    if (!value.startsWith("ENCv1:")) throw new Error("Market restore backup is not encrypted");
    const keys = await this.privateKeys();
    const payload = fromBase64(value.slice(6));
    if (payload.byteLength < 29) throw new Error("Encrypted market restore backup is invalid");
    const iv = payload.slice(0, 12);
    const additionalData = encoder.encode("market-restore-backup:" + String(backupId));
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv, additionalData }, keys.encryptionKey, payload.slice(12)
    );
    return decoder.decode(plain);
  }
  async privateUserKey(userId, keys) {
    const digest = new Uint8Array(await crypto.subtle.sign("HMAC", keys.identityKey, encoder.encode(String(userId))));
    return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
  }
  async encryptPrivateAccount(row, keys) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encrypted = new Uint8Array(await crypto.subtle.encrypt(
      { name: "AES-GCM", iv }, keys.encryptionKey, encoder.encode(JSON.stringify(row))
    ));
    return toBase64(new Uint8Array([...iv, ...encrypted]));
  }
  async decryptPrivateAccount(value, keys) {
    const payload = fromBase64(value);
    if (payload.byteLength < 29) throw new Error("Encrypted KURO MARKET account payload is invalid");
    const iv = payload.slice(0, 12);
    const ciphertext = payload.slice(12);
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, keys.encryptionKey, ciphertext);
    const row = JSON.parse(decoder.decode(plain));
    if (!row || typeof row !== "object" || !row.user_id) throw new Error("Decrypted KURO MARKET account payload is invalid");
    return row;
  }
  async getPrivateAccount(userId) {
    return await this.prepare(
      "SELECT user_id,cash,holdings_json,wallets_json,orders_json,history_json,fx_history_json,version,created_at,updated_at " +
      "FROM market_user_accounts WHERE user_id=? LIMIT 1"
    ).bind(String(userId)).first();
  }
  async getAllPrivateAccounts() {
    const result = await this.prepare(
      "SELECT user_id,cash,holdings_json,wallets_json,orders_json,history_json,fx_history_json,version,created_at,updated_at " +
      "FROM market_user_accounts ORDER BY user_id ASC"
    ).all();
    return Array.isArray(result?.results) ? result.results : [];
  }
  async getPrivateAccountsWithOpenOrders() {
    const result = await this.prepare(
      "SELECT user_id,cash,holdings_json,wallets_json,orders_json,history_json,fx_history_json,version,created_at,updated_at " +
      "FROM market_user_accounts WHERE orders_json IS NOT NULL AND orders_json <> '' AND orders_json <> '[]'"
    ).all();
    return Array.isArray(result?.results) ? result.results : [];
  }
  async preparePrivateAccountInsert(row) {
    return this.prepare(
      "INSERT OR IGNORE INTO market_user_accounts" +
      "(user_id,cash,holdings_json,wallets_json,orders_json,history_json,fx_history_json,version,created_at,updated_at) " +
      "VALUES(?,?,?,?,?,?,?,?,?,?)"
    ).bind(
      String(row.user_id), Number(row.cash) || 0, String(row.holdings_json || "{}"),
      String(row.wallets_json || "{}"), String(row.orders_json || "[]"),
      String(row.history_json || "[]"), String(row.fx_history_json || "[]"),
      Number(row.version) || 1, String(row.created_at || new Date().toISOString()),
      String(row.updated_at || new Date().toISOString())
    );
  }
  async preparePrivateAccountUpdate(row, expectedVersion) {
    return this.prepare(
      "UPDATE market_user_accounts SET cash=?,holdings_json=?,wallets_json=?,orders_json=?,history_json=?,fx_history_json=?," +
      "version=version+1,updated_at=? WHERE user_id=? AND version=?"
    ).bind(
      Number(row.cash) || 0, String(row.holdings_json || "{}"), String(row.wallets_json || "{}"),
      String(row.orders_json || "[]"), String(row.history_json || "[]"),
      String(row.fx_history_json || "[]"), String(row.updated_at || new Date().toISOString()),
      String(row.user_id), Number(expectedVersion) || 1
    );
  }
  async preparePrivateAccountUpsert(row, expectedVersion) {
    const existing = await this.getPrivateAccount(row.user_id);
    if (existing) return this.preparePrivateAccountUpdate(row, expectedVersion);
    return this.preparePrivateAccountInsert({ ...row, version: 1 });
  }
}
export function createKuroMarketTursoDb(env) {
  if (!env || typeof env !== "object") throw new Error("Worker environment is required");
  let adapter = adapters.get(env);
  if (!adapter) {
    adapter = new KuroMarketTursoDatabase(env);
    adapters.set(env, adapter);
  }
  return adapter;
}
export async function getKuroMarketMigrationStatus(env) {
  if (!env?.TURSO_DATABASE_URL || !env?.TURSO_AUTH_TOKEN) return { status: "not_configured" };
  const cached = migrationStatusCache.get(env);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  try {
    const db = createKuroMarketTursoDb(env);
    const value = await db.prepare(
      "SELECT status,table_index,last_rowid,migrated_rows,completed_tables,current_table,last_error FROM " +
      PROGRESS_TABLE + " WHERE id=1 LIMIT 1"
    ).first() || { status: "not_started" };
    migrationStatusCache.set(env, { value, expiresAt: Date.now() + MIGRATION_STATUS_CACHE_MS });
    return value;
  } catch (error) {
    const value = { status: "unavailable", error: String(error?.message || error).slice(0, 140) };
    migrationStatusCache.set(env, { value, expiresAt: Date.now() + 1000 });
    return value;
  }
}
async function marketTursoReady(env) {
  if (env?.KURO_MARKET_DB_MODE === "turso") return true;
  const state = await getKuroMarketMigrationStatus(env);
  return String(state?.status || "") === "verified";
}
export async function getKuroMarketDb(env) {
  const d1 = env?.KURO_BACKEND_DB;
  if (!env?.TURSO_DATABASE_URL || !env?.TURSO_AUTH_TOKEN || !env?.TURSO_PRIVATE_DATA_KEY) return d1 || null;
  if (env?.KURO_MARKET_DB_MODE === "turso") return createKuroMarketTursoDb(env);
  const status = await getKuroMarketMigrationStatus(env);
  if (String(status?.status || "") === "verified") {
    return createKuroMarketTursoDb(env);
  }
  if (["copied", "finalizing", "resetting", "prepared", "tested"].includes(String(status?.status || ""))) return null;
  return d1 || null;
}
export async function getKuroMarketAuthDb(env) {
  const d1 = env?.KURO_ADMIN_DB;
  if (!env?.TURSO_DATABASE_URL || !env?.TURSO_AUTH_TOKEN || !env?.TURSO_PRIVATE_DATA_KEY) return d1 || null;
  if (env?.KURO_MARKET_DB_MODE === "turso") return createKuroMarketTursoDb(env);
  const status = await getKuroMarketMigrationStatus(env);
  if (String(status?.status || "") === "verified") {
    return createKuroMarketTursoDb(env);
  }
  if (["copied", "finalizing", "resetting", "prepared", "tested"].includes(String(status?.status || ""))) return null;
  return d1 || null;
}
export function getKuroMarketPrivateAccountRowColumns(row) {
  return [
    Number(row.cash), JSON.stringify(row.holdings || {}), JSON.stringify(row.wallets || {}),
    JSON.stringify(row.orders || []), JSON.stringify(row.history || []), JSON.stringify(row.fxHistory || [])
  ];
}
