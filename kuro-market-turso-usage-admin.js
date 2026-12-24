import { verifyKuroMarketAdmin } from "./kuro-market-admin-auth.js";

const CACHE_TTL_MS = 60_000;
const CACHE_MAX = 12;
const usageCache = new Map();

function json(value, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "private, no-store",
      ...extraHeaders
    }
  });
}

function positiveInteger(value, fallback, maximum) {
  const number = Math.trunc(Number(value));
  return Number.isFinite(number) && number > 0 ? Math.min(number, maximum) : fallback;
}

function normalizeUsage(payload) {
  const database = payload?.database || {};
  const total = database.total || {};
  const numeric = value => Number.isFinite(Number(value)) ? Number(value) : 0;
  return {
    rows_read: numeric(total.rows_read),
    rows_written: numeric(total.rows_written),
    storage_bytes: numeric(total.storage_bytes),
    bytes_synced: numeric(total.bytes_synced)
  };
}

function normalizeInstances(payload) {
  const instances = Array.isArray(payload?.database?.instances) ? payload.database.instances : [];
  return instances.slice(0, 20).map(item => ({
    uuid: String(item?.uuid || ""),
    rows_read: Number(item?.usage?.rows_read) || 0,
    rows_written: Number(item?.usage?.rows_written) || 0,
    storage_bytes: Number(item?.usage?.storage_bytes) || 0,
    bytes_synced: Number(item?.usage?.bytes_synced) || 0
  }));
}

function normalizeTopQueries(payload) {
  const queries = Array.isArray(payload?.top_queries) ? payload.top_queries : [];
  return queries.slice(0, 20).map(item => ({
    query: String(item?.query || "").replace(/\s+/g, " ").slice(0, 260),
    rows_read: Number(item?.rows_read) || 0,
    rows_written: Number(item?.rows_written) || 0
  }));
}

async function tursoPlatformGet(url, token) {
  const response = await fetch(url, {
    method: "GET",
    headers: {
      Authorization: "Bearer " + token,
      Accept: "application/json"
    },
    signal: AbortSignal.timeout(10000)
  });
  const payload = await response.json().catch(() => null);
  return { response, payload };
}

export async function handleKuroMarketTursoUsageAdmin(request, env) {
  if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);

  const auth = await verifyKuroMarketAdmin(request);
  if (!auth.ok) return json({ error: auth.error || "forbidden" }, auth.status || 403);

  const token = String(env?.TURSO_PLATFORM_API_TOKEN || "").trim();
  const organization = String(env?.TURSO_ORG_SLUG || "").trim();
  const databaseName = String(env?.TURSO_DATABASE_NAME || "").trim();
  const missing = [];
  if (!token) missing.push("TURSO_PLATFORM_API_TOKEN");
  if (!organization) missing.push("TURSO_ORG_SLUG");
  if (!databaseName) missing.push("TURSO_DATABASE_NAME");
  if (missing.length) {
    return json({
      ok: false,
      error: "turso_platform_api_not_configured",
      message: "Turso公式APIの接続設定が不足しています。",
      missing
    }, 503);
  }

  const url = new URL(request.url);
  const days = positiveInteger(url.searchParams.get("days"), 30, 30);
  const now = new Date();
  const from = new Date(now.getTime() - days * 86400000).toISOString();
  const to = now.toISOString();
  const cacheKey = organization + ":" + databaseName + ":" + days;
  const cached = usageCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return json({ ...cached.value, cached: true });
  }

  const base = "https://api.turso.tech/v1/organizations/" +
    encodeURIComponent(organization) + "/databases/" + encodeURIComponent(databaseName);
  try {
    const usageResult = await tursoPlatformGet(
      base + "/usage?" + new URLSearchParams({ from, to }).toString(),
      token
    );

    if (!usageResult.response.ok) {
      const status = usageResult.response.status;
      if (status === 401 || status === 403) {
        return json({
          ok: false,
          error: "turso_platform_api_auth_failed",
          message: "Turso Platform APIトークンが無効か、このデータベースへの閲覧権限がありません。"
        }, 502);
      }
      if (status === 404) {
        return json({
          ok: false,
          error: "turso_database_not_found",
          message: "Tursoの組織名またはデータベース名を確認してください。"
        }, 502);
      }
      return json({
        ok: false,
        error: "turso_usage_api_failed",
        message: "Turso公式Usage APIから使用量を取得できませんでした。"
      }, 502);
    }

    let statsResult = null;
    try {
      statsResult = await tursoPlatformGet(base + "/stats", token);
    } catch (_) {
      statsResult = null;
    }
    const statsOk = Boolean(statsResult?.response?.ok);
    const result = {
      ok: true,
      source: "turso_platform_api",
      generated_at: new Date().toISOString(),
      period: { days, from, to },
      database: databaseName,
      totals: normalizeUsage(usageResult.payload),
      instances: normalizeInstances(usageResult.payload),
      top_queries: statsOk ? normalizeTopQueries(statsResult.payload) : [],
      stats_available: statsOk,
      stats_message: statsOk ? null : "SQL別統計は現在取得できません。総使用量は表示できます。"
    };
    usageCache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, value: result });
    while (usageCache.size > CACHE_MAX) {
      const first = usageCache.keys().next().value;
      if (!first) break;
      usageCache.delete(first);
    }
    return json(result);
  } catch (error) {
    console.error("[KURO MARKET] Turso Platform API usage failed", String(error?.message || error).slice(0, 160));
    return json({
      ok: false,
      error: "turso_usage_api_unavailable",
      message: "Turso公式APIへ接続できませんでした。時間をおいて再度お試しください。"
    }, 502);
  }
}
