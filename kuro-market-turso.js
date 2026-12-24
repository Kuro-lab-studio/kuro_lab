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
function hranaInteger(value) { return { type: "integer", value: String(Math.max(1, Math.trunc(Number(value) || 1)) ) }; }
async function runTursoPipeline(env, url, token, requests) {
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
const PUBLIC_SNAPSHOT_CACHE_MS = 5000;
const PUBLIC_SNAPSHOT_FORCE_MIN_INTERVAL_MS = 5000;
const PUBLIC_SNAPSHOT_STALE_MAX_MS = 5 * 60 * 1000;
let cachedPublicSnapshot = null;
let cachedPublicSnapshotAt = 0;
let cachedPublicSnapshotJson = null;
let cachedPublicSnapshotJsonAt = 0;

function hranaCellText(value) {
  if (typeof value === "string") return value;
  if (value && value.type === "text") return String(value.value || "");
  return "";
}

function snapshotTimestamp(snapshot) {
  const timestamp = Date.parse(String(snapshot?.updatedAt || ""));
  return Number.isFinite(timestamp) ? timestamp : null;
}

// Market state versions can restart at 1 after a database reset or restore.
// updatedAt is therefore the primary ordering key; version only breaks ties.
// This also prevents a delayed pre-reset publish from replacing a newer snapshot.
export function isKuroMarketSnapshotAtLeastAsFresh(candidate, current) {
  if (!candidate) return false;
  if (!current) return true;
  const candidateTime = snapshotTimestamp(candidate);
  const currentTime = snapshotTimestamp(current);
  if (candidateTime !== null && currentTime !== null && candidateTime !== currentTime) {
    return candidateTime > currentTime;
  }
  if (candidateTime !== null && currentTime === null) return true;
  if (candidateTime === null && currentTime !== null) return false;
  return Number(candidate.version || 0) >= Number(current.version || 0);
}

export function getKuroMarketPublicConfig(env) {
  const enabled = Boolean(
    String(env?.TURSO_DATABASE_URL || "").trim() &&
    String(env?.TURSO_AUTH_TOKEN || "").trim()
  );
  // Never return a database URL or token to browsers.
  return { ok: true, enabled, transport: "worker-cache" };
}

export async function readKuroMarketPublicSnapshotSerialized(env, options = {}) {
  const force = options?.force === true;
  const now = Date.now();
  const cacheAge = cachedPublicSnapshotJson
    ? Math.max(0, now - cachedPublicSnapshotJsonAt)
    : Infinity;

  if (cachedPublicSnapshotJson && (
    cacheAge < PUBLIC_SNAPSHOT_CACHE_MS ||
    (force && cacheAge < PUBLIC_SNAPSHOT_FORCE_MIN_INTERVAL_MS)
  )) {
    return cachedPublicSnapshotJson;
  }

  try {
    const url = tursoHttpUrl(env?.TURSO_DATABASE_URL);
    const token = String(env?.TURSO_AUTH_TOKEN || "").trim();
    if (!url || !token) throw new Error("Turso private connection is unavailable");
    const results = await runTursoPipeline(env, url, token, [{
      type: "execute",
      stmt: {
        sql: "SELECT payload FROM market_public_snapshot WHERE id = 1 LIMIT 1",
        want_rows: true
      }
    }]);
    const executed = results.find(item => item?.type === "ok" && item.response?.type === "execute");
    const serialized = hranaCellText(executed?.response?.result?.rows?.[0]?.[0]);
    if (!serialized || serialized.length > 5_000_000 ||
        serialized[0] !== "{" || serialized[serialized.length - 1] !== "}") {
      if (cachedPublicSnapshotJson && cacheAge <= PUBLIC_SNAPSHOT_STALE_MAX_MS) {
        return cachedPublicSnapshotJson;
      }
      return null;
    }

    // Return the persisted JSON verbatim. The Worker HTTP route can wrap it
    // without parsing and re-stringifying the potentially multi-megabyte chart
    // payload on every browser request.
    cachedPublicSnapshotJson = serialized;
    cachedPublicSnapshotJsonAt = Date.now();
    return cachedPublicSnapshotJson;
  } catch (error) {
    if (cachedPublicSnapshotJson && cacheAge <= PUBLIC_SNAPSHOT_STALE_MAX_MS) {
      console.warn("KURO MARKET serving cached serialized snapshot after Turso read failure",
        String(error?.message || error).slice(0, 160));
      return cachedPublicSnapshotJson;
    }
    throw error;
  }
}

export async function readKuroMarketPublicSnapshot(env, options = {}) {
  const serialized = await readKuroMarketPublicSnapshotSerialized(env, options);
  if (!serialized) return null;
  const now = Date.now();
  const objectAge = cachedPublicSnapshot ? Math.max(0, now - cachedPublicSnapshotAt) : Infinity;
  try {
    const snapshot = JSON.parse(serialized);
    if (!snapshot || !snapshot.state || !Array.isArray(snapshot.state.cos)) {
      if (cachedPublicSnapshot && objectAge <= PUBLIC_SNAPSHOT_STALE_MAX_MS) return cachedPublicSnapshot;
      return null;
    }
    // Concurrent reads may complete out of order; retain the newest publication,
    // even when the canonical market version has restarted after a restore.
    if (isKuroMarketSnapshotAtLeastAsFresh(snapshot, cachedPublicSnapshot)) {
      cachedPublicSnapshot = snapshot;
    }
    cachedPublicSnapshotAt = now;
    return cachedPublicSnapshot;
  } catch (error) {
    if (cachedPublicSnapshot && objectAge <= PUBLIC_SNAPSHOT_STALE_MAX_MS) {
      console.warn("KURO MARKET serving cached object snapshot after parse failure",
        String(error?.message || error).slice(0, 160));
      return cachedPublicSnapshot;
    }
    throw error;
  }
}

export async function publishKuroMarketPublicSnapshot(env) {
  const url = tursoHttpUrl(env?.TURSO_DATABASE_URL);
  const token = String(env?.TURSO_AUTH_TOKEN || "").trim();
  const db = await getKuroMarketDb(env);
  if (!url || !token || !db) return { skipped: true, reason: "turso_not_configured" };
  const snapshot = await buildKuroMarketPublicSnapshot(db);
  if (!snapshot) return { skipped: true, reason: "market_state_missing" };
  // Use the canonical market state's update time. It stays monotonic through
  // normal writes and is newer than a retained snapshot after a DB reset.
  snapshot.updatedAt = String(snapshot.updatedAt || new Date().toISOString());
  const serialized = JSON.stringify(snapshot);
  if (serialized.length > 5_000_000) throw new Error("Public market snapshot exceeded the size limit");
  await runTursoPipeline(env, url, token, [
    { type: "execute", stmt: { sql: "CREATE TABLE IF NOT EXISTS market_public_snapshot (id INTEGER PRIMARY KEY CHECK(id = 1), version INTEGER NOT NULL, updated_at TEXT NOT NULL, payload TEXT NOT NULL)", want_rows: false } },
    { type: "execute", stmt: {
      sql: "INSERT INTO market_public_snapshot (id, version, updated_at, payload) VALUES (1, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET version=excluded.version, updated_at=excluded.updated_at, payload=excluded.payload WHERE excluded.updated_at > market_public_snapshot.updated_at OR (excluded.updated_at = market_public_snapshot.updated_at AND excluded.version >= market_public_snapshot.version)",
      args: [hranaInteger(snapshot.version), hranaText(snapshot.updatedAt), hranaText(serialized)],
      want_rows: false
    }}
  ]);
  // Keep this Worker isolate's read cache aligned with the snapshot just committed.
  // A reset may legitimately publish a lower version with a newer update time.
  if (isKuroMarketSnapshotAtLeastAsFresh(snapshot, cachedPublicSnapshot)) {
    cachedPublicSnapshot = snapshot;
    cachedPublicSnapshotAt = Date.now();
    cachedPublicSnapshotJson = serialized;
    cachedPublicSnapshotJsonAt = cachedPublicSnapshotAt;
  }
  return { published: true, version: snapshot.version, bytes: serialized.length };
}
