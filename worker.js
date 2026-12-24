import { createKuro500Response } from "./http-error-page.js";
import { handleKuroEconomyRequest, handleKuroSnsNotificationBridge } from "./kuro-economy-d1.js";
import { handleKuroSnsApiProxy, KURO_SNS_API_PROXY_PREFIX } from "./kuro-sns-proxy.js";
import { handleKuroD1Push } from "./kuro-push-d1.js";
import { findKuroIpBan } from "./kuro-ip-utils.js";
import { readOwnAccountSuspension } from "./kuro-account-authority.js";
import { handleKuroD1AdminActivity, handleKuroD1AdminCheck, handleKuroD1SecurityGate } from "./kuro-security-d1.js";
import { handleKuroMarketCompanyAuth } from "./kuro-market-company-auth-d1.js";
import { handleKuroMarketRequest, handleKuroMarketWorkRequest, handleKuroMarketScheduledPayroll, handleKuroMarketScheduledNews, processMarketNewsImageQueueMessage, enableKuroMarketNewsImageGeneration } from "./kuro-market-d1.js";
import { handleKuroMarketShopRequest } from "./kuro-market-shop.js";
import { getKuroMarketPublicConfig, readKuroMarketPublicSnapshot, publishKuroMarketPublicSnapshot } from "./kuro-market-turso.js";
import { getKuroMarketDb, getKuroMarketMigrationStatus } from "./kuro-market-turso-db.js";
import { handleKuroMarketTursoUsageAdmin } from "./kuro-market-turso-usage-admin.js";
import { createKuroMarketTursoUsageScope, createKuroMarketTursoUsageEnv, snapshotKuroMarketTursoUsageScope } from "./kuro-market-turso-usage.js";
import { handleKuroMarketBotsRequest, handleKuroMarketScheduledBots } from "./market-bots-d1.js";
import { handleKuroMarketAiCompaniesRequest, handleKuroMarketScheduledAiCompanies } from "./market-ai-companies-d1.js";
import { handleKuroMarketScheduledEconomy } from "./market-economy-d1.js";
import { handleKuroMarketSupplyReviewQueue } from "./market-supply-review-queue.js";
import { runKuroMarketTradeArchiveMaintenance } from "./market-trade-aggregation.js";
import {
  handleKuroMarketTursoMigrationAdmin,
  runKuroMarketTursoMigration,
  verifyKuroMarketTursoPrepared,
  activateKuroMarketTurso
} from "./market-turso-migration.js";
export { KuroMarketRealtime } from "./kuro-market-realtime.js";
export { KuroMarketBotRunner } from "./market-bot-runner.js";
import { handleKuroD1AdminContent } from "./kuro-admin-content-d1.js";
import { handleKuroD1PortalAnnouncements } from "./kuro-portal-announcements-d1.js";
import { handleKuroD1UsageEvents } from "./kuro-usage-events-d1.js";
import { handleKuroAuthGate } from "./kuro-auth-gate-d1.js";
import { handleKuroD1Studio, handleKuroD1GameSettings, normalizeKuroGameSettingsFeatures } from "./kuro-studio-d1.js";
import { handleKuroD1GameActivity } from "./kuro-game-activity-d1.js";
import { SevensD1Error, runKuroD1SevensGameAction, ensureKuroD1SevensMatchRoom } from "./kuro-sevens-game-d1.js";
import { readKuroD1SevensLeaderboard } from "./kuro-sevens-leaderboard-d1.js";
import { handleKuroStatusRequest, runKuroStatusMonitor } from "./status-monitor.js";

const KURO_MARKET_COMPANY_PUBLIC_WRITE_ACTIONS = new Set([
  "found", "rename_symbol", "payroll_extra", "payroll_run", "earnings_register",
  "buyback", "treasury_sale", "retire", "issue", "cancel_primary_issue", "private_placement", "save", "split", "dividend"
]);

function isKuroMarketCompanyPublicWriteAction(action) {
  return KURO_MARKET_COMPANY_PUBLIC_WRITE_ACTIONS.has(String(action || ""));
}

async function publishKuroMarketRealtime(env) {
  const namespace = env?.KURO_MARKET_REALTIME;
  if (!namespace || typeof namespace.idFromName !== "function") return { skipped: true, reason: "realtime_binding_unavailable" };
  const id = namespace.idFromName("global-market-feed");
  const response = await namespace.get(id).fetch("https://kuro-market-realtime.internal/publish", {
    method: "POST",
    headers: { "X-Kuro-Market-Event": "worker-internal" }
  });
  if (!response.ok) throw new Error("KURO MARKET realtime event failed: HTTP " + response.status);
  return response.json().catch(() => ({ ok: true }));
}

function queueKuroMarketTursoUsage(ctx, env, scope) {
  const report = snapshotKuroMarketTursoUsageScope(scope);
  if (!report) return;
  const namespace = env?.KURO_MARKET_REALTIME;
  if (!namespace || typeof namespace.idFromName !== "function") {
    console.warn("[KURO MARKET TURSO USAGE] Durable Object unavailable", report.source);
    return;
  }
  const id = namespace.idFromName("global-market-feed");
  const task = namespace.get(id).fetch("https://kuro-market-realtime.internal/turso-usage/record", {
    method: "POST",
    headers: {
      "X-Kuro-Market-Event": "worker-internal",
      "Content-Type": "application/json"
    },
    body: JSON.stringify(report)
  }).then(response => {
    if (!response.ok) throw new Error("HTTP " + response.status);
  }).catch(error => {
    console.error("[KURO MARKET TURSO USAGE] persistence failed", String(error?.message || error).slice(0, 160));
  });
  if (ctx?.waitUntil) ctx.waitUntil(task);
  else return task;
}

// withKuroMarketTursoUsage scopes endpoint and scheduled Market SQL to one measured source.
async function withKuroMarketTursoUsageScope(source, env, ctx, handler) {
  const scope = createKuroMarketTursoUsageScope(source);
  const scopedEnv = createKuroMarketTursoUsageEnv(env, scope);
  try {
    return await handler(scopedEnv);
  } finally {
    queueKuroMarketTursoUsage(ctx, env, scope);
  }
}

async function withKuroMarketTursoUsage(request, env, ctx, handler) {
  const source = String(request.method || "GET").toUpperCase() + " " + new URL(request.url).pathname;
  return withKuroMarketTursoUsageScope(source, env, ctx, handler);
}

function queueKuroMarketPublicSnapshot(ctx, env) {
  const task = (async () => {
    const namespace = env?.KURO_MARKET_REALTIME;
    if (!namespace || typeof namespace.idFromName !== "function") {
      // Compatibility fallback for preview environments without the coalescer.
      try {
        await publishKuroMarketPublicSnapshot(env);
      } catch (error) {
        console.error("KURO MARKET Turso public snapshot publish failed", String(error?.message || error).slice(0, 180));
      }
      return;
    }
    try {
      const id = namespace.idFromName("global-market-feed");
      const response = await namespace.get(id).fetch("https://kuro-market-realtime.internal/snapshot-refresh", {
        method: "POST",
        headers: { "X-Kuro-Market-Event": "worker-internal" }
      });
      if (!response.ok) throw new Error("Snapshot refresh queue failed: HTTP " + response.status);
    } catch (error) {
      console.error("KURO MARKET snapshot refresh queue failed", String(error?.message || error).slice(0, 180));
    }
  })();
  if (ctx?.waitUntil) ctx.waitUntil(task);
  else return task;
}

async function activateKuroMarketRuntimeOnce(env) {
  const migration = await getKuroMarketMigrationStatus(env);
  if (String(migration?.status || "") !== "verified") throw new Error("KURO MARKET Turso cutover is not verified");
  const db = await getKuroMarketDb(env);
  if (!db) throw new Error("KURO MARKET Turso database is unavailable");
  const now = new Date().toISOString();
  const shared = await db.prepare("SELECT state_json,version,config_version FROM market_shared_state WHERE id=1 LIMIT 1").first();
  if (!shared) throw new Error("KURO MARKET initial state is missing");
  let state = {};
  try { state = JSON.parse(String(shared.state_json || "{}")); } catch (_) {}
  if (!state || typeof state !== "object" || Array.isArray(state)) state = {};
  const previousNews = state.newsSettings && typeof state.newsSettings === "object" ? state.newsSettings : {};
  state.halt = false;
  state.newsSettings = {
    ...previousNews,
    autoGenerate: true,
    intervalHours: 2,
    capacityVersion: 2,
    monitorEnabled: true,
    eventDriven: true,
    eventCooldownMinutes: 2,
    dailyArticleLimit: 120
  };
  const stateUpdate = await db.prepare(
    "UPDATE market_shared_state SET state_json=?,version=version+1,config_version=config_version+1,updated_at=?,updated_by=NULL WHERE id=1 AND version=? AND config_version=?"
  ).bind(JSON.stringify(state), now, Number(shared.version || 1), Number(shared.config_version || 1)).run();
  if (Number(stateUpdate?.meta?.changes || 0) !== 1) throw new Error("KURO MARKET state changed during activation; retry required");

  const botUpdate = await db.prepare(
    "UPDATE market_bot_settings SET enabled=1,max_trades_per_tick=3,cooldown_seconds=180,updated_at=?,updated_by=NULL WHERE id=1"
  ).bind(now).run();
  if (Number(botUpdate?.meta?.changes || 0) !== 1) throw new Error("KURO MARKET BOT settings could not be activated");
  const aiUpdate = await db.prepare(
    "UPDATE market_ai_company_settings SET enabled=1,interval_minutes=360,max_runs_per_tick=1,updated_at=?,updated_by=NULL WHERE id=1"
  ).bind(now).run();
  if (Number(aiUpdate?.meta?.changes || 0) !== 1) throw new Error("KURO MARKET AI company settings could not be activated");

  const [botState, aiState, sharedState, legacyBotPortfolio, botPortfolios, aiCounts] = await Promise.all([
    db.prepare("SELECT enabled FROM market_bot_settings WHERE id=1").first(),
    db.prepare("SELECT enabled FROM market_ai_company_settings WHERE id=1").first(),
    db.prepare("SELECT state_json FROM market_shared_state WHERE id=1").first(),
    db.prepare("SELECT COUNT(*) AS total FROM market_bot_portfolio WHERE id=1").first(),
    db.prepare("SELECT COUNT(*) AS total FROM market_bot_portfolios WHERE bot_id IN ('kuro-market-maker','kuro-market-trader')").first(),
    db.prepare("SELECT COUNT(*) AS total,COALESCE(SUM(CASE WHEN enabled=1 THEN 1 ELSE 0 END),0) AS enabled FROM market_ai_companies").first()
  ]);
  let verifiedState = {};
  try { verifiedState = JSON.parse(String(sharedState?.state_json || "{}")); } catch (_) {}
  const verifiedNews = verifiedState?.newsSettings || {};
  if (Number(botState?.enabled) !== 1 || Number(aiState?.enabled) !== 1 ||
      verifiedState?.halt === true || verifiedNews.autoGenerate !== true ||
      Number(legacyBotPortfolio?.total) !== 1 || Number(botPortfolios?.total) !== 2) {
    throw new Error("KURO MARKET runtime activation verification failed");
  }
  return {
    ok: true, status: "active", botsEnabled: true,
    enabledBotAccounts: Number(botPortfolios?.total) || 0,
    totalBotAccounts: Number(botPortfolios?.total) || 0,
    aiCompanyManagementEnabled: true,
    enabledAiCompanies: Number(aiCounts?.enabled) || 0,
    totalAiCompanies: Number(aiCounts?.total) || 0,
    newsAutoGenerate: true,
    newsIntervalHours: Number(verifiedNews.intervalHours) || 2,
    newsDailyLimit: Number(verifiedNews.dailyArticleLimit) || 120,
    listedCompanies: Array.isArray(verifiedState.cos) ? verifiedState.cos.length : 0
  };
}

import { DaifugoD1Error, runKuroD1DaifugoGameAction } from "./kuro-daifugo-game-d1.js";
import { WerewolfD1Error, runKuroD1WerewolfAction, initializeKuroD1WerewolfRoom, joinKuroD1WerewolfRoom, syncKuroD1WerewolfRoomMembers, readKuroD1WerewolfState } from "./kuro-werewolf-game-d1.js";
import { runKuroAiD1TurnLoop, KURO_AI_PLAYER_ID } from "./kuro-ai/d1-runner.mjs";
import { preserveKuroAiRoomMetadata } from "./kuro-ai/room-metadata.mjs";
import { recordKuroAiRuntimeMetric, isKuroAiCircuitOpen } from "./kuro-ai/metrics.mjs";
import { handleKuroAiAdminStatus, handleKuroAiAdminSettings, handleKuroAiAdminMonitor, handleKuroAiMatchmakingConfig } from "./kuro-ai/admin.mjs";
import { handleKuroAiAdminRelease } from "./kuro-ai/release.mjs";
import { readKuroAiRuntimeSettings, getKuroAiGameSettings, reserveKuroAiRoom, setKuroAiRoomStatus, releaseKuroAiRoom, cleanupKuroAiActiveRooms } from "./kuro-ai/runtime-config.mjs";
// Shared validator for hyphenated UUID identifiers used by the D1 game APIs.
const UUID_RE = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const FORCE_MARU_ICON_VERSION = "20261122forcefavicon3";
const FORCE_SECURITY_GATE_VERSION = "20261217-kurogame-relay-route1";
const FORCE_KURO_CONSOLE_SECURITY_VERSION = "20261201-discordtype1";
const WORLD_REALTIME_PROXY_PREFIX = "/world-realtime";
const KUROGAME_MOVED_API_PATHS = new Set([
  "/api/kuro-d1/game-activity",
  "/api/kuro-d1/ai-matchmaking-config",
  "/api/kuro-d1/ai-admin-monitor",
  "/api/kuro-d1/ai-admin-status",
  "/api/kuro-d1/ai-admin-settings",
  "/api/kuro-d1/ai-admin-release",
  "/api/kuro-d1/online-room",
  "/api/kuro-d1/game-save",
  "/api/kuro-d1/game-settings",
  "/api/kuro-d1/published-games",
  "/api/kuro-d1/published-game",
  "/api/kuro-d1/leaderboard",
  "/api/kuro-d1/game-catalog-item",
  "/api/kuro-d1/game-result",
  "/api/kuro-d1/verification-session",
  "/api/kuro-d1/recent-score-count",
  "/api/kuro-d1/player-game-stats",
  "/api/kuro-d1/public-profile-game-stats",
  "/api/kuro-d1/public-player-summary",
  "/api/kuro-d1/level-leaderboard",
  "/api/kuro-d1/studio",
  "/api/kuro-d1/admin-activity",
  "/api/kuro-d1/admin-check",
  "/api/kuro-d1/admin-content",
  "/api/kuro-d1/coin-summary",
  "/api/kuro-d1/home-banners",
  "/api/kuro-d1/portal-announcements",
  "/api/kuro-d1/portal-history",
  "/api/kuro-d1/public-profiles",
  "/api/kuro-d1/security-gate",
  "/api/kuro-d1/usage-events",
  "/api/kuro-economy/admin",
  "/api/kuro-economy/level-activity",
  "/api/kuro-economy/notifications",
  "/api/kuro-economy/public-cosmetics",
  "/api/kuro-economy/public-stickers",
  "/api/kuro-economy/store",
  "/api/kuro-storage-relay",
  "/api/migration/health",
  "/api/migration/level-preview",
  "/api/migration/structure",
  "/api/online-room"
]);
const KUROGAME_MOVED_API_PREFIXES = [
  "/api/kuro-economy",
  "/api/kuro-storage-relay",
  "/api/migration",
  "/api/online-room"
];
// 20261130: Deploy published Daifugo client optimistic-card UX changes.

function applyKuroOnlineSdkVersion(html) {
  return String(html || "").replace(
    /(<script\b[^>]*\bsrc\s*=\s*["'])\/game-studio\/kurog-online\.js(?:\?[^"']*)?(["'][^>]*>)/gi,
    "$1/game-studio/kurog-online.js?v=20261201-ai-control-center$2"
  );
}

function applyMaruFavicon(html, requestPath = "") {
  const iconTags = /<link\b(?=[^>]*\brel\s*=\s*["'](?:icon|shortcut icon|apple-touch-icon)["'])[^>]*>/gi;
  const forcedLinks =
    '<link rel="icon" type="image/png" sizes="48x48" href="/assets/brand/logo/kurolab_icon_maru_48.png?v=' + FORCE_MARU_ICON_VERSION + '">' +
    '<link rel="shortcut icon" href="/assets/brand/logo/kurolab_icon_maru_48.png?v=' + FORCE_MARU_ICON_VERSION + '">' +
    '<link rel="apple-touch-icon" sizes="160x160" href="/assets/brand/logo/kurolab_icon_maru_160.png?v=' + FORCE_MARU_ICON_VERSION + '">';
  const rankTitleStyle =
    '<style id="kuro-rank-game-badge-worker-override">' +
    'html body #kuroRankingShowcase #kuroRankGame{' +
    'background:transparent!important;border:0!important;border-radius:0!important;box-shadow:none!important;padding:0!important;' +
    '}' +
    'html body #kuroRankingShowcase #kuroRankGame::before,' +
    'html body #kuroRankingShowcase #kuroRankGame::after,' +
    'html body #kuroRankingShowcase #kuroRankGame *::before,' +
    'html body #kuroRankingShowcase #kuroRankGame *::after{' +
    'content:none!important;display:none!important;visibility:hidden!important;opacity:0!important;' +
    'width:0!important;height:0!important;margin:0!important;padding:0!important;border:0!important;' +
    'background:none!important;box-shadow:none!important;' +
    '}' +
    '</style>';
  const isGamePlayPath = /^\/games\/play(?:\/|$)/i.test(String(requestPath || ""));
  const isSuspensionSupportPath = /^\/account\/suspension(?:\/|$)/i.test(String(requestPath || ""));
  const suspensionGuardTag = isSuspensionSupportPath
    ? ""
    : '<script id="kuro-suspension-guard-loader" src="/suspension-guard.js?v=20261217-kurogame-relay-route1"></script>';
  const consoleSecurityTag = '<script id="kuro-console-security-loader" src="/kuro-console-security.js?v=' + FORCE_KURO_CONSOLE_SECURITY_VERSION + '" defer></script>';
  let cleanHtml = String(html || "").replace(iconTags, "");
  cleanHtml = cleanHtml.replace(/\/security\/kuro-security-gate\.js(?:\?[^"'\s]*)?/gi,
    "/security/kuro-security-gate.js?v=" + FORCE_SECURITY_GATE_VERSION
  );
  cleanHtml = cleanHtml.replace(/<script\b[^>]*\bid=["']kuro-suspension-guard-loader["'][^>]*><\/script>/gi, "");
  cleanHtml = cleanHtml.replace(/<script\b[^>]*\bid=["']kuro-console-security-loader["'][^>]*><\/script>/gi, "");
  if (isGamePlayPath) {
    cleanHtml = cleanHtml.replace(
      /(<script\b[^>]*\bsrc\s*=\s*["']\/games\/recommendations\.js)(?:\?[^"']*)?(["'][^>]*>)/i,
      '$1?v=20261122-sidecards100fix1$2'
    );
  }
  const withFavicon = cleanHtml.replace(/<head\b[^>]*>/i, head => head + forcedLinks + suspensionGuardTag + consoleSecurityTag);
  const retiredRailGuard = isGamePlayPath
    ? '<style id="kuro-retired-rail-guard-style">' +
      'a[href*="/game/kaiten-sushi-typing"],a[href*="/game/block-blast"],' +
      'a[href*="id=5c1e658b-f6d3-412a-8b97-61d2c0457e95"],' +
      'a[href*="id=0e20bd78-127f-4473-948c-67d7282e7c71"]{display:none!important}' +
      '</style>' +
      '<script id="kuro-retired-rail-guard-script">' +
      '(()=>{const ids=new Set(["5c1e658b-f6d3-412a-8b97-61d2c0457e95","0e20bd78-127f-4473-948c-67d7282e7c71"]);' +
      'const names=["回転寿司","回転ずし","かいてんずし","ブロックブラスト","blockblast"];' +
      'const norm=s=>String(s||"").normalize("NFKC").replace(/[\s_-]+/g,"").toLowerCase();' +
      'const bad=a=>{let u;try{u=new URL(a.getAttribute("href")||"",location.href)}catch(_){return false}' +
      'const label=norm([a.textContent,a.getAttribute("title"),...Array.from(a.querySelectorAll("img"),i=>i.alt)].join(" "));' +
      'return ids.has((u.searchParams.get("id")||"").toLowerCase())||' +
      '/^\/game\/(?:kaiten-sushi-typing|block-blast)(?:\/|$)/i.test(u.pathname)||' +
      'names.some(n=>label.includes(norm(n)));};' +
      'const clean=()=>{document.querySelectorAll("a[href]").forEach(a=>{if(bad(a)){(a.closest(".kuro-auto-game,.kuro-side-game,.thumb,.game-card")||a).remove()}});' +
      'document.querySelectorAll(".kuro-game-rail").forEach(r=>{if(!r.querySelector("a[href]"))r.hidden=true})};' +
      'clean();new MutationObserver(clean).observe(document.documentElement,{childList:true,subtree:true,characterData:true});})();' +
      '</script>'
    : "";
  const suffix = rankTitleStyle + retiredRailGuard;
  return /<\/body>/i.test(withFavicon)
    ? withFavicon.replace(/<\/body>/i, suffix + "</body>")
    : withFavicon + suffix;
}

const SUPABASE_URL = "https://cprvpphlfpmiegjiutjn.supabase.co";
const SUPABASE_KEY = "sb_publishable_BYPUfB0lrh26jV8_6ZQnpQ_wfAKOVyn";
const ALLOWED_PREFIXES = ["/rest/v1/", "/auth/v1/", "/storage/v1/"];
const ALLOWED_FUNCTIONS = new Set([
  "/functions/v1/admin-console",
  "/functions/v1/kurogames-online",
  "/functions/v1/kuro-market-points",
  "/functions/v1/username-auth",
  "/functions/v1/kurogames-activity",
  "/functions/v1/kurogames-store",
  "/functions/v1/kuro-public-coin-balance",
  "/functions/v1/change-password",
  "/functions/v1/delete-account",
  "/functions/v1/kuro-security-gate"
]);
const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });
}

function targetFor(path) {
  if (typeof path !== "string" || !path.startsWith("/") || path.includes("..") || path.includes("://")) {
    throw new Error("Invalid Supabase path");
  }
  const pathname = path.split("?")[0];
  if (!ALLOWED_PREFIXES.some(prefix => pathname.startsWith(prefix)) && !ALLOWED_FUNCTIONS.has(pathname)) {
    throw new Error("Supabase path is not allowed");
  }
  const target = new URL(path, SUPABASE_URL);
  if (target.origin !== SUPABASE_URL) throw new Error("Invalid Supabase origin");
  return target;
}

function headersFor(input = {}) {
  const allowed = new Set([
    "authorization", "apikey", "content-type", "accept", "prefer", "range",
    "if-match", "if-none-match", "cache-control", "accept-profile",
    "content-profile", "x-client-info", "x-client-version", "x-upsert",
    "x-storage-api-version"
  ]);
  const headers = new Headers();
  for (const [key, value] of Object.entries(input)) {
    if (allowed.has(key.toLowerCase()) && value != null) headers.set(key, String(value));
  }
  if (!headers.has("apikey")) headers.set("apikey", SUPABASE_KEY);
  if (!headers.has("authorization")) headers.set("authorization", "Bearer " + SUPABASE_KEY);
  return headers;
}

function base64Encode(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + 0x8000, bytes.length)));
  }
  return btoa(binary);
}

function base64Decode(value) {
  const binary = atob(String(value || ""));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function safeSearchUrl(value) {
  try {
    const url = new URL(String(value || ""));
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password ? url.href : "";
  } catch (_) {
    return "";
  }
}

async function webSearchCacheKey(request, query, mode) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(mode + "\\n" + query.toLowerCase()));
  const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  const url = new URL("/__kuro_search_cache/" + hash, request.url);
  return new Request(url.toString(), { method: "GET" });
}

async function handleTurnstileVerify(request, env) {
 const origin=request.headers.get("Origin")||"";
 const allowedOrigins=new Set(["https://kurolab.cc.cd","https://www.kurolab.cc.cd","https://admin.kurolab.cc.cd"]);
 if(request.method==="OPTIONS"){
  return new Response(null,{status:allowedOrigins.has(origin)?204:403,headers:{
   "access-control-allow-origin":allowedOrigins.has(origin)?origin:"null",
   "access-control-allow-methods":"POST, OPTIONS","access-control-allow-headers":"content-type",
   "access-control-max-age":"600","vary":"Origin"
  }});
 }
 if(request.method!=="POST")return json({success:false,code:"method_not_allowed",message:"POST required"},405);
 if(!allowedOrigins.has(origin))return json({success:false,code:"origin_not_allowed",message:"Origin not allowed"},403);
 const declaredLength=Number(request.headers.get("content-length")||0);
 if(Number.isFinite(declaredLength)&&declaredLength>4096)return json({success:false,code:"request_too_large",message:"Request too large"},413);
 if(!env?.TURNSTILE_SECRET)return json({success:false,code:"secret_not_configured",message:"Human verification is not configured"},503);
 let rawBody="";
 try{rawBody=await request.text()}catch(_){return json({success:false,code:"invalid_body",message:"Invalid request body"},400)}
 if(new TextEncoder().encode(rawBody).byteLength>4096)return json({success:false,code:"request_too_large",message:"Request too large"},413);
 let body;
 try{body=rawBody?JSON.parse(rawBody):null}catch(_){return json({success:false,code:"invalid_json",message:"Invalid JSON"},400)}
 if(!body||typeof body!=="object"||Array.isArray(body))return json({success:false,code:"invalid_json",message:"Invalid JSON body"},400);
 const token=typeof body.token==="string"?body.token.trim():"";
 if(!token||token.length>2048)return json({success:false,code:"invalid_token_format",message:"Invalid verification token"},400);

 try{
  const siteverifyPayload={secret:env.TURNSTILE_SECRET,response:token};
  const clientIp=request.headers.get("CF-Connecting-IP")||"";
  if(clientIp)siteverifyPayload.remoteip=clientIp;
  const upstream=await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify",{
   method:"POST",
   headers:{"content-type":"application/json","accept":"application/json"},
   body:JSON.stringify(siteverifyPayload)
  });
  const responseText=await upstream.text();
  let result=null;
  try{result=responseText?JSON.parse(responseText):null;}catch(_){result=null;}

  const knownCodes=new Set(["missing-input-secret","invalid-input-secret","missing-input-response","invalid-input-response","bad-request","timeout-or-duplicate","internal-error"]);
  const errorCodes=Array.isArray(result?.["error-codes"])?result["error-codes"].filter(code=>knownCodes.has(code)):[];
  if(!upstream.ok){
   const code=errorCodes.includes("invalid-input-secret")||errorCodes.includes("missing-input-secret")
    ?"turnstile_secret_rejected":"siteverify_http_error";
   console.error("Turnstile Siteverify HTTP failure",{status:upstream.status,errorCodes,responseType:upstream.headers.get("content-type")||"unknown"});
   return json({
    success:false,code,upstreamStatus:upstream.status,errorCodes,
    message:code==="turnstile_secret_rejected"
     ?"TurnstileのSecret Keyが拒否されました。CloudflareのSecret設定を確認してください。"
     :"Turnstile検証サービスがリクエストを拒否しました。表示された診断コードを確認してください。"
   },502);
  }
  if(!result||typeof result!=="object"){
   console.error("Turnstile Siteverify returned invalid JSON",{status:upstream.status,contentType:upstream.headers.get("content-type")||"unknown"});
   return json({success:false,code:"siteverify_invalid_response",message:"人間確認サービスから不正な応答が返されました。"},502);
  }
  if(result.success!==true){
   console.warn("Turnstile Siteverify rejected token",{errorCodes});
   return json({success:false,code:"turnstile_rejected",errorCodes,message:"人間確認に失敗しました。ページを再読み込みして、もう一度お試しください。"},403);
  }
  const expectedHostnames=new Set(["kurolab.cc.cd","www.kurolab.cc.cd","admin.kurolab.cc.cd"]);
  if(typeof result.hostname!=="string"||!expectedHostnames.has(result.hostname.toLowerCase())){
   console.warn("Turnstile hostname mismatch",{hostname:typeof result.hostname==="string"?result.hostname:"missing"});
   return json({success:false,code:"hostname_mismatch",message:"認証元ドメインが一致しません。サイト設定を確認してください。"},403);
  }
  if(result.action!=="kuro_admin_gate"){
   console.warn("Turnstile action mismatch",{action:typeof result.action==="string"?result.action:"missing"});
   return json({success:false,code:"action_mismatch",message:"認証用途が一致しません。ページを再読み込みしてください。"},403);
  }
  return json({success:true});
 }catch(error){
  console.error("Turnstile Siteverify unavailable",{name:error?.name||"Error",message:String(error?.message||error).slice(0,180)});
  return json({success:false,code:"siteverify_unavailable",message:"人間確認サービスに接続できません。"},502);
 }
}

async function handleWebSearch(request, env) {
  if (request.method !== "POST") return json({ code: "METHOD_NOT_ALLOWED", message: "POST required" }, 405);
  const length = Number(request.headers.get("content-length") || 0);
  if (length > 4096) return json({ code: "REQUEST_TOO_LARGE", message: "Request too large" }, 413);

  let input;
  try {
    input = await request.json();
  } catch (_) {
    return json({ code: "INVALID_JSON", message: "Invalid JSON body" }, 400);
  }

  const query = typeof input?.query === "string" ? input.query.trim().slice(0, 180) : "";
  const mode = String(input?.mode || "web").toLowerCase();
  if (!query) return json({ code: "QUERY_REQUIRED", message: "検索ワードを入力してください。" }, 400);
  if (!["web", "news", "images"].includes(mode)) {
    return json({ code: "INVALID_MODE", message: "Unsupported search mode" }, 400);
  }
  if (!env?.TAVILY_API_KEY) {
    return json({
      code: "SEARCH_PROVIDER_NOT_CONFIGURED",
      message: "Search provider is not configured."
    }, 503);
  }

  const cacheKey = await webSearchCacheKey(request, query, mode);
  try {
    const cached = await caches.default.match(cacheKey);
    if (cached) {
      const headers = new Headers(cached.headers);
      headers.set("X-KURO-Search-Cache", "HIT");
      return new Response(cached.body, { status: cached.status, headers });
    }
  } catch (_) {
    // Cache is an optimization; continue with the provider request if unavailable.
  }

  const requestBody = {
    query,
    search_depth: "basic",
    topic: mode === "news" ? "news" : "general",
    max_results: 8,
    include_answer: false,
    include_raw_content: false,
    include_images: mode === "images",
    include_image_descriptions: mode === "images",
    include_favicon: true,
    safe_search: true
  };

  let upstream;
  try {
    upstream = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: {
        "Authorization": "Bearer " + env.TAVILY_API_KEY,
        "Content-Type": "application/json",
        "Accept": "application/json"
      },
      body: JSON.stringify(requestBody),
      signal: AbortSignal.timeout(12000)
    });
  } catch (_) {
    return json({ code: "SEARCH_UPSTREAM_UNAVAILABLE", message: "Search provider is temporarily unavailable." }, 502);
  }

  if (!upstream.ok) {
    if (upstream.status === 401 || upstream.status === 403) {
      return json({ code: "SEARCH_PROVIDER_AUTH_ERROR", message: "検索サービスの認証設定を確認する必要があります。" }, 503);
    }
    if (upstream.status === 429) {
      return json({ code: "SEARCH_RATE_LIMITED", message: "検索が混み合っています。少し時間をおいてください。" }, 429);
    }
    return json({ code: "SEARCH_UPSTREAM_ERROR", message: "検索サービスでエラーが発生しました。" }, 502);
  }

  let data;
  try {
    data = await upstream.json();
  } catch (_) {
    return json({ code: "SEARCH_BAD_RESPONSE", message: "検索サービスから不正な応答が返されました。" }, 502);
  }

  const results = (Array.isArray(data.results) ? data.results : []).slice(0, 8).map(item => ({
    title: String(item.title || "").slice(0, 300),
    url: safeSearchUrl(item.url),
    snippet: String(item.content || "").slice(0, 900),
    date: String(item.published_date || "").slice(0, 40),
    favicon: safeSearchUrl(item.favicon)
  })).filter(item => item.url);

  const images = (Array.isArray(data.images) ? data.images : []).slice(0, 24).map(item => ({
    url: safeSearchUrl(item.url),
    description: String(item.description || "").slice(0, 220)
  })).filter(item => item.url);

  const response = new Response(JSON.stringify({
    query,
    mode,
    results,
    images,
    safeSearch: true
  }), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=120",
      "X-KURO-Search-Cache": "MISS"
    }
  });

  try {
    await caches.default.put(cacheKey, response.clone());
  } catch (_) {
    // Search still succeeds when edge caching is unavailable.
  }
  return response;
}

const ipBanStatusCache = new Map();
const IP_BAN_CACHE_MS = 3000;
let ipBanRulesCache = { rows: null, expiresAt: 0 };
async function checkActiveIpBan(ip, db) {
  const normalized = typeof ip === "string" ? ip.trim() : "";
  if (!normalized || normalized.length > 64 || normalized.includes("/")) return null;
  if (!db) throw new Error("KURO_ADMIN_DB is not configured for IP BAN checks.");
  const cached = ipBanStatusCache.get(normalized);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  const now = Date.now();
  if (!ipBanRulesCache.rows || ipBanRulesCache.expiresAt <= now) {
    const nowIso = new Date(now).toISOString();
    const result = await db.prepare("SELECT id,network,scope,reason,starts_at,expires_at,created_at,revoked_at FROM kuro_ip_bans WHERE revoked_at IS NULL AND starts_at <= ? AND (expires_at IS NULL OR expires_at > ?) ORDER BY created_at DESC LIMIT 5000")
      .bind(nowIso, nowIso).all();
    ipBanRulesCache = { rows: result?.results || [], expiresAt: now + IP_BAN_CACHE_MS };
  }

  const match = findKuroIpBan(normalized, ipBanRulesCache.rows, now);
  const value = match
    ? { scope: match.scope === "all" ? "all" : "write", expiresAt: typeof match.expires_at === "string" ? match.expires_at : null }
    : null;
  if (ipBanStatusCache.size > 1000) ipBanStatusCache.clear();
  ipBanStatusCache.set(normalized, { value, expiresAt: now + IP_BAN_CACHE_MS });
  return value;
}
function isIpBanRecoveryRequest(pathname, method) {
  const verb = String(method || "GET").toUpperCase();
  return (pathname === "/auth/v1/token" && verb === "POST") ||
    (pathname === "/auth/v1/user" && verb === "GET") ||
    (pathname === "/rest/v1/admin_users" && ["GET", "HEAD"].includes(verb)) ||
    (pathname.startsWith("/rest/v1/rpc/kuro_ip_ban_admin_") && verb === "POST");
}
const IP_BAN_ADMIN_RECOVERY_ACTIONS = new Set(["list_ip_bans", "create_ip_ban", "revoke_ip_ban"]);
async function isIpBanAdminRecoveryRequest(request, pathname, method) {
  if (pathname !== "/functions/v1/admin-console" || String(method || "").toUpperCase() !== "POST") return false;
  try {
    const body = await request.clone().json();
    return IP_BAN_ADMIN_RECOVERY_ACTIONS.has(String(body?.action || ""));
  } catch (_) {
    return false;
  }
}
function isIpBanAdminRecoveryPayload(payload, target) {
  if (target.pathname !== "/functions/v1/admin-console" ||
      String(payload?.method || "GET").toUpperCase() !== "POST" ||
      typeof payload?.bodyBase64 !== "string" ||
      payload.bodyBase64.length > 96000) return false;
  try {
    const body = JSON.parse(new TextDecoder().decode(base64Decode(payload.bodyBase64)));
    return IP_BAN_ADMIN_RECOVERY_ACTIONS.has(String(body?.action || ""));
  } catch (_) {
    return false;
  }
}
function isIpBanBlocked(ban, pathname, method, webSocket = false, adminRecovery = false) {
  if (!ban || adminRecovery || isIpBanRecoveryRequest(pathname, method)) return false;
  if (ban.scope === "all") return true;
  return webSocket || !["GET", "HEAD", "OPTIONS"].includes(String(method || "GET").toUpperCase());
}
function ipBanBlockedResult(ban) {
  return {
    status: 403,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    isBinary: false, bodyBase64: "",
    bodyText: JSON.stringify({
      code: "IP_BANNED",
      error: "このネットワークからのアクセスまたは操作は制限されています。",
      scope: ban?.scope === "all" ? "all" : "write",
      expires_at: ban?.expiresAt || null
    }),
    service: "KURO IP BAN"
  };
}
function isIpBanAdminPage(pathname) {
  return pathname === "/admin" || pathname === "/admin/" || pathname === "/admin/index.html" ||
    pathname.startsWith("/assets/brand/logo/");
}
async function checkIncomingIpBan(request, url, db) {
  const ip = request.headers.get("CF-Connecting-IP");
  if (!ip) return null;
  const ban = await checkActiveIpBan(ip, db);
  const adminRecovery = await isIpBanAdminRecoveryRequest(request, url.pathname, request.method);
  if (!ban || url.pathname === "/api/cloudflare-relay") return null;
  if (ban.scope === "all" && isIpBanAdminPage(url.pathname)) return null;
  if (url.pathname === "/api/web-search" && ban.scope === "write") return null;
  if (isIpBanBlocked(ban, url.pathname, request.method,
      (request.headers.get("Upgrade") || "").toLowerCase() === "websocket", adminRecovery)) {
    return new Response(JSON.stringify({
      code: "IP_BANNED",
      error: "このネットワークからのアクセスまたは操作は制限されています。",
      scope: ban.scope, expires_at: ban.expiresAt || null
    }), { status: 403, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
  }
  return null;
}

const PROTECTED_CLIENT_TOOLS = new Map([
  ["admin-console", "admin"],
  ["shop-studio", "shop-studio"],
  ["kuro-security-monitor", "security-monitor"],
  ["game-studio", "game-studio"]
]);

const suspensionStatusCache = new Map();

async function checkActiveSuspension(headers) {
  const authorization = headers.get("authorization") || "";
  const bearer = authorization.match(/^Bearer\s+(.+)$/i);
  if (!bearer) return null;
  const token = bearer[1].trim();
  if (!token || token.length > 8192) return null;
  const tokenDigest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  const cacheKey = Array.from(new Uint8Array(tokenDigest), byte => byte.toString(16).padStart(2, "0")).join("");
  const cachedStatus = suspensionStatusCache.get(cacheKey);
  if (cachedStatus && cachedStatus.expiresAt > Date.now()) return cachedStatus.value;

  // Authenticate with Supabase Auth before querying the canonical suspension row.
  let claims, user;
  try {
    const part = token.split(".")[1];
    if (!part) return null;
    const base64 = part.replace(/-/g, "+").replace(/_/g, "/");
    claims = JSON.parse(atob(base64 + "=".repeat((4 - base64.length % 4) % 4)));
    const authResponse = await fetch(SUPABASE_URL + "/auth/v1/user", {
      headers: {
        apikey: headers.get("apikey") || SUPABASE_KEY,
        authorization: "Bearer " + token,
        accept: "application/json"
      },
      signal: AbortSignal.timeout(8000)
    });
    if (authResponse.status === 401) return null;
    if (!authResponse.ok) throw Object.assign(new Error("認証サービスに接続できません。"), { status: 503 });
    user = await authResponse.json();
  } catch (error) {
    if (error?.status) throw error;
    throw Object.assign(new Error("アカウントの認証状態を確認できません。"), { status: 503 });
  }
  const userId = typeof user?.id === "string" ? user.id : "";
  if (!userId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userId) ||
      claims?.sub !== userId || claims?.is_anonymous || user?.is_anonymous) return null;
  const suspension = await readOwnAccountSuspension(token, userId);
  if (suspensionStatusCache.size > 500) suspensionStatusCache.clear();
  suspensionStatusCache.set(cacheKey, { value: suspension || null, expiresAt: Date.now() + 4000 });
  return suspension || null;
}
function isSuspensionAllowedRequest(pathname, method) {
  // Suspension status, appeals, and appeal messages are served by the authenticated D1 API.
  // Legacy PostgREST access is no longer exempt from the Worker suspension guard.
  if (pathname === "/rest/v1/admin_message_reads" && ["POST", "PATCH", "DELETE"].includes(method)) return true;
  if (pathname === "/rest/v1/usage_events" && method === "POST") return true;
  if (pathname === "/functions/v1/change-password" && method === "POST") return true;
  if (pathname === "/functions/v1/delete-account" && method === "POST") return true;
  return false;
}

async function runKuroD1SecurityGate(sourceRequest, env, authorization, tool, clientIp = null, origin = "https://kurolab.cc.cd") {
  const gateHeaders = new Headers(sourceRequest?.headers || {});
  gateHeaders.set("authorization", authorization);
  gateHeaders.set("origin", origin);
  gateHeaders.set("content-type", "application/json");
  if (clientIp) {
    // clientIp comes from Cloudflare's outer request, never from the relayed payload.
    gateHeaders.set("cf-connecting-ip", clientIp);
    gateHeaders.set("x-real-ip", clientIp);
  }
  const gateRequest = new Request("https://kurolab.cc.cd/api/kuro-d1/security-gate", {
    method: "POST", headers: gateHeaders, body: JSON.stringify({ action: "check", tool })
  });
  return handleKuroD1SecurityGate(gateRequest, env);
}

async function proxy(payload, clientIp = null, env = null, clientRequest = null) {
  const adminDb = env?.KURO_ADMIN_DB;
  const target = targetFor(payload.path);
  const method = String(payload.method || "GET").toUpperCase();
  if (!METHODS.has(method)) throw Object.assign(new Error("Method not allowed"), { status: 405 });

  const requestHeaders = headersFor(payload.headers);
  const clientId = String(payload.clientId || "");
  const protectedTool = PROTECTED_CLIENT_TOOLS.get(clientId);
  // Username login and registration must remain callable before a session exists.
  // The Edge Function performs its own password, one-time gate-token and user checks.
  const publicAuthFunction = target.pathname === "/functions/v1/username-auth";
  // admin-console validates the Supabase JWT and canonical public.admin_users role itself.
  // Do not apply a second, potentially stale D1 role check before that authoritative handler.
  const selfAuthorizingAdminFunction = target.pathname === "/functions/v1/admin-console";
  const guardedPath = target.pathname.startsWith("/rest/v1/") ||
    target.pathname.startsWith("/storage/v1/") ||
    (target.pathname.startsWith("/functions/v1/") &&
      target.pathname !== "/functions/v1/kuro-security-gate" &&
      !publicAuthFunction);
  if (protectedTool && guardedPath && !selfAuthorizingAdminFunction) {
    const authorization = requestHeaders.get("authorization") || "";
    if (!authorization.startsWith("Bearer ")) {
      return {
        status: 401,
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
        isBinary: false,
        bodyBase64: "",
        bodyText: JSON.stringify({ error: "KURO Security Gateにはログインが必要です。" }),
        service: "KURO Security Gate"
      };
    }
    const gateResponse = await runKuroD1SecurityGate(
      clientRequest, env, authorization, protectedTool, clientIp, "https://kurolab.cc.cd"
    );
    const gateResult = await gateResponse.json().catch(() => ({}));
    if (!gateResponse.ok || gateResult?.allowed !== true) {
      const status = gateResponse.status >= 500 ? 503 : (gateResponse.status === 401 ? 401 : 403);
      return {
        status,
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
        isBinary: false,
        bodyBase64: "",
        bodyText: JSON.stringify({ error: gateResult?.message || "KURO Security Gateでアクセスが拒否されました。" }),
        service: "KURO Security Gate"
      };
    }
  }
  if (clientIp) {
    try {
      const ipBan = await checkActiveIpBan(clientIp, adminDb);
      const adminRecovery = isIpBanAdminRecoveryPayload(payload, target);
      if (isIpBanBlocked(ipBan, target.pathname, method, false, adminRecovery)) return ipBanBlockedResult(ipBan);
    } catch (error) {
      console.error("KURO IP BAN lookup failed", error?.message || error);
    }
  }
  if (
    (target.pathname.startsWith("/rest/v1/") || target.pathname.startsWith("/functions/v1/")) &&
    !isSuspensionAllowedRequest(target.pathname, method)
  ) {
    const suspension = await checkActiveSuspension(requestHeaders);
    if (suspension) {
      return {
        status: 403,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "no-store"
        },
        isBinary: false,
        bodyBase64: "",
        bodyText: JSON.stringify({
          code: "ACCOUNT_TEMPORARILY_SUSPENDED",
          error: "このアカウントは一時停止中です。解除予定：" + suspension.ends_at + "。問い合わせは一時停止画面から行えます。",
          ends_at: suspension.ends_at
        }),
        service: "KURO account suspension guard"
      };
    }
  }

  const body = !["GET", "HEAD"].includes(method) && payload.bodyBase64
    ? base64Decode(payload.bodyBase64)
    : undefined;
  const upstream = await fetch(target.href, {
    method,
    headers: requestHeaders,
    body,
    redirect: "manual"
  });

  const contentType = upstream.headers.get("content-type") || "application/octet-stream";
  const isBinary = !/(json|text|xml|javascript|form|csv)/i.test(contentType);
  const responseHeaders = {};
  for (const name of [
    "content-type", "cache-control", "etag", "content-range", "accept-ranges",
    "last-modified", "location", "x-request-id", "preference-applied"
  ]) {
    const value = upstream.headers.get(name);
    if (value) responseHeaders[name] = value;
  }

  const bytes = new Uint8Array(await upstream.arrayBuffer());
  return {
    status: upstream.status,
    headers: responseHeaders,
    isBinary,
    bodyBase64: isBinary ? base64Encode(bytes) : "",
    bodyText: isBinary ? "" : new TextDecoder().decode(bytes),
    service: "KURO Cloudflare Supabase Proxy"
  };
}

async function handleRelay(request, env) {
  const url = new URL(request.url);
  if (request.method === "GET") {
    try {
      const ipBan = await checkActiveIpBan(request.headers.get("CF-Connecting-IP"), env?.KURO_ADMIN_DB);
      if (isIpBanBlocked(ipBan, "/api/cloudflare-relay", "GET")) {
        const blocked = ipBanBlockedResult(ipBan);
        return new Response(blocked.bodyText, { status: blocked.status, headers: blocked.headers });
      }
    } catch (error) {
      console.error("KURO IP BAN lookup failed", error?.message || error);
    }
  }
  if (request.method === "GET" && url.searchParams.get("health") === "1") {
    return json({
      ready: true,
      service: "KURO Cloudflare Supabase Proxy",
      transport: "cloudflare-worker",
      realtimeProxy: true
    });
  }

  if (request.method === "GET") {
    const target = targetFor(url.searchParams.get("resource"));
    const isPublicObject = target.pathname.startsWith("/storage/v1/object/public/");
    if (!isPublicObject) {
      return json({ error: "Only public objects may be fetched here" }, 403);
    }
    const upstream = await fetch(target.href, { headers: headersFor() });
    const headers = new Headers();
    headers.set("Content-Type", upstream.headers.get("content-type") || "application/octet-stream");
    headers.set(
      "Cache-Control",
      isPublicObject ? "public, max-age=300, stale-while-revalidate=600" : "private, no-store"
    );
    const etag = upstream.headers.get("etag");
    if (etag) headers.set("ETag", etag);
    return new Response(upstream.body, { status: upstream.status, headers });
  }

  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  return json(await proxy(await request.json(), request.headers.get("CF-Connecting-IP"), env, request));
}


async function handleStorageRelay(request, env) {
  const url = new URL(request.url);
  if (request.method === "GET" && url.searchParams.get("health") === "1") {
    return json({ ready: true, service: "KURO Supabase Storage Relay", onlyStorage: true });
  }
  if (request.method === "GET") {
    const resource = url.searchParams.get("resource");
    let target;
    try {
      target = targetFor(resource);
    } catch (_) {
      return json({ error: "Storage resource is required" }, 400);
    }
    if (!target.pathname.startsWith("/storage/v1/")) {
      return json({ error: "Only Supabase Storage resources are allowed" }, 403);
    }
    // handleRelay enforces public-object or token-signed KURO SNS private-media reads.
    return handleRelay(request, env);
  }
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  let payload;
  try {
    payload = await request.json();
  } catch (_) {
    return json({ error: "Invalid JSON" }, 400);
  }
  let target;
  try {
    target = targetFor(payload?.path);
  } catch (_) {
    return json({ error: "Storage path is invalid" }, 400);
  }
  if (!target.pathname.startsWith("/storage/v1/")) {
    return json({ error: "Only Supabase Storage operations are allowed" }, 403);
  }
  return json(await proxy(payload, request.headers.get("CF-Connecting-IP"), env, request));
}


const KURO_POSTGRES_SCHEMA_BASELINE = Object.freeze({
  capturedAt: "2026-11-28",
  baseTables: 89,
  baseTableColumns: 642,
  views: 1,
  viewColumns: 8,
  publicGameRewardsView: "kuro_public_game_rewards",
  rlsEnabledTables: 89,
  rlsPolicies: 136,
  indexes: 257,
  foreignKeys: 150,
  primaryKeyConstraints: 89,
  primaryKeyColumns: 117,
  uniqueConstraints: 17,
  checkConstraints: 197,
  sqlRoutines: 92,
  userTriggers: 119
});

async function requireMigrationAdmin(request, env) {
  const authorization = request.headers.get("authorization") || "";
  if (!/^Bearer\s+\S+/i.test(authorization)) {
    return json({ error: "管理者ログインが必要です。" }, 401);
  }

  let gateResponse;
  try {
    gateResponse = await runKuroD1SecurityGate(
      request, env, authorization, "admin", request.headers.get("CF-Connecting-IP"), "https://kurolab.cc.cd"
    );
  } catch (_) {
    return json({ error: "管理者権限の確認サービスに接続できません。" }, 503);
  }

  const gateResult = await gateResponse.json().catch(() => ({}));
  if (!gateResponse.ok || gateResult?.allowed !== true) {
    const status = gateResponse.status >= 500 ? 503 : (gateResponse.status === 401 ? 401 : 403);
    return json({ error: gateResult?.message || "管理者権限がありません。" }, status);
  }
  return null;
}

async function handleMigrationHealth(request, env) {
  if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);

  const adminError = await requireMigrationAdmin(request, env);
  if (adminError) return adminError;

  const database = env?.KURO_MIGRATION_DB;
  if (!database) return json({ error: "D1 migration database binding is unavailable." }, 503);

  try {
    const manifestResult = await database.prepare(
      "SELECT table_name, copied_rows, source_row_estimate, copied_at FROM __kuro_schema_manifest ORDER BY table_name"
    ).all();
    const manifest = Array.isArray(manifestResult?.results) ? manifestResult.results : [];
    if (!manifest.length || manifest.length > 120) {
      return json({ error: "D1 migration manifest is missing or invalid." }, 503);
    }

    let actualRows = 0;
    const mismatches = [];
    for (let offset = 0; offset < manifest.length; offset += 20) {
      const batch = manifest.slice(offset, offset + 20);
      const statements = batch.map(row => {
        const tableName = String(row.table_name || "");
        if (!/^[a-z][a-z0-9_]*$/.test(tableName)) {
          throw new Error("Invalid table name in migration manifest");
        }
        return database.prepare('SELECT COUNT(*) AS row_count FROM "' + tableName + '"');
      });
      const results = await database.batch(statements);
      for (let index = 0; index < batch.length; index++) {
        const expected = Number(batch[index].copied_rows || 0);
        const actual = Number(results[index]?.results?.[0]?.row_count || 0);
        actualRows += actual;
        if (actual !== expected) {
          mismatches.push({ table: batch[index].table_name, expected, actual });
        }
      }
    }

    const copiedRows = manifest.reduce((sum, row) => sum + Number(row.copied_rows || 0), 0);
    const estimateVariance = manifest
      .filter(row => Number(row.source_row_estimate || 0) !== Number(row.copied_rows || 0))
      .map(row => ({
        table: row.table_name,
        sourceEstimate: Number(row.source_row_estimate || 0),
        copiedRows: Number(row.copied_rows || 0)
      }));
    const copiedAt = manifest.map(row => String(row.copied_at || "")).filter(Boolean).sort();

    return json({
      ready: true,
      database: "kuro-migration-copy",
      mode: "read-only-diagnostics",
      productionDatabaseUnchanged: true,
      manifestTableCount: manifest.length,
      manifestCopiedRows: copiedRows,
      actualCopiedRows: actualRows,
      mismatchCount: mismatches.length,
      mismatches: mismatches.slice(0, 20),
      sourceEstimateVarianceCount: estimateVariance.length,
      sourceEstimateVariance: estimateVariance,
      firstCopiedAt: copiedAt[0] || null,
      lastCopiedAt: copiedAt[copiedAt.length - 1] || null,
      d1WritesPerformed: false
    });
  } catch (error) {
    console.error("KURO D1 migration diagnostics failed", error?.message || error);
    return json({ error: "D1コピーの整合性検査に失敗しました。" }, 503);
  }
}

async function handleMigrationStructure(request, env) {
  if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);

  const adminError = await requireMigrationAdmin(request, env);
  if (adminError) return adminError;

  const database = env?.KURO_MIGRATION_DB;
  if (!database) return json({ error: "D1 migration database binding is unavailable." }, 503);

  try {
    const result = await database.prepare(`
      SELECT
        (SELECT COUNT(*) FROM __kuro_schema_manifest) AS manifest_table_count,
        (SELECT COUNT(*) FROM sqlite_master s
          JOIN __kuro_schema_manifest m ON m.table_name = s.name
          WHERE s.type = 'table') AS actual_table_count,
        (SELECT COUNT(*) FROM __kuro_schema_manifest m, pragma_table_info(m.table_name)) AS column_count,
        (SELECT COALESCE(SUM(
          (SELECT COUNT(*) FROM pragma_table_info(m.table_name) WHERE pk > 0)
        ), 0) FROM __kuro_schema_manifest m) AS primary_key_columns,
        (SELECT COUNT(*) FROM sqlite_master s
          JOIN __kuro_schema_manifest m ON m.table_name = s.tbl_name
          WHERE s.type = 'index') AS index_count,
        (SELECT COUNT(*) FROM __kuro_schema_manifest m, pragma_foreign_key_list(m.table_name)) AS foreign_key_count,
        (SELECT COUNT(*) FROM sqlite_master s
          JOIN __kuro_schema_manifest m ON m.table_name = s.tbl_name
          WHERE s.type = 'trigger') AS trigger_count,
        (SELECT COUNT(*) FROM sqlite_master WHERE type = 'view') AS view_count,
        (SELECT COUNT(*) FROM pragma_table_info('kuro_public_game_rewards')) AS public_game_rewards_view_columns
    `).first();

    if (!result) return json({ error: "D1構造情報を取得できませんでした。" }, 503);

    const d1 = {
      tables: Number(result.actual_table_count || 0),
      manifestTables: Number(result.manifest_table_count || 0),
      missingTables: Math.max(0, Number(result.manifest_table_count || 0) - Number(result.actual_table_count || 0)),
      columns: Number(result.column_count || 0),
      primaryKeyColumns: Number(result.primary_key_columns || 0),
      indexes: Number(result.index_count || 0),
      foreignKeys: Number(result.foreign_key_count || 0),
      triggers: Number(result.trigger_count || 0),
      views: Number(result.view_count || 0),
      viewColumns: Number(result.public_game_rewards_view_columns || 0)
    };

    const baseline = KURO_POSTGRES_SCHEMA_BASELINE;
    const parity = {
      tablesCountMatch: d1.tables === baseline.baseTables && d1.missingTables === 0,
      columnsCountMatch: d1.columns === baseline.baseTableColumns,
      primaryKeyColumnCountMatch: d1.primaryKeyColumns === baseline.primaryKeyColumns,
      viewCountMatch: d1.views === baseline.views,
      viewColumnCountMatch: d1.viewColumns === baseline.viewColumns
    };

    return json({
      ready: true,
      mode: "read-only-structure-audit",
      sourceSnapshot: baseline,
      d1,
      parity,
      migrationReadiness: {
        cutoverAllowed: false,
        status: "not-ready",
        reason: "基本テーブル・列・主キー列と公開ゲーム報酬ビューは確認済みですが、認可・外部キー・トリガー・SQLルーチン・制約の置換が未完了です。本番アクセスはSupabaseのまま維持してください。",
        remainingTasks: [
          "RLSポリシー136件をAPI単位で棚卸しし、Worker側の所有者確認・権限検証へ置き換える",
          "外部キー制約150件をD1で再現するか、Workerのトランザクション内で参照整合性を検証する",
          "ユーザー定義トリガー119件の呼び出し元と副作用を調べ、必要な処理をWorkerへ移植する",
          "SQLルーチン92件の利用状況を確認し、必要なRPC処理だけをWorkerへ移植する",
          "インデックス257件とD1側82件をクエリ用途ごとに照合し、D1向けに再設計する",
          "UNIQUE制約17件とCHECK制約197件をテーブル定義と照合し、必要な整合性検証をD1またはWorkerで再現する"
        ]
      },
      d1WritesPerformed: false
    });
  } catch (error) {
    console.error("KURO D1 migration structure audit failed", error?.message || error);
    return json({ error: "D1構造監査に失敗しました。" }, 503);
  }
}

const KURO_LEVEL_XP_SOURCE_THRESHOLDS = Object.freeze([
  { level: 1, requiredXp: 0 },
  { level: 2, requiredXp: 80 },
  { level: 3, requiredXp: 200 },
  { level: 4, requiredXp: 500 },
  { level: 5, requiredXp: 800 },
  { level: 6, requiredXp: 1200 },
  { level: 7, requiredXp: 1600 },
  { level: 8, requiredXp: 2100 },
  { level: 9, requiredXp: 2600 },
  { level: 10, requiredXp: 3000 }
]);

const KURO_LEVEL_XP_SOURCE_CASES = Object.freeze([
  { xp: 0, expectedLevel: 1 },
  { xp: 1, expectedLevel: 1 },
  { xp: 100, expectedLevel: 2 },
  { xp: 1000, expectedLevel: 5 },
  { xp: 10000, expectedLevel: 12 },
  { xp: 50000, expectedLevel: 23 },
  { xp: 100000, expectedLevel: 32 },
  { xp: 500000, expectedLevel: 70 },
  { xp: 1000000, expectedLevel: 99 },
  { xp: 10000000, expectedLevel: 315 }
]);

function migrationLevelXpRequired(levelValue, thresholds) {
  const level = Math.max(1, Math.min(10000, Math.trunc(Number(levelValue) || 1)));
  const rows = Array.isArray(thresholds) ? thresholds : [];
  const exact = rows.find(row => Number(row.level) === level);
  if (exact) return Number(exact.required_xp ?? exact.requiredXp ?? 0);

  const highest = rows.reduce((best, row) => (
    Number(row.level) > Number(best?.level || 0) ? row : best
  ), null);
  const baseLevel = Math.max(1, Math.trunc(Number(highest?.level) || 10));
  const baseXp = Math.max(0, Number(highest?.required_xp ?? highest?.requiredXp ?? 10000));
  const n = Math.max(level - baseLevel, 0);
  return baseXp + 2000 * n + 100 * n * (n + 1);
}

function migrationLevelForXp(xpValue, thresholds) {
  const xp = Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.trunc(Number(xpValue) || 0)));
  const rows = Array.isArray(thresholds) ? thresholds : [];
  let level = rows.reduce((best, row) => (
    Number(row.required_xp ?? row.requiredXp) <= xp
      ? Math.max(best, Number(row.level) || 1)
      : best
  ), 1);
  while (level < 10000 && xp >= migrationLevelXpRequired(level + 1, rows)) {
    level += 1;
  }
  return level;
}

async function handleMigrationLevelPreview(request, env) {
  if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);

  const adminError = await requireMigrationAdmin(request, env);
  if (adminError) return adminError;

  const database = env?.KURO_MIGRATION_DB;
  if (!database) return json({ error: "D1 migration database binding is unavailable." }, 503);

  try {
    const result = await database.prepare(
      "SELECT level, required_xp FROM kuro_level_thresholds ORDER BY level"
    ).all();
    const thresholds = Array.isArray(result?.results) ? result.results : [];
    if (!thresholds.length || thresholds.length > 10000) {
      return json({ error: "D1レベル閾値データがありません。" }, 503);
    }

    const cases = KURO_LEVEL_XP_SOURCE_CASES.map(test => {
      const actualLevel = migrationLevelForXp(test.xp, thresholds);
      return {
        xp: test.xp,
        expectedLevel: test.expectedLevel,
        actualLevel,
        passed: actualLevel === test.expectedLevel
      };
    });
    const requiredCases = [1, 2, 10, 11, 12, 15, 20].map(level => ({
      level,
      requiredXp: migrationLevelXpRequired(level, thresholds)
    }));
    const thresholdParity = thresholds.length === KURO_LEVEL_XP_SOURCE_THRESHOLDS.length &&
      KURO_LEVEL_XP_SOURCE_THRESHOLDS.every(expected =>
        thresholds.some(actual =>
          Number(actual.level) === expected.level &&
          Number(actual.required_xp) === expected.requiredXp
        )
      );
    const passed = thresholdParity && cases.every(test => test.passed);

    return json({
      ready: true,
      mode: "read-only-level-routine-port-preview",
      migratedRoutines: ["kuro_level_xp_required", "kuro_level_for_xp"],
      thresholdCount: thresholds.length,
      thresholdParity,
      testCaseCount: cases.length,
      passedCaseCount: cases.filter(test => test.passed).length,
      cases,
      requiredCases,
      parity: passed,
      productionRoutingChanged: false,
      d1WritesPerformed: false
    });
  } catch (error) {
    console.error("KURO D1 level routine preview failed", error?.message || error);
    return json({ error: "レベル計算の移植検証に失敗しました。" }, 503);
  }
}

function validKuroPublicUserId(value) {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

const KURO_RANKING_TICTACTOE_ID = "2dbd6773-2684-4f00-973e-c46acbc348e7";
const KURO_RANKING_UNON_ID = "faa155cb-2143-4361-9a96-dc759d334e46";
const KURO_RANKING_DAIFUGO_ID = "2eb37847-1b7e-43e4-ad98-901d5b830ac4";
const KURO_RANKING_WEREWOLF_ID = "903a4c45-37bb-4a4b-a259-a5a8245de998";
const KURO_RANKING_SEVENS_ID = "4ccccb72-d5db-4098-a7d4-1c28a0755e7b";
const KURO_RANKING_NUMBER_ID = "bb466662-5423-48e6-bbcc-d19da50ba818";
const KURO_RANKING_PRIME_ID = "79c9921a-d57a-45b1-8271-1ee7042801dc";
const KURO_RANKING_SUSHI_ID = "5c1e658b-f6d3-412a-8b97-61d2c0457e95";

function rankingUser(row) {
  const username = String(row.username || "プレイヤー");
  return {
    kuroId: row.kuro_id ? String(row.kuro_id) : null,
    username,
    display_name: username,
    avatar_url: row.avatar_url == null ? null : String(row.avatar_url)
  };
}

function rankingScore(row, index, mode, metric, extra = {}) {
  return {
    rank: index + 1,
    userId: String(row.user_id),
    score: Number(row.score) || 0,
    mode,
    metric,
    createdAt: row.created_at || row.updated_at || null,
    ...extra,
    user: rankingUser(row)
  };
}

function parseKuroD1JsonArray(value) {
  if (Array.isArray(value)) return value;
  if (typeof value !== "string" || !value.trim()) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}


const KURO_D1_ONLINE_NATIVE_GAMES = new Set([
  "faa155cb-2143-4361-9a96-dc759d334e46",
  "903a4c45-37bb-4a4b-a259-a5a8245de998",
  "2eb37847-1b7e-43e4-ad98-901d5b830ac4",
  "4ccccb72-d5db-4098-a7d4-1c28a0755e7b"
]);

function parseKuroD1OnlineJson(value, fallback = null) {
  if (value === null || value === undefined || value === "") return fallback;
  if (typeof value === "object") return value;
  if (typeof value !== "string") return fallback;
  try { return JSON.parse(value); } catch (_) { return fallback; }
}

async function getKuroD1OnlineRoomMembers(db, roomId, includeInactive = false) {
  const cutoff = new Date(Date.now() - 90000).toISOString();
  const query = "SELECT m.user_id,m.joined_at,p.kuro_id,p.username,p.display_name,p.avatar_url " +
    "FROM game_online_room_members m LEFT JOIN profiles p ON p.id=m.user_id " +
    "WHERE m.room_id=? " + (includeInactive ? "" : "AND (m.last_seen_at>=? OR m.user_id=?) ") +
    "ORDER BY m.joined_at ASC,m.user_id ASC";
  const rows = await db.prepare(query).bind(...(includeInactive ? [roomId] : [roomId, cutoff, KURO_AI_PLAYER_ID])).all();
  const members = (Array.isArray(rows?.results) ? rows.results : []).map(row => {
    const hasProfile = !!row.username;
    const suffix = String(row.user_id || "").replace(/-/g, "").slice(0, 4).toUpperCase();
    const fallback = "旧ゲスト-" + suffix;
    return {
      userId: String(row.user_id || ""),
      joinedAt: row.joined_at || null,
      user: {
        kuroId: row.kuro_id || null,
        username: row.username || fallback,
        display_name: row.display_name || row.username || fallback,
        avatar_url: row.avatar_url || null,
        cosmetics: {},
        isGuest: !hasProfile
      }
    };
  });

  const ids = members.map(member => member.userId).filter(Boolean);
  if (ids.length) {
    try {
      const url = "https://kurolab.cc.cd/api/kuro-economy/public-cosmetics?userIds=" + encodeURIComponent(ids.join(","));
      const response = await fetch(url, { headers: { "Accept": "application/json" }, signal: AbortSignal.timeout(5000) });
      const data = response.ok ? await response.json() : null;
      if (data?.users && typeof data.users === "object") {
        for (const member of members) member.user.cosmetics = data.users[member.userId] || {};
      }
    } catch (error) {
      console.warn("KURO D1 room cosmetics lookup failed", error?.message || error);
    }
  }
  return members;
}

const KURO_SHARED_WORLD_GAME_ID = "d5cb7d40-5c7e-4b41-a2a6-f0db55a87b7d";
const KURO_SHARED_WORLD_ROOM_ID = "a7f30000-3d00-4c00-9000-000000000001";
const KURO_SHARED_WORLD_MAX_PLAYERS = 35;
const KURO_SHARED_WORLD_BLOCK_LIMIT = 160 * 160 * 32;

async function removeKuroD1OnlineRoomMember(db, roomId, userId) {
  if (roomId === KURO_SHARED_WORLD_ROOM_ID) {
    const results = await db.batch([
      db.prepare("DELETE FROM game_online_room_members WHERE room_id=? AND user_id=?").bind(roomId, userId),
      db.prepare("UPDATE game_online_rooms SET player_count=(SELECT COUNT(*) FROM game_online_room_members WHERE room_id=?),status='waiting',host_user_id=CASE WHEN EXISTS(SELECT 1 FROM game_online_room_members WHERE room_id=?) THEN CASE WHEN host_user_id IN (SELECT user_id FROM game_online_room_members WHERE room_id=?) THEN host_user_id ELSE (SELECT user_id FROM game_online_room_members WHERE room_id=? ORDER BY joined_at ASC,user_id ASC LIMIT 1) END ELSE NULL END WHERE id=?").bind(roomId, roomId, roomId, roomId, roomId)
    ]);
    return Number(results?.[0]?.meta?.changes || 0) > 0;
  }
  const statements = [
    db.prepare("DELETE FROM game_online_room_members WHERE room_id=? AND user_id=?").bind(roomId, userId),
    db.prepare("DELETE FROM game_sevens_room_votes WHERE room_id=? AND user_id=?").bind(roomId, userId),
    db.prepare(
      "UPDATE game_online_rooms SET " +
      "player_count=(SELECT COUNT(*) FROM game_online_room_members WHERE room_id=?), " +
      "status=CASE WHEN NOT EXISTS(SELECT 1 FROM game_online_room_members WHERE room_id=?) THEN 'closed' ELSE status END, " +
      "host_user_id=CASE WHEN host_user_id=? AND EXISTS(SELECT 1 FROM game_online_room_members WHERE room_id=?) " +
      "THEN (SELECT user_id FROM game_online_room_members WHERE room_id=? ORDER BY joined_at ASC,user_id ASC LIMIT 1) " +
      "ELSE host_user_id END WHERE id=?"
    ).bind(roomId, roomId, userId, roomId, roomId, roomId),
    db.prepare(
      "DELETE FROM game_online_matchmaking WHERE room_id=? " +
      "AND NOT EXISTS(SELECT 1 FROM game_online_room_members WHERE room_id=?)"
    ).bind(roomId, roomId),
    // Drop the departed member's D1 reservation as well, so a stale room heartbeat
    // cannot leave a ghost player in the next matchmaking status response.
    db.prepare(
      "DELETE FROM kuro_d1_matchmaking_queue WHERE game_id=(SELECT game_id FROM game_online_rooms WHERE id=? LIMIT 1) " +
      "AND room_id=? AND user_id=?"
    ).bind(roomId, roomId, userId),
    db.prepare(
      "DELETE FROM game_sevens_room_votes WHERE room_id=? " +
      "AND EXISTS(SELECT 1 FROM game_online_rooms WHERE id=? AND status='waiting')"
    ).bind(roomId, roomId)
  ];
  const results = await db.batch(statements);
  return Number(results?.[0]?.meta?.changes || 0) > 0;
}


const KURO_AI_ALLOWED_DIFFICULTIES = new Set(["easy", "normal", "hard", "expert"]);

async function addKuroD1AiOpponent(database, gameId, roomId, hostUserId, runtimeSettings) {
  const daifugoGameId = "2eb37847-1b7e-43e4-ad98-901d5b830ac4";
  const sevensGameId = "4ccccb72-d5db-4098-a7d4-1c28a0755e7b";
  if (![daifugoGameId, sevensGameId].includes(gameId)) {
    return { error: "ai_game_not_supported", status: 404 };
  }
  if (!validKuroPublicUserId(roomId) || !validKuroPublicUserId(hostUserId)) {
    return { error: "invalid_room_id", status: 400 };
  }

  const room = await database.prepare(
    "SELECT id,game_id,host_user_id,max_players,player_count,status,game_data " +
    "FROM game_online_rooms WHERE id=? AND game_id=? LIMIT 1"
  ).bind(roomId, gameId).first();
  if (!room) return { error: "room_not_found", status: 404 };
  if (String(room.host_user_id || "") !== hostUserId) return { error: "host_required", status: 403 };
  if (room.status !== "waiting") return { error: "room_not_waiting", status: 409 };

  const memberRows = await database.prepare(
    "SELECT user_id FROM game_online_room_members WHERE room_id=? ORDER BY joined_at,user_id"
  ).bind(roomId).all();
  const members = Array.isArray(memberRows?.results) ? memberRows.results : [];
  if (members.some(row => String(row.user_id) === KURO_AI_PLAYER_ID)) {
    const existing = await database.prepare(
      "SELECT game_data FROM game_online_rooms WHERE id=? AND game_id=? LIMIT 1"
    ).bind(roomId, gameId).first();
    const metadata = parseKuroD1OnlineJson(existing?.game_data, {});
    return {
      ok: true,
      alreadyAdded: true,
      aiOpponent: {
        userId: KURO_AI_PLAYER_ID,
        displayName: "KURO AI",
        difficulty: KURO_AI_ALLOWED_DIFFICULTIES.has(metadata?.kuroAi?.difficulty)
          ? metadata.kuroAi.difficulty : "normal",
      },
      source: "cloudflare-d1",
    };
  }
  if (!members.some(row => String(row.user_id) === hostUserId)) {
    return { error: "room_membership_required", status: 403 };
  }

  const gameLimit = 4;
  const configuredLimit = Math.max(2, Math.min(gameLimit, Number(room.max_players) || gameLimit));
  if (members.length >= configuredLimit) {
    return { error: "room_full", status: 409 };
  }

  const gameSettings = getKuroAiGameSettings(runtimeSettings, gameId);
  if (gameSettings.enabled !== true) return { error: "ai_disabled", status: 403 };
  const currentAiCount = members.filter(row =>
    String(row.user_id) === KURO_AI_PLAYER_ID || isKuroAiReleasePlayerId(String(row.user_id))
  ).length;
  if (currentAiCount >= gameSettings.maxAiPerRoom) {
    return { error: "ai_per_room_limit", status: 409 };
  }
  const reservation = await reserveKuroAiRoom(database, gameId, roomId, runtimeSettings);
  if (!reservation.ok) return { error: "ai_limit_reached", status: 429, limit: reservation };
  const difficulty = gameSettings.difficulty;
  const now = new Date().toISOString();
  try {
    const existingData = parseKuroD1OnlineJson(room.game_data, {});
    const nextData = {
      ...(existingData && typeof existingData === "object" && !Array.isArray(existingData) ? existingData : {}),
      ...(gameId === daifugoGameId ? {
        kind: "daifugo-random-match",
        phase: "ready",
        rules: existingData?.rules && typeof existingData.rules === "object" ? existingData.rules : {},
      } : {}),
      kuroAi: {
        enabled: true,
        aiId: "kuro-ai-main",
        playerId: KURO_AI_PLAYER_ID,
        difficulty,
        addedBy: hostUserId,
        addedAt: now,
      },
    };

    await database.prepare(
      "INSERT OR IGNORE INTO profiles(" +
      "id,username,display_name,bio,avatar_url,created_at,updated_at,official_follow_initialized,kuro_id" +
      ") VALUES(?,?,?,?,NULL,?,?,1,?)"
    ).bind(
      KURO_AI_PLAYER_ID, "kuro_ai_main", "KURO AI",
      "KURO GAMESの対戦用システムAIアカウント", now, now, "KURO-AI"
    ).run();

    const statements = [
      database.prepare(
        "INSERT OR IGNORE INTO game_online_room_members(room_id,user_id,joined_at,last_seen_at) VALUES(?,?,?,?)"
      ).bind(roomId, KURO_AI_PLAYER_ID, now, now),
      database.prepare(
        "UPDATE game_online_rooms SET player_count=(SELECT COUNT(*) FROM game_online_room_members WHERE room_id=?)," +
        "max_players=MIN(max_players,?),game_data=?,game_data_updated_at=? " +
        "WHERE id=? AND game_id=? AND status='waiting' AND host_user_id=?"
      ).bind(roomId, configuredLimit, JSON.stringify(nextData), now, roomId, gameId, hostUserId),
    ];

    if (gameId === sevensGameId) {
      statements.push(database.prepare(
        "INSERT INTO game_sevens_room_votes(room_id,user_id,ready,start_vote,updated_at) VALUES(?,?,1,1,?) " +
        "ON CONFLICT(room_id,user_id) DO UPDATE SET ready=1,start_vote=1,updated_at=excluded.updated_at"
      ).bind(roomId, KURO_AI_PLAYER_ID, now));
    } else {
      statements.push(database.prepare(
        "INSERT INTO game_daifugo_room_ready(room_id,game_id,user_id,is_ready,updated_at) VALUES(?,?,?,1,?) " +
        "ON CONFLICT(room_id,user_id) DO UPDATE SET is_ready=1,updated_at=excluded.updated_at"
      ).bind(roomId, gameId, KURO_AI_PLAYER_ID, now));
    }

    const result = await database.batch(statements);
    if (Number(result?.[1]?.meta?.changes || 0) !== 1) {
      await releaseKuroAiRoom(database, gameId, roomId);
      return { error: "ai_join_conflict", status: 409 };
    }
    return {
      ok: true,
      alreadyAdded: false,
      aiOpponent: { userId: KURO_AI_PLAYER_ID, displayName: "KURO AI", difficulty },
      source: "cloudflare-d1",
    };
  } catch (error) {
    await releaseKuroAiRoom(database, gameId, roomId).catch(() => {});
    throw error;
  }
}

const KURO_AI_RELEASE_ID_PREFIX = "00000000-0000-4000-8000-";

function isKuroAiReleasePlayerId(value) {
  return typeof value === "string" && value.startsWith(KURO_AI_RELEASE_ID_PREFIX);
}

async function attachKuroAiReleaseParticipants(database, gameId, roomId, playerIds, now = new Date().toISOString()) {
  const ids = Array.isArray(playerIds) ? playerIds.filter(isKuroAiReleasePlayerId) : [];
  if (!ids.length) return [];
  const placeholders = ids.map(() => "?").join(",");
  const result = await database.prepare(
    "SELECT b.user_id,b.job_id,b.difficulty,b.test_mode,b.status FROM kuro_ai_release_bots b " +
    "JOIN kuro_ai_release_jobs j ON j.id=b.job_id " +
    "WHERE b.game_id=? AND b.user_id IN (" + placeholders + ") AND b.status IN ('waiting','matched') AND j.status='active'"
  ).bind(gameId, ...ids).all();
  const bots = Array.isArray(result?.results) ? result.results : [];
  if (!bots.length) return [];
  const runtime = await readKuroAiRuntimeSettings(database);
  const gameSettings = getKuroAiGameSettings(runtime, gameId);
  if (gameSettings.enabled !== true) throw Object.assign(new Error("ai_disabled"), { status: 409 });
  if (bots.length > gameSettings.maxAiPerRoom) {
    throw Object.assign(new Error("ai_per_room_limit"), { status: 409 });
  }
  const reservation = await reserveKuroAiRoom(database, gameId, roomId, runtime);
  if (!reservation.ok) throw Object.assign(new Error("ai_limit_reached"), { status: 429 });
  const room = await database.prepare(
    "SELECT game_data FROM game_online_rooms WHERE id=? AND game_id=? LIMIT 1"
  ).bind(roomId, gameId).first();
  const current = parseKuroD1OnlineJson(room?.game_data, {});
  const metadata = current && typeof current === "object" && !Array.isArray(current) ? current : {};
  const descriptors = bots.map(bot => ({
    playerId: String(bot.user_id),
    jobId: String(bot.job_id),
    difficulty: KURO_AI_ALLOWED_DIFFICULTIES.has(bot.difficulty) ? bot.difficulty : "normal",
    testMode: Number(bot.test_mode) === 1,
  }));
  metadata.kuroAiPlayers = descriptors;
  metadata.kuroAiTestMode = descriptors.some(bot => bot.testMode);
  const statements = [
    database.prepare(
      "UPDATE game_online_rooms SET game_data=?,game_data_updated_at=? WHERE id=? AND game_id=?"
    ).bind(JSON.stringify(metadata), now, roomId, gameId),
    database.prepare(
      "UPDATE kuro_ai_release_bots SET status='matched',room_id=?,updated_at=? " +
      "WHERE game_id=? AND user_id IN (" + placeholders + ") AND status IN ('waiting','matched')"
    ).bind(roomId, now, gameId, ...ids),
  ];
  if (gameId === "4ccccb72-d5db-4098-a7d4-1c28a0755e7b") {
    for (const bot of bots) {
      statements.push(database.prepare(
        "INSERT INTO game_sevens_room_votes(room_id,user_id,ready,start_vote,updated_at) VALUES(?,?,1,1,?) " +
        "ON CONFLICT(room_id,user_id) DO UPDATE SET ready=1,start_vote=1,updated_at=excluded.updated_at"
      ).bind(roomId, bot.user_id, now));
    }
  } else if (gameId === "2eb37847-1b7e-43e4-ad98-901d5b830ac4") {
    for (const bot of bots) {
      statements.push(database.prepare(
        "INSERT INTO game_daifugo_room_ready(room_id,game_id,user_id,is_ready,updated_at) VALUES(?,?,?,1,?) " +
        "ON CONFLICT(room_id,user_id) DO UPDATE SET is_ready=1,updated_at=excluded.updated_at"
      ).bind(roomId, gameId, bot.user_id, now));
    }
  }
  await database.batch(statements);
  return descriptors;
}

async function runKuroD1AiTurns(database, gameId, roomId) {
  const startedAt = Date.now();
  let aiRuntime;
  try { aiRuntime = await readKuroAiRuntimeSettings(database); }
  catch (_) {
    await recordKuroAiRuntimeMetric(database, gameId, {
      status: "error", errorCode: "AI_SETTINGS_UNAVAILABLE", durationMs: Date.now() - startedAt
    });
    return { status: "disabled", actions: [], error: "AI_SETTINGS_UNAVAILABLE" };
  }
  if (aiRuntime.emergencyStop === true) return { status: "disabled", actions: [], emergencyStop: true };
  const room = await database.prepare(
    "SELECT game_data,status FROM game_online_rooms WHERE id=? AND game_id=? LIMIT 1"
  ).bind(roomId, gameId).first();
  const metadata = parseKuroD1OnlineJson(room?.game_data, {});
  if (room?.status === "closed") return { status: "disabled", actions: [] };

  const isSevens = gameId === "4ccccb72-d5db-4098-a7d4-1c28a0755e7b";
  const isDaifugo = gameId === "2eb37847-1b7e-43e4-ad98-901d5b830ac4";
  if (!isSevens && !isDaifugo) return { status: "unsupported", actions: [] };

  const memberRows = await database.prepare(
    "SELECT user_id FROM game_online_room_members WHERE room_id=? ORDER BY joined_at,user_id"
  ).bind(roomId).all();
  const memberIds = (Array.isArray(memberRows?.results) ? memberRows.results : []).map(row => String(row.user_id));
  const releaseIds = memberIds.filter(isKuroAiReleasePlayerId);
  const fixedPresent = memberIds.includes(KURO_AI_PLAYER_ID);
  if (!fixedPresent && !releaseIds.length) return { status: "disabled", actions: [] };

  const configs = [];
  if (fixedPresent) {
    const storedConfig = metadata && typeof metadata === "object" ? metadata.kuroAi : null;
    configs.push({
      playerId: KURO_AI_PLAYER_ID,
      difficulty: KURO_AI_ALLOWED_DIFFICULTIES.has(storedConfig?.difficulty) ? storedConfig.difficulty : "normal",
      release: false,
    });
  }
  if (releaseIds.length) {
    const placeholders = releaseIds.map(() => "?").join(",");
    const rows = await database.prepare(
      "SELECT user_id,difficulty,test_mode FROM kuro_ai_release_bots WHERE game_id=? AND user_id IN (" + placeholders + ")"
    ).bind(gameId, ...releaseIds).all();
    for (const row of Array.isArray(rows?.results) ? rows.results : []) {
      configs.push({
        playerId: String(row.user_id),
        difficulty: KURO_AI_ALLOWED_DIFFICULTIES.has(row.difficulty) ? row.difficulty : "normal",
        release: true,
      });
    }
  }
  if (!configs.length) return { status: "disabled", actions: [] };
  if (await isKuroAiCircuitOpen(database, gameId)) {
    return { status: "circuit_open", actions: [], retryAfterMs: 60000 };
  }

  const now = new Date().toISOString();
  await database.batch(configs.map(config => database.prepare(
    "UPDATE game_online_room_members SET last_seen_at=? WHERE room_id=? AND user_id=?"
  ).bind(now, roomId, config.playerId)));
  await database.prepare(
    "UPDATE kuro_ai_release_bots SET status='playing',room_id=?,updated_at=? WHERE game_id=? AND room_id=? AND status='matched'"
  ).bind(roomId, now, gameId, roomId).run();

  try {
    if (room.status === "playing") await setKuroAiRoomStatus(database, gameId, roomId, "playing");
    const allActions = [];
    let lastActionResult = null;
    let finalStatus = "not_ai_turn";
    // A room can contain up to three AI seats; pass the turn between bots without
    // requiring a separate client connection for each synthetic participant.
    for (let pass = 0; pass < 4; pass++) {
      let progressed = false;
      for (const config of configs) {
        const result = await runKuroAiD1TurnLoop({
          gameId,
          roomId,
          playerId: config.playerId,
          difficulty: config.difficulty,
          maxActions: 1,
          loadState: async () => isSevens
            ? runKuroD1SevensGameAction(database, config.playerId, "sevens_game_state", { roomId })
            : runKuroD1DaifugoGameAction(database, config.playerId, "daifugo_state", { roomId }),
          submitAction: async ({ action }) => isSevens
            ? runKuroD1SevensGameAction(database, config.playerId, "sevens_game_action", {
                roomId, gameAction: action.type, suit: action.suit, rank: action.rank,
              })
            : runKuroD1DaifugoGameAction(database, config.playerId, "daifugo_action", {
                roomId, gameAction: action.type,
                cardIds: Array.isArray(action.cardIds) ? action.cardIds : [],
                actionId: crypto.randomUUID(),
              }),
        });
        if (Array.isArray(result.actions) && result.actions.length) {
          progressed = true;
          allActions.push(...result.actions);
        }
        if (result.lastActionResult) {
          lastActionResult = result.lastActionResult;
          // maxActions=1 returns immediately after the final move. A follow-up
          // loadState cannot run because the completed room is already closed.
          // Use the authoritative completion payload to finalize bot jobs now.
          if (Array.isArray(lastActionResult.completedResults) && lastActionResult.completedResults.length > 0) {
            finalStatus = "finished";
            break;
          }
        }
        finalStatus = result.status || finalStatus;
        if (result.status === "finished") break;
      }
      if (!progressed || finalStatus === "finished") break;
    }
    if (finalStatus === "finished" || ["finished", "closed"].includes(String(room.status))) {
      await database.prepare(
        "UPDATE kuro_ai_release_bots SET status='completed',updated_at=? WHERE game_id=? AND room_id=? AND status IN ('matched','playing')"
      ).bind(new Date().toISOString(), gameId, roomId).run();
      await releaseKuroAiRoom(database, gameId, roomId);
    }
    const metricFailed = ["runner_error", "action_rejected", "state_unavailable"].includes(finalStatus);
    await recordKuroAiRuntimeMetric(database, gameId, {
      status: metricFailed ? "error" : "ok",
      errorCode: metricFailed ? finalStatus : null,
      actionCount: allActions.length,
      durationMs: Date.now() - startedAt
    });
    return { status: finalStatus, actions: allActions, lastActionResult };
  } catch (error) {
    console.error("KURO AI D1 turn runner failed", {
      gameId, roomId, code: error?.code || null, message: String(error?.message || error).slice(0, 180),
    });
    await recordKuroAiRuntimeMetric(database, gameId, {
      status: "error", errorCode: error?.code || "AI_RUNNER_ERROR",
      durationMs: Date.now() - startedAt
    });
    return { status: "runner_error", actions: [], error: error?.code || "AI_RUNNER_ERROR" };
  }
}

async function maintainKuroAiPermanentPools(database, runtime) {
  const gameIds = [
    "4ccccb72-d5db-4098-a7d4-1c28a0755e7b",
    "2eb37847-1b7e-43e4-ad98-901d5b830ac4"
  ];
  const summary = { enabledGames: 0, created: 0, paused: 0, errors: 0 };
  const now = new Date().toISOString();
  for (const gameId of gameIds) {
    try {
      const profile = await database.prepare(
        "SELECT game_id,target_count,difficulty,allow_ai_only,pool_enabled FROM kuro_ai_permanent_pool_settings WHERE game_id=? LIMIT 1"
      ).bind(gameId).first();
      if (!profile) continue;
      const poolEnabled = Number(profile.pool_enabled) === 1 && runtime?.enabled === true && runtime?.emergencyStop !== true &&
        getKuroAiGameSettings(runtime, gameId)?.enabled === true &&
        Number(getKuroAiGameSettings(runtime, gameId)?.maxAiPerRoom || 0) >= 1;
      if (!poolEnabled) {
        const result = await database.prepare(
          "UPDATE kuro_ai_release_jobs SET status='paused',updated_at=? WHERE status='active' AND test_mode=0 AND game_id=? " +
          "AND id IN (SELECT DISTINCT job_id FROM kuro_ai_release_bots WHERE game_id=? AND status='waiting')"
        ).bind(now, gameId, gameId).run();
        summary.paused += Number(result?.meta?.changes || 0);
        continue;
      }
      summary.enabledGames++;
      const target = Math.max(0, Math.min(1000, Math.floor(Number(profile.target_count) || 0)));
      if (!target) continue;
      // Resume paused pool jobs first so their waiting bots can rejoin the queue.
      await database.prepare(
        "UPDATE kuro_ai_release_jobs SET status='active',updated_at=? WHERE status='paused' AND test_mode=0 AND game_id=? " +
        "AND id IN (SELECT DISTINCT job_id FROM kuro_ai_release_bots WHERE game_id=? AND status='waiting')"
      ).bind(now, gameId, gameId).run();
      // The permanent target is the total pool size: waiting + matched + playing.
      // Only jobs created by the pool reconciler count; manual test jobs never affect the target.
      const poolBots = await database.prepare(
        "SELECT COUNT(*) AS active_count FROM kuro_ai_release_bots b JOIN kuro_ai_release_jobs j ON j.id=b.job_id " +
        "WHERE b.game_id=? AND b.status IN ('waiting','matched','playing') " +
        "AND j.status IN ('active','paused') AND j.test_mode=0 AND j.created_by='permanent-pool'"
      ).bind(gameId).first();
      const currentPoolSize = Number(poolBots?.active_count || 0);
      const missing = Math.max(0, target - currentPoolSize);
      if (!missing) continue;
      const count = Math.min(missing, 100);
      const jobId = crypto.randomUUID();
      const difficulty = ["easy","normal","hard","expert"].includes(String(profile.difficulty)) ? String(profile.difficulty) : "normal";
      const allowAiOnly = Number(profile.allow_ai_only) === 1;
      await database.batch([
        database.prepare(
          "INSERT INTO kuro_ai_release_jobs(id,game_id,requested_count,difficulty,test_mode,status,created_by,created_at,updated_at) VALUES(?,?,?,?,0,'active','permanent-pool',?,?,?)"
        ).bind(jobId, gameId, count, difficulty, now, now, now),
        database.prepare("INSERT INTO kuro_ai_release_job_options(job_id,allow_ai_only) VALUES(?,?)").bind(jobId, allowAiOnly ? 1 : 0)
      ]);
      const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
      const botBatch = [];
      for (let index = 0; index < count; index++) {
        const random = new Uint8Array(12);
        crypto.getRandomValues(random);
        const userId = "00000000-0000-4000-8000-" + Array.from(random, byte => byte.toString(16).padStart(2,"0")).join("").slice(0,12);
        const suffix = userId.slice(-4).toUpperCase();
        const label = "KURO AI " + suffix;
        const username = "kuro_ai_" + userId.slice(-12);
        botBatch.push({ userId, label, username });
      }
      for (let offset = 0; offset < botBatch.length; offset += 25) {
        const batch = [];
        for (const bot of botBatch.slice(offset, offset + 25)) {
          batch.push(database.prepare(
            "INSERT INTO profiles(id,username,display_name,bio,avatar_url,created_at,updated_at,official_follow_initialized,kuro_id) VALUES(?,?,?, ?,NULL,?,?,1,?)"
          ).bind(bot.userId, bot.username, bot.label, "KURO GAMESの常備システムAI", now, now, "KAI-" + bot.userId.slice(-6).toUpperCase()));
          batch.push(database.prepare(
            "INSERT INTO kuro_ai_release_bots(user_id,job_id,game_id,status,difficulty,test_mode,created_at,updated_at) VALUES(?,?,?,'waiting',?,0,?,?)"
          ).bind(bot.userId, jobId, gameId, difficulty, now, now));
          batch.push(database.prepare(
            "INSERT INTO kuro_d1_matchmaking_queue(game_id,user_id,status,room_id,created_at,last_seen_at,matched_at,match_rule,acknowledged_at) VALUES(?,?,'waiting',NULL,?,?,NULL,'official',NULL)"
          ).bind(gameId, bot.userId, now, now));
        }
        await database.batch(batch);
      }
      summary.created += count;
    } catch (error) {
      summary.errors++;
      console.error("KURO AI permanent pool maintenance failed", { gameId, message: String(error?.message || error).slice(0,120) });
    }
  }
  return summary;
}

export async function runKuroAiAutonomousMatches(env, runtimeOverride = undefined) {
  const database = env?.KURO_GAME_ONLINE_DB;
  if (!database) return { created: 0, advanced: 0, staleReservationsReleased: 0 };
  let staleReservationsReleased = 0;
  try {
    staleReservationsReleased = await cleanupKuroAiActiveRooms(database);
  } catch (cleanupError) {
    console.error("KURO AI reservation cleanup failed", cleanupError?.message || cleanupError);
  }
  const gameIds = [
    "4ccccb72-d5db-4098-a7d4-1c28a0755e7b",
    "2eb37847-1b7e-43e4-ad98-901d5b830ac4"
  ];
  const now = new Date().toISOString();
  const humanFreshBefore = new Date(Date.now() - 20000).toISOString();
  let created = 0, advanced = 0;
  let runtime;
  try {
    runtime = runtimeOverride === undefined ? await readKuroAiRuntimeSettings(database, env) : runtimeOverride;
  } catch (_) { return { created, advanced, staleReservationsReleased, unavailable: true }; }
  if (!runtime) return { created, advanced, staleReservationsReleased, unavailable: true };
  if (runtime.emergencyStop === true || runtime.enabled !== true) {
    return { created, advanced, staleReservationsReleased, emergencyStop: runtime.emergencyStop === true, disabled: true };
  }

  const permanentPool = await maintainKuroAiPermanentPools(database, runtime);
  for (const gameId of gameIds) {
    const settings = getKuroAiGameSettings(runtime, gameId);
    const aiLimit = runtime?.enabled === true && settings?.enabled === true
      ? Math.max(0, Math.min(4, Number(settings.maxAiPerRoom) || 0)) : 0;
    if (aiLimit < 2) continue;

    // Do not create AI-only matches while a human is actively waiting.
    const humanWaiting = await database.prepare(
      "SELECT 1 AS found FROM kuro_d1_matchmaking_queue q WHERE q.game_id=? AND q.status='waiting' AND q.last_seen_at>=? " +
      "AND NOT EXISTS(SELECT 1 FROM kuro_ai_release_bots b WHERE b.game_id=q.game_id AND b.user_id=q.user_id) LIMIT 1"
    ).bind(gameId, humanFreshBefore).first();
    if (humanWaiting) continue;

    const testJobFilter = runtime.testReleaseEnabled === true ? "" : "AND j.test_mode=0 ";
    const candidateResult = await database.prepare(
      "SELECT q.user_id,q.created_at FROM kuro_d1_matchmaking_queue q " +
      "JOIN kuro_ai_release_bots b ON b.game_id=q.game_id AND b.user_id=q.user_id AND b.status='waiting' " +
      "JOIN kuro_ai_release_jobs j ON j.id=b.job_id AND j.status='active' " +
      testJobFilter +
      "JOIN kuro_ai_release_job_options o ON o.job_id=j.id AND o.allow_ai_only=1 " +
      "WHERE q.game_id=? AND q.status='waiting' AND q.match_rule='official' " +
      "ORDER BY q.created_at ASC,q.user_id ASC LIMIT ?"
    ).bind(gameId, aiLimit).all();
    const candidates = Array.isArray(candidateResult?.results) ? candidateResult.results : [];
    if (candidates.length < 2) continue;
    const oldest = Date.parse(candidates[0]?.created_at || "");
    if (candidates.length < 4 && (!Number.isFinite(oldest) || Date.now() - oldest < 15000)) continue;

    const playerIds = candidates.map(row => String(row.user_id));
    const roomId = crypto.randomUUID();
    const reserved = await database.prepare(
      "UPDATE kuro_d1_matchmaking_queue SET status='matched',room_id=?,matched_at=?,last_seen_at=?,acknowledged_at=NULL " +
      "WHERE game_id=? AND status='waiting' AND user_id IN (" + playerIds.map(() => "?").join(",") + ")"
    ).bind(roomId, now, now, gameId, ...playerIds).run();
    if (Number(reserved?.meta?.changes || 0) !== playerIds.length) {
      await database.prepare(
        "UPDATE kuro_d1_matchmaking_queue SET status='waiting',room_id=NULL,matched_at=NULL " +
        "WHERE game_id=? AND room_id=? AND status='matched'"
      ).bind(gameId, roomId).run();
      continue;
    }

    try {
      if (gameId === "4ccccb72-d5db-4098-a7d4-1c28a0755e7b") {
        await ensureKuroD1SevensMatchRoom(database, roomId, playerIds, now);
      } else {
        const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
        const random = new Uint8Array(6);
        crypto.getRandomValues(random);
        const roomCode = Array.from(random, byte => alphabet[byte % alphabet.length]).join("");
        const expiresAt = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
        await database.batch([
          database.prepare(
            "INSERT INTO game_online_rooms(id,game_id,room_code,host_user_id,max_players,player_count,status,created_at,expires_at,game_data) " +
            "VALUES(?,?,?,?,4,?,'waiting',?,?,?)"
          ).bind(roomId, gameId, roomCode, playerIds[0], playerIds.length, now, expiresAt,
            JSON.stringify({ kind: "daifugo-random-match", phase: "started", rules: {} })),
          ...playerIds.map(playerId => database.prepare(
            "INSERT INTO game_online_room_members(room_id,user_id,joined_at,last_seen_at) VALUES(?,?,?,?)"
          ).bind(roomId, playerId, now, now))
        ]);
      }
      await attachKuroAiReleaseParticipants(database, gameId, roomId, playerIds, now);
      const started = gameId === "4ccccb72-d5db-4098-a7d4-1c28a0755e7b"
        ? await runKuroD1SevensGameAction(database, playerIds[0], "sevens_game_start", { roomId })
        : await runKuroD1DaifugoGameAction(database, playerIds[0], "daifugo_start", { roomId });
      if (!started?.ok) throw new Error("AI_ONLY_START_FAILED");
      created++;
      for (let pass = 0; pass < 4; pass++) {
        const result = await runKuroD1AiTurns(database, gameId, roomId);
        if (result.status === "finished" || result.status === "runner_error" ||
            result.status === "disabled" || !result.actions?.length) break;
      }
    } catch (error) {
      const errorCode = String(error?.message || error);
      console.error("KURO AI-only match creation failed", {
        gameId, roomId, message: errorCode.slice(0, 160)
      });
      if (errorCode === "ai_limit_reached") {
        // A full active-room quota is temporary: release this reservation and retry later.
        await database.batch([
          database.prepare(
            "UPDATE kuro_ai_release_bots SET status='waiting',room_id=NULL,updated_at=? " +
            "WHERE user_id IN (" + playerIds.map(() => "?").join(",") + ") AND room_id=? AND status='matched'"
          ).bind(now, ...playerIds, roomId),
          database.prepare(
            "UPDATE kuro_d1_matchmaking_queue SET status='waiting',room_id=NULL,matched_at=NULL,acknowledged_at=NULL,last_seen_at=? " +
            "WHERE game_id=? AND room_id=? AND status='matched'"
          ).bind(now, gameId, roomId),
          database.prepare(
            "UPDATE game_online_rooms SET status='closed' WHERE id=? AND game_id=? AND status='waiting'"
          ).bind(roomId, gameId)
        ]).catch(() => {});
        continue;
      }
      await database.batch([
        database.prepare(
          "UPDATE kuro_ai_release_bots SET status='failed',room_id=?,updated_at=? " +
          "WHERE user_id IN (" + playerIds.map(() => "?").join(",") + ") AND status IN ('waiting','matched')"
        ).bind(roomId, now, ...playerIds),
        database.prepare(
          "UPDATE game_online_rooms SET status='closed' WHERE id=? AND game_id=? AND status='waiting'"
        ).bind(roomId, gameId),
        database.prepare("DELETE FROM kuro_d1_matchmaking_queue WHERE game_id=? AND room_id=?").bind(gameId, roomId)
      ]).catch(() => {});
    }
  }

  // Only autonomous all-AI rooms are advanced here. Human-containing matches continue
  // through the normal authenticated gameplay requests.
  let advanceLimit = Math.max(1, Math.min(12, Number(runtime.maxAutonomousAdvancesPerTick) || 12));
  if (runtime.autoThrottleEnabled !== false) {
    try {
      const capacity = await database.prepare(
        "SELECT COUNT(*) AS active_count FROM kuro_ai_active_rooms WHERE reserved_at>=?"
      ).bind(new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()).first();
      const utilization = Math.max(0, Number(capacity?.active_count || 0)) / Math.max(1, Number(runtime.maxConcurrentRooms) || 30);
      if (utilization >= 0.9) advanceLimit = Math.max(1, Math.floor(advanceLimit * 0.25));
      else if (utilization >= 0.75) advanceLimit = Math.max(1, Math.floor(advanceLimit * 0.5));
    } catch (_) {
      // Quota checks in the reservation layer remain authoritative if this metric is unavailable.
    }
  }
  const activeRooms = await database.prepare(
    "SELECT DISTINCT b.game_id,b.room_id FROM kuro_ai_release_bots b " +
    "JOIN kuro_ai_release_jobs j ON j.id=b.job_id " +
    "JOIN kuro_ai_release_job_options o ON o.job_id=j.id AND o.allow_ai_only=1 " +
    "JOIN game_online_rooms r ON r.id=b.room_id AND r.game_id=b.game_id AND r.status='playing' " +
    "WHERE b.status='playing' AND b.room_id IS NOT NULL " +
    (runtime.testReleaseEnabled === true ? "" : "AND j.test_mode=0 ") +
    "AND NOT EXISTS(SELECT 1 FROM game_online_room_members m WHERE m.room_id=r.id " +
      "AND NOT EXISTS(SELECT 1 FROM kuro_ai_release_bots rb WHERE rb.game_id=r.game_id AND rb.user_id=m.user_id)) " +
    "ORDER BY b.updated_at ASC LIMIT ?"
  ).bind(advanceLimit).all();
  for (const room of Array.isArray(activeRooms?.results) ? activeRooms.results : []) {
    try {
      for (let pass = 0; pass < 4; pass++) {
        const result = await runKuroD1AiTurns(database, String(room.game_id), String(room.room_id));
        advanced++;
        if (result.status === "finished" || result.status === "runner_error" ||
            result.status === "disabled" || !result.actions?.length) break;
      }
    } catch (error) {
      console.error("KURO AI-only match advance failed", {
        roomId: room.room_id, message: String(error?.message || error).slice(0, 160)
      });
    }
  }

  await database.prepare(
    "UPDATE kuro_ai_release_jobs SET status='completed',updated_at=? WHERE status='active' " +
    "AND NOT EXISTS(SELECT 1 FROM kuro_ai_release_bots b WHERE b.job_id=kuro_ai_release_jobs.id " +
    "AND b.status IN ('waiting','matched','playing'))"
  ).bind(now).run();
  return { created, advanced, staleReservationsReleased, permanentPool };
}

async function handleKuroD1OnlineRoom(request, env) {
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const contentLength = Number(request.headers.get("content-length") || 0);
  if (Number.isFinite(contentLength) && contentLength > 50000) return json({ error: "request_too_large" }, 413);

  let body;
  try {
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > 50000) return json({ error: "request_too_large" }, 413);
    body = JSON.parse(raw || "null");
  } catch (_) {
    return json({ error: "invalid_json" }, 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "invalid_request" }, 400);

  const gameId = String(body.gameId || "");
  const action = String(body.action || "");
  if (!validKuroPublicUserId(gameId)) return json({ error: "invalid_game_id" }, 400);

  const actions = new Set([
    "room_list", "room_create", "room_join", "room_disband", "room_leave",
    "room_heartbeat", "room_send", "room_poll", "room_state_get", "room_state_update", "member_check",
    "world_list", "world_create", "world_delete",
    "world_join", "world_blocks_get", "world_blocks_save",
    "daifugo_matchmaking_join", "daifugo_matchmaking_status",
    "daifugo_matchmaking_cancel", "daifugo_matchmaking_ack",
    "daifugo_matchmaking_clear", "daifugo_matchmaking_materialize",
    "unon_matchmaking_join", "unon_matchmaking_status", "unon_matchmaking_cancel",
    "unon_matchmaking_ack", "unon_matchmaking_clear", "unon_matchmaking_leave",
    "unon_matchmaking_lobby_close", "unon_matchmaking_lobby_open", "unon_matchmaking_heartbeat", "unon_room_set_started",
    "sevens_matchmaking_join", "sevens_matchmaking_status", "sevens_matchmaking_cancel",
    "sevens_matchmaking_ack", "sevens_matchmaking_clear", "sevens_matchmaking_leave",
    "sevens_room_vote", "sevens_game_start", "sevens_game_state", "sevens_game_action",
    "daifugo_ready_set", "daifugo_ready_state", "daifugo_start", "daifugo_state", "daifugo_action",
    "werewolf_action", "ai_join", "ai_status"
  ]);
  if (!actions.has(action)) return json({ error: "unsupported_action" }, 400);

  const daifugoGameId = "2eb37847-1b7e-43e4-ad98-901d5b830ac4";
  const unonGameId = "faa155cb-2143-4361-9a96-dc759d334e46";
  const sevensGameId = "4ccccb72-d5db-4098-a7d4-1c28a0755e7b";
  const werewolfGameId = "903a4c45-37bb-4a4b-a259-a5a8245de998";
  const isDaifugoMatchmaking = action.startsWith("daifugo_matchmaking_");
  const isUnonMatchmaking = action.startsWith("unon_matchmaking_");
  const isSevensMatchmaking = action.startsWith("sevens_matchmaking_");
  const isSevensGameAction = gameId === sevensGameId &&
    ["sevens_room_vote", "sevens_game_start", "sevens_game_state", "sevens_game_action"].includes(action);
  const isDaifugoGameAction = gameId === daifugoGameId &&
    ["daifugo_ready_set", "daifugo_ready_state", "daifugo_start", "daifugo_state", "daifugo_action"].includes(action);
  const isWerewolfGameAction = gameId === werewolfGameId && action === "werewolf_action";
  const isSevensRoomAction = gameId === sevensGameId &&
    ["room_list", "room_create", "room_join", "room_disband", "room_leave", "room_heartbeat", "room_send", "room_poll", "ai_join", "ai_status"].includes(action);
  const isNativeMatchmaking = isDaifugoMatchmaking || isUnonMatchmaking || isSevensMatchmaking;
  if ((isDaifugoMatchmaking && gameId !== daifugoGameId) ||
      (isUnonMatchmaking && gameId !== unonGameId) ||
      (isSevensMatchmaking && gameId !== sevensGameId)) {
    return json({ error: "matchmaking_game_not_supported" }, 404);
  }
  if (action.startsWith("world_") && gameId !== KURO_SHARED_WORLD_GAME_ID) {
    return json({ error: "world_game_not_supported" }, 404);
  }
  // All supported native-game room and matchmaking operations are D1-backed.
  // UNON board gameplay still uses its dedicated endpoint, but room lifecycle is D1-owned.

  const authorization = request.headers.get("Authorization") || "";
  const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() || "";
  if (!token || token.length > 8192 || token.split(".").length !== 3) return json({ error: "unauthorized" }, 401);

  let authUser;
  try {
    const authResponse = await fetch(SUPABASE_URL + "/auth/v1/user", {
      method: "GET",
      headers: { authorization: "Bearer " + token, apikey: SUPABASE_KEY, accept: "application/json" },
      signal: AbortSignal.timeout(8000)
    });
    if (!authResponse.ok) return json({ error: "unauthorized" }, 401);
    authUser = await authResponse.json();
  } catch (_) {
    return json({ error: "auth_unavailable" }, 503);
  }

  const userId = typeof authUser?.id === "string" ? authUser.id : "";
  if (!validKuroPublicUserId(userId) || authUser?.is_anonymous === true) return json({ error: "unauthorized" }, 401);

  const adminDb = env?.KURO_ADMIN_DB;
  const gameDb = env?.KURO_GAME_DATA_DB;
  const onlineDb = env?.KURO_GAME_ONLINE_DB;
  if (!gameDb || !onlineDb) return json({ error: "d1_unavailable" }, 503);

  const now = new Date().toISOString();
  try {
    if (await readOwnAccountSuspension(token, userId)) return json({ error: "account_suspended" }, 403);

    const game = await gameDb.prepare(
      "SELECT id,status FROM game_studio_games WHERE id=? LIMIT 1"
    ).bind(gameId).first();
    if (!game || game.status !== "published") return json({ error: "game_not_published" }, 404);

    const settingsRow = await onlineDb.prepare(
      "SELECT features FROM game_online_settings WHERE game_id=? LIMIT 1"
    ).bind(gameId).first();
    const parsedFeatures = parseKuroD1OnlineJson(settingsRow?.features, {});
    const features = parsedFeatures && typeof parsedFeatures === "object" && !Array.isArray(parsedFeatures)
      ? parsedFeatures : {};
    if (features.multiplayer !== true) return json({ error: "multiplayer_disabled" }, 403);

    let roomId = String(body.roomId || "");
    const roomCode = String(body.roomCode || "").trim().toUpperCase();
    if (action === "ai_join" && !validKuroPublicUserId(roomId) && /^[A-Z0-9]{6}$/.test(roomCode)) {
      const roomByCode = await onlineDb.prepare(
        "SELECT id FROM game_online_rooms WHERE game_id=? AND room_code=? LIMIT 1"
      ).bind(gameId, roomCode).first();
      roomId = String(roomByCode?.id || "");
    }
    const validRoomId = validKuroPublicUserId(roomId);
    const fallback = () => json({ useLegacy: true, source: "supabase-fallback" });

    if (action === "ai_status") {
      if (!["2eb37847-1b7e-43e4-ad98-901d5b830ac4", "4ccccb72-d5db-4098-a7d4-1c28a0755e7b"].includes(gameId)) {
        return json({ error: "ai_game_not_supported" }, 404);
      }
      if (!/^[A-Z0-9]{6}$/.test(roomCode)) return json({ error: "invalid_room_code" }, 400);
      const room = await onlineDb.prepare(
        "SELECT id,host_user_id,max_players,player_count,status FROM game_online_rooms WHERE game_id=? AND room_code=? LIMIT 1"
      ).bind(gameId, roomCode).first();
      if (!room) return json({ error: "room_not_found" }, 404);
      const member = await onlineDb.prepare(
        "SELECT user_id FROM game_online_room_members WHERE room_id=? AND user_id=? LIMIT 1"
      ).bind(room.id, userId).first();
      const limit = Math.max(2, Math.min(4, Number(room.max_players) || 4));
      let runtimeSettings;
      try { runtimeSettings = await readKuroAiRuntimeSettings(onlineDb, env); }
      catch (_) { return json({ error: "ai_settings_unavailable" }, 503); }
      const gameSettings = getKuroAiGameSettings(runtimeSettings, gameId);
      return json({
        ok: true,
        enabled: gameSettings.enabled === true,
        difficulty: gameSettings.difficulty,
        isHost: String(room.host_user_id || "") === userId,
        isMember: Boolean(member),
        isWaiting: room.status === "waiting",
        hasCapacity: Number(room.player_count || 0) < limit,
      });
    }

    if (action === "ai_join") {
      if (!validRoomId) return json({ error: "room_not_found" }, 404);
      try {
        const runtimeSettings = await readKuroAiRuntimeSettings(onlineDb, env);
        const gameSettings = getKuroAiGameSettings(runtimeSettings, gameId);
        if (gameSettings.enabled !== true) return json({ error: "ai_disabled" }, 403);
        const result = await addKuroD1AiOpponent(
          onlineDb, gameId, roomId, userId, runtimeSettings
        );
        if (result?.ok === true) {
          const room = await onlineDb.prepare(
            "SELECT id,game_id,room_code,host_user_id,max_players,player_count,status,created_at,expires_at,game_data " +
            "FROM game_online_rooms WHERE id=? AND game_id=? LIMIT 1"
          ).bind(roomId, gameId).first();
          const members = await getKuroD1OnlineRoomMembers(onlineDb, roomId, true);
          return json({
            ...result,
            room: room ? { ...room, game_data: parseKuroD1OnlineJson(room.game_data, null) } : null,
            members,
            source: "cloudflare-d1"
          }, result.status || 200);
        }
        return json(result, result.status || 200);
      } catch (error) {
        console.error("KURO AI D1 opponent join failed", error?.message || error);
        return json({ error: "ai_join_failed" }, 503);
      }
    }

    if (isSevensGameAction) {
      try {
        const result = await runKuroD1SevensGameAction(onlineDb, userId, action, body);
        if (["sevens_game_start", "sevens_game_state", "sevens_game_action"].includes(action)) {
          const aiResult = await runKuroD1AiTurns(onlineDb, sevensGameId, roomId);
          if (aiResult.status === "runner_error" || aiResult.status === "action_rejected") {
            console.warn("KURO AI Seven turn did not complete", aiResult);
          }
          const refreshed = await runKuroD1SevensGameAction(onlineDb, userId, "sevens_game_state", { roomId });
          const completedResults = aiResult.lastActionResult?.completedResults;
          return json(Array.isArray(completedResults) && completedResults.length
            ? { ...refreshed, completedResults }
            : refreshed);
        }
        return json(result);
      } catch (error) {
        if (error instanceof SevensD1Error) return json({ error: error.code }, error.status);
        throw error;
      }
    }

    if (isDaifugoGameAction) {
      try {
        const result = await runKuroD1DaifugoGameAction(onlineDb, userId, action, body);
        if (["daifugo_start", "daifugo_state", "daifugo_action"].includes(action)) {
          const aiResult = await runKuroD1AiTurns(onlineDb, gameId, roomId);
          if (aiResult.status === "runner_error" || aiResult.status === "action_rejected") {
            console.warn("KURO AI Daifugo turn did not complete", aiResult);
          }
          const refreshed = await runKuroD1DaifugoGameAction(onlineDb, userId, "daifugo_state", { roomId });
          const completedResults = aiResult.lastActionResult?.completedResults;
          return json(Array.isArray(completedResults) && completedResults.length
            ? { ...refreshed, completedResults }
            : refreshed);
        }
        return json(result);
      } catch (error) {
        if (error instanceof DaifugoD1Error) return json({ error: error.code }, error.status);
        throw error;
      }
    }

    if (isWerewolfGameAction) {
      try {
        const result = await runKuroD1WerewolfAction(onlineDb, userId, action, body);
        return json(result);
      } catch (error) {
        if (error instanceof WerewolfD1Error) return json({ error: error.code }, error.status);
        throw error;
      }
    }

    if (isDaifugoMatchmaking) {
      const queue = onlineDb;
      const queueAction = action.slice("daifugo_matchmaking_".length);
      const queueNow = new Date().toISOString();
      const staleBefore = new Date(Date.now() - 45000).toISOString();
      const peerFreshBefore = new Date(Date.now() - 20000).toISOString();
      let aiQueueEnabled = false;
      let aiTestReleaseEnabled = false;
      let aiMaxPerRoom = 0;
      try {
        const aiRuntime = await readKuroAiRuntimeSettings(queue, env);
        const aiSettings = getKuroAiGameSettings(aiRuntime, gameId);
        aiQueueEnabled = aiSettings.enabled === true;
        aiTestReleaseEnabled = aiRuntime.testReleaseEnabled === true;
        aiMaxPerRoom = aiQueueEnabled ? Math.max(0, Math.min(4, Number(aiSettings.maxAiPerRoom) || 0)) : 0;
      } catch (_) {
        aiQueueEnabled = false;
        aiMaxPerRoom = 0;
      }
      const validQueueRoomId = (value) => typeof value === "string" &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

      const getQueuePlayers = async (queueRoomId) => {
        const rows = await queue.prepare(
          "SELECT user_id FROM kuro_d1_matchmaking_queue " +
          "WHERE game_id=? AND room_id=? AND status='matched' ORDER BY created_at ASC,user_id ASC"
        ).bind(gameId, queueRoomId).all();
        return (Array.isArray(rows?.results) ? rows.results : []).map(row => String(row.user_id));
      };

      if (queueAction === "materialize") {
        const queueRoomId = String(body.roomId || "");
        const playerIds = Array.isArray(body.playerIds) ? body.playerIds.map(String) : [];
        if (!validQueueRoomId(queueRoomId) || (playerIds.length < 2 || playerIds.length > 4) ||
            playerIds.some(id => !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) ||
            new Set(playerIds).size !== playerIds.length || !playerIds.includes(userId)) {
          return json({ error: "matchmaking_reservation_incomplete" }, 409);
        }
        const reservedPlayers = await getQueuePlayers(queueRoomId);
        if (reservedPlayers.length !== playerIds.length ||
            reservedPlayers.slice().sort().join("|") !== playerIds.slice().sort().join("|")) {
          return json({ error: "matchmaking_reservation_incomplete" }, 409);
        }
        const existing = await queue.prepare(
          "SELECT id,game_id,room_code,host_user_id,max_players,player_count,status,created_at,expires_at,game_data " +
          "FROM game_online_rooms WHERE id=? AND game_id=? LIMIT 1"
        ).bind(queueRoomId, gameId).first();
        if (existing) {
          if (existing.status === "closed") return json({ error: "matchmaking_room_closed" }, 409);
          const existingMembers = await queue.prepare(
            "SELECT user_id FROM game_online_room_members WHERE room_id=? ORDER BY joined_at,user_id"
          ).bind(queueRoomId).all();
          const actualIds = (Array.isArray(existingMembers?.results) ? existingMembers.results : [])
            .map(row => String(row.user_id));
          if (actualIds.length !== playerIds.length || actualIds.slice().sort().join("|") !== playerIds.slice().sort().join("|")) {
            return json({ error: "matchmaking_room_membership_mismatch" }, 409);
          }
          await attachKuroAiReleaseParticipants(queue, gameId, queueRoomId, playerIds, queueNow);
          return json({
            status: "matched",
            room: { ...existing, game_data: parseKuroD1OnlineJson(existing.game_data, null) },
            members: await getKuroD1OnlineRoomMembers(queue, queueRoomId, true),
            source: "cloudflare-d1"
          });
        }
        const profilePlaceholders = playerIds.map(() => "?").join(",");
        const profileRows = await queue.prepare(
          "SELECT id,username,display_name,kuro_id FROM profiles WHERE id IN (" + profilePlaceholders + ")"
        ).bind(...playerIds).all();
        const profiles = Array.isArray(profileRows?.results) ? profileRows.results : [];
        if (profiles.length !== playerIds.length) return json({ error: "matchmaking_profile_missing" }, 409);
        const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
        const expiresAt = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
        const hostPlayerId = playerIds.find(id => !isKuroAiReleasePlayerId(id)) || playerIds[0];
        let roomCode = "";
        let created = false;
        for (let attempt = 0; attempt < 8 && !created; attempt++) {
          const bytes = new Uint8Array(6);
          crypto.getRandomValues(bytes);
          roomCode = Array.from(bytes, byte => alphabet[byte % alphabet.length]).join("");
          try {
            await queue.batch([
              queue.prepare(
                "INSERT INTO game_online_rooms(id,game_id,room_code,host_user_id,max_players,player_count,status,created_at,expires_at,game_data) " +
                "VALUES(?,?,?,?,?,?,'waiting',?,?,?)"
              ).bind(queueRoomId, gameId, roomCode, hostPlayerId, 4, playerIds.length, queueNow, expiresAt,
                JSON.stringify({ kind: "daifugo-random-match" })),
              ...playerIds.map(playerId => queue.prepare(
                "INSERT INTO game_online_room_members(room_id,user_id,joined_at,last_seen_at) VALUES(?,?,?,?)"
              ).bind(queueRoomId, playerId, queueNow, queueNow))
            ]);
            created = true;
          } catch (error) {
            const race = await queue.prepare(
              "SELECT id FROM game_online_rooms WHERE id=? AND game_id=? LIMIT 1"
            ).bind(queueRoomId, gameId).first();
            if (race) { created = true; break; }
            if (attempt === 7) {
              console.error("KURO D1 Daifugo room materialization failed", error?.message || error);
              return json({ error: "matchmaking_room_create_failed" }, 503);
            }
          }
        }
        if (!created) return json({ error: "matchmaking_room_create_failed" }, 503);
        await attachKuroAiReleaseParticipants(queue, gameId, queueRoomId, playerIds, queueNow);
        const room = await queue.prepare(
          "SELECT id,game_id,room_code,host_user_id,max_players,player_count,status,created_at,expires_at,game_data " +
          "FROM game_online_rooms WHERE id=? AND game_id=? LIMIT 1"
        ).bind(queueRoomId, gameId).first();
        return json({
          status: "matched",
          room: { ...room, game_data: parseKuroD1OnlineJson(room?.game_data, null) },
          members: await getKuroD1OnlineRoomMembers(queue, queueRoomId, true),
          source: "cloudflare-d1"
        });
      }

      if (queueAction === "clear") {
        const queueRoomId = String(body.roomId || "");
        if (!validQueueRoomId(queueRoomId)) return json({ error: "invalid_room_id" }, 400);
        const membership = await queue.prepare(
          "SELECT 1 AS member FROM kuro_d1_matchmaking_queue " +
          "WHERE game_id=? AND user_id=? AND room_id=? AND status='matched' LIMIT 1"
        ).bind(gameId, userId, queueRoomId).first();
        if (!membership) return json({ ok: true, cleared: false, source: "cloudflare-d1" });
        const result = await queue.prepare(
          "DELETE FROM kuro_d1_matchmaking_queue WHERE game_id=? AND room_id=? AND status='matched'"
        ).bind(gameId, queueRoomId).run();
        return json({ ok: true, cleared: Number(result?.meta?.changes || 0) > 0, source: "cloudflare-d1" });
      }

      if (queueAction === "ack") {
        const queueRoomId = String(body.roomId || "");
        if (!validQueueRoomId(queueRoomId)) return json({ error: "invalid_room_id" }, 400);
        const result = await queue.prepare(
          "UPDATE kuro_d1_matchmaking_queue SET acknowledged_at=? " +
          "WHERE game_id=? AND user_id=? AND room_id=? AND status='matched' AND acknowledged_at IS NULL"
        ).bind(queueNow, gameId, userId, queueRoomId).run();
        const membership = await queue.prepare(
          "SELECT 1 AS member FROM kuro_d1_matchmaking_queue " +
          "WHERE game_id=? AND user_id=? AND room_id=? AND status='matched' LIMIT 1"
        ).bind(gameId, userId, queueRoomId).first();
        if (!membership) return json({ ok: true, acknowledged: false, source: "cloudflare-d1" });

        const ackState = await queue.prepare(
          "SELECT COUNT(*) AS total, SUM(CASE WHEN acknowledged_at IS NOT NULL THEN 1 ELSE 0 END) AS acknowledged " +
          "FROM kuro_d1_matchmaking_queue WHERE game_id=? AND room_id=? AND status='matched'"
        ).bind(gameId, queueRoomId).first();
        const total = Number(ackState?.total || 0);
        const acknowledged = Number(ackState?.acknowledged || 0);
        // Keep matched reservations until the game starts or the room is left.
        // This allows room membership to be repaired after a client sync failure.
        return json({
          ok: true,
          acknowledged: Number(result?.meta?.changes || 0) > 0 || !!membership,
          allAcknowledged: total >= 1 && acknowledged === total,
          source: "cloudflare-d1"
        });
      }

      if (queueAction === "cancel") {
        const current = await queue.prepare(
          "SELECT status,room_id FROM kuro_d1_matchmaking_queue WHERE game_id=? AND user_id=? LIMIT 1"
        ).bind(gameId, userId).first();
        if (!current) return json({ ok: true, cancelled: false, status: "cancelled", source: "cloudflare-d1" });
        if (current.status === "waiting") {
          const deleted = await queue.prepare(
            "DELETE FROM kuro_d1_matchmaking_queue WHERE game_id=? AND user_id=? AND status='waiting'"
          ).bind(gameId, userId).run();
          return json({
            ok: true,
            cancelled: Number(deleted?.meta?.changes || 0) > 0,
            status: "cancelled",
            source: "cloudflare-d1"
          });
        }
        const queueRoomId = String(current.room_id || "");
        if (!validQueueRoomId(queueRoomId)) {
          return json({ ok: true, cancelled: false, status: "matched", roomId: queueRoomId, playerIds: [], source: "cloudflare-d1" });
        }
        if (body.preserveMatched === true) {
          return json({
            ok: true, cancelled: false, status: "matched", roomId: queueRoomId,
            playerIds: await getQueuePlayers(queueRoomId), source: "cloudflare-d1"
          });
        }
        const room = await queue.prepare(
          "SELECT status FROM game_online_rooms WHERE id=? AND game_id=? LIMIT 1"
        ).bind(queueRoomId, gameId).first();
        if (room?.status === "playing") {
          return json({
            ok: true, cancelled: false, status: "matched", roomId: queueRoomId,
            playerIds: await getQueuePlayers(queueRoomId), source: "cloudflare-d1"
          });
        }
        if (room?.status === "waiting") {
          const membership = await queue.prepare(
            "SELECT 1 AS member FROM game_online_room_members WHERE room_id=? AND user_id=? LIMIT 1"
          ).bind(queueRoomId, userId).first();
          if (membership) {
            const cancelAt = new Date().toISOString();
            await queue.batch([
              queue.prepare("DELETE FROM game_online_room_members WHERE room_id=? AND user_id=?")
                .bind(queueRoomId, userId),
              queue.prepare(
                "UPDATE game_online_rooms SET status='closed'," +
                "player_count=(SELECT COUNT(*) FROM game_online_room_members WHERE room_id=?) " +
                "WHERE id=? AND game_id=? AND status='waiting'"
              ).bind(queueRoomId, queueRoomId, gameId),
              queue.prepare(
                "INSERT INTO game_online_room_messages(room_id,sender_user_id,event_type,payload,created_at) " +
                "VALUES(?,?,?,?,?)"
              ).bind(queueRoomId, userId, "room-state-updated", JSON.stringify({ type: "player-left" }), cancelAt),
              queue.prepare("DELETE FROM kuro_d1_matchmaking_queue WHERE game_id=? AND room_id=? AND status='matched'")
                .bind(gameId, queueRoomId)
            ]);
            return json({ ok: true, cancelled: true, status: "cancelled", roomId: queueRoomId, source: "cloudflare-d1" });
          }
        }
        const removed = await queue.prepare(
          "DELETE FROM kuro_d1_matchmaking_queue WHERE game_id=? AND room_id=? AND status='matched'"
        ).bind(gameId, queueRoomId).run();
        return json({
          ok: true, cancelled: Number(removed?.meta?.changes || 0) > 0,
          status: "cancelled", roomId: queueRoomId, source: "cloudflare-d1"
        });
      }

      if (queueAction !== "join" && queueAction !== "status") {
        return json({ error: "unsupported_matchmaking_action" }, 400);
      }

      await queue.prepare(
        "DELETE FROM kuro_d1_matchmaking_queue WHERE game_id=? AND status='waiting' " +
        "AND NOT EXISTS(SELECT 1 FROM kuro_ai_release_bots b WHERE b.game_id=kuro_d1_matchmaking_queue.game_id AND b.user_id=kuro_d1_matchmaking_queue.user_id AND b.status='waiting') " +
        "AND last_seen_at<?"
      ).bind(gameId, staleBefore).run();
      await queue.prepare(
        "DELETE FROM kuro_d1_matchmaking_queue WHERE game_id=? AND status='waiting' " +
        "AND EXISTS(SELECT 1 FROM kuro_ai_release_bots b WHERE b.game_id=kuro_d1_matchmaking_queue.game_id AND b.user_id=kuro_d1_matchmaking_queue.user_id " +
        "AND (b.status<>'waiting' OR NOT EXISTS(SELECT 1 FROM kuro_ai_release_jobs j WHERE j.id=b.job_id AND j.status IN ('active','paused'))))"
      ).bind(gameId).run();
      await queue.prepare(
        "DELETE FROM kuro_d1_matchmaking_queue " +
        "WHERE game_id=? AND status='matched' AND matched_at<?"
      ).bind(gameId, new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()).run();
      // Release completed or abandoned reservations before reusing a user's unique queue ticket.
      // A missing room gets a short grace period so a concurrent materialize request can finish.
      await queue.prepare(
        "DELETE FROM kuro_d1_matchmaking_queue WHERE game_id=? AND status='matched' AND (" +
        "EXISTS(SELECT 1 FROM game_online_rooms r WHERE r.id=kuro_d1_matchmaking_queue.room_id AND r.game_id=kuro_d1_matchmaking_queue.game_id AND r.status='closed') OR " +
        "(matched_at<? AND NOT EXISTS(SELECT 1 FROM game_online_rooms r WHERE r.id=kuro_d1_matchmaking_queue.room_id AND r.game_id=kuro_d1_matchmaking_queue.game_id))" +
        ")"
      ).bind(gameId, new Date(Date.now() - 2 * 60 * 1000).toISOString()).run();

      if (queueAction === "join") {
        await queue.prepare(
          "INSERT INTO kuro_d1_matchmaking_queue " +
          "(game_id,user_id,status,room_id,created_at,last_seen_at,matched_at,match_rule,acknowledged_at) " +
          "VALUES(?,?,'waiting',NULL,?,?,NULL,'official',NULL) " +
          "ON CONFLICT(game_id,user_id) DO UPDATE SET " +
          "status=CASE WHEN status='matched' THEN status ELSE 'waiting' END, " +
          "room_id=CASE WHEN status='matched' THEN room_id ELSE NULL END, " +
          "created_at=CASE WHEN status='waiting' AND match_rule='official' THEN created_at ELSE excluded.created_at END, " +
          "last_seen_at=excluded.last_seen_at, " +
          "matched_at=CASE WHEN status='matched' THEN matched_at ELSE NULL END, " +
          "acknowledged_at=CASE WHEN status='matched' THEN acknowledged_at ELSE NULL END, " +
          "match_rule='official'"
        ).bind(gameId, userId, queueNow, queueNow).run();
      } else {
        await queue.prepare(
          "UPDATE kuro_d1_matchmaking_queue SET last_seen_at=? " +
          "WHERE game_id=? AND user_id=? AND status='waiting' AND match_rule='official'"
        ).bind(queueNow, gameId, userId).run();
      }

      const reservedRoomId = crypto.randomUUID();
      const waitBefore = new Date(Date.now() - 15000).toISOString();
      await queue.prepare(
        "WITH ranked AS (" +
          "SELECT q.user_id,q.created_at," +
          "CASE WHEN EXISTS(SELECT 1 FROM kuro_ai_release_bots b WHERE b.game_id=q.game_id AND b.user_id=q.user_id AND b.status='waiting') THEN 1 ELSE 0 END AS is_ai," +
          "ROW_NUMBER() OVER (PARTITION BY CASE WHEN EXISTS(" +
            "SELECT 1 FROM kuro_ai_release_bots b WHERE b.game_id=q.game_id AND b.user_id=q.user_id AND b.status='waiting'" +
          ") THEN 1 ELSE 0 END ORDER BY q.created_at ASC,q.user_id ASC) AS seat_rank " +
          "FROM kuro_d1_matchmaking_queue q WHERE q.game_id=? AND q.status='waiting' AND q.match_rule='official' AND (" +
            "(NOT EXISTS(SELECT 1 FROM kuro_ai_release_bots b WHERE b.game_id=q.game_id AND b.user_id=q.user_id AND b.status='waiting') AND q.last_seen_at>=?) OR " +
            "(?=1 AND EXISTS(SELECT 1 FROM kuro_ai_release_bots b JOIN kuro_ai_release_jobs j ON j.id=b.job_id " +
              "WHERE b.game_id=q.game_id AND b.user_id=q.user_id AND b.status='waiting' AND j.status='active' AND (?=1 OR j.test_mode=0)))" +
          ")" +
        "), selected AS (" +
          "SELECT user_id,created_at,is_ai FROM ranked WHERE is_ai=0 OR seat_rank<=? " +
          "ORDER BY is_ai ASC,created_at ASC,user_id ASC LIMIT 4" +
        "), summary AS (" +
          "SELECT COUNT(*) AS player_count,MIN(created_at) AS oldest_created FROM selected" +
        "), eligible AS (" +
          "SELECT user_id FROM selected WHERE ((SELECT player_count FROM summary)=4 OR " +
          "((SELECT player_count FROM summary)>=2 AND datetime((SELECT oldest_created FROM summary))<=datetime(?))) " +
          "AND EXISTS(SELECT 1 FROM selected WHERE is_ai=0)" +
        ") " +
        "UPDATE kuro_d1_matchmaking_queue SET status='matched',room_id=?,matched_at=?,last_seen_at=?,acknowledged_at=NULL " +
        "WHERE game_id=? AND status='waiting' AND match_rule='official' AND user_id IN (SELECT user_id FROM eligible) " +
        "AND (SELECT player_count FROM summary)>=2 RETURNING user_id"
      ).bind(
        gameId, peerFreshBefore, aiQueueEnabled ? 1 : 0, aiTestReleaseEnabled ? 1 : 0, aiMaxPerRoom,
        waitBefore, reservedRoomId, queueNow, queueNow, gameId
      ).all();

      const current = await queue.prepare(
        "SELECT status,room_id FROM kuro_d1_matchmaking_queue WHERE game_id=? AND user_id=? LIMIT 1"
      ).bind(gameId, userId).first();
      if (!current) return json({ status: "cancelled", source: "cloudflare-d1" });
      if (current.status !== "matched" || !validQueueRoomId(String(current.room_id || ""))) {
        return json({ status: "waiting", source: "cloudflare-d1" });
      }

      const playerIds = await getQueuePlayers(String(current.room_id));
      if (playerIds.length < 2 || playerIds.length > 4 || !playerIds.includes(userId)) {
        console.error("KURO D1 Daifugo reservation is incomplete", {
          gameId, roomId: current.room_id, playerCount: playerIds.length
        });
        return json({ error: "matchmaking_reservation_incomplete" }, 503);
      }

      return json({
        status: "matched",
        roomId: String(current.room_id),
        playerIds,
        source: "cloudflare-d1"
      });
    }

    if (isUnonMatchmaking || isSevensMatchmaking) {
      const kind = isUnonMatchmaking ? "unon" : "sevens";
      const queueAction = action.slice(kind.length + "_matchmaking_".length);
      const ruleMode = kind === "unon"
        ? (body.ruleMode === "local" || body.ruleMode === "official" ? body.ruleMode : "")
        : "official";
      if (kind === "unon" && !ruleMode &&
          queueAction !== "heartbeat" && queueAction !== "lobby_close" &&
          queueAction !== "lobby_open" && queueAction !== "leave") {
        return json({ error: "invalid_match_rule" }, 400);
      }

      const queue = onlineDb;
      const queueNow = new Date().toISOString();
      let aiMatchSettings = null;
      try { aiMatchSettings = await readKuroAiRuntimeSettings(queue, env); } catch (_) { aiMatchSettings = null; }
      const staleBefore = new Date(Date.now() - 45000).toISOString();
      const lobbyStaleBefore = new Date(Date.now() - 30000).toISOString();
      const waitBefore = new Date(Date.now() - (kind === "unon" ? 5000 : 10000)).toISOString();
      const validQueueRoomId = (value) => typeof value === "string" &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

      const getQueuePlayersForRule = async (queueRoomId, targetRule) => {
        const rows = await queue.prepare(
          "SELECT user_id FROM kuro_d1_matchmaking_queue " +
          "WHERE game_id=? AND room_id=? AND status='matched' AND match_rule=? " +
          "ORDER BY created_at ASC,user_id ASC"
        ).bind(gameId, queueRoomId, targetRule).all();
        return (Array.isArray(rows?.results) ? rows.results : []).map(row => String(row.user_id));
      };

      const includeSevensRoom = async (queueRoomId, playerIds) => {
        if (kind !== "sevens") return {};
        const materialized = await ensureKuroD1SevensMatchRoom(queue, queueRoomId, playerIds, queueNow);
        await attachKuroAiReleaseParticipants(queue, gameId, queueRoomId, playerIds, queueNow);
        return { room: materialized.room, members: materialized.members };
      };

      if (queueAction === "materialize") {
        if (kind !== "unon") return json({ error: "unsupported_matchmaking_action" }, 400);
        const queueRoomId = String(body.roomId || "");
        const requestedPlayerIds = Array.isArray(body.playerIds) ? body.playerIds.map(String) : [];
        const requestedRule = body.ruleMode === "local" || body.ruleMode === "official" ? body.ruleMode : "";
        if (!validQueueRoomId(queueRoomId) || !requestedRule ||
            requestedPlayerIds.length < 2 || requestedPlayerIds.length > 4 ||
            new Set(requestedPlayerIds).size !== requestedPlayerIds.length ||
            requestedPlayerIds.some(id => !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) ||
            !requestedPlayerIds.includes(userId)) {
          return json({ error: "matchmaking_reservation_incomplete" }, 409);
        }
        const reservedPlayerIds = await getQueuePlayersForRule(queueRoomId, requestedRule);
        const canonical = ids => ids.slice().sort().join("|");
        if (reservedPlayerIds.length !== requestedPlayerIds.length ||
            canonical(reservedPlayerIds) !== canonical(requestedPlayerIds)) {
          return json({ error: "matchmaking_reservation_incomplete" }, 409);
        }

        const existing = await queue.prepare(
          "SELECT id,game_id,room_code,host_user_id,max_players,player_count,status,created_at,expires_at,game_data " +
          "FROM game_online_rooms WHERE id=? AND game_id=? LIMIT 1"
        ).bind(queueRoomId, gameId).first();
        if (existing) {
          const existingData = parseKuroD1OnlineJson(existing.game_data, {});
          const actualMembers = await queue.prepare(
            "SELECT user_id FROM game_online_room_members WHERE room_id=? ORDER BY joined_at,user_id"
          ).bind(queueRoomId).all();
          const actualIds = (Array.isArray(actualMembers?.results) ? actualMembers.results : []).map(row => String(row.user_id));
          if (existing.status === "closed" || existingData?.ruleMode !== requestedRule ||
              canonical(actualIds) !== canonical(reservedPlayerIds)) {
            return json({ status: "cancelled", source: "cloudflare-d1" }, 409);
          }
          await attachKuroAiReleaseParticipants(queue, gameId, queueRoomId, reservedPlayerIds, queueNow);
          return json({
            status: "matched",
            room: { ...existing, game_data: existingData },
            members: await getKuroD1OnlineRoomMembers(queue, queueRoomId, true),
            source: "cloudflare-d1"
          });
        }

        const profilePlaceholders = reservedPlayerIds.map(() => "?").join(",");
        const profileRows = await queue.prepare(
          "SELECT id FROM profiles WHERE id IN (" + profilePlaceholders + ")"
        ).bind(...reservedPlayerIds).all();
        const profileIds = new Set((Array.isArray(profileRows?.results) ? profileRows.results : []).map(row => String(row.id)));
        // AI release accounts may be represented by runtime profiles instead of human profile rows.
        const missingHumanProfiles = reservedPlayerIds.filter(id =>
          !profileIds.has(id) && !isKuroAiReleasePlayerId(id)
        );
        if (missingHumanProfiles.length) return json({ error: "matchmaking_profile_missing" }, 409);

        const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
        const expiresAt = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
        const hostPlayerId = reservedPlayerIds.find(id => !isKuroAiReleasePlayerId(id)) || reservedPlayerIds[0];
        let roomCode = "";
        let created = false;
        for (let attempt = 0; attempt < 8 && !created; attempt++) {
          const bytes = new Uint8Array(6);
          crypto.getRandomValues(bytes);
          roomCode = Array.from(bytes, byte => alphabet[byte % alphabet.length]).join("");
          try {
            await queue.batch([
              queue.prepare(
                "INSERT INTO game_online_rooms(id,game_id,room_code,host_user_id,max_players,player_count,status,created_at,expires_at,game_data) " +
                "VALUES(?,?,?,?,?,?,'waiting',?,?,?)"
              ).bind(queueRoomId, gameId, roomCode, hostPlayerId, 4, reservedPlayerIds.length,
                queueNow, expiresAt, JSON.stringify({ kind: "unon-random-match", ruleMode: requestedRule })),
              ...reservedPlayerIds.map(playerId => queue.prepare(
                "INSERT INTO game_online_room_members(room_id,user_id,joined_at,last_seen_at) VALUES(?,?,?,?)"
              ).bind(queueRoomId, playerId, queueNow, queueNow))
            ]);
            created = true;
          } catch (error) {
            const roomExists = await queue.prepare(
              "SELECT id FROM game_online_rooms WHERE id=? AND game_id=? LIMIT 1"
            ).bind(queueRoomId, gameId).first();
            if (roomExists) break;
            if (attempt === 7) {
              console.error("KURO D1 UNON room materialization failed", error?.message || error);
              return json({ error: "matchmaking_room_create_failed" }, 503);
            }
          }
        }
        const room = await queue.prepare(
          "SELECT id,game_id,room_code,host_user_id,max_players,player_count,status,created_at,expires_at,game_data " +
          "FROM game_online_rooms WHERE id=? AND game_id=? LIMIT 1"
        ).bind(queueRoomId, gameId).first();
        if (!room || room.status === "closed") return json({ error: "matchmaking_room_create_failed" }, 503);
        await attachKuroAiReleaseParticipants(queue, gameId, queueRoomId, reservedPlayerIds, queueNow);
        return json({
          status: "matched",
          room: { ...room, game_data: parseKuroD1OnlineJson(room.game_data, null) },
          members: await getKuroD1OnlineRoomMembers(queue, queueRoomId, true),
          source: "cloudflare-d1"
        });
      }

      if (queueAction === "leave") {
        const queueRoomId = String(body.roomId || "");
        if (!validQueueRoomId(queueRoomId)) return json({ error: "invalid_room_id" }, 400);
        const result = await queue.prepare(
          "DELETE FROM kuro_d1_matchmaking_queue " +
          "WHERE game_id=? AND user_id=? AND room_id=? AND status='matched'"
        ).bind(gameId, userId, queueRoomId).run();
        return json({
          ok: true,
          left: Number(result?.meta?.changes || 0) > 0,
          source: "cloudflare-d1"
        });
      }

      if (queueAction === "heartbeat") {
        if (kind !== "unon") return json({ ok: true, updated: false, source: "cloudflare-d1" });
        const queueRoomId = String(body.roomId || "");
        if (!validQueueRoomId(queueRoomId)) return json({ error: "invalid_room_id" }, 400);
        const updated = await queue.prepare(
          "UPDATE kuro_d1_matchmaking_queue SET last_seen_at=? " +
          "WHERE game_id=? AND user_id=? AND room_id=? AND status='matched'"
        ).bind(queueNow, gameId, userId, queueRoomId).run();
        return json({
          ok: true,
          updated: Number(updated?.meta?.changes || 0) > 0,
          source: "cloudflare-d1"
        });
      }

      if (queueAction === "lobby_close" || queueAction === "lobby_open") {
        if (kind !== "unon") return json({ error: "unsupported_matchmaking_action" }, 400);
        const queueRoomId = String(body.roomId || "");
        if (!validQueueRoomId(queueRoomId)) return json({ error: "invalid_room_id" }, 400);
        const ownMembership = await queue.prepare(
          "SELECT 1 AS member FROM kuro_d1_matchmaking_queue " +
          "WHERE game_id=? AND user_id=? AND room_id=? AND status='matched' LIMIT 1"
        ).bind(gameId, userId, queueRoomId).first();
        if (!ownMembership) return json({ ok: true, updated: false, source: "cloudflare-d1" });
        const host = await queue.prepare(
          "SELECT user_id FROM kuro_d1_matchmaking_queue " +
          "WHERE game_id=? AND room_id=? AND status='matched' AND match_rule=? " +
          "ORDER BY created_at ASC,user_id ASC LIMIT 1"
        ).bind(gameId, queueRoomId, ruleMode).first();
        if (!host || String(host.user_id) !== userId) {
          return json({ error: "matchmaking_host_required" }, 403);
        }
        const nextOpen = queueAction === "lobby_open" ? 1 : 0;
        const updated = await queue.prepare(
          "UPDATE kuro_d1_matchmaking_queue SET lobby_open=? " +
          "WHERE game_id=? AND room_id=? AND status='matched' AND match_rule=?"
        ).bind(nextOpen, gameId, queueRoomId, ruleMode).run();
        return json({ ok: true, updated: Number(updated?.meta?.changes || 0) > 0, lobbyOpen: nextOpen === 1, source: "cloudflare-d1" });
      }

      if (queueAction === "clear") {
        const queueRoomId = String(body.roomId || "");
        if (!validQueueRoomId(queueRoomId)) return json({ error: "invalid_room_id" }, 400);
        const membership = await queue.prepare(
          "SELECT 1 AS member FROM kuro_d1_matchmaking_queue " +
          "WHERE game_id=? AND user_id=? AND room_id=? AND status='matched' LIMIT 1"
        ).bind(gameId, userId, queueRoomId).first();
        if (!membership) return json({ ok: true, cleared: false, source: "cloudflare-d1" });
        const result = await queue.prepare(
          "DELETE FROM kuro_d1_matchmaking_queue WHERE game_id=? AND room_id=? AND status='matched'"
        ).bind(gameId, queueRoomId).run();
        return json({ ok: true, cleared: Number(result?.meta?.changes || 0) > 0, source: "cloudflare-d1" });
      }

      if (queueAction === "ack") {
        const queueRoomId = String(body.roomId || "");
        if (!validQueueRoomId(queueRoomId)) return json({ error: "invalid_room_id" }, 400);
        const result = await queue.prepare(
          "UPDATE kuro_d1_matchmaking_queue SET acknowledged_at=COALESCE(acknowledged_at,?) " +
          "WHERE game_id=? AND user_id=? AND room_id=? AND status='matched' AND match_rule=?"
        ).bind(queueNow, gameId, userId, queueRoomId, ruleMode).run();
        const membership = await queue.prepare(
          "SELECT 1 AS member FROM kuro_d1_matchmaking_queue " +
          "WHERE game_id=? AND user_id=? AND room_id=? AND status='matched' AND match_rule=? LIMIT 1"
        ).bind(gameId, userId, queueRoomId, ruleMode).first();
        if (!membership) return json({ ok: true, acknowledged: false, source: "cloudflare-d1" });
        const ackState = await queue.prepare(
          "SELECT COUNT(*) AS total, SUM(CASE WHEN acknowledged_at IS NOT NULL THEN 1 ELSE 0 END) AS acknowledged " +
          "FROM kuro_d1_matchmaking_queue q WHERE q.game_id=? AND q.room_id=? AND q.status='matched' AND q.match_rule=? " +
          "AND NOT EXISTS(SELECT 1 FROM kuro_ai_release_bots b WHERE b.game_id=q.game_id AND b.user_id=q.user_id)"
        ).bind(gameId, queueRoomId, ruleMode).first();
        const total = Number(ackState?.total || 0);
        const acknowledged = Number(ackState?.acknowledged || 0);
        if (kind === "sevens" && total >= 2 && total === acknowledged) {
          await queue.prepare(
            "DELETE FROM kuro_d1_matchmaking_queue WHERE game_id=? AND room_id=? AND status='matched' AND match_rule=?"
          ).bind(gameId, queueRoomId, ruleMode).run();
        }
        return json({
          ok: true,
          acknowledged: Number(result?.meta?.changes || 0) > 0 || !!membership,
          allAcknowledged: total >= 2 && total === acknowledged,
          source: "cloudflare-d1"
        });
      }

      if (queueAction === "cancel") {
        const current = await queue.prepare(
          "SELECT status,room_id,match_rule FROM kuro_d1_matchmaking_queue " +
          "WHERE game_id=? AND user_id=? LIMIT 1"
        ).bind(gameId, userId).first();
        if (!current) return json({ ok: true, cancelled: false, status: "cancelled", source: "cloudflare-d1" });
        if (current.status === "waiting") {
          const deleted = await queue.prepare(
            "DELETE FROM kuro_d1_matchmaking_queue WHERE game_id=? AND user_id=? AND status='waiting'"
          ).bind(gameId, userId).run();
          return json({ ok: true, cancelled: Number(deleted?.meta?.changes || 0) > 0, status: "cancelled", source: "cloudflare-d1" });
        }
        const queueRoomId = String(current.room_id || "");
        const actualRule = String(current.match_rule || ruleMode);
        const playerIds = validQueueRoomId(queueRoomId) ? await getQueuePlayersForRule(queueRoomId, actualRule) : [];
        if (body.preserveMatched === true && validQueueRoomId(queueRoomId)) {
          return json({
            ok: true, cancelled: false, status: "matched", roomId: queueRoomId,
            ruleMode: actualRule, playerIds, source: "cloudflare-d1"
          });
        }
        if (kind === "sevens") {
          const room = await queue.prepare(
            "SELECT status FROM game_online_rooms WHERE id=? AND game_id=? LIMIT 1"
          ).bind(queueRoomId, gameId).first();
          if (room?.status === "waiting") {
            // Remove only the departing player. Keep a 3- or 2-player room alive;
            // close it only when fewer than two active members remain.
            await queue.batch([
              queue.prepare("DELETE FROM game_online_room_members WHERE room_id=? AND user_id=?")
                .bind(queueRoomId, userId),
              queue.prepare("DELETE FROM game_sevens_room_votes WHERE room_id=? AND user_id=?")
                .bind(queueRoomId, userId),
              queue.prepare("DELETE FROM kuro_d1_matchmaking_queue WHERE game_id=? AND user_id=? AND room_id=? AND status='matched'")
                .bind(gameId, userId, queueRoomId),
              queue.prepare(
                "UPDATE game_online_rooms SET " +
                "player_count=(SELECT COUNT(*) FROM game_online_room_members WHERE room_id=?), " +
                "host_user_id=CASE WHEN host_user_id=? THEN (SELECT user_id FROM game_online_room_members WHERE room_id=? ORDER BY joined_at,user_id LIMIT 1) ELSE host_user_id END, " +
                "status=CASE WHEN (SELECT COUNT(*) FROM game_online_room_members WHERE room_id=?)<2 THEN 'closed' ELSE status END " +
                "WHERE id=? AND game_id=? AND status='waiting'"
              ).bind(queueRoomId, userId, queueRoomId, queueRoomId, queueRoomId, gameId)
            ]);
            const updatedRoom = await queue.prepare(
              "SELECT status FROM game_online_rooms WHERE id=? AND game_id=? LIMIT 1"
            ).bind(queueRoomId, gameId).first();
            if (updatedRoom?.status === "closed") {
              await queue.batch([
                queue.prepare("DELETE FROM game_sevens_room_votes WHERE room_id=?").bind(queueRoomId),
                queue.prepare("DELETE FROM kuro_d1_matchmaking_queue WHERE game_id=? AND room_id=? AND status='matched'")
                  .bind(gameId, queueRoomId)
              ]);
            }
            return json({
              ok: true, cancelled: true, status: "cancelled", roomId: queueRoomId,
              roomPreserved: updatedRoom?.status === "waiting",
              source: "cloudflare-d1"
            });
          }
        }
        return json({
          ok: true, cancelled: false, status: "matched", roomId: queueRoomId, ruleMode: actualRule,
          playerIds, source: "cloudflare-d1"
        });
      }

      if (queueAction !== "join" && queueAction !== "status") {
        return json({ error: "unsupported_matchmaking_action" }, 400);
      }

      await queue.prepare(
        "DELETE FROM kuro_d1_matchmaking_queue WHERE game_id=? AND status='waiting' " +
        "AND NOT EXISTS(SELECT 1 FROM kuro_ai_release_bots b WHERE b.game_id=kuro_d1_matchmaking_queue.game_id AND b.user_id=kuro_d1_matchmaking_queue.user_id) AND last_seen_at<?"
      ).bind(gameId, staleBefore).run();
      await queue.prepare(
        "DELETE FROM kuro_d1_matchmaking_queue WHERE game_id=? AND status='waiting' " +
        "AND EXISTS(SELECT 1 FROM kuro_ai_release_bots b WHERE b.game_id=kuro_d1_matchmaking_queue.game_id AND b.user_id=kuro_d1_matchmaking_queue.user_id " +
        "AND (b.status<>'waiting' OR NOT EXISTS(SELECT 1 FROM kuro_ai_release_jobs j WHERE j.id=b.job_id AND j.status IN ('active','paused'))))"
      ).bind(gameId).run();
      await queue.prepare(
        "DELETE FROM kuro_d1_matchmaking_queue WHERE game_id=? AND status='matched' AND matched_at<?"
      ).bind(gameId, new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()).run();
      // Release completed or abandoned reservations before reusing a user's unique queue ticket.
      // A missing room gets a short grace period so a concurrent materialize request can finish.
      await queue.prepare(
        "DELETE FROM kuro_d1_matchmaking_queue WHERE game_id=? AND status='matched' AND (" +
        "EXISTS(SELECT 1 FROM game_online_rooms r WHERE r.id=kuro_d1_matchmaking_queue.room_id AND r.game_id=kuro_d1_matchmaking_queue.game_id AND r.status='closed') OR " +
        "(matched_at<? AND NOT EXISTS(SELECT 1 FROM game_online_rooms r WHERE r.id=kuro_d1_matchmaking_queue.room_id AND r.game_id=kuro_d1_matchmaking_queue.game_id))" +
        ")"
      ).bind(gameId, new Date(Date.now() - 2 * 60 * 1000).toISOString()).run();

      if (queueAction === "join") {
        await queue.prepare(
          "INSERT INTO kuro_d1_matchmaking_queue " +
          "(game_id,user_id,status,room_id,created_at,last_seen_at,matched_at,match_rule,acknowledged_at,lobby_open) " +
          "VALUES(?,?,'waiting',NULL,?,?,NULL,?,NULL,1) " +
          "ON CONFLICT(game_id,user_id) DO UPDATE SET " +
          "status=CASE WHEN status='matched' THEN status ELSE 'waiting' END, " +
          "room_id=CASE WHEN status='matched' THEN room_id ELSE NULL END, " +
          "created_at=CASE WHEN status='waiting' AND match_rule=excluded.match_rule THEN created_at ELSE excluded.created_at END, " +
          "last_seen_at=excluded.last_seen_at, " +
          "matched_at=CASE WHEN status='matched' THEN matched_at ELSE NULL END, " +
          "acknowledged_at=CASE WHEN status='matched' THEN acknowledged_at ELSE NULL END, " +
          "lobby_open=CASE WHEN status='matched' THEN lobby_open ELSE 1 END, " +
          "match_rule=CASE WHEN status='matched' THEN match_rule ELSE excluded.match_rule END"
        ).bind(gameId, userId, queueNow, queueNow, ruleMode).run();
      } else {
        const touched = await queue.prepare(
          "UPDATE kuro_d1_matchmaking_queue SET last_seen_at=? WHERE game_id=? AND user_id=?"
        ).bind(queueNow, gameId, userId).run();
        if (Number(touched?.meta?.changes || 0) === 0) {
          return json({ status: "cancelled", source: "cloudflare-d1" });
        }
      }

      let current = await queue.prepare(
        "SELECT status,room_id,match_rule FROM kuro_d1_matchmaking_queue WHERE game_id=? AND user_id=? LIMIT 1"
      ).bind(gameId, userId).first();
      if (!current) return json({ status: "cancelled", source: "cloudflare-d1" });
      if (current.status === "matched" && validQueueRoomId(String(current.room_id || ""))) {
        const existingRule = String(current.match_rule || ruleMode);
        const existingPlayerIds = await getQueuePlayersForRule(String(current.room_id), existingRule);
        const sevensRoom = await includeSevensRoom(String(current.room_id), existingPlayerIds);
        return json({
          status: "matched", roomId: String(current.room_id), ruleMode: existingRule,
          playerIds: existingPlayerIds, ...sevensRoom, source: "cloudflare-d1"
        });
      }

      if (kind === "unon") {
        await queue.prepare(
          "WITH lobby AS (" +
            "SELECT room_id,COUNT(*) AS player_count,MIN(created_at) AS oldest_created " +
            "FROM kuro_d1_matchmaking_queue " +
            "WHERE game_id=? AND status='matched' AND match_rule=? AND lobby_open=1 AND last_seen_at>=? " +
            "GROUP BY room_id HAVING COUNT(*)<4 " +
            "ORDER BY player_count DESC,oldest_created ASC LIMIT 1" +
          ") " +
          "UPDATE kuro_d1_matchmaking_queue SET status='matched',room_id=(SELECT room_id FROM lobby), " +
          "matched_at=?,acknowledged_at=NULL,lobby_open=1 " +
          "WHERE game_id=? AND user_id=? AND status='waiting' AND EXISTS(SELECT 1 FROM lobby) RETURNING room_id"
        ).bind(gameId, ruleMode, lobbyStaleBefore, queueNow, gameId, userId).all();
        current = await queue.prepare(
          "SELECT status,room_id,match_rule FROM kuro_d1_matchmaking_queue WHERE game_id=? AND user_id=? LIMIT 1"
        ).bind(gameId, userId).first();
      }

      if (current?.status !== "matched") {
        const reservationRoomId = crypto.randomUUID();
        const matchStaleBefore = new Date(Date.now() - (kind === "unon" ? 20000 : 25000)).toISOString();
        const currentGame = aiMatchSettings?.games?.find(item => item.gameId === gameId);
        const maxAiPerRoom = Math.max(
          0,
          aiMatchSettings?.enabled === true && currentGame?.enabled === true
            ? Number(currentGame.maxAiPerRoom) || 0
            : 0
        );
        const allowTestRelease = aiMatchSettings?.testReleaseEnabled === true ? 1 : 0;
        await queue.prepare(
          "WITH ranked AS (" +
            "SELECT q.user_id,q.created_at," +
            "CASE WHEN EXISTS(SELECT 1 FROM kuro_ai_release_bots b WHERE b.game_id=q.game_id AND b.user_id=q.user_id AND b.status='waiting') THEN 1 ELSE 0 END AS is_ai," +
            "ROW_NUMBER() OVER (PARTITION BY CASE WHEN EXISTS(" +
              "SELECT 1 FROM kuro_ai_release_bots b WHERE b.game_id=q.game_id AND b.user_id=q.user_id AND b.status='waiting'" +
            ") THEN 1 ELSE 0 END ORDER BY q.created_at ASC,q.user_id ASC) AS seat_rank " +
            "FROM kuro_d1_matchmaking_queue q WHERE q.game_id=? AND q.status='waiting' AND q.match_rule=? AND (" +
              "(NOT EXISTS(SELECT 1 FROM kuro_ai_release_bots b WHERE b.game_id=q.game_id AND b.user_id=q.user_id AND b.status='waiting') AND q.last_seen_at>=?) OR " +
              "(?=1 AND EXISTS(SELECT 1 FROM kuro_ai_release_bots b JOIN kuro_ai_release_jobs j ON j.id=b.job_id " +
                "WHERE b.game_id=q.game_id AND b.user_id=q.user_id AND b.status='waiting' AND j.status='active' AND (?=1 OR j.test_mode=0)))" +
            ")" +
          "), selected AS (" +
            "SELECT user_id,created_at,is_ai FROM ranked WHERE is_ai=0 OR seat_rank<=? " +
            "ORDER BY CASE WHEN user_id=? THEN 0 ELSE is_ai END,created_at ASC,user_id ASC LIMIT 4" +
          "), summary AS (" +
            "SELECT COUNT(*) AS player_count,MIN(created_at) AS oldest_created FROM selected" +
          "), eligible AS (" +
            "SELECT user_id FROM selected WHERE ((SELECT player_count FROM summary)=4 OR " +
            "((SELECT player_count FROM summary)>=2 AND datetime((SELECT oldest_created FROM summary))<=datetime(?))) " +
            "AND EXISTS(SELECT 1 FROM selected WHERE is_ai=0)" +
          ") " +
          "UPDATE kuro_d1_matchmaking_queue SET status='matched',room_id=?,matched_at=?,last_seen_at=?,acknowledged_at=NULL,lobby_open=1 " +
          "WHERE game_id=? AND status='waiting' AND match_rule=? AND user_id IN (SELECT user_id FROM eligible) " +
          "AND (SELECT player_count FROM summary)>=2 RETURNING user_id"
        ).bind(
          gameId, ruleMode, matchStaleBefore, maxAiPerRoom, allowTestRelease,
          maxAiPerRoom, userId, waitBefore, reservationRoomId, queueNow, queueNow, gameId, ruleMode
        ).all();
        current = await queue.prepare(
          "SELECT status,room_id,match_rule FROM kuro_d1_matchmaking_queue WHERE game_id=? AND user_id=? LIMIT 1"
        ).bind(gameId, userId).first();
      }

      if (!current || current.status !== "matched" || !validQueueRoomId(String(current.room_id || ""))) {
        return json({ status: "waiting", source: "cloudflare-d1" });
      }
      const targetRule = String(current.match_rule || ruleMode);
      const playerIds = await getQueuePlayersForRule(String(current.room_id), targetRule);
      if (playerIds.length < 2 || playerIds.length > 4 || !playerIds.includes(userId)) {
        console.error("KURO D1 native matchmaking reservation is incomplete", {
          gameId, roomId: current.room_id, kind, playerCount: playerIds.length
        });
        return json({ error: "matchmaking_reservation_incomplete" }, 503);
      }
      const sevensRoom = await includeSevensRoom(String(current.room_id), playerIds);
      return json({
        status: "matched", roomId: String(current.room_id), ruleMode: targetRule, playerIds,
        ...sevensRoom, source: "cloudflare-d1"
      });
    }

    if (action === "world_list") {
      const activeBefore = new Date(Date.now() - 90000).toISOString();
      const rows = await onlineDb.prepare(
        "SELECT w.id,w.name,(w.owner_user_id=?) AS isOwner,w.seed,w.created_at AS createdAt,w.updated_at AS updatedAt," +
        "CASE WHEN w.password_hash<>'' THEN 1 ELSE 0 END AS hasPassword," +
        "(SELECT COUNT(*) FROM game_online_room_members m WHERE m.room_id=w.id AND m.last_seen_at>=?) AS playerCount " +
        "FROM game_worlds w WHERE w.game_id=? ORDER BY w.updated_at DESC,w.created_at DESC LIMIT 100"
      ).bind(userId, activeBefore, gameId).all();
      return json({
        worlds: (Array.isArray(rows?.results) ? rows.results : []).map(row => ({
          id: String(row.id), name: String(row.name), isOwner: Number(row.isOwner) === 1,
          seed: Number(row.seed) || 0, createdAt: row.createdAt, updatedAt: row.updatedAt,
          hasPassword: Number(row.hasPassword) === 1, playerCount: Number(row.playerCount) || 0
        })),
        source: "cloudflare-d1"
      });
    }

    if (action === "world_create") {
      const name = String(body.name || "").trim();
      const passwordHash = String(body.passwordHash || "");
      const seed = Math.max(0, Math.min(9972, Math.floor(Number(body.seed) || 0)));
      if (!name || Array.from(name).length > 32 || Array.from(name).some(char => char.charCodeAt(0) < 32)) {
        return json({ error: "invalid_world_name" }, 400);
      }
      if (passwordHash && !/^[0-9a-f]{64}$/i.test(passwordHash)) {
        return json({ error: "invalid_world_password_hash" }, 400);
      }
      const worldId = String(body.worldId || "");
      if (!validKuroPublicUserId(worldId)) return json({ error: "invalid_world_id" }, 400);
      const existingWorldId = await onlineDb.prepare(
        "SELECT id FROM game_worlds WHERE id=? LIMIT 1"
      ).bind(worldId).first();
      if (existingWorldId) return json({ error: "world_id_conflict" }, 409);
      const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
      const expiresAt = "2099-12-31T23:59:59.000Z";
      let created = false;
      for (let attempt = 0; attempt < 8 && !created; attempt++) {
        const bytes = new Uint8Array(6);
        crypto.getRandomValues(bytes);
        const roomCode = Array.from(bytes, byte => alphabet[byte % alphabet.length]).join("");
        const world = {
          kind: "user-world", worldVersion: 2, worldId, name, seed,
          createdBy: userId
        };
        try {
          await onlineDb.batch([
            onlineDb.prepare(
              "INSERT INTO game_worlds(id,game_id,owner_user_id,name,password_hash,seed,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)"
            ).bind(worldId, gameId, userId, name, passwordHash.toLowerCase(), seed, now, now),
            onlineDb.prepare(
              "INSERT INTO game_online_rooms(id,game_id,room_code,host_user_id,max_players,player_count,status,created_at,expires_at,game_data) " +
              "VALUES(?,?,?,?,?,1,'waiting',?,?,?)"
            ).bind(worldId, gameId, roomCode, userId, 35, now, expiresAt, JSON.stringify(world)),
            onlineDb.prepare(
              "INSERT INTO game_online_room_members(room_id,user_id,joined_at,last_seen_at) VALUES(?,?,?,?)"
            ).bind(worldId, userId, now, now)
          ]);
          created = true;
        } catch (error) {
          const existing = await onlineDb.prepare(
            "SELECT id FROM game_worlds WHERE id=? LIMIT 1"
          ).bind(worldId).first();
          if (existing) throw error;
          if (attempt === 7) {
            console.error("KURO D1 world creation failed", error?.message || error);
            return json({ error: "world_create_failed" }, 503);
          }
        }
      }
      const room = await onlineDb.prepare(
        "SELECT id,game_id,room_code,host_user_id,max_players,player_count,status,created_at,expires_at,game_data " +
        "FROM game_online_rooms WHERE id=? AND game_id=? LIMIT 1"
      ).bind(worldId, gameId).first();
      if (!room) return json({ error: "world_create_failed" }, 503);
      return json({
        world: { id: worldId, name, isOwner: true, seed, hasPassword: !!passwordHash, createdAt: now, updatedAt: now, playerCount: 1 },
        room: { ...room, game_data: parseKuroD1OnlineJson(room.game_data, {}) },
        members: await getKuroD1OnlineRoomMembers(onlineDb, worldId, true),
        source: "cloudflare-d1"
      });
    }

    if (action === "world_delete") {
      const worldId = String(body.worldId || "");
      if (!validKuroPublicUserId(worldId)) return json({ error: "invalid_world_id" }, 400);
      const world = await onlineDb.prepare(
        "SELECT id,owner_user_id FROM game_worlds WHERE id=? AND game_id=? LIMIT 1"
      ).bind(worldId, gameId).first();
      if (!world) return json({ error: "world_not_found" }, 404);
      if (String(world.owner_user_id) !== userId) return json({ error: "world_owner_required" }, 403);
      await onlineDb.batch([
        onlineDb.prepare("DELETE FROM game_world_saved_blocks WHERE game_id=? AND world_id=?").bind(gameId, worldId),
        onlineDb.prepare("DELETE FROM game_online_room_messages WHERE room_id=?").bind(worldId),
        onlineDb.prepare("DELETE FROM game_online_room_members WHERE room_id=?").bind(worldId),
        onlineDb.prepare("DELETE FROM game_online_rooms WHERE id=? AND game_id=?").bind(worldId, gameId),
        onlineDb.prepare("DELETE FROM game_worlds WHERE id=? AND game_id=? AND owner_user_id=?").bind(worldId, gameId, userId)
      ]);
      return json({ ok: true, worldId, source: "cloudflare-d1" });
    }

    if (action === "world_join") {
      const worldId = String(body.worldId || "");
      if (worldId) {
        if (!validKuroPublicUserId(worldId)) return json({ error: "invalid_world_id" }, 400);
        const world = await onlineDb.prepare(
          "SELECT id,name,owner_user_id,password_hash,seed,created_at,updated_at " +
          "FROM game_worlds WHERE id=? AND game_id=? LIMIT 1"
        ).bind(worldId, gameId).first();
        if (!world) return json({ error: "world_not_found" }, 404);
        const suppliedPasswordHash = String(body.passwordHash || "").toLowerCase();
        if (world.password_hash && (!/^[0-9a-f]{64}$/.test(suppliedPasswordHash) || suppliedPasswordHash !== String(world.password_hash))) {
          return json({ error: suppliedPasswordHash ? "world_password_invalid" : "world_password_required" }, 403);
        }
        const staleBefore = new Date(Date.now() - 90000).toISOString();
        const roomExists = await onlineDb.prepare(
          "SELECT id,status FROM game_online_rooms WHERE id=? AND game_id=? LIMIT 1"
        ).bind(worldId, gameId).first();
        if (!roomExists || roomExists.status === "closed") return json({ error: "world_not_found" }, 404);
        await onlineDb.batch([
          onlineDb.prepare("DELETE FROM game_online_room_members WHERE room_id=? AND last_seen_at<?")
            .bind(worldId, staleBefore),
          onlineDb.prepare(
            "INSERT INTO game_online_room_members(room_id,user_id,joined_at,last_seen_at) " +
            "SELECT ?,?,?,? WHERE (SELECT COUNT(*) FROM game_online_room_members WHERE room_id=?)<35 " +
            "OR EXISTS(SELECT 1 FROM game_online_room_members WHERE room_id=? AND user_id=?) " +
            "ON CONFLICT(room_id,user_id) DO UPDATE SET last_seen_at=excluded.last_seen_at"
          ).bind(worldId, userId, now, now, worldId, worldId, userId),
          onlineDb.prepare(
            "UPDATE game_online_rooms SET status='waiting',expires_at='2099-12-31T23:59:59.000Z'," +
            "player_count=(SELECT COUNT(*) FROM game_online_room_members WHERE room_id=?)," +
            "host_user_id=CASE WHEN EXISTS(SELECT 1 FROM game_online_room_members WHERE room_id=? AND user_id=host_user_id) " +
            "THEN host_user_id ELSE (SELECT user_id FROM game_online_room_members WHERE room_id=? ORDER BY joined_at,user_id LIMIT 1) END " +
            "WHERE id=? AND game_id=?"
          ).bind(worldId, worldId, worldId, worldId, gameId)
        ]);
        const membership = await onlineDb.prepare(
          "SELECT 1 AS member FROM game_online_room_members WHERE room_id=? AND user_id=? LIMIT 1"
        ).bind(worldId, userId).first();
        if (!membership) return json({ error: "world_full" }, 409);
        const room = await onlineDb.prepare(
          "SELECT id,game_id,room_code,host_user_id,max_players,player_count,status,created_at,expires_at,game_data " +
          "FROM game_online_rooms WHERE id=? AND game_id=? LIMIT 1"
        ).bind(worldId, gameId).first();
        if (!room) return json({ error: "world_not_found" }, 404);
        const playerCount = await onlineDb.prepare(
          "SELECT COUNT(*) AS count FROM game_online_room_members WHERE room_id=?"
        ).bind(worldId).first();
        return json({
          world: {
            id: String(world.id), name: String(world.name), isOwner: String(world.owner_user_id) === userId,
            seed: Number(world.seed) || 0, hasPassword: !!world.password_hash,
            createdAt: world.created_at, updatedAt: world.updated_at,
            playerCount: Number(playerCount?.count) || 0
          },
          room: { ...room, game_data: parseKuroD1OnlineJson(room.game_data, {}) },
          members: await getKuroD1OnlineRoomMembers(onlineDb, worldId),
          source: "cloudflare-d1"
        });
      }

      // Compatibility with the former single shared world. New clients always provide worldId.
      const staleBefore = new Date(Date.now() - 30000).toISOString();
      const expiresAt = "2099-12-31T23:59:59.000Z";
      const worldData = JSON.stringify({ kind: "shared-world", worldVersion: 1 });
      await onlineDb.batch([
        onlineDb.prepare(
          "INSERT OR IGNORE INTO game_online_rooms(id,game_id,room_code,host_user_id,max_players,player_count,status,created_at,expires_at,game_data) " +
          "VALUES(?,?,?,NULL,?,0,'waiting',?,?,?)"
        ).bind(KURO_SHARED_WORLD_ROOM_ID, KURO_SHARED_WORLD_GAME_ID, "W0RLD3", KURO_SHARED_WORLD_MAX_PLAYERS, now, expiresAt, worldData),
        onlineDb.prepare("DELETE FROM game_online_room_members WHERE room_id=? AND last_seen_at<?")
          .bind(KURO_SHARED_WORLD_ROOM_ID, staleBefore),
        onlineDb.prepare(
          "INSERT INTO game_online_room_members(room_id,user_id,joined_at,last_seen_at) " +
          "SELECT ?,?,?,? WHERE (SELECT COUNT(*) FROM game_online_room_members WHERE room_id=?)<? " +
          "OR EXISTS(SELECT 1 FROM game_online_room_members WHERE room_id=? AND user_id=?) " +
          "ON CONFLICT(room_id,user_id) DO UPDATE SET last_seen_at=excluded.last_seen_at"
        ).bind(KURO_SHARED_WORLD_ROOM_ID, userId, now, now, KURO_SHARED_WORLD_ROOM_ID, KURO_SHARED_WORLD_MAX_PLAYERS, KURO_SHARED_WORLD_ROOM_ID, userId),
        onlineDb.prepare(
          "UPDATE game_online_rooms SET status='waiting',expires_at=?,player_count=(SELECT COUNT(*) FROM game_online_room_members WHERE room_id=?)," +
          "host_user_id=CASE WHEN EXISTS(SELECT 1 FROM game_online_room_members WHERE room_id=? AND user_id=host_user_id) " +
          "THEN host_user_id ELSE (SELECT user_id FROM game_online_room_members WHERE room_id=? ORDER BY joined_at ASC,user_id ASC LIMIT 1) END " +
          "WHERE id=? AND game_id=?"
        ).bind(expiresAt, KURO_SHARED_WORLD_ROOM_ID, KURO_SHARED_WORLD_ROOM_ID, KURO_SHARED_WORLD_ROOM_ID, KURO_SHARED_WORLD_ROOM_ID, KURO_SHARED_WORLD_GAME_ID)
      ]);
      const membership = await onlineDb.prepare(
        "SELECT 1 AS member FROM game_online_room_members WHERE room_id=? AND user_id=? LIMIT 1"
      ).bind(KURO_SHARED_WORLD_ROOM_ID, userId).first();
      if (!membership) return json({ error: "shared_world_full" }, 409);
      const worldRoom = await onlineDb.prepare(
        "SELECT id,game_id,room_code,host_user_id,max_players,player_count,status,created_at,expires_at,game_data " +
        "FROM game_online_rooms WHERE id=? AND game_id=? LIMIT 1"
      ).bind(KURO_SHARED_WORLD_ROOM_ID, KURO_SHARED_WORLD_GAME_ID).first();
      if (!worldRoom) return json({ error: "shared_world_unavailable" }, 503);
      return json({
        room: { ...worldRoom, game_data: parseKuroD1OnlineJson(worldRoom.game_data, {}) },
        members: await getKuroD1OnlineRoomMembers(onlineDb, KURO_SHARED_WORLD_ROOM_ID),
        source: "cloudflare-d1"
      });
    }

    if (action === "world_blocks_get" || action === "world_blocks_save") {
      const worldId = String(body.worldId || "");
      if (worldId) {
        if (!validKuroPublicUserId(worldId)) return json({ error: "invalid_world_id" }, 400);
        const membership = await onlineDb.prepare(
          "SELECT 1 AS member FROM game_online_room_members WHERE room_id=? AND user_id=? LIMIT 1"
        ).bind(worldId, userId).first();
        if (!membership) return json({ error: "world_membership_required" }, 403);
        const world = await onlineDb.prepare(
          "SELECT id FROM game_worlds WHERE id=? AND game_id=? LIMIT 1"
        ).bind(worldId, gameId).first();
        if (!world) return json({ error: "world_not_found" }, 404);
        if (action === "world_blocks_get") {
          const limit = Math.max(500, Math.min(5000, Math.floor(Number(body.limit) || 5000)));
          const offset = Math.max(0, Math.min(1000000, Math.floor(Number(body.offset) || 0)));
          const rows = await onlineDb.prepare(
            "SELECT block_key AS key,block_value AS value FROM game_world_saved_blocks WHERE game_id=? AND world_id=? " +
            "ORDER BY block_key ASC LIMIT ? OFFSET ?"
          ).bind(gameId, worldId, limit, offset).all();
          const blocks = (Array.isArray(rows?.results) ? rows.results : []).map(row => ({
            key: Number(row.key), value: Number(row.value)
          }));
          return json({ blocks, nextOffset: blocks.length === limit ? offset + blocks.length : null, source: "cloudflare-d1" });
        }
        if (!Array.isArray(body.changes) || body.changes.length < 1 || body.changes.length > 200) {
          return json({ error: "invalid_world_changes" }, 400);
        }
        const changes = new Map();
        for (const change of body.changes) {
          const key = Number(change?.key), value = Number(change?.value);
          if (!Number.isSafeInteger(key) || key < 0 || key >= KURO_SHARED_WORLD_BLOCK_LIMIT ||
              !Number.isInteger(value) || value < 0 || value > 255) return json({ error: "invalid_world_block" }, 400);
          changes.set(key, value);
        }
        const updatedAt = new Date().toISOString();
        const statements = Array.from(changes.entries()).map(([key, value]) =>
          onlineDb.prepare(
            "INSERT INTO game_world_saved_blocks(game_id,world_id,block_key,block_value,updated_by,updated_at) VALUES(?,?,?,?,?,?) " +
            "ON CONFLICT(game_id,world_id,block_key) DO UPDATE SET block_value=excluded.block_value,updated_by=excluded.updated_by,updated_at=excluded.updated_at"
          ).bind(gameId, worldId, key, value, userId, updatedAt)
        );
        statements.push(onlineDb.prepare(
          "UPDATE game_worlds SET updated_at=? WHERE id=? AND game_id=?"
        ).bind(updatedAt, worldId, gameId));
        await onlineDb.batch(statements);
        return json({ ok: true, saved: changes.size, updatedAt, source: "cloudflare-d1" });
      }

      // Compatibility with the legacy single shared map.
      const membership = await onlineDb.prepare(
        "SELECT 1 AS member FROM game_online_room_members WHERE room_id=? AND user_id=? LIMIT 1"
      ).bind(KURO_SHARED_WORLD_ROOM_ID, userId).first();
      if (!membership) return json({ error: "shared_world_membership_required" }, 403);
      if (action === "world_blocks_get") {
        const limit = Math.max(500, Math.min(5000, Math.floor(Number(body.limit) || 5000)));
        const offset = Math.max(0, Math.min(1000000, Math.floor(Number(body.offset) || 0)));
        const rows = await onlineDb.prepare(
          "SELECT block_key AS key,block_value AS value FROM game_world_blocks WHERE game_id=? ORDER BY block_key ASC LIMIT ? OFFSET ?"
        ).bind(KURO_SHARED_WORLD_GAME_ID, limit, offset).all();
        const blocks = (Array.isArray(rows?.results) ? rows.results : []).map(row => ({ key: Number(row.key), value: Number(row.value) }));
        return json({ blocks, nextOffset: blocks.length === limit ? offset + blocks.length : null, source: "cloudflare-d1" });
      }
      if (!Array.isArray(body.changes) || body.changes.length < 1 || body.changes.length > 200) return json({ error: "invalid_world_changes" }, 400);
      const changes = new Map();
      for (const change of body.changes) {
        const key=Number(change?.key),value=Number(change?.value);
        if(!Number.isSafeInteger(key)||key<0||key>=KURO_SHARED_WORLD_BLOCK_LIMIT||!Number.isInteger(value)||value<0||value>255) return json({error:"invalid_world_block"},400);
        changes.set(key,value);
      }
      const updatedAt=new Date().toISOString();
      await onlineDb.batch(Array.from(changes.entries()).map(([key,value])=>onlineDb.prepare(
        "INSERT INTO game_world_blocks(game_id,block_key,block_value,updated_by,updated_at) VALUES(?,?,?,?,?) " +
        "ON CONFLICT(game_id,block_key) DO UPDATE SET block_value=excluded.block_value,updated_by=excluded.updated_by,updated_at=excluded.updated_at"
      ).bind(KURO_SHARED_WORLD_GAME_ID,key,value,userId,updatedAt)));
      return json({ok:true,saved:changes.size,updatedAt,source:"cloudflare-d1"});
    }

    const findRoom = async () => validRoomId
      ? onlineDb.prepare("SELECT * FROM game_online_rooms WHERE id=? AND game_id=? LIMIT 1").bind(roomId, gameId).first()
      : null;

    if (action === "room_list") {
      const rows = await onlineDb.prepare(
        "SELECT r.id,r.room_code," +
        "(SELECT COUNT(*) FROM game_online_room_members m WHERE m.room_id=r.id) AS player_count," +
        "r.max_players,r.created_at FROM game_online_rooms r " +
        "WHERE r.game_id=? AND r.status='waiting' AND r.expires_at>? " +
        "AND (SELECT COUNT(*) FROM game_online_room_members m WHERE m.room_id=r.id)<r.max_players " +
        "ORDER BY r.created_at DESC LIMIT 20"
      ).bind(gameId, now).all();
      const rooms = Array.isArray(rows?.results) ? rows.results : [];
      // Supabase public game room tables were retired; D1 is the only room authority.
      return json({ rooms, source: "cloudflare-d1" });
    }

    if (action === "room_create") {
      const maxAllowed = gameId === sevensGameId || gameId === unonGameId ? 4 : (gameId === daifugoGameId ? 2 : 35);
      const maxPlayers = Math.max(2, Math.min(maxAllowed, Math.floor(Number(body.maxPlayers) || 4)));
      const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
      const expiresAt = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
      for (let attempt = 0; attempt < 8; attempt++) {
        const random = new Uint8Array(6);
        crypto.getRandomValues(random);
        const code = Array.from(random, byte => alphabet[byte % alphabet.length]).join("");
        const id = crypto.randomUUID();
        try {
          await onlineDb.batch([
            onlineDb.prepare(
              "INSERT INTO game_online_rooms(id,game_id,room_code,host_user_id,max_players,player_count,status,created_at,expires_at) " +
              "VALUES(?,?,?,?,?,1,'waiting',?,?)"
            ).bind(id, gameId, code, userId, maxPlayers, now, expiresAt),
            onlineDb.prepare(
              "INSERT INTO game_online_room_members(room_id,user_id,joined_at,last_seen_at) VALUES(?,?,?,?)"
            ).bind(id, userId, now, now)
          ]);
          let created = await onlineDb.prepare(
            "SELECT id,game_id,room_code,host_user_id,max_players,player_count,status,created_at,expires_at,game_data " +
            "FROM game_online_rooms WHERE id=? LIMIT 1"
          ).bind(id).first();
          if (gameId === werewolfGameId) {
            try {
              await initializeKuroD1WerewolfRoom(onlineDb, id, userId);
            } catch (error) {
              await onlineDb.batch([
                onlineDb.prepare("DELETE FROM game_online_room_members WHERE room_id=?").bind(id),
                onlineDb.prepare("DELETE FROM game_online_rooms WHERE id=? AND game_id=?").bind(id, gameId)
              ]);
              if (error instanceof WerewolfD1Error) return json({ error: error.code }, error.status);
              throw error;
            }
            created = await onlineDb.prepare(
              "SELECT id,game_id,room_code,host_user_id,max_players,player_count,status,created_at,expires_at,game_data " +
              "FROM game_online_rooms WHERE id=? LIMIT 1"
            ).bind(id).first();
          }
          return json({
            room: { ...created, game_data: parseKuroD1OnlineJson(created?.game_data, null) },
            members: await getKuroD1OnlineRoomMembers(onlineDb, id, true),
            source: "cloudflare-d1"
          });
        } catch (error) {
          if (attempt === 7) {
            console.error("KURO D1 room creation failed", error?.message || error);
            return json({ error: "room_create_failed" }, 503);
          }
        }
      }
      return json({ error: "room_code_unavailable" }, 503);
    }

    if (action === "room_join") {
      if (!/^[A-Z0-9]{6}$/.test(roomCode)) return json({ error: "invalid_room_code" }, 400);
      const room = await onlineDb.prepare(
        "SELECT * FROM game_online_rooms WHERE game_id=? AND room_code=? LIMIT 1"
      ).bind(gameId, roomCode).first();
      if (!room) return json({ error: "room_not_found" }, 404);
      if (room.status !== "waiting" || String(room.expires_at || "") <= now) {
        return json({ error: "room_not_found" }, 404);
      }
      const staleBefore = new Date(Date.now() - 30000).toISOString();
      await onlineDb.batch([
        onlineDb.prepare(
          "DELETE FROM game_online_room_members WHERE room_id=? AND last_seen_at<? AND user_id<>?"
        ).bind(room.id, staleBefore, KURO_AI_PLAYER_ID),
        onlineDb.prepare(
          "INSERT INTO game_online_room_members(room_id,user_id,joined_at,last_seen_at) " +
          "SELECT id,?,?,? FROM game_online_rooms r WHERE id=? AND game_id=? AND status='waiting' AND expires_at>? " +
          "AND (EXISTS(SELECT 1 FROM game_online_room_members WHERE room_id=r.id AND user_id=?) " +
          "OR (SELECT COUNT(*) FROM game_online_room_members WHERE room_id=r.id)<r.max_players) " +
          "ON CONFLICT(room_id,user_id) DO UPDATE SET last_seen_at=excluded.last_seen_at"
        ).bind(userId, now, now, room.id, gameId, now, userId),
        onlineDb.prepare(
          "UPDATE game_online_rooms SET " +
          "player_count=(SELECT COUNT(*) FROM game_online_room_members WHERE room_id=?), " +
          "host_user_id=CASE WHEN host_user_id IS NULL OR NOT EXISTS(" +
          "SELECT 1 FROM game_online_room_members WHERE room_id=? AND user_id=host_user_id) " +
          "THEN (SELECT user_id FROM game_online_room_members WHERE room_id=? ORDER BY joined_at ASC,user_id ASC LIMIT 1) " +
          "ELSE host_user_id END WHERE id=? AND game_id=?"
        ).bind(room.id, room.id, room.id, room.id, gameId)
      ]);
      const joined = await onlineDb.prepare(
        "SELECT 1 AS joined FROM game_online_room_members WHERE room_id=? AND user_id=? LIMIT 1"
      ).bind(room.id, userId).first();
      if (!joined) return json({ error: "room_full" }, 409);
      let updatedRoom = await onlineDb.prepare(
        "SELECT id,game_id,room_code,host_user_id,max_players,player_count,status,created_at,expires_at,game_data " +
        "FROM game_online_rooms WHERE id=? LIMIT 1"
      ).bind(room.id).first();
      if (gameId === werewolfGameId) {
        try {
          await joinKuroD1WerewolfRoom(onlineDb, room.id, userId);
          await syncKuroD1WerewolfRoomMembers(onlineDb, room.id);
        } catch (error) {
          await removeKuroD1OnlineRoomMember(onlineDb, room.id, userId);
          if (error instanceof WerewolfD1Error) return json({ error: error.code }, error.status);
          throw error;
        }
        updatedRoom = await onlineDb.prepare(
          "SELECT id,game_id,room_code,host_user_id,max_players,player_count,status,created_at,expires_at,game_data " +
          "FROM game_online_rooms WHERE id=? LIMIT 1"
        ).bind(room.id).first();
      }
      return json({
        room: { ...updatedRoom, game_data: parseKuroD1OnlineJson(updatedRoom?.game_data, null) },
        members: await getKuroD1OnlineRoomMembers(onlineDb, room.id),
        source: "cloudflare-d1"
      });
    }

    if (!validRoomId) return json({ error: "invalid_room_id" }, 400);
    const room = await findRoom();
    if (!room) return json({ error: "room_not_found" }, 404);

    if (action === "unon_room_set_started") {
      if (gameId !== unonGameId) return json({ error: "unon_game_not_supported" }, 404);
      if (room.host_user_id !== userId) return json({ error: "host_required" }, 403);
      const member = await onlineDb.prepare(
        "SELECT 1 AS member FROM game_online_room_members WHERE room_id=? AND user_id=? LIMIT 1"
      ).bind(roomId, userId).first();
      if (!member) return json({ error: "room_membership_required" }, 403);
      const started = body.started !== false;
      if (started) {
        if (room.status === "closed") return json({ error: "room_closed" }, 410);
        await onlineDb.prepare(
          "UPDATE game_online_rooms SET status='playing' WHERE id=? AND game_id=? AND host_user_id=? AND status IN ('waiting','playing')"
        ).bind(roomId, gameId, userId).run();
        const current = await onlineDb.prepare(
          "SELECT status FROM game_online_rooms WHERE id=? AND game_id=? LIMIT 1"
        ).bind(roomId, gameId).first();
        if (current?.status !== "playing") return json({ error: "room_state_conflict" }, 409);
        await onlineDb.prepare(
          "UPDATE kuro_d1_matchmaking_queue SET lobby_open=0 WHERE game_id=? AND room_id=? AND status='matched'"
        ).bind(gameId, roomId).run();
        return json({ ok: true, started: true, source: "cloudflare-d1" });
      }
      if (room.status === "closed") return json({ error: "room_closed" }, 410);
      if (room.status === "playing") {
        await onlineDb.prepare(
          "UPDATE game_online_rooms SET status='waiting' WHERE id=? AND game_id=? AND host_user_id=? AND status='playing'"
        ).bind(roomId, gameId, userId).run();
      }
      const current = await onlineDb.prepare(
        "SELECT status FROM game_online_rooms WHERE id=? AND game_id=? LIMIT 1"
      ).bind(roomId, gameId).first();
      if (current?.status !== "waiting") return json({ error: "room_state_conflict" }, 409);
      await onlineDb.prepare(
        "UPDATE kuro_d1_matchmaking_queue SET lobby_open=1 WHERE game_id=? AND room_id=? AND status='matched'"
      ).bind(gameId, roomId).run();
      return json({ ok: true, started: false, source: "cloudflare-d1" });
    }

    if (action === "member_check") {
      const member = await onlineDb.prepare(
        "SELECT 1 AS member FROM game_online_room_members WHERE room_id=? AND user_id=? LIMIT 1"
      ).bind(roomId, userId).first();
      if (!member) return json({ error: "room_membership_required" }, 403);
      return json({
        roomStatus: room.status,
        hostUserId: room.host_user_id || null,
        members: await getKuroD1OnlineRoomMembers(onlineDb, roomId, true),
        source: "cloudflare-d1"
      });
    }

    if (action === "room_disband") {
      if (room.host_user_id !== userId) return json({ error: "host_required" }, 403);
      if (room.status !== "closed") {
        const result = await onlineDb.prepare(
          "UPDATE game_online_rooms SET status='closed',player_count=0 WHERE id=? AND game_id=? AND host_user_id=?"
        ).bind(roomId, gameId, userId).run();
        if (Number(result?.meta?.changes || 0) !== 1) return json({ error: "room_state_conflict" }, 409);
      }
      await onlineDb.prepare(
        "DELETE FROM game_online_matchmaking WHERE game_id=? AND room_id=?"
      ).bind(gameId, roomId).run();
      if (gameId === daifugoGameId) {
        await onlineDb.batch([
          onlineDb.prepare("DELETE FROM kuro_d1_matchmaking_queue WHERE game_id=? AND room_id=?")
            .bind(gameId, roomId),
          onlineDb.prepare("DELETE FROM game_online_room_members WHERE room_id=?").bind(roomId)
        ]);
      }
      if (gameId === werewolfGameId) {
        await onlineDb.prepare("DELETE FROM werewolf_private_sessions WHERE room_id=?").bind(roomId).run();
      }
      return json({ ok: true, disbanded: true, source: "cloudflare-d1" });
    }

    if (action === "room_state_get" || action === "room_state_update" ||
        action === "room_send" || action === "room_poll" || action === "room_heartbeat" || action === "room_leave") {
      const member = await onlineDb.prepare(
        "SELECT 1 AS member FROM game_online_room_members WHERE room_id=? AND user_id=? LIMIT 1"
      ).bind(roomId, userId).first();
      if (!member) return json({ error: "room_membership_required" }, 403);

      if (action === "room_state_get") {
        if (gameId === werewolfGameId) {
          try {
            const result = await readKuroD1WerewolfState(onlineDb, roomId, userId);
            return json({ ...result, source: "cloudflare-d1" });
          } catch (error) {
            if (error instanceof WerewolfD1Error) return json({ error: error.code }, error.status);
            throw error;
          }
        }
        const state = await onlineDb.prepare(
          "SELECT game_data,game_data_updated_at,status FROM game_online_rooms WHERE id=? AND game_id=? LIMIT 1"
        ).bind(roomId, gameId).first();
        return json({
          state: parseKuroD1OnlineJson(state?.game_data, null),
          updatedAt: state?.game_data_updated_at || null,
          roomStatus: state?.status || room.status,
          source: "cloudflare-d1"
        });
      }

      if (action === "room_state_update") {
        if (gameId === werewolfGameId) return json({ error: "server_authoritative_game_state" }, 403);
        if (gameId === daifugoGameId && room.status !== "waiting") {
          return json({ error: "room_not_waiting" }, 409);
        }
        if (!body.state || typeof body.state !== "object" || Array.isArray(body.state)) {
          return json({ error: "invalid_game_state" }, 400);
        }
        if (body.hostOnly === true && room.host_user_id !== userId) return json({ error: "host_required" }, 403);
        // Lobby state is client-writable, but the AI registration is server-owned.
        // Merge the registered AI descriptor back so ready/countdown updates cannot disable it.
        const currentStateRow = await onlineDb.prepare(
          "SELECT game_data FROM game_online_rooms WHERE id=? AND game_id=? LIMIT 1"
        ).bind(roomId, gameId).first();
        const currentRoomState = parseKuroD1OnlineJson(currentStateRow?.game_data, {});
        const nextRoomState = preserveKuroAiRoomMetadata(currentRoomState, body.state);
        const serialized = JSON.stringify(nextRoomState);
        if (new TextEncoder().encode(serialized).byteLength > 131072) return json({ error: "game_state_too_large" }, 413);
        const updatedAt = new Date().toISOString();
        const expected = typeof body.expectedUpdatedAt === "string" ? body.expectedUpdatedAt : null;
        const sql = "UPDATE game_online_rooms SET game_data=?,game_data_updated_at=? " +
          "WHERE id=? AND game_id=? AND EXISTS(SELECT 1 FROM game_online_room_members WHERE room_id=? AND user_id=?) " +
          (expected ? "AND game_data_updated_at=?" : "AND game_data_updated_at IS NULL");
        const params = expected
          ? [serialized, updatedAt, roomId, gameId, roomId, userId, expected]
          : [serialized, updatedAt, roomId, gameId, roomId, userId];
        const result = await onlineDb.prepare(sql).bind(...params).run();
        if (Number(result?.meta?.changes || 0) !== 1) return json({ ok: false, conflict: true, source: "cloudflare-d1" });
        return json({ ok: true, conflict: false, updatedAt, source: "cloudflare-d1" });
      }

      if (action === "room_send") {
        const type = typeof body.eventType === "string" ? body.eventType : "";
        if (!/^[A-Za-z0-9_-]{1,40}$/.test(type)) return json({ error: "invalid_event_type" }, 400);
        let payload;
        try { payload = JSON.stringify(Object.prototype.hasOwnProperty.call(body, "payload") ? body.payload : {}); }
        catch (_) { return json({ error: "invalid_payload" }, 400); }
        if (new TextEncoder().encode(payload).byteLength > 32768) return json({ error: "message_too_large" }, 413);
        if (room.status === "closed") return json({ error: "room_closed" }, 410);
        const result = await onlineDb.prepare(
          "INSERT INTO game_online_room_messages(room_id,sender_user_id,event_type,payload,created_at) VALUES(?,?,?,?,?)"
        ).bind(roomId, userId, type, payload, now).run();
        if (Number(result?.meta?.changes || 0) !== 1) return json({ error: "room_message_failed" }, 503);
        return json({ ok: true, messageId: Number(result?.meta?.last_row_id || 0), source: "cloudflare-d1" });
      }

      if (action === "room_poll") {
        const hasCursor = body.afterId !== null && body.afterId !== undefined;
        let afterId = hasCursor && Number.isSafeInteger(Number(body.afterId)) && Number(body.afterId) >= 0
          ? Number(body.afterId) : 0;
        if (!hasCursor) {
          const latest = await onlineDb.prepare(
            "SELECT id FROM game_online_room_messages WHERE room_id=? ORDER BY id DESC LIMIT 1"
          ).bind(roomId).first();
          afterId = latest ? Number(latest.id) : 0;
        }
        const heartbeat = await onlineDb.prepare(
          "UPDATE game_online_room_members SET last_seen_at=? WHERE room_id=? AND user_id=?"
        ).bind(now, roomId, userId).run();
        if (Number(heartbeat?.meta?.changes || 0) !== 1) return json({ error: "room_membership_required" }, 403);

        const staleBefore = new Date(Date.now() - 30000).toISOString();
        const stale = await onlineDb.prepare(
          "SELECT user_id FROM game_online_room_members WHERE room_id=? AND user_id<>? AND last_seen_at<? AND user_id<>?"
        ).bind(roomId, userId, staleBefore, KURO_AI_PLAYER_ID).all();
        for (const staleMember of (Array.isArray(stale?.results) ? stale.results : [])) {
          await removeKuroD1OnlineRoomMember(onlineDb, roomId, String(staleMember.user_id));
        }
        if (gameId === sevensGameId && Array.isArray(stale?.results) && stale.results.length) {
          const sevensRoom = await onlineDb.prepare(
            "SELECT status,(SELECT COUNT(*) FROM game_online_room_members WHERE room_id=?) AS member_count " +
            "FROM game_online_rooms WHERE id=? AND game_id=? LIMIT 1"
          ).bind(roomId, roomId, gameId).first();
          if (sevensRoom?.status === "waiting" && Number(sevensRoom.member_count || 0) < 2) {
            await onlineDb.batch([
              onlineDb.prepare(
                "UPDATE game_online_rooms SET status='closed',player_count=? WHERE id=? AND game_id=? AND status='waiting'"
              ).bind(Number(sevensRoom.member_count || 0), roomId, gameId),
              onlineDb.prepare("DELETE FROM game_sevens_room_votes WHERE room_id=?").bind(roomId),
              onlineDb.prepare("DELETE FROM kuro_d1_matchmaking_queue WHERE game_id=? AND room_id=? AND status='matched'")
                .bind(gameId, roomId)
            ]);
          }
        }
        if (gameId === daifugoGameId && Array.isArray(stale?.results) && stale.results.length) {
          await onlineDb.prepare(
            "DELETE FROM kuro_d1_matchmaking_queue WHERE game_id=? AND room_id=?"
          ).bind(gameId, roomId).run();
        }
        if (gameId === werewolfGameId && Array.isArray(stale?.results) && stale.results.length) {
          await syncKuroD1WerewolfRoomMembers(onlineDb, roomId);
        }

        const currentRoom = await onlineDb.prepare(
          "SELECT id,host_user_id,status FROM game_online_rooms WHERE id=? AND game_id=? LIMIT 1"
        ).bind(roomId, gameId).first();
        if (!currentRoom) return json({ error: "room_not_found" }, 404);
        const [messages, members, votes] = await Promise.all([
          onlineDb.prepare(
            "SELECT id,sender_user_id,event_type,payload,created_at FROM game_online_room_messages " +
            "WHERE room_id=? AND id>? ORDER BY id ASC LIMIT 100"
          ).bind(roomId, afterId).all(),
          getKuroD1OnlineRoomMembers(onlineDb, roomId),
          onlineDb.prepare(
            "SELECT user_id,ready,start_vote FROM game_sevens_room_votes WHERE room_id=?"
          ).bind(roomId).all()
        ]);
        return json({
          messages: (Array.isArray(messages?.results) ? messages.results : []).map(message => ({
            id: Number(message.id),
            from: message.sender_user_id,
            type: message.event_type,
            data: parseKuroD1OnlineJson(message.payload, {}),
            sentAt: message.created_at
          })),
          members,
          votes: (Array.isArray(votes?.results) ? votes.results : []).map(vote => ({
            userId: vote.user_id,
            ready: Number(vote.ready) === 1,
            start: Number(vote.start_vote) === 1
          })),
          roomStatus: currentRoom.status,
          hostUserId: currentRoom.host_user_id,
          cursor: afterId,
          source: "cloudflare-d1"
        });
      }

      if (action === "room_heartbeat") {
        const result = await onlineDb.prepare(
          "UPDATE game_online_room_members SET last_seen_at=? WHERE room_id=? AND user_id=?"
        ).bind(now, roomId, userId).run();
        if (Number(result?.meta?.changes || 0) !== 1) return json({ error: "room_membership_required" }, 403);
        return json({ ok: true, source: "cloudflare-d1" });
      }

      if (action === "room_leave") {
        if (gameId === sevensGameId) {
          try {
            const result = await runKuroD1SevensGameAction(onlineDb, userId, "sevens_game_leave", body);
            return json(result);
          } catch (error) {
            if (error instanceof SevensD1Error) return json({ error: error.code }, error.status);
            throw error;
          }
        }
        if (gameId === daifugoGameId) {
          const membership = await onlineDb.prepare(
            "SELECT 1 AS member FROM game_online_room_members WHERE room_id=? AND user_id=? LIMIT 1"
          ).bind(roomId, userId).first();
          if (!membership) return json({ error: "room_membership_required" }, 403);
          const nowLeft = new Date().toISOString();
          await onlineDb.batch([
            onlineDb.prepare("DELETE FROM game_online_room_members WHERE room_id=? AND user_id=?")
              .bind(roomId, userId),
            onlineDb.prepare(
              "UPDATE game_online_rooms SET status='closed'," +
              "player_count=(SELECT COUNT(*) FROM game_online_room_members WHERE room_id=?) " +
              "WHERE id=? AND game_id=?"
            ).bind(roomId, roomId, gameId),
            onlineDb.prepare(
              "INSERT INTO game_online_room_messages(room_id,sender_user_id,event_type,payload,created_at) " +
              "VALUES(?,?,?,?,?)"
            ).bind(roomId, userId, "room-state-updated", JSON.stringify({ type: "player-left" }), nowLeft),
            onlineDb.prepare("DELETE FROM kuro_d1_matchmaking_queue WHERE game_id=? AND room_id=?")
              .bind(gameId, roomId)
          ]);
          return json({ ok: true, left: true, source: "cloudflare-d1" });
        }
        const left = await removeKuroD1OnlineRoomMember(onlineDb, roomId, userId);
        if (gameId === werewolfGameId && left) await syncKuroD1WerewolfRoomMembers(onlineDb, roomId);
        return json({ ok: true, left, source: "cloudflare-d1" });
      }
    }

    return json({ error: "unsupported_action" }, 400);
  } catch (error) {
    console.error("KURO D1 online room request failed", error?.message || error);
    return json({ error: "online_room_unavailable" }, 503);
  }
}

async function handleKuroD1GameSave(request, env) {
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const declaredLength = Number(request.headers.get("content-length") || 0);
  if (Number.isFinite(declaredLength) && declaredLength > 70000) {
    return json({ error: "save_payload_too_large" }, 413);
  }

  const authorization = request.headers.get("Authorization") || "";
  const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() || "";
  if (!token || token.length > 8192 || token.split(".").length !== 3) {
    return json({ error: "unauthorized" }, 401);
  }

  let rawBody = "";
  try {
    rawBody = await request.text();
  } catch (_) {
    return json({ error: "invalid_request" }, 400);
  }
  if (new TextEncoder().encode(rawBody).byteLength > 70000) {
    return json({ error: "save_payload_too_large" }, 413);
  }

  let body;
  try {
    body = rawBody ? JSON.parse(rawBody) : null;
  } catch (_) {
    return json({ error: "invalid_json" }, 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return json({ error: "invalid_request" }, 400);
  }

  let authUser;
  try {
    const authResponse = await fetch(SUPABASE_URL + "/auth/v1/user", {
      method: "GET",
      headers: {
        authorization: "Bearer " + token,
        apikey: SUPABASE_KEY,
        accept: "application/json"
      },
      signal: AbortSignal.timeout(8000)
    });
    if (!authResponse.ok) return json({ error: "unauthorized" }, 401);
    authUser = await authResponse.json();
  } catch (_) {
    return json({ error: "auth_unavailable" }, 503);
  }

  const userId = typeof authUser?.id === "string" ? authUser.id : "";
  if (!validKuroPublicUserId(userId) || authUser?.is_anonymous === true) {
    return json({ error: "unauthorized" }, 401);
  }

  const adminDb = env?.KURO_ADMIN_DB;
  const gameDb = env?.KURO_GAME_DATA_DB;
  const onlineDb = env?.KURO_GAME_ONLINE_DB;
  if (!gameDb || !onlineDb) return json({ error: "d1_unavailable" }, 503);

  const now = new Date().toISOString();
  try {
    if (await readOwnAccountSuspension(token, userId)) return json({ error: "account_suspended" }, 403);

    const gameId = String(body.gameId || "");
    if (!validKuroPublicUserId(gameId)) return json({ error: "invalid_game_id" }, 400);
    const game = await gameDb.prepare(
      "SELECT id,status FROM game_studio_games WHERE id=? LIMIT 1"
    ).bind(gameId).first();
    if (!game || game.status !== "published") return json({ error: "game_not_published" }, 404);

    const setting = await onlineDb.prepare(
      "SELECT features FROM game_online_settings WHERE game_id=? LIMIT 1"
    ).bind(gameId).first();
    let features = {};
    try {
      features = setting?.features && typeof setting.features === "object"
        ? setting.features
        : JSON.parse(String(setting?.features || "{}"));
    } catch (_) {
      features = {};
    }
    if (features?.cloudSave !== true) return json({ error: "cloud_save_disabled" }, 403);

    const action = String(body.action || "");
    const key = String(body.key || "").trim();
    if (action !== "list" && (!key || key.length > 64)) {
      return json({ error: "invalid_save_key" }, 400);
    }

    if (action === "get") {
      const row = await gameDb.prepare(
        "SELECT payload,updated_at FROM game_saves WHERE game_id=? AND user_id=? AND save_key=? LIMIT 1"
      ).bind(gameId, userId, key).first();
      let value = null;
      if (row && typeof row.payload === "string") {
        try { value = JSON.parse(row.payload); } catch (_) { return json({ error: "invalid_saved_payload" }, 503); }
      }
      return json({ value, updatedAt: row?.updated_at || null, source: "cloudflare-d1" });
    }

    if (action === "list") {
      const requestedLimit = Number(body.limit || 100);
      const limit = Number.isFinite(requestedLimit)
        ? Math.max(1, Math.min(100, Math.floor(requestedLimit)))
        : 100;
      const result = await gameDb.prepare(
        "SELECT save_key,updated_at FROM game_saves WHERE game_id=? AND user_id=? ORDER BY updated_at DESC LIMIT ?"
      ).bind(gameId, userId, limit).all();
      return json({
        saves: (Array.isArray(result?.results) ? result.results : []).map(row => ({
          save_key: String(row.save_key || ""),
          updated_at: row.updated_at || null
        })),
        source: "cloudflare-d1"
      });
    }

    if (action === "delete") {
      await gameDb.prepare(
        "DELETE FROM game_saves WHERE game_id=? AND user_id=? AND save_key=?"
      ).bind(gameId, userId, key).run();
      return json({ ok: true, source: "cloudflare-d1" });
    }

    if (action === "set") {
      if (!Object.prototype.hasOwnProperty.call(body, "value")) {
        return json({ error: "save_value_required" }, 400);
      }
      let payload;
      try { payload = JSON.stringify(body.value); } catch (_) {
        return json({ error: "invalid_save_value" }, 400);
      }
      if (typeof payload !== "string" || new TextEncoder().encode(payload).byteLength > 65536) {
        return json({ error: "save_payload_too_large" }, 413);
      }
      const updatedAt = new Date().toISOString();
      await gameDb.prepare(`
        INSERT INTO game_saves(game_id,user_id,save_key,payload,updated_at)
        VALUES(?,?,?,?,?)
        ON CONFLICT(game_id,user_id,save_key)
        DO UPDATE SET payload=excluded.payload,updated_at=excluded.updated_at
      `).bind(gameId, userId, key, payload, updatedAt).run();
      return json({ ok: true, updatedAt, source: "cloudflare-d1" });
    }

    return json({ error: "unsupported_save_action" }, 400);
  } catch (error) {
    console.error("KURO D1 game save request failed", error?.message || error);
    return json({ error: "game_save_unavailable" }, 503);
  }
}

async function handleKuroD1CoinSummary(request, env) {
  if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
  const authorization = request.headers.get("Authorization") || "";
  const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() || "";
  if (!token || token.length > 8192 || token.split(".").length !== 3) {
    return json({ error: "unauthorized" }, 401);
  }

  // Supabase Auth remains the identity authority. Derive the user ID from the
  // verified access token and never accept a client-supplied user ID.
  let authUser;
  try {
    const response = await fetch(SUPABASE_URL + "/auth/v1/user", {
      method: "GET",
      headers: {
        authorization: "Bearer " + token,
        apikey: SUPABASE_KEY,
        accept: "application/json"
      },
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) return json({ error: "unauthorized" }, 401);
    authUser = await response.json();
  } catch (_) {
    return json({ error: "auth_unavailable" }, 503);
  }

  const userId = typeof authUser?.id === "string" ? authUser.id : "";
  if (!validKuroPublicUserId(userId) || authUser?.is_anonymous === true) {
    return json({ error: "unauthorized" }, 401);
  }

  const database = env?.KURO_STORE_DB;
  if (!database) return json({ error: "Cloudflare D1 is unavailable." }, 503);

  try {
    // Do not serve partial historical data while the initial snapshot is still
    // moving through the outbox. The marker is enqueued after every snapshot row.
    const mirrorReady = await database.prepare(
      "SELECT snapshot_ready FROM __kuro_economy_mirror_control WHERE id = 1 LIMIT 1"
    ).first();
    if (Number(mirrorReady?.snapshot_ready) !== 1) {
      return json({ error: "economy_mirror_initializing" }, 503);
    }

    // Suspension state is mirrored privately for this read gate. The existing
    // Supabase Edge Function remains the fallback while the mirror catches up.
    if (await readOwnAccountSuspension(token, userId)) return json({ error: "account_suspended" }, 403);

    const [balance, ledger] = await Promise.all([
      database.prepare(
        "SELECT balance, updated_at FROM kuro_coin_balances WHERE user_id = ? LIMIT 1"
      ).bind(userId).first(),
      database.prepare(`
        SELECT id, amount, balance_after, transaction_type,
               source_game_id, source_mode, description, created_at
        FROM kuro_coin_ledger
        WHERE user_id = ?
        ORDER BY created_at DESC, id DESC
        LIMIT 20
      `).bind(userId).all()
    ]);

    return json({
      currency: "KC",
      balance: Number(balance?.balance || 0),
      updatedAt: balance?.updated_at || null,
      transactions: Array.isArray(ledger?.results) ? ledger.results : [],
      source: "cloudflare-d1"
    });
  } catch (error) {
    console.error("KURO D1 coin summary read failed", error?.message || error);
    return json({ error: "coin_summary_unavailable" }, 503);
  }
}

async function handleKuroD1PublishedGames(request, env) {
  if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
  const database = env?.KURO_GAME_DATA_DB;
  if (!database) return json({ error: "Cloudflare D1 is unavailable." }, 503);

  try {
    const requestedLimit = Number(new URL(request.url).searchParams.get("limit") || 60);
    const limit = Number.isFinite(requestedLimit)
      ? Math.max(1, Math.min(250, Math.floor(requestedLimit)))
      : 60;
    const result = await database.prepare(`
      SELECT
        id, slug, title, description, category, categories, icon,
        search_aliases, tag_text, tag_style, tag_color,
        tag_text_color, published_at, updated_at
      FROM game_studio_games
      WHERE status = 'published'
      ORDER BY COALESCE(NULLIF(published_at, ''), created_at) DESC
      LIMIT ${limit}
    `).all();

    const rows = (Array.isArray(result?.results) ? result.results : []).map(row => ({
      id: String(row.id || ""),
      slug: String(row.slug || ""),
      title: String(row.title || ""),
      description: String(row.description || ""),
      category: String(row.category || "other"),
      categories: parseKuroD1JsonArray(row.categories),
      icon: String(row.icon || ""),
      search_aliases: parseKuroD1JsonArray(row.search_aliases),
      tag_text: String(row.tag_text || ""),
      tag_style: String(row.tag_style || "classic"),
      tag_color: String(row.tag_color || "#ffffff"),
      tag_text_color: String(row.tag_text_color || "#df6547"),
      published_at: row.published_at == null ? null : String(row.published_at),
      updated_at: row.updated_at == null ? null : String(row.updated_at)
    })).filter(row => row.id && row.title && row.slug);

    // Include the authoritative ranking switch with the public catalog. This
    // prevents a transient per-game settings/mode lookup from hiding every game.
    let settingsByGame = new Map();
    try {
      const settingsDatabase = env?.KURO_GAME_ONLINE_DB;
      if (settingsDatabase) {
        const settingsResult = await settingsDatabase.prepare(
          "SELECT game_id, features FROM game_online_settings LIMIT 5000"
        ).all();
        settingsByGame = new Map(
          (Array.isArray(settingsResult?.results) ? settingsResult.results : [])
            .map(setting => [
              String(setting.game_id || ""),
              normalizeKuroGameSettingsFeatures(setting.features)
            ])
        );
      }
    } catch (error) {
      console.warn("KURO D1 published catalog ranking flags unavailable", error?.message || error);
    }

    const catalog = rows.map(row => ({
      ...row,
      features: settingsByGame.get(row.id) || {
        ranking: false, cloudSave: false, multiplayer: false, rankingShowcase: false
      }
    }));
    return json({ data: catalog, source: "cloudflare-d1" });
  } catch (error) {
    console.error("KURO D1 published game catalog read failed", error?.message || error);
    return json({ error: "published_games_unavailable" }, 503);
  }
}

async function readPublishedGameSourceFromGitHub(slug, gameId, expectedUpdatedAt) {
  const safeSlug = String(slug || "");
  if (!/^[a-z0-9][a-z0-9-]{0,47}$/i.test(safeSlug)) return null;

  const directory = safeSlug + "--" + gameId;
  const baseUrl = "https://raw.githubusercontent.com/kurogamesmaker/kuro_lab/main/game-source/published/" +
    encodeURIComponent(directory) + "/";
  const readText = async fileName => {
    try {
      const response = await fetch(baseUrl + fileName, {
        headers: { "Accept": "text/plain" },
        signal: AbortSignal.timeout(12000)
      });
      if (!response.ok) return null;
      const contentType = response.headers.get("content-type") || "";
      const value = await response.text();
      if (new TextEncoder().encode(value).byteLength > 1200000) return null;

      // raw.githubusercontent.com may occasionally return an HTML challenge or
      // error document. Never treat that response as executable game JavaScript.
      if (fileName.endsWith(".js") &&
          (/text\/html/i.test(contentType) || /^\uFEFF?\s*</.test(value))) {
        console.warn("KURO published game source rejected: non-JavaScript response", {
          slug: safeSlug,
          fileName,
          contentType
        });
        return null;
      }
      if (fileName === "index.html" &&
          !/^\uFEFF?\s*(?:<!doctype\s+html|<html\b)/i.test(value)) {
        return null;
      }
      return value;
    } catch (_) {
      return null;
    }
  };

  const [html, sharedJs, extraJs, metadataText] = await Promise.all([
    readText("index.html"),
    readText("shared.js"),
    readText("extra.js"),
    readText("metadata.json")
  ]);
  if (html === null || metadataText === null) return null;

  // Seven's online runtime is stored in shared.js. If GitHub did not return
  // that file cleanly, reject this whole snapshot so the caller uses GAME CODE D1.
  if (gameId === "4ccccb72-d5db-4098-a7d4-1c28a0755e7b" &&
      (sharedJs === null || !String(sharedJs).trim())) {
    return null;
  }

  let metadata;
  try { metadata = JSON.parse(metadataText); } catch (_) { return null; }
  if (!metadata || metadata.schemaVersion !== 1 ||
      String(metadata.id || "") !== gameId ||
      String(metadata.slug || "") !== safeSlug ||
      String(metadata.updated_at || "") !== String(expectedUpdatedAt || "")) {
    return null;
  }

  return {
    html_content: html,
    shared_js_content: sharedJs === null ? "" : sharedJs,
    extra_js_content: extraJs === null ? "" : extraJs
  };
}

async function handleKuroD1PublishedGame(request, env) {
  if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
  const gameId = new URL(request.url).searchParams.get("id") || "";
  if (!validKuroPublicUserId(gameId)) return json({ error: "invalid_game_id" }, 400);

  const database = env?.KURO_GAME_DATA_DB;
  const codeDatabase = env?.KURO_GAME_CODE_DB;
  if (!database) return json({ error: "Cloudflare D1 is unavailable." }, 503);

  try {
    const game = await database.prepare(`
      SELECT id, slug, title, description, icon, updated_at
      FROM game_studio_games
      WHERE id = ? AND status = 'published'
      LIMIT 1
    `).bind(gameId).first();

    if (!game) return json({ error: "game_not_published" }, 404);

    // GitHub snapshots are the preferred public delivery source. The dedicated
    // GAME CODE D1 is the live fallback; source payloads no longer live in GAME DATA.
    const githubSource = await readPublishedGameSourceFromGitHub(game.slug, gameId, game.updated_at);
    const dedicatedSource = codeDatabase
      ? await codeDatabase.prepare(
          "SELECT html_content,shared_js_content,extra_js_content FROM game_code WHERE game_id=? LIMIT 1"
        ).bind(gameId).first()
      : null;
    // Seven's active source of truth is the dedicated GAME CODE D1.
    // Keep its GitHub snapshot as a recovery fallback, not the normal delivery path.
    const code = gameId === "4ccccb72-d5db-4098-a7d4-1c28a0755e7b"
      ? (dedicatedSource || githubSource)
      : (githubSource || dedicatedSource);

    if (!code?.html_content) {
      return json({ error: "published_game_source_unavailable" }, 503);
    }

    return json({
      data: {
        id: String(game.id || ""),
        title: String(game.title || ""),
        description: String(game.description || ""),
        icon: String(game.icon || ""),
        html_content: applyKuroOnlineSdkVersion(code.html_content),
        shared_js_content: String(code.shared_js_content || ""),
        extra_js_content: String(code.extra_js_content || "")
      },
      source: githubSource ? "github" : "cloudflare-game-code-d1"
    });
  } catch (error) {
    console.error("KURO D1 published game content read failed", error?.message || error);
    return json({ error: "published_game_unavailable" }, 503);
  }
}

async function handleKuroD1Leaderboard(request, env) {
  if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
  const url = new URL(request.url);
  const gameId = url.searchParams.get("gameId") || "";
  const mode = url.searchParams.get("mode") || "default";
  const requestedLimit = Number(url.searchParams.get("limit") || 20);
  const limit = Number.isFinite(requestedLimit) ? Math.max(1, Math.min(100, Math.floor(requestedLimit))) : 20;
  if (!validKuroPublicUserId(gameId)) return json({ error: "invalid_game_id" }, 400);
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(mode)) return json({ error: "invalid_mode" }, 400);

  const database = env?.KURO_GAME_DATA_DB;
  if (!database) return json({ error: "Cloudflare D1 is unavailable." }, 503);

  try {
    const game = await database.prepare(
      "SELECT id, status FROM game_studio_games WHERE id = ? LIMIT 1"
    ).bind(gameId).first();
    if (!game || game.status !== "published") return json({ error: "game_not_published" }, 404);

    const settingsDatabase = env?.KURO_GAME_ONLINE_DB;
    if (!settingsDatabase) return json({ error: "Cloudflare D1 online settings are unavailable." }, 503);
    const settingsRow = await settingsDatabase.prepare(
      "SELECT features FROM game_online_settings WHERE game_id = ? LIMIT 1"
    ).bind(gameId).first();
    let features = {};
    try {
      const raw = settingsRow?.features;
      features = raw && typeof raw === "object" ? raw : JSON.parse(String(raw || "{}"));
    } catch (_) {
      features = {};
    }
    if (features?.ranking !== true) return json({ error: "ranking_disabled" }, 403);

    if (gameId === KURO_RANKING_DAIFUGO_ID && !["wins-online", "wins-bot"].includes(mode)) {
      return json({ error: "invalid_mode" }, 400);
    }
    if (gameId === KURO_RANKING_WEREWOLF_ID &&
        !["werewolf_villager_wins", "werewolf_wolf_wins"].includes(mode)) {
      return json({ error: "invalid_mode" }, 400);
    }

    if (gameId === KURO_RANKING_SEVENS_ID) {
      if (mode !== "online") return json({ error: "invalid_mode" }, 400);
      const payload = await readKuroD1SevensLeaderboard(database, gameId, limit);
      return json(payload);
    }

    if (gameId === KURO_RANKING_UNON_ID && !["wins-online", "wins-solo"].includes(mode)) {
      return json({ error: "invalid_mode" }, 400);
    }

    if (gameId === KURO_RANKING_TICTACTOE_ID) {
      if (!["normal", "vanish", "gobble", "reverse"].includes(mode)) {
        return json({ error: "invalid_mode" }, 400);
      }
      const metric = url.searchParams.get("metric") || "wins";
      if (!["wins", "win_rate", "current_streak", "best_streak"].includes(metric)) {
        return json({ error: "invalid_metric" }, 400);
      }
      // viewerId is used only to return public ranking statistics for the signed-in viewer.
      const viewerId = url.searchParams.get("viewerId") || "";
      if (viewerId && !UUID_RE.test(viewerId)) return json({ error: "invalid_user_id" }, 400);
      const result = await database.prepare(`
        SELECT
          e.user_id,e.result,e.created_at,e.submission_id,
          p.kuro_id,p.username,p.avatar_url
        FROM game_tictactoe_verified_events e
        LEFT JOIN profiles p ON p.id = e.user_id
        WHERE e.game_id = ?
          AND e.rule = ?
          AND e.cpu_difficulty = 'HARD'
        ORDER BY e.created_at ASC,e.submission_id ASC
        LIMIT 50000
      `).bind(gameId, mode).all();
      const byUser = new Map();
      for (const event of (Array.isArray(result?.results) ? result.results : [])) {
        const userId = String(event.user_id || "");
        if (!UUID_RE.test(userId)) continue;
        let stats = byUser.get(userId);
        if (!stats) {
          stats = {
            user_id: userId,played: 0,wins: 0,losses: 0,draws: 0,
            current_streak: 0,best_streak: 0,updated_at: event.created_at || null,
            kuro_id: event.kuro_id || null,username: event.username || "プレイヤー",
            avatar_url: event.avatar_url || null
          };
          byUser.set(userId, stats);
        }
        stats.played += 1;
        if (event.result === "win") {
          stats.wins += 1;
          stats.current_streak += 1;
          stats.best_streak = Math.max(stats.best_streak, stats.current_streak);
        } else {
          if (event.result === "loss") stats.losses += 1;
          else if (event.result === "draw") stats.draws += 1;
          stats.current_streak = 0;
        }
        stats.updated_at = event.created_at || stats.updated_at;
        stats.kuro_id = event.kuro_id || stats.kuro_id;
        stats.username = event.username || stats.username;
        stats.avatar_url = event.avatar_url || stats.avatar_url;
      }
      const entries = Array.from(byUser.values()).map(stats => ({
        ...stats,
        score: metric === "win_rate"
          ? (stats.played ? Math.round((stats.wins / stats.played) * 1000) / 10 : 0)
          : metric === "current_streak" ? stats.current_streak
          : metric === "best_streak" ? stats.best_streak
          : stats.wins
      }));
      const ranked = entries
        .filter(entry => metric === "wins" ? entry.wins > 0 : metric === "win_rate" ? entry.played >= 10 : true)
        .sort((a,b) =>
          b.score-a.score || b.wins-a.wins || b.played-a.played ||
          String(a.updated_at || "").localeCompare(String(b.updated_at || ""))
        );
      const visible = ranked.slice(0,100);
      const rows = visible.map((entry,index) => {
        const username = entry.username || "プレイヤー";
        return {
          rank:index+1,score:entry.score,
          user:{username,display_name:username,name:username}
        };
      });
      const scores = visible.map((entry,index) => rankingScore({
        user_id:entry.user_id,score:entry.score,created_at:entry.updated_at,
        kuro_id:entry.kuro_id,username:entry.username,avatar_url:entry.avatar_url
      },index,mode,metric,{recordType:"verified-hard-cpu"}));
      let me = null;
      if (viewerId) {
        const mine = entries.find(entry => entry.user_id === viewerId) || null;
        const qualified = metric !== "win_rate" || (mine?.played ?? 0) >= 10;
        const rankIndex = qualified ? ranked.findIndex(entry => entry.user_id === viewerId) : -1;
        me = {
          rank:rankIndex >= 0 ? rankIndex+1 : null,qualified,
          played:mine?.played ?? 0,wins:mine?.wins ?? 0,
          losses:mine?.losses ?? 0,draws:mine?.draws ?? 0,
          currentStreak:mine?.current_streak ?? 0,bestStreak:mine?.best_streak ?? 0
        };
      }
      return json({
        mode,metric,cpuDifficulty:"HARD",scores,rows,me,source:"cloudflare-d1"
      });
    }

    if (gameId === KURO_RANKING_UNON_ID && mode === "wins-solo") {
      const result = await database.prepare(`
        SELECT
          s.user_id,
          s.wins AS score,
          COALESCE(NULLIF(s.last_played_at, ''), NULLIF(s.updated_at, '')) AS created_at,
          p.kuro_id,
          p.username,
          p.avatar_url
        FROM kuro_game_user_stats s
        LEFT JOIN profiles p ON p.id = s.user_id
        WHERE s.game_id = ?
          AND s.mode = 'wins-solo-hard'
          AND json_extract(s.metadata, '$.metric') = 'wins'
          AND json_extract(s.metadata, '$.source') = 'unon-solo-server'
          AND json_extract(s.metadata, '$.serverVerified') = 'unon-solo-v1'
          AND json_extract(s.metadata, '$.cpuDifficulty') = 'hard'
          AND s.wins > 0
        ORDER BY s.wins DESC, s.updated_at ASC
        LIMIT ?
      `).bind(gameId, limit).all();
      const rows = Array.isArray(result?.results) ? result.results : [];
      return json({
        mode,
        metric: "wins",
        cpuDifficulty: "hard",
        scores: rows.map((row, index) => rankingScore(row, index, mode, "wins", { recordType: "hard-cpu" })),
        source: "cloudflare-d1"
      });
    }

    if (gameId === KURO_RANKING_NUMBER_ID) {
      const known = ["number-time-easy", "number-time-normal", "number-time-hard", "number-time-expert", "number-time-master", "number-time-legend"];
      // The same whitelist and verified-ranking marker as the server ranking function.
      if (!known.includes(mode)) return json({ error: "invalid_mode" }, 400);
      const result = await database.prepare(`
        SELECT
          s.user_id,
          s.best_time_us AS score,
          s.mode,
          COALESCE(NULLIF(s.last_played_at, ''), NULLIF(s.updated_at, '')) AS created_at,
          p.kuro_id,
          p.username,
          p.avatar_url
        FROM kuro_game_user_stats s
        LEFT JOIN profiles p ON p.id = s.user_id
        WHERE s.game_id = ?
          AND s.mode = ?
          AND json_extract(s.metadata, '$.verifiedRanking') = 'number-guess-v1'
          AND COALESCE(json_extract(s.metadata, '$.rankingEligible'), 1) <> 0
          AND s.best_time_us >= 400000
          AND s.best_time_us <= 3600000000
        ORDER BY s.best_time_us ASC
        LIMIT ?
      `).bind(gameId, mode, limit).all();
      const rows = Array.isArray(result?.results) ? result.results : [];
      return json({
        mode,
        metric: rows[0] ? "time_us" : "time",
        scores: rows.map((row, index) => rankingScore(row, index, mode, "time_us", { recordType: "verified" })),
        source: "cloudflare-d1"
      });
    }

    let metadataFilter = "";
    if (gameId === KURO_RANKING_DAIFUGO_ID && mode === "wins-bot") {
      metadataFilter =
        " AND json_extract(s.metadata, '$.source') = 'daifugo-server'" +
        " AND json_extract(s.metadata, '$.serverVerified') = 1" +
        " AND json_extract(s.metadata, '$.opponentMode') = 'ai'";
    } else if (gameId === KURO_RANKING_PRIME_ID) {
      metadataFilter = " AND json_extract(s.metadata, '$.source') = 'prime-factor-server' AND json_extract(s.metadata, '$.serverVerified') = 'prime-breaker-v1'";
    } else if (gameId === KURO_RANKING_SUSHI_ID) {
      metadataFilter = " AND json_extract(s.metadata, '$.source') = 'sushi-typing-server' AND json_extract(s.metadata, '$.serverVerified') = 'sushi-typing-v1'";
    }

    const metricResult = await database.prepare(`
      SELECT metric, COUNT(*) AS row_count
      FROM kuro_game_user_stats s
      WHERE s.game_id = ?
        AND s.mode = ?
        AND COALESCE(json_extract(s.metadata, '$.internalRankingMode'), 0) <> 1
        ${metadataFilter}
      GROUP BY metric
      LIMIT 20
    `).bind(gameId, mode).all();
    const metricCounts = new Map();
    for (const row of (Array.isArray(metricResult?.results) ? metricResult.results : [])) {
      const metric = ["wins", "score", "time"].includes(String(row.metric)) ? String(row.metric) : "score";
      metricCounts.set(metric, (metricCounts.get(metric) || 0) + Number(row.row_count || 0));
    }
    const isTimeRanking = /(^|[_-])(time|duration|elapsed|seconds?|milliseconds?|ms|fastest|clear_time)([_-]|$)/i.test(mode);
    const isWinCountRanking =
      (gameId === KURO_RANKING_UNON_ID && ["wins-online", "wins-solo"].includes(mode)) ||
      (gameId === KURO_RANKING_DAIFUGO_ID && ["wins-online", "wins-bot"].includes(mode)) ||
      (gameId === KURO_RANKING_WEREWOLF_ID &&
        ["werewolf_villager_wins", "werewolf_wolf_wins"].includes(mode));
    const canonicalMetric = isTimeRanking ? "time" : isWinCountRanking ? "wins" :
      Array.from(metricCounts.entries()).sort((a, b) =>
        b[1] - a[1] || ["score", "wins", "time"].indexOf(a[0]) - ["score", "wins", "time"].indexOf(b[0])
      )[0]?.[0] || "score";
    const orderColumn = canonicalMetric === "wins" ? "wins" :
      canonicalMetric === "time" ? "best_time_ms" : "best_score";
    const direction = canonicalMetric === "time" ? "ASC" : "DESC";
    const nonNull = canonicalMetric === "wins" ? "s.wins > 0" : "s." + orderColumn + " IS NOT NULL";
    const result = await database.prepare(`
      SELECT
        s.user_id,
        s.mode,
        ${canonicalMetric === "wins" ? "s.wins" : canonicalMetric === "time" ? "s.best_time_ms" : "s.best_score"} AS score,
        COALESCE(NULLIF(s.last_played_at, ''), NULLIF(s.updated_at, ''), s.created_at) AS created_at,
        p.kuro_id,
        p.username,
        p.avatar_url
      FROM kuro_game_user_stats s
      LEFT JOIN profiles p ON p.id = s.user_id
      WHERE s.game_id = ?
        AND s.mode = ?
        AND s.metric = ?
        AND ${nonNull}
        AND COALESCE(json_extract(s.metadata, '$.internalRankingMode'), 0) <> 1
        ${metadataFilter}
      ORDER BY ${orderColumn} ${direction}, s.updated_at ASC
      LIMIT ?
    `).bind(gameId, mode, canonicalMetric, limit).all();
    const rows = Array.isArray(result?.results) ? result.results : [];
    return json({
      mode,
      metric: rows[0]?.metric || canonicalMetric,
      scores: rows.map((row, index) => rankingScore(row, index, mode, canonicalMetric)),
      source: "cloudflare-d1"
    });
  } catch (error) {
    console.error("KURO D1 leaderboard read failed", error?.message || error);
    return json({ error: "leaderboard_unavailable" }, 503);
  }
}

async function handleKuroD1GameCatalogItem(request, env) {
  if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
  const gameId = new URL(request.url).searchParams.get("gameId") || "";
  if (!UUID_RE.test(gameId)) return json({ error: "invalid_game_id" }, 400);
  const database = env?.KURO_GAME_DATA_DB;
  if (!database) return json({ error: "Cloudflare D1 is unavailable." }, 503);
  try {
    const game = await database.prepare(
      "SELECT id,title,slug,status FROM game_studio_games WHERE id=? LIMIT 1"
    ).bind(gameId).first();
    if (!game) return json({ error: "game_not_found" }, 404);
    return json({
      game: {
        id: String(game.id),
        title: String(game.title || ""),
        slug: String(game.slug || ""),
        status: String(game.status || "")
      },
      source: "cloudflare-d1"
    });
  } catch (error) {
    console.error("KURO D1 game catalog lookup failed", error?.message || error);
    return json({ error: "game_catalog_unavailable" }, 503);
  }
}

async function verifyKuroServiceRoleRequest(request) {
  const serviceKey = request.headers.get("x-kuro-service-key") || "";
  if (!serviceKey || serviceKey.length > 8192) return false;
  try {
    const response = await fetch(SUPABASE_URL + "/auth/v1/admin/users?page=1&per_page=1", {
      method: "GET",
      headers: { apikey: serviceKey, authorization: "Bearer " + serviceKey, accept: "application/json" },
      signal: AbortSignal.timeout(8000)
    });
    return response.ok;
  } catch (_) {
    return false;
  }
}

async function recordKuroD1GameEvent(env, input) {
  const db = env?.KURO_GAME_DATA_DB;
  const storeDb = env?.KURO_STORE_DB;
  if (!db || !storeDb) throw new Error("game_result_database_unavailable");

  const userId = String(input.user_id || "");
  const gameId = String(input.game_id || "");
  const mode = String(input.mode || "");
  const submissionId = String(input.submission_id || "");
  const result = String(input.result || "played");
  const operation = String(input.operation || "record_event");
  const metadata = input.metadata && typeof input.metadata === "object" && !Array.isArray(input.metadata)
    ? input.metadata : {};
  const score = Number.isSafeInteger(input.score) ? input.score : null;
  const durationMs = Number.isSafeInteger(input.duration_ms) && input.duration_ms >= 0
    ? input.duration_ms : null;
  const bestTimeUs = Number.isSafeInteger(input.best_time_us) && input.best_time_us >= 0
    ? input.best_time_us : null;
  const level = Number.isSafeInteger(input.level) && input.level >= 0 ? input.level : null;
  const cpuDifficulty = ["EASY", "NORMAL", "HARD", "EXPERT"].includes(String(input.cpu_difficulty || "").toUpperCase())
    ? String(input.cpu_difficulty).toUpperCase() : null;
  const metric = ["wins", "score", "time"].includes(String(metadata.metric || "")) ? String(metadata.metric) : "score";
  const now = new Date().toISOString();
  const receiptToken = crypto.randomUUID();
  const receiptMetadata = JSON.stringify(metadata);

  await db.prepare(
    "CREATE TABLE IF NOT EXISTS kuro_game_submission_receipts (" +
    "operation TEXT NOT NULL, submission_id TEXT NOT NULL, request_token TEXT NOT NULL, " +
    "user_id TEXT NOT NULL, game_id TEXT NOT NULL, mode TEXT NOT NULL, result TEXT NOT NULL, " +
    "metadata TEXT NOT NULL, score INTEGER, duration_ms INTEGER, best_time_us INTEGER, " +
    "cpu_difficulty TEXT, created_at TEXT NOT NULL, PRIMARY KEY(operation,submission_id,user_id))"
  ).run();

  const gate = "EXISTS(SELECT 1 FROM kuro_game_submission_receipts WHERE operation=? AND submission_id=? AND user_id=? AND request_token=?)";
  const gateValues = [operation, submissionId, userId, receiptToken];
  const statements = [
    db.prepare(
      "INSERT OR IGNORE INTO kuro_game_submission_receipts(" +
      "operation,submission_id,request_token,user_id,game_id,mode,result,metadata,score,duration_ms,best_time_us,cpu_difficulty,created_at" +
      ") VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)"
    ).bind(operation, submissionId, receiptToken, userId, gameId, mode, result, receiptMetadata,
      score, durationMs, bestTimeUs, cpuDifficulty, now),

    db.prepare(
      "INSERT INTO game_scores(id,game_id,user_id,mode,score,submission_id,metadata,created_at,level,cpu_difficulty) " +
      "SELECT ?,?,?,?,?,?,?,?,?,? WHERE " + gate + " AND ?=1"
    ).bind(crypto.randomUUID(), gameId, userId, mode, score ?? 0, submissionId, receiptMetadata, now,
      level, cpuDifficulty, ...gateValues, input.write_score === true || operation === "submit_score" || operation === "submit_number_time" ? 1 : 0),

    db.prepare(
      "INSERT INTO kuro_game_play_events(id,submission_id,user_id,game_id,mode,result,score,duration_ms,metadata,created_at) " +
      "SELECT ?,?,?,?,?,?,?,?,?,? WHERE " + gate
    ).bind(crypto.randomUUID(), submissionId, userId, gameId, mode, result, score, durationMs,
      receiptMetadata, now, ...gateValues),

    db.prepare(
      "INSERT INTO kuro_game_user_stats(" +
      "user_id,game_id,mode,plays,wins,losses,draws,best_score,best_time_ms,total_time_ms," +
      "last_played_at,metadata,created_at,updated_at,recent_submission_ids,metric,best_time_us" +
      ") SELECT ?,?,?,1,?,?,?,?,?,?,?,?,?,?,json_array(?),?,? WHERE " + gate + " " +
      "ON CONFLICT(user_id,game_id,mode) DO UPDATE SET " +
      "plays=kuro_game_user_stats.plays+1," +
      "wins=kuro_game_user_stats.wins+excluded.wins," +
      "losses=kuro_game_user_stats.losses+excluded.losses," +
      "draws=kuro_game_user_stats.draws+excluded.draws," +
      "best_score=CASE WHEN excluded.best_score IS NULL THEN kuro_game_user_stats.best_score " +
      "WHEN kuro_game_user_stats.best_score IS NULL THEN excluded.best_score ELSE MAX(kuro_game_user_stats.best_score,excluded.best_score) END," +
      "best_time_ms=CASE WHEN excluded.best_time_ms IS NULL THEN kuro_game_user_stats.best_time_ms " +
      "WHEN kuro_game_user_stats.best_time_ms IS NULL THEN excluded.best_time_ms ELSE MIN(kuro_game_user_stats.best_time_ms,excluded.best_time_ms) END," +
      "best_time_us=CASE WHEN excluded.best_time_us IS NULL THEN kuro_game_user_stats.best_time_us " +
      "WHEN kuro_game_user_stats.best_time_us IS NULL THEN excluded.best_time_us ELSE MIN(kuro_game_user_stats.best_time_us,excluded.best_time_us) END," +
      "total_time_ms=kuro_game_user_stats.total_time_ms+excluded.total_time_ms," +
      "last_played_at=excluded.last_played_at," +
      "metadata=json_patch(CASE WHEN json_valid(kuro_game_user_stats.metadata) THEN kuro_game_user_stats.metadata ELSE '{}' END,excluded.metadata)," +
      "updated_at=excluded.updated_at," +
      "recent_submission_ids=CASE WHEN json_array_length(CASE WHEN json_valid(kuro_game_user_stats.recent_submission_ids) THEN kuro_game_user_stats.recent_submission_ids ELSE '[]' END)>=32 " +
      "THEN json_remove(json_insert(CASE WHEN json_valid(kuro_game_user_stats.recent_submission_ids) THEN kuro_game_user_stats.recent_submission_ids ELSE '[]' END,'$[#]',?), '$[0]') " +
      "ELSE json_insert(CASE WHEN json_valid(kuro_game_user_stats.recent_submission_ids) THEN kuro_game_user_stats.recent_submission_ids ELSE '[]' END,'$[#]',?) END," +
      "metric=excluded.metric"
    ).bind(
      userId, gameId, mode,
      result === "win" ? 1 : 0, result === "loss" ? 1 : 0, result === "draw" ? 1 : 0,
      metric === "score" && score !== null ? score : null,
      metric === "time" && durationMs !== null ? durationMs : null,
      durationMs ?? 0, now, receiptMetadata, now, now,
      submissionId, metric, bestTimeUs,
      ...gateValues, submissionId, submissionId
    ),

    db.prepare(
      "INSERT INTO kuro_game_win_events(id,game_id,user_id,mode,submission_id,created_at,level,cpu_difficulty) " +
      "SELECT ?,?,?,?,?,?,?,? WHERE " + gate + " AND ?='win'"
    ).bind(crypto.randomUUID(), gameId, userId, mode, submissionId, now, level, cpuDifficulty,
      ...gateValues, result)
  ];

  if (String(input.game_type || "") === "tictactoe") {
    statements.push(
      db.prepare(
        "INSERT OR IGNORE INTO game_tictactoe_verified_events(" +
        "id,game_id,user_id,submission_id,rule,result,cpu_difficulty,created_at" +
        ") SELECT ?,?,?,?,?,?,?,? WHERE " + gate
      ).bind(submissionId, gameId, userId, submissionId, mode, result, cpuDifficulty || "NORMAL", now, ...gateValues),
      db.prepare(
        "INSERT INTO game_tictactoe_verified_stats(" +
        "game_id,user_id,rule,played,wins,losses,draws,current_streak,best_streak,updated_at" +
        ") SELECT ?,?,?,1,?,?,?,?,?,? WHERE " + gate + " " +
        "ON CONFLICT(game_id,user_id,rule) DO UPDATE SET " +
        "played=game_tictactoe_verified_stats.played+1," +
        "wins=game_tictactoe_verified_stats.wins+excluded.wins," +
        "losses=game_tictactoe_verified_stats.losses+excluded.losses," +
        "draws=game_tictactoe_verified_stats.draws+excluded.draws," +
        "current_streak=CASE WHEN excluded.wins=1 THEN game_tictactoe_verified_stats.current_streak+1 ELSE 0 END," +
        "best_streak=MAX(game_tictactoe_verified_stats.best_streak,CASE WHEN excluded.wins=1 THEN game_tictactoe_verified_stats.current_streak+1 ELSE 0 END)," +
        "updated_at=excluded.updated_at"
      ).bind(
        gameId, userId, mode,
        result === "win" ? 1 : 0,
        result === "loss" ? 1 : 0,
        result === "draw" ? 1 : 0,
        result === "win" ? 1 : 0,
        result === "win" ? 1 : 0,
        now, ...gateValues
      )
    );
  }

  const batchResult = await db.batch(statements);
  const receiptResult = batchResult?.[0];
  const accepted = Number(receiptResult?.meta?.changes || 0) > 0;

  // Re-run the store-side outbox insert on retries too. Its unique source key
  // keeps rewards idempotent if the game-data transaction committed first.
  const receipt = await db.prepare(
    "SELECT user_id,game_id,mode,result,metadata,submission_id,cpu_difficulty,score " +
    "FROM kuro_game_submission_receipts WHERE operation=? AND submission_id=? AND user_id=? LIMIT 1"
  ).bind(operation, submissionId, userId).first();
  if (!receipt) throw new Error("game_result_receipt_missing");

  const eventMetadata = typeof receipt.metadata === "string" ? (() => {
    try { return JSON.parse(receipt.metadata); } catch (_) { return {}; }
  })() : {};
  const economyEvents = [];
  if (receipt.result === "win") {
    economyEvents.push(storeDb.prepare(
      "INSERT INTO kuro_economy_pending_events(" +
      "id,event_type,source_table,source_id,user_id,game_id,mode,submission_id,cpu_difficulty,verified_score,result,created_at" +
      ") SELECT ?,?,?,?,?,?,?,?,?,?,?,? WHERE NOT EXISTS (" +
      "SELECT 1 FROM kuro_economy_pending_events WHERE event_type=? AND source_table=? AND source_id=?" +
      ")"
    ).bind(crypto.randomUUID(), "xp_win", "kuro_game_win_events", receipt.submission_id + ":" + receipt.user_id,
      receipt.user_id, receipt.game_id, receipt.mode, receipt.submission_id,
      receipt.cpu_difficulty, receipt.score, receipt.result, now,
      "xp_win", "kuro_game_win_events", receipt.submission_id + ":" + receipt.user_id));
  }

  const onlineCoinEligible =
    (["faa155cb-2143-4361-9a96-dc759d334e46", "2eb37847-1b7e-43e4-ad98-901d5b830ac4"].includes(receipt.game_id) &&
      receipt.mode === "wins-online") ||
    (receipt.game_id === "4ccccb72-d5db-4098-a7d4-1c28a0755e7b" && receipt.mode === "online") ||
    (receipt.game_id === "903a4c45-37bb-4a4b-a259-a5a8245de998" &&
      ["werewolf_villager_wins", "werewolf_wolf_wins"].includes(receipt.mode));
  if (receipt.result === "win" && onlineCoinEligible && !receipt.cpu_difficulty) {
    economyEvents.push(storeDb.prepare(
      "INSERT INTO kuro_economy_pending_events(" +
      "id,event_type,source_table,source_id,user_id,game_id,mode,submission_id,cpu_difficulty,verified_score,result,created_at" +
      ") SELECT ?,?,?,?,?,?,?,?,?,?,?,? WHERE NOT EXISTS (" +
      "SELECT 1 FROM kuro_economy_pending_events WHERE event_type=? AND source_table=? AND source_id=?" +
      ")"
    ).bind(crypto.randomUUID(), "coin_verified_win", "kuro_game_win_events", receipt.submission_id + ":" + receipt.user_id,
      receipt.user_id, receipt.game_id, receipt.mode, receipt.submission_id,
      receipt.cpu_difficulty, receipt.score, receipt.result, now,
      "coin_verified_win", "kuro_game_win_events", receipt.submission_id + ":" + receipt.user_id));
  }

  if (["number_guess", "prime_factor", "sushi_typing"].includes(String(input.game_type || "")) &&
      input.write_coin_event !== false) {
    economyEvents.push(storeDb.prepare(
      "INSERT OR IGNORE INTO kuro_coin_verified_game_events(" +
      "id,game_id,user_id,mode,submission_id,cpu_difficulty,created_at,verified_score" +
      ") VALUES(?,?,?,?,?,?,?,?)"
    ).bind(receipt.submission_id, receipt.game_id, receipt.user_id, receipt.mode,
      receipt.submission_id, receipt.cpu_difficulty, now, receipt.score));
  }
  if (economyEvents.length) await storeDb.batch(economyEvents);

  const stats = await db.prepare(
    "SELECT plays,wins,losses,draws,best_score,best_time_ms,best_time_us,total_time_ms,metric,updated_at " +
    "FROM kuro_game_user_stats WHERE user_id=? AND game_id=? AND mode=? LIMIT 1"
  ).bind(userId, gameId, mode).first();
  return { ok: true, duplicate: !accepted, stats: stats || null, source: "cloudflare-d1" };
}

async function handleKuroD1GameResult(request, env) {
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (!(await verifyKuroServiceRoleRequest(request))) return json({ error: "unauthorized" }, 401);
  const db = env?.KURO_GAME_DATA_DB;
  if (!db) return json({ error: "game_data_unavailable" }, 503);

  let body;
  try { body = await request.json(); } catch (_) { return json({ error: "invalid_json" }, 400); }
  const action = String(body?.action || "");
  const gameId = String(body?.game_id || "");
  const userId = String(body?.user_id || "");
  const submissionId = String(body?.submission_id || "");
  const gameType = String(body?.game_type || "");

  if (!UUID_RE.test(gameId) || !UUID_RE.test(userId) || !UUID_RE.test(submissionId)) {
    return json({ error: "invalid_game_result_scope" }, 400);
  }

  try {
    if (action === "record_number_result") {
      const session = await db.prepare(
        "SELECT * FROM game_verification_sessions WHERE id=? AND game_id=? AND user_id=? " +
        "AND game_type='number_guess' AND status='completed' LIMIT 1"
      ).bind(submissionId, gameId, userId).first();
      const sessionResult = (() => {
        const raw = typeof session?.result === "string" ? session.result : "";
        try {
          const parsed = JSON.parse(raw);
          return typeof parsed === "string" ? parsed : raw;
        } catch (_) {
          return raw;
        }
      })();
      if (!session || !["correct", "failed"].includes(sessionResult)) {
        return json({ error: "verified_session_not_found" }, 404);
      }
      const parts = String(session.mode || "").split(":");
      const playMode = parts[0] || "";
      const level = parts[1] || "";
      if (!["classic", "time"].includes(playMode) ||
          !["easy", "normal", "hard", "expert", "master", "legend"].includes(level) ||
          body.mode !== "number-" + playMode + "-" + level) {
        return json({ error: "invalid_verified_number_result" }, 409);
      }
      const startMs = Date.parse(session.started_at);
      const finishMs = Date.parse(session.completed_at || "");
      const elapsedMs = Number.isFinite(startMs) && Number.isFinite(finishMs)
        ? Math.max(0, finishMs - startMs) : null;
      const correct = sessionResult === "correct";
      const verifiedMetadata = {
        metric: playMode === "time" ? "time" : "wins",
        source: "number-guess-server",
        serverVerified: "number-guess-v1",
        sessionId: submissionId,
        difficulty: level,
        attempts: Number(session.attempts) || 0,
        ...(elapsedMs !== null ? { durationMs: elapsedMs } : {})
      };
      const saved = await recordKuroD1GameEvent(env, {
        operation: "record_number_result", game_id: gameId, user_id: userId,
        mode: body.mode, submission_id: submissionId, game_type: "number_guess",
        result: correct ? "win" : "loss", score: null, duration_ms: elapsedMs,
        metadata: verifiedMetadata,
        write_coin_event: correct && elapsedMs !== null && elapsedMs >= 500
      });
      await db.prepare(
        "UPDATE game_verification_sessions SET score_recorded=1,score_recovery_status='recorded' " +
        "WHERE id=? AND game_id=? AND user_id=? AND game_type='number_guess' AND status='completed'"
      ).bind(submissionId, gameId, userId).run();
      return json({ ...saved, source: "cloudflare-d1" });
    }

    if (action === "submit_number_time") {
      const session = await db.prepare(
        "SELECT * FROM game_verification_sessions WHERE id=? AND game_id=? AND user_id=? " +
        "AND game_type='number_guess' AND status='completed' AND result IN (?,?) LIMIT 1"
      ).bind(submissionId, gameId, userId, "correct", JSON.stringify("correct")).first();
      if (!session) return json({ error: "verified_session_not_found" }, 404);
      let state = {};
      try { state = JSON.parse(session.state || "{}"); } catch (_) {}
      const levels = { easy: 10, normal: 30, hard: 100, expert: 300, master: 1000, legend: 10000 };
      const level = String(state.level || "").toLowerCase();
      const expectedRange = levels[level];
      const startText = String(state.serverStartedAtUs || "");
      const finishText = String(state.serverFinishedAtUs || "");
      const metadata = body.metadata && typeof body.metadata === "object" ? body.metadata : {};
      const metadataElapsedText = String(metadata.elapsedUs ?? "");
      let elapsedUsBigInt = null;
      let metadataElapsedBigInt = null;
      try {
        if (/^\d+$/.test(startText) && /^\d+$/.test(finishText)) {
          elapsedUsBigInt = BigInt(finishText) - BigInt(startText);
        }
        if (/^\d+$/.test(metadataElapsedText)) {
          metadataElapsedBigInt = BigInt(metadataElapsedText);
        }
      } catch (_) {
        elapsedUsBigInt = null;
        metadataElapsedBigInt = null;
      }
      const validElapsed = elapsedUsBigInt !== null &&
        elapsedUsBigInt >= 400000n && elapsedUsBigInt <= 3600000000n &&
        metadataElapsedBigInt !== null && metadataElapsedBigInt === elapsedUsBigInt;
      if (!expectedRange || Number(session.range_max) !== expectedRange ||
          body.mode !== expectedMode || metadata.serverVerified !== "number-guess-v1" ||
          metadata.source !== "number-guess-server" || metadata.metric !== "clear_time_us" ||
          metadata.sessionId !== submissionId || metadata.difficulty !== level ||
          Number(metadata.rangeMax) !== expectedRange || Number(metadata.attempts) !== Number(session.attempts) ||
          !validElapsed) {
        return json({ error: "invalid_verified_number_result" }, 409);
      }
      // Convert only the bounded duration, never the large epoch-microsecond timestamps.
      const elapsedUs = Number(elapsedUsBigInt);
      const verifiedMetadata = {
        ...metadata, metric: "time", verifiedRanking: "number-guess-v1",
        serverVerified: "number-guess-v1", elapsedUs: elapsedUsBigInt.toString()
      };
      const result = await recordKuroD1GameEvent(env, {
        operation: "submit_number_time", game_id: gameId, user_id: userId, mode: expectedMode,
        submission_id: submissionId, game_type: "number_guess", result: "win",
        score: Math.floor(elapsedUs / 1000), duration_ms: Math.floor(elapsedUs / 1000),
        best_time_us: elapsedUs, metadata: verifiedMetadata, write_score: true,
        write_coin_event: elapsedUs >= 500000
      });
      await db.prepare(
        "UPDATE game_verification_sessions SET score_recorded=1,score_recovery_status='recorded' " +
        "WHERE id=? AND game_id=? AND user_id=? AND game_type='number_guess' AND status='completed'"
      ).bind(submissionId, gameId, userId).run();
      return json({ ...result, score: Math.floor(elapsedUs / 1000), elapsedUs, improved: true });
    }

    if (action === "record_tictactoe") {
      const session = await db.prepare(
        "SELECT * FROM game_verification_sessions WHERE id=? AND game_id=? AND user_id=? " +
        "AND game_type='tictactoe' AND status='completed' LIMIT 1"
      ).bind(submissionId, gameId, userId).first();
      if (!session) return json({ error: "verified_session_not_found" }, 404);
      let state = {};
      try { state = JSON.parse(session.state || "{}"); } catch (_) {}
      const rawResult = String(session.result || "");
      let result = rawResult;
      try {
        const parsed = JSON.parse(rawResult);
        if (typeof parsed === "string") result = parsed;
      } catch (_) {}
      const rule = String(state.rule || "");
      const cpuDifficulty = String(state.difficulty || "").toUpperCase();
      if (!["win", "loss", "draw"].includes(result) ||
          body.result !== result || body.rule !== rule ||
          body.cpu_difficulty !== cpuDifficulty ||
          !["NORMAL", "HARD", "EXPERT"].includes(cpuDifficulty)) {
        return json({ error: "invalid_verified_tictactoe_result" }, 409);
      }
      const event = await recordKuroD1GameEvent(env, {
        operation: "record_tictactoe", game_id: gameId, user_id: userId, mode: rule,
        submission_id: submissionId, game_type: "tictactoe", result,
        score: result === "win" ? 1 : null, metadata: {
          metric: "wins", source: "tictactoe-server", serverVerified: true,
          rule, cpuDifficulty, internalRankingMode: false
        }, cpu_difficulty: cpuDifficulty
      });
      await db.prepare(
        "UPDATE game_verification_sessions SET score_recorded=1,score_recovery_status='recorded' " +
        "WHERE id=? AND game_id=? AND user_id=? AND game_type='tictactoe' AND status='completed'"
      ).bind(submissionId, gameId, userId).run();
      return json({ ok: true, recorded: !event.duplicate, stats: event.stats, source: "cloudflare-d1" });
    }

    if (action === "submit_score" || action === "record_event") {
      const mode = String(body.mode || "");
      const result = String(body.result || (body.metadata?.metric === "wins" ? "win" : "played"));
      if (!/^[A-Za-z0-9_-]{1,40}$/.test(mode) ||
          !["win", "loss", "draw", "played", "abandoned", "invalid"].includes(result)) {
        return json({ error: "invalid_game_result" }, 400);
      }
      if (action === "submit_score" && (!Number.isSafeInteger(body.score) || body.score < 0 || body.score > 1000000000)) {
        return json({ error: "invalid_score" }, 400);
      }
      const published = await db.prepare(
        "SELECT id FROM game_studio_games WHERE id=? AND status='published' LIMIT 1"
      ).bind(gameId).first();
      if (!published) return json({ error: "game_not_published" }, 404);
      const saved = await recordKuroD1GameEvent(env, {
        operation: action, game_id: gameId, user_id: userId, mode,
        submission_id: submissionId, game_type: gameType, result,
        score: action === "submit_score" ? body.score : null,
        duration_ms: body.duration_ms,
        metadata: body.metadata,
        level: body.level,
        cpu_difficulty: body.cpu_difficulty,
        write_coin_event: body.write_coin_event !== false,
        write_score: body.write_score === true
      });
      return json(saved);
    }

    return json({ error: "unsupported_action" }, 400);
  } catch (error) {
    console.error("KURO D1 game result write failed", {
      action, gameId, gameType, message: error?.message || String(error)
    });
    return json({ error: "game_result_write_failed" }, 503);
  }
}

async function handleKuroD1VerificationSession(request, env) {
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const serviceKey = request.headers.get("x-kuro-service-key") || "";
  if (!serviceKey || serviceKey.length > 8192) return json({ error: "unauthorized" }, 401);

  // The service key is never sent to browsers. Verify it against Supabase Auth's
  // service-role-only Admin API before allowing access to secret verification state.
  try {
    const verify = await fetch(SUPABASE_URL + "/auth/v1/admin/users?page=1&per_page=1", {
      method: "GET",
      headers: { apikey: serviceKey, authorization: "Bearer " + serviceKey, accept: "application/json" },
      signal: AbortSignal.timeout(8000)
    });
    if (!verify.ok) return json({ error: "unauthorized" }, 401);
  } catch (_) {
    return json({ error: "service_auth_unavailable" }, 503);
  }

  const database = env?.KURO_GAME_DATA_DB;
  if (!database) return json({ error: "game_data_unavailable" }, 503);
  let body;
  try { body = await request.json(); } catch (_) { return json({ error: "invalid_json" }, 400); }
  const action = String(body?.action || "");
  const gameId = String(body?.game_id || "");
  const userId = String(body?.user_id || "");
  const sessionId = String(body?.id || "");
  const gameType = String(body?.game_type || "");
  const allowedTypes = new Set(["number_guess", "prime_factor", "sushi_typing", "tictactoe"]);
  if (!UUID_RE.test(gameId) || !UUID_RE.test(userId) || !allowedTypes.has(gameType)) {
    return json({ error: "invalid_session_scope" }, 400);
  }
  const now = new Date().toISOString();
  const parseRow = row => {
    if (!row) return null;
    const out = { ...row };
    for (const key of ["state", "result"]) {
      if (typeof out[key] === "string") {
        try { out[key] = JSON.parse(out[key]); } catch (_) {}
      }
    }
    return out;
  };

  try {
    if (action === "expire_active") {
      const result = await database.prepare(
        "UPDATE game_verification_sessions SET status='expired',last_action_at=? " +
        "WHERE game_id=? AND user_id=? AND game_type=? AND status='active'"
      ).bind(now, gameId, userId, gameType).run();
      return json({ ok: true, updated: Number(result?.meta?.changes || 0) });
    }

    if (action === "create") {
      const id = crypto.randomUUID();
      const nonce = crypto.randomUUID();
      const mode = typeof body.mode === "string" ? body.mode.slice(0, 64) : "";
      const state = body.state && typeof body.state === "object" && !Array.isArray(body.state)
        ? JSON.stringify(body.state) : "{}";
      const secretNumber = Number.isInteger(body.secret_number) ? body.secret_number : null;
      const rangeMax = Number.isInteger(body.range_max) ? body.range_max : null;
      const attempts = Number.isInteger(body.attempts) ? Math.max(0, body.attempts) : 0;
      const inserted = await database.prepare(
        "INSERT INTO game_verification_sessions(" +
        "id,game_id,user_id,game_type,mode,state,secret_number,range_max,attempts,nonce,status,result," +
        "started_at,last_action_at,completed_at,score_recorded,created_at,score_recovery_status" +
        ") VALUES(?,?,?,?,?,?,?,?,?,?,'active',NULL,?,?,NULL,0,?,'pending')"
      ).bind(id, gameId, userId, gameType, mode, state, secretNumber, rangeMax, attempts,
        nonce, now, now, now).run();
      if (Number(inserted?.meta?.changes || 0) < 1) return json({ error: "session_create_failed" }, 503);
      const row = await database.prepare(
        "SELECT * FROM game_verification_sessions WHERE id=? AND user_id=? LIMIT 1"
      ).bind(id, userId).first();
      return json({ session: parseRow(row), source: "cloudflare-d1" });
    }

    if (!UUID_RE.test(sessionId)) return json({ error: "invalid_session_id" }, 400);

    if (action === "get") {
      const row = await database.prepare(
        "SELECT * FROM game_verification_sessions WHERE id=? AND game_id=? AND user_id=? AND game_type=? LIMIT 1"
      ).bind(sessionId, gameId, userId, gameType).first();
      return json({ session: parseRow(row), source: "cloudflare-d1" });
    }

    if (action === "get_completed") {
      const row = await database.prepare(
        "SELECT * FROM game_verification_sessions WHERE id=? AND game_id=? AND user_id=? AND game_type=? AND status='completed' LIMIT 1"
      ).bind(sessionId, gameId, userId, gameType).first();
      return json({ session: parseRow(row), source: "cloudflare-d1" });
    }

    if (action === "update") {
      const expectedNonce = String(body.expected_nonce || "");
      if (!UUID_RE.test(expectedNonce)) return json({ error: "invalid_nonce" }, 400);
      const patch = body.patch && typeof body.patch === "object" && !Array.isArray(body.patch) ? body.patch : {};
      const allowedColumns = new Set([
        "mode", "state", "secret_number", "range_max", "attempts", "status", "result",
        "completed_at", "score_recorded", "score_recovery_status"
      ]);
      const entries = Object.entries(patch).filter(([key]) => allowedColumns.has(key));
      if (!entries.length) return json({ error: "empty_patch" }, 400);
      const assignments = entries.map(([key]) => key + "=?");
      assignments.push("nonce=?", "last_action_at=?");
      const values = entries.map(([key, value]) => {
        if (key === "state") return value == null ? null : JSON.stringify(value);
        // Result is a scalar status ("correct", "failed", "win", ...), not JSON.
        // Encoding it as a JSON string adds quotes in D1 and breaks exact result checks.
        if (key === "result") return value == null ? null : String(value);
        if (key === "score_recorded") return value === true ? 1 : value === false ? 0 : value;
        return value;
      });
      const nextNonce = crypto.randomUUID();
      const result = await database.prepare(
        "UPDATE game_verification_sessions SET " + assignments.join(",") +
        " WHERE id=? AND game_id=? AND user_id=? AND game_type=? AND nonce=? AND status='active'"
      ).bind(...values, nextNonce, now, sessionId, gameId, userId, gameType, expectedNonce).run();
      if (Number(result?.meta?.changes || 0) < 1) return json({ error: "session_conflict" }, 409);
      return json({ ok: true, nonce: nextNonce, source: "cloudflare-d1" });
    }

    if (action === "mark_recorded") {
      const result = await database.prepare(
        "UPDATE game_verification_sessions SET score_recorded=1,score_recovery_status='recorded' " +
        "WHERE id=? AND game_id=? AND user_id=? AND game_type=? AND status='completed'"
      ).bind(sessionId, gameId, userId, gameType).run();
      return json({ ok: true, updated: Number(result?.meta?.changes || 0), source: "cloudflare-d1" });
    }

    if (action === "set_recovery") {
      const status = body.recovery_status === "recorded" ? "recorded" : "not_rankable";
      const result = await database.prepare(
        "UPDATE game_verification_sessions SET score_recovery_status=? " +
        "WHERE id=? AND game_id=? AND user_id=? AND game_type=? AND status='completed'"
      ).bind(status, sessionId, gameId, userId, gameType).run();
      return json({ ok: true, updated: Number(result?.meta?.changes || 0), source: "cloudflare-d1" });
    }

    if (action === "list_pending") {
      const rows = await database.prepare(
        "SELECT * FROM game_verification_sessions WHERE game_id=? AND user_id=? AND game_type=? " +
        "AND status='completed' AND score_recorded=0 AND score_recovery_status='pending' " +
        "ORDER BY completed_at ASC LIMIT 10"
      ).bind(gameId, userId, gameType).all();
      return json({
        sessions: (Array.isArray(rows?.results) ? rows.results : []).map(parseRow),
        source: "cloudflare-d1"
      });
    }

    return json({ error: "unsupported_action" }, 400);
  } catch (error) {
    console.error("KURO D1 verification session operation failed", {
      action, gameId, gameType, message: error?.message || String(error)
    });
    return json({ error: "verification_session_unavailable" }, 503);
  }
}

async function handleKuroD1RecentScoreCount(request, env) {
  if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
  const url = new URL(request.url);
  const gameId = url.searchParams.get("gameId") || "";
  if (!validKuroPublicUserId(gameId)) return json({ error: "invalid_game_id" }, 400);

  const authorization = request.headers.get("Authorization") || "";
  const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() || "";
  if (!token || token.length > 8192 || token.split(".").length !== 3) return json({ error: "unauthorized" }, 401);
  let authUser;
  try {
    const authResponse = await fetch(SUPABASE_URL + "/auth/v1/user", {
      method: "GET",
      headers: { authorization: "Bearer " + token, apikey: SUPABASE_KEY, accept: "application/json" },
      signal: AbortSignal.timeout(8000)
    });
    if (!authResponse.ok) return json({ error: "unauthorized" }, 401);
    authUser = await authResponse.json();
  } catch (_) {
    return json({ error: "auth_unavailable" }, 503);
  }
  const userId = typeof authUser?.id === "string" ? authUser.id : "";
  if (!validKuroPublicUserId(userId) || authUser?.is_anonymous === true) return json({ error: "unauthorized" }, 401);

  const gameDb = env?.KURO_GAME_DATA_DB;
  if (!gameDb) return json({ error: "d1_unavailable" }, 503);
  try {
    if (await readOwnAccountSuspension(token, userId)) return json({ error: "account_suspended" }, 403);

    const game = await gameDb.prepare(
      "SELECT id FROM game_studio_games WHERE id=? AND status='published' LIMIT 1"
    ).bind(gameId).first();
    if (!game) return json({ error: "game_not_published" }, 404);
    const since = new Date(Date.now() - 30000).toISOString();
    const row = await gameDb.prepare(
      "SELECT COUNT(*) AS count FROM game_scores WHERE game_id=? AND user_id=? AND created_at>=?"
    ).bind(gameId, userId, since).first();
    return json({ count: Number(row?.count) || 0, source: "cloudflare-d1" });
  } catch (error) {
    console.error("KURO D1 recent score count failed", error?.message || error);
    return json({ error: "score_rate_limit_unavailable" }, 503);
  }
}

async function handleKuroD1PlayerGameStats(request, env) {
  if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
  const userId = new URL(request.url).searchParams.get("userId") || "";
  if (!validKuroPublicUserId(userId)) return json({ error: "invalid_user_id" }, 400);

  const authorization = request.headers.get("Authorization") || "";
  const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() || "";
  if (!token || token.length > 8192 || token.split(".").length !== 3) {
    return json({ error: "unauthorized" }, 401);
  }
  let authUser;
  try {
    const authResponse = await fetch(SUPABASE_URL + "/auth/v1/user", {
      method: "GET",
      headers: { authorization: "Bearer " + token, apikey: SUPABASE_KEY, accept: "application/json" },
      signal: AbortSignal.timeout(8000)
    });
    if (!authResponse.ok) return json({ error: "unauthorized" }, 401);
    authUser = await authResponse.json();
  } catch (_) {
    return json({ error: "auth_unavailable" }, 503);
  }
  if (authUser?.id !== userId || authUser?.is_anonymous === true) {
    return json({ error: "forbidden" }, 403);
  }

  const database = env?.KURO_GAME_DATA_DB;
  if (!database) return json({ error: "Cloudflare D1 is unavailable." }, 503);
  try {
    if (await readOwnAccountSuspension(token, userId)) return json({ error: "account_suspended" }, 403);

    const result = await database.prepare(`
      SELECT
        s.game_id,
        s.mode,
        s.plays,
        s.wins,
        s.losses,
        s.draws,
        s.best_score,
        s.best_time_ms,
        s.best_time_us,
        s.total_time_ms,
        s.last_played_at,
        s.updated_at,
        s.metadata,
        g.title AS game_title,
        g.icon AS game_icon
      FROM kuro_game_user_stats s
      LEFT JOIN game_studio_games g ON g.id = s.game_id
      WHERE s.user_id = ?
      ORDER BY COALESCE(NULLIF(s.last_played_at, ''), NULLIF(s.updated_at, '')) DESC
      LIMIT 250
    `).bind(userId).all();

    const stats = (Array.isArray(result?.results) ? result.results : []).filter(row => {
      let metadata = row?.metadata;
      if (typeof metadata === "string") {
        try { metadata = JSON.parse(metadata); } catch (_) { metadata = {}; }
      }
      return metadata?.internalRankingMode !== true;
    }).map(row => ({
      game_id: String(row.game_id || ""),
      mode: String(row.mode || "default"),
      plays: row.plays ?? 0,
      wins: row.wins ?? 0,
      losses: row.losses ?? 0,
      draws: row.draws ?? 0,
      best_score: row.best_score ?? null,
      best_time_ms: row.best_time_ms ?? null,
      best_time_us: row.best_time_us ?? null,
      total_time_ms: row.total_time_ms ?? null,
      last_played_at: row.last_played_at ?? null,
      updated_at: row.updated_at ?? null,
      game_title: row.game_title ?? null,
      game_icon: row.game_icon ?? null
    })).filter(row => row.game_id);

    return json({ stats, source: "cloudflare-d1" });
  } catch (error) {
    console.error("KURO D1 player game stats read failed", error?.message || error);
    return json({ error: "player_game_stats_unavailable" }, 503);
  }
}

async function handleKuroD1PublicProfileGameStats(request, env) {
  if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
  const userId = new URL(request.url).searchParams.get("userId") || "";
  if (!validKuroPublicUserId(userId)) return json({ error: "invalid_user_id" }, 400);

  const database = env?.KURO_GAME_DATA_DB;
  if (!database) return json({ error: "Cloudflare D1 is unavailable." }, 503);

  try {
    const profile = await database.prepare(
      "SELECT id FROM profiles WHERE id = ? LIMIT 1"
    ).bind(userId).first();
    if (!profile) return json({ error: "profile_not_found" }, 404);

    const result = await database.prepare(`
      SELECT
        s.game_id, s.mode, s.plays, s.wins, s.losses, s.draws,
        s.best_score, s.best_time_ms, s.best_time_us, s.total_time_ms,
        s.last_played_at, s.updated_at, s.metadata,
        g.title AS game_title,
        CASE
          WHEN lower(g.icon) LIKE 'data:image/%;base64,%' THEN NULL
          ELSE g.icon
        END AS game_icon
      FROM kuro_game_user_stats s
      INNER JOIN game_studio_games g
        ON g.id = s.game_id AND g.status = 'published'
      WHERE s.user_id = ?
      ORDER BY COALESCE(NULLIF(s.last_played_at, ''), NULLIF(s.updated_at, '')) DESC
      LIMIT 250
    `).bind(userId).all();

    const stats = (Array.isArray(result?.results) ? result.results : [])
      .filter(row => {
        let metadata = row?.metadata;
        if (typeof metadata === "string") {
          try { metadata = JSON.parse(metadata); } catch (_) { metadata = {}; }
        }
        if (metadata?.internalRankingMode === true) return false;
        return Number(row.plays || 0) > 0 || Number(row.wins || 0) > 0 ||
          Number(row.losses || 0) > 0 || Number(row.draws || 0) > 0 ||
          row.best_score != null || row.best_time_ms != null || row.best_time_us != null;
      })
      .map(row => ({
        game_id: String(row.game_id || ""),
        game_title: row.game_title == null ? null : String(row.game_title),
        game_icon: row.game_icon == null ? null : String(row.game_icon),
        mode: String(row.mode || "default"),
        plays: row.plays ?? 0,
        wins: row.wins ?? 0,
        losses: row.losses ?? 0,
        draws: row.draws ?? 0,
        best_score: row.best_score ?? null,
        best_time_ms: row.best_time_ms ?? null,
        best_time_us: row.best_time_us ?? null,
        total_time_ms: row.total_time_ms ?? null,
        last_played_at: row.last_played_at ?? null
      }))
      .filter(row => row.game_id);

    return json({ stats, source: "cloudflare-d1" });
  } catch (error) {
    console.error("KURO D1 public profile game stats read failed", error?.message || error);
    return json({ error: "public_profile_game_stats_unavailable" }, 503);
  }
}

async function handleKuroD1PublicProfile(request, env) {
  if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
  const userId = new URL(request.url).searchParams.get("id") || "";
  if (!validKuroPublicUserId(userId)) return json({ error: "invalid_user_id" }, 400);

  const database = env?.KURO_STORE_DB;
  if (!database) return json({ error: "Cloudflare D1 is unavailable." }, 503);

  try {
    const row = await database.prepare(
      "SELECT * FROM profiles WHERE id = ? LIMIT 1"
    ).bind(userId).first();
    if (!row) return json({ error: "profile_not_found" }, 404);

    // Explicit public projection: never expose private account or authentication columns.
    const profile = {
      id: String(row.id),
      username: row.username == null ? null : String(row.username),
      display_name: row.display_name == null ? null : String(row.display_name),
      kuro_id: row.kuro_id == null ? null : String(row.kuro_id),
      avatar_url: row.avatar_url == null ? null : String(row.avatar_url),
      bio: row.bio == null ? null : String(row.bio),
      social_links: row.social_links == null ? null : row.social_links,
      created_at: row.created_at == null ? null : String(row.created_at)
    };
    return json({ profile, source: "cloudflare-d1" }, 200, {
      "cache-control": "no-store"
    });
  } catch (error) {
    console.error("KURO D1 public profile read failed", error?.message || error);
    return json({ error: "profile_unavailable" }, 503);
  }
}

async function handleKuroD1PublicPlayerSummary(request, env) {
  if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
  const userId = new URL(request.url).searchParams.get("userId") || "";
  if (!validKuroPublicUserId(userId)) return json({ error: "invalid_user_id" }, 400);

  const database = env?.KURO_STORE_DB;
  if (!database) return json({ error: "Cloudflare D1 is unavailable." }, 503);

  try {
    // Mirrors the existing public coin-balance Edge Function and the public
    // SELECT policies for level users/thresholds. Only display-safe fields leave D1.
    const player = await database.prepare(`
      SELECT
        p.id AS user_id,
        COALESCE(b.balance, 0) AS balance,
        COALESCE(l.total_xp, 0) AS total_xp,
        COALESCE(l.current_level, 1) AS current_level
      FROM profiles p
      LEFT JOIN kuro_coin_balances b ON b.user_id = p.id
      LEFT JOIN kuro_level_users l ON l.user_id = p.id
      WHERE p.id = ?
      LIMIT 1
    `).bind(userId).first();

    if (!player) return json({ error: "profile_not_found" }, 404);

    const balance = Number(player.balance ?? 0);
    const totalXp = Number(player.total_xp ?? 0);
    const currentLevel = Number(player.current_level ?? 1);
    if (!Number.isSafeInteger(balance) || balance < 0 ||
        !Number.isSafeInteger(totalXp) || totalXp < 0 ||
        !Number.isSafeInteger(currentLevel) || currentLevel < 1) {
      return json({ error: "player_summary_invalid" }, 503);
    }

    const thresholdResult = await database.prepare(
      "SELECT level, required_xp FROM kuro_level_thresholds ORDER BY level ASC LIMIT 10000"
    ).all();
    const thresholds = (Array.isArray(thresholdResult?.results) ? thresholdResult.results : [])
      .map(row => ({ level: Number(row.level), required_xp: Number(row.required_xp) }));
    if (!thresholds.length || thresholds.some(row =>
      !Number.isSafeInteger(row.level) || row.level < 1 ||
      !Number.isSafeInteger(row.required_xp) || row.required_xp < 0
    )) {
      return json({ error: "level_thresholds_unavailable" }, 503);
    }

    return json({
      data: {
        currency: "P",
        balance,
        level: { total_xp: totalXp, current_level: currentLevel },
        thresholds
      },
      source: "cloudflare-d1"
    });
  } catch (error) {
    console.error("KURO D1 public player summary read failed", error?.message || error);
    return json({ error: "player_summary_unavailable" }, 503);
  }
}

async function handleKuroD1LevelLeaderboard(request, env) {
  if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
  const database = env?.KURO_STORE_DB;
  if (!database) return json({ error: "Cloudflare D1 is unavailable." }, 503);

  try {
    // These fields and public profile columns were already readable through
    // the existing public level/profile queries; this is a read-only projection.
    const result = await database.prepare(`
      SELECT
        l.user_id,
        l.total_xp,
        l.current_level,
        p.id AS profile_id,
        p.username,
        p.display_name,
        p.avatar_url
      FROM kuro_level_users l
      LEFT JOIN profiles p ON p.id = l.user_id
      ORDER BY l.current_level DESC, l.total_xp DESC, l.user_id ASC
      LIMIT 50
    `).all();

    const rows = (Array.isArray(result?.results) ? result.results : []).map(row => ({
      user_id: String(row.user_id || ""),
      total_xp: Number(row.total_xp || 0),
      current_level: Number(row.current_level || 1),
      profile: row.profile_id ? {
        id: String(row.profile_id),
        username: row.username == null ? null : String(row.username),
        display_name: row.display_name == null ? null : String(row.display_name),
        avatar_url: row.avatar_url == null ? null : String(row.avatar_url)
      } : null
    }));
    return json({ data: rows, source: "cloudflare-d1" });
  } catch (error) {
    console.error("KURO D1 public level leaderboard read failed", error?.message || error);
    return json({ error: "level_leaderboard_unavailable" }, 503);
  }
}

async function handleKuroD1HomeBanners(request, env) {
  if (request.method !== "GET") {
    return json({ error: "Method not allowed" }, 405);
  }

  const database = env?.KURO_BACKEND_DB;
  if (!database) {
    return json({ error: "Cloudflare D1 is unavailable." }, 503);
  }

  try {
    // This endpoint exposes only the same currently-active, public banner fields
    // that the Supabase RLS policy previously allowed. No private/admin columns
    // are selected or returned.
    const result = await database.prepare(`
      SELECT
        id, name, message, href, text_color, background_color,
        font_size, speed, icon, is_bold, sort_order
      FROM kurogames_home_banners
      WHERE enabled = 1
        AND datetime(starts_at) <= datetime('now')
        AND (ends_at IS NULL OR datetime(ends_at) > datetime('now'))
        AND trim(message) <> ''
      ORDER BY sort_order ASC, datetime(created_at) DESC
      LIMIT 100
    `).all();

    const rows = Array.isArray(result?.results) ? result.results : [];
    return json({ data: rows, source: "cloudflare-d1" });
  } catch (error) {
    console.error("KURO D1 public banner read failed", error?.message || error);
    return json({ error: "お知らせを取得できませんでした。" }, 503);
  }
}

async function handleKuroD1PortalHistory(request, env) {
  if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
  const authorization = request.headers.get("Authorization") || "";
  const apiKey = request.headers.get("apikey") || request.headers.get("x-api-key") || "";
  if (!authorization.startsWith("Bearer ") || !apiKey) return json({ error: "unauthorized" }, 401);
  const token = authorization.slice(7).trim();
  if (!token || token.length > 8192) return json({ error: "unauthorized" }, 401);

  // Validate the access token with Supabase Auth; never trust a user ID supplied by the client.
  let authResponse;
  try {
    authResponse = await fetch("https://cprvpphlfpmiegjiutjn.supabase.co/auth/v1/user", {
      headers: { authorization: "Bearer " + token, apikey: apiKey, accept: "application/json" },
      signal: AbortSignal.timeout(8000)
    });
  } catch (_) {
    return json({ error: "auth_unavailable" }, 503);
  }
  if (!authResponse.ok) return json({ error: "unauthorized" }, 401);
  const authUser = await authResponse.json().catch(() => null);
  const userId = typeof authUser?.id === "string" ? authUser.id : "";
  if (!userId) return json({ error: "unauthorized" }, 401);

  const db = env?.KURO_BACKEND_DB;
  if (!db) return json({ error: "Cloudflare D1 unavailable" }, 503);
  try {
    const result = await db.prepare(`
      SELECT user_id, item_key, title, href, visited_at
      FROM portal_history
      WHERE user_id = ?
      ORDER BY visited_at DESC
      LIMIT 100
    `).bind(userId).all();
    return json({ data: Array.isArray(result?.results) ? result.results : [], source: "cloudflare-d1" });
  } catch (error) {
    console.error("KURO D1 portal history read failed", error?.message || error);
    return json({ error: "history_unavailable" }, 503);
  }
}

async function handleRealtime(request) {
  const url = new URL(request.url);
  const prefix = "/api/realtime";
  const suffix = url.pathname.slice(prefix.length);
  if (!suffix.startsWith("/v1/") || suffix.includes("..") || suffix.includes("://")) {
    return json({ error: "Realtime path is not allowed" }, 404);
  }

  const target = new URL("/realtime" + suffix + url.search, SUPABASE_URL);
  if (target.origin !== SUPABASE_URL) return json({ error: "Invalid Realtime origin" }, 400);

  if ((request.headers.get("Upgrade") || "").toLowerCase() === "websocket") {
    const headers = new Headers({ Upgrade: "websocket" });
    const origin = request.headers.get("Origin");
    const protocol = request.headers.get("Sec-WebSocket-Protocol");
    if (origin) headers.set("Origin", origin);
    if (protocol) headers.set("Sec-WebSocket-Protocol", protocol);

    const upstream = await fetch(target.href, { headers });
    if (!upstream.webSocket) {
      return new Response(upstream.body, {
        status: upstream.status,
        headers: upstream.headers
      });
    }
    return new Response(null, { status: 101, webSocket: upstream.webSocket });
  }

  const upstream = await fetch(new Request(target.href, request));
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: upstream.headers
  });
}

const ONLINE_ROOM_WORKER = "https://kuro-online-room.kurogamesmaker.workers.dev";

async function handleOnlineRoom(request) {
  const url = new URL(request.url);
  const prefix = "/api/online-room";
  const suffix = url.pathname.slice(prefix.length);

  if (suffix === "/health" && request.method === "GET") {
    const upstream = await fetch(ONLINE_ROOM_WORKER + "/health", {
      headers: { "accept": "application/json" },
    });
    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: {
        "content-type": upstream.headers.get("content-type") || "application/json",
        "cache-control": "no-store",
      },
    });
  }

  if (suffix === "/ticket") {
    if (request.method === "OPTIONS") {
      const origin = request.headers.get("Origin") || "";
      const allowed = origin === "null" ||
        origin === "https://kurolab.cc.cd" ||
        origin === "https://www.kurolab.cc.cd";
      return new Response(null, {
        status: allowed ? 204 : 403,
        headers: {
          "access-control-allow-origin": allowed ? origin : "null",
          "access-control-allow-methods": "POST, OPTIONS",
          "access-control-allow-headers": "authorization, content-type",
          "access-control-max-age": "600",
          "vary": "Origin",
        },
      });
    }
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    const authorization = request.headers.get("Authorization") || "";
    if (!authorization.startsWith("Bearer ")) return json({ error: "unauthorized" }, 401);

    const headers = new Headers({
      "content-type": "application/json",
      "authorization": authorization,
    });
    const origin = request.headers.get("Origin");
    if (origin) headers.set("Origin", origin);

    const upstream = await fetch(ONLINE_ROOM_WORKER + "/ticket", {
      method: "POST",
      headers,
      body: await request.arrayBuffer(),
      redirect: "manual",
    });
    const responseHeaders = new Headers(upstream.headers);
    responseHeaders.set("cache-control", "no-store");
    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: responseHeaders,
    });
  }

  const match = suffix.match(/^\/room\/([A-Za-z0-9_-]{1,128})$/);
  if (match) {
    if ((request.headers.get("Upgrade") || "").toLowerCase() !== "websocket") {
      return json({ error: "websocket_required" }, 426);
    }
    const target = new URL("/room/" + match[1] + url.search, ONLINE_ROOM_WORKER);
    const headers = new Headers({ Upgrade: "websocket" });
    const origin = request.headers.get("Origin");
    const protocol = request.headers.get("Sec-WebSocket-Protocol");
    if (origin) headers.set("Origin", origin);
    if (protocol) headers.set("Sec-WebSocket-Protocol", protocol);

    const upstream = await fetch(target.href, { headers });
    if (!upstream.webSocket) {
      return new Response(upstream.body, {
        status: upstream.status,
        statusText: upstream.statusText,
        headers: upstream.headers,
      });
    }
    return new Response(null, { status: 101, webSocket: upstream.webSocket });
  }

  return json({ error: "not_found" }, 404);
}


async function ensureKuroD1UsageIndexes(env) {
  const targets = [
    {
      name: "kuro-admin-data",
      database: env?.KURO_ADMIN_DB,
      statements: [
        "CREATE INDEX IF NOT EXISTS idx_kuro_security_events_user_tool_created ON kuro_security_events(user_id,tool,created_at DESC,decision)",
        "CREATE INDEX IF NOT EXISTS idx_kuro_security_events_created ON kuro_security_events(created_at DESC)"
      ]
    },
  ];

  const results = [];
  for (const target of targets) {
    if (!target.database) {
      results.push({ database: target.name, applied: 0, errors: ["database_binding_missing"] });
      continue;
    }
    let applied = 0;
    const errors = [];
    for (const sql of target.statements) {
      try {
        await target.database.prepare(sql).run();
        applied++;
      } catch (error) {
        errors.push(String(error?.message || error).slice(0, 180));
      }
    }
    results.push({ database: target.name, applied, errors });
  }
  return results;
}

async function cleanupExpiredAdminTelemetry(env) {
  const db = env?.KURO_ADMIN_DB;
  if (!db) throw new Error("KURO_ADMIN_DB is not configured for scheduled retention cleanup.");
  const now = Date.now();
  const usageCutoff = new Date(now - 90 * 86400000).toISOString();
  const auditCutoff = new Date(now - 365 * 86400000).toISOString();
  const results = await db.batch([
    db.prepare("DELETE FROM usage_events WHERE created_at < ?").bind(usageCutoff),
    db.prepare("DELETE FROM admin_audit_logs WHERE created_at < ?").bind(auditCutoff)
  ]);
  return {
    usageEventsDeleted: Number(results?.[0]?.meta?.changes) || 0,
    auditLogsDeleted: Number(results?.[1]?.meta?.changes) || 0,
    usageCutoff,
    auditCutoff
  };
}

const KUROGAME_ADMIN_RELAY_ENDPOINTS = new Map([
  ["/api/kurogame-admin/admin-activity", { path: "/api/kuro-d1/admin-activity", method: "POST", maxBodyBytes: 32768 }],
  ["/api/kurogame-admin/admin-check", { path: "/api/kuro-d1/admin-check", method: "GET", maxBodyBytes: 0 }],
  ["/api/kurogame-admin/security-gate", { path: "/api/kuro-d1/security-gate", method: "POST", maxBodyBytes: 8192 }],
  ["/api/kurogame-admin/admin-content", { path: "/api/kuro-d1/admin-content", method: "POST", maxBodyBytes: 32768 }],
  ["/api/kurogame-admin/ai-admin-settings", { path: "/api/kuro-d1/ai-admin-settings", methods: ["GET", "PUT"], maxBodyBytes: 32768 }],
  ["/api/kurogame-admin/ai-admin-release", { path: "/api/kuro-d1/ai-admin-release", methods: ["GET", "POST"], maxBodyBytes: 32768 }],
  ["/api/kurogame-admin/ai-admin-monitor", { path: "/api/kuro-d1/ai-admin-monitor", method: "GET", maxBodyBytes: 0 }],
  ["/api/kurogame-admin/ai-admin-status", { path: "/api/kuro-d1/ai-admin-status", method: "GET", maxBodyBytes: 0 }]
]);
const KUROLAB_ADMIN_RELAY_ORIGINS = new Set([
  "https://kurolab.cc.cd",
  "https://www.kurolab.cc.cd",
  "https://admin.kurolab.cc.cd"
]);

const KUROGAME_PUBLIC_RELAY_PATHS = new Map([
  ["/api/kurogame-public/public-cosmetics", "/api/kuro-economy/public-cosmetics"],
  ["/api/kurogame-public/storage-relay", "/api/kuro-storage-relay"]
]);
const KUROGAME_PUBLIC_RELAY_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function handleKuroGamePublicRelay(request) {
  const url = new URL(request.url);
  const upstreamPath = KUROGAME_PUBLIC_RELAY_PATHS.get(url.pathname);
  if (!upstreamPath) return json({ error: "Not found" }, 404);
  if (request.method !== "GET") return json({ error: "GET required" }, 405);

  const upstreamUrl = new URL("https://api.kurogame.cc.cd" + upstreamPath);
  if (url.pathname === "/api/kurogame-public/public-cosmetics") {
    const userId = String(url.searchParams.get("userId") || "").trim();
    const userIds = String(url.searchParams.get("userIds") || "").trim();
    if (userId) {
      if (!KUROGAME_PUBLIC_RELAY_UUID.test(userId) || userIds) return json({ error: "Invalid user ID" }, 400);
      upstreamUrl.searchParams.set("userId", userId);
    } else if (userIds) {
      const ids = userIds.split(",").map(value => value.trim()).filter(Boolean);
      if (!ids.length || ids.length > 50 || ids.some(id => !KUROGAME_PUBLIC_RELAY_UUID.test(id))) {
        return json({ error: "Invalid user IDs" }, 400);
      }
      upstreamUrl.searchParams.set("userIds", ids.join(","));
    } else {
      return json({ error: "userId or userIds is required" }, 400);
    }
  } else {
    const resource = String(url.searchParams.get("resource") || "");
    if (!resource.startsWith("/storage/v1/object/public/") ||
        resource.length > 4096 || resource.includes("..") || resource.includes("\\") ||
        resource.includes("://")) {
      return json({ error: "Only public Storage objects are allowed" }, 403);
    }
    upstreamUrl.searchParams.set("resource", resource);
  }

  try {
    const upstream = await fetch(upstreamUrl.toString(), {
      method: "GET",
      headers: { "Accept": request.headers.get("Accept") || "*/*" },
      signal: AbortSignal.timeout(10000)
    });
    const headers = new Headers();
    for (const name of ["content-type", "cache-control", "etag", "last-modified"]) {
      const value = upstream.headers.get(name);
      if (value) headers.set(name, value);
    }
    headers.set("X-Content-Type-Options", "nosniff");
    if (url.pathname === "/api/kurogame-public/public-cosmetics") {
      headers.set("Cache-Control", "no-store");
    } else if (!headers.has("Cache-Control")) {
      headers.set("Cache-Control", "public, max-age=300, stale-while-revalidate=600");
    }
    return new Response(upstream.body, { status: upstream.status, headers });
  } catch (error) {
    console.error("KURO Game public relay failed", upstreamPath, error?.message || error);
    return json({ error: "KURO Game public service is temporarily unavailable" }, 502);
  }
}

async function handleKuroGameAdminRelay(request) {
  const url = new URL(request.url);
  const route = KUROGAME_ADMIN_RELAY_ENDPOINTS.get(url.pathname);
  if (!route) return json({ error: "Not found" }, 404);
  const allowedMethods = Array.isArray(route.methods) ? route.methods : [route.method];
  const method = request.method.toUpperCase();
  if (!allowedMethods.includes(method)) return json({ error: "Method not allowed" }, 405);

  const origin = request.headers.get("Origin");
  if (origin && !KUROLAB_ADMIN_RELAY_ORIGINS.has(origin)) {
    return json({ error: "Origin not allowed" }, 403);
  }

  const authorization = request.headers.get("Authorization") || "";
  if (!/^Bearer\s+\S{1,8192}$/i.test(authorization)) {
    return json({ error: "ログイン状態を確認できません。再ログインしてください。" }, 401);
  }

  let body;
  if (method !== "GET" && method !== "HEAD") {
    const contentType = request.headers.get("Content-Type") || "";
    if (!/^application\/json(?:\s*;|$)/i.test(contentType)) {
      return json({ error: "JSON request body required" }, 415);
    }
    body = await request.arrayBuffer();
    if (body.byteLength > route.maxBodyBytes) {
      return json({ error: "Request too large" }, 413);
    }
  }

  const headers = new Headers({
    "Authorization": authorization,
    "Accept": "application/json",
    "Origin": origin || "https://kurolab.cc.cd",
    "Cache-Control": "no-store"
  });
  if (method !== "GET" && method !== "HEAD") headers.set("Content-Type", "application/json");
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
    const upstreamUrl = new URL("https://api.kurogame.cc.cd" + route.path);
    upstreamUrl.search = url.search;
    const upstream = await fetch(upstreamUrl.toString(), {
      method,
      headers,
      ...(body ? { body } : {}),
      redirect: "manual",
      signal: AbortSignal.timeout(12000)
    });
    const responseHeaders = new Headers({
      "Content-Type": upstream.headers.get("Content-Type") || "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    });
    const responseBody = upstream.status === 204 || upstream.status === 304 ? null : upstream.body;
    return new Response(responseBody, { status: upstream.status, headers: responseHeaders });
  } catch (error) {
    console.error("KURO Game admin relay failed", route.path, error?.message || error);
    return json({ error: "KURO Game管理APIに接続できません。" }, 503);
  }
}

const KURO_DEVELOPMENT_CREDIT_CSS =
  '<link rel="stylesheet" href="/assets/css/kuro-development-credit.css?v=20261219">';
const KURO_DEVELOPMENT_CREDIT_MARKUP =
  '<div class="kuro-development-credit" role="contentinfo" aria-label="開発元情報">' +
  '<span>開発元：<strong>KUROLAB</strong></span>' +
  '<a href="https://kurolab.cc.cd/about/" aria-label="KUROLABの開発元・サービス情報">KUROLABについて</a>' +
  '</div>';

function applyKuroDevelopmentCredit(html, requestPath = "") {
  let output = String(html || "");
  const pathname = String(requestPath || "");

  // Keep user-published game documents fully isolated from KUROLAB site chrome.
  if (pathname.startsWith("/game-source/published/")) return output;
  if (output.includes('class="kuro-development-credit"')) return output;

  if (/<\/head>/i.test(output) && !output.includes('kuro-development-credit.css')) {
    output = output.replace(/<\/head>/i, KURO_DEVELOPMENT_CREDIT_CSS + "</head>");
  }

  if (/<\/body>/i.test(output)) {
    output = output.replace(/<\/body>/i, KURO_DEVELOPMENT_CREDIT_MARKUP + "</body>");
  } else {
    output += KURO_DEVELOPMENT_CREDIT_MARKUP;
  }
  return output;
}

export default {
  async fetch(request, env, ctx) {
    try {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/status/")) {
      const statusResponse = await handleKuroStatusRequest(request, env);
      if (statusResponse) return statusResponse;
    }
    if (url.hostname === "admin.kurolab.cc.cd" &&
        (url.pathname === "/" || url.pathname === "/index.html")) {
      return new Response(null, {
        status: 302,
        headers: {
          "Location": "/admin/?product=ops",
          "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
          "Pragma": "no-cache"
        }
      });
    }
    // Keep browser security checks same-origin; this allowlisted relay avoids browser CORS preflights.
    if (KUROGAME_ADMIN_RELAY_ENDPOINTS.has(url.pathname)) {
      return await handleKuroGameAdminRelay(request);
    }

    // Public cosmetics and public avatar media stay same-origin in the browser,
    // while the authoritative data and Storage Relay remain on the KuroGame Worker.
    if (KUROGAME_PUBLIC_RELAY_PATHS.has(url.pathname)) {
      return await handleKuroGamePublicRelay(request);
    }

    // Game runtime APIs now belong to the dedicated KuroGame Cloudflare account.
    // The Studio project/key and push endpoints remain here until their secrets are re-provisioned.
    if (KUROGAME_MOVED_API_PATHS.has(url.pathname) ||
        KUROGAME_MOVED_API_PREFIXES.some(prefix =>
          url.pathname === prefix || url.pathname.startsWith(prefix + "/")
        )) {
      return json({
        error: "game_api_moved",
        message: "ゲームAPIはKuroGame側へ移行しました。",
        endpoint: "https://api.kurogame.cc.cd" + url.pathname
      }, 410);
    }

    if (url.pathname === WORLD_REALTIME_PROXY_PREFIX ||
        url.pathname.startsWith(WORLD_REALTIME_PROXY_PREFIX + "/")) {
      return json({ error: "world_realtime_retired" }, 410);
    }

    if (url.pathname === "/api/kuro-d1/push") {
      return await handleKuroD1Push(request, env);
    }

    // KURO SNS API requests are relayed through this Worker to the separate SNS backend account.
    if (url.pathname === KURO_SNS_API_PROXY_PREFIX ||
        url.pathname.startsWith(KURO_SNS_API_PROXY_PREFIX + "/")) {
      return await handleKuroSnsApiProxy(request, env);
    }

    // The dedicated mobile game app has been retired. Keep only its service-worker
    // cleanup script reachable so installed copies can unregister and clear old caches.
    if ((url.pathname === "/games/mobile" || url.pathname.startsWith("/games/mobile/")) &&
        url.pathname !== "/games/mobile/sw.js") {
      return new Response(null, {
        status: 302,
        headers: {
          "Location": "https://kurogame.cc.cd/" + url.search,
          "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
          "Pragma": "no-cache"
        }
      });
    }

    // The portal favorites feature has been retired. Keep old bookmarks from loading a stale shell.
    if (/^\/favorites(?:\/|$)/.test(url.pathname)) {
      return new Response(null, {
        status: 302,
        headers: {
          "Location": "/",
          "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
          "Pragma": "no-cache"
        }
      });
    }

    if (url.pathname === "/api/turnstile/verify") {
      try { return await handleTurnstileVerify(request, env); }
      catch (error) { console.error("Turnstile verify handler failed", error); return json({ success: false, message: "Human verification failed" }, 500); }
    }

    if (url.pathname === "/api/web-search") {
      try {
        return await handleWebSearch(request, env);
      } catch (error) {
        console.error("KURO web search handler failed", error);
        return json({ code: "SEARCH_INTERNAL_ERROR", message: "検索処理に失敗しました。" }, 500);
      }
    }

    if (url.pathname === "/api/kuro-auth/credentials") {
      return json({ success: false, error: "この認証APIは廃止されました。Supabase Authを利用してください。", code: "endpoint_retired" }, 410);
    }

    if (url.pathname === "/api/kuro-auth/gate") {
      try {
        return await handleKuroAuthGate(request, env);
      } catch (error) {
        console.error("KURO D1 auth gate endpoint failed", error?.message || error);
        return json({ success: false, error: "auth_gate_unavailable" }, 503);
      }
    }

    if (url.pathname === "/api/kuro-d1/game-activity") {
      try {
        return await handleKuroD1GameActivity(request, env);
      } catch (error) {
        console.error("KURO D1 game activity handler failed", error?.message || error);
        return json({ error: "ゲームのプレイ状況を処理できませんでした。", code: "GAME_ACTIVITY_UNAVAILABLE" }, Number(error?.status) || 503);
      }
    }

    if (url.pathname === "/api/kuro-d1/usage-events") {
      try {
        return await handleKuroD1UsageEvents(request, env);
      } catch (error) {
        console.error("KURO D1 usage event ingestion failed", error?.message || error);
        return json({ error: "利用記録を保存できませんでした。" }, 503);
      }
    }

    if (url.pathname === "/api/kuro-d1/admin-activity") {
      try {
        return await handleKuroD1AdminActivity(request, env);
      } catch (error) {
        console.error("KURO D1 admin activity failed", error?.message || error);
        return json({ error: "ユーザー活動データを取得できませんでした。" }, 503);
      }
    }

    if (url.pathname === "/api/kuro-d1/portal-announcements") {
      try {
        return await handleKuroD1PortalAnnouncements(request, env);
      } catch (error) {
        console.error("KURO D1 portal announcements failed", error?.message || error);
        return json({ error: "お知らせを取得できませんでした。" }, Number(error?.status) || 503);
      }
    }

    if (url.pathname === "/api/kuro-d1/admin-content") {
      try {
        return await handleKuroD1AdminContent(request, env);
      } catch (error) {
        console.error("KURO D1 admin content failed", error?.message || error);
        return json({ error: "管理コンテンツを保存できませんでした。" }, Number(error?.status) || 503);
      }
    }

    if (url.pathname === "/api/kuro-d1/ai-matchmaking-config") {
      try {
        return await handleKuroAiMatchmakingConfig(request, env);
      } catch (error) {
        console.error("KURO AI matchmaking config failed", error?.message || error);
        return json({ error: "AIマッチング設定を取得できませんでした。" }, 503);
      }
    }

    if (url.pathname === "/api/kuro-d1/ai-admin-monitor") {
      try {
        return await handleKuroAiAdminMonitor(request, env);
      } catch (error) {
        console.error("KURO AI live monitor failed", error?.message || error);
        return json({ error: "AIライブ監視データを取得できませんでした。" }, 503);
      }
    }

    if (url.pathname === "/api/kuro-d1/ai-admin-status") {
      try {
        return await handleKuroAiAdminStatus(request, env);
      } catch (error) {
        console.error("KURO AI admin status failed", error?.message || error);
        return json({ error: "AI運用状況を取得できませんでした。" }, 503);
      }
    }

    if (url.pathname === "/api/kuro-d1/ai-admin-settings") {
      try {
        return await handleKuroAiAdminSettings(request, env);
      } catch (error) {
        console.error("KURO AI admin settings failed", error?.message || error);
        return json({ error: "AI運用設定を保存できませんでした。" }, 503);
      }
    }

    if (url.pathname === "/api/kuro-d1/ai-admin-release") {
      try {
        return await handleKuroAiAdminRelease(request, env);
      } catch (error) {
        console.error("KURO AI admin release failed", error?.message || error);
        return json({ error: "AI放出を処理できませんでした。" }, 503);
      }
    }

    if (url.pathname === "/api/kuro-d1/ai-lab") {
      // Hard kill switch: reject every AI LAB request before auth, database access, or queries.
      return json({
        error: "AI LABは完全停止中です。実験API・一覧取得・手動進行はすべて遮断されています。"
      }, 423);
    }

    if (url.pathname === "/api/kuro-d1/admin-check") {
      try {
        return await handleKuroD1AdminCheck(request, env);
      } catch (error) {
        console.error("KURO D1 admin check failed", error?.message || error);
        return json({ error: "管理者権限を確認できませんでした。" }, 503);
      }
    }

    if (url.pathname === "/api/kuro-market/work") {
      try {
        return await withKuroMarketTursoUsage(request, env, ctx, scopedEnv =>
          handleKuroMarketWorkRequest(request, scopedEnv));
      } catch (error) {
        console.error("KURO Market work API failed", error?.message || error);
        return json({ error: error?.message || "マイワークを処理できませんでした。" }, Number(error?.status) || 503);
      }
    }

    if (url.pathname === "/api/kuro-market/shop") {
      const response = await withKuroMarketTursoUsage(request, env, ctx, scopedEnv =>
        handleKuroMarketShopRequest(request, scopedEnv));
      if (request.method === "POST" && response.ok) {
        const result = await response.clone().json().catch(() => null);
        if (result?.companySale === true) queueKuroMarketPublicSnapshot(ctx, env);
      }
      return response;
    }

    if (url.pathname === "/api/kuro-market/company-auth") {
      try {
        return await withKuroMarketTursoUsage(request, env, ctx, scopedEnv =>
          handleKuroMarketCompanyAuth(request, scopedEnv));
      } catch (error) {
        console.error("KURO Market company authentication failed", error?.message || error);
        return json({ error: "会社ログインを処理できませんでした。" }, 503);
      }
    }

    if (url.pathname === "/api/kuro-market/turso-usage") {
      return await handleKuroMarketTursoUsageAdmin(request, env);
    }

    if (url.pathname === "/api/kuro-market/turso-migration") {
      const response = await withKuroMarketTursoUsage(request, env, ctx, scopedEnv =>
        handleKuroMarketTursoMigrationAdmin(request, scopedEnv));
      if (request.method === "POST" && response.ok) {
        const payload = await response.clone().json().catch(() => null);
        if (payload?.result?.mode === "activate_turso" &&
            payload?.migration?.status === "verified" && payload?.result?.ok === true) {
          queueKuroMarketPublicSnapshot(ctx, env);
        }
      }
      return response;
    }

    if (url.pathname === "/api/kuro-market/turso-status") {
      if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
      return await withKuroMarketTursoUsage(request, env, ctx, async scopedEnv => {
      const status = await getKuroMarketMigrationStatus(scopedEnv);
      return json({
        ok: true,
        migration: {
          status: String(status?.status || "unavailable"),
          migratedRows: Number(status?.migrated_rows) || 0,
          completedTables: Number(status?.completed_tables) || 0,
          updatedAt: status?.updated_at || null
        }
      });
      });
    }

    if (url.pathname === "/api/kuro-market/public-snapshot") {
      if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
      const forceSnapshot = url.searchParams.get("force") === "1";
      try {
        return await withKuroMarketTursoUsage(request, env, ctx, async scopedEnv => {
        const snapshot = await readKuroMarketPublicSnapshot(scopedEnv, { force: forceSnapshot });
        if (!snapshot) return json({ ok: false, error: "market_snapshot_unavailable" }, 503);
        return new Response(JSON.stringify({ ok: true, snapshot }), {
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": forceSnapshot ? "no-store" : "public, max-age=5, s-maxage=15, stale-while-revalidate=0",
            "Vary": "Accept-Encoding"
          }
        });
        });
      } catch (error) {
        console.error("KURO Market public snapshot read failed", String(error?.message || error).slice(0, 180));
        return json({ ok: false, error: "market_snapshot_unavailable" }, 503);
      }
    }

    if (url.pathname === "/api/kuro-market/public-config") {
      if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
      const config = getKuroMarketPublicConfig(env);
      return new Response(JSON.stringify(config), {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "public, max-age=300",
          "Vary": "Origin"
        }
      });
    }

    if (url.pathname === "/api/kuro-market/realtime") {
      if (request.method !== "GET" || request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return json({ error: "websocket_upgrade_required" }, 426);
      }
      if (!env?.KURO_MARKET_REALTIME) return json({ error: "market_realtime_unavailable" }, 503);
      const id = env.KURO_MARKET_REALTIME.idFromName("global-market-feed");
      return env.KURO_MARKET_REALTIME.get(id).fetch(request);
    }

    if (url.pathname === "/api/kuro-market/company-site-image") {
      try {
        return await withKuroMarketTursoUsage(request, env, ctx, scopedEnv =>
          handleKuroMarketRequest(request, scopedEnv));
      } catch (error) {
        console.error("KURO Market company-site image upload failed", error?.message || error);
        return json({ error: error?.message || "企業サイトのTOP画像を保存できませんでした。" }, Number(error?.status) || 503);
      }
    }

    if (url.pathname === "/api/kuro-market/company") {
      try {
        // The company endpoint also handles reads and employee-management actions.
        // Parse the cloned request while the handler consumes the original body so
        // only successful writes that alter the public market snapshot publish it.
        const companyBodyPromise = request.method === "POST"
          ? request.clone().json().catch(() => null)
          : Promise.resolve(null);
        const response = await withKuroMarketTursoUsage(request, env, ctx, scopedEnv =>
          handleKuroMarketRequest(request, scopedEnv));
        const companyBody = await companyBodyPromise;
        const publicStateChanged = response.headers.get("X-Kuro-Market-Public-Changed") === "1" ||
          (request.method === "POST" && isKuroMarketCompanyPublicWriteAction(companyBody?.action));
        if (response.ok && publicStateChanged) queueKuroMarketPublicSnapshot(ctx, env);
        return response;
      } catch (error) {
        console.error("KURO Market company API failed", error?.message || error);
        return json({ error: error?.message || "会社データを処理できませんでした。" }, Number(error?.status) || 503);
      }
    }

    if (url.pathname === "/api/kuro-market/bots") {
      const response = await withKuroMarketTursoUsage(request, env, ctx, scopedEnv =>
        handleKuroMarketBotsRequest(request, scopedEnv));
      if (request.method !== "GET" || response.headers.get("X-Kuro-Market-Public-Changed") === "1") queueKuroMarketPublicSnapshot(ctx, env);
      return response;
    }

    if (url.pathname === "/api/kuro-market/ai-companies") {
      const response = await withKuroMarketTursoUsage(request, env, ctx, scopedEnv =>
        handleKuroMarketAiCompaniesRequest(request, scopedEnv));
      if (request.method !== "GET" || response.headers.get("X-Kuro-Market-Public-Changed") === "1") queueKuroMarketPublicSnapshot(ctx, env);
      return response;
    }

    if (["/api/kuro-market/state", "/api/kuro-market/trade", "/api/kuro-market/admin", "/api/kuro-market/admin/official-account", "/api/kuro-market/news", "/api/kuro-market/exchange"].includes(url.pathname)) {
      try {
        const response = await withKuroMarketTursoUsage(request, env, ctx, scopedEnv =>
          handleKuroMarketRequest(request, scopedEnv));
        if (request.method !== "GET" || response.headers.get("X-Kuro-Market-Public-Changed") === "1") queueKuroMarketPublicSnapshot(ctx, env);
        return response;
      } catch (error) {
        console.error("KURO Market D1 API failed", error?.message || error);
        return json({ error: "市場APIを処理できませんでした。" }, 503);
      }
    }

    if (url.pathname === "/api/kuro-d1/security-gate") {
      try {
        return await handleKuroD1SecurityGate(request, env);
      } catch (error) {
        console.error("KURO D1 Security Gate failed", error?.message || error);
        return json({ allowed: false, decision: "error", message: "セキュリティ検証を完了できませんでした。" }, 503);
      }
    }

    if (url.pathname === "/api/kuro-d1/online-room") {
      try {
        return await handleKuroD1OnlineRoom(request, env);
      } catch (error) {
        console.error("KURO D1 online room endpoint failed", error?.message || error);
        return json({ error: "online_room_unavailable" }, 503);
      }
    }

    if (url.pathname === "/api/kuro-d1/game-save") {
      try {
        return await handleKuroD1GameSave(request, env);
      } catch (error) {
        console.error("KURO D1 game save endpoint failed", error?.message || error);
        return json({ error: "game_save_unavailable" }, 503);
      }
    }

    if (url.pathname === "/api/kuro-d1/game-settings") {
      try {
        return await handleKuroD1GameSettings(request, env);
      } catch (error) {
        console.error("KURO D1 game settings endpoint failed", error?.message || error);
        return json({ error: "game_settings_unavailable" }, 503);
      }
    }

    if (url.pathname === "/api/kuro-d1/studio") {
      try {
        return await handleKuroD1Studio(request, env);
      } catch (error) {
        console.error("KURO D1 Studio endpoint failed", error?.message || error);
        return json({ error: "studio_unavailable" }, 503);
      }
    }

    if (url.pathname === "/api/kuro-d1/game-settings") {
      try {
        return await handleKuroD1GameSettings(request, env);
      } catch (error) {
        console.error("KURO D1 game settings endpoint failed", error?.message || error);
        return json({ error: "game_settings_unavailable" }, 503);
      }
    }

    if (url.pathname === "/api/kuro-d1/coin-summary") {
      const authorization = request.headers.get("Authorization") || "";
      if (!/^Bearer\s+\S+/i.test(authorization)) return json({ error: "unauthorized" }, 401);
      try {
        const upstream = await fetch(SUPABASE_URL + "/functions/v1/kuro-market-points", {
          method: "POST",
          headers: {
            apikey: SUPABASE_KEY,
            Authorization: authorization,
            "Content-Type": "application/json",
            Accept: "application/json",
            Origin: "https://kurolab.cc.cd"
          },
          body: JSON.stringify({ action: "summary" }),
          signal: AbortSignal.timeout(12000)
        });
        const payload = await upstream.json().catch(() => null);
        if (!upstream.ok || !payload || payload.ok !== true ||
            !Number.isSafeInteger(Number(payload.balance)) ||
            !Array.isArray(payload.transactions)) {
          const status = upstream.status >= 400 && upstream.status < 500 ? upstream.status : 503;
          return json({ error: payload?.error || "point_summary_unavailable" }, status);
        }
        return json({
          ok: true,
          currency: "KC",
          balance: Number(payload.balance),
          updatedAt: payload.updatedAt || null,
          transactions: payload.transactions,
          source: "supabase"
        });
      } catch (error) {
        console.error("KUROLAB Supabase point summary relay failed", error?.message || error);
        return json({ error: "point_summary_unavailable" }, 503);
      }
    }

    if (url.pathname === "/api/kuro-d1/published-games") {
      try {
        return await handleKuroD1PublishedGames(request, env);
      } catch (error) {
        console.error("KURO D1 published game catalog endpoint failed", error?.message || error);
        return json({ error: "published_games_unavailable" }, 503);
      }
    }

    if (url.pathname === "/api/kuro-d1/published-game") {
      try {
        return await handleKuroD1PublishedGame(request, env);
      } catch (error) {
        console.error("KURO D1 published game endpoint failed", error?.message || error);
        return json({ error: "published_game_unavailable" }, 503);
      }
    }

    if (url.pathname === "/api/kuro-d1/leaderboard") {
      try {
        return await handleKuroD1Leaderboard(request, env);
      } catch (error) {
        console.error("KURO D1 leaderboard endpoint failed", error?.message || error);
        return json({ error: "leaderboard_unavailable" }, 503);
      }
    }

    if (url.pathname === "/api/kuro-d1/game-catalog-item") {
      try {
        return await handleKuroD1GameCatalogItem(request, env);
      } catch (error) {
        console.error("KURO D1 game catalog endpoint failed", error?.message || error);
        return json({ error: "game_catalog_unavailable" }, 503);
      }
    }

    if (url.pathname === "/api/kuro-d1/game-result") {
      try {
        return await handleKuroD1GameResult(request, env);
      } catch (error) {
        console.error("KURO D1 game result endpoint failed", error?.message || error);
        return json({ error: "game_result_write_failed" }, 503);
      }
    }

    if (url.pathname === "/api/kuro-d1/verification-session") {
      try {
        return await handleKuroD1VerificationSession(request, env);
      } catch (error) {
        console.error("KURO D1 verification session endpoint failed", error?.message || error);
        return json({ error: "verification_session_unavailable" }, 503);
      }
    }

    if (url.pathname === "/api/kuro-d1/recent-score-count") {
      try {
        return await handleKuroD1RecentScoreCount(request, env);
      } catch (error) {
        console.error("KURO D1 recent score endpoint failed", error?.message || error);
        return json({ error: "score_rate_limit_unavailable" }, 503);
      }
    }

    if (url.pathname === "/api/kuro-d1/player-game-stats") {
      try {
        return await handleKuroD1PlayerGameStats(request, env);
      } catch (error) {
        console.error("KURO D1 player game stats endpoint failed", error?.message || error);
        return json({ error: "player_game_stats_unavailable" }, 503);
      }
    }

    if (url.pathname === "/api/kuro-d1/public-profile-game-stats") {
      try {
        return await handleKuroD1PublicProfileGameStats(request, env);
      } catch (error) {
        console.error("KURO D1 public profile game stats endpoint failed", error?.message || error);
        return json({ error: "public_profile_game_stats_unavailable" }, 503);
      }
    }

    if (url.pathname === "/api/kuro-d1/public-profiles") {
      try {
        return await handleKuroD1PublicProfile(request, env);
      } catch (error) {
        console.error("KURO D1 public profile read failed", error?.message || error);
        return json({ error: "profile_unavailable" }, 503);
      }
    }

    if (url.pathname === "/api/kuro-d1/public-player-summary") {
      try {
        return await handleKuroD1PublicPlayerSummary(request, env);
      } catch (error) {
        console.error("KURO D1 public player summary endpoint failed", error?.message || error);
        return json({ error: "player_summary_unavailable" }, 503);
      }
    }

    if (url.pathname === "/api/kuro-d1/level-leaderboard") {
      try {
        return await handleKuroD1LevelLeaderboard(request, env);
      } catch (error) {
        console.error("KURO D1 public level leaderboard endpoint failed", error?.message || error);
        return json({ error: "level_leaderboard_unavailable" }, 503);
      }
    }

    if (url.pathname === "/api/kuro-d1/portal-history") {
      try {
        return await handleKuroD1PortalHistory(request, env);
      } catch (error) {
        console.error("KURO D1 portal history endpoint failed", error?.message || error);
        return json({ error: "history_unavailable" }, 503);
      }
    }

    if (url.pathname === "/api/kuro-d1/home-banners") {
      try {
        return await handleKuroD1HomeBanners(request, env);
      } catch (error) {
        console.error("KURO D1 public banner endpoint failed", error?.message || error);
        return json({ error: "お知らせを取得できませんでした。" }, 503);
      }
    }

    if (url.pathname === "/api/online-room" || url.pathname.startsWith("/api/online-room/")) {
      try {
        return await handleOnlineRoom(request);
      } catch (error) {
        console.error("KURO online room proxy failed", error);
        return json({
          error: error?.message || "KURO online room proxy failed"
        }, Number(error?.status) || 502);
      }
    }

    if (url.pathname === "/api/migration/level-preview") {
      try {
        return await handleMigrationLevelPreview(request, env);
      } catch (error) {
        console.error("KURO D1 level routine preview handler failed", error?.message || error);
        return json({ error: "D1 level routine preview unavailable." }, 503);
      }
    }

    if (url.pathname === "/api/migration/structure") {
      try {
        return await handleMigrationStructure(request, env);
      } catch (error) {
        console.error("KURO D1 migration structure handler failed", error?.message || error);
        return json({ error: "D1 structure audit unavailable." }, 503);
      }
    }

    if (url.pathname === "/api/migration/health") {
      try {
        return await handleMigrationHealth(request, env);
      } catch (error) {
        console.error("KURO D1 migration health handler failed", error?.message || error);
        return json({ error: "D1 migration diagnostics unavailable." }, 503);
      }
    }

    if (url.pathname === "/api/kuro-sns-notifications") {
      try { return await handleKuroSnsNotificationBridge(request, env); }
      catch (error) { console.error("KURO SNS notification bridge failed", error?.message || error); return json({ error: "通知を受信できませんでした。" }, Number(error?.status) || 502); }
    }

    if (url.pathname === "/api/kuro-economy/admin" || url.pathname === "/api/kuro-economy/store" || url.pathname === "/api/kuro-economy/notifications" || url.pathname === "/api/kuro-economy/level-activity" || url.pathname === "/api/kuro-economy/public-cosmetics" || url.pathname === "/api/kuro-economy/public-stickers") {
      try {
        return await handleKuroEconomyRequest(request, env);
      } catch (error) {
        console.error("KURO D1 economy request failed", error?.message || error);
        return json({ error: "経済処理を完了できませんでした。" }, Number(error?.status) || 502);
      }
    }

    if (url.pathname === "/api/kuro-storage-relay") {
      try {
        return await handleStorageRelay(request, env);
      } catch (error) {
        return json({
          ok: false,
          error: error?.message || "KURO Supabase Storage relay failed"
        }, Number(error?.status) || 502);
      }
    }

    if (url.pathname === "/api/cloudflare-relay") {
      try {
        return await handleRelay(request, env);
      } catch (error) {
        return json({
          ok: false,
          error: error?.message || "KURO Cloudflare relay failed"
        }, Number(error?.status) || 502);
      }
    }

    if (url.pathname === "/api/realtime" || url.pathname.startsWith("/api/realtime/")) {
      try {
        return await handleRealtime(request);
      } catch (error) {
        return json({
          ok: false,
          error: error?.message || "KURO Cloudflare Realtime relay failed"
        }, Number(error?.status) || 502);
      }
    }

    if (url.pathname.startsWith("/api/cloudflare-relay/")) {
      return json({ error: "Not found" }, 404);
    }

    if (url.pathname === "/favicon.ico") {
      return new Response(null, {
        status: 302,
        headers: {
          "Location": "/assets/brand/logo/kurolab_icon_maru_48.png?v=" + FORCE_MARU_ICON_VERSION,
          "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
          "Pragma": "no-cache"
        }
      });
    }

    // Retired legacy games are no longer served. Send old bookmarks back to the current game library.
    if (/^\/game\/(?:kaiten-sushi-typing|block-blast)(?:\/|$)/i.test(url.pathname)) {
      return new Response(null, {
        status: 302,
        headers: {
          "Location": "/games/",
          "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
          "Pragma": "no-cache"
        }
      });
    }

    const liveAssetFiles = new Map([
      ["/manifest.json", "manifest.json"],
      ["/sw.js", "sw.js"],
      ["/assets/brand/logo/kurolab_icon_48.png", "assets/brand/logo/kurolab_icon_48.png"],
      ["/assets/brand/logo/kurolab_icon_160.png", "assets/brand/logo/kurolab_icon_160.png"],
      ["/assets/brand/logo/kurolab_icon_800.png", "assets/brand/logo/kurolab_icon_800.png"],
      ["/assets/brand/logo/kurolab_icon_1254.png", "assets/brand/logo/kurolab_icon_1254.png"],
      ["/assets/brand/logo/kurolab_icon_toumei_48.png", "assets/brand/logo/kurolab_icon_toumei_48.png"],
      ["/assets/brand/logo/kurolab_icon_toumei_160.png", "assets/brand/logo/kurolab_icon_toumei_160.png"],
      ["/assets/brand/logo/kurolab_icon_toumei_800.png", "assets/brand/logo/kurolab_icon_toumei_800.png"],
      ["/assets/brand/logo/kurolab_icon_toumei_1254.png", "assets/brand/logo/kurolab_icon_toumei_1254.png"],
      ["/assets/brand/logo/kurolab_icon_maru_48.png", "assets/brand/logo/kurolab_icon_maru_48.png"],
      ["/assets/brand/logo/kurolab_icon_maru_160.png", "assets/brand/logo/kurolab_icon_maru_160.png"],
      ["/assets/brand/logo/kurolab_icon_maru_800.png", "assets/brand/logo/kurolab_icon_maru_800.png"],
      ["/assets/brand/logo/kurolab_icon_maru_1181.png", "assets/brand/logo/kurolab_icon_maru_1181.png"],
      ["/", "index.html"],
      ["/index.html", "index.html"],
      ["/search", "search/index.html"],
      ["/search/", "search/index.html"],
      ["/search/index.html", "search/index.html"],
      ["/history", "history/index.html"],
      ["/history/", "history/index.html"],
      ["/history/index.html", "history/index.html"],
      ["/notifications", "notifications/index.html"],
      ["/notifications/", "notifications/index.html"],
      ["/notifications/index.html", "notifications/index.html"],
      ["/mypage", "mypage/index.html"],
      ["/mypage/", "mypage/index.html"],
      ["/mypage/index.html", "mypage/index.html"],
      ["/achievements", "achievements/index.html"],
      ["/achievements/", "achievements/index.html"],
      ["/achievements/index.html", "achievements/index.html"],
      ["/request", "request/index.html"],
      ["/request/", "request/index.html"],
      ["/request/index.html", "request/index.html"],
      ["/settings", "settings/index.html"],
      ["/settings/", "settings/index.html"],
      ["/settings/index.html", "settings/index.html"],
      ["/tools", "tools/index.html"],
      ["/tools/", "tools/index.html"],
      ["/tools/index.html", "tools/index.html"],
      ["/about", "about/index.html"],
      ["/about/", "about/index.html"],
      ["/about/index.html", "about/index.html"],
      ["/guide", "guide/index.html"],
      ["/guide/", "guide/index.html"],
      ["/guide/index.html", "guide/index.html"],
      ["/faq", "faq/index.html"],
      ["/faq/", "faq/index.html"],
      ["/faq/index.html", "faq/index.html"],
      ["/features", "features/index.html"],
      ["/features/", "features/index.html"],
      ["/features/index.html", "features/index.html"],
      ["/guidelines", "guidelines/index.html"],
      ["/guidelines/", "guidelines/index.html"],
      ["/guidelines/index.html", "guidelines/index.html"],
      ["/developer", "developer/index.html"],
      ["/developer/", "developer/index.html"],
      ["/developer/index.html", "developer/index.html"],
      ["/privacy", "privacy/index.html"],
      ["/privacy/", "privacy/index.html"],
      ["/privacy/index.html", "privacy/index.html"],
      ["/terms", "terms/index.html"],
      ["/terms/", "terms/index.html"],
      ["/terms/index.html", "terms/index.html"],
      ["/security", "security/index.html"],
      ["/security/", "security/index.html"],
      ["/security/index.html", "security/index.html"],
      ["/contact", "contact/index.html"],
      ["/contact/", "contact/index.html"],
      ["/contact/index.html", "contact/index.html"],
      ["/pro-tools", "pro-tools/index.html"],
      ["/pro-tools/", "pro-tools/index.html"],
      ["/pro-tools/index.html", "pro-tools/index.html"],
      ["/theme-studio", "theme-studio/index.html"],
      ["/theme-studio/", "theme-studio/index.html"],
      ["/theme-studio/index.html", "theme-studio/index.html"],
      ["/admin", "admin/index.html"],
      ["/admin/", "admin/index.html"],
      ["/admin/index.html", "admin/index.html"],
      ["/portal.js", "portal.js"],
      ["/portal-enhancements.js", "portal-enhancements.js"],
      ["/theme-studio.js", "theme-studio.js"],
      ["/portal.css", "portal.css"],
      ["/site.css", "site.css"],
      ["/site-fixes.css", "site-fixes.css"],
      ["/usage-tracker.js", "usage-tracker.js"],
      ["/tools/tools.js", "tools/tools.js"],
      ["/tools/tools.css", "tools/tools.css"]
    ]);
    // Resolve public site pages and static assets from the current main branch.
    // Explicit aliases handle special routes; generic paths handle new pages/assets.
    function liveRepoCandidates(pathname, mappedPath) {
      if (mappedPath) return [mappedPath];

      let decoded;
      try {
        decoded = decodeURIComponent(pathname);
      } catch (_) {
        return [];
      }

      if (
        !decoded.startsWith("/") ||
        decoded.includes(String.fromCharCode(92)) ||
        decoded.includes(String.fromCharCode(0)) ||
        decoded.split("/").some(part => part === "." || part === "..") ||
        /^\/(?:api|functions)(?:\/|$)/i.test(decoded) ||
        decoded.split("/").some(part => part.startsWith("."))
      ) {
        return [];
      }

      const relative = decoded.replace(/^\/+/, "").replace(/\/+$/, "");
      if (!relative) return ["index.html"];

      // Do not expose Worker or deployment configuration source files.
      if (["worker.js", "online-room-worker.js", "kuro-economy-d1.js", "kuro-security-d1.js", "kuro-sns-read-d1.js", "kuro-sns-social-d1.js", "kuro-sns-posts-d1.js", "kuro-data-sync.js", "kuro-chat-d1.js", "kuro-push-d1.js", "http-error-page.js", "package.json", "wrangler.jsonc"].includes(relative)) {
        return [];
      }

      const publicExtension = /[.](?:html?|css|js|mjs|json|svg|png|jpe?g|webp|avif|gif|ico|woff2?|ttf|otf|wasm|webmanifest|txt|xml|mp3|mp4|webm)$/i;
      if (publicExtension.test(relative)) return [relative];

      // Support directory index routes and legacy path.html routes.
      return [relative + "/index.html", relative + ".html"];
    }

    const mappedLiveAssetPath = liveAssetFiles.get(url.pathname);
    const liveAssetCandidates = liveRepoCandidates(url.pathname, mappedLiveAssetPath);
    if (liveAssetCandidates.length) {
      try {
        let liveAssetResponse = null;
        let resolvedLiveAssetPath = "";
        for (const candidate of liveAssetCandidates) {
          const encodedCandidate = candidate.split("/").map(part => encodeURIComponent(part)).join("/");
          const upstreamAssetUrl = new URL(
            "https://raw.githubusercontent.com/kurogamesmaker/kuro_lab/main/" + encodedCandidate
          );
          // Forward the page's version tag so each published revision gets a fresh upstream cache key.
          const requestedAssetVersion = url.searchParams.get("v");
          if (requestedAssetVersion && /^[A-Za-z0-9._-]{1,80}$/.test(requestedAssetVersion)) {
            upstreamAssetUrl.searchParams.set("kuro_asset_v", requestedAssetVersion);
          }
          const candidateResponse = await fetch(
            upstreamAssetUrl.toString(),
            { cf: { cacheEverything: true, cacheTtl: 15 } }
          );
          if (candidateResponse.ok) {
            liveAssetResponse = candidateResponse;
            resolvedLiveAssetPath = candidate;
            break;
          }
        }

        if (liveAssetResponse) {
          const headers = new Headers(liveAssetResponse.headers);
          // The mobile shell embeds this same-origin player page. Keep DENY everywhere else.
          if (url.pathname === "/games/play" || url.pathname.startsWith("/games/play/")) headers.set("X-Frame-Options", "SAMEORIGIN");
          const extension = resolvedLiveAssetPath.slice(resolvedLiveAssetPath.lastIndexOf(".") + 1).toLowerCase();
          const contentTypes = {
            html: "text/html; charset=utf-8",
            htm: "text/html; charset=utf-8",
            css: "text/css; charset=utf-8",
            js: "application/javascript; charset=utf-8",
            mjs: "application/javascript; charset=utf-8",
            json: "application/json; charset=utf-8",
            webmanifest: "application/manifest+json; charset=utf-8",
            svg: "image/svg+xml",
            png: "image/png",
            jpg: "image/jpeg",
            jpeg: "image/jpeg",
            webp: "image/webp",
            avif: "image/avif",
            gif: "image/gif",
            ico: "image/x-icon",
            woff: "font/woff",
            woff2: "font/woff2",
            ttf: "font/ttf",
            otf: "font/otf",
            wasm: "application/wasm",
            txt: "text/plain; charset=utf-8",
            xml: "application/xml; charset=utf-8",
            mp3: "audio/mpeg",
            mp4: "video/mp4",
            webm: "video/webm"
          };
          const liveContentType = contentTypes[extension] || "application/octet-stream";
          headers.set("Content-Type", liveContentType);
          headers.set("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0");
          headers.set("Pragma", "no-cache");
          headers.delete("content-length");
          headers.delete("content-encoding");
          headers.delete("Speculation-Rules");
          headers.delete("Content-Security-Policy");
          headers.delete("Content-Security-Policy-Report-Only");

          if (liveContentType.startsWith("text/html")) {
            headers.set("Content-Security-Policy", "default-src 'self' https: data:; script-src 'self' 'unsafe-inline' https://challenges.cloudflare.com https:; worker-src 'self' blob:; child-src 'self' blob:; style-src 'self' 'unsafe-inline' https://challenges.cloudflare.com https://fonts.googleapis.com https://cdnjs.cloudflare.com; img-src 'self' data: blob: https:; media-src 'self' data: blob: https:; font-src 'self' data: https://fonts.gstatic.com https://cdnjs.cloudflare.com; connect-src 'self' https://challenges.cloudflare.com https: wss:; frame-src 'self' https://challenges.cloudflare.com https:; object-src 'none'; base-uri 'self'");
            const liveHtml = applyKuroDevelopmentCredit(
              applyMaruFavicon(await liveAssetResponse.text(), url.pathname),
              url.pathname
            );
            return new Response(liveHtml, {
              status: liveAssetResponse.status,
              statusText: liveAssetResponse.statusText,
              headers
            });
          }

          return new Response(liveAssetResponse.body, {
            status: liveAssetResponse.status,
            statusText: liveAssetResponse.statusText,
            headers
          });
        }
      } catch (error) {
        console.error("KURO live repository asset failed", url.pathname, error);
      }
    }

    const assetResponse = await env.ASSETS.fetch(request);
    const acceptsHtmlDocument =
      (request.method === "GET" || request.method === "HEAD") &&
      String(request.headers.get("Accept") || "").toLowerCase().includes("text/html") &&
      !/^\/(?:api|functions)(?:\/|$)/i.test(url.pathname);
    if (assetResponse.status === 500 && acceptsHtmlDocument) {
      console.error("[KUROLAB] static document returned HTTP 500", url.pathname);
      return createKuro500Response(request);
    }
    const assetType = assetResponse.headers.get("content-type") || "";

    // Use the same no-stale-cache policy for every static fallback resource.
    const fallbackHeaders = new Headers(assetResponse.headers);
    // The mobile shell embeds /games/play/; only that same-origin player route may be framed.
    if (url.pathname === "/games/play" || url.pathname.startsWith("/games/play/")) fallbackHeaders.set("X-Frame-Options", "SAMEORIGIN");
    fallbackHeaders.set("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0");
    fallbackHeaders.set("Pragma", "no-cache");

    if (assetType.toLowerCase().includes("text/html")) {
      const html = await assetResponse.clone().text();
      const refreshedHtml = applyKuroDevelopmentCredit(
        applyMaruFavicon(html, url.pathname),
        url.pathname
      );
      fallbackHeaders.delete("content-length");
      fallbackHeaders.delete("content-encoding");
      return new Response(refreshedHtml, {
        status: assetResponse.status,
        statusText: assetResponse.statusText,
        headers: fallbackHeaders
      });
    }

    return new Response(assetResponse.body, {
      status: assetResponse.status,
      statusText: assetResponse.statusText,
      headers: fallbackHeaders
    });
    } catch (error) {
      let failedPath = "/";
      try { failedPath = new URL(request.url).pathname; } catch (_) {}
      console.error("[KUROLAB] unhandled request failure", {
        path: failedPath,
        method: request.method,
        error: String(error?.message || error).slice(0, 200)
      });
      return createKuro500Response(request);
    }
  },

  async queue(batch, env, ctx) {
    let db = null;
    try {
      db = await getKuroMarketDb(env);
    } catch (error) {
      console.error("[KURO MARKET NEWS] image queue database connection failed", String(error?.message || error).slice(0, 180));
    }
    if (!db) {
      for (const message of batch.messages) message.retry({ delaySeconds: 30 });
      return;
    }
    for (const message of batch.messages) {
      try {
        if (message.body?.type === "enable_image_generation") {
          const activation = await enableKuroMarketNewsImageGeneration(db, env);
          console.log("[KURO MARKET NEWS] image generation enabled on active database", activation);
        }
        const result = await processMarketNewsImageQueueMessage(db, env);
        if (result?.error) {
          console.error("[KURO MARKET NEWS] image queue processing failed", result.error);
        }
        message.ack();
      } catch (error) {
        console.error("[KURO MARKET NEWS] image queue consumer failed", String(error?.message || error).slice(0, 180));
        message.retry({ delaySeconds: 30 });
      }
    }
  },

  async scheduled(controller, env, ctx) {
    ctx.waitUntil((async () => {
      try {
        // One-shot operator bootstrap. The trigger is a secret binding managed only
        // from the Cloudflare account. It prepares a schema-only empty Turso database,
        // verifies it, and activates it; it never copies or deletes legacy D1 rows.
        if (env?.KURO_MARKET_TURSO_BOOTSTRAP_ONCE === "true") {
          await withKuroMarketTursoUsageScope("SCHEDULED Turso bootstrap", env, ctx, async scopedEnv => {
            let current = await getKuroMarketMigrationStatus(scopedEnv);
            if (String(current?.status || "") !== "verified") {
              if (!["prepared", "tested"].includes(String(current?.status || ""))) {
                const prepared = await runKuroMarketTursoMigration(scopedEnv, { forceReset: false });
                if (prepared?.ok !== true || prepared?.status !== "prepared") {
                  throw new Error("KURO MARKET Turso prepare failed: " +
                    String(prepared?.reason || prepared?.error || prepared?.status || "unknown").slice(0, 160));
                }
              }
              const verified = await verifyKuroMarketTursoPrepared(scopedEnv);
              if (verified?.ok !== true || verified?.status !== "tested") {
                throw new Error("KURO MARKET Turso validation failed: " +
                  String(verified?.reason || verified?.error || verified?.status || "unknown").slice(0, 160));
              }
              const activated = await activateKuroMarketTurso(scopedEnv);
              if (activated?.ok !== true || activated?.status !== "verified") {
                throw new Error("KURO MARKET Turso activation failed: " +
                  String(activated?.reason || activated?.error || activated?.status || "unknown").slice(0, 160));
              }
              current = await getKuroMarketMigrationStatus(scopedEnv);
            }
            if (String(current?.status || "") !== "verified") {
              throw new Error("KURO MARKET Turso bootstrap did not reach verified status");
            }
            console.log("KURO MARKET one-shot Turso bootstrap completed", {
              status: current.status,
              migratedRows: Number(current.migrated_rows) || 0
            });
          });
          return;
        }

        if (env?.KURO_MARKET_RUNTIME_START_ONCE === "true") {
          const activation = await withKuroMarketTursoUsageScope("SCHEDULED runtime activation", env, ctx, scopedEnv => activateKuroMarketRuntimeOnce(scopedEnv));
          console.log("KURO MARKET runtime activation completed", activation);
          return;
        }

        const scheduledAt = Number(controller?.scheduledTime) > 0 ? Number(controller.scheduledTime) : Date.now();
        const minuteOfHour = new Date(scheduledAt).getUTCMinutes();
        const isHourlyMaintenance = controller?.cron === "* * * * *" && minuteOfHour === 0;

        // MARKET_BACKGROUND_SCHEDULER_LANES_V2: keep the BOT on every minute,
        // but run only one heavier market subsystem in each remaining minute.
        const runMarketNews = isHourlyMaintenance || minuteOfHour % 5 === 1;
        const runMarketPayroll = minuteOfHour % 5 === 2;
        const runMarketSupplyReview = minuteOfHour % 5 === 3;
        const runMarketEconomy = minuteOfHour % 15 === 10;
        const runMarketAiCompanies = minuteOfHour === 5 || minuteOfHour === 35;
        const runMarketSnapshot = minuteOfHour % 10 === 9;

        // MARKET_BOT_PRIORITY_SCHEDULER: run the market engine before maintenance and other
        // scheduled jobs so their D1/Turso calls cannot consume its invocation subrequest budget.
        let marketBots = { skipped: true, reason: "market_bot_not_started" };
        try {
          // KURO_MARKET_BOT_RUNNER uses the fetch interface, not Durable Object RPC.
          const botRunnerNamespace = env?.KURO_MARKET_BOT_RUNNER;
          if (botRunnerNamespace && typeof botRunnerNamespace.getByName === "function") {
            const runner = botRunnerNamespace.getByName("market-bots");
            const runnerResponse = await runner.fetch("https://kuro-market-bot-runner.internal/start", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ scheduledTime: scheduledAt })
            });
            if (!runnerResponse.ok) {
              throw new Error("Market BOT runner start failed: HTTP " + runnerResponse.status);
            }
            marketBots = await runnerResponse.json();
          } else {
            // Keep older preview environments operational until the new DO binding is deployed.
            marketBots = await withKuroMarketTursoUsageScope("SCHEDULED market bots fallback", env, ctx, scopedEnv => handleKuroMarketScheduledBots(scopedEnv, { scheduledTime: scheduledAt }));
          }
        } catch (marketBotError) {
          marketBots = {
            skipped: true,
            reason: "market_bot_tick_failed",
            error: String(marketBotError?.message || marketBotError).slice(0, 180)
          };
          console.error("[KURO MARKET BOT] scheduled invocation failed", marketBots.error);
        }

        try {
          await withKuroMarketTursoUsageScope("SCHEDULED status monitor", env, ctx, scopedEnv => runKuroStatusMonitor(scopedEnv, scheduledAt));
        } catch (statusMonitorError) {
          console.error("[KUROLAB STATUS] scheduled monitor failed", String(statusMonitorError?.message || statusMonitorError).slice(0, 180));
        }

        let maintenance = { skipped: !isHourlyMaintenance };
        let marketNews = { skipped: !runMarketNews };

        // KURO MARKET reset/cutover is manual and admin-authorized only.
        // No background migration may copy or erase business rows.

        // Keep expiry/retention sweeps out of the per-minute AI scheduler.
        // Hourly maintenance preserves cleanup while avoiding repeated full-table scans.
        if (isHourlyMaintenance) {
          try {
            const indexes = await ensureKuroD1UsageIndexes(env);
            const telemetryRetention = await cleanupExpiredAdminTelemetry(env);
            let tradeArchive = { skipped: true };
            try {
              // KURO_MARKET_TRADE_ARCHIVE_V1: archive aged individual ledgers while preserving daily totals.
              tradeArchive = await withKuroMarketTursoUsageScope("SCHEDULED trade archive", env, ctx, scopedEnv => runKuroMarketTradeArchiveMaintenance(scopedEnv));
            } catch (archiveError) {
              tradeArchive = { error: String(archiveError?.message || archiveError).slice(0, 180) };
              console.error("[KURO MARKET TRADE ARCHIVE] hourly maintenance failed", tradeArchive.error);
            }
            maintenance = { indexes, telemetryRetention, tradeArchive };
          } catch (maintenanceError) {
            maintenance = { error: String(maintenanceError?.message || maintenanceError).slice(0, 180) };
            console.error("KURO D1 hourly maintenance failed", maintenanceError?.message || maintenanceError);
          }
        }

        const marketAiCompanies = runMarketAiCompanies
          ? await withKuroMarketTursoUsageScope("SCHEDULED market AI companies", env, ctx, scopedEnv => handleKuroMarketScheduledAiCompanies(scopedEnv))
          : { skipped: true, reason: "not_this_scheduler_lane" };
        const marketPayroll = runMarketPayroll
          ? await withKuroMarketTursoUsageScope("SCHEDULED market payroll", env, ctx, scopedEnv => handleKuroMarketScheduledPayroll(scopedEnv, scheduledAt))
          : { skipped: true, reason: "not_this_scheduler_lane" };
        const marketSupplyReview = runMarketSupplyReview
          ? await withKuroMarketTursoUsageScope("SCHEDULED market supply review", env, ctx, scopedEnv => handleKuroMarketSupplyReviewQueue(scopedEnv))
          : { skipped: true, reason: "not_this_scheduler_lane" };
        const marketEconomy = runMarketEconomy
          ? await withKuroMarketTursoUsageScope("SCHEDULED market economy", env, ctx, scopedEnv => handleKuroMarketScheduledEconomy(scopedEnv))
          : { skipped: true, reason: "not_this_scheduler_lane" };

        if (runMarketNews) {
          try {
            marketNews = await withKuroMarketTursoUsageScope("SCHEDULED market news", env, ctx, scopedEnv => handleKuroMarketScheduledNews(scopedEnv, { periodic: isHourlyMaintenance }));
          } catch (newsError) {
            marketNews = { skipped: true, reason: "news_scheduler_error" };
            console.error("KURO MARKET scheduled news failed", String(newsError?.message || newsError).slice(0, 180));
          }
        }

        if (runMarketSnapshot) {
          try {
            const published = await withKuroMarketTursoUsageScope("SCHEDULED public snapshot", env, ctx, scopedEnv => publishKuroMarketPublicSnapshot(scopedEnv));
            if (published?.published) {
              console.log("KURO MARKET public Turso snapshot refreshed", published.version);
              await publishKuroMarketRealtime(env);
            }
          } catch (publishError) {
            console.error("KURO MARKET scheduled Turso snapshot refresh failed", String(publishError?.message || publishError).slice(0, 180));
          }
        }

        // Scheduled systems can update company values, prices, orders or FX.
        // Publish one event after the scheduled lane completes, never on a timer.
        const scheduledMarketResults = [
          runMarketAiCompanies ? marketAiCompanies : null,
          runMarketPayroll ? marketPayroll : null,
          runMarketSupplyReview ? marketSupplyReview : null,
          runMarketEconomy ? marketEconomy : null
        ];
        const scheduledMarketChanged = scheduledMarketResults.some(result =>
          result && result.skipped !== true && result.ok !== false
        );
        if (scheduledMarketChanged || Number(marketBots?.executed) > 0) {
          try {
            await publishKuroMarketRealtime(env);
          } catch (realtimeError) {
            console.error("KURO MARKET scheduled realtime dispatch failed", String(realtimeError?.message || realtimeError).slice(0, 180));
          }
        }

        // Emergency AI shutdown: do not load AI runtime settings, inspect bot queues,
        // reconcile permanent pools, create bot matches, or advance AI-only rooms.
        // Normal authenticated human-vs-human game requests are unaffected.
        const aiAutonomous = {
          created: 0,
          advanced: 0,
          skipped: true,
          reason: "ai_autonomous_hard_kill_switch"
        };
        console.log("KURO D1 scheduled tasks completed", {
          scheduledTime: controller?.scheduledTime || null,
          cron: controller?.cron || null,
          maintenance,
          marketNews,
          marketBots,
          marketAiCompanies,
          marketSupplyReview,
          marketPayroll,
          marketEconomy,
          aiAutonomous,
          aiLab: { skipped: true, reason: "hard_kill_switch" }
        });
      } catch (error) {
        console.error("KURO D1 scheduled tasks failed", error?.message || error);
        throw error;
      }
    })());
  }
};