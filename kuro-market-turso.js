import { buildKuroMarketPublicSnapshot } from "./kuro-market-d1.js";
import { getKuroMarketDb } from "./kuro-market-turso-db.js";
function tursoHttpUrl(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  const normalized = raw.replace(/^libsql:/i, "https:");
  const parsed = new URL(normalized);
  if (parsed.protocol !== "https:" || !parsed.hostname) throw new Error("Invalid Turso database URL");
  parsed.pathname = "/v3/pipeline"; parsed.search = ""; parsed.hash = "";
  return parsed.toString();
}
function hranaText(value) { return { type: "text", value: String(value) }; }
function hranaInteger(value) { return { type: "integer", value: String(Math.max(1, Math.trunc(Number(value) || 1))) }; }
async function runTursoPipeline(url, token, requests) {
  const response = await fetch(url, {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ baton: null, requests: [...requests, { type: "close" }] }),
    signal: AbortSignal.timeout(12000)
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload || !Array.isArray(payload.results)) throw new Error("Turso HTTP request failed (" + response.status + ")");
  const failed = payload.results.find(item => item?.type === "error");
  if (failed) throw new Error(String(failed.error?.message || "Turso SQL operation failed").slice(0, 180));
  return payload.results;
}
let cachedPublicSnapshot = null;
let cachedPublicSnapshotAt = 0;

function hranaCellText(value) {
  if (typeof value === "string") return value;
  if (value && value.type === "text") return String(value.value || "");
  return "";
}

export function getKuroMarketPublicConfig(env) {
  const enabled = Boolean(
    String(env?.TURSO_DATABASE_URL || "").trim() &&
    String(env?.TURSO_AUTH_TOKEN || "").trim()
  );
  // Never return a database URL or token to browsers.
  return { ok: true, enabled, transport: "worker-cache" };
}

export async function readKuroMarketPublicSnapshot(env, options = {}) {
  const force = options?.force === true;
  const now = Date.now();
  if (!force && cachedPublicSnapshot && now - cachedPublicSnapshotAt < 2000) {
    return cachedPublicSnapshot;
  }

  // Do not keep or share an in-flight Promise at module scope. Workers may reuse
  // an isolate across requests, but a Promise created by one request cannot be
  // awaited by a later request after its originating request has ended.
  // Cache only the resolved snapshot value; concurrent cache misses perform
  // independent, request-scoped reads.
  const url = tursoHttpUrl(env?.TURSO_DATABASE_URL);
  const token = String(env?.TURSO_AUTH_TOKEN || "").trim();
  if (!url || !token) throw new Error("Turso private connection is unavailable");
  const results = await runTursoPipeline(url, token, [{
    type: "execute",
    stmt: {
      sql: "SELECT payload FROM market_public_snapshot WHERE id = 1 LIMIT 1",
      want_rows: true
    }
  }]);
  const executed = results.find(item => item?.type === "ok" && item.response?.type === "execute");
  const serialized = hranaCellText(executed?.response?.result?.rows?.[0]?.[0]);
  if (!serialized) return null;
  const snapshot = JSON.parse(serialized);
  if (!snapshot || !snapshot.state || !Array.isArray(snapshot.state.cos)) return null;
  // Concurrent reads may complete out of order; retain the newest revision.
  if (!cachedPublicSnapshot || Number(snapshot.version || 0) >= Number(cachedPublicSnapshot.version || 0)) {
    cachedPublicSnapshot = snapshot;
    cachedPublicSnapshotAt = Date.now();
  }
  return cachedPublicSnapshot;
}
export async function publishKuroMarketPublicSnapshot(env) {
  const url = tursoHttpUrl(env?.TURSO_DATABASE_URL);
  const token = String(env?.TURSO_AUTH_TOKEN || "").trim();
  const db = await getKuroMarketDb(env);
  if (!url || !token || !db) return { skipped: true, reason: "turso_not_configured" };
  const snapshot = await buildKuroMarketPublicSnapshot(db);
  if (!snapshot) return { skipped: true, reason: "market_state_missing" };
  const serialized = JSON.stringify(snapshot);
  if (serialized.length > 5_000_000) throw new Error("Public market snapshot exceeded the size limit");
  await runTursoPipeline(url, token, [
    { type: "execute", stmt: { sql: "CREATE TABLE IF NOT EXISTS market_public_snapshot (id INTEGER PRIMARY KEY CHECK(id = 1), version INTEGER NOT NULL, updated_at TEXT NOT NULL, payload TEXT NOT NULL)", want_rows: false } },
    { type: "execute", stmt: {
      sql: "INSERT INTO market_public_snapshot (id, version, updated_at, payload) VALUES (1, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET version=excluded.version, updated_at=excluded.updated_at, payload=excluded.payload WHERE excluded.version > market_public_snapshot.version",
      args: [hranaInteger(snapshot.version), hranaText(snapshot.updatedAt || new Date().toISOString()), hranaText(serialized)],
      want_rows: false
    }}
  ]);
  // Keep this Worker isolate's read cache aligned with the snapshot just committed.
  // Never let an older or same-revision publication replace a newer cached book.
  if (!cachedPublicSnapshot || Number(snapshot.version) > Number(cachedPublicSnapshot.version || 0)) {
    cachedPublicSnapshot = snapshot;
    cachedPublicSnapshotAt = Date.now();
  }
  return { published: true, version: snapshot.version, bytes: serialized.length };
}
