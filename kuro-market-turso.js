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
export function getKuroMarketPublicConfig(env) {
  const url = String(env?.TURSO_DATABASE_URL || "").trim();
  const token = String(env?.TURSO_PUBLIC_READONLY_TOKEN || "").trim();
  if (!url || !token) return { ok: true, enabled: false };
  return { ok: true, enabled: true, url: url.replace(/^libsql:/i, "https:"), token };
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
      sql: "INSERT INTO market_public_snapshot (id, version, updated_at, payload) VALUES (1, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET version=excluded.version, updated_at=excluded.updated_at, payload=excluded.payload WHERE excluded.version >= market_public_snapshot.version",
      args: [hranaInteger(snapshot.version), hranaText(snapshot.updatedAt || new Date().toISOString()), hranaText(serialized)],
      want_rows: false
    }}
  ]);
  return { published: true, version: snapshot.version, bytes: serialized.length };
}
