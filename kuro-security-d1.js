import { parseKuroIpNetwork } from "./kuro-ip-utils.js";
const SUPABASE_URL = "https://cprvpphlfpmiegjiutjn.supabase.co";
const SUPABASE_KEY = "sb_publishable_BYPUfB0lrh26jV8_6ZQnpQ_wfAKOVyn";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ALLOWED_ORIGINS = new Set([
  "https://kurolab.cc.cd",
  "https://www.kurolab.cc.cd",
  "https://admin.kurolab.cc.cd",
  "https://kurogame.cc.cd",
  "https://www.kurogame.cc.cd"
]);
const TOOL_NAMES = new Set(["admin", "center", "shop-studio", "game-studio", "security-monitor"]);
const ADMIN_ROLE_LEVEL = { support: 1, moderator: 2, admin: 3, owner: 4 };
function canAccessAdminTool(permission, tool) {
  const level = ADMIN_ROLE_LEVEL[String(permission?.role || "").toLowerCase()] || 0;
  if (tool === "shop-studio") return Boolean(permission);
  if (tool === "admin") return level >= 1;
  if (tool === "security-monitor") return level >= 2;
  if (tool === "center" || tool === "game-studio") return level >= 3;
  return false;
}
const encoder = new TextEncoder();

function json(body, status = 200, origin = null) {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Vary": "Origin"
  };
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Headers"] = "authorization, apikey, content-type, x-client-info";
    headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS";
  }
  return new Response(JSON.stringify(body), { status, headers });
}

function decodeJwtPayload(token) {
  try {
    const part = token.split(".")[1];
    if (!part) return null;
    const base64 = part.replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(base64 + "=".repeat((4 - base64.length % 4) % 4)));
  } catch (_) {
    return null;
  }
}

async function authenticate(request) {
  const token = (request.headers.get("Authorization") || "").match(/^Bearer\s+(.+)$/i)?.[1]?.trim() || "";
  if (!token || token.length > 8192 || token.split(".").length !== 3) {
    return { error: json({ error: "ログイン状態を確認できません。再ログインしてください。" }, 401, request.headers.get("Origin")) };
  }
  let user;
  try {
    const response = await fetch(SUPABASE_URL + "/auth/v1/user", {
      headers: { "apikey": SUPABASE_KEY, "Authorization": "Bearer " + token, "Accept": "application/json" },
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) return { error: json({ error: "ログイン状態を確認できません。再ログインしてください。" }, 401, request.headers.get("Origin")) };
    user = await response.json();
  } catch (_) {
    return { error: json({ error: "認証サービスに接続できません。" }, 503, request.headers.get("Origin")) };
  }
  if (!user || !UUID_RE.test(String(user.id || "")) || user.is_anonymous === true) {
    return { error: json({ error: "KUROアカウントでログインしてください。" }, 401, request.headers.get("Origin")) };
  }
  const claims = decodeJwtPayload(token) || {};
  if (String(claims.sub || "") !== user.id) {
    return { error: json({ error: "認証情報が一致しません。" }, 401, request.headers.get("Origin")) };
  }
  return { user, claims, token };
}

async function getToolRole(db, tool, userId, env) {
  if (["admin", "center", "security-monitor", "game-studio"].includes(tool)) {
    return await db.prepare("SELECT user_id, role FROM admin_users WHERE user_id = ? LIMIT 1").bind(userId).first();
  }
  if (tool === "shop-studio") {
    const storeDb = env?.KURO_STORE_DB;
    if (!storeDb) return null;
    return await storeDb.prepare("SELECT user_id, role FROM kuro_store_studio_members WHERE user_id = ? AND is_active = 1 LIMIT 1").bind(userId).first();
  }
  return null;
}

export async function handleKuroD1AdminCheck(request, env) {
  const origin = request.headers.get("Origin");
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: json({}, 204, origin).headers });
  if (request.method !== "GET") return json({ error: "Method not allowed" }, 405, origin);
  const auth = await authenticate(request);
  if (auth.error) return auth.error;
  const db = env?.KURO_ADMIN_DB;
  if (!db) return json({ error: "Cloudflare D1に接続できません。" }, 503, origin);
  try {
    // admin_users is the explicit allowlist. A row with an unknown, empty, or
    // retired role must never grant entry to the Admin UI.
    const admin = await db.prepare("SELECT user_id, role FROM admin_users WHERE user_id = ? LIMIT 1").bind(auth.user.id).first();
    const role = String(admin?.role || "").trim().toLowerCase();
    const isAdmin = Boolean(admin && Object.prototype.hasOwnProperty.call(ADMIN_ROLE_LEVEL, role));
    if (!isAdmin) {
      return json({ error: "このアカウントは管理画面へのアクセスを許可されていません。", isAdmin: false, userId: auth.user.id, source: "cloudflare-d1" }, 403, origin);
    }
    return json({ admin: { user_id: auth.user.id, role }, isAdmin: true, role, userId: auth.user.id, source: "cloudflare-d1" }, 200, origin);
  } catch (error) {
    console.error("KURO D1 admin check failed", error?.message || error);
    return json({ error: "管理者権限を確認できませんでした。" }, 503, origin);
  }
}


export async function handleKuroD1AdminActivity(request, env) {
  const origin = request.headers.get("Origin");
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: json({}, 204, origin).headers });
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405, origin);
  if (!origin || !ALLOWED_ORIGINS.has(origin)) return json({ error: "Origin not allowed" }, 403, origin);

  const auth = await authenticate(request);
  if (auth.error) return auth.error;
  const db = env?.KURO_ADMIN_DB;
  if (!db) return json({ error: "Cloudflare D1に接続できません。" }, 503, origin);

  try {
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > 32768) return json({ error: "Request too large" }, 413, origin);
    let body;
    try {
      body = raw ? JSON.parse(raw) : {};
    } catch (_) {
      return json({ error: "Invalid JSON body" }, 400, origin);
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "Invalid JSON body" }, 400, origin);
    const action = typeof body.action === "string" ? body.action : "";
    const retiredUserManagementWrites = new Set([
      "support-create-appeal", "support-reply",
      "admin-role-set", "suspension-create", "suspension-revoke",
      "admin-appeal-reply", "admin-appeal-status"
    ]);
    if (retiredUserManagementWrites.has(action)) {
      return json({
        error: "ユーザー管理の書き込み先はSupabaseに統一されました。",
        code: "supabase_authoritative",
        source: "supabase"
      }, 410, origin);
    }
    const publicAccountActions = new Set(["suspension-check", "support-overview", "support-create-appeal", "support-reply", "report-create"]);
    const permission = await getToolRole(db, "admin", auth.user.id, env);
    const permissionLevel = ADMIN_ROLE_LEVEL[String(permission?.role || "").toLowerCase()] || 0;
    const minimumLevel = publicAccountActions.has(action) ? 0
      : action === "admin-role-list" ? 4
      : ["users", "audit", "ip-ban-list", "ip-ban-logs", "ip-ban-create", "ip-ban-revoke"].includes(action) ? 2
      : ["feature-flags-list", "feature-flag-save", "feature-flag-delete"].includes(action) ? 3
      : 3;
    if (permission && permissionLevel < minimumLevel) return json({ error: "この操作に必要な管理階級がありません。" }, 403, origin);
    if (!permission && !publicAccountActions.has(action)) return json({ error: "Administrator access required" }, 403, origin);

    if (action === "suspension-check") {
      const now = new Date().toISOString();
      const suspension = await db.prepare("SELECT id,user_id,starts_at,ends_at,reason,revoked_at FROM account_suspensions WHERE user_id = ? AND revoked_at IS NULL AND starts_at <= ? AND ends_at > ? ORDER BY starts_at DESC LIMIT 1")
        .bind(auth.user.id, now, now).first();
      return json({ suspension: suspension || null, suspended: Boolean(suspension), source: "cloudflare-d1" }, 200, origin);
    }

    if (action === "support-overview") {
      const suspension = await db.prepare("SELECT id,user_id,starts_at,ends_at,reason,revoked_at FROM account_suspensions WHERE user_id = ? ORDER BY starts_at DESC,created_at DESC LIMIT 1")
        .bind(auth.user.id).first();
      if (!suspension) return json({ suspension: null, appeal: null, messages: [], source: "cloudflare-d1" }, 200, origin);
      const appeal = await db.prepare("SELECT id,user_id,suspension_id,subject,status,created_at,updated_at FROM account_suspension_appeals WHERE user_id = ? AND suspension_id = ? LIMIT 1")
        .bind(auth.user.id, suspension.id).first();
      const messageResult = appeal
        ? await db.prepare("SELECT id,appeal_id,sender_id,sender_role,message,created_at FROM account_suspension_appeal_messages WHERE appeal_id = ? ORDER BY created_at ASC LIMIT 200")
          .bind(appeal.id).all()
        : { results: [] };
      return json({ suspension, appeal: appeal || null, messages: messageResult?.results || [], source: "cloudflare-d1" }, 200, origin);
    }

    if (action === "support-create-appeal") {
      const suspensionId = typeof body.suspensionId === "string" ? body.suspensionId.trim() : "";
      const subject = typeof body.subject === "string" ? body.subject.trim() : "";
      const message = typeof body.message === "string" ? body.message.trim() : "";
      if (!UUID_RE.test(suspensionId) || !subject || subject.length > 120 || !message || message.length > 4000) {
        return json({ error: "件名と問い合わせ内容を確認してください。" }, 400, origin);
      }
      const now = new Date().toISOString();
      const suspension = await db.prepare("SELECT id FROM account_suspensions WHERE id = ? AND user_id = ? AND revoked_at IS NULL AND starts_at <= ? AND ends_at > ? LIMIT 1")
        .bind(suspensionId, auth.user.id, now, now).first();
      if (!suspension) return json({ error: "現在有効な一時停止が見つかりません。" }, 409, origin);
      const existing = await db.prepare("SELECT id FROM account_suspension_appeals WHERE suspension_id = ? LIMIT 1")
        .bind(suspensionId).first();
      if (existing) return json({ error: "この一時停止についての問い合わせはすでに存在します。" }, 409, origin);
      const appealId = crypto.randomUUID();
      const messageId = crypto.randomUUID();
      const appeal = { id: appealId, user_id: auth.user.id, suspension_id: suspensionId, subject, status: "open", created_at: now, updated_at: now };
      await db.batch([
        db.prepare("INSERT INTO account_suspension_appeals (id,user_id,suspension_id,subject,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)")
          .bind(appealId, auth.user.id, suspensionId, subject, "open", now, now),
        db.prepare("INSERT INTO account_suspension_appeal_messages (id,appeal_id,sender_id,sender_role,message,created_at) VALUES (?,?,?,?,?,?)")
          .bind(messageId, appealId, auth.user.id, "user", message, now)
      ]);
      return json({ ok: true, appeal, source: "cloudflare-d1" }, 200, origin);
    }

    if (action === "support-reply") {
      const appealId = typeof body.appealId === "string" ? body.appealId.trim() : "";
      const message = typeof body.message === "string" ? body.message.trim() : "";
      if (!UUID_RE.test(appealId) || !message || message.length > 4000) return json({ error: "返信内容を確認してください。" }, 400, origin);
      const appeal = await db.prepare("SELECT id,status FROM account_suspension_appeals WHERE id = ? AND user_id = ? LIMIT 1")
        .bind(appealId, auth.user.id).first();
      if (!appeal) return json({ error: "問い合わせが見つかりません。" }, 404, origin);
      if (appeal.status === "closed") return json({ error: "対応完了済みの問い合わせです。" }, 409, origin);
      const now = new Date().toISOString();
      const messageId = crypto.randomUUID();
      await db.batch([
        db.prepare("INSERT INTO account_suspension_appeal_messages (id,appeal_id,sender_id,sender_role,message,created_at) VALUES (?,?,?,?,?,?)")
          .bind(messageId, appealId, auth.user.id, "user", message, now),
        db.prepare("UPDATE account_suspension_appeals SET status = 'open', updated_at = ? WHERE id = ? AND user_id = ?")
          .bind(now, appealId, auth.user.id)
      ]);
      return json({ ok: true, source: "cloudflare-d1" }, 200, origin);
    }

    if (action === "report-create") {
      const targetUserId = typeof body.targetUserId === "string" ? body.targetUserId.trim() : "";
      const reason = typeof body.reason === "string" ? body.reason : "other";
      const details = typeof body.details === "string" ? body.details.trim() : "";
      if (!UUID_RE.test(targetUserId) || targetUserId === auth.user.id) return json({ error: "通報対象を確認してください。" }, 400, origin);
      if (!["harassment", "spam", "impersonation", "inappropriate", "privacy", "other"].includes(reason) || details.length > 1000) {
        return json({ error: "通報内容を確認してください。" }, 400, origin);
      }
      const now = new Date().toISOString();
      const blocked = await db.prepare("SELECT id FROM account_suspensions WHERE user_id = ? AND revoked_at IS NULL AND starts_at <= ? AND ends_at > ? LIMIT 1")
        .bind(auth.user.id, now, now).first();
      if (blocked) return json({ error: "一時停止中は通報を送信できません。" }, 403, origin);
      const target = await db.prepare("SELECT username FROM profiles WHERE id = ? LIMIT 1").bind(targetUserId).first();
      if (!target) return json({ error: "通報対象のユーザーが見つかりません。" }, 404, origin);
      const duplicate = await db.prepare("SELECT id FROM sns_user_reports WHERE reporter_id = ? AND target_user_id = ? AND status IN ('open','reviewing') LIMIT 1")
        .bind(auth.user.id, targetUserId).first();
      if (duplicate) return json({ error: "この利用者への未対応の通報はすでに送信されています。" }, 409, origin);
      const id = crypto.randomUUID();
      await db.prepare("INSERT INTO sns_user_reports (id,reporter_id,target_user_id,target_username,reason,details,status,admin_note,reviewed_by,reviewed_at,created_at) VALUES (?,?,?,?,?,?, 'open',NULL,NULL,NULL,?)")
        .bind(id, auth.user.id, targetUserId, String(target.username || ""), reason, details, now).run();
      return json({ ok: true, reportId: id, source: "cloudflare-d1" }, 200, origin);
    }

    if (action === "admin-role-list") {
      const result = await db.prepare("SELECT user_id,role,added_by,created_at FROM admin_users ORDER BY created_at ASC").all();
      return json({ roles: result?.results || [], currentRole: permission?.role || null, canManageAdmins: permission?.role === "owner", source: "cloudflare-d1" }, 200, origin);
    }

    if (action === "admin-role-set") {
      if (permission?.role !== "owner") return json({ error: "管理者権限の変更はオーナーのみ実行できます。" }, 403, origin);
      const targetUserId = typeof body.userId === "string" ? body.userId.trim() : "";
      const role = body.role === "admin" ? "admin" : "none";
      if (!UUID_RE.test(targetUserId) || targetUserId === auth.user.id) return json({ error: "対象ユーザーを確認してください。" }, 400, origin);
      const existing = await db.prepare("SELECT user_id,role FROM admin_users WHERE user_id = ? LIMIT 1").bind(targetUserId).first();
      if (existing?.role === "owner") return json({ error: "オーナー権限はこの画面から変更できません。" }, 409, origin);
      const now = new Date().toISOString();
      const auditId = crypto.randomUUID();
      const metadata = JSON.stringify({ user_id: targetUserId, role });
      if (role === "admin") {
        await db.batch([
          db.prepare("INSERT INTO admin_users (user_id,role,added_by,created_at) VALUES (?,'admin',?,?) ON CONFLICT(user_id) DO UPDATE SET role='admin',added_by=excluded.added_by")
            .bind(targetUserId, auth.user.id, now),
          db.prepare("INSERT INTO admin_audit_logs (id,actor_user_id,action,target_user_id,metadata,created_at) VALUES (?,?,?,?,?,?)")
            .bind(auditId, auth.user.id, "admin.role.grant", targetUserId, metadata, now)
        ]);
      } else if (existing) {
        await db.batch([
          db.prepare("DELETE FROM admin_users WHERE user_id = ? AND role = 'admin'").bind(targetUserId),
          db.prepare("INSERT INTO admin_audit_logs (id,actor_user_id,action,target_user_id,metadata,created_at) VALUES (?,?,?,?,?,?)")
            .bind(auditId, auth.user.id, "admin.role.revoke", targetUserId, metadata, now)
        ]);
      }
      return json({ ok: true, userId: targetUserId, role, source: "cloudflare-d1" }, 200, origin);
    }

    if (action === "report-update") {
      const reportId = typeof body.reportId === "string" ? body.reportId.trim() : "";
      const status = typeof body.status === "string" ? body.status : "";
      const adminNote = typeof body.adminNote === "string" ? body.adminNote.trim().slice(0, 1000) : "";
      if (!UUID_RE.test(reportId) || !["open", "reviewing", "resolved", "dismissed"].includes(status)) {
        return json({ error: "通報状態またはIDが正しくありません。" }, 400, origin);
      }
      const existing = await db.prepare("SELECT id FROM sns_user_reports WHERE id = ? LIMIT 1").bind(reportId).first();
      if (!existing) return json({ error: "通報が見つかりません。" }, 404, origin);
      const now = new Date().toISOString();
      await db.batch([
        db.prepare("UPDATE sns_user_reports SET status = ?,admin_note = ?,reviewed_by = ?,reviewed_at = ? WHERE id = ?")
          .bind(status, adminNote || null, auth.user.id, now, reportId),
        db.prepare("INSERT INTO admin_audit_logs (id,actor_user_id,action,target_user_id,metadata,created_at) VALUES (?,?,?,?,?,?)")
          .bind(crypto.randomUUID(), auth.user.id, "sns_report.update", null, JSON.stringify({ report_id: reportId, status }), now)
      ]);
      return json({ ok: true, report: { id: reportId, status }, source: "cloudflare-d1" }, 200, origin);
    }

    if (action === "suspension-create") {
      const targetUserId = typeof body.userId === "string" ? body.userId.trim() : "";
      const startsAtDate = body.startsAt ? new Date(String(body.startsAt)) : null;
      const endsAtDate = body.endsAt ? new Date(String(body.endsAt)) : null;
      const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 1000) : "";
      const nowMs = Date.now();
      if (!UUID_RE.test(targetUserId) || targetUserId === auth.user.id) return json({ error: "対象ユーザーIDが正しくありません。" }, 400, origin);
      if (!startsAtDate || !endsAtDate || !Number.isFinite(startsAtDate.getTime()) || !Number.isFinite(endsAtDate.getTime()) ||
          endsAtDate <= startsAtDate || endsAtDate.getTime() <= nowMs || startsAtDate.getTime() > nowMs + 365 * 86400000 ||
          endsAtDate.getTime() - startsAtDate.getTime() > 365 * 86400000) return json({ error: "一時停止期間を確認してください。" }, 400, origin);
      const targetAdmin = await db.prepare("SELECT user_id FROM admin_users WHERE user_id = ? LIMIT 1").bind(targetUserId).first();
      if (targetAdmin) return json({ error: "管理者アカウントは一時停止できません。" }, 409, origin);
      const startsAt = startsAtDate.toISOString();
      const endsAt = endsAtDate.toISOString();
      const now = new Date().toISOString();
      const id = crypto.randomUUID();
      const noticeId = crypto.randomUUID();
      const auditId = crypto.randomUUID();
      const noticeBody = reason ? "アカウントが一時停止されました。理由：" + reason + "。解除予定：" + endsAt : "アカウントが一時停止されました。解除予定：" + endsAt;
      const statements = [
        db.prepare("UPDATE account_suspensions SET revoked_at = ?,revoked_by = ? WHERE user_id = ? AND revoked_at IS NULL").bind(now, auth.user.id, targetUserId),
        db.prepare("INSERT INTO account_suspensions (id,user_id,starts_at,ends_at,reason,created_by,created_at,revoked_at,revoked_by) VALUES (?,?,?,?,?,?,?,NULL,NULL)")
          .bind(id, targetUserId, startsAt, endsAt, reason, auth.user.id, now),
        db.prepare("INSERT INTO admin_messages (id,title,body,href,audience,recipient_id,created_by,published,created_at,service_scope,portal_announcement_id) VALUES (?,?,?,?,?,?,?,?,?,?,NULL)")
          .bind(noticeId, "アカウントの一時停止について", noticeBody, "https://kurolab.cc.cd/account/suspension/", "user", targetUserId, auth.user.id, 1, now, "both"),
        db.prepare("INSERT INTO admin_audit_logs (id,actor_user_id,action,target_user_id,metadata,created_at) VALUES (?,?,?,?,?,?)")
          .bind(auditId, auth.user.id, "account.temporary_suspend", targetUserId, JSON.stringify({ starts_at: startsAt, ends_at: endsAt, reason }), now)
      ];
      await db.batch(statements);
      return json({ ok: true, suspension: { id, user_id: targetUserId, starts_at: startsAt, ends_at: endsAt, reason, created_by: auth.user.id, created_at: now, revoked_at: null, revoked_by: null }, noticeId, revokedAt: now, source: "cloudflare-d1" }, 200, origin);
    }

    if (action === "suspension-revoke") {
      const suspensionId = typeof body.suspensionId === "string" ? body.suspensionId.trim() : "";
      if (!UUID_RE.test(suspensionId)) return json({ error: "一時停止IDが正しくありません。" }, 400, origin);
      const suspension = await db.prepare("SELECT id,user_id,ends_at FROM account_suspensions WHERE id = ? AND revoked_at IS NULL LIMIT 1").bind(suspensionId).first();
      if (!suspension) return json({ error: "有効な一時停止が見つかりません。" }, 404, origin);
      const now = new Date().toISOString();
      const noticeId = crypto.randomUUID();
      await db.batch([
        db.prepare("UPDATE account_suspensions SET revoked_at = ?,revoked_by = ? WHERE id = ? AND revoked_at IS NULL").bind(now, auth.user.id, suspensionId),
        db.prepare("INSERT INTO admin_messages (id,title,body,href,audience,recipient_id,created_by,published,created_at,service_scope,portal_announcement_id) VALUES (?,?,?,?,?,?,?,?,?,?,NULL)")
          .bind(noticeId, "アカウントの一時停止が解除されました", "管理者により一時停止が解除されました。すべてのサービスを通常どおり利用できます。", "https://kurolab.cc.cd/", "user", suspension.user_id, auth.user.id, 1, now, "both"),
        db.prepare("INSERT INTO admin_audit_logs (id,actor_user_id,action,target_user_id,metadata,created_at) VALUES (?,?,?,?,?,?)")
          .bind(crypto.randomUUID(), auth.user.id, "account.temporary_unsuspend", suspension.user_id, JSON.stringify({ suspension_id: suspensionId }), now)
      ]);
      return json({ ok: true, revoked: true, id: suspensionId, userId: suspension.user_id, noticeId, revokedAt: now, source: "cloudflare-d1" }, 200, origin);
    }

    if (action === "admin-message-create") {
      const title = typeof body.title === "string" ? body.title.trim() : "";
      const content = typeof body.content === "string" ? body.content.trim() : "";
      const href = typeof body.href === "string" ? body.href.trim() : "";
      const audience = body.audience === "user" ? "user" : "all";
      const serviceScope = ["all", "lab", "sns", "both", "games"].includes(body.serviceScope) ? body.serviceScope : "all";
      const recipientId = typeof body.recipientId === "string" ? body.recipientId : null;
      const portalAnnouncementId = typeof body.portalAnnouncementId === "string" ? body.portalAnnouncementId : null;
      if (!title || title.length > 120 || !content || content.length > 8000) return json({ error: "通知のタイトル・本文を確認してください。" }, 400, origin);
      if (href) { try { if (new URL(href).protocol !== "https:") return json({ error: "通知リンクはHTTPSにしてください。" }, 400, origin); } catch (_) { return json({ error: "通知リンクが正しくありません。" }, 400, origin); } }
      if (audience === "user" && (!recipientId || !UUID_RE.test(recipientId))) return json({ error: "通知先ユーザーを確認してください。" }, 400, origin);
      const now = new Date().toISOString();
      const id = crypto.randomUUID();
      const message = { id, title, body: content, href: href || null, audience, recipient_id: recipientId, created_by: auth.user.id, published: 1, created_at: now, service_scope: serviceScope, portal_announcement_id: portalAnnouncementId };
      await db.batch([
        db.prepare("INSERT INTO admin_messages (id,title,body,href,audience,recipient_id,created_by,published,created_at,service_scope,portal_announcement_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
          .bind(id, title, content, href || null, audience, recipientId, auth.user.id, 1, now, serviceScope, portalAnnouncementId),
        db.prepare("INSERT INTO admin_audit_logs (id,actor_user_id,action,target_user_id,metadata,created_at) VALUES (?,?,?,?,?,?)")
          .bind(crypto.randomUUID(), auth.user.id, "admin_message.send", recipientId, JSON.stringify({ message_id: id, title, audience, service_scope: serviceScope }), now)
      ]);
      return json({ ok: true, message, source: "cloudflare-d1" }, 200, origin);
    }

    if (action === "admin-message-unpublish") {
      const id = typeof body.id === "string" ? body.id.trim() : "";
      if (!UUID_RE.test(id)) return json({ error: "通知IDが正しくありません。" }, 400, origin);
      const existing = await db.prepare("SELECT id,title,portal_announcement_id FROM admin_messages WHERE id = ? LIMIT 1").bind(id).first();
      if (!existing) return json({ error: "通知が見つかりません。" }, 404, origin);
      const now = new Date().toISOString();
      await db.batch([
        db.prepare("UPDATE admin_messages SET published = 0 WHERE id = ?").bind(id),
        db.prepare("INSERT INTO admin_audit_logs (id,actor_user_id,action,target_user_id,metadata,created_at) VALUES (?,?,?,?,?,?)")
          .bind(crypto.randomUUID(), auth.user.id, "admin_message.unpublish", null, JSON.stringify({ message_id: id, title: existing.title }), now)
      ]);
      return json({ ok: true, message: existing, source: "cloudflare-d1" }, 200, origin);
    }

    if (action === "admin-appeal-reply") {
      const appealId = typeof body.appealId === "string" ? body.appealId.trim() : "";
      const message = typeof body.message === "string" ? body.message.trim() : "";
      if (!UUID_RE.test(appealId) || !message || message.length > 4000) return json({ error: "問い合わせと返信内容を確認してください。" }, 400, origin);
      const appeal = await db.prepare("SELECT id,user_id,status FROM account_suspension_appeals WHERE id = ? LIMIT 1").bind(appealId).first();
      if (!appeal) return json({ error: "問い合わせが見つかりません。" }, 404, origin);
      if (appeal.status === "closed") return json({ error: "対応完了済みの問い合わせです。" }, 409, origin);
      const now = new Date().toISOString();
      const noticeId = crypto.randomUUID();
      await db.batch([
        db.prepare("INSERT INTO account_suspension_appeal_messages (id,appeal_id,sender_id,sender_role,message,created_at) VALUES (?,?,?,?,?,?)")
          .bind(crypto.randomUUID(), appealId, auth.user.id, "admin", message, now),
        db.prepare("UPDATE account_suspension_appeals SET status = 'answered',updated_at = ? WHERE id = ?").bind(now, appealId),
        db.prepare("INSERT INTO admin_messages (id,title,body,href,audience,recipient_id,created_by,published,created_at,service_scope,portal_announcement_id) VALUES (?,?,?,?,?,?,?,?,?,?,NULL)")
          .bind(noticeId, "一時停止について管理者から返信が届きました", "問い合わせBOXを開いて管理者からの返信を確認してください。", "https://kurolab.cc.cd/account/suspension/", "user", appeal.user_id, auth.user.id, 1, now, "both"),
        db.prepare("INSERT INTO admin_audit_logs (id,actor_user_id,action,target_user_id,metadata,created_at) VALUES (?,?,?,?,?,?)")
          .bind(crypto.randomUUID(), auth.user.id, "account.suspension_appeal.reply", appeal.user_id, JSON.stringify({ appeal_id: appealId }), now)
      ]);
      return json({ ok: true, userId: appeal.user_id, noticeId, source: "cloudflare-d1" }, 200, origin);
    }

    if (action === "admin-appeal-status") {
      const appealId = typeof body.appealId === "string" ? body.appealId.trim() : "";
      const status = ["open", "answered", "closed"].includes(body.status) ? body.status : "";
      if (!UUID_RE.test(appealId) || !status) return json({ error: "問い合わせ状態が正しくありません。" }, 400, origin);
      const existing = await db.prepare("SELECT id FROM account_suspension_appeals WHERE id = ? LIMIT 1").bind(appealId).first();
      if (!existing) return json({ error: "問い合わせが見つかりません。" }, 404, origin);
      const now = new Date().toISOString();
      await db.batch([
        db.prepare("UPDATE account_suspension_appeals SET status = ?,updated_at = ? WHERE id = ?").bind(status, now, appealId),
        db.prepare("INSERT INTO admin_audit_logs (id,actor_user_id,action,target_user_id,metadata,created_at) VALUES (?,?,?,?,?,?)")
          .bind(crypto.randomUUID(), auth.user.id, "account.suspension_appeal.status", null, JSON.stringify({ appeal_id: appealId, status }), now)
      ]);
      return json({ ok: true, status, source: "cloudflare-d1" }, 200, origin);
    }
    if (action === "ip-ban-list") {
      const result = await db.prepare("SELECT id,network,scope,reason,starts_at,expires_at,created_at,created_by,revoked_at,revoked_by FROM kuro_ip_bans ORDER BY created_at DESC LIMIT ?")
        .bind(500).all();
      return json({ bans: result?.results || [], source: "cloudflare-d1" }, 200, origin);
    }

    if (action === "ip-ban-logs") {
      const limit = Math.max(1, Math.min(200, Number(body.limit) || 100));
      const result = await db.prepare("SELECT id,ban_id,network,scope,reason,action,actor_user_id,created_at FROM kuro_ip_ban_logs ORDER BY created_at DESC LIMIT ?")
        .bind(limit).all();
      return json({ logs: result?.results || [], source: "cloudflare-d1" }, 200, origin);
    }

    if (action === "ip-ban-create") {
      const network = typeof body.network === "string" ? body.network.trim() : "";
      const parsedNetwork = parseKuroIpNetwork(network);
      const scope = body.scope === "all" || body.scope === "write" ? body.scope : "";
      const reason = typeof body.reason === "string" ? body.reason.trim() : "";
      const startsAtDate = body.starts_at ? new Date(String(body.starts_at)) : null;
      const expiresAtDate = body.expires_at ? new Date(String(body.expires_at)) : null;
      if (!parsedNetwork) return json({ error: "IPアドレスまたはCIDRが正しくありません。ネットワークアドレスを指定してください。" }, 400, origin);
      if (parsedNetwork.prefix < (parsedNetwork.family === 4 ? 8 : 32)) {
        return json({ error: "IP範囲が広すぎます。IPv4は/8以上、IPv6は/32以上にしてください。" }, 400, origin);
      }
      if (!scope) return json({ error: "制限範囲が正しくありません。" }, 400, origin);
      if (!reason || reason.length > 500) return json({ error: "理由は1〜500文字で入力してください。" }, 400, origin);
      if (!startsAtDate || !Number.isFinite(startsAtDate.getTime()) ||
          (body.expires_at && (!expiresAtDate || !Number.isFinite(expiresAtDate.getTime()))) ||
          (expiresAtDate && expiresAtDate <= startsAtDate)) {
        return json({ error: "開始日時と解除予定日時を確認してください。" }, 400, origin);
      }
      const id = crypto.randomUUID();
      const startsAt = startsAtDate.toISOString();
      const expiresAt = expiresAtDate ? expiresAtDate.toISOString() : null;
      const createdAt = new Date().toISOString();
      const auditId = crypto.randomUUID();
      const row = {
        id, network, scope, reason, starts_at: startsAt, expires_at: expiresAt,
        created_at: createdAt, created_by: auth.user.id, revoked_at: null, revoked_by: null
      };
      const metadata = JSON.stringify({ ban_id: id, network, scope, reason, starts_at: startsAt, expires_at: expiresAt });
      await db.batch([
        db.prepare("INSERT INTO kuro_ip_bans (id,network,scope,reason,starts_at,expires_at,created_by,created_at,revoked_at,revoked_by) VALUES (?,?,?,?,?,?,?,?,NULL,NULL)")
          .bind(id, network, scope, reason, startsAt, expiresAt, auth.user.id, createdAt),
        db.prepare("INSERT INTO kuro_ip_ban_logs (ban_id,network,scope,reason,action,actor_user_id,created_at) VALUES (?,?,?,?,?,?,?)")
          .bind(id, network, scope, reason, "created", auth.user.id, createdAt),
        db.prepare("INSERT INTO admin_audit_logs (id,actor_user_id,action,target_user_id,metadata,created_at) VALUES (?,?,?,?,?,?)")
          .bind(auditId, auth.user.id, "moderation.ip_ban.create", null, metadata, createdAt)
      ]);
      return json({ ok: true, ban: row, source: "cloudflare-d1" }, 200, origin);
    }

    if (action === "ip-ban-revoke") {
      const id = typeof body.id === "string" ? body.id.trim() : "";
      if (!UUID_RE.test(id)) return json({ error: "IP BAN IDが正しくありません。" }, 400, origin);
      const existing = await db.prepare("SELECT id,network,scope,reason,starts_at,expires_at,created_at,created_by,revoked_at,revoked_by FROM kuro_ip_bans WHERE id = ? LIMIT 1")
        .bind(id).first();
      if (!existing) return json({ error: "IP BANが見つかりません。" }, 404, origin);
      if (existing.revoked_at) return json({ ok: true, revoked: false, alreadyRevoked: true, source: "cloudflare-d1" }, 200, origin);
      const revokedAt = new Date().toISOString();
      const auditId = crypto.randomUUID();
      const metadata = JSON.stringify({ ban_id: id, network: existing.network, scope: existing.scope });
      await db.batch([
        db.prepare("UPDATE kuro_ip_bans SET revoked_at = ?, revoked_by = ? WHERE id = ? AND revoked_at IS NULL")
          .bind(revokedAt, auth.user.id, id),
        db.prepare("INSERT INTO kuro_ip_ban_logs (ban_id,network,scope,reason,action,actor_user_id,created_at) VALUES (?,?,?,?,?,?,?)")
          .bind(id, existing.network, existing.scope, existing.reason, "revoked", auth.user.id, revokedAt),
        db.prepare("INSERT INTO admin_audit_logs (id,actor_user_id,action,target_user_id,metadata,created_at) VALUES (?,?,?,?,?,?)")
          .bind(auditId, auth.user.id, "moderation.ip_ban.revoke", null, metadata, revokedAt)
      ]);
      return json({ ok: true, revoked: true, id, source: "cloudflare-d1" }, 200, origin);
    }

    if (action === "audit") {
      const auditAction = typeof body.auditAction === "string" ? body.auditAction.trim().slice(0, 120) : "";
      const targetUserId = body.targetUserId == null || body.targetUserId === ""
        ? null : (typeof body.targetUserId === "string" ? body.targetUserId.trim() : "");
      if (!auditAction) return json({ error: "監査アクションが指定されていません。" }, 400, origin);
      if (targetUserId !== null && !UUID_RE.test(targetUserId)) {
        return json({ error: "対象ユーザーIDが正しくありません。" }, 400, origin);
      }
      const metadata = body.metadata == null ? {} : body.metadata;
      if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
        return json({ error: "監査メタデータが正しくありません。" }, 400, origin);
      }
      const encodedMetadata = JSON.stringify(metadata);
      if (new TextEncoder().encode(encodedMetadata).byteLength > 12000) {
        return json({ error: "監査メタデータが大きすぎます。" }, 413, origin);
      }
      const id = crypto.randomUUID();
      const createdAt = new Date().toISOString();
      await db.prepare("INSERT INTO admin_audit_logs (id,actor_user_id,action,target_user_id,metadata,created_at) VALUES (?,?,?,?,?,?)")
        .bind(id, auth.user.id, auditAction, targetUserId, encodedMetadata, createdAt).run();
      return json({ ok: true, id, source: "cloudflare-d1" }, 200, origin);
    }

    if (action === "audit-list") {
      const limit = Math.max(1, Math.min(300, Number(body.limit) || 100));
      const result = await db.prepare("SELECT id,actor_user_id,action,target_user_id,metadata,created_at FROM admin_audit_logs ORDER BY created_at DESC LIMIT ?")
        .bind(limit).all();
      const logs = (result?.results || []).map(row => ({
        ...row,
        metadata: (() => {
          try { return JSON.parse(row.metadata || "{}"); }
          catch (_) { return {}; }
        })()
      }));
      return json({ logs, source: "cloudflare-d1" }, 200, origin);
    }
    if (action === "usage-events") {
      const since = typeof body.since === "string" && Number.isFinite(Date.parse(body.since))
        ? new Date(body.since).toISOString() : new Date(Date.now() - 30 * 86400000).toISOString();
      const limit = Math.max(1, Math.min(100000, Number(body.limit) || 1000));
      const offset = Math.max(0, Math.min(100000, Number(body.offset) || 0));
      const result = await db.prepare("SELECT user_id,visitor_id,session_id,event_name,created_at,widget_key,service_key,status_code,error_code,page_key FROM usage_events WHERE created_at >= ? ORDER BY created_at DESC LIMIT ? OFFSET ?")
        .bind(since, limit + 1, offset).all();
      const fetched = result?.results || [];
      const hasMore = fetched.length > limit;
      return json({ events: hasMore ? fetched.slice(0, limit) : fetched, hasMore, source: "cloudflare-d1", limit, offset }, 200, origin);
    }

    if (action === "usage-realtime-summary") {
      const now = new Date();
      const since15 = new Date(now.getTime() - 15 * 60000).toISOString();
      const since5 = new Date(now.getTime() - 5 * 60000).toISOString();
      const since1 = new Date(now.getTime() - 60000).toISOString();
      const [totals, minuteRows, serviceRows, recentRows] = await Promise.all([
        db.prepare(`SELECT
          COUNT(DISTINCT CASE WHEN created_at >= ? THEN user_id END) AS active_users_5m,
          COUNT(DISTINCT CASE WHEN created_at >= ? THEN COALESCE(visitor_id,user_id) END) AS active_visitors_5m,
          COUNT(DISTINCT CASE WHEN created_at >= ? AND user_id IS NULL THEN visitor_id END) AS active_guests_5m,
          COUNT(DISTINCT CASE WHEN created_at >= ? THEN session_id END) AS active_sessions_5m,
          SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS events_1m,
          SUM(CASE WHEN created_at >= ? AND event_name IN ('api_error','client_error') THEN 1 ELSE 0 END) AS errors_5m
          FROM usage_events WHERE created_at >= ?`)
          .bind(since5, since5, since5, since5, since1, since5, since15).first(),
        db.prepare(`SELECT strftime('%Y-%m-%dT%H:%M:00Z',created_at) AS minute,COUNT(*) AS events
          FROM usage_events WHERE created_at >= ? GROUP BY minute ORDER BY minute ASC`).bind(since15).all(),
        db.prepare(`SELECT service_key,COUNT(*) AS requests,
          SUM(CASE WHEN event_name='api_error' THEN 1 ELSE 0 END) AS errors,
          MAX(created_at) AS last_seen
          FROM usage_events WHERE created_at >= ? AND event_name IN ('api_success','api_error')
            AND service_key IS NOT NULL
          GROUP BY service_key ORDER BY errors DESC,requests DESC LIMIT 50`).bind(since15).all(),
        db.prepare(`SELECT event_name,service_key,status_code,error_code,created_at
          FROM usage_events WHERE created_at >= ? ORDER BY created_at DESC LIMIT 35`).bind(since15).all()
      ]);
      const minuteMap = new Map((minuteRows?.results || []).map(row => [String(row.minute), Number(row.events || 0)]));
      const minutes = Array.from({ length: 15 }, (_, index) => {
        const start = new Date(now.getTime() - (14 - index) * 60000);
        start.setSeconds(0, 0);
        const key = start.toISOString().slice(0, 16) + ":00Z";
        return {
          label: start.toLocaleTimeString("ja-JP", { timeZone: "Asia/Tokyo", hour: "2-digit", minute: "2-digit" }),
          events: minuteMap.get(key) || 0
        };
      });
      const services = (serviceRows?.results || []).map(row => {
        const requests = Number(row.requests || 0);
        const errors = Number(row.errors || 0);
        return { service_key: row.service_key, requests, errors,
          error_rate: requests ? Math.round(errors / requests * 1000) / 10 : 0,
          last_seen: row.last_seen || null };
      });
      return json({
        generated_at: now.toISOString(),
        active_users_5m: Number(totals?.active_users_5m || 0),
        active_visitors_5m: Number(totals?.active_visitors_5m || 0),
        active_guests_5m: Number(totals?.active_guests_5m || 0),
        active_sessions_5m: Number(totals?.active_sessions_5m || 0),
        events_1m: Number(totals?.events_1m || 0),
        errors_5m: Number(totals?.errors_5m || 0),
        minutes, services,
        recent_events: recentRows?.results || [],
        source: "cloudflare-d1",
        aggregated: true
      }, 200, origin);
    }

    if (action === "usage-summary") {
      const since30 = typeof body.since30 === "string" && Number.isFinite(Date.parse(body.since30))
        ? new Date(body.since30).toISOString() : new Date(Date.now() - 30 * 86400000).toISOString();
      const since7 = typeof body.since7 === "string" && Number.isFinite(Date.parse(body.since7))
        ? new Date(body.since7).toISOString() : new Date(Date.now() - 7 * 86400000).toISOString();
      const since24 = typeof body.since24 === "string" && Number.isFinite(Date.parse(body.since24))
        ? new Date(body.since24).toISOString() : new Date(Date.now() - 86400000).toISOString();
      const todayKey = typeof body.todayKey === "string" && /^\\d{4}-\\d{2}-\\d{2}$/.test(body.todayKey)
        ? body.todayKey : new Date().toISOString().slice(0, 10);
      const [totalsResult, dailyResult, widgetResult, apiResult, firstEvent] = await Promise.all([
        db.prepare(`SELECT
          COUNT(*) AS events_30d,
          COALESCE(SUM(CASE WHEN event_name='page_view' THEN 1 ELSE 0 END),0) AS page_views_30d,
          COALESCE(SUM(CASE WHEN event_name='page_view' AND user_id IS NOT NULL THEN 1 ELSE 0 END),0) AS page_views_logged_in_30d,
          COALESCE(SUM(CASE WHEN event_name='page_view' AND user_id IS NULL AND visitor_id IS NOT NULL THEN 1 ELSE 0 END),0) AS page_views_guest_30d,
          COALESCE(SUM(CASE WHEN event_name='session_start' THEN 1 ELSE 0 END),0) AS sessions_30d,
          COALESCE(SUM(CASE WHEN event_name='session_start' AND user_id IS NOT NULL THEN 1 ELSE 0 END),0) AS sessions_logged_in_30d,
          COALESCE(SUM(CASE WHEN event_name='session_start' AND user_id IS NULL AND visitor_id IS NOT NULL THEN 1 ELSE 0 END),0) AS sessions_guest_30d,
          COALESCE(SUM(CASE WHEN event_name='api_error' AND created_at >= ? THEN 1 ELSE 0 END),0) AS api_errors_24h,
          COALESCE(SUM(CASE WHEN event_name='client_error' AND created_at >= ? THEN 1 ELSE 0 END),0) AS client_errors_24h,
          COALESCE(SUM(CASE WHEN event_name='client_error' AND created_at >= ? THEN 1 ELSE 0 END),0) AS client_errors_7d,
          COUNT(DISTINCT CASE WHEN event_name='page_view' AND date(created_at,'+9 hours') = ? THEN user_id END) AS dau_users,
          COUNT(DISTINCT CASE WHEN event_name='page_view' AND date(created_at,'+9 hours') = ? THEN COALESCE(visitor_id,user_id) END) AS dau_visitors,
          COUNT(DISTINCT CASE WHEN event_name='page_view' AND date(created_at,'+9 hours') = ? AND user_id IS NULL THEN visitor_id END) AS dau_guests,
          COUNT(DISTINCT CASE WHEN event_name='page_view' THEN user_id END) AS mau_users,
          COUNT(DISTINCT CASE WHEN event_name='page_view' THEN COALESCE(visitor_id,user_id) END) AS mau_visitors,
          COUNT(DISTINCT CASE WHEN event_name='page_view' AND user_id IS NULL THEN visitor_id END) AS mau_guests
          FROM usage_events WHERE created_at >= ?`)
          .bind(since24, since24, since7, todayKey, todayKey, todayKey, since30).first(),
        db.prepare(`SELECT date(created_at,'+9 hours') AS date,
          COUNT(DISTINCT user_id) AS active_users,
          COUNT(DISTINCT COALESCE(visitor_id,user_id)) AS active_visitors,
          COUNT(DISTINCT CASE WHEN user_id IS NULL THEN visitor_id END) AS guest_users
          FROM usage_events
          WHERE created_at >= ? AND event_name='page_view'
          GROUP BY date(created_at,'+9 hours') ORDER BY date ASC`).bind(since30).all(),
        db.prepare(`SELECT widget_key,
          SUM(CASE WHEN event_name='widget_view' THEN 1 ELSE 0 END) AS views,
          SUM(CASE WHEN event_name='widget_added' THEN 1 ELSE 0 END) AS adds,
          SUM(CASE WHEN event_name='widget_removed' THEN 1 ELSE 0 END) AS removes
          FROM usage_events WHERE created_at >= ? AND widget_key IS NOT NULL
          GROUP BY widget_key ORDER BY views DESC, adds DESC LIMIT 100`).bind(since30).all(),
        db.prepare(`SELECT service_key, event_name, status_code, error_code, COUNT(*) AS count
          FROM usage_events WHERE created_at >= ? AND event_name IN ('api_success','api_error')
          GROUP BY service_key, event_name, status_code, error_code
          ORDER BY count DESC LIMIT 1000`).bind(since7).all(),
        db.prepare("SELECT created_at FROM usage_events WHERE event_name='page_view' ORDER BY created_at ASC LIMIT 1").first()
      ]);
      const apiMap = new Map();
      for (const row of apiResult?.results || []) {
        const service = row.service_key || "other_api";
        if (!apiMap.has(service)) apiMap.set(service, { service_key: service, requests: 0, successes: 0, errors: 0, error_rate: 0, status_codes: {} });
        const item = apiMap.get(service);
        const count = Number(row.count || 0);
        item.requests += count;
        if (row.event_name === "api_success") item.successes += count;
        else {
          item.errors += count;
          const code = String(row.status_code || row.error_code || "unknown");
          item.status_codes[code] = (item.status_codes[code] || 0) + count;
        }
      }
      const apis = Array.from(apiMap.values()).map(item => ({
        ...item,
        error_rate: item.requests ? Math.round(item.errors / item.requests * 1000) / 10 : 0
      })).sort((a,b) => b.errors - a.errors || b.requests - a.requests);
      const summary = {
        totals: totalsResult || {},
        daily: dailyResult?.results || [],
        widgets: widgetResult?.results || [],
        apis,
        first_event: firstEvent || null
      };
      return json({ summary, source: "cloudflare-d1", aggregated: true }, 200, origin);
    }

    if (action === "usage-retention") {
      const rawUsers = Array.isArray(body.users) ? body.users : [];
      const users = rawUsers.slice(0, 20000).filter(user =>
        user && typeof user.id === "string" && UUID_RE.test(user.id) &&
        typeof user.created_at === "string" && Number.isFinite(Date.parse(user.created_at))
      ).map(user => ({ id: user.id, created_at: new Date(user.created_at).toISOString() }));
      const now = typeof body.now === "string" && Number.isFinite(Date.parse(body.now))
        ? new Date(body.now).toISOString() : new Date().toISOString();
      const trackingStart = typeof body.trackingStartedAt === "string" && Number.isFinite(Date.parse(body.trackingStartedAt))
        ? new Date(body.trackingStartedAt).toISOString() : now;
      const rowsJson = JSON.stringify(users);
      const result = await db.prepare(`WITH user_rows AS (
          SELECT json_extract(value,'$.id') AS user_id,
                 json_extract(value,'$.created_at') AS created_at
          FROM json_each(?)
        )
        SELECT
          COALESCE(SUM(CASE WHEN julianday(?) - julianday(created_at) >= 2 THEN 1 ELSE 0 END),0) AS day1_eligible,
          COALESCE(SUM(CASE WHEN julianday(?) - julianday(created_at) >= 2 AND EXISTS (
            SELECT 1 FROM usage_events e WHERE e.user_id=user_rows.user_id AND e.event_name='page_view'
              AND julianday(e.created_at) >= julianday(user_rows.created_at)+1
              AND julianday(e.created_at) < julianday(user_rows.created_at)+2
          ) THEN 1 ELSE 0 END),0) AS day1_retained,
          COALESCE(SUM(CASE WHEN julianday(?) - julianday(created_at) >= 8 THEN 1 ELSE 0 END),0) AS day7_eligible,
          COALESCE(SUM(CASE WHEN julianday(?) - julianday(created_at) >= 8 AND EXISTS (
            SELECT 1 FROM usage_events e WHERE e.user_id=user_rows.user_id AND e.event_name='page_view'
              AND julianday(e.created_at) >= julianday(user_rows.created_at)+7
              AND julianday(e.created_at) < julianday(user_rows.created_at)+8
          ) THEN 1 ELSE 0 END),0) AS day7_retained,
          COALESCE(SUM(CASE WHEN julianday(?) - julianday(created_at) >= 31 THEN 1 ELSE 0 END),0) AS day30_eligible,
          COALESCE(SUM(CASE WHEN julianday(?) - julianday(created_at) >= 31 AND EXISTS (
            SELECT 1 FROM usage_events e WHERE e.user_id=user_rows.user_id AND e.event_name='page_view'
              AND julianday(e.created_at) >= julianday(user_rows.created_at)+30
              AND julianday(e.created_at) < julianday(user_rows.created_at)+31
          ) THEN 1 ELSE 0 END),0) AS day30_retained
        FROM user_rows WHERE created_at >= ?`)
        .bind(rowsJson, now, now, now, now, now, now, trackingStart).first();
      const metric = (eligible, retained) => ({
        eligible: Number(result?.[eligible] || 0),
        retained: Number(result?.[retained] || 0),
        rate: Number(result?.[eligible] || 0)
          ? Math.round(Number(result?.[retained] || 0) / Number(result?.[eligible] || 0) * 1000) / 10 : null
      });
      return json({
        retention: {
          day1: metric("day1_eligible","day1_retained"),
          day7: metric("day7_eligible","day7_retained"),
          day30: metric("day30_eligible","day30_retained"),
          tracking_started_at: trackingStart
        },
        source: "cloudflare-d1",
        aggregated: true
      }, 200, origin);
    }

    if (action === "usage-first-page") {
      const result = await db.prepare("SELECT created_at FROM usage_events WHERE event_name = 'page_view' ORDER BY created_at ASC LIMIT 1").first();
      return json({ firstEvent: result || null, source: "cloudflare-d1" }, 200, origin);
    }

    if (action === "feature-flags-list") {
      const result = await db.prepare("SELECT key,label,description,enabled,rollout_percentage,allowed_user_ids,created_at,updated_at,updated_by FROM feature_flags ORDER BY key ASC LIMIT 500").bind().all();
      const flags = (result?.results || []).map(row => ({
        ...row,
        enabled: Number(row.enabled) === 1,
        allowed_user_ids: (() => { try { return JSON.parse(row.allowed_user_ids || "[]"); } catch (_) { return []; } })()
      }));
      return json({ flags, source: "cloudflare-d1" }, 200, origin);
    }

    if (action === "feature-flag-save") {
      const key = typeof body.key === "string" ? body.key.trim().toLowerCase() : "";
      const label = typeof body.label === "string" ? body.label.trim() : "";
      const description = typeof body.description === "string" ? body.description.trim() : "";
      const percentage = Number(body.rollout_percentage ?? 100);
      if (!/^[a-z0-9][a-z0-9_-]{1,63}$/.test(key)) return json({ error: "Invalid flag key" }, 400, origin);
      if (!label || label.length > 80) return json({ error: "Label must be 1-80 characters" }, 400, origin);
      if (description.length > 500) return json({ error: "Description is too long" }, 400, origin);
      if (!Number.isInteger(percentage) || percentage < 0 || percentage > 100) return json({ error: "Rollout must be 0-100" }, 400, origin);
      const now = new Date().toISOString();
      const existing = await db.prepare("SELECT created_at,allowed_user_ids FROM feature_flags WHERE key = ? LIMIT 1").bind(key).first();
      const allowedUserIds = Array.isArray(body.allowed_user_ids)
        ? JSON.stringify(body.allowed_user_ids.filter(id => UUID_RE.test(String(id))).slice(0, 500))
        : (existing?.allowed_user_ids || "[]");
      await db.prepare("INSERT INTO feature_flags (key,label,description,enabled,rollout_percentage,allowed_user_ids,created_at,updated_at,updated_by) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET label=excluded.label,description=excluded.description,enabled=excluded.enabled,rollout_percentage=excluded.rollout_percentage,allowed_user_ids=excluded.allowed_user_ids,updated_at=excluded.updated_at,updated_by=excluded.updated_by")
        .bind(key,label,description,body.enabled === true ? 1 : 0,percentage,allowedUserIds,existing?.created_at || now,now,auth.user.id).run();
      const saved = await db.prepare("SELECT key,label,description,enabled,rollout_percentage,allowed_user_ids,created_at,updated_at,updated_by FROM feature_flags WHERE key = ? LIMIT 1").bind(key).first();
      return json({ flag: saved ? { ...saved, enabled: Number(saved.enabled) === 1, allowed_user_ids: (() => { try { return JSON.parse(saved.allowed_user_ids || "[]"); } catch (_) { return []; } })() } : null, source: "cloudflare-d1" }, 200, origin);
    }

    if (action === "feature-flag-delete") {
      const key = typeof body.key === "string" ? body.key.trim().toLowerCase() : "";
      if (!/^[a-z0-9][a-z0-9_-]{1,63}$/.test(key)) return json({ error: "Invalid flag key" }, 400, origin);
      const existing = await db.prepare("SELECT key,label FROM feature_flags WHERE key = ? LIMIT 1").bind(key).first();
      if (!existing) return json({ error: "Feature flag not found" }, 404, origin);
      await db.prepare("DELETE FROM feature_flags WHERE key = ?").bind(key).run();
      return json({ flag: existing, source: "cloudflare-d1" }, 200, origin);
    }
    if (action === "admin-list-reports") {
      const status = typeof body.status === "string" ? body.status : "open";
      const limit = Math.max(1, Math.min(300, Number(body.limit) || 250));
      const statusFilter = status === "all" ? "" : " WHERE status = ?";
      const reportQuery = db.prepare("SELECT id,reporter_id,target_user_id,target_username,reason,details,status,admin_note,reviewed_by,reviewed_at,created_at FROM sns_user_reports" + statusFilter + " ORDER BY created_at DESC LIMIT ?");
      const reportResult = status === "all" ? await reportQuery.bind(limit).all() : await reportQuery.bind(status, limit).all();
      const reports = reportResult?.results || [];
      const profileIds = [...new Set(reports.flatMap(row => [row.reporter_id,row.target_user_id]).filter(Boolean))];
      const profiles = new Map();
      if (profileIds.length) {
        const placeholders = profileIds.map(() => "?").join(",");
        const profileResult = await db.prepare("SELECT id,username,display_name FROM profiles WHERE id IN (" + placeholders + ")").bind(...profileIds).all();
        for (const row of profileResult?.results || []) profiles.set(row.id,row);
      }
      return json({ reports: reports.map(row => ({ ...row, reporter: row.reporter_id ? profiles.get(row.reporter_id) || null : null, target: row.target_user_id ? profiles.get(row.target_user_id) || null : null })), source: "cloudflare-d1" }, 200, origin);
    }

    if (action === "admin-list-messages") {
      const limit = Math.max(1, Math.min(300, Number(body.limit) || 100));
      const scope = typeof body.serviceScope === "string" ? body.serviceScope : "";
      let sql = "SELECT id,title,body,href,audience,recipient_id,published,created_at,service_scope,portal_announcement_id FROM admin_messages";
      let values = [];
      if (scope === "sns") { sql += " WHERE service_scope IN (?,?)"; values = ["sns","both"]; }
      else if (scope === "lab") { sql += " WHERE service_scope IN (?,?)"; values = ["lab","both"]; }
      else if (scope === "both") { sql += " WHERE service_scope = ?"; values = ["both"]; }
      sql += " ORDER BY created_at DESC LIMIT ?";
      values.push(limit);
      const messageResult = await db.prepare(sql).bind(...values).all();
      const messages = messageResult?.results || [];
      const messageIds = messages.map(row => row.id);
      const recipientIds = [...new Set(messages.map(row => row.recipient_id).filter(Boolean))];
      const readCounts = new Map();
      if (messageIds.length) {
        const placeholders = messageIds.map(() => "?").join(",");
        const readResult = await db.prepare("SELECT message_id,COUNT(*) AS read_count FROM admin_message_reads WHERE message_id IN (" + placeholders + ") GROUP BY message_id").bind(...messageIds).all();
        for (const row of readResult?.results || []) readCounts.set(row.message_id,Number(row.read_count) || 0);
      }
      const profiles = new Map();
      if (recipientIds.length) {
        const placeholders = recipientIds.map(() => "?").join(",");
        const profileResult = await db.prepare("SELECT id,username,display_name FROM profiles WHERE id IN (" + placeholders + ")").bind(...recipientIds).all();
        for (const row of profileResult?.results || []) profiles.set(row.id,row);
      }
      return json({ messages: messages.map(row => ({ ...row, published: Number(row.published) === 1, read_count: readCounts.get(row.id) || 0, recipient: row.recipient_id ? profiles.get(row.recipient_id) || null : null })), source: "cloudflare-d1" }, 200, origin);
    }

    if (action === "admin-list-appeals") {
      const result = await db.prepare("SELECT id,user_id,suspension_id,subject,status,created_at,updated_at FROM account_suspension_appeals ORDER BY updated_at DESC LIMIT ?").bind(250).all();
      const appeals = result?.results || [];
      if (!appeals.length) return json({ appeals: [], source: "cloudflare-d1" }, 200, origin);
      const appealIds = appeals.map(row => row.id);
      const userIds = [...new Set(appeals.map(row => row.user_id).filter(Boolean))];
      const suspensionIds = [...new Set(appeals.map(row => row.suspension_id).filter(Boolean))];
      const [profileResult,suspensionResult,messageResult] = await Promise.all([
        userIds.length ? db.prepare("SELECT id,username,display_name FROM profiles WHERE id IN (" + userIds.map(() => "?").join(",") + ")").bind(...userIds).all() : Promise.resolve({results:[]}),
        suspensionIds.length ? db.prepare("SELECT id,starts_at,ends_at,reason,revoked_at FROM account_suspensions WHERE id IN (" + suspensionIds.map(() => "?").join(",") + ")").bind(...suspensionIds).all() : Promise.resolve({results:[]}),
        db.prepare("SELECT id,appeal_id,sender_id,sender_role,message,created_at FROM account_suspension_appeal_messages WHERE appeal_id IN (" + appealIds.map(() => "?").join(",") + ") ORDER BY created_at ASC").bind(...appealIds).all()
      ]);
      const profiles = new Map((profileResult?.results || []).map(row => [row.id,row]));
      const suspensions = new Map((suspensionResult?.results || []).map(row => [row.id,row]));
      const messages = new Map();
      for (const row of messageResult?.results || []) { if (!messages.has(row.appeal_id)) messages.set(row.appeal_id,[]); messages.get(row.appeal_id).push(row); }
      return json({ appeals: appeals.map(row => ({ ...row, profile: profiles.get(row.user_id) || null, suspension: suspensions.get(row.suspension_id) || null, messages: messages.get(row.id) || [] })), source: "cloudflare-d1" }, 200, origin);
    }

    if (action === "user-suspensions") {
      if (!Array.isArray(body.userIds) || body.userIds.length > 500) return json({ error: "ユーザー一覧の指定が正しくありません。" }, 400, origin);
      const userIds = [...new Set(body.userIds.map(value => typeof value === "string" ? value.trim() : ""))];
      if (userIds.some(id => !UUID_RE.test(id))) return json({ error: "ユーザーIDが正しくありません。" }, 400, origin);
      if (!userIds.length) return json({ suspensions: [], source: "cloudflare-d1" }, 200, origin);
      const result = await db.prepare("SELECT id,user_id,starts_at,ends_at,reason FROM account_suspensions WHERE user_id IN (" + userIds.map(() => "?").join(",") + ") AND revoked_at IS NULL AND ends_at > ? ORDER BY starts_at DESC").bind(...userIds,new Date().toISOString()).all();
      return json({ suspensions: result?.results || [], source: "cloudflare-d1" }, 200, origin);
    }
    if (action === "users") {
      if (!Array.isArray(body.userIds) || body.userIds.length > 500) {
        return json({ error: "ユーザー一覧の指定が正しくありません。" }, 400, origin);
      }
      const userIds = [...new Set(body.userIds.map(value => typeof value === "string" ? value.trim() : ""))];
      if (userIds.some(id => !UUID_RE.test(id))) return json({ error: "ユーザーIDが正しくありません。" }, 400, origin);
      if (!userIds.length) return json({ activities: [], source: "cloudflare-d1" }, 200, origin);
      const placeholders = userIds.map(() => "?").join(",");
      const result = await db.prepare(`
        SELECT user_id,last_activity_at,last_page_key,activity_source
        FROM user_last_activity
        WHERE user_id IN (${placeholders})
      `).bind(...userIds).all();
      return json({ activities: result?.results || [], source: "cloudflare-d1" }, 200, origin);
    }

    if (action === "user-errors") {
      const userId = typeof body.userId === "string" ? body.userId.trim() : "";
      if (!UUID_RE.test(userId)) return json({ error: "Invalid user ID" }, 400, origin);
      const since = new Date(Date.now() - 30 * 86400000).toISOString();
      const result = await db.prepare(`
        SELECT created_at,event_name,page_key,widget_key,service_key,status_code,error_code
        FROM usage_events
        WHERE user_id = ?
          AND event_name IN ('api_error','client_error')
          AND created_at >= ?
        ORDER BY created_at DESC
        LIMIT 100
      `).bind(userId, since).all();
      return json({ logs: result?.results || [], source: "cloudflare-d1" }, 200, origin);
    }

    return json({ error: "Unsupported activity action" }, 400, origin);
  } catch (error) {
    console.error("KURO D1 admin activity failed", error?.message || error);
    return json({ error: "ユーザー活動データを取得できませんでした。" }, 503, origin);
  }
}

async function hmacDigest(secret, value) {
  if (!value) return null;
  const key = await crypto.subtle.importKey(
    "raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const signed = await crypto.subtle.sign("HMAC", key, encoder.encode(value));
  const hex = Array.from(new Uint8Array(signed), byte => byte.toString(16).padStart(2, "0")).join("");
  // v2 marks the digest key family so legacy Supabase-keyed hashes are not
  // falsely interpreted as a changed device during the one-time cutover.
  return "v2:" + hex;
}

async function recordEvent(db, values) {
  await db.prepare(`
    INSERT INTO kuro_security_events(
      id,user_id,tool,decision,risk_score,reasons,ip_digest,device_digest,created_at,session_digest,session_id
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?)
  `).bind(
    crypto.randomUUID(), values.userId, values.tool, values.decision, values.riskScore,
    JSON.stringify(values.reasons), values.ipDigest, values.deviceDigest,
    new Date().toISOString(), values.sessionDigest, values.sessionId
  ).run();
}

async function recentEvents(db, userId, tool) {
  const result = await db.prepare(`
    SELECT decision,risk_score,ip_digest,device_digest,session_digest,created_at
    FROM kuro_security_events
    WHERE user_id = ? AND tool = ?
      AND decision IN ('allow','review','reauth')
      AND created_at >= ?
    ORDER BY created_at DESC
    LIMIT 40
  `).bind(userId, tool, new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString()).all();
  return (result?.results || []).filter(row =>
    String(row.ip_digest || "").startsWith("v2:") ||
    String(row.device_digest || "").startsWith("v2:") ||
    String(row.session_digest || "").startsWith("v2:")
  );
}

async function decideAccess(db, env, request, user, claims, tool) {
  const origin = request.headers.get("Origin");
  if (claims.is_anonymous === true || user.is_anonymous === true) {
    await recordEvent(db, {
      userId:user.id,tool,decision:"deny",riskScore:100,
      reasons:["匿名セッションは管理ツールにアクセスできません。"],
      ipDigest:null,deviceDigest:null,sessionDigest:null,sessionId:null
    });
    return json({allowed:false,decision:"deny",risk_score:100,message:"KUROアカウントでログインしてください。"},200,origin);
  }

  const permission = await getToolRole(db, tool, user.id, env);
  if (!canAccessAdminTool(permission, tool)) {
    await recordEvent(db, {
      userId:user.id,tool,decision:"deny",riskScore:100,
      reasons:["必要な管理権限または専用メンバー権限がありません。"],
      ipDigest:null,deviceDigest:null,sessionDigest:null,sessionId:null
    });
    return json({
      allowed:false,decision:"deny",risk_score:100,
      message:tool==="shop-studio"?"Shop Studioの利用権限がありません。":"このアカウントには管理者権限がありません。"
    },200,origin);
  }

  const secret = String(env?.IP_BAN_EDGE_KEY || "");
  if (secret.length < 32) {
    return json({allowed:false,decision:"error",message:"セキュリティ検証の鍵を確認できません。"},503,origin);
  }
  const rawIp = request.headers.get("cf-connecting-ip") || request.headers.get("x-real-ip") || "";
  const userAgent = (request.headers.get("user-agent") || "").slice(0,500);
  const deviceMaterial = [
    userAgent,
    request.headers.get("sec-ch-ua-platform") || "",
    request.headers.get("accept-language") || ""
  ].join("|");
  const ipDigest = await hmacDigest(secret,rawIp);
  const deviceDigest = await hmacDigest(secret,deviceMaterial);
  const sessionId = typeof claims.session_id === "string" ? claims.session_id : "";
  const sessionDigest = await hmacDigest(secret,sessionId);
  const previous = await recentEvents(db,user.id,tool);
  const sameSession = sessionDigest ? previous.find(row => row.session_digest === sessionDigest) : null;

  if (sameSession && sameSession.ip_digest === ipDigest && sameSession.device_digest === deviceDigest) {
    const age = Date.now() - new Date(String(sameSession.created_at)).getTime();
    if (age >= 0 && age < 10 * 60 * 1000 && ["allow","review"].includes(String(sameSession.decision))) {
      const review = sameSession.decision === "review";
      return json({
        allowed:true,decision:review?"review":"allow",risk_score:Number(sameSession.risk_score||0),
        message:review?"接続環境に変化があります。アクセスは許可されています。":"セキュリティ検証済みです。"
      },200,origin);
    }
  }

  const reasons = [];
  let riskScore = 0;
  const changedIp = previous.length > 0 && Boolean(ipDigest) && !previous.some(row => row.ip_digest === ipDigest);
  const changedDevice = previous.length > 0 && Boolean(deviceDigest) && !previous.some(row => row.device_digest === deviceDigest);
  if (changedIp) { riskScore += 25; reasons.push("以前と異なる接続元を検知しました。"); }
  if (changedDevice) { riskScore += 20; reasons.push("以前と異なる端末環境を検知しました。"); }
  if (!userAgent) { riskScore += 10; reasons.push("ブラウザー情報を取得できませんでした。"); }

  const automatedClient = /(curl\/|python-requests|wget\/|httpie\/|postmanruntime)/i.test(userAgent);
  if (automatedClient) { riskScore += 55; reasons.push("一般的なブラウザーではない接続形式を検知しました。"); }
  const authTime = Number(claims.auth_time || claims.iat || 0);
  const authAgeSeconds = authTime > 0 ? Math.max(0,Math.floor(Date.now()/1000)-authTime) : 0;
  if (authAgeSeconds > 12*60*60) { riskScore += 35; reasons.push("最後の本人認証から12時間以上経過しています。"); }
  riskScore = Math.min(100,riskScore);

  let decision="allow",allowed=true,message="セキュリティ検証に合格しました。";
  if (automatedClient && riskScore >= 55) {
    decision="block";allowed=false;message="安全性を確認できない接続形式のため、管理ツールへのアクセスを停止しました。";
  } else if (changedIp || changedDevice || authAgeSeconds > 12*60*60) {
    decision="reauth";allowed=false;message="セキュリティ確認のため、いったんログアウトして再ログインしてください。";
  } else if (riskScore >= 20) {
    decision="review";message="接続環境の変化を検知しました。追加記録を行ったうえでアクセスを許可しました。";
  }
  if (!reasons.length) reasons.push("認証情報・管理権限・通常の接続状態を確認しました。");
  await recordEvent(db,{
    userId:user.id,tool,decision,riskScore,reasons,ipDigest,deviceDigest,sessionDigest,
    sessionId:sessionId && UUID_RE.test(sessionId) ? sessionId : null
  });
  return json({allowed,decision,risk_score:riskScore,message},200,origin);
}

export async function handleKuroD1SecurityGate(request, env) {
  const origin = request.headers.get("Origin");
  if (request.method === "OPTIONS") return new Response(null,{status:204,headers:json({},204,origin).headers});
  if (request.method !== "POST") return json({error:"Method not allowed"},405,origin);
  if (!origin || !ALLOWED_ORIGINS.has(origin)) return json({error:"Origin not allowed"},403,origin);
  const auth = await authenticate(request);
  if (auth.error) return auth.error;
  const db = env?.KURO_ADMIN_DB;
  if (!db) return json({allowed:false,decision:"error",message:"Cloudflare D1に接続できません。"},503,origin);

  let body;
  try {
    const raw=await request.text();
    if (new TextEncoder().encode(raw).byteLength>4096) return json({error:"Request too large"},413,origin);
    body=raw?JSON.parse(raw):{};
  } catch (_) {
    return json({error:"Invalid JSON body"},400,origin);
  }
  if (!body || typeof body!=="object" || Array.isArray(body)) return json({error:"Invalid JSON body"},400,origin);
  const action=typeof body.action==="string"?body.action:"check";
  const tool=typeof body.tool==="string"?body.tool:"";
  if (!TOOL_NAMES.has(tool)) return json({error:"保護対象の指定が正しくありません。"},400,origin);

  try {
    if (action==="events") {
      if (tool!=="security-monitor") return json({error:"この操作は許可されていません。"},403,origin);
      const permission=await getToolRole(db,tool,auth.user.id,env);
      if (!canAccessAdminTool(permission,tool)) return json({error:"このアカウントの階級ではセキュリティ監視を利用できません。"},403,origin);
      const result=await db.prepare("SELECT id,user_id,tool,decision,risk_score,reasons,created_at FROM kuro_security_events ORDER BY created_at DESC LIMIT 100").all();
      const events=(result?.results||[]).map(row=>({...row,reasons:(()=>{try{return JSON.parse(row.reasons||"[]")}catch(_){return []}})()}));
      return json({allowed:true,events,source:"cloudflare-d1"},200,origin);
    }
    if (action!=="check") return json({error:"操作が正しくありません。"},400,origin);
    return await decideAccess(db,env,request,auth.user,auth.claims,tool);
  } catch (error) {
    console.error("KURO D1 Security Gate failed",error?.message||error);
    return json({allowed:false,decision:"error",message:"セキュリティ検証を完了できませんでした。安全のためアクセスを停止しました。"},503,origin);
  }
}
