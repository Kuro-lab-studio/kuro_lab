import { readOwnAccountSuspension } from "./kuro-account-authority.js";
const SUPABASE_URL = "https://cprvpphlfpmiegjiutjn.supabase.co";
const SUPABASE_KEY = "sb_publishable_BYPUfB0lrh26jV8_6ZQnpQ_wfAKOVyn";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PRESENCE_TTL_SECONDS = 75;
const MATCH_QUEUE_TTL_SECONDS = 45;

class KuroGameActivityError extends Error {
  constructor(status, message, code = "KURO_GAME_ACTIVITY_ERROR") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    }
  });
}

function stringValue(value, max = 100) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function gameIdFrom(value) {
  const gameId = stringValue(value, 50);
  if (!UUID_RE.test(gameId)) {
    throw new KuroGameActivityError(400, "有効なgameIdを指定してください。", "INVALID_GAME_ID");
  }
  return gameId;
}

function sessionIdFrom(value) {
  const sessionId = stringValue(value, 50);
  if (!UUID_RE.test(sessionId)) {
    throw new KuroGameActivityError(400, "プレイセッションIDが正しくありません。", "INVALID_SESSION_ID");
  }
  return sessionId;
}

async function getOptionalUser(request) {
  const token = (request.headers.get("authorization") || "").match(/^Bearer\s+(.+)$/i)?.[1]?.trim() || "";
  if (!token || token.length > 8192 || token.split(".").length !== 3) return { user: null, token: "" };

  try {
    const response = await fetch(SUPABASE_URL + "/auth/v1/user", {
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: "Bearer " + token,
        Accept: "application/json"
      },
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) return { user: null, token: "" };
    const user = await response.json();
    if (!user || user.is_anonymous === true || !UUID_RE.test(String(user.id || ""))) {
      return { user: null, token: "" };
    }
    return { user, token };
  } catch (_) {
    // Match the legacy optional-session behavior: an invalid or unavailable
    // session is treated as guest presence; no client-supplied user ID is used.
    return { user: null, token: "" };
  }
}

async function ensureActiveAccount(token, userId) {
  try {
    const suspension = await readOwnAccountSuspension(token, userId);
    if (suspension) {
      throw new KuroGameActivityError(403, "このアカウントは一時停止中のため、ゲームへの参加はできません。", "ACCOUNT_SUSPENDED");
    }
  } catch (error) {
    if (Number(error?.status) === 403 || error instanceof KuroGameActivityError) throw error;
    throw new KuroGameActivityError(503, "アカウントの利用状態を確認できません。時間をおいて再度お試しください。", "SUSPENSION_CHECK_FAILED");
  }
}

async function trackAccountActivity(db, userId) {
  if (!db || !UUID_RE.test(String(userId || ""))) {
    throw new KuroGameActivityError(503, "ユーザーの最終活動時刻を保存できませんでした。", "ACTIVITY_DB_UNAVAILABLE");
  }
  const now = new Date().toISOString();
  try {
    await db.prepare(`
      INSERT INTO user_last_activity (
        user_id,last_activity_at,last_page_key,activity_source,updated_at
      ) VALUES (?,?,?,?,?)
      ON CONFLICT(user_id) DO UPDATE SET
        last_activity_at = excluded.last_activity_at,
        last_page_key = excluded.last_page_key,
        activity_source = excluded.activity_source,
        updated_at = excluded.updated_at
      WHERE excluded.last_activity_at >= user_last_activity.last_activity_at
    `).bind(userId, now, "games", "games", now).run();
  } catch (error) {
    console.error("[KURO D1 game activity] account activity write failed", error?.message || error);
    throw new KuroGameActivityError(503, "ユーザーの最終活動時刻を保存できませんでした。", "ACTIVITY_TRACKING_FAILED");
  }
}

async function heartbeat(request, body, env) {
  const gameId = gameIdFrom(body.gameId);
  const { user, token } = await getOptionalUser(request);
  const guestId = user ? null : sessionIdFrom(body.clientSessionId);
  if (user) await ensureActiveAccount(token, user.id);

  const game = await env?.KURO_GAME_DATA_DB?.prepare(
    "SELECT id FROM game_studio_games WHERE id = ? AND status = 'published' LIMIT 1"
  ).bind(gameId).first();
  if (!game) {
    throw new KuroGameActivityError(404, "公開中のゲームが見つかりません。", "PUBLISHED_GAME_NOT_FOUND");
  }

  const status = body.status === "waiting" ? "waiting" : "playing";
  const allowedOpponentTypes = new Set(["human", "bot", "solo", "unknown"]);
  const opponentType = allowedOpponentTypes.has(String(body.opponentType))
    ? String(body.opponentType)
    : "unknown";
  const presenceKey = user
    ? "user:" + user.id + ":" + gameId
    : "guest:" + guestId + ":" + gameId;
  const now = new Date().toISOString();
  const onlineDb = env?.KURO_GAME_ONLINE_DB;
  if (!onlineDb) {
    throw new KuroGameActivityError(503, "Cloudflare D1に接続できません。", "GAME_ONLINE_DB_UNAVAILABLE");
  }

  try {
    await onlineDb.prepare(`
      INSERT INTO game_activity_presence (
        presence_key, game_id, user_id, guest_id, status, opponent_type, last_seen_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(presence_key) DO UPDATE SET
        game_id = excluded.game_id,
        user_id = excluded.user_id,
        guest_id = excluded.guest_id,
        status = excluded.status,
        opponent_type = excluded.opponent_type,
        last_seen_at = excluded.last_seen_at
    `).bind(
      presenceKey, gameId, user?.id ?? null, guestId, status, opponentType, now, now
    ).run();
  } catch (error) {
    console.error("[KURO D1 game activity] heartbeat upsert failed", error?.message || error);
    throw new KuroGameActivityError(503, "プレイ状況を更新できませんでした。", "PRESENCE_WRITE_FAILED");
  }

  if (user) await trackAccountActivity(env?.KURO_ADMIN_DB, user.id);

  return {
    ok: true,
    status,
    expiresInSeconds: PRESENCE_TTL_SECONDS,
    source: "cloudflare-d1"
  };
}

export function buildKuroGameActivitySummary(gameRows, presenceRows, legacyQueueRows, nativeQueueRows, generatedAt = new Date().toISOString()) {
  const games = Array.isArray(gameRows) ? gameRows : [];
  const presence = Array.isArray(presenceRows) ? presenceRows : [];
  const legacyQueue = Array.isArray(legacyQueueRows) ? legacyQueueRows : [];
  const nativeQueue = Array.isArray(nativeQueueRows) ? nativeQueueRows : [];
  const publishedIds = new Set(games.map(game => String(game.id)));
  const counts = new Map();

  const ensure = gameId => {
    let value = counts.get(gameId);
    if (!value) {
      value = { humans: new Set(), playing: new Set(), waiting: new Set(), bots: new Set() };
      counts.set(gameId, value);
    }
    return value;
  };

  const allHumans = new Set();
  const allPlaying = new Set();
  const allWaiting = new Set();
  const allBots = new Set();

  for (const row of presence) {
    const identity = row.user_id ? "u:" + row.user_id : row.guest_id ? "g:" + row.guest_id : "";
    const gameId = String(row.game_id || "");
    if (!identity || !publishedIds.has(gameId)) continue;
    const gameCounts = ensure(gameId);
    gameCounts.humans.add(identity);
    allHumans.add(identity);
    if (row.status === "waiting") {
      gameCounts.waiting.add(identity);
      allWaiting.add(identity);
    } else {
      gameCounts.playing.add(identity);
      allPlaying.add(identity);
      if (row.opponent_type === "bot") {
        gameCounts.bots.add(identity);
        allBots.add(identity);
      }
    }
  }

  // Legacy matchmaking rows remain readable during the transition. D1-native
  // queue rows supplement them; Set-based identities prevent double counting.
  for (const row of [...legacyQueue, ...nativeQueue]) {
    const gameId = String(row.game_id || "");
    const userId = String(row.user_id || "");
    if (!publishedIds.has(gameId) || !userId) continue;
    const identity = "u:" + userId;
    const gameCounts = ensure(gameId);
    gameCounts.humans.add(identity);
    allHumans.add(identity);
    if (!gameCounts.playing.has(identity)) {
      gameCounts.waiting.add(identity);
      allWaiting.add(identity);
    }
  }

  return {
    generatedAt,
    expiresInSeconds: PRESENCE_TTL_SECONDS,
    totals: {
      humanPlayers: allHumans.size,
      playing: allPlaying.size,
      waiting: allWaiting.size,
      botMatches: allBots.size
    },
    games: games.map(game => {
      const value = counts.get(String(game.id));
      return {
        id: game.id,
        title: game.title,
        category: game.category,
        icon: game.icon || "",
        humanPlayers: value?.humans.size ?? 0,
        playing: value?.playing.size ?? 0,
        waiting: value?.waiting.size ?? 0,
        botMatches: value?.bots.size ?? 0
      };
    })
  };
}

async function summary(env) {
  const onlineDb = env?.KURO_GAME_ONLINE_DB;
  const gameDb = env?.KURO_GAME_DATA_DB;
  if (!onlineDb || !gameDb) {
    throw new KuroGameActivityError(503, "プレイ状況データベースに接続できません。", "ACTIVITY_DB_UNAVAILABLE");
  }

  const now = Date.now();
  const cutoff = new Date(now - PRESENCE_TTL_SECONDS * 1000).toISOString();
  const queueCutoff = new Date(now - MATCH_QUEUE_TTL_SECONDS * 1000).toISOString();

  try {
    await onlineDb.prepare("DELETE FROM game_activity_presence WHERE datetime(last_seen_at) < datetime(?)")
      .bind(cutoff).run();

    const [gameResult, presenceResult, legacyQueueResult, nativeQueueResult] = await Promise.all([
      gameDb.prepare(`
        SELECT id, title, category, icon
        FROM game_studio_games
        WHERE status = 'published'
        ORDER BY published_at DESC
        LIMIT 100
      `).all(),
      onlineDb.prepare(`
        SELECT game_id, user_id, guest_id, status, opponent_type, last_seen_at
        FROM game_activity_presence
        WHERE datetime(last_seen_at) >= datetime(?)
        LIMIT 10000
      `).bind(cutoff).all(),
      onlineDb.prepare(`
        SELECT game_id, user_id, status, last_seen_at
        FROM game_online_matchmaking
        WHERE status = 'waiting' AND datetime(last_seen_at) >= datetime(?)
        LIMIT 10000
      `).bind(queueCutoff).all(),
      onlineDb.prepare(`
        SELECT game_id, user_id, status, last_seen_at
        FROM kuro_d1_matchmaking_queue
        WHERE status = 'waiting' AND datetime(last_seen_at) >= datetime(?)
        LIMIT 10000
      `).bind(queueCutoff).all()
    ]);

    return buildKuroGameActivitySummary(
      gameResult?.results || [],
      presenceResult?.results || [],
      legacyQueueResult?.results || [],
      nativeQueueResult?.results || []
    );
  } catch (error) {
    console.error("[KURO D1 game activity] summary query failed", error?.message || error);
    throw new KuroGameActivityError(503, "プレイ状況を取得できませんでした。", "ACTIVITY_SUMMARY_FAILED");
  }
}

export async function handleKuroD1GameActivity(request, env) {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  if (request.method !== "POST") return json({ error: "POSTで呼び出してください。", code: "METHOD_NOT_ALLOWED" }, 405);

  const declaredLength = Number(request.headers.get("content-length") || 0);
  if (Number.isFinite(declaredLength) && declaredLength > 8192) {
    return json({ error: "リクエストが大きすぎます。", code: "REQUEST_TOO_LARGE" }, 413);
  }

  let body;
  try {
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > 8192) {
      return json({ error: "リクエストが大きすぎます。", code: "REQUEST_TOO_LARGE" }, 413);
    }
    body = raw ? JSON.parse(raw) : null;
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("invalid body");
  } catch (_) {
    return json({ error: "JSON形式のリクエストを送信してください。", code: "INVALID_JSON" }, 400);
  }

  try {
    const action = stringValue(body.action, 40);
    if (action === "heartbeat") return json(await heartbeat(request, body, env));
    if (action === "summary") return json(await summary(env));
    return json({ error: "未対応のactionです。", code: "UNSUPPORTED_ACTION" }, 400);
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) console.error("[KURO D1 game activity]", error?.message || error);
    return json({
      error: error instanceof Error ? error.message : "予期しないエラーが発生しました。",
      code: error?.code || "KURO_GAME_ACTIVITY_FAILED"
    }, status);
  }
}
