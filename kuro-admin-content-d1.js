const SUPABASE_URL = "https://cprvpphlfpmiegjiutjn.supabase.co";
const SUPABASE_KEY = "sb_publishable_BYPUfB0lrh26jV8_6ZQnpQ_wfAKOVyn";
const ALLOWED_ORIGINS = new Set([
  "https://kurolab.cc.cd",
  "https://www.kurolab.cc.cd",
  "https://admin.kurolab.cc.cd"
]);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function json(body, status = 200, origin = null) {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Vary": "Origin"
  };
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Headers"] = "authorization, apikey, content-type, x-client-info";
    headers["Access-Control-Allow-Methods"] = "POST, OPTIONS";
  }
  return new Response(JSON.stringify(body), { status, headers });
}

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

function parseDate(value) {
  if (value === null || value === undefined || value === "") return null;
  const parsed = new Date(String(value));
  return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
}

async function resolveActor(request) {
  const authorization = request.headers.get("Authorization") || "";
  const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1] || "";
  if (!token || token.length > 8192) fail(401, "ログイン状態を確認できません。再ログインしてください。");
  let response;
  try {
    response = await fetch(SUPABASE_URL + "/auth/v1/user", {
      headers: { "apikey": SUPABASE_KEY, "Authorization": "Bearer " + token, "Accept": "application/json" },
      signal: AbortSignal.timeout(8000)
    });
  } catch (_) {
    fail(503, "認証サービスに接続できません。");
  }
  if (!response.ok) fail(401, "ログイン状態を確認できません。再ログインしてください。");
  const user = await response.json().catch(() => null);
  if (!user || !UUID_RE.test(String(user.id || "")) || user.is_anonymous === true) {
    fail(401, "KUROアカウントでログインしてください。");
  }
  return user;
}

function validateHref(value) {
  const href = typeof value === "string" ? value.trim() : "";
  if (!href) return null;
  if (href.startsWith("/") && !href.startsWith("//")) return href;
  try {
    const url = new URL(href);
    if (url.protocol !== "https:") fail(400, "リンクはHTTPSまたはサイト内パスにしてください。");
  } catch (error) {
    if (error?.status) throw error;
    fail(400, "リンク先URLが正しくありません。");
  }
  return href;
}

async function requireAdminContentRole(request, actor) {
  const authorization = request.headers.get("Authorization") || "";
  if (!/^Bearer\s+\S{1,8192}$/i.test(authorization)) {
    fail(401, "ログイン状態を確認できません。再ログインしてください。");
  }
  let response;
  try {
    response = await fetch(SUPABASE_URL + "/functions/v1/admin-console", {
      method: "POST",
      headers: {
        "apikey": SUPABASE_KEY,
        "Authorization": authorization,
        "Origin": request.headers.get("Origin") || "https://kurolab.cc.cd",
        "Content-Type": "application/json",
        "Accept": "application/json"
      },
      body: JSON.stringify({ action: "check_admin_content_access" }),
      signal: AbortSignal.timeout(8000)
    });
  } catch (_) {
    fail(503, "KUROLAB管理者権限を確認できません。");
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const status = response.status === 401 ? 401 : response.status === 403 ? 403 : 503;
    const roleHint = response.status === 403 && result?.current_role
      ? "（現在の権限: " + String(result.current_role) + " / 必要な権限: " + String(result.required_role || "admin") + "）"
      : "";
    fail(status, String(result?.error || "KUROLAB管理者権限を確認できません。") + roleHint);
  }
  const role = String(result?.role || "").trim().toLowerCase();
  if (result?.isAdmin !== true ||
      String(result?.userId || "") !== String(actor?.id || "") ||
      !["admin", "owner"].includes(role)) {
    fail(403, "管理コンテンツの操作にはKUROLABのAdmin以上の権限が必要です。");
  }
  return role;
}

async function writeAudit(env, actorId, action, metadata) {
  const db = env?.KURO_ADMIN_DB;
  if (!db) return false;
  try {
    await db.prepare(
      "INSERT INTO admin_audit_logs (id,actor_user_id,action,target_user_id,metadata,created_at) VALUES (?,?,?,?,?,?)"
    ).bind(crypto.randomUUID(), actorId, action, null, JSON.stringify(metadata || {}), new Date().toISOString()).run();
    return true;
  } catch (error) {
    console.error("[KURO D1 admin content] audit write failed", { action, message: String(error?.message || error).slice(0, 160) });
    return false;
  }
}

async function listBanners(db) {
  const result = await db.prepare(
    "SELECT id,name,message,href,enabled,sort_order,text_color,background_color,font_size,speed,icon,is_bold,starts_at,ends_at,created_at,updated_at FROM kurogames_home_banners ORDER BY sort_order ASC,created_at DESC LIMIT 500"
  ).all();
  return { banners: result?.results || [], source: "cloudflare-d1" };
}

async function saveBanner(body, db, env, actorId) {
  const id = typeof body.id === "string" ? body.id.trim() : "";
  if (id && !UUID_RE.test(id)) fail(400, "バナーIDが正しくありません。");
  const existing = id ? await db.prepare(
    "SELECT id,text_color,background_color,font_size,speed,icon,starts_at,ends_at FROM kurogames_home_banners WHERE id=? LIMIT 1"
  ).bind(id).first() : null;
  if (id && !existing) fail(404, "バナーが見つかりません。");

  const name = typeof body.name === "string" ? body.name.trim() : "";
  const message = typeof body.message === "string" ? body.message.trim() : "";
  const href = validateHref(body.href);
  const sortOrder = Number(body.sort_order ?? 100);
  const fontSize = Number(body.font_size ?? existing?.font_size ?? 14);
  const speed = ["slow", "normal", "fast"].includes(body.speed) ? body.speed : (existing?.speed || "");
  const textColor = typeof body.text_color === "string" ? body.text_color.trim() : (existing?.text_color || "#ffffff");
  const backgroundColor = typeof body.background_color === "string" ? body.background_color.trim() : (existing?.background_color || "#2563eb");
  const icon = typeof body.icon === "string" ? body.icon.trim() : (existing?.icon || "");
  const startsAt = parseDate(body.starts_at === undefined ? existing?.starts_at : body.starts_at);
  const endsAt = parseDate(body.ends_at === undefined ? existing?.ends_at : body.ends_at);
  if (!name || name.length > 80 || !message || message.length > 500) {
    fail(400, "バナー名は1〜80文字、表示文章は1〜500文字で入力してください。");
  }
  if (!Number.isInteger(sortOrder) || sortOrder < -10000 || sortOrder > 10000) {
    fail(400, "表示順は-10000〜10000の整数にしてください。");
  }
  if (!Number.isInteger(fontSize) || fontSize < 11 || fontSize > 22) fail(400, "文字サイズは11〜22にしてください。");
  if (!speed) fail(400, "流れる速度を選択してください。");
  if (!/^#[0-9a-f]{6}$/i.test(textColor) || !/^#[0-9a-f]{6}$/i.test(backgroundColor)) {
    fail(400, "文字色・背景色の指定が正しくありません。");
  }
  if (icon.length > 16) fail(400, "アイコンは16文字以内にしてください。");
  if (startsAt === undefined || endsAt === undefined) fail(400, "表示期間の日付を確認してください。");
  const startDate = startsAt || new Date().toISOString();
  if (endsAt && Date.parse(endsAt) <= Date.parse(startDate)) fail(400, "終了日時は開始日時より後にしてください。");
  const now = new Date().toISOString();
  const values = [
    name, message, href, body.enabled === true ? 1 : 0, sortOrder, textColor, backgroundColor,
    fontSize, speed, icon || null, body.is_bold === true ? 1 : 0, startDate, endsAt, now
  ];
  let savedId = id;
  if (id) {
    const result = await db.prepare(
      "UPDATE kurogames_home_banners SET name=?,message=?,href=?,enabled=?,sort_order=?,text_color=?,background_color=?,font_size=?,speed=?,icon=?,is_bold=?,starts_at=?,ends_at=?,updated_at=? WHERE id=?"
    ).bind(...values, id).run();
    if (Number(result?.meta?.changes || 0) < 1) fail(404, "バナーが見つかりません。");
  } else {
    savedId = crypto.randomUUID();
    await db.prepare(
      "INSERT INTO kurogames_home_banners (id,name,message,href,enabled,sort_order,text_color,background_color,font_size,speed,icon,is_bold,starts_at,ends_at,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
    ).bind(savedId, ...values.slice(0, 13), actorId, now, now).run();
  }
  const banner = await db.prepare(
    "SELECT id,name,message,enabled,sort_order FROM kurogames_home_banners WHERE id=? LIMIT 1"
  ).bind(savedId).first();
  if (!banner) fail(503, "バナーの保存結果を確認できませんでした。");
  const audited = await writeAudit(env, actorId, id ? "kurogames.home_banner.update" : "kurogames.home_banner.create", banner);
  return { banner: { ...banner, enabled: !!banner.enabled }, source: "cloudflare-d1", auditLogged: audited };
}

async function deleteBanner(body, db, env, actorId) {
  const id = typeof body.id === "string" ? body.id.trim() : "";
  if (!UUID_RE.test(id)) fail(400, "バナーIDが正しくありません。");
  const existing = await db.prepare("SELECT id,name FROM kurogames_home_banners WHERE id=? LIMIT 1").bind(id).first();
  if (!existing) fail(404, "バナーが見つかりません。");
  const result = await db.prepare("DELETE FROM kurogames_home_banners WHERE id=?").bind(id).run();
  if (Number(result?.meta?.changes || 0) < 1) fail(404, "バナーが見つかりません。");
  const audited = await writeAudit(env, actorId, "kurogames.home_banner.delete", existing);
  return { ok: true, source: "cloudflare-d1", auditLogged: audited };
}

async function listAnnouncements(db) {
  const result = await db.prepare(
    "SELECT id,title,body,href,published,created_at,starts_at,ends_at FROM portal_announcements ORDER BY created_at DESC LIMIT 300"
  ).all();
  return {
    announcements: (result?.results || []).map(row => ({ ...row, published: Number(row.published) === 1 })),
    source: "cloudflare-d1"
  };
}

async function saveAnnouncement(body, db, env, actorId) {
  const id = typeof body.id === "string" ? body.id.trim() : "";
  if (id && !UUID_RE.test(id)) fail(400, "お知らせIDが正しくありません。");

  const title = typeof body.title === "string" ? body.title.trim() : "";
  const content = typeof body.content === "string" ? body.content.trim() : "";
  const href = validateHref(body.href);
  const published = body.published === true ? 1 : 0;
  const startsAt = body.starts_at ? parseDate(body.starts_at) : new Date().toISOString();
  const endsAt = body.ends_at ? parseDate(body.ends_at) : null;

  if (!title || title.length > 120) fail(400, "タイトルは1〜120文字で入力してください。");
  if (!content || content.length > 8000) fail(400, "本文は1〜8000文字で入力してください。");
  if (startsAt === undefined || endsAt === undefined) fail(400, "表示期間の日付を確認してください。");
  if (endsAt && Date.parse(endsAt) <= Date.parse(startsAt)) {
    fail(400, "終了日時は開始日時より後にしてください。");
  }

  const now = new Date().toISOString();
  let savedId = id;
  if (id) {
    const existing = await db.prepare(
      "SELECT id FROM portal_announcements WHERE id=? LIMIT 1"
    ).bind(id).first();
    if (!existing) fail(404, "お知らせが見つかりません。");
    const result = await db.prepare(
      "UPDATE portal_announcements SET title=?,body=?,href=?,published=?,starts_at=?,ends_at=? WHERE id=?"
    ).bind(title, content, href, published, startsAt, endsAt, id).run();
    if (Number(result?.meta?.changes || 0) < 1) fail(404, "お知らせが見つかりません。");
  } else {
    savedId = crypto.randomUUID();
    await db.prepare(
      "INSERT INTO portal_announcements (id,title,body,href,published,created_at,starts_at,ends_at) VALUES (?,?,?,?,?,?,?,?)"
    ).bind(savedId, title, content, href, published, now, startsAt, endsAt).run();
  }

  const saved = await db.prepare(
    "SELECT id,title,body,href,published,created_at,starts_at,ends_at FROM portal_announcements WHERE id=? LIMIT 1"
  ).bind(savedId).first();
  if (!saved) fail(503, "お知らせの保存結果を確認できませんでした。");
  const announcement = { ...saved, published: Number(saved.published) === 1 };
  const auditLogged = await writeAudit(
    env, actorId, id ? "portal.announcement.update" : "portal.announcement.create",
    { announcement_id: savedId, title, published: !!published }
  );
  return { announcement, source: "cloudflare-d1", auditLogged };
}

async function unpublishAnnouncement(body, db, env, actorId) {
  const id = typeof body.id === "string" ? body.id.trim() : "";
  if (!UUID_RE.test(id)) fail(400, "お知らせIDが正しくありません。");
  const existing = await db.prepare(
    "SELECT id,title FROM portal_announcements WHERE id=? LIMIT 1"
  ).bind(id).first();
  if (!existing) fail(404, "お知らせが見つかりません。");
  const endedAt = new Date().toISOString();
  const result = await db.prepare(
    "UPDATE portal_announcements SET published=0,ends_at=? WHERE id=?"
  ).bind(endedAt, id).run();
  if (Number(result?.meta?.changes || 0) < 1) fail(404, "お知らせが見つかりません。");
  const auditLogged = await writeAudit(
    env, actorId, "portal.announcement.unpublish",
    { announcement_id: id, title: existing.title }
  );
  return { ok: true, source: "cloudflare-d1", auditLogged };
}

export async function handleKuroD1AdminContent(request, env) {
  const origin = request.headers.get("Origin");
  if (request.method === "OPTIONS") {
    if (!origin || !ALLOWED_ORIGINS.has(origin)) return new Response(null, { status: 403 });
    return new Response(null, { status: 204, headers: {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Cache-Control": "no-store",
      "Vary": "Origin"
    }});
  }
  if (request.method !== "POST") return json({ error: "POSTで呼び出してください。" }, 405, origin);
  if (!origin || !ALLOWED_ORIGINS.has(origin)) return json({ error: "Origin not allowed" }, 403, origin);

  try {
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > 32768) return json({ error: "Request too large" }, 413, origin);
    let body;
    try { body = raw ? JSON.parse(raw) : {}; } catch (_) { return json({ error: "Invalid JSON body" }, 400, origin); }
    if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "Invalid JSON body" }, 400, origin);
    const action = typeof body.action === "string" ? body.action : "";
    const actor = await resolveActor(request);
    await requireAdminContentRole(request, actor);
    const db = env?.KURO_BACKEND_DB;
    if (!db) return json({ error: "Cloudflare D1に接続できません。" }, 503, origin);
    if (action === "list_game_banners") return json(await listBanners(db), 200, origin);
    if (action === "save_game_banner") return json(await saveBanner(body, db, env, actor.id), 200, origin);
    if (action === "delete_game_banner") return json(await deleteBanner(body, db, env, actor.id), 200, origin);
    if (action === "list_announcements") return json(await listAnnouncements(db), 200, origin);
    if (action === "save_announcement") return json(await saveAnnouncement(body, db, env, actor.id), 200, origin);
    if (action === "unpublish_announcement") return json(await unpublishAnnouncement(body, db, env, actor.id), 200, origin);
    return json({ error: "未対応の管理コンテンツ操作です。" }, 400, origin);
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) console.error("[KURO D1 admin content]", String(error?.message || error).slice(0, 200));
    return json({ error: error?.message || "管理コンテンツ処理に失敗しました。" }, status, origin);
  }
}
