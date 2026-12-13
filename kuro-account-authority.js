const SUPABASE_URL = "https://cprvpphlfpmiegjiutjn.supabase.co";
const SUPABASE_KEY = "sb_publishable_BYPUfB0lrh26jV8_6ZQnpQ_wfAKOVyn";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function accountError(status, message, code) {
  return Object.assign(new Error(message), { status, code });
}

function decodePayload(token) {
  try {
    const part = String(token || "").split(".")[1];
    if (!part) return null;
    const base64 = part.replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(base64 + "=".repeat((4 - base64.length % 4) % 4)));
  } catch (_) {
    return null;
  }
}

function assertOwnToken(token, userId) {
  if (typeof token !== "string" || token.length > 8192 || token.split(".").length !== 3 ||
      !UUID_RE.test(String(userId || ""))) {
    throw accountError(401, "ログイン状態を確認できません。再ログインしてください。", "AUTH_INVALID");
  }
  const claims = decodePayload(token);
  if (!claims || claims.sub !== userId || claims.is_anonymous === true) {
    throw accountError(401, "KUROアカウントでログインしてください。", "AUTH_INVALID");
  }
}

async function supabaseFetch(path, token, init = {}) {
  const headers = new Headers(init.headers || {});
  headers.set("apikey", SUPABASE_KEY);
  headers.set("Authorization", "Bearer " + token);
  headers.set("Accept", "application/json");
  let response;
  try {
    response = await fetch(SUPABASE_URL + path, {
      ...init,
      headers,
      signal: AbortSignal.timeout(8000)
    });
  } catch (_) {
    throw accountError(503, "Supabaseアカウントデータに接続できません。", "ACCOUNT_AUTHORITY_UNAVAILABLE");
  }
  if (response.status === 401) {
    throw accountError(401, "ログイン状態を確認できません。再ログインしてください。", "AUTH_INVALID");
  }
  return response;
}

/**
 * Read the caller's suspension directly from Supabase. The table's RLS policy
 * restricts this request to auth.uid(), so a caller cannot inspect another user.
 */
export async function readOwnAccountSuspension(token, userId, { includeHistory = false } = {}) {
  assertOwnToken(token, userId);
  const query = new URLSearchParams({
    select: "id,user_id,starts_at,ends_at,reason,revoked_at,created_at",
    user_id: "eq." + userId,
    order: "starts_at.desc,created_at.desc",
    limit: "1"
  });
  if (!includeHistory) {
    const now = new Date().toISOString();
    query.set("revoked_at", "is.null");
    query.set("starts_at", "lte." + now);
    query.set("ends_at", "gt." + now);
  }
  const response = await supabaseFetch("/rest/v1/account_suspensions?" + query.toString(), token);
  if (!response.ok) {
    throw accountError(503, "アカウントの利用状態を確認できません。時間をおいて再度お試しください。", "SUSPENSION_CHECK_UNAVAILABLE");
  }
  let rows;
  try { rows = await response.json(); } catch (_) {
    throw accountError(503, "アカウントの利用状態を読み取れませんでした。", "SUSPENSION_CHECK_INVALID_RESPONSE");
  }
  if (!Array.isArray(rows)) {
    throw accountError(503, "アカウントの利用状態を読み取れませんでした。", "SUSPENSION_CHECK_INVALID_RESPONSE");
  }
  return rows[0] || null;
}

/** Profiles are public-readable, while writes are still constrained by RLS to auth.uid(). */
export async function readSupabaseProfile(token, profileId) {
  if (typeof token !== "string" || token.length > 8192 || token.split(".").length !== 3 ||
      !UUID_RE.test(String(profileId || ""))) {
    throw accountError(400, "プロフィールIDが正しくありません。", "INVALID_PROFILE_ID");
  }
  const query = new URLSearchParams({
    select: "id,username,display_name,kuro_id,bio,avatar_url,social_links,official_follow_initialized,created_at,updated_at",
    id: "eq." + profileId,
    limit: "1"
  });
  const response = await supabaseFetch("/rest/v1/profiles?" + query.toString(), token);
  if (!response.ok) throw accountError(503, "共通プロフィールを確認できません。", "PROFILE_READ_UNAVAILABLE");
  let rows;
  try { rows = await response.json(); } catch (_) { rows = null; }
  if (!Array.isArray(rows)) throw accountError(503, "共通プロフィールを読み取れませんでした。", "PROFILE_READ_INVALID_RESPONSE");
  return rows[0] || null;
}

/** Update only the caller's canonical public.profiles row; D1 is fed by the mirror outbox. */
export async function updateOwnSupabaseProfile(token, userId, patch) {
  assertOwnToken(token, userId);
  const allowed = new Set(["username", "display_name", "bio", "avatar_url", "social_links", "official_follow_initialized"]);
  if (!patch || typeof patch !== "object" || Array.isArray(patch) ||
      Object.keys(patch).some(key => !allowed.has(key))) {
    throw accountError(400, "プロフィール更新内容が正しくありません。", "INVALID_PROFILE_PATCH");
  }
  const query = new URLSearchParams({
    id: "eq." + userId,
    select: "id,username,display_name,kuro_id,bio,avatar_url,social_links,official_follow_initialized,created_at,updated_at"
  });
  const response = await supabaseFetch("/rest/v1/profiles?" + query.toString(), token, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      "Prefer": "return=representation"
    },
    body: JSON.stringify({ ...patch, updated_at: new Date().toISOString() })
  });
  let payload = null;
  try { payload = await response.json(); } catch (_) {}
  if (!response.ok) {
    const detail = String(payload?.message || payload?.details || payload?.hint || "");
    if (response.status === 409 || payload?.code === "23505" || /duplicate key|unique constraint/i.test(detail)) {
      throw accountError(409, "そのユーザーIDは使用済みです。", "USERNAME_TAKEN");
    }
    if (response.status === 400) throw accountError(400, "プロフィール更新内容を確認してください。", "INVALID_PROFILE_UPDATE");
    throw accountError(503, "Supabaseの共通プロフィールを更新できませんでした。", "PROFILE_UPDATE_UNAVAILABLE");
  }
  if (!Array.isArray(payload) || !payload[0]) {
    throw accountError(404, "プロフィールが見つかりません。ページを再読み込みしてください。", "PROFILE_NOT_FOUND");
  }
  return payload[0];
}

/** Resolve a public username through the canonical profile table. */
export async function findSupabaseProfileByUsername(token, username) {
  if (typeof token !== "string" || token.length > 8192 || token.split(".").length !== 3 ||
      typeof username !== "string" || !/^[A-Za-z0-9_]{3,24}$/.test(username)) {
    throw accountError(400, "ユーザーネームが正しくありません。", "INVALID_USERNAME");
  }
  const query = new URLSearchParams({
    select: "id,username,display_name,kuro_id,avatar_url",
    username: "ilike." + username,
    limit: "1"
  });
  const response = await supabaseFetch("/rest/v1/profiles?" + query.toString(), token);
  if (!response.ok) throw accountError(503, "共通プロフィールを確認できません。", "PROFILE_READ_UNAVAILABLE");
  let rows;
  try { rows = await response.json(); } catch (_) { rows = null; }
  if (!Array.isArray(rows)) throw accountError(503, "共通プロフィールを読み取れませんでした。", "PROFILE_READ_INVALID_RESPONSE");
  return rows[0] || null;
}
