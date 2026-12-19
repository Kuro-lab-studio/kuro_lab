import { getKuroMarketDb } from "./kuro-market-turso-db.js";

const STATUS_DB_TABLES = [
  `CREATE TABLE IF NOT EXISTS kuro_status_component_state (
    component_id TEXT PRIMARY KEY,
    status TEXT NOT NULL,
    consecutive_failures INTEGER NOT NULL DEFAULT 0,
    consecutive_successes INTEGER NOT NULL DEFAULT 0,
    last_checked_at TEXT,
    last_success_at TEXT,
    last_failure_at TEXT,
    last_latency_ms INTEGER,
    last_error TEXT,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS kuro_status_check_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    component_id TEXT NOT NULL,
    status TEXT NOT NULL,
    checked_at TEXT NOT NULL,
    latency_ms INTEGER,
    detail TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_kuro_status_history_component_time
    ON kuro_status_check_history(component_id, checked_at)`,
  `CREATE TABLE IF NOT EXISTS kuro_status_incidents (
    id TEXT PRIMARY KEY,
    component_id TEXT,
    service_name TEXT NOT NULL,
    title TEXT NOT NULL,
    message TEXT NOT NULL,
    severity TEXT NOT NULL,
    status TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'manual',
    started_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    resolved_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_kuro_status_incidents_status_time
    ON kuro_status_incidents(status, started_at)`,
  `CREATE TABLE IF NOT EXISTS kuro_status_admin_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    incident_id TEXT,
    action TEXT NOT NULL,
    actor_user_id TEXT NOT NULL,
    actor_role TEXT NOT NULL,
    details TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_kuro_status_admin_audit_created
    ON kuro_status_admin_audit(created_at)`,
  `CREATE TABLE IF NOT EXISTS kuro_status_monitor_meta (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    last_started_at TEXT,
    last_completed_at TEXT,
    last_error TEXT
  )`
];

export const KURO_STATUS_COMPONENTS = [
  { id: "portal", name: "KUROLAB 公式サイト", group: "サービス", kind: "http", url: "https://kurolab.cc.cd/", description: "公式サイトの応答確認" },
  { id: "sns", name: "KURO SNS", group: "サービス", kind: "http", url: "https://kurosns.cc.cd/", description: "SNSサイトの応答確認" },
  { id: "games", name: "KURO GAMES", group: "サービス", kind: "http", url: "https://kurogame.cc.cd/", description: "ゲームサイトの応答確認" },
  { id: "market", name: "KURO MARKET", group: "サービス", kind: "http", url: "https://kurolab.cc.cd/market/", description: "マーケット画面の応答確認" },
  { id: "chat", name: "KURO Chat", group: "サービス", kind: "http", url: "https://kurolab.cc.cd/chat/", description: "チャット画面の応答確認" },
  { id: "app-db", name: "共通アプリデータベース", group: "データベース", kind: "d1", binding: "KURO_APP_DB", description: "共通アカウント・アプリデータ用D1" },
  { id: "admin-db", name: "管理データベース", group: "データベース", kind: "d1", binding: "KURO_ADMIN_DB", description: "管理・認証データ用D1" },
  { id: "store-db", name: "ストアデータベース", group: "データベース", kind: "d1", binding: "KURO_STORE_DB", description: "ストアデータ用D1" },
  { id: "market-db", name: "マーケット稼働データベース", group: "データベース", kind: "market-db", description: "現在有効なマーケットデータ保存先（D1 / Turso）" },
  { id: "cloudflare-provider", name: "Cloudflare 共通基盤", group: "外部インフラ", kind: "statuspage", url: "https://www.cloudflarestatus.com/api/v2/status.json", description: "Cloudflare全体の公開ステータス。個別アカウントの内部メトリクスではありません。" },
  { id: "supabase-provider", name: "Supabase 共通基盤", group: "外部インフラ", kind: "statuspage", url: "https://status.supabase.com/api/v2/status.json", description: "Supabase全体の公開ステータス。個別プロジェクトのDB計測ではありません。" },
  { id: "cloudinary-provider", name: "Cloudinary 共通基盤", group: "外部インフラ", kind: "statuspage", url: "https://status.cloudinary.com/api/v2/status.json", description: "Cloudinary全体の公開ステータス。個別アカウントの配信計測ではありません。" }
];

 // 公開ステータスに掲載するのは利用者が直接使うサービスだけ。
 // DB・外部プロバイダー・内部処理・通信経路は管理側の監視にのみ残す。
export const KURO_STATUS_PUBLIC_COMPONENT_IDS = Object.freeze([
  "portal", "sns", "games", "market", "chat",
  "cloudflare-provider", "supabase-provider", "cloudinary-provider"
]);
const KURO_STATUS_PUBLIC_COMPONENT_ID_SET = new Set(KURO_STATUS_PUBLIC_COMPONENT_IDS);

// 外部サービス名や内部構成を公開せず、利用者が影響を理解できる機能名に置き換える。
export const KURO_STATUS_PUBLIC_COMPONENT_ALIASES = Object.freeze({
  portal: { id: "portal", name: "KUROLAB公式サイト", group: "サービス", description: "KUROLAB公式サイトへのアクセス状況です。" },
  sns: { id: "sns", name: "KURO SNS", group: "サービス", description: "SNSの閲覧・投稿などの利用状況です。" },
  games: { id: "games", name: "KURO GAMES", group: "サービス", description: "ゲームへのアクセス状況です。" },
  market: { id: "market", name: "KURO MARKET", group: "サービス", description: "マーケットの閲覧・取引画面の利用状況です。" },
  chat: { id: "chat", name: "KURO Chat", group: "サービス", description: "チャット機能の利用状況です。" },
  "cloudflare-provider": {
    id: "site-access",
    name: "サイトへのアクセス",
    group: "機能",
    description: "各サービスへアクセスする機能に関する参考情報です。",
    metrics_mode: "reference"
  },
  "supabase-provider": {
    id: "account",
    name: "ログイン・アカウント",
    group: "機能",
    description: "ログインやアカウントの利用に関連する参考情報です。",
    metrics_mode: "reference"
  },
  "cloudinary-provider": {
    id: "media",
    name: "画像・動画の表示",
    group: "機能",
    description: "画像・動画のアップロードや表示に関連する参考情報です。",
    metrics_mode: "reference"
  }
});
const KURO_STATUS_PUBLIC_ID_BY_INTERNAL_ID = new Map(
  Object.entries(KURO_STATUS_PUBLIC_COMPONENT_ALIASES).map(([internalId, alias]) => [internalId, alias.id])
);
const KURO_STATUS_PUBLIC_ALIAS_BY_ID = new Map(
  Object.entries(KURO_STATUS_PUBLIC_COMPONENT_ALIASES).map(([internalId, alias]) => [internalId, alias])
);

export function isKuroStatusComponentPublic(componentId) {
  return KURO_STATUS_PUBLIC_COMPONENT_ID_SET.has(String(componentId || ""));
}

function sanitizePublicIncidentText(value) {
  return String(value ?? "")
    .replace(/Cloudflare\s+Workers/gi, "サイトへのアクセス機能")
    .replace(/Cloudflare(?:\s*共通基盤)?/gi, "サイトへのアクセス機能")
    .replace(/Supabase(?:\s*共通基盤)?/gi, "ログイン・アカウント機能")
    .replace(/Cloudinary(?:\s*共通基盤)?/gi, "画像・動画機能")
    .replace(/\b(?:Turso|D1|Workers?|WebSocket)\b/gi, "関連機能");
}

export function filterPublicKuroStatusIncidents(rows) {
  return (Array.isArray(rows) ? rows : []).filter(row =>
    row && (row.component_id == null || row.component_id === "" ||
      isKuroStatusComponentPublic(row.component_id))
  ).map(row => {
    const alias = row.component_id ? KURO_STATUS_PUBLIC_ALIAS_BY_ID.get(row.component_id) : null;
    const isReference = Boolean(alias?.metrics_mode === "reference");
    const title = isReference && row.source === "auto"
      ? alias.name + "に関する障害を検知しました"
      : sanitizePublicIncidentText(row.title);
    const message = isReference && row.source === "auto"
      ? alias.description + " 現在、状況を確認しています。"
      : sanitizePublicIncidentText(row.message);
    return {
      ...row,
      component_id: alias?.id || null,
      service_name: alias?.name || sanitizePublicIncidentText(row.service_name || "KUROLAB 全体"),
      title,
      message
    };
  });
}

export function filterPublicKuroStatusHistory(rows) {
  return (Array.isArray(rows) ? rows : []).filter(row =>
    row && isKuroStatusComponentPublic(row.component_id)
  ).map(row => ({
    ...row,
    component_id: KURO_STATUS_PUBLIC_ID_BY_INTERNAL_ID.get(row.component_id)
  }));
}

const COMPONENT_BY_ID = new Map(KURO_STATUS_COMPONENTS.map(component => [component.id, component]));
const jsonHeaders = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };
let schemaReady = false;

function responseJson(value, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: jsonHeaders });
}

async function ensureStatusSchema(db) {
  if (!db?.prepare) throw new Error("KURO_BACKEND_DB is unavailable");
  if (schemaReady) return;
  for (const sql of STATUS_DB_TABLES) await db.prepare(sql).run();
  schemaReady = true;
}

function rowsOf(result) {
  return Array.isArray(result?.results) ? result.results : [];
}

async function probeHttp(url) {
  const started = Date.now();
  let response;
  try {
    response = await fetch(url, {
      method: "HEAD",
      redirect: "follow",
      headers: { "Cache-Control": "no-cache", "User-Agent": "KUROLAB-StatusMonitor/1.0" },
      signal: AbortSignal.timeout(7000)
    });
    if (response.status === 405 || response.status === 501) {
      response = await fetch(url, {
        method: "GET",
        redirect: "follow",
        headers: { "Cache-Control": "no-cache", "User-Agent": "KUROLAB-StatusMonitor/1.0" },
        signal: AbortSignal.timeout(7000)
      });
      try { await response.body?.cancel(); } catch (_) {}
    }
    const latencyMs = Date.now() - started;
    if (response.status >= 200 && response.status < 400) {
      return { status: "operational", latencyMs, detail: "HTTP " + response.status };
    }
    return { status: "failed", latencyMs, detail: "HTTP " + response.status };
  } catch (error) {
    return {
      status: "failed",
      latencyMs: Date.now() - started,
      detail: String(error?.name || "NetworkError").slice(0, 80)
    };
  }
}

async function probeStatusPage(url) {
  const started = Date.now();
  try {
    const response = await fetch(url, {
      method: "GET",
      headers: { "Accept": "application/json", "Cache-Control": "no-cache" },
      signal: AbortSignal.timeout(7000)
    });
    if (!response.ok) {
      return { status: "failed", latencyMs: Date.now() - started, detail: "HTTP " + response.status };
    }
    const payload = await response.json();
    const indicator = String(payload?.status?.indicator || "").toLowerCase();
    if (!indicator) return { status: "failed", latencyMs: Date.now() - started, detail: "Status API response is invalid" };
    if (indicator === "none") return { status: "operational", latencyMs: Date.now() - started, detail: "Provider status: none" };
    if (["minor", "maintenance"].includes(indicator)) {
      return { status: "degraded", latencyMs: Date.now() - started, detail: "Provider status: " + indicator };
    }
    return { status: "failed", latencyMs: Date.now() - started, detail: "Provider status: " + indicator };
  } catch (error) {
    return { status: "failed", latencyMs: Date.now() - started, detail: String(error?.name || "StatusApiError").slice(0, 80) };
  }
}

async function probeD1(binding) {
  if (!binding?.prepare) return { status: "unconfigured", latencyMs: null, detail: "D1 binding is not configured" };
  const started = Date.now();
  try {
    await binding.prepare("SELECT 1 AS ok").first();
    return { status: "operational", latencyMs: Date.now() - started, detail: "SELECT 1 succeeded" };
  } catch (error) {
    return { status: "failed", latencyMs: Date.now() - started, detail: String(error?.name || "DatabaseError").slice(0, 80) };
  }
}

async function probeMarketDb(env) {
  const started = Date.now();
  try {
    const db = await getKuroMarketDb(env);
    if (!db?.prepare) return { status: "unconfigured", latencyMs: null, detail: "Active market database is not configured" };
    await db.prepare("SELECT 1 AS ok").first();
    const source = db?.env?.TURSO_DATABASE_URL ? "Turso" : "D1";
    return { status: "operational", latencyMs: Date.now() - started, detail: source + " SELECT 1 succeeded" };
  } catch (error) {
    return { status: "failed", latencyMs: Date.now() - started, detail: String(error?.name || "DatabaseError").slice(0, 80) };
  }
}

async function runProbe(component, env) {
  if (component.kind === "http") return probeHttp(component.url);
  if (component.kind === "statuspage") return probeStatusPage(component.url);
  if (component.kind === "d1") return probeD1(env?.[component.binding]);
  if (component.kind === "market-db") return probeMarketDb(env);
  return { status: "unconfigured", latencyMs: null, detail: "Unknown monitor type" };
}

export function deriveKuroStatus(previous, result) {
  const prior = previous || {};
  if (result.status === "unconfigured") {
    return { status: "unconfigured", failures: 0, successes: 0 };
  }
  const priorFailures = Math.max(0, Number(prior.consecutive_failures) || 0);
  const priorSuccesses = Math.max(0, Number(prior.consecutive_successes) || 0);
  const priorStatus = String(prior.status || "unknown");
  if (result.status === "operational") {
    const successes = priorSuccesses + 1;
    return {
      status: priorStatus === "outage" && successes < 2 ? "outage" : "operational",
      failures: 0,
      successes
    };
  }
  if (result.status === "degraded") {
    return { status: priorStatus === "outage" ? "outage" : "degraded", failures: 0, successes: priorSuccesses + 1 };
  }
  const failures = priorFailures + 1;
  return { status: failures >= 3 || priorStatus === "outage" ? "outage" : "degraded", failures, successes: 0 };
}

export function summarizeKuroStatus(states, lastCompletedAt, now = Date.now()) {
  const lastCompletedMs = Date.parse(lastCompletedAt || "");
  const fresh = Number.isFinite(lastCompletedMs) && now - lastCompletedMs <= 3 * 60 * 1000;
  const statuses = (states || []).map(row => row.status).filter(status => status !== "unconfigured");
  let status = "unknown";
  if (fresh && statuses.length) {
    if (statuses.includes("outage")) status = "outage";
    else if (statuses.includes("degraded")) status = "degraded";
    else if (statuses.every(value => value === "operational")) status = "operational";
  }
  return { status, fresh, last_completed_at: lastCompletedAt || null };
}

export async function runKuroStatusMonitor(env, scheduledTime = Date.now()) {
  const db = env?.KURO_BACKEND_DB;
  if (!db?.prepare) return { skipped: true, reason: "KURO_BACKEND_DB is unavailable" };
  await ensureStatusSchema(db);
  const startedAt = new Date(Number(scheduledTime) || Date.now()).toISOString();
  await db.prepare(
    "INSERT INTO kuro_status_monitor_meta (id,last_started_at,last_completed_at,last_error) VALUES (1,?,NULL,NULL) " +
    "ON CONFLICT(id) DO UPDATE SET last_started_at=excluded.last_started_at,last_error=NULL"
  ).bind(startedAt).run();

  const stateResult = await db.prepare(
    "SELECT component_id,status,consecutive_failures,consecutive_successes,last_success_at,last_failure_at FROM kuro_status_component_state"
  ).all();
  const previousStates = new Map(rowsOf(stateResult).map(row => [row.component_id, row]));
  const probes = await Promise.all(KURO_STATUS_COMPONENTS.map(async component => ({
    component,
    result: await runProbe(component, env)
  })));

  for (const { component, result } of probes) {
    const prior = previousStates.get(component.id) || null;
    const derived = deriveKuroStatus(prior, result);
    const status = derived.status;
    const checkedAt = new Date(Number(scheduledTime) || Date.now()).toISOString();
    const lastSuccessAt = result.status === "operational" ? checkedAt : prior?.last_success_at || null;
    const lastFailureAt = result.status === "failed" ? checkedAt : prior?.last_failure_at || null;
    const errorText = result.status === "failed" ? String(result.detail || "Probe failed").slice(0, 220) : null;

    await db.prepare(
      `INSERT INTO kuro_status_component_state
       (component_id,status,consecutive_failures,consecutive_successes,last_checked_at,last_success_at,last_failure_at,last_latency_ms,last_error,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(component_id) DO UPDATE SET
         status=excluded.status,
         consecutive_failures=excluded.consecutive_failures,
         consecutive_successes=excluded.consecutive_successes,
         last_checked_at=excluded.last_checked_at,
         last_success_at=excluded.last_success_at,
         last_failure_at=excluded.last_failure_at,
         last_latency_ms=excluded.last_latency_ms,
         last_error=excluded.last_error,
         updated_at=excluded.updated_at`
    ).bind(
      component.id, status, derived.failures, derived.successes, checkedAt,
      lastSuccessAt, lastFailureAt, result.latencyMs, errorText, checkedAt
    ).run();

    await db.prepare(
      "INSERT INTO kuro_status_check_history (component_id,status,checked_at,latency_ms,detail) VALUES (?,?,?,?,?)"
    ).bind(component.id, status, checkedAt, result.latencyMs, String(result.detail || "").slice(0, 180)).run();

    if (status === "outage" && prior?.status !== "outage") {
      await db.prepare(
        `INSERT INTO kuro_status_incidents
         (id,component_id,service_name,title,message,severity,status,source,started_at,updated_at,resolved_at)
         VALUES (?,?,?,?,?,'critical','investigating','auto',?,?,NULL)`
      ).bind(
        crypto.randomUUID(), component.id, component.name,
        component.name + " で障害を検知しました",
        "監視チェックで3回連続の失敗を確認しました。現在、接続状態を継続確認しています。",
        checkedAt, checkedAt
      ).run();
    } else if (status === "operational" && prior?.status === "outage") {
      await db.prepare(
        "UPDATE kuro_status_incidents SET status='resolved',message=message || char(10) || '監視チェックで復旧を確認しました。',updated_at=?,resolved_at=? WHERE component_id=? AND source='auto' AND status<>'resolved'"
      ).bind(checkedAt, checkedAt, component.id).run();
    }
  }

  const completedAt = new Date().toISOString();
  await db.prepare(
    "UPDATE kuro_status_monitor_meta SET last_completed_at=?,last_error=NULL WHERE id=1"
  ).bind(completedAt).run();

  const completedDate = new Date(Number(scheduledTime) || Date.now());
  if (completedDate.getUTCHours() === 4 && completedDate.getUTCMinutes() === 15) {
    const cutoff = new Date(completedDate.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();
    await db.prepare("DELETE FROM kuro_status_check_history WHERE checked_at < ?").bind(cutoff).run();
  }
  return { checked: probes.length, completed_at: completedAt };
}

async function readSummary(db, { publicOnly = false } = {}) {
  const [stateResult, metaResult, uptimeResult] = await Promise.all([
    db.prepare("SELECT * FROM kuro_status_component_state ORDER BY component_id").all(),
    db.prepare("SELECT last_started_at,last_completed_at,last_error FROM kuro_status_monitor_meta WHERE id=1").first(),
    db.prepare(
      `SELECT component_id,
        COUNT(*) AS total_checks,
        SUM(CASE WHEN status IN ('operational','degraded') THEN 1 ELSE 0 END) AS available_checks,
        AVG(latency_ms) AS average_latency_ms
       FROM kuro_status_check_history
       WHERE checked_at >= ?
       GROUP BY component_id`
    ).bind(new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()).all()
  ]);
  const states = new Map(rowsOf(stateResult).map(row => [row.component_id, row]));
  const uptime = new Map(rowsOf(uptimeResult).map(row => [row.component_id, row]));
  const meta = metaResult || {};
  const catalog = publicOnly
    ? KURO_STATUS_COMPONENTS.filter(component => isKuroStatusComponentPublic(component.id))
    : KURO_STATUS_COMPONENTS;

  const components = catalog.map(component => {
    const state = states.get(component.id) || {};
    const stats = uptime.get(component.id) || {};
    const total = Number(stats.total_checks) || 0;
    const available = Number(stats.available_checks) || 0;
    const publicPresentation = publicOnly
      ? KURO_STATUS_PUBLIC_COMPONENT_ALIASES[component.id]
      : component;
    const referenceOnly = publicOnly && publicPresentation?.metrics_mode === "reference";
    const item = {
      ...publicPresentation,
      status: state.status || "unknown",
      last_checked_at: state.last_checked_at || null,
      last_success_at: state.last_success_at || null,
      last_latency_ms: referenceOnly || state.last_latency_ms == null ? null : Number(state.last_latency_ms),
      uptime_24h: referenceOnly || !total ? null : Math.round((available / total) * 10000) / 100,
      average_latency_ms: referenceOnly || stats.average_latency_ms == null ? null : Math.round(Number(stats.average_latency_ms))
    };
    // 内部の詳細エラーや監視設定値は公開レスポンスに含めない。
    if (!publicOnly) item.last_error = state.last_error || null;
    return item;
  });

  // 公開ページの全体状態は、公開対象サービスだけを使って算出する。
  const overall = summarizeKuroStatus(
    components.map(component => ({ status: component.status })),
    meta.last_completed_at
  );
  const monitoring = {
    ...overall,
    last_started_at: meta.last_started_at || null
  };
  if (!publicOnly) monitoring.last_error = meta.last_error || null;
  return { overall, monitoring, components };
}

async function readIncidents(db, { publicOnly = false } = {}) {
  const result = await db.prepare(
    "SELECT id,component_id,service_name,title,message,severity,status,source,started_at,updated_at,resolved_at FROM kuro_status_incidents ORDER BY started_at DESC LIMIT 50"
  ).all();
  const incidents = rowsOf(result);
  return publicOnly ? filterPublicKuroStatusIncidents(incidents) : incidents;
}

export async function verifyKuroStatusAdmin(request) {
  const authorization = request.headers.get("authorization") || "";
  if (!/^Bearer\s+\S{1,8192}$/i.test(authorization)) return null;
  const headers = new Headers({
    "Authorization": authorization,
    "Accept": "application/json",
    "Origin": "https://kurolab.cc.cd",
    "Cache-Control": "no-store"
  });
  const clientIp = request.headers.get("CF-Connecting-IP") || "";
  const userAgent = request.headers.get("User-Agent") || "";
  const platform = request.headers.get("Sec-CH-UA-Platform") || "";
  const language = request.headers.get("Accept-Language") || "";
  if (clientIp) {
    headers.set("CF-Connecting-IP", clientIp);
    headers.set("X-Real-IP", clientIp);
  }
  if (userAgent) headers.set("User-Agent", userAgent);
  if (platform) headers.set("Sec-CH-UA-Platform", platform);
  if (language) headers.set("Accept-Language", language);

  try {
    const response = await fetch("https://api.kurogame.cc.cd/api/kuro-d1/admin-check", {
      method: "GET",
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(10000)
    });
    const result = await response.json().catch(() => null);
    const role = String(result?.role || "").trim().toLowerCase();
    const allowedRoles = new Set(["support", "moderator", "admin", "owner"]);
    if (!response.ok || result?.isAdmin !== true ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(result?.userId || "")) ||
        !allowedRoles.has(role)) return null;
    return { userId: String(result.userId), role };
  } catch (error) {
    console.warn("[KUROLAB STATUS] KUROADMIN authorization check failed", String(error?.message || error).slice(0, 140));
    return null;
  }
}

async function parseJson(request) {
  const length = Number(request.headers.get("content-length") || 0);
  if (length > 10000) return null;
  try { return await request.json(); } catch (_) { return null; }
}

async function readAdminAudit(db) {
  const result = await db.prepare(
    "SELECT id,incident_id,action,actor_user_id,actor_role,details,created_at FROM kuro_status_admin_audit ORDER BY created_at DESC LIMIT 100"
  ).all();
  return rowsOf(result);
}

async function handleAdminRequest(request, env, db, url) {
  const admin = await verifyKuroStatusAdmin(request);
  if (!admin) return responseJson({ error: "KUROADMINの管理者権限が必要です。再ログインして権限を確認してください。" }, 403);

  if (url.pathname === "/api/status/admin/summary" && request.method === "GET") {
    return responseJson(await readSummary(db));
  }

  if (url.pathname === "/api/status/admin/incidents" && request.method === "GET") {
    return responseJson({ incidents: await readIncidents(db) });
  }

  if (url.pathname === "/api/status/admin/audit" && request.method === "GET") {
    return responseJson({ items: await readAdminAudit(db) });
  }

  if (url.pathname === "/api/status/admin/incidents" && request.method === "POST") {
    const body = await parseJson(request);
    const componentId = body?.component_id ? String(body.component_id) : null;
    const component = componentId ? COMPONENT_BY_ID.get(componentId) : null;
    if (componentId && !component) return responseJson({ error: "対象サービスが正しくありません。" }, 400);
    const title = String(body?.title || "").trim().slice(0, 120);
    const message = String(body?.message || "").trim().slice(0, 2000);
    const severity = String(body?.severity || "warning");
    const status = String(body?.status || "investigating");
    if (!title || !message) return responseJson({ error: "タイトルと詳細を入力してください。" }, 400);
    if (!["info", "warning", "critical", "maintenance"].includes(severity)) return responseJson({ error: "重要度が正しくありません。" }, 400);
    if (!["investigating", "monitoring"].includes(status)) return responseJson({ error: "進捗状態が正しくありません。" }, 400);
    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    const serviceName = component?.name || "KUROLAB 全体";
    await db.prepare(
      "INSERT INTO kuro_status_incidents (id,component_id,service_name,title,message,severity,status,source,started_at,updated_at,resolved_at) VALUES (?,?,?,?,?,?,?,?,?,?,NULL)"
    ).bind(id, componentId, serviceName, title, message, severity, status, "manual", now, now).run();
    const details = JSON.stringify({ service_name: serviceName, title, severity, status });
    await db.prepare(
      "INSERT INTO kuro_status_admin_audit (incident_id,action,actor_user_id,actor_role,details,created_at) VALUES (?,?,?,?,?,?)"
    ).bind(id, "created", admin.userId, admin.role, details, now).run();
    return responseJson({ ok: true, id });
  }

  const match = url.pathname.match(/^\/api\/status\/admin\/incidents\/([a-f0-9-]{36})$/i);
  if (match && request.method === "PATCH") {
    const body = await parseJson(request);
    const existing = await db.prepare(
      "SELECT id,component_id,service_name,title,message,severity,status FROM kuro_status_incidents WHERE id=?"
    ).bind(match[1]).first();
    if (!existing) return responseJson({ error: "障害情報が見つかりません。" }, 404);

    const componentId = body?.component_id === undefined
      ? (existing.component_id || null)
      : (body.component_id ? String(body.component_id) : null);
    const component = componentId ? COMPONENT_BY_ID.get(componentId) : null;
    if (componentId && !component) return responseJson({ error: "対象サービスが正しくありません。" }, 400);
    const serviceName = component ? component.name : (componentId ? existing.service_name : "KUROLAB 全体");
    const title = body?.title === undefined ? String(existing.title || "") : String(body.title || "").trim().slice(0, 120);
    const message = body?.message === undefined ? String(existing.message || "") : String(body.message || "").trim().slice(0, 2000);
    const severity = body?.severity === undefined ? String(existing.severity || "warning") : String(body.severity || "");
    const status = body?.status === undefined ? String(existing.status || "investigating") : String(body.status || "");
    if (!title || !message) return responseJson({ error: "タイトルと詳細を入力してください。" }, 400);
    if (!["info", "warning", "critical", "maintenance"].includes(severity)) return responseJson({ error: "重要度が正しくありません。" }, 400);
    if (!["investigating", "monitoring", "resolved"].includes(status)) return responseJson({ error: "進捗状態が正しくありません。" }, 400);

    const now = new Date().toISOString();
    await db.prepare(
      "UPDATE kuro_status_incidents SET component_id=?,service_name=?,title=?,message=?,severity=?,status=?,updated_at=?,resolved_at=? WHERE id=?"
    ).bind(componentId, serviceName, title, message, severity, status, now, status === "resolved" ? now : null, match[1]).run();
    const details = JSON.stringify({
      before: { service_name: existing.service_name, title: existing.title, severity: existing.severity, status: existing.status },
      after: { service_name: serviceName, title, severity, status }
    });
    await db.prepare(
      "INSERT INTO kuro_status_admin_audit (incident_id,action,actor_user_id,actor_role,details,created_at) VALUES (?,?,?,?,?,?)"
    ).bind(match[1], "updated", admin.userId, admin.role, details, now).run();
    return responseJson({ ok: true, id: match[1], status });
  }
  return responseJson({ error: "Not found" }, 404);
}

export async function handleKuroStatusRequest(request, env) {
  const url = new URL(request.url);
  if (url.pathname === "/api/status/ping") {
    if (request.method !== "GET" && request.method !== "HEAD") return responseJson({ error: "Method not allowed" }, 405);
    return responseJson({ ok: true, service: "KUROLAB Worker", checked_at: new Date().toISOString() });
  }
  if (!url.pathname.startsWith("/api/status/")) return null;
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...jsonHeaders, "Access-Control-Allow-Methods": "GET,POST,PATCH,OPTIONS", "Access-Control-Allow-Headers": "Content-Type,Authorization" } });
  const db = env?.KURO_BACKEND_DB;
  try {
    if (!db?.prepare) return responseJson({ error: "Status storage is unavailable", code: "STATUS_STORAGE_UNAVAILABLE" }, 503);
    await ensureStatusSchema(db);
    if (url.pathname === "/api/status/summary" && request.method === "GET") {
      return responseJson(await readSummary(db, { publicOnly: true }));
    }
    if (url.pathname === "/api/status/incidents" && request.method === "GET") {
      return responseJson({ incidents: await readIncidents(db, { publicOnly: true }) });
    }
    if (url.pathname === "/api/status/history" && request.method === "GET") {
      const range = url.searchParams.get("range") === "7d" ? "7d" : "24h";
      const hours = range === "7d" ? 168 : 24;
      const since = new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
      const result = await db.prepare(
        `SELECT component_id,substr(checked_at,1,13) || ':00:00Z' AS bucket,
          COUNT(*) AS total_checks,
          SUM(CASE WHEN status='operational' THEN 1 ELSE 0 END) AS operational_checks,
          SUM(CASE WHEN status='degraded' THEN 1 ELSE 0 END) AS degraded_checks,
          SUM(CASE WHEN status='outage' THEN 1 ELSE 0 END) AS outage_checks,
          AVG(latency_ms) AS average_latency_ms
         FROM kuro_status_check_history
         WHERE checked_at >= ?
         GROUP BY component_id,bucket
         ORDER BY bucket ASC`
      ).bind(since).all();
      return responseJson({ range, items: filterPublicKuroStatusHistory(rowsOf(result)) });
    }
    if (url.pathname === "/api/status/admin/summary" || url.pathname === "/api/status/admin/audit" || url.pathname === "/api/status/admin/incidents" || /^\/api\/status\/admin\/incidents\//.test(url.pathname)) {
      return await handleAdminRequest(request, env, db, url);
    }
    return responseJson({ error: "Not found" }, 404);
  } catch (error) {
    console.error("[KUROLAB STATUS] request failed", String(error?.message || error).slice(0, 180));
    return responseJson({ error: "ステータス情報を取得できませんでした。", code: "STATUS_API_ERROR" }, 503);
  }
}
