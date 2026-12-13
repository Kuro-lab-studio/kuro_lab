import { handleKuroD1AdminCheck } from "./kuro-security-d1.js";

import { getKuroMarketAuthDb } from "./kuro-market-turso-db.js";

// Cloudflare Workers Web Crypto rejects PBKDF2 iteration counts above 100,000.
const PASSWORD_ITERATIONS = 100000;
const PASSWORD_MIN = 10;
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 8;
const ALLOWED_ORIGINS = new Set([
  "https://kurolab.cc.cd",
  "https://www.kurolab.cc.cd",
  "https://admin.kurolab.cc.cd"
]);
const encoder = new TextEncoder();

function json(body, status = 200, origin = null) {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Pragma": "no-cache",
    "Vary": "Origin"
  };
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Headers"] = "authorization, content-type, accept";
    headers["Access-Control-Allow-Methods"] = "POST, OPTIONS";
  }
  return new Response(JSON.stringify(body), { status, headers });
}
function toBase64(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}
function fromBase64(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
function base64Url(bytes) {
  return toBase64(bytes).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}
async function sha256(value) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
}
async function derivePassword(password, salt, iterations = PASSWORD_ITERATIONS) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    key,
    256
  );
  return new Uint8Array(bits);
}
function constantTimeEqual(left, right) {
  if (!(left instanceof Uint8Array) || !(right instanceof Uint8Array) || left.length !== right.length) return false;
  let mismatch = 0;
  for (let i = 0; i < left.length; i++) mismatch |= left[i] ^ right[i];
  return mismatch === 0;
}
function validSymbol(value) {
  return typeof value === "string" && /^[A-Z0-9]{2,6}$/.test(value);
}
function validPassword(value) {
  return typeof value === "string" && value.length >= PASSWORD_MIN && value.length <= 128;
}
async function ensureSchema(db) {
  await db.prepare(`CREATE TABLE IF NOT EXISTS market_company_credentials (
    company_symbol TEXT PRIMARY KEY,
    password_salt TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    password_iterations INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    updated_by TEXT NOT NULL
  )`).run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS market_company_sessions (
    token_hash TEXT PRIMARY KEY,
    company_symbol TEXT NOT NULL,
    user_id TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  )`).run();
  await db.prepare(`CREATE INDEX IF NOT EXISTS idx_market_company_sessions_lookup
    ON market_company_sessions(company_symbol, user_id, expires_at)`).run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS market_company_auth_attempts (
    company_symbol TEXT NOT NULL,
    user_id TEXT NOT NULL,
    fail_count INTEGER NOT NULL,
    window_started_at INTEGER NOT NULL,
    blocked_until INTEGER,
    PRIMARY KEY(company_symbol, user_id)
  )`).run();
}
async function authenticateAdmin(request, env) {
  const checkRequest = new Request(request.url, { method: "GET", headers: request.headers });
  const response = await handleKuroD1AdminCheck(checkRequest, env);
  if (!response.ok) return { response };
  const result = await response.json().catch(() => null);
  const role = String(result?.role || "").trim().toLowerCase();
  if (!result || result.isAdmin !== true || !result.userId || !["admin", "owner"].includes(role)) {
    return { response: json({ error: "KUROADMINで管理者以上に設定されたアカウントが必要です。" }, 403, request.headers.get("Origin")) };
  }
  return { userId: result.userId, role };
}
async function findCredential(db, symbol) {
  return db.prepare(
    "SELECT company_symbol,password_salt,password_hash,password_iterations FROM market_company_credentials WHERE company_symbol = ? LIMIT 1"
  ).bind(symbol).first();
}
async function verifyPassword(row, password) {
  if (!row || typeof password !== "string") return false;
  const derived = await derivePassword(password, fromBase64(row.password_salt), Number(row.password_iterations) || PASSWORD_ITERATIONS);
  return constantTimeEqual(derived, fromBase64(row.password_hash));
}
async function checkRateLimit(db, symbol, userId) {
  const row = await db.prepare(
    "SELECT fail_count,window_started_at,blocked_until FROM market_company_auth_attempts WHERE company_symbol = ? AND user_id = ? LIMIT 1"
  ).bind(symbol, userId).first();
  const now = Date.now();
  return row?.blocked_until && Number(row.blocked_until) > now
    ? { blocked: true, retryAfterSeconds: Math.ceil((Number(row.blocked_until) - now) / 1000) }
    : { blocked: false, row };
}
async function recordFailure(db, symbol, userId, previous) {
  const now = Date.now();
  const stillInWindow = previous && now - Number(previous.window_started_at) < ATTEMPT_WINDOW_MS;
  const count = stillInWindow ? Number(previous.fail_count || 0) + 1 : 1;
  const started = stillInWindow ? Number(previous.window_started_at) : now;
  const blockedUntil = count >= MAX_ATTEMPTS ? now + ATTEMPT_WINDOW_MS : null;
  await db.prepare(`INSERT INTO market_company_auth_attempts
    (company_symbol,user_id,fail_count,window_started_at,blocked_until)
    VALUES(?,?,?,?,?)
    ON CONFLICT(company_symbol,user_id) DO UPDATE SET
      fail_count=excluded.fail_count,
      window_started_at=excluded.window_started_at,
      blocked_until=excluded.blocked_until`)
    .bind(symbol, userId, count, started, blockedUntil).run();
}
async function clearFailures(db, symbol, userId) {
  await db.prepare("DELETE FROM market_company_auth_attempts WHERE company_symbol = ? AND user_id = ?")
    .bind(symbol, userId).run();
}
async function createCompanySession(db, symbol, userId) {
  const now = Date.now();
  const token = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  const tokenHash = toBase64(await sha256(token));
  const expiresAt = now + SESSION_TTL_MS;
  await db.prepare("DELETE FROM market_company_sessions WHERE expires_at <= ?").bind(now).run();
  await db.prepare(`INSERT INTO market_company_sessions(token_hash,company_symbol,user_id,expires_at,created_at)
    VALUES(?,?,?,?,?)`).bind(tokenHash, symbol, userId, expiresAt, now).run();
  return { token, expiresAt: new Date(expiresAt).toISOString() };
}
async function requireCompanySession(db, symbol, userId, token) {
  if (typeof token !== "string" || token.length < 30 || token.length > 256) return null;
  const tokenHash = toBase64(await sha256(token));
  return db.prepare(`SELECT token_hash,company_symbol,user_id,expires_at
    FROM market_company_sessions
    WHERE token_hash = ? AND company_symbol = ? AND user_id = ? AND expires_at > ?
    LIMIT 1`).bind(tokenHash, symbol, userId, Date.now()).first();
}

export async function handleKuroMarketCompanyAuth(request, env) {
  const origin = request.headers.get("Origin");
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: json({}, 204, origin).headers });
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405, origin);
  if (!origin || !ALLOWED_ORIGINS.has(origin)) return json({ error: "Origin not allowed" }, 403, origin);

  const auth = await authenticateAdmin(request, env);
  if (auth.response) return auth.response;
  const db = await getKuroMarketAuthDb(env);
  if (!db) return json({ error: "会社ログイン用のデータベースに接続できません。" }, 503, origin);

  try {
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > 8192) return json({ error: "Request too large" }, 413, origin);
    let body;
    try { body = raw ? JSON.parse(raw) : {}; }
    catch (_) { return json({ error: "Invalid JSON body" }, 400, origin); }
    if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "Invalid JSON body" }, 400, origin);

    const symbol = typeof body.symbol === "string" ? body.symbol.trim().toUpperCase() : "";
    const action = typeof body.action === "string" ? body.action : "";
    if (!validSymbol(symbol)) return json({ error: "企業コードが正しくありません。" }, 400, origin);
    if (!["status", "initialize", "verify", "session", "change", "logout"].includes(action)) {
      return json({ error: "未対応の操作です。" }, 400, origin);
    }

    await ensureSchema(db);
    const credential = await findCredential(db, symbol);

    if (action === "status") {
      return json({ configured: Boolean(credential), passwordMinLength: PASSWORD_MIN }, 200, origin);
    }

    if (action === "initialize") {
      if (credential) return json({ error: "この会社には既に会社パスワードが設定されています。", code: "already_configured" }, 409, origin);
      if (!validPassword(body.password)) return json({ error: `会社パスワードは${PASSWORD_MIN}〜128文字で設定してください。` }, 400, origin);
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const derived = await derivePassword(body.password, salt);
      const now = Date.now();
      await db.prepare(`INSERT INTO market_company_credentials
        (company_symbol,password_salt,password_hash,password_iterations,created_at,updated_at,updated_by)
        VALUES(?,?,?,?,?,?,?)`)
        .bind(symbol, toBase64(salt), toBase64(derived), PASSWORD_ITERATIONS, now, now, auth.userId).run();
      const session = await createCompanySession(db, symbol, auth.userId);
      return json({ ok: true, companySessionToken: session.token, expiresAt: session.expiresAt }, 200, origin);
    }

    const rate = await checkRateLimit(db, symbol, auth.userId);
    if (rate.blocked) {
      return json({ error: "会社パスワードの試行回数が上限に達しました。時間をおいて再試行してください。", retryAfterSeconds: rate.retryAfterSeconds }, 429, origin);
    }

    if (action === "verify") {
      if (!credential) return json({ error: "この会社の会社パスワードは未設定です。初回設定を行ってください。", code: "password_not_set" }, 409, origin);
      const ok = await verifyPassword(credential, body.password);
      if (!ok) {
        await recordFailure(db, symbol, auth.userId, rate.row);
        return json({ error: "会社パスワードが正しくありません。" }, 401, origin);
      }
      await clearFailures(db, symbol, auth.userId);
      const session = await createCompanySession(db, symbol, auth.userId);
      return json({ ok: true, companySessionToken: session.token, expiresAt: session.expiresAt }, 200, origin);
    }

    if (action === "session") {
      const session = await requireCompanySession(db, symbol, auth.userId, body.companySessionToken);
      if (!session) return json({ error: "会社ログインの有効期限が切れました。会社パスワードをもう一度入力してください。", code: "company_session_expired" }, 401, origin);
      return json({ ok: true, expiresAt: new Date(Number(session.expires_at)).toISOString() }, 200, origin);
    }

    if (action === "change") {
      const session = await requireCompanySession(db, symbol, auth.userId, body.companySessionToken);
      if (!session) return json({ error: "会社ログインを確認できません。会社パスワードをもう一度入力してください。", code: "company_session_required" }, 401, origin);
      if (!credential) return json({ error: "会社パスワードが未設定です。" }, 409, origin);
      if (!validPassword(body.newPassword)) return json({ error: `新しい会社パスワードは${PASSWORD_MIN}〜128文字で設定してください。` }, 400, origin);
      const ok = await verifyPassword(credential, body.currentPassword);
      if (!ok) {
        await recordFailure(db, symbol, auth.userId, rate.row);
        return json({ error: "現在の会社パスワードが正しくありません。" }, 401, origin);
      }
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const derived = await derivePassword(body.newPassword, salt);
      const now = Date.now();
      await db.prepare(`UPDATE market_company_credentials
        SET password_salt = ?,password_hash = ?,password_iterations = ?,updated_at = ?,updated_by = ?
        WHERE company_symbol = ?`)
        .bind(toBase64(salt), toBase64(derived), PASSWORD_ITERATIONS, now, auth.userId, symbol).run();
      await db.prepare("DELETE FROM market_company_sessions WHERE company_symbol = ?").bind(symbol).run();
      await clearFailures(db, symbol, auth.userId);
      const newSession = await createCompanySession(db, symbol, auth.userId);
      return json({ ok: true, companySessionToken: newSession.token, expiresAt: newSession.expiresAt }, 200, origin);
    }

    if (action === "logout") {
      const token = typeof body.companySessionToken === "string" ? body.companySessionToken : "";
      if (token) {
        const tokenHash = toBase64(await sha256(token));
        await db.prepare("DELETE FROM market_company_sessions WHERE token_hash = ? AND company_symbol = ? AND user_id = ?")
          .bind(tokenHash, symbol, auth.userId).run();
      }
      return json({ ok: true }, 200, origin);
    }
    return json({ error: "未対応の操作です。" }, 400, origin);
  } catch (error) {
    console.error("KURO Market company auth failed", error?.message || error);
    return json({ error: "会社ログインを処理できませんでした。" }, 503, origin);
  }
}
