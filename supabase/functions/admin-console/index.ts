import { createClient } from "npm:@supabase/supabase-js@2";

const ALLOWED_ORIGINS = new Set([
  "https://kurolab.cc.cd",
  "https://admin.kurolab.cc.cd"
]);

const ADMIN_ROLE_LEVEL: Record<string, number> = { support: 1, moderator: 2, admin: 3, owner: 4 };
const SUPPORT_ACTIONS = new Set(["check_admin_access", "list_suspension_appeals", "reply_suspension_appeal", "set_suspension_appeal_status"]);
const MODERATOR_ACTIONS = new Set([
  "list_users", "list_user_reports", "update_user_report",
  "set_ban", "set_account_suspension", "revoke_account_suspension",
  "list_suspension_appeals", "reply_suspension_appeal", "set_suspension_appeal_status",
  "get_user_economy_detail",
  "get_realtime_monitor", "get_admin_overview", "get_usage_analytics", "get_user_error_log", "list_audit",
  "list_ip_bans", "create_ip_ban", "revoke_ip_ban"
]);
function minimumRoleForAction(action: string) {
  if (SUPPORT_ACTIONS.has(action)) return "support";
  if (MODERATOR_ACTIONS.has(action)) return "moderator";
  return "admin";
}

function corsHeaders(origin: string | null) {
  const headers: Record<string, string> = {
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin"
  };
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return headers;
}

function reply(body: unknown, status = 200, origin: string | null = null) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(origin), "Content-Type": "application/json", "Cache-Control": "no-store" }
  });
}
 
// Expensive read-only admin statistics are cached and coalesced per warm Edge
// Function isolate. Authentication and role checks still run before this cache.
const adminReadCache = new Map<string, { expiresAt: number; value: unknown }>();
const adminReadInFlight = new Map<string, Promise<unknown>>();
async function withAdminReadCache<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
  const cached = adminReadCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.value as T;
  if (cached) adminReadCache.delete(key);
  const inFlight = adminReadInFlight.get(key);
  if (inFlight) return await inFlight as T;
  const pending = (async () => {
    const value = await load();
    adminReadCache.set(key, { expiresAt: Date.now() + ttlMs, value });
    if (adminReadCache.size > 48) {
      const oldestKey = adminReadCache.keys().next().value;
      if (oldestKey) adminReadCache.delete(oldestKey);
    }
    return value;
  })();
  adminReadInFlight.set(key, pending);
  try {
    return await pending;
  } finally {
    adminReadInFlight.delete(key);
  }
}



function safeError(error: unknown) {
  return String((error as { message?: string })?.message || error || "Unknown error").slice(0, 240);
}

async function kuroRemoveOwnedStorageObjects(admin: any, userId: string) {
  const { data, error } = await admin.rpc("kuro_list_storage_objects_for_owner", {
    p_user_id: userId
  });
  if (error) throw new Error("Storage ownership lookup failed: " + String((error as { message?: string })?.message || error));

  const byBucket = new Map<string, string[]>();
  for (const row of Array.isArray(data) ? data : []) {
    const bucket = typeof row?.bucket_id === "string" ? row.bucket_id : "";
    const objectName = typeof row?.object_name === "string" ? row.object_name : "";
    if (!bucket || !objectName) continue;
    if (!byBucket.has(bucket)) byBucket.set(bucket, []);
    byBucket.get(bucket)!.push(objectName);
  }

  for (const [bucket, objectNames] of byBucket) {
    for (let offset = 0; offset < objectNames.length; offset += 100) {
      const batch = objectNames.slice(offset, offset + 100);
      const { error: removeError } = await admin.storage.from(bucket).remove(batch);
      if (removeError) {
        throw new Error("Storage cleanup failed: " + bucket + ": " + String((removeError as { message?: string })?.message || removeError));
      }
    }
  }
  return { buckets: byBucket.size, objects: Array.from(byBucket.values()).reduce((n, items) => n + items.length, 0) };
}

async function kuroSecretHmacHex(secret: string, message: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function callD1Economy(req: Request, payload: Record<string, unknown>) {
  const authorization = req.headers.get("Authorization") || "";
  if (!authorization.startsWith("Bearer ")) throw new Error("ログイン状態を確認できません。");
  let upstream: Response;
  try {
    upstream = await fetch("https://kurolab.cc.cd/api/kuro-economy/admin", {
      method: "POST",
      headers: {
        "Authorization": authorization,
        "Content-Type": "application/json",
        "Accept": "application/json",
        "Origin": req.headers.get("Origin") || "https://admin.kurolab.cc.cd",
        ...(req.headers.get("User-Agent") ? { "User-Agent": req.headers.get("User-Agent")! } : {}),
        ...(req.headers.get("Sec-CH-UA-Platform") ? { "Sec-CH-UA-Platform": req.headers.get("Sec-CH-UA-Platform")! } : {}),
        ...(req.headers.get("Accept-Language") ? { "Accept-Language": req.headers.get("Accept-Language")! } : {}),
        // Do not forward Cloudflare-generated client IP headers across a Worker-to-Worker hop.
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(12000)
    });
  } catch (_) {
    throw new Error("Cloudflareの経済処理に接続できません。少し時間をおいて再度お試しください。");
  }
  const responseText = await upstream.text().catch(() => "");
  let result: Record<string, unknown> = {};
  try {
    result = responseText ? JSON.parse(responseText) : {};
  } catch (_) {
    // Preserve a short diagnostic for edge-generated HTML/challenge responses.
  }
  if (!upstream.ok) {
    console.error("admin-console Cloudflare economy upstream rejected", {
      status: upstream.status,
      cfRay: upstream.headers.get("cf-ray") || null,
      cfMitigated: upstream.headers.get("cf-mitigated") || null,
      contentType: upstream.headers.get("content-type") || null,
      error: typeof result?.error === "string" ? result.error.slice(0, 160) : null,
      responsePreview: typeof result?.error === "string"
        ? undefined
        : responseText.slice(0, 240).replace(/[\\r\\n\\t]+/g, " ")
    });
    throw new Error(
      (typeof result?.error === "string" && result.error) ||
      (typeof result?.message === "string" && result.message) ||
      "Cloudflareの経済処理に失敗しました。"
    );
  }
  if (!responseText) return {};
  try {
    return JSON.parse(responseText);
  } catch (_) {
    throw new Error("Cloudflareの経済処理からJSON以外の応答が返されました。");
  }
}

async function callD1AdminActivity(req: Request, payload: Record<string, unknown>) {
  const authorization = req.headers.get("Authorization") || "";
  if (!authorization.startsWith("Bearer ")) throw new Error("ログイン状態を確認できません。");
  let upstream: Response;
  try {
    upstream = await fetch("https://kurolab.cc.cd/api/kuro-d1/admin-activity", {
      method: "POST",
      headers: {
        "Authorization": authorization,
        "Content-Type": "application/json",
        "Accept": "application/json",
        "Origin": req.headers.get("Origin") || "https://kurolab.cc.cd"
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10000)
    });
  } catch (_) {
    throw new Error("Cloudflareのユーザー活動データに接続できません。");
  }
  const result = await upstream.json().catch(() => ({}));
  if (!upstream.ok) throw new Error(result?.error || "Cloudflareのユーザー活動データを取得できませんでした。");
  return result;
}

async function callD1AdminContent(req: Request, payload: Record<string, unknown>) {
  const authorization = req.headers.get("Authorization") || "";
  if (!authorization.startsWith("Bearer ")) throw new Error("ログイン状態を確認できません。");
  let upstream: Response;
  try {
    const headers = new Headers({
      "Authorization": authorization,
      "Content-Type": "application/json",
      "Accept": "application/json",
      "Origin": req.headers.get("Origin") || "https://admin.kurolab.cc.cd"
    });
    for (const name of ["User-Agent", "Sec-CH-UA-Platform", "Accept-Language"]) {
      const value = req.headers.get(name);
      if (value) headers.set(name, value);
    }
    upstream = await fetch("https://kurolab.cc.cd/api/kuro-d1/admin-content", {
      method: "POST", headers, body: JSON.stringify(payload), signal: AbortSignal.timeout(10000)
    });
  } catch (_) {
    throw new Error("Cloudflareの管理コンテンツAPIに接続できません。");
  }
  const result = await upstream.json().catch(() => ({}));
  if (!upstream.ok) throw new Error(result?.error || "Cloudflareの管理コンテンツ処理に失敗しました。");
  return result;
}

async function writeSupabaseAdminAudit(admin: any, actorUserId: string, action: string, targetUserId: string | null = null, metadata: Record<string, unknown> = {}) {
  const { error } = await admin.from("admin_audit_logs").insert({
    actor_user_id: actorUserId,
    action,
    target_user_id: targetUserId,
    metadata,
    created_at: new Date().toISOString()
  });
  if (error) console.warn("[admin-console] Supabase audit log insert failed", error.message);
}

async function writeD1AdminAudit(req: Request, payload: Record<string, unknown>) {
  try {
    const result = await callD1AdminActivity(req, {
      action: "audit",
      auditAction: payload.action,
      targetUserId: payload.target_user_id ?? null,
      metadata: payload.metadata ?? {}
    });
    return { error: result?.ok === true ? null : new Error("Cloudflare D1監査ログを保存できませんでした。") };
  } catch (error) {
    return { error };
  }
}

function kuroSecretDate(value: unknown): string | null | undefined {
  if (value === null || value === undefined || value === "") return null;
  const parsed = new Date(String(value));
  return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("Origin");
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders(origin) });
  if (req.method !== "POST") return reply({ error: "Method not allowed" }, 405, origin);
  if (origin && !ALLOWED_ORIGINS.has(origin)) return reply({ error: "Origin not allowed" }, 403, origin);

  const authHeader = req.headers.get("Authorization");
  if (!authHeader?.startsWith("Bearer ")) return reply({ error: "Missing authorization" }, 401, origin);

  const url = Deno.env.get("SUPABASE_URL");
  const anon = Deno.env.get("SUPABASE_ANON_KEY");
  const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !anon || !service) return reply({ error: "Server auth configuration is missing" }, 503, origin);

  try {
    const callerClient = createClient(url, anon, {
      auth: { autoRefreshToken: false, persistSession: false }
    });
    // Verify the supplied access token against the project's JWKS.
    // This avoids an Auth-server round trip for every admin-console action.
    const accessToken = authHeader.slice(7).trim();
    const { data: claimsData, error: claimsError } = await callerClient.auth.getClaims(accessToken);
    const callerId = claimsData?.claims?.sub;
    if (claimsError || typeof callerId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(callerId)) {
      return reply({ error: "Unauthorized" }, 401, origin);
    }
    const caller = { id: callerId };

    const admin = createClient(url, service, {
      auth: { autoRefreshToken: false, persistSession: false }
    });
    // Authorization is checked against Supabase's canonical admin_users table.
    // Cloudflare D1 only receives a read projection through the sync worker.
    const { data: callerRole, error: callerRoleError } = await admin.from("admin_users")
      .select("user_id,role").eq("user_id", callerId).maybeSingle();
    if (callerRoleError) throw callerRoleError;
    if (!callerRole) return reply({ error: "このアカウントには管理者権限がありません。" }, 403, origin);

    const body = await req.json().catch(() => ({}));
    const action = typeof body?.action === "string" ? body.action : "";
    const requiredRole = minimumRoleForAction(action);
    if ((ADMIN_ROLE_LEVEL[callerRole.role] || 0) < ADMIN_ROLE_LEVEL[requiredRole]) {
      return reply({ error: "この操作に必要な管理階級がありません。", required_role: requiredRole, current_role: callerRole.role }, 403, origin);
    }
    if (action === "check_admin_access") {
      return reply({ isAdmin: true, userId: callerId, role: callerRole.role, source: "supabase" }, 200, origin);
    }

    const d1AdminContentActions = new Set([
      "list_game_banners", "save_game_banner", "delete_game_banner",
      "list_announcements", "save_announcement", "unpublish_announcement"
    ]);
    if (d1AdminContentActions.has(action)) {
      const result = await callD1AdminContent(req, body);
      return reply(result, 200, origin);
    }
    const retiredPlanActions = new Set(["list_pro_management","review_pro_application","create_pro_invitation","update_pro_invitation","update_pro_membership","set_pro_user_control","set_user_plan"]);
    if (retiredPlanActions.has(action)) {
      return reply({ error: "KURO Labのプラン区分は終了しました。すべての利用者が共通機能を利用できます。" }, 410, origin);
    }


    const d1StoreAdminActions = new Set(["get_store_items", "save_store_item", "deactivate_store_item"]);
    if (d1StoreAdminActions.has(action)) {
      const result = await callD1Economy(req, body);
      if (action === "save_store_item" || action === "deactivate_store_item") {
        const item = result?.item || {};
        const { error: auditError } = await writeD1AdminAudit(req, {
          actor_user_id: caller.id,
          action: action === "save_store_item" ? "kuro_store.item_admin_save" : "kuro_store.item_admin_deactivate",
          metadata: item
        });
        if (auditError) throw auditError;
      }
      return reply(result, 200, origin);
    }

    const d1EconomyActions = new Set([
      "get_level_system", "save_level_settings", "save_level_game_reward",
      "save_level_thresholds", "save_level_coin_rewards", "adjust_level_xp",
      "get_coin_economy", "get_coin_user_detail", "get_user_economy_detail", "update_coin_reward", "adjust_coin_balance"
    ]);
    if (d1EconomyActions.has(action)) {
      if (action === "get_coin_user_detail" || action === "get_user_economy_detail") {
        const userId = typeof body.userId === "string" ? body.userId.trim() : "";
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userId)) {
          return reply({ error: "ユーザーIDが正しくありません。" }, 400, origin);
        }
        const { data: userData, error: userError } = await admin.auth.admin.getUserById(userId);
        if (userError || !userData?.user) return reply({ error: "対象のKUROアカウントが見つかりません。" }, 404, origin);
        const [economy, profileResult] = await Promise.all([
          callD1Economy(req, body),
          admin.from("profiles").select("id,username,display_name,kuro_id,avatar_url").eq("id", userId).maybeSingle()
        ]);
        if (profileResult.error) throw profileResult.error;
        const profile = profileResult.data || {};
        const user = {
          id: userData.user.id, email: userData.user.email || "",
          username: profile.username || "", display_name: profile.display_name || "",
          kuro_id: profile.kuro_id || "", avatar_url: profile.avatar_url || null,
          created_at: userData.user.created_at || null,
          last_sign_in_at: userData.user.last_sign_in_at || null
        };
        if (action === "get_coin_user_detail") {
          return reply({
            user,
            balance: economy.balance,
            balanceUpdatedAt: economy.balanceUpdatedAt,
            ledger: economy.ledger || []
          }, 200, origin);
        }
        return reply({ ...economy, user }, 200, origin);
      }

      const result = await callD1Economy(req, body);
      const auditActions: Record<string, string> = {
        save_level_settings: "kurogames_level.settings",
        save_level_game_reward: "kurogames_level.game_reward",
        save_level_thresholds: "kurogames_level.thresholds",
        save_level_coin_rewards: "kurogames_level.coin_rewards",
        adjust_level_xp: "kurogames_level.manual_adjustment",
        update_coin_reward: "kurogames_coin.reward",
        adjust_coin_balance: "kurogames_coin.manual_adjustment"
      };
      const auditAction = auditActions[action];
      if (auditAction) {
        const targetUserId = action === "adjust_level_xp" || action === "adjust_coin_balance"
          ? String(body.userId || "") : null;
        const metadata = action === "adjust_level_xp" || action === "adjust_coin_balance"
          ? { amount: body.amount, reason: body.reason, result: result.result }
          : { request: body, result };
        const { error: auditError } = await writeD1AdminAudit(req, {
          actor_user_id: caller.id,
          ...(targetUserId ? { target_user_id: targetUserId } : {}),
          action: auditAction,
          metadata
        });
        if (auditError) console.error("D1 economy audit log insert failed after committed operation", auditError.message);
      }
      return reply(result, 200, origin);
    }

    if (action === "search_coin_users") {
      const query = typeof body.query === "string" ? body.query.trim().slice(0, 80) : "";
      if (!query) return reply({ users: [] }, 200, origin);

      const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
      if (uuidPattern.test(query)) {
        const { data: userData, error: userError } = await admin.auth.admin.getUserById(query);
        if (userError || !userData?.user) return reply({ users: [] }, 200, origin);
        const { data: profile, error: profileError } = await admin.from("profiles")
          .select("id,username,display_name,kuro_id,avatar_url").eq("id", query).maybeSingle();
        if (profileError) throw profileError;
        const user = userData.user;
        return reply({ users: [{
          id: user.id, email: user.email || "", username: profile?.username || "",
          display_name: profile?.display_name || "", kuro_id: profile?.kuro_id || "", avatar_url: profile?.avatar_url || null
        }] }, 200, origin);
      }

      const safeQuery = query.replace(/[\\%_,()"]/g, " ").replace(/\s+/g, " ").trim();
      if (!safeQuery) return reply({ users: [] }, 200, origin);
      const pattern = `%${safeQuery}%`;
      const [usernameResult, displayNameResult, kuroIdResult, authUsersResult] = await Promise.all([
        admin.from("profiles").select("id,username,display_name,kuro_id,avatar_url").ilike("username", pattern).limit(20),
        admin.from("profiles").select("id,username,display_name,kuro_id,avatar_url").ilike("display_name", pattern).limit(20),
        admin.from("profiles").select("id,username,display_name,kuro_id,avatar_url").ilike("kuro_id", pattern).limit(20),
        admin.auth.admin.listUsers({ page: 1, perPage: 1000 })
      ]);
      for (const result of [usernameResult, displayNameResult, kuroIdResult]) {
        if (result.error) throw result.error;
      }
      if (authUsersResult.error) throw authUsersResult.error;
      const uniqueProfiles = new Map<string, any>();
      for (const profile of [
        ...(usernameResult.data || []), ...(displayNameResult.data || []), ...(kuroIdResult.data || [])
      ]) uniqueProfiles.set(profile.id, profile);
      const emailMatches = (authUsersResult.data?.users || []).filter((user) =>
        String(user.email || "").toLowerCase().includes(safeQuery.toLowerCase())
      );
      for (const user of emailMatches) {
        if (uniqueProfiles.has(user.id)) continue;
        const { data: profile, error: profileError } = await admin.from("profiles")
          .select("id,username,display_name,kuro_id,avatar_url").eq("id", user.id).maybeSingle();
        if (profileError) throw profileError;
        uniqueProfiles.set(user.id, {
          id: user.id, username: profile?.username || "",
          display_name: profile?.display_name || "", kuro_id: profile?.kuro_id || "", avatar_url: profile?.avatar_url || null
        });
      }
      return reply({ users: Array.from(uniqueProfiles.values()).slice(0, 20).map((profile) => ({
        id: profile.id, email: emailMatches.find(user => user.id === profile.id)?.email || "",
        username: profile.username || "", display_name: profile.display_name || "",
        kuro_id: profile.kuro_id || "", avatar_url: profile.avatar_url || null
      })) }, 200, origin);
    }

    if (action === "get_realtime_monitor") {
      const cachedResult = await withAdminReadCache("admin:realtime:v1", 60000, async () => {
      const now = new Date();
      const since15 = new Date(now.getTime() - 15 * 60000).toISOString();
      const since5 = new Date(now.getTime() - 5 * 60000).toISOString();
      const since1 = new Date(now.getTime() - 60000).toISOString();
      const usageData = await callD1AdminActivity(req, { action: "usage-events", since: since15, limit: 5000 });
      const rows = Array.isArray(usageData.events) ? usageData.events : [];
      const active = rows.filter((e) => e.created_at >= since5);
      const activeUsers = new Set(active.map((e) => e.user_id).filter(Boolean));
      const activeVisitors = new Set(active.map((e) => e.visitor_id || e.user_id).filter(Boolean));
      const activeGuests = new Set(active.filter((e) => !e.user_id).map((e) => e.visitor_id).filter(Boolean));
      const activeSessions = new Set(active.map((e) => e.session_id).filter(Boolean));
      const minutes = Array.from({ length: 15 }, (_, i) => {
        const start = new Date(now.getTime() - (14 - i) * 60000);
        const end = new Date(start.getTime() + 60000);
        return { label: start.toLocaleTimeString("ja-JP", { timeZone: "Asia/Tokyo", hour: "2-digit", minute: "2-digit" }),
          events: rows.filter((e) => { const t = new Date(e.created_at).getTime(); return t >= start.getTime() && t < end.getTime(); }).length };
      });
      const serviceMap = new Map<string, { service_key: string; requests: number; errors: number; last_seen: string | null }>();
      for (const e of rows) {
        if (!e.service_key || (e.event_name !== "api_success" && e.event_name !== "api_error")) continue;
        if (!serviceMap.has(e.service_key)) serviceMap.set(e.service_key, { service_key: e.service_key, requests: 0, errors: 0, last_seen: e.created_at });
        const item = serviceMap.get(e.service_key)!;
        item.requests++;
        if (e.event_name === "api_error") item.errors++;
        if (!item.last_seen || e.created_at > item.last_seen) item.last_seen = e.created_at;
      }
      const services = Array.from(serviceMap.values()).map((x) => ({ ...x,
        error_rate: x.requests ? Math.round(x.errors / x.requests * 1000) / 10 : 0
      })).sort((a, b) => b.errors - a.errors || a.service_key.localeCompare(b.service_key));
      return {
        generated_at: now.toISOString(), active_users_5m: activeUsers.size,
        active_visitors_5m: activeVisitors.size, active_guests_5m: activeGuests.size,
        active_sessions_5m: activeSessions.size,
        events_1m: rows.filter((e) => e.created_at >= since1).length,
        errors_5m: active.filter((e) => e.event_name === "api_error" || e.event_name === "client_error").length,
        minutes, services,
        recent_events: rows.slice(0, 35).map((e) => ({ event_name: e.event_name, service_key: e.service_key, status_code: e.status_code, error_code: e.error_code, created_at: e.created_at }))
      };

      });
      return reply(cachedResult, 200, origin);
    }

    if (action === "get_admin_overview") {
      const cachedResult = await withAdminReadCache("admin:overview:v1", 300000, async () => {
      const now = new Date();
      const since30 = new Date(now.getTime() - 30 * 86400000).toISOString();
      const since7 = new Date(now.getTime() - 7 * 86400000).toISOString();
      const since24 = new Date(now.getTime() - 24 * 3600000).toISOString();
      const todayKey = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
      const [profileCount, usageData] = await Promise.all([
        admin.from("profiles").select("id", { count: "exact", head: true }),
        callD1AdminActivity(req, { action: "usage-summary", since30, since7, since24, todayKey })
      ]);
      if (profileCount.error) throw profileCount.error;
      const summary = usageData?.summary || {};
      const totals = summary.totals || {};
      const dayMap = new Map((Array.isArray(summary.daily) ? summary.daily : []).map((row: any) => [row.date, row]));
      const daily = [];
      const dayFormatter = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit" });
      for (let i = 29; i >= 0; i--) {
        const key = dayFormatter.format(new Date(now.getTime() - i * 86400000));
        const row: any = dayMap.get(key) || {};
        daily.push({
          date: key,
          active_users: Number(row.active_users || 0),
          active_visitors: Number(row.active_visitors || 0),
          guest_users: Number(row.guest_users || 0),
          posts: 0, replies: 0, chat: 0, public_chat: 0, dm: 0, group_chat: 0
        });
      }
      return {
        generated_at: now.toISOString(),
        profile_count: Number(profileCount.count || 0), post_count: 0,
        sns_metrics_available: false, chat_metrics_available: false,
        dau: Number(totals.dau_users || 0),
        mau: Number(totals.mau_users || 0),
        dau_visitors: Number(totals.dau_visitors || 0),
        mau_visitors: Number(totals.mau_visitors || 0),
        dau_guests: Number(totals.dau_guests || 0),
        mau_guests: Number(totals.mau_guests || 0),
        page_views_30d: Number(totals.page_views_30d || 0),
        api_errors_24h: Number(totals.api_errors_24h || 0),
        daily,
        widgets: Array.isArray(summary.widgets) ? summary.widgets : [],
        apis: Array.isArray(summary.apis) ? summary.apis : [],
        truncated: false,
        source: "cloudflare-d1-aggregated"
      };

      });
      return reply(cachedResult, 200, origin);
    }

    if (action === "get_usage_analytics") {
      const cachedResult = await withAdminReadCache("admin:usage-analytics:v1", 300000, async () => {
      const now = new Date();
      const since30 = new Date(now.getTime() - 30 * 86400000).toISOString();
      const since7 = new Date(now.getTime() - 7 * 86400000).toISOString();
      const since24 = new Date(now.getTime() - 24 * 3600000).toISOString();
      const todayKey = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
      const usageData = await callD1AdminActivity(req, { action: "usage-summary", since30, since7, since24, todayKey });
      const summary = usageData?.summary || {};
      const totals = summary.totals || {};
      const firstTrackedPage = summary.first_event || null;
      const trackingStartedAt = firstTrackedPage?.created_at
        ? new Date(firstTrackedPage.created_at).toISOString()
        : now.toISOString();

      const users: Array<{ id: string; created_at: string }> = [];
      let userListTruncated = false;
      for (let page = 1; page <= 20; page++) {
        const { data: userData, error: userError } = await admin.auth.admin.listUsers({ page, perPage: 500 });
        if (userError) throw userError;
        const pageUsers = (userData.users || []).filter((user) => !user.is_anonymous);
        pageUsers.forEach((user) => users.push({ id: user.id, created_at: user.created_at }));
        if ((userData.users || []).length < 500) break;
        if (page === 20) userListTruncated = true;
      }

      const retentionData = await callD1AdminActivity(req, {
        action: "usage-retention",
        users,
        now: now.toISOString(),
        trackingStartedAt
      });
      const retention = retentionData?.retention || {
        day1: { eligible: 0, retained: 0, rate: null },
        day7: { eligible: 0, retained: 0, rate: null },
        day30: { eligible: 0, retained: 0, rate: null },
        tracking_started_at: trackingStartedAt
      };

      const daily = Array.isArray(summary.daily) ? summary.daily : [];
      const dauVisitors = Number(totals.dau_visitors || 0);
      const mauVisitors = Number(totals.mau_visitors || 0);
      return {
        generated_at: now.toISOString(),
        tracking_started_at: firstTrackedPage?.created_at || null,
        dau: Number(totals.dau_users || 0),
        mau: Number(totals.mau_users || 0),
        dau_logged_in: Number(totals.dau_users || 0),
        mau_logged_in: Number(totals.mau_users || 0),
        dau_visitors: dauVisitors,
        mau_visitors: mauVisitors,
        dau_guests: Number(totals.dau_guests || 0),
        mau_guests: Number(totals.mau_guests || 0),
        dau_mau_rate: mauVisitors ? Math.round(dauVisitors / mauVisitors * 1000) / 10 : 0,
        page_views_30d: Number(totals.page_views_30d || 0),
        page_views_logged_in_30d: Number(totals.page_views_logged_in_30d || 0),
        page_views_guest_30d: Number(totals.page_views_guest_30d || 0),
        sessions_30d: Number(totals.sessions_30d || 0),
        sessions_logged_in_30d: Number(totals.sessions_logged_in_30d || 0),
        sessions_guest_30d: Number(totals.sessions_guest_30d || 0),
        events_30d: Number(totals.events_30d || 0),
        api_errors_24h: Number(totals.api_errors_24h || 0),
        client_errors_24h: Number(totals.client_errors_24h || 0),
        client_errors_7d: Number(totals.client_errors_7d || 0),
        daily,
        widgets: Array.isArray(summary.widgets) ? summary.widgets : [],
        apis: Array.isArray(summary.apis) ? summary.apis : [],
        retention,
        truncated: false,
        user_list_truncated: userListTruncated,
        source: "cloudflare-d1-aggregated"
      };

      });
      return reply(cachedResult, 200, origin);
    }

    if (action === "get_user_error_log") {
      const targetUserId = typeof body.userId === "string" ? body.userId : "";
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(targetUserId)) {
        return reply({ error: "Invalid user ID" }, 400, origin);
      }
      const result = await callD1AdminActivity(req, { action: "user-errors", userId: targetUserId });
      return reply({ logs: Array.isArray(result.logs) ? result.logs : [], source: "cloudflare-d1" }, 200, origin);
    }

    if (action === "list_audit") {
      const limit = Math.max(1, Math.min(300, Number(body.limit) || 100));
      const result = await callD1AdminActivity(req, { action: "audit-list", limit });
      return reply({ logs: Array.isArray(result.logs) ? result.logs : [], source: "cloudflare-d1" }, 200, origin);
    }

    if (action === "list_admin_messages") {
      const limit = Math.max(1, Math.min(300, Number(body.limit) || 100));
      const serviceScope = typeof body.serviceScope === "string" ? body.serviceScope : "";
      const result = await callD1AdminActivity(req, { action: "admin-list-messages", limit, serviceScope });
      return reply({ messages: Array.isArray(result.messages) ? result.messages : [], source: "cloudflare-d1" }, 200, origin);
    }

    if (action === "send_admin_message") {
      const title = typeof body.title === "string" ? body.title.trim() : "";
      const content = typeof body.content === "string" ? body.content.trim() : "";
      const href = typeof body.href === "string" ? body.href.trim() : "";
      const audience = body.audience === "user" ? "user" : "all";
      const serviceScope = ["all","lab","sns","both","games"].includes(body.serviceScope) ? body.serviceScope : "all";
      const targetUserId = typeof body.userId === "string" ? body.userId : "";
      if (!title || title.length > 120) return reply({ error: "Title must be 1-120 characters" }, 400, origin);
      if (!content || content.length > 8000) return reply({ error: "Body must be 1-8000 characters" }, 400, origin);
      if (href) {
        try {
          const parsedUrl = new URL(href);
          if (parsedUrl.protocol !== "https:") return reply({ error: "Message links must use HTTPS" }, 400, origin);
        } catch {
          return reply({ error: "Invalid message URL" }, 400, origin);
        }
      }
      let recipientId: string | null = null;
      if (audience === "user") {
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(targetUserId)) {
          return reply({ error: "A valid target user is required" }, 400, origin);
        }
        const { data: target, error: targetError } = await admin.auth.admin.getUserById(targetUserId);
        if (targetError || !target?.user || target.user.is_anonymous) return reply({ error: "User not found" }, 404, origin);
        recipientId = targetUserId;
      }
      let portalAnnouncementId: string | null = null;
      if ((serviceScope === "all" || serviceScope === "lab" || serviceScope === "both") && audience === "all") {
        const portalResult = await callD1AdminContent(req, {
          action: "save_announcement",
          title,
          content,
          href: href || null,
          published: true,
          starts_at: new Date().toISOString(),
          ends_at: null
        });
        portalAnnouncementId = typeof portalResult?.announcement?.id === "string"
          ? portalResult.announcement.id
          : null;
        if (!portalAnnouncementId) throw new Error("Cloudflare D1にポータルお知らせを保存できませんでした。");
      }
      const rollbackPortalAnnouncement = async () => {
        if (!portalAnnouncementId) return;
        try {
          await callD1AdminContent(req, { action: "unpublish_announcement", id: portalAnnouncementId });
        } catch (cleanupError) {
          console.error("[admin-console] portal announcement rollback failed", safeError(cleanupError));
        }
      };
      let created;
      try {
        created = await callD1AdminActivity(req, {
          action: "admin-message-create", title, content, href, audience,
          serviceScope, recipientId, portalAnnouncementId
        });
      } catch (error) {
        await rollbackPortalAnnouncement();
        throw error;
      }
      const saved = created.message;
      if (!saved?.id) {
        await rollbackPortalAnnouncement();
        throw new Error("Cloudflare D1に通知を保存できませんでした。");
      }
      // Keep a compatibility projection for existing notification readers while D1 owns writes.
      const { error: shadowError } = await admin.from("admin_messages").upsert({
        id: saved.id, title, body: content, href: href || null, audience,
        service_scope: serviceScope, portal_announcement_id: portalAnnouncementId,
        recipient_id: recipientId, created_by: caller.id, published: true, created_at: saved.created_at
      }, { onConflict: "id" });
      if (shadowError) throw shadowError;
      return reply({ ok: true, message: saved, source: "cloudflare-d1" }, 200, origin);
    }

    if (action === "unpublish_admin_message") {
      const id = typeof body.id === "string" ? body.id : "";
      if (!id) return reply({ error: "Message ID required" }, 400, origin);
      const result = await callD1AdminActivity(req, { action: "admin-message-unpublish", id });
      const data = result.message;
      if (!data?.id) return reply({ error: "Message not found" }, 404, origin);
      const { error: shadowError } = await admin.from("admin_messages").update({ published: false }).eq("id", id);
      if (shadowError) throw shadowError;
      if (data.portal_announcement_id) {
        await callD1AdminContent(req, {
          action: "unpublish_announcement",
          id: data.portal_announcement_id
        });
      }
      return reply({ ok: true, source: "cloudflare-d1" }, 200, origin);
    }

    if (action === "list_user_reports") {
      const status = typeof body.status === "string" ? body.status : "open";
      const limit = Math.max(1, Math.min(300, Number(body.limit) || 250));
      const result = await callD1AdminActivity(req, { action: "admin-list-reports", status, limit });
      return reply({ reports: Array.isArray(result.reports) ? result.reports : [], source: "cloudflare-d1" }, 200, origin);
    }

    if (action === "update_user_report") {
      const reportId = typeof body.reportId === "string" ? body.reportId : "";
      const status = typeof body.status === "string" ? body.status : "";
      const adminNote = typeof body.adminNote === "string" ? body.adminNote.trim().slice(0, 1000) : "";
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(reportId)) {
        return reply({ error: "Invalid report ID" }, 400, origin);
      }
      if (!["open", "reviewing", "resolved", "dismissed"].includes(status)) {
        return reply({ error: "Invalid report status" }, 400, origin);
      }
      const result = await callD1AdminActivity(req, { action: "report-update", reportId, status, adminNote });
      return reply({ ok: true, report: result.report, source: "cloudflare-d1" }, 200, origin);
    }

    if (action === "delete_user") {
      const targetUserId = typeof body.userId === "string" ? body.userId : "";
      const confirmUsername = typeof body.confirmUsername === "string" ? body.confirmUsername.trim() : "";
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(targetUserId)) {
        return reply({ error: "Invalid user ID" }, 400, origin);
      }
      if (targetUserId === caller.id) return reply({ error: "You cannot delete your own administrator account" }, 409, origin);
      const { data: targetAdmin, error: targetAdminError } = await admin.from("admin_users")
        .select("user_id").eq("user_id", targetUserId).maybeSingle();
      if (targetAdminError) throw targetAdminError;
      if (targetAdmin) return reply({ error: "Administrator accounts are protected from deletion" }, 409, origin);

      const { data: targetData, error: targetError } = await admin.auth.admin.getUserById(targetUserId);
      if (targetError || !targetData?.user) return reply({ error: "User not found" }, 404, origin);
      const { data: targetProfile, error: profileError } = await admin
        .from("profiles").select("username").eq("id", targetUserId).maybeSingle();
      if (profileError) throw profileError;
      const expectedConfirmation = String(targetProfile?.username || targetUserId).trim();
      if (!confirmUsername || confirmUsername !== expectedConfirmation) {
        return reply({ error: "Confirmation username or user ID does not match" }, 409, origin);
      }

      // Storage ownership is separate from auth.users foreign keys; remove all
      // owned objects first and abort safely if any removal fails.
      const storageCleanup = await kuroRemoveOwnedStorageObjects(admin, targetUserId);


      const { error: auditError } = await writeD1AdminAudit(req, {
        actor_user_id: caller.id, action: "account.delete", target_user_id: targetUserId,
        metadata: {
          email: targetData.user.email || "",
          username: expectedConfirmation,
          storage_objects_removed: storageCleanup.objects
        }
      });
      if (auditError) throw auditError;

      // auth.users deletion cascades profiles, game records, rankings, saves and
      // refresh sessions. Restrictive RLS also rejects this user's still-live JWT.
      const { error: deleteError } = await admin.auth.admin.deleteUser(targetUserId);
      if (deleteError) throw deleteError;
      return reply({ ok: true, storage_objects_removed: storageCleanup.objects }, 200, origin);
    }

    if (action === "update_user_email") {
      const targetUserId = typeof body.userId === "string" ? body.userId : "";
      const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(targetUserId)) return reply({ error: "Invalid user ID" }, 400, origin);
      if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email) || email.length > 254) return reply({ error: "Invalid email address" }, 400, origin);
      if (targetUserId === caller.id) return reply({ error: "Change your own administrator email through account settings" }, 409, origin);
      const { data: protectedAdmin, error: protectedError } = await admin.from("admin_users").select("user_id").eq("user_id", targetUserId).maybeSingle();
      if (protectedError) throw protectedError;
      if (protectedAdmin) return reply({ error: "Administrator email changes are protected" }, 409, origin);
      const { data: targetData, error: targetError } = await admin.auth.admin.getUserById(targetUserId);
      if (targetError || !targetData?.user) return reply({ error: "User not found" }, 404, origin);
      const previousEmail = targetData.user.email || "";
      const { data: updated, error: updateError } = await admin.auth.admin.updateUserById(targetUserId, { email });
      if (updateError) throw updateError;
      const { error: auditError } = await writeD1AdminAudit(req, {
        actor_user_id: caller.id, action: "account.email_update", target_user_id: targetUserId,
        metadata: { previous_email: previousEmail, new_email: email }
      });
      if (auditError) throw auditError;
      return reply({ ok: true, email: updated.user?.email || email }, 200, origin);
    }


    if (action === "set_admin_role") {
      if (callerRole.role !== "owner") return reply({ error: "階級の変更はOWNERのみ実行できます。" }, 403, origin);
      const targetUserId = typeof body.userId === "string" ? body.userId.trim() : "";
      const allowedTargetRoles = new Set(["admin", "moderator", "support", "none"]);
      if (!allowedTargetRoles.has(body.role)) return reply({ error: "指定された階級が正しくありません。" }, 400, origin);
      const role = body.role as "admin" | "moderator" | "support" | "none";
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(targetUserId) || targetUserId === caller.id) {
        return reply({ error: "対象ユーザーを確認してください。" }, 400, origin);
      }
      const { data: target, error: targetError } = await admin.auth.admin.getUserById(targetUserId);
      if (targetError || !target?.user || target.user.is_anonymous) return reply({ error: "対象アカウントが見つかりません。" }, 404, origin);
      const { data: previousRole, error: previousRoleError } = await admin.from("admin_users")
        .select("user_id,role,added_by,created_at").eq("user_id", targetUserId).maybeSingle();
      if (previousRoleError) throw previousRoleError;
      if (previousRole?.role === "owner") return reply({ error: "オーナー権限はこの画面から変更できません。" }, 409, origin);

      if (role !== "none") {
        const { error } = await admin.from("admin_users").upsert({
          user_id: targetUserId,
          role,
          added_by: caller.id,
          created_at: previousRole?.created_at || new Date().toISOString()
        }, { onConflict: "user_id" });
        if (error) throw error;
      } else if (previousRole) {
        const { error } = await admin.from("admin_users").delete()
          .eq("user_id", targetUserId).neq("role", "owner");
        if (error) throw error;
      }
      await writeSupabaseAdminAudit(admin, caller.id, role === "none" ? "admin.role.revoke" : "admin.role.change", targetUserId, {
        previous_role: previousRole?.role || null,
        role
      });
      return reply({ ok: true, userId: targetUserId, role, source: "supabase" }, 200, origin);
    }

    if (action === "list_users") {
      const page = Math.max(1, Math.min(200, Number(body.page) || 1));
      const perPage = 500;
      const { data, error } = await admin.auth.admin.listUsers({ page, perPage });
      if (error) throw error;

      const users = data.users || [];
      const ids = users.map((u) => u.id);
      const [profilesResult, suspensionsResult, rolesResult] = ids.length ? await Promise.all([
        admin.from("profiles").select("id,username,display_name,avatar_url").in("id", ids),
        admin.from("account_suspensions")
          .select("id,user_id,starts_at,ends_at,reason,revoked_at")
          .in("user_id", ids).is("revoked_at", null).gt("ends_at", new Date().toISOString())
          .order("starts_at", { ascending: false }),
        admin.from("admin_users").select("user_id,role")
      ]) : [
        { data: [], error: null },
        { data: [], error: null },
        { data: [], error: null }
      ];

      for (const result of [profilesResult, suspensionsResult, rolesResult]) {
        if (result.error) throw result.error;
      }
      const suspensionsRows = Array.isArray(suspensionsResult.data) ? suspensionsResult.data : [];
      const adminRoles = new Map((rolesResult.data || []).map((row: any) => [row.user_id, row.role]));

      let activityRows: Array<{user_id:string;last_activity_at:string;last_page_key:string|null;activity_source:string}> = [];
      const activitySource = "cloudflare-d1";
      if (ids.length) {
        // Activity metadata is supplemental. A temporary Cloudflare D1 failure must
        // not prevent the administrator from loading the authoritative Supabase user list.
        try {
          const activityData = await callD1AdminActivity(req, { action: "users", userIds: ids });
          activityRows = Array.isArray(activityData.activities) ? activityData.activities : [];
        } catch (activityError) {
          console.warn("[admin-console] user activity lookup unavailable; continuing with Auth timestamps", safeError(activityError));
          activityRows = [];
        }
      }

      const profiles = new Map((profilesResult.data || []).map((p) => [p.id, p]));
      const activities = new Map(activityRows.map((row) => [row.user_id, row]));
      const suspensions = new Map();
      for (const suspension of suspensionsRows) {
        if (!suspensions.has(suspension.user_id)) suspensions.set(suspension.user_id, suspension);
      }
      const result = users.filter((u) => !u.is_anonymous).map((u) => {
        const profile = profiles.get(u.id);
        const activity = activities.get(u.id);
        const storedActivityAt = activity?.last_activity_at || null;
        const signInAt = u.last_sign_in_at || null;
        const signInIsNewer = !!signInAt && (!storedActivityAt || Date.parse(signInAt) > Date.parse(storedActivityAt));
        const lastActivityAt = signInIsNewer ? signInAt : storedActivityAt;
        return {
          id: u.id,
          email: u.email || "",
          admin_role: adminRoles.get(u.id) || null,
          username: profile?.username || "",
          display_name: profile?.display_name || "",
          avatar_url: profile?.avatar_url || null,
          created_at: u.created_at,
          last_sign_in_at: u.last_sign_in_at || null,
          last_activity_at: lastActivityAt,
          last_activity_page: signInIsNewer ? null : (activity?.last_page_key || null),
          last_activity_source: signInIsNewer ? "auth" : (activity?.activity_source || null),
          banned_until: u.banned_until || null,
          temporary_suspension: suspensions.get(u.id) || null,
        };
      });

      return reply({ users: result, page, perPage, total: Number(data.total) || null, hasMore: users.length === perPage, activity_source: activitySource, current_role: callerRole.role, can_manage_admins: callerRole.role === "owner" }, 200, origin);
    }

    if (action === "set_ban") {
      const targetUserId = typeof body.userId === "string" ? body.userId : "";
      const enabled = body.enabled === true;
      const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 300) : "";
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(targetUserId)) {
        return reply({ error: "Invalid user ID" }, 400, origin);
      }
      if (targetUserId === caller.id) return reply({ error: "You cannot suspend your own administrator account" }, 409, origin);

      const { data: targetAdmin, error: targetAdminError } = await admin
        .from("admin_users").select("user_id,role").eq("user_id", targetUserId).maybeSingle();
      if (targetAdminError) throw targetAdminError;
      if (targetAdmin) return reply({ error: "Administrator accounts are protected from suspension" }, 409, origin);

      const { data: targetData, error: targetError } = await admin.auth.admin.getUserById(targetUserId);
      if (targetError || !targetData?.user) return reply({ error: "User not found" }, 404, origin);

      const { error: updateError } = await admin.auth.admin.updateUserById(
        targetUserId,
        { ban_duration: enabled ? "876000h" : "none" }
      );
      if (updateError) throw updateError;

      const { error: auditError } = await writeD1AdminAudit(req, {
        actor_user_id: caller.id,
        action: enabled ? "account.ban" : "account.unban",
        target_user_id: targetUserId,
        metadata: { email: targetData.user.email || "", reason }
      });
      if (auditError) throw auditError;

      return reply({ ok: true, banned: enabled }, 200, origin);
    }

    if (action === "set_account_suspension") {
      const targetUserId = typeof body.userId === "string" ? body.userId.trim() : "";
      const startsAt = kuroSecretDate(body.startsAt);
      const endsAt = kuroSecretDate(body.endsAt);
      const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 1000) : "";
      const now = Date.now();
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(targetUserId)) {
        return reply({ error: "ユーザーIDが正しくありません。" }, 400, origin);
      }
      if (!startsAt || !endsAt || new Date(endsAt).getTime() <= new Date(startsAt).getTime()) {
        return reply({ error: "開始日時と終了日時を正しく指定してください。" }, 400, origin);
      }
      if (new Date(endsAt).getTime() <= now || new Date(startsAt).getTime() > now + 365 * 86400000 ||
          new Date(endsAt).getTime() - new Date(startsAt).getTime() > 365 * 86400000) {
        return reply({ error: "一時停止期間は未来の終了日時を指定し、最長365日以内にしてください。" }, 400, origin);
      }
      if (targetUserId === caller.id) return reply({ error: "管理者自身のアカウントは変更できません。" }, 409, origin);
      const { data: targetAdmin, error: targetAdminError } = await admin.from("admin_users")
        .select("user_id").eq("user_id", targetUserId).maybeSingle();
      if (targetAdminError) throw targetAdminError;
      if (targetAdmin) return reply({ error: "管理者アカウントは一時停止できません。" }, 409, origin);
      const { data: targetData, error: targetError } = await admin.auth.admin.getUserById(targetUserId);
      if (targetError || !targetData?.user || targetData.user.is_anonymous) return reply({ error: "対象アカウントが見つかりません。" }, 404, origin);

      const revokedAt = new Date().toISOString();
      const { error: revokeError } = await admin.from("account_suspensions")
        .update({ revoked_at: revokedAt, revoked_by: caller.id })
        .eq("user_id", targetUserId).is("revoked_at", null);
      if (revokeError) throw revokeError;

      const suspensionId = crypto.randomUUID();
      const createdAt = new Date().toISOString();
      const { data: suspension, error: insertError } = await admin.from("account_suspensions").insert({
        id: suspensionId,
        user_id: targetUserId,
        starts_at: startsAt,
        ends_at: endsAt,
        reason,
        created_by: caller.id,
        created_at: createdAt,
        revoked_at: null,
        revoked_by: null
      }).select("id,user_id,starts_at,ends_at,reason,created_by,created_at,revoked_at,revoked_by").single();
      if (insertError || !suspension) throw insertError || new Error("一時停止情報を保存できませんでした。");

      const noticeBody = reason
        ? "アカウントが一時停止されました。理由：" + reason + "。解除予定：" + endsAt
        : "アカウントが一時停止されました。解除予定：" + endsAt;
      const noticeId = crypto.randomUUID();
      const { error: noticeError } = await admin.from("admin_messages").insert({
        id: noticeId,
        title: "アカウントの一時停止について",
        body: noticeBody,
        href: "https://kurolab.cc.cd/account/suspension/",
        audience: "user",
        recipient_id: targetUserId,
        created_by: caller.id,
        published: true,
        created_at: createdAt,
        service_scope: "both"
      });
      if (noticeError) throw noticeError;
      await writeSupabaseAdminAudit(admin, caller.id, "account.temporary_suspend", targetUserId, { starts_at: startsAt, ends_at: endsAt, reason });
      return reply({ ok: true, suspension, source: "supabase" }, 200, origin);
    }

    if (action === "revoke_account_suspension") {
      const suspensionId = typeof body.suspensionId === "string" ? body.suspensionId.trim() : "";
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(suspensionId)) {
        return reply({ error: "一時停止IDが正しくありません。" }, 400, origin);
      }
      const { data: existing, error: existingError } = await admin.from("account_suspensions")
        .select("id,user_id").eq("id", suspensionId).is("revoked_at", null).maybeSingle();
      if (existingError) throw existingError;
      if (!existing) return reply({ error: "有効な一時停止が見つかりません。" }, 404, origin);
      const revokedAt = new Date().toISOString();
      const { error: updateError } = await admin.from("account_suspensions")
        .update({ revoked_at: revokedAt, revoked_by: caller.id }).eq("id", suspensionId).is("revoked_at", null);
      if (updateError) throw updateError;
      const noticeId = crypto.randomUUID();
      const { error: noticeError } = await admin.from("admin_messages").insert({
        id: noticeId,
        title: "アカウントの一時停止が解除されました",
        body: "管理者により一時停止が解除されました。すべてのサービスを通常どおり利用できます。",
        href: "https://kurolab.cc.cd/",
        audience: "user",
        recipient_id: existing.user_id,
        created_by: caller.id,
        published: true,
        created_at: revokedAt,
        service_scope: "both"
      });
      if (noticeError) throw noticeError;
      await writeSupabaseAdminAudit(admin, caller.id, "account.temporary_unsuspend", existing.user_id, { suspension_id: suspensionId });
      return reply({ ok: true, revoked: true, userId: existing.user_id, source: "supabase" }, 200, origin);
    }

    if (action === "list_suspension_appeals") {
      const { data: appeals, error: appealsError } = await admin.from("account_suspension_appeals")
        .select("id,user_id,suspension_id,subject,status,created_at,updated_at")
        .order("updated_at", { ascending: false }).limit(250);
      if (appealsError) throw appealsError;
      const rows = appeals || [];
      const userIds = [...new Set(rows.map((row: any) => row.user_id).filter(Boolean))];
      const suspensionIds = [...new Set(rows.map((row: any) => row.suspension_id).filter(Boolean))];
      const appealIds = rows.map((row: any) => row.id);
      const [profilesResult, suspensionsResult, messagesResult] = await Promise.all([
        userIds.length ? admin.from("profiles").select("id,username,display_name").in("id", userIds) : Promise.resolve({ data: [], error: null }),
        suspensionIds.length ? admin.from("account_suspensions").select("id,starts_at,ends_at,reason,revoked_at").in("id", suspensionIds) : Promise.resolve({ data: [], error: null }),
        appealIds.length ? admin.from("account_suspension_appeal_messages")
          .select("id,appeal_id,sender_id,sender_role,message,created_at").in("appeal_id", appealIds).order("created_at", { ascending: true })
          : Promise.resolve({ data: [], error: null })
      ]);
      for (const result of [profilesResult, suspensionsResult, messagesResult]) if (result.error) throw result.error;
      const profiles = new Map((profilesResult.data || []).map((row: any) => [row.id, row]));
      const suspensions = new Map((suspensionsResult.data || []).map((row: any) => [row.id, row]));
      const messages = new Map<string, any[]>();
      for (const row of messagesResult.data || []) {
        if (!messages.has(row.appeal_id)) messages.set(row.appeal_id, []);
        messages.get(row.appeal_id)!.push(row);
      }
      return reply({
        appeals: rows.map((row: any) => ({
          ...row,
          profile: profiles.get(row.user_id) || null,
          suspension: suspensions.get(row.suspension_id) || null,
          messages: messages.get(row.id) || []
        })),
        source: "supabase"
      }, 200, origin);
    }

    if (action === "reply_suspension_appeal") {
      const appealId = typeof body.appealId === "string" ? body.appealId.trim() : "";
      const message = typeof body.message === "string" ? body.message.trim().slice(0, 4000) : "";
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(appealId) || !message) {
        return reply({ error: "問い合わせと返信内容を確認してください。" }, 400, origin);
      }
      const { data: appeal, error: appealError } = await admin.from("account_suspension_appeals")
        .select("id,user_id,status").eq("id", appealId).maybeSingle();
      if (appealError) throw appealError;
      if (!appeal) return reply({ error: "問い合わせが見つかりません。" }, 404, origin);
      if (appeal.status === "closed") return reply({ error: "対応完了済みの問い合わせです。" }, 409, origin);
      const now = new Date().toISOString();
      const { error: messageError } = await admin.from("account_suspension_appeal_messages").insert({
        id: crypto.randomUUID(), appeal_id: appealId, sender_id: caller.id, sender_role: "admin", message, created_at: now
      });
      if (messageError) throw messageError;
      const { error: statusError } = await admin.from("account_suspension_appeals")
        .update({ status: "answered", updated_at: now }).eq("id", appealId);
      if (statusError) throw statusError;
      const { error: noticeError } = await admin.from("admin_messages").insert({
        id: crypto.randomUUID(),
        title: "一時停止について管理者から返信が届きました",
        body: "問い合わせBOXを開いて管理者からの返信を確認してください。",
        href: "https://kurolab.cc.cd/account/suspension/",
        audience: "user",
        recipient_id: appeal.user_id,
        created_by: caller.id,
        published: true,
        created_at: now,
        service_scope: "both"
      });
      if (noticeError) throw noticeError;
      await writeSupabaseAdminAudit(admin, caller.id, "account.suspension_appeal.reply", appeal.user_id, { appeal_id: appealId });
      return reply({ ok: true, source: "supabase" }, 200, origin);
    }

    if (action === "set_suspension_appeal_status") {
      const appealId = typeof body.appealId === "string" ? body.appealId.trim() : "";
      const status = body.status === "open" || body.status === "answered" || body.status === "closed" ? body.status : "";
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(appealId) || !status) {
        return reply({ error: "問い合わせ状態が正しくありません。" }, 400, origin);
      }
      const { data, error } = await admin.from("account_suspension_appeals")
        .update({ status, updated_at: new Date().toISOString() })
        .eq("id", appealId).select("id,status").maybeSingle();
      if (error) throw error;
      if (!data) return reply({ error: "問い合わせが見つかりません。" }, 404, origin);
      await writeSupabaseAdminAudit(admin, caller.id, "account.suspension_appeal.status", null, { appeal_id: appealId, status });
      return reply({ ok: true, status, source: "supabase" }, 200, origin);
    }

    if (action === "send_password_reset") {
      const targetUserId = typeof body.userId === "string" ? body.userId : "";
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(targetUserId)) {
        return reply({ error: "Invalid user ID" }, 400, origin);
      }
      const { data: targetData, error: targetError } = await admin.auth.admin.getUserById(targetUserId);
      if (targetError || !targetData?.user?.email) return reply({ error: "User email not found" }, 404, origin);
      if (targetData.user.email.toLowerCase().endsWith("@username.kurolab.invalid")) {
        return reply({ error: "このアカウントはメール未登録のため、再設定メールを送信できません。" }, 409, origin);
      }

      const { error: resetError } = await admin.auth.resetPasswordForEmail(targetData.user.email);
      if (resetError) throw resetError;

      const { error: auditError } = await writeD1AdminAudit(req, {
        actor_user_id: caller.id,
        action: "account.password_reset_email",
        target_user_id: targetUserId,
        metadata: { email: targetData.user.email }
      });
      if (auditError) throw auditError;

      return reply({ ok: true, message: "Password reset email requested" }, 200, origin);
    }


    if (action === "list_secret_codes") {
      const { data, error } = await admin.from("kuro_secret_codes")
        .select("id,label,description,room_key,room_title,enabled,starts_at,expires_at,max_uses,use_count,created_at,updated_at")
        .order("created_at", { ascending: false }).limit(300);
      if (error) throw error;
      return reply({ codes: data || [] }, 200, origin);
    }

    if (action === "save_secret_code") {
      const id = typeof body.id === "string" ? body.id.trim() : "";
      const code = typeof body.code === "string" ? body.code.trim() : "";
      const label = typeof body.label === "string" ? body.label.trim() : "";
      const description = typeof body.description === "string" ? body.description.trim() : "";
      const roomKey = "secret-hub";
      const roomTitle = "KURO // CLASSIFIED TERMINAL";
      const startsAt = kuroSecretDate(body.starts_at);
      const expiresAt = kuroSecretDate(body.expires_at);
      const maxUses = body.max_uses === null || body.max_uses === undefined || body.max_uses === ""
        ? null : Number(body.max_uses);
      if (id && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
        return reply({ error: "Invalid secret code ID" }, 400, origin);
      }
      if (!label || label.length > 80 || description.length > 500) return reply({ error: "コード名または説明が長すぎます。" }, 400, origin);
      
      
      if (code && !/^\d{4,12}$/.test(code)) return reply({ error: "秘密コードは4〜12桁の数字にしてください。" }, 400, origin);
      if (!id && !code) return reply({ error: "新しいコードを入力してください。" }, 400, origin);
      if (startsAt === undefined || expiresAt === undefined || (startsAt && expiresAt && new Date(expiresAt) <= new Date(startsAt))) {
        return reply({ error: "有効期間を確認してください。" }, 400, origin);
      }
      if (maxUses !== null && (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 1000000)) {
        return reply({ error: "利用上限は1〜1,000,000回、または空欄（無制限）にしてください。" }, 400, origin);
      }
      const row: Record<string, unknown> = {
        label, description, room_key: roomKey, room_title: roomTitle,
        enabled: body.enabled === true, starts_at: startsAt, expires_at: expiresAt,
        max_uses: maxUses, updated_at: new Date().toISOString()
      };
      if (code) row.code_hash = await kuroSecretHmacHex(service, "kuro-secret-code:v1:" + code);
      let saved;
      if (id) {
        const { data, error } = await admin.from("kuro_secret_codes").update(row).eq("id", id)
          .select("id,label,room_key,room_title,enabled,starts_at,expires_at,max_uses,use_count").maybeSingle();
        if (error) throw error;
        if (!data) return reply({ error: "秘密コードが見つかりません。" }, 404, origin);
        saved = data;
      } else {
        row.created_by = caller.id;
        const { data, error } = await admin.from("kuro_secret_codes").insert(row)
          .select("id,label,room_key,room_title,enabled,starts_at,expires_at,max_uses,use_count").single();
        if (error) throw error;
        saved = data;
      }
      const { error: auditError } = await writeD1AdminAudit(req, {
        actor_user_id: caller.id,
        action: id ? "kurogames_secret.code.update" : "kurogames_secret.code.create",
        metadata: saved
      });
      if (auditError) throw auditError;
      return reply({ code: saved }, 200, origin);
    }

    if (action === "delete_secret_code") {
      const id = typeof body.id === "string" ? body.id.trim() : "";
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
        return reply({ error: "Invalid secret code ID" }, 400, origin);
      }
      const { data, error } = await admin.from("kuro_secret_codes").delete().eq("id", id)
        .select("id,label,room_key").maybeSingle();
      if (error) throw error;
      if (!data) return reply({ error: "秘密コードが見つかりません。" }, 404, origin);
      const { error: auditError } = await writeD1AdminAudit(req, {
        actor_user_id: caller.id, action: "kurogames_secret.code.delete", metadata: data
      });
      if (auditError) throw auditError;
      return reply({ ok: true }, 200, origin);
    }

    if (action === "list_secret_content") {
      const { data, error } = await admin.from("kuro_secret_content")
        .select("id,room_key,content_type,title,body,href,icon,reward,sort_order,published,starts_at,ends_at,created_at,updated_at")
        .order("room_key", { ascending: true }).order("sort_order", { ascending: true })
        .order("created_at", { ascending: false }).limit(500);
      if (error) throw error;
      return reply({ items: data || [] }, 200, origin);
    }

    if (action === "save_secret_content") {
      const id = typeof body.id === "string" ? body.id.trim() : "";
      const roomKey = "secret-hub";
      const contentType = typeof body.content_type === "string" ? body.content_type : "";
      const title = typeof body.title === "string" ? body.title.trim() : "";
      const content = typeof body.body === "string" ? body.body.trim() : "";
      const href = typeof body.href === "string" ? body.href.trim() : "";
      const icon = typeof body.icon === "string" ? body.icon.trim() : "";
      const reward = typeof body.reward === "string" ? body.reward.trim() : "";
      const startsAt = kuroSecretDate(body.starts_at);
      const endsAt = kuroSecretDate(body.ends_at);
      const sortOrder = Number(body.sort_order ?? 100);
      if (id && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
        return reply({ error: "Invalid content ID" }, 400, origin);
      }
      
      if (!["game", "diary", "mission", "news"].includes(contentType)) return reply({ error: "コンテンツ種類が正しくありません。" }, 400, origin);
      if (!title || title.length > 120 || content.length > 12000 || icon.length > 24 || reward.length > 120) {
        return reply({ error: "タイトル・本文・アイコン・報酬の文字数を確認してください。" }, 400, origin);
      }
      if (!Number.isInteger(sortOrder) || sortOrder < -10000 || sortOrder > 10000) return reply({ error: "表示順は整数で入力してください。" }, 400, origin);
      if (startsAt === undefined || endsAt === undefined || (startsAt && endsAt && new Date(endsAt) <= new Date(startsAt))) {
        return reply({ error: "公開期間を確認してください。" }, 400, origin);
      }
      if (contentType === "game" && !href) return reply({ error: "隠しゲームにはゲームURLが必要です。" }, 400, origin);
      if (href) {
        if (href.startsWith("/") && !href.startsWith("//")) {
          // Same-site relative path is allowed.
        } else {
          try {
            const parsed = new URL(href);
            if (parsed.protocol !== "https:" || parsed.hostname !== "kurolab.cc.cd") {
              return reply({ error: "リンクはKURO Lab内の相対URL、またはhttps://kurolab.cc.cd のURLにしてください。" }, 400, origin);
            }
          } catch {
            return reply({ error: "リンクURLが正しくありません。" }, 400, origin);
          }
        }
      }
      const row: Record<string, unknown> = {
        room_key: roomKey, content_type: contentType, title, body: content, href, icon, reward,
        sort_order: sortOrder, published: body.published === true,
        starts_at: startsAt, ends_at: endsAt, updated_at: new Date().toISOString()
      };
      let saved;
      if (id) {
        const { data, error } = await admin.from("kuro_secret_content").update(row).eq("id", id)
          .select("id,room_key,content_type,title,published").maybeSingle();
        if (error) throw error;
        if (!data) return reply({ error: "秘密コンテンツが見つかりません。" }, 404, origin);
        saved = data;
      } else {
        row.created_by = caller.id;
        const { data, error } = await admin.from("kuro_secret_content").insert(row)
          .select("id,room_key,content_type,title,published").single();
        if (error) throw error;
        saved = data;
      }
      const { error: auditError } = await writeD1AdminAudit(req, {
        actor_user_id: caller.id,
        action: id ? "kurogames_secret.content.update" : "kurogames_secret.content.create",
        metadata: saved
      });
      if (auditError) throw auditError;
      return reply({ item: saved }, 200, origin);
    }

    if (action === "delete_secret_content") {
      const id = typeof body.id === "string" ? body.id.trim() : "";
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
        return reply({ error: "Invalid content ID" }, 400, origin);
      }
      const { data, error } = await admin.from("kuro_secret_content").delete().eq("id", id)
        .select("id,room_key,content_type,title").maybeSingle();
      if (error) throw error;
      if (!data) return reply({ error: "秘密コンテンツが見つかりません。" }, 404, origin);
      const { error: auditError } = await writeD1AdminAudit(req, {
        actor_user_id: caller.id, action: "kurogames_secret.content.delete", metadata: data
      });
      if (auditError) throw auditError;
      return reply({ ok: true }, 200, origin);
    }

    if (action === "list_ip_bans") {
      const [banResult, logResult] = await Promise.all([
        callD1AdminActivity(req, { action: "ip-ban-list" }),
        callD1AdminActivity(req, { action: "ip-ban-logs", limit: 100 })
      ]);
      return reply({
        bans: Array.isArray(banResult.bans) ? banResult.bans : [],
        logs: Array.isArray(logResult.logs) ? logResult.logs : [],
        source: "cloudflare-d1"
      }, 200, origin);
    }

    if (action === "create_ip_ban") {
      const result = await callD1AdminActivity(req, {
        action: "ip-ban-create",
        network: body.network,
        scope: body.scope,
        reason: body.reason,
        starts_at: body.starts_at,
        expires_at: body.expires_at ?? null
      });
      return reply({ ok: true, ban: result.ban, source: "cloudflare-d1" }, 200, origin);
    }

    if (action === "revoke_ip_ban") {
      const id = typeof body.id === "string" ? body.id.trim() : "";
      const result = await callD1AdminActivity(req, { action: "ip-ban-revoke", id });
      return reply({ ok: true, revoked: result.revoked === true, source: "cloudflare-d1" }, 200, origin);
    }

    if (action === "list_feature_flags") {
      const result = await callD1AdminActivity(req, { action: "feature-flags-list" });
      return reply({ flags: Array.isArray(result.flags) ? result.flags : [], source: "cloudflare-d1" }, 200, origin);
    }

    if (action === "save_feature_flag") {
      const key = typeof body.key === "string" ? body.key.trim().toLowerCase() : "";
      const label = typeof body.label === "string" ? body.label.trim() : "";
      const description = typeof body.description === "string" ? body.description.trim() : "";
      const percentage = Number(body.rollout_percentage ?? 100);
      if (!/^[a-z0-9][a-z0-9_-]{1,63}$/.test(key)) return reply({ error: "Invalid flag key" }, 400, origin);
      if (!label || label.length > 80) return reply({ error: "Label must be 1-80 characters" }, 400, origin);
      if (description.length > 500) return reply({ error: "Description is too long" }, 400, origin);
      if (!Number.isInteger(percentage) || percentage < 0 || percentage > 100) return reply({ error: "Rollout must be 0-100" }, 400, origin);
      const saved = await callD1AdminActivity(req, {
        action: "feature-flag-save", key, label, description,
        enabled: body.enabled === true, rollout_percentage: percentage
      });
      const data = saved.flag;
      if (!data) throw new Error("Cloudflare D1への機能フラグ保存に失敗しました。");
      const { error: auditError } = await writeD1AdminAudit(req, {
        action: "feature_flag.save",
        metadata: data
      });
      if (auditError) throw auditError;
      return reply({ flag: data, source: "cloudflare-d1" }, 200, origin);
    }

    if (action === "delete_feature_flag") {
      const key = typeof body.key === "string" ? body.key.trim().toLowerCase() : "";
      if (!/^[a-z0-9][a-z0-9_-]{1,63}$/.test(key)) return reply({ error: "Invalid flag key" }, 400, origin);
      const deleted = await callD1AdminActivity(req, { action: "feature-flag-delete", key });
      const data = deleted.flag;
      if (!data) return reply({ error: "Feature flag not found" }, 404, origin);
      const { error: auditError } = await writeD1AdminAudit(req, {
        action: "feature_flag.delete",
        metadata: data
      });
      if (auditError) throw auditError;
      return reply({ ok: true, source: "cloudflare-d1" }, 200, origin);
    }

    return reply({ error: "Unsupported action" }, 400, origin);
  } catch (error) {
    console.error("admin-console error", error);
    return reply({ error: safeError(error) }, 500, origin);
  }
});