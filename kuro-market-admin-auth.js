const SUPABASE_URL = "https://cprvpphlfpmiegjiutjn.supabase.co";
const SUPABASE_KEY = "sb_publishable_BYPUfB0lrh26jV8_6ZQnpQ_wfAKOVyn";
const ALLOWED_ORIGINS = new Set([
  "https://kurolab.cc.cd",
  "https://www.kurolab.cc.cd",
  "https://admin.kurolab.cc.cd"
]);
const ROLE_LEVEL = { support: 1, moderator: 2, admin: 3, owner: 4 };
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function decodeSubject(token) {
  try {
    const part = String(token || "").split(".")[1];
    if (!part) return "";
    const base64 = part.replace(/-/g, "+").replace(/_/g, "/");
    const claims = JSON.parse(atob(base64 + "=".repeat((4 - base64.length % 4) % 4)));
    return String(claims?.sub || "");
  } catch (_) {
    return "";
  }
}

/**
 * Ask the existing Supabase admin-console Edge Function to verify the caller.
 * That function validates the Supabase JWT and reads the canonical public.admin_users
 * table with its server-side service role. Cloudflare D1 is not an authority here.
 */
async function verifyKuroMarketRole(request, minimumRole = "admin") {
  const authorization = String(request?.headers?.get("Authorization") || "");
  const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() || "";
  if (!token || token.length > 8192 || token.split(".").length !== 3) {
    return { ok: false, status: 401, error: "ログイン状態を確認できません。KUROLABにログインしてください。" };
  }

  const origin = request?.headers?.get("Origin") || "";
  if (origin && !ALLOWED_ORIGINS.has(origin)) {
    return { ok: false, status: 403, error: "この接続元からは管理操作できません。" };
  }

  const subject = decodeSubject(token);
  if (!UUID_RE.test(subject)) {
    return { ok: false, status: 401, error: "Supabaseのログイン情報が正しくありません。" };
  }

  let response;
  try {
    response = await fetch(SUPABASE_URL + "/functions/v1/admin-console", {
      method: "POST",
      headers: {
        "apikey": SUPABASE_KEY,
        "Authorization": "Bearer " + token,
        "Content-Type": "application/json",
        "Accept": "application/json",
        "Origin": origin || "https://kurolab.cc.cd"
      },
      body: JSON.stringify({ action: "check_admin_access" }),
      signal: AbortSignal.timeout(10000)
    });
  } catch (_) {
    return { ok: false, status: 503, error: "Supabaseの管理者権限を確認できません。時間をおいて再度お試しください。" };
  }

  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const status = response.status === 401 ? 401 : response.status === 403 ? 403 : 503;
    return {
      ok: false,
      status,
      error: String(payload?.error || (status === 403
        ? "このKUROLABアカウントには管理者権限がありません。"
        : "Supabaseの管理者権限を確認できません。")).slice(0, 180)
    };
  }

  const userId = String(payload?.userId || "");
  const role = String(payload?.role || "").trim().toLowerCase();
  if (payload?.isAdmin !== true || userId !== subject || !UUID_RE.test(userId)) {
    return { ok: false, status: 403, error: "Supabaseの管理者アカウントとして確認できませんでした。" };
  }

  const requiredLevel = ROLE_LEVEL[minimumRole] || ROLE_LEVEL.admin;
  if ((ROLE_LEVEL[role] || 0) < requiredLevel) {
    const error = minimumRole === "support"
      ? "KURO MARKET企業管理にはKUROADMINのサポート以上の管理階級が必要です。"
      : "KURO MARKETの管理操作にはSupabaseのadminまたはowner権限が必要です。";
    return { ok: false, status: 403, error };
  }

  return { ok: true, userId, role, token, source: "supabase" };
}

/** Full KURO MARKET operator authority (admin / owner). */
export async function verifyKuroMarketAdmin(request) {
  return verifyKuroMarketRole(request, "admin");
}

/** Company console access for every KUROADMIN tier (support / moderator / admin / owner). */
export async function verifyKuroMarketCompanyAccess(request) {
  return verifyKuroMarketRole(request, "support");
}
