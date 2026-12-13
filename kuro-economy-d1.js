import { handleKuroD1SecurityGate } from "./kuro-security-d1.js";
import { readOwnAccountSuspension } from "./kuro-account-authority.js";
import { handleKuroD1StoreStudioAction, KURO_D1_STORE_STUDIO_ACTIONS } from "./kuro-store-studio-d1.js";
import { sendKuroD1PushForNotification, shouldAutoPushKuroSnsNotification } from "./kuro-push-d1.js";
const SUPABASE_URL = "https://cprvpphlfpmiegjiutjn.supabase.co";
const SUPABASE_KEY = "sb_publishable_BYPUfB0lrh26jV8_6ZQnpQ_wfAKOVyn";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

class KuroEconomyError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function response(body, status = 200, origin = null) {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  };
  if (origin === "https://kurolab.cc.cd" || origin === "https://admin.kurolab.cc.cd") {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Vary"] = "Origin";
  }
  return new Response(JSON.stringify(body), { status, headers });
}

function uuid() {
  return crypto.randomUUID();
}

function isoNow() {
  return new Date().toISOString();
}

async function authenticate(request, db, env, options = {}) {
  const authorization = request.headers.get("Authorization") || "";
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  const token = match?.[1] || "";
  if (!token || token.length > 8192 || token.split(".").length !== 3) {
    throw new KuroEconomyError(401, "ログイン状態を確認できません。再ログインしてください。");
  }

  const authResponse = await fetch(SUPABASE_URL + "/auth/v1/user", {
    headers: {
      "apikey": SUPABASE_KEY,
      "Authorization": "Bearer " + token,
      "Accept": "application/json"
    },
    signal: AbortSignal.timeout(8000)
  });
  if (!authResponse.ok) {
    throw new KuroEconomyError(401, "ログイン状態を確認できません。再ログインしてください。");
  }
  const user = await authResponse.json();
  if (!user || typeof user.id !== "string" || !UUID_RE.test(user.id) || user.is_anonymous === true) {
    throw new KuroEconomyError(401, "KUROアカウントでログインしてください。");
  }

  const suspension = await readOwnAccountSuspension(token, user.id);
  if (suspension && !options.allowSuspended) {
    throw new KuroEconomyError(403, "このアカウントは一時停止中のため、経済機能を利用できません。");
  }

  if (options.adminTool) {
    // admin-console has already passed the browser-facing KURO Security Gate
    // and re-validates the caller's Supabase JWT and D1 admin role for every
    // privileged action. This hop is server-to-server, so replaying the
    // browser risk check here would compare the Supabase Edge Runtime's IP /
    // user-agent with the administrator's browser and incorrectly reject it.
    // Re-check the authoritative D1 role here instead of trusting a header
    // forwarded by the Edge Function.
    const adminDb = env?.KURO_ADMIN_DB;
    if (!adminDb) {
      throw new KuroEconomyError(503, "Cloudflare D1の管理者権限を確認できません。");
    }
    let adminRole;
    try {
      adminRole = await adminDb.prepare(
        "SELECT user_id, role FROM admin_users WHERE user_id = ? LIMIT 1"
      ).bind(user.id).first();
    } catch (_) {
      throw new KuroEconomyError(503, "Cloudflare D1の管理者権限を確認できません。");
    }
    if (!adminRole) {
      throw new KuroEconomyError(403, "このアカウントには管理者権限がありません。");
    }
  } else if (options.studioTool) {
    const origin = "https://kurolab.cc.cd";
    let gateResponse;
    try {
      const gateHeaders = new Headers(request.headers);
      gateHeaders.set("Authorization", "Bearer " + token);
      gateHeaders.set("Origin", origin);
      gateHeaders.set("Content-Type", "application/json");
      const gateRequest = new Request("https://kurolab.cc.cd/api/kuro-d1/security-gate", {
        method: "POST", headers: gateHeaders, body: JSON.stringify({ action: "check", tool: "shop-studio" })
      });
      gateResponse = await handleKuroD1SecurityGate(gateRequest, env);
    } catch (_) {
      throw new KuroEconomyError(503, "KURO Security Gateに接続できません。");
    }
    const gate = await gateResponse.json().catch(() => ({}));
    if (!gateResponse.ok || gate?.allowed !== true) {
      throw new KuroEconomyError(gateResponse.status >= 500 ? 503 : (gateResponse.status === 401 ? 401 : 403),
        gate?.message || "KURO Security Gateでアクセスが拒否されました。");
    }
  }

  return { id: user.id, token };
}

function rows(result) {
  return Array.isArray(result?.results) ? result.results : [];
}

async function getAll(statement) {
  return rows(await statement.all());
}

async function requireDb(env, bindingName = "KURO_STORE_DB") {
  const db = env?.[bindingName];
  if (!db) throw new KuroEconomyError(503, "Cloudflare D1に接続できません（" + bindingName + "）。");
  return db;
}

const ADMIN_WRITE_ACTIONS = new Set([
  "save_level_settings", "save_level_game_reward", "save_level_thresholds",
  "save_level_coin_rewards", "adjust_level_xp", "update_coin_reward", "adjust_coin_balance",
  "save_store_item", "deactivate_store_item"
]);
const STORE_WRITE_ACTIONS = new Set(["claim_free", "purchase", "discard_item", "equip"]);
const STORE_STUDIO_WRITE_ACTIONS = new Set([
  "studio_save_draft", "studio_delete_draft", "studio_save_item",
  "studio_delete_item", "studio_restore_item", "studio_set_status", "studio_set_member",
  "line_sticker_save", "line_sticker_delete"
]);

async function requireD1WriteAuthority(db) {
  let control;
  try {
    control = await db.prepare(
      "SELECT d1_write_authority FROM __kuro_economy_mirror_control WHERE id=1"
    ).first();
  } catch (_) {
    throw new KuroEconomyError(503, "Cloudflareへの切り替え準備中です。少し時間をおいて再度お試しください。");
  }
  if (Number(control?.d1_write_authority || 0) !== 1) {
    throw new KuroEconomyError(503, "Cloudflareへの切り替え準備中です。少し時間をおいて再度お試しください。");
  }
}

async function handleAdmin(action, body, db, user) {
  if (action === "get_store_items") {
    const items = await getAll(db.prepare(
      "SELECT id,item_key,name,description,category,icon,image_url,rarity,price_kc,is_free,is_active,sort_order,created_at,updated_at,deleted_at,frame_layer_mode FROM kuro_store_items ORDER BY sort_order ASC,created_at DESC"
    ));
    return { items: items.map(row => ({ ...row, is_free: !!row.is_free, is_active: !!row.is_active })) };
  }

  if (action === "save_store_item") {
    const itemId = typeof body.id === "string" ? body.id.trim() : "";
    const itemKey = typeof body.itemKey === "string" ? body.itemKey.trim().toLowerCase() : "";
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const description = typeof body.description === "string" ? body.description.trim() : "";
    const category = typeof body.category === "string" ? body.category : "";
    const icon = typeof body.icon === "string" ? body.icon.trim() : "";
    const imageInput = typeof body.imageUrl === "string" ? body.imageUrl.trim() : "";
    const rarity = typeof body.rarity === "string" ? body.rarity : "common";
    const sortOrder = Number(body.sortOrder ?? 100);
    const isActive = body.isActive !== false;
    if (itemId && !UUID_RE.test(itemId)) throw new KuroEconomyError(400, "商品IDが正しくありません。");
    if (!/^[a-z0-9][a-z0-9_-]{1,47}$/.test(itemKey)) throw new KuroEconomyError(400, "商品キーは小文字英数字・_・-の2〜48文字で入力してください。");
    if (!name || name.length > 60) throw new KuroEconomyError(400, "商品名は1〜60文字で入力してください。");
    if (description.length > 500) throw new KuroEconomyError(400, "説明は500文字以内で入力してください。");
    if (!["avatar", "frame", "background", "theme", "other"].includes(category)) throw new KuroEconomyError(400, "カテゴリーが正しくありません。");
    if (!icon || Array.from(icon).length > 12) throw new KuroEconomyError(400, "アイコンは1〜12文字で入力してください。");
    if (imageInput.length > 500 || (imageInput && !(imageInput.startsWith("/") && !imageInput.startsWith("//")) && !/^https:\/\//i.test(imageInput))) {
      throw new KuroEconomyError(400, "画像URLはサイト内パスまたはHTTPSのURLを指定してください。");
    }
    if (!["common", "rare", "epic", "legendary"].includes(rarity)) throw new KuroEconomyError(400, "レア度が正しくありません。");
    if (!Number.isSafeInteger(sortOrder) || sortOrder < 0 || sortOrder > 9999) throw new KuroEconomyError(400, "表示順は0〜9999で指定してください。");
    const duplicate = await db.prepare("SELECT id FROM kuro_store_items WHERE item_key=? AND id<>? LIMIT 1").bind(itemKey, itemId || "").first();
    if (duplicate) throw new KuroEconomyError(409, "同じ商品キーがすでに登録されています。");
    const now = isoNow();
    let savedId = itemId;
    if (itemId) {
      const current = await db.prepare("SELECT id FROM kuro_store_items WHERE id=? LIMIT 1").bind(itemId).first();
      if (!current) throw new KuroEconomyError(404, "商品が見つかりません。");
      await db.prepare(
        "UPDATE kuro_store_items SET item_key=?,name=?,description=?,category=?,icon=?,image_url=?,rarity=?,price_kc=0,is_free=1,is_active=?,sort_order=?,updated_at=? WHERE id=?"
      ).bind(itemKey, name, description, category, icon, imageInput || null, rarity, isActive ? 1 : 0, sortOrder, now, itemId).run();
    } else {
      savedId = uuid();
      await db.prepare(
        "INSERT INTO kuro_store_items (id,item_key,name,description,category,icon,image_url,rarity,price_kc,is_free,is_active,sort_order,metadata,created_by,created_at,updated_at,deleted_at,frame_layer_mode) VALUES (?,?,?,?,?,?,?, ?,0,1,?,?, '{}',?,?,?,NULL,'over')"
      ).bind(savedId, itemKey, name, description, category, icon, imageInput || null, rarity, isActive ? 1 : 0, sortOrder, user.id, now, now).run();
    }
    const item = await db.prepare(
      "SELECT id,item_key,name,category,is_active FROM kuro_store_items WHERE id=? LIMIT 1"
    ).bind(savedId).first();
    if (!item) throw new KuroEconomyError(503, "商品を保存できませんでした。");
    return { item: { ...item, is_active: !!item.is_active }, source: "cloudflare-d1" };
  }

  if (action === "deactivate_store_item") {
    const itemId = typeof body.id === "string" ? body.id.trim() : "";
    if (!UUID_RE.test(itemId)) throw new KuroEconomyError(400, "商品IDが正しくありません。");
    const result = await db.prepare(
      "UPDATE kuro_store_items SET is_active=0,updated_at=? WHERE id=? AND deleted_at IS NULL"
    ).bind(isoNow(), itemId).run();
    if (Number(result?.meta?.changes || 0) < 1) throw new KuroEconomyError(404, "商品が見つかりません。");
    const item = await db.prepare("SELECT id,item_key,name,is_active FROM kuro_store_items WHERE id=? LIMIT 1").bind(itemId).first();
    return { item: { ...item, is_active: !!item.is_active }, source: "cloudflare-d1" };
  }

  if (action === "get_level_system") {
    const [settings, rewards, thresholds, coinRewards, games, users, ledger] = await Promise.all([
      db.prepare("SELECT enabled, default_win_xp, updated_at FROM kuro_level_system_settings WHERE singleton = 1").first(),
      getAll(db.prepare("SELECT game_id, xp_per_win, enabled, updated_at FROM kuro_level_game_rewards ORDER BY updated_at DESC")),
      getAll(db.prepare("SELECT level, required_xp FROM kuro_level_thresholds ORDER BY level")),
      getAll(db.prepare("SELECT level, reward_amount, enabled, updated_at FROM kuro_level_coin_rewards ORDER BY level")),
      getAll(db.prepare("SELECT id, title, slug, icon, status FROM game_studio_games ORDER BY title")),
      getAll(db.prepare("SELECT user_id, total_xp, current_level, updated_at FROM kuro_level_users ORDER BY total_xp DESC LIMIT 50")),
      getAll(db.prepare("SELECT id, user_id, xp_amount, total_xp_after, source_game_id, source_mode, reason, created_at FROM kuro_level_ledger ORDER BY created_at DESC LIMIT 40"))
    ]);
    const userIds = Array.from(new Set([...users, ...ledger].map(row => row.user_id).filter(Boolean)));
    const profileMap = new Map();
    if (userIds.length) {
      const placeholders = userIds.map(() => "?").join(",");
      const profiles = await getAll(db.prepare("SELECT id, username, display_name, kuro_id FROM profiles WHERE id IN (" + placeholders + ")").bind(...userIds));
      profiles.forEach(item => profileMap.set(item.id, item));
    }
    const gameMap = new Map(games.map(item => [item.id, item]));
    return {
      settings: { ...(settings || { enabled: 1, default_win_xp: 100 }), enabled: settings ? !!settings.enabled : true },
      rewards: rewards.map(row => ({ ...row, enabled: !!row.enabled, game: gameMap.get(row.game_id) || null })),
      thresholds,
      coinRewards: coinRewards.map(row => ({ ...row, enabled: !!row.enabled })),
      games,
      user_count: Number((await db.prepare("SELECT COUNT(*) AS count FROM kuro_level_users").first())?.count || 0),
      users: users.map(row => ({ ...row, profile: profileMap.get(row.user_id) || null })),
      ledger: ledger.map(row => ({
        ...row,
        profile: profileMap.get(row.user_id) || null,
        game: row.source_game_id ? (gameMap.get(row.source_game_id) || null) : null
      }))
    };
  }

  if (action === "save_level_settings") {
    const enabled = body.enabled === true ? 1 : 0;
    const defaultWinXp = Number(body.defaultWinXp);
    if (!Number.isSafeInteger(defaultWinXp) || defaultWinXp < 0 || defaultWinXp > 100000) {
      throw new KuroEconomyError(400, "基本XPは0〜100,000の整数で指定してください。");
    }
    const now = isoNow();
    await db.prepare(
      "INSERT INTO kuro_level_system_settings(singleton, enabled, default_win_xp, updated_at, updated_by) VALUES(1, ?, ?, ?, ?) ON CONFLICT(singleton) DO UPDATE SET enabled=excluded.enabled, default_win_xp=excluded.default_win_xp, updated_at=excluded.updated_at, updated_by=excluded.updated_by"
    ).bind(enabled, defaultWinXp, now, user.id).run();
    return { settings: { enabled, default_win_xp: defaultWinXp, updated_at: now } };
  }

  if (action === "save_level_game_reward") {
    const gameId = String(body.gameId || "").trim();
    const xpPerWin = Number(body.xpPerWin);
    if (!UUID_RE.test(gameId)) throw new KuroEconomyError(400, "ゲームIDが正しくありません。");
    if (!Number.isSafeInteger(xpPerWin) || xpPerWin < 0 || xpPerWin > 100000) {
      throw new KuroEconomyError(400, "勝利XPは0〜100,000の整数で指定してください。");
    }
    const enabled = body.enabled === true ? 1 : 0;
    const now = isoNow();
    await db.prepare(
      "INSERT INTO kuro_level_game_rewards(game_id, xp_per_win, enabled, updated_at, updated_by) VALUES(?, ?, ?, ?, ?) ON CONFLICT(game_id) DO UPDATE SET xp_per_win=excluded.xp_per_win, enabled=excluded.enabled, updated_at=excluded.updated_at, updated_by=excluded.updated_by"
    ).bind(gameId, xpPerWin, enabled, now, user.id).run();
    return { reward: { game_id: gameId, xp_per_win: xpPerWin, enabled: !!enabled, updated_at: now } };
  }

  if (action === "save_level_thresholds") {
    const input = Array.isArray(body.thresholds) ? body.thresholds : [];
    if (input.length < 2 || input.length > 100) throw new KuroEconomyError(400, "レベル設定は2〜100段階で指定してください。");
    const thresholds = [];
    for (let index = 0; index < input.length; index++) {
      const item = input[index] || {};
      const level = Number(item.level);
      const requiredXp = Number(item.requiredXp);
      if (!Number.isSafeInteger(level) || level !== index + 1 ||
          !Number.isSafeInteger(requiredXp) || requiredXp < 0 || requiredXp > 1000000000000) {
        throw new KuroEconomyError(400, "レベルは1から連番、必要XPは0以上の整数にしてください。");
      }
      if (index === 0 && requiredXp !== 0) throw new KuroEconomyError(400, "Lv.1の必要XPは必ず0にしてください。");
      if (index > 0 && requiredXp <= thresholds[index - 1].required_xp) throw new KuroEconomyError(400, "必要XPはレベルが上がるほど大きくしてください。");
      thresholds.push({ level, required_xp: requiredXp, updated_at: isoNow() });
    }
    const statements = [
      db.prepare("DELETE FROM kuro_level_thresholds WHERE level > ?").bind(thresholds.length),
      ...thresholds.map(item => db.prepare(
        "INSERT INTO kuro_level_thresholds(level, required_xp, updated_at) VALUES(?, ?, ?) ON CONFLICT(level) DO UPDATE SET required_xp=excluded.required_xp, updated_at=excluded.updated_at"
      ).bind(item.level, item.required_xp, item.updated_at)),
      db.prepare(
        "UPDATE kuro_level_users SET current_level = (SELECT COALESCE(MAX(level), 1) FROM kuro_level_thresholds WHERE required_xp <= kuro_level_users.total_xp), updated_at = ?"
      ).bind(isoNow())
    ];
    const results = await db.batch(statements);
    const recalculated = Number(results[results.length - 1]?.meta?.changes || 0);
    return { thresholds, recalculated };
  }

  if (action === "save_level_coin_rewards") {
    const input = Array.isArray(body.rewards) ? body.rewards : [];
    if (input.length > 100) throw new KuroEconomyError(400, "報酬設定は100件以内にしてください。");
    const seen = new Set();
    const rewards = [];
    for (const item of input) {
      const level = Number(item?.level);
      const rewardAmount = Number(item?.rewardAmount);
      const enabled = item?.enabled === true ? 1 : 0;
      if (!Number.isSafeInteger(level) || level < 2 || level > 10000 ||
          !Number.isSafeInteger(rewardAmount) || rewardAmount < 0 || rewardAmount > 1000000 ||
          (enabled && rewardAmount <= 0) || seen.has(level)) {
        throw new KuroEconomyError(400, "レベル到達報酬の設定を確認してください。");
      }
      seen.add(level);
      rewards.push({ level, rewardAmount, enabled });
    }
    const now = isoNow();
    const statements = [
      ...(rewards.length
        ? [db.prepare("DELETE FROM kuro_level_coin_rewards WHERE level NOT IN (" + rewards.map(() => "?").join(",") + ")").bind(...rewards.map(item => item.level))]
        : [db.prepare("DELETE FROM kuro_level_coin_rewards")]),
      ...rewards.map(item => db.prepare(
        "INSERT INTO kuro_level_coin_rewards(level, reward_amount, enabled, updated_at, updated_by) VALUES(?, ?, ?, ?, ?) ON CONFLICT(level) DO UPDATE SET reward_amount=excluded.reward_amount, enabled=excluded.enabled, updated_at=excluded.updated_at, updated_by=excluded.updated_by"
      ).bind(item.level, item.rewardAmount, item.enabled, now, user.id))
    ];
    await db.batch(statements);
    return { ok: true, count: rewards.length };
  }

  if (action === "adjust_level_xp") {
    const userId = String(body.userId || "").trim();
    const amount = Number(body.amount);
    const reason = String(body.reason || "").trim();
    if (!UUID_RE.test(userId)) throw new KuroEconomyError(400, "ユーザーIDが正しくありません。");
    if (!Number.isSafeInteger(amount) || amount === 0 || Math.abs(amount) > 1000000) {
      throw new KuroEconomyError(400, "XP補正は-1,000,000〜1,000,000の0以外の整数にしてください。");
    }
    if (!reason || reason.length > 200) throw new KuroEconomyError(400, "補正理由を1〜200文字で入力してください。");
    const current = await db.prepare("SELECT total_xp FROM kuro_level_users WHERE user_id = ?").bind(userId).first();
    if (Number(current?.total_xp || 0) + amount < 0) throw new KuroEconomyError(400, "XPは0未満にはできません。");
    const now = isoNow();
    const ledgerId = uuid();
    const results = await db.batch([
      db.prepare("INSERT OR IGNORE INTO kuro_level_users(user_id, total_xp, current_level, updated_at) VALUES(?, 0, 1, ?)").bind(userId, now),
      db.prepare(
        "UPDATE kuro_level_users SET total_xp=total_xp+?, current_level=(SELECT COALESCE(MAX(level),1) FROM kuro_level_thresholds WHERE required_xp <= total_xp+?), updated_at=? WHERE user_id=? AND total_xp+? >= 0"
      ).bind(amount, amount, now, userId, amount),
      db.prepare(
        "INSERT INTO kuro_level_ledger(id,user_id,xp_amount,total_xp_after,reason,created_by,created_at) SELECT ?,user_id,?,total_xp,?,?,? FROM kuro_level_users WHERE user_id=? AND changes()=1"
      ).bind(ledgerId, amount, "管理者補正：" + reason, user.id, now, userId)
    ]);
    if (Number(results[1]?.meta?.changes || 0) !== 1) throw new KuroEconomyError(409, "XPを更新できませんでした。残高を再確認してください。");
    const result = await db.prepare("SELECT user_id,total_xp,current_level,updated_at FROM kuro_level_users WHERE user_id=?").bind(userId).first();
    return { ok: true, balance: Number(result?.balance || 0), notificationSent: true, result };
  }

  if (action === "get_coin_user_detail") {
    const userId = String(body.userId || "").trim();
    if (!UUID_RE.test(userId)) throw new KuroEconomyError(400, "ユーザーIDが正しくありません。");
    const [balance, ledger] = await Promise.all([
      db.prepare("SELECT balance, updated_at FROM kuro_coin_balances WHERE user_id=?").bind(userId).first(),
      getAll(db.prepare("SELECT id,amount,balance_after,transaction_type,description,created_at,created_by_user_id FROM kuro_coin_ledger WHERE user_id=? ORDER BY created_at DESC LIMIT 10").bind(userId))
    ]);
    return { balance: Number(balance?.balance || 0), balanceUpdatedAt: balance?.updated_at || null, ledger };
  }

  if (action === "get_user_economy_detail") {
    const userId = String(body.userId || "").trim();
    if (!UUID_RE.test(userId)) throw new KuroEconomyError(400, "ユーザーIDが正しくありません。");
    const [balance, coinLedger, level, xpLedger, thresholds] = await Promise.all([
      db.prepare("SELECT balance, updated_at FROM kuro_coin_balances WHERE user_id=?").bind(userId).first(),
      getAll(db.prepare("SELECT id,amount,balance_after,transaction_type,description,created_at FROM kuro_coin_ledger WHERE user_id=? ORDER BY created_at DESC LIMIT 15").bind(userId)),
      db.prepare("SELECT total_xp,current_level,updated_at FROM kuro_level_users WHERE user_id=?").bind(userId).first(),
      getAll(db.prepare("SELECT l.id,l.xp_amount,l.total_xp_after,l.source_game_id,l.source_mode,l.reason,l.created_at,g.title AS game_title FROM kuro_level_ledger l LEFT JOIN game_studio_games g ON g.id=l.source_game_id WHERE l.user_id=? ORDER BY l.created_at DESC LIMIT 15").bind(userId)),
      getAll(db.prepare("SELECT level,required_xp FROM kuro_level_thresholds ORDER BY level"))
    ]);
    const totalXp = Number(level?.total_xp || 0);
    const currentLevel = Math.max(1, Number(level?.current_level || 1));
    const nextThreshold = thresholds.find(row => Number(row.level) > currentLevel) || null;
    return {
      coin: { balance: Number(balance?.balance || 0), updated_at: balance?.updated_at || null, ledger: coinLedger },
      level: {
        total_xp: totalXp, current_level: currentLevel, updated_at: level?.updated_at || null,
        next_level: nextThreshold ? Number(nextThreshold.level) : null,
        next_level_xp: nextThreshold ? Number(nextThreshold.required_xp) : null,
        xp_to_next_level: nextThreshold ? Math.max(0, Number(nextThreshold.required_xp) - totalXp) : null
      },
      thresholds, xp_ledger: xpLedger
    };
  }

  if (action === "get_coin_economy") {
    const [balances, totals, rewards, ledger, games] = await Promise.all([
      db.prepare("SELECT COALESCE(SUM(balance),0) AS total_balance, COUNT(*) AS funded_users FROM kuro_coin_balances WHERE balance > 0").first(),
      db.prepare("SELECT COALESCE(SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END),0) AS total_issued, COALESCE(SUM(CASE WHEN amount < 0 THEN -amount ELSE 0 END),0) AS total_spent, COUNT(*) AS transaction_count FROM kuro_coin_ledger").first(),
      getAll(db.prepare("SELECT game_id,mode,reward_amount,enabled,required_cpu_difficulty,reward_label,reward_type,score_tiers,updated_at FROM kuro_coin_game_rewards ORDER BY updated_at DESC")),
      getAll(db.prepare("SELECT id,user_id,amount,balance_after,transaction_type,description,source_game_id,source_mode,created_at FROM kuro_coin_ledger ORDER BY created_at DESC LIMIT 60")),
      getAll(db.prepare("SELECT id,title,slug,icon,status FROM game_studio_games ORDER BY title"))
    ]);
    const userIds = Array.from(new Set(ledger.map(row => row.user_id).filter(Boolean)));
    const profiles = userIds.length
      ? await getAll(db.prepare("SELECT id,username,display_name,kuro_id FROM profiles WHERE id IN (" + userIds.map(() => "?").join(",") + ")").bind(...userIds))
      : [];
    const profileMap = new Map(profiles.map(row => [row.id, row]));
    const gameMap = new Map(games.map(row => [row.id, row]));
    return {
      summary: {
        total_balance: Number(balances?.total_balance || 0),
        total_issued: Number(totals?.total_issued || 0),
        total_spent: Number(totals?.total_spent || 0),
        funded_users: Number(balances?.funded_users || 0),
        transaction_count: Number(totals?.transaction_count || 0)
      },
      games: games.filter(game => [
        "faa155cb-2143-4361-9a96-dc759d334e46",
        "2eb37847-1b7e-43e4-ad98-901d5b830ac4",
        "4ccccb72-d5db-4098-a7d4-1c28a0755e7b",
        "903a4c45-37bb-4a4b-a259-a5a8245de998"
      ].includes(game.id)),
      rewards: rewards.filter(reward =>
        ((reward.game_id === "faa155cb-2143-4361-9a96-dc759d334e46" ||
          reward.game_id === "2eb37847-1b7e-43e4-ad98-901d5b830ac4") && reward.mode === "wins-online" ||
         reward.game_id === "4ccccb72-d5db-4098-a7d4-1c28a0755e7b" && reward.mode === "online" ||
         reward.game_id === "903a4c45-37bb-4a4b-a259-a5a8245de998" &&
          ["werewolf_villager_wins","werewolf_wolf_wins"].includes(reward.mode)) &&
        reward.required_cpu_difficulty === "NONE"
      ).map(reward => ({ ...reward, enabled: !!reward.enabled, game: gameMap.get(reward.game_id) || null })),
      transactions: ledger.map(row => ({
        ...row,
        profile: profileMap.get(row.user_id) || null,
        game: row.source_game_id ? (gameMap.get(row.source_game_id) || null) : null
      }))
    };
  }

  if (action === "update_coin_reward") {
    const gameId = String(body.gameId || "");
    const mode = String(body.mode || "").trim();
    const amount = Number(body.rewardAmount);
    const label = String(body.rewardLabel || "").trim();
    const rewardType = String(body.rewardType || "fixed");
    const cpuDifficulty = body.requiredCpuDifficulty == null || body.requiredCpuDifficulty === ""
      ? "NONE" : String(body.requiredCpuDifficulty).toUpperCase();
    if (!UUID_RE.test(gameId) || !/^[A-Za-z0-9_-]{1,40}$/.test(mode)) throw new KuroEconomyError(400, "ゲームIDまたはモード指定が正しくありません。");
    if (!Number.isSafeInteger(amount) || amount < 0 || amount > 1000) throw new KuroEconomyError(400, "固定報酬は0〜1000 Pで設定してください。");
    if (cpuDifficulty !== "NONE" || rewardType !== "fixed") throw new KuroEconomyError(400, "オンライン勝利報酬は固定報酬のみ設定できます。");
    if (!label || label.length > 80) throw new KuroEconomyError(400, "報酬表示名は1〜80文字で入力してください。");
    const isAllowed =
      ((gameId === "faa155cb-2143-4361-9a96-dc759d334e46" || gameId === "2eb37847-1b7e-43e4-ad98-901d5b830ac4") && mode === "wins-online") ||
      (gameId === "4ccccb72-d5db-4098-a7d4-1c28a0755e7b" && mode === "online") ||
      (gameId === "903a4c45-37bb-4a4b-a259-a5a8245de998" && ["werewolf_villager_wins","werewolf_wolf_wins"].includes(mode));
    if (!isAllowed) throw new KuroEconomyError(400, "このゲームまたはモードのオンライン勝利報酬は変更できません。");
    const game = await db.prepare("SELECT id,title,status FROM game_studio_games WHERE id=?").bind(gameId).first();
    if (!game || game.status !== "published") throw new KuroEconomyError(400, "公開中のゲームだけ報酬設定を変更できます。");
    const scoreTiers = "[]";
    const now = isoNow();
    const enabled = body.enabled === true ? 1 : 0;
    await db.prepare(
      "INSERT INTO kuro_coin_game_rewards(game_id,mode,reward_amount,enabled,required_cpu_difficulty,reward_label,updated_by_user_id,updated_at,reward_type,score_tiers) VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(game_id,mode,required_cpu_difficulty) DO UPDATE SET reward_amount=excluded.reward_amount,enabled=excluded.enabled,reward_label=excluded.reward_label,updated_by_user_id=excluded.updated_by_user_id,updated_at=excluded.updated_at,reward_type=excluded.reward_type,score_tiers=excluded.score_tiers"
    ).bind(gameId, mode, amount, enabled, "NONE", label, user.id, now, "fixed", scoreTiers).run();
    return { ok: true, reward: { game_id: gameId, mode, reward_amount: amount, enabled: !!enabled, required_cpu_difficulty: "NONE", reward_label: label, reward_type: "fixed", score_tiers: scoreTiers, updated_at: now } };
  }

  if (action === "adjust_coin_balance") {
    const userId = String(body.userId || "").trim();
    const amount = Number(body.amount);
    const reason = String(body.reason || "").trim();
    if (!UUID_RE.test(userId)) throw new KuroEconomyError(400, "ユーザーIDが正しくありません。");
    if (!Number.isSafeInteger(amount) || amount === 0 || amount < -100000 || amount > 100000) {
      throw new KuroEconomyError(400, "ポイント補正は-100,000〜100,000の0以外の整数にしてください。");
    }
    if (reason.length < 3 || reason.length > 200) throw new KuroEconomyError(400, "補正理由は3〜200文字で入力してください。");
    const now = isoNow();
    const ledgerId = uuid();
    const results = await db.batch([
      db.prepare("INSERT OR IGNORE INTO kuro_coin_balances(user_id,balance,updated_at) VALUES(?,0,?)").bind(userId, now),
      db.prepare("UPDATE kuro_coin_balances SET balance=balance+?,updated_at=? WHERE user_id=? AND balance+? >= 0").bind(amount, now, userId, amount),
      db.prepare(
        "INSERT INTO kuro_coin_ledger(id,user_id,amount,balance_after,transaction_type,created_by_user_id,description,metadata,created_at) SELECT ?,user_id,?,balance,'admin_adjustment',?,?,?,? FROM kuro_coin_balances WHERE user_id=? AND changes()=1"
      ).bind(ledgerId, amount, user.id, reason, JSON.stringify({ actorUserId: user.id, reason }), now, userId)
    ]);
    if (Number(results[1]?.meta?.changes || 0) !== 1) throw new KuroEconomyError(400, "KURO COIN残高が0未満になるため補正できません。");
    const result = await db.prepare("SELECT user_id,balance,updated_at FROM kuro_coin_balances WHERE user_id=?").bind(userId).first();
    return { ok: true, result };
  }

  throw new KuroEconomyError(400, "経済管理操作が正しくありません。");
}

async function handleStore(action, body, db, user) {
  if (KURO_D1_STORE_STUDIO_ACTIONS.has(action)) {
    return await handleKuroD1StoreStudioAction(action, body, db, user);
  }

  if (action === "catalog") {
    const [itemsResult, inventory, equipped, balance, profile] = await Promise.all([
      db.prepare("SELECT id,item_key,name,description,category,icon,image_url,rarity,price_kc,is_free,sort_order FROM kuro_store_items WHERE is_active=1 AND deleted_at IS NULL ORDER BY sort_order,created_at DESC").all(),
      getAll(db.prepare("SELECT inv.id,inv.item_id,inv.source,inv.acquired_at,i.id AS joined_id,i.item_key,i.name,i.description,i.category,i.icon,i.image_url,i.rarity,i.price_kc,i.is_free,i.sort_order FROM kuro_store_user_inventory inv JOIN kuro_store_items i ON i.id=inv.item_id WHERE inv.user_id=? ORDER BY inv.acquired_at DESC").bind(user.id)),
      getAll(db.prepare("SELECT e.slot,e.item_id,e.updated_at,i.item_key,i.name,i.category,i.icon,i.image_url,i.rarity FROM kuro_store_equipped_items e JOIN kuro_store_items i ON i.id=e.item_id WHERE e.user_id=?").bind(user.id)),
      db.prepare("SELECT balance FROM kuro_coin_balances WHERE user_id=?").bind(user.id).first(),
      db.prepare("SELECT username,display_name,kuro_id FROM profiles WHERE id=? LIMIT 1").bind(user.id).first()
    ]);
    const items = (itemsResult?.results || []).map(row => ({ ...row, is_free: !!row.is_free }));
    const mappedInventory = inventory.map(row => ({
      id: row.id, item_id: row.item_id, source: row.source, acquired_at: row.acquired_at,
      item: { id: row.joined_id, item_key: row.item_key, name: row.name, description: row.description, category: row.category,
        icon: row.icon, image_url: row.image_url, rarity: row.rarity, price_kc: row.price_kc, is_free: !!row.is_free, sort_order: row.sort_order }
    }));
    const mappedEquipped = equipped.map(row => ({
      slot: row.slot, item_id: row.item_id, updated_at: row.updated_at,
      item: { item_key: row.item_key, name: row.name, category: row.category, icon: row.icon, image_url: row.image_url, rarity: row.rarity }
    }));
    return {
      items,
      inventory: mappedInventory,
      equipped: mappedEquipped,
      profile: profile || null,
      coinBalance: Number(balance?.balance ?? 0),
      source: "cloudflare-d1"
    };
  }

  if (action === "claim_free") {
    const itemId = String(body.itemId || "");
    if (!UUID_RE.test(itemId)) throw new KuroEconomyError(400, "商品IDが正しくありません。");
    const item = await db.prepare("SELECT id,is_active,is_free,price_kc FROM kuro_store_items WHERE id=? AND deleted_at IS NULL").bind(itemId).first();
    if (!item || !item.is_active) throw new KuroEconomyError(404, "このアイテムは現在取得できません。");
    if (!item.is_free || Number(item.price_kc) !== 0) throw new KuroEconomyError(400, "このアイテムは無料取得の対象ではありません。");
    const owned = await db.prepare("SELECT id FROM kuro_store_user_inventory WHERE user_id=? AND item_id=?").bind(user.id, itemId).first();
    if (owned) return { result: { ok: true, alreadyOwned: true } };
    const inventoryId = uuid();
    const transactionId = uuid();
    const now = isoNow();
    await db.batch([
      db.prepare("INSERT OR IGNORE INTO kuro_store_user_inventory(id,user_id,item_id,source,acquired_at) SELECT ?,?,?, 'free_claim', ? WHERE EXISTS(SELECT 1 FROM kuro_store_items WHERE id=? AND is_active=1 AND is_free=1 AND price_kc=0 AND deleted_at IS NULL)")
        .bind(inventoryId, user.id, itemId, now, itemId),
      db.prepare("INSERT INTO kuro_store_transactions(id,user_id,item_id,inventory_id,transaction_type,amount_kc,status,created_at) SELECT ?,?,?,?,'free_claim',0,'completed',? WHERE EXISTS(SELECT 1 FROM kuro_store_user_inventory WHERE id=? AND user_id=?)")
        .bind(transactionId, user.id, itemId, inventoryId, now, inventoryId, user.id)
    ]);
    const created = await db.prepare("SELECT id FROM kuro_store_user_inventory WHERE user_id=? AND item_id=?").bind(user.id, itemId).first();
    return { result: { ok: true, alreadyOwned: created?.id !== inventoryId, inventoryId: created?.id || null } };
  }

  if (action === "purchase") {
    const itemId = String(body.itemId || "");
    const requestId = String(body.requestId || "");
    if (!UUID_RE.test(itemId) || !UUID_RE.test(requestId)) throw new KuroEconomyError(400, "購入リクエストが正しくありません。");
    const existing = await db.prepare("SELECT item_id,amount_kc FROM kuro_store_transactions WHERE user_id=? AND request_id=?").bind(user.id, requestId).first();
    if (existing) {
      if (existing.item_id !== itemId) throw new KuroEconomyError(409, "購入リクエストが重複しました。ページを再読み込みしてください。");
      return { result: { ok: true, alreadyOwned: true, alreadyPurchased: true, charged: false, priceKC: Number(existing.amount_kc) } };
    }
    const item = await db.prepare("SELECT id,name,item_key,is_active,is_free,price_kc FROM kuro_store_items WHERE id=? AND deleted_at IS NULL").bind(itemId).first();
    if (!item || !item.is_active) throw new KuroEconomyError(404, "このアイテムは現在販売されていません。");
    if (item.is_free || Number(item.price_kc) <= 0) throw new KuroEconomyError(400, "この商品は無料アイテムです。");
    const owned = await db.prepare("SELECT id FROM kuro_store_user_inventory WHERE user_id=? AND item_id=?").bind(user.id, itemId).first();
    if (owned) return { result: { ok: true, alreadyOwned: true, charged: false, priceKC: 0 } };
    const inventoryId = uuid();
    const ledgerId = uuid();
    const transactionId = uuid();
    const now = isoNow();
    const results = await db.batch([
      db.prepare("INSERT OR IGNORE INTO kuro_coin_balances(user_id,balance,updated_at) VALUES(?,0,?)").bind(user.id, now),
      db.prepare("UPDATE kuro_coin_balances SET balance=balance-(SELECT price_kc FROM kuro_store_items WHERE id=? AND is_active=1 AND is_free=0 AND price_kc>0 AND deleted_at IS NULL),updated_at=? WHERE user_id=? AND balance >= (SELECT price_kc FROM kuro_store_items WHERE id=? AND is_active=1 AND is_free=0 AND price_kc>0 AND deleted_at IS NULL) AND NOT EXISTS(SELECT 1 FROM kuro_store_user_inventory WHERE user_id=? AND item_id=?) AND NOT EXISTS(SELECT 1 FROM kuro_store_transactions WHERE user_id=? AND request_id=?)")
        .bind(itemId, now, user.id, itemId, user.id, itemId, user.id, requestId),
      db.prepare("INSERT OR IGNORE INTO kuro_store_user_inventory(id,user_id,item_id,source,acquired_at) SELECT ?,?,?, 'shop_purchase', ? WHERE changes()=1")
        .bind(inventoryId, user.id, itemId, now),
      db.prepare("INSERT INTO kuro_coin_ledger(id,user_id,amount,balance_after,transaction_type,description,metadata,created_at) SELECT ?,?, -i.price_kc, b.balance,'shop_purchase','KURO STORE購入：'||i.name,?,? FROM kuro_store_items i JOIN kuro_coin_balances b ON b.user_id=? JOIN kuro_store_user_inventory inv ON inv.id=? AND inv.user_id=? WHERE i.id=?")
        .bind(ledgerId, user.id, JSON.stringify({ itemId, itemKey: item.item_key, requestId }), now, user.id, inventoryId, user.id, itemId),
      db.prepare("INSERT INTO kuro_store_transactions(id,user_id,item_id,inventory_id,transaction_type,amount_kc,status,created_at,request_id) SELECT ?,?,?,?,'shop_purchase',i.price_kc,'completed',?,? FROM kuro_store_items i JOIN kuro_store_user_inventory inv ON inv.id=? WHERE i.id=?")
        .bind(transactionId, user.id, itemId, inventoryId, now, requestId, inventoryId, itemId)
    ]);
    const bought = await db.prepare("SELECT item_id,amount_kc,inventory_id FROM kuro_store_transactions WHERE user_id=? AND request_id=?").bind(user.id, requestId).first();
    if (bought) {
      if (bought.item_id !== itemId) throw new KuroEconomyError(409, "購入リクエストが重複しました。ページを再読み込みしてください。");
      const chargedThisRequest = Number(results[1]?.meta?.changes || 0) === 1;
      return { result: {
        ok: true,
        alreadyOwned: !chargedThisRequest,
        alreadyPurchased: !chargedThisRequest,
        charged: chargedThisRequest,
        priceKC: Number(bought.amount_kc),
        balance: Number((await db.prepare("SELECT balance FROM kuro_coin_balances WHERE user_id=?").bind(user.id).first())?.balance || 0),
        inventoryId: bought.inventory_id
      } };
    }
    const latestItem = await db.prepare("SELECT is_active,is_free,price_kc FROM kuro_store_items WHERE id=?").bind(itemId).first();
    if (!latestItem || !latestItem.is_active) throw new KuroEconomyError(404, "このアイテムは現在販売されていません。");
    if (latestItem.is_free || Number(latestItem.price_kc) <= 0) throw new KuroEconomyError(400, "この商品は無料アイテムです。");
    const latestOwned = await db.prepare("SELECT id FROM kuro_store_user_inventory WHERE user_id=? AND item_id=?").bind(user.id, itemId).first();
    if (latestOwned) return { result: { ok: true, alreadyOwned: true, charged: false, priceKC: 0 } };
    const balance = Number((await db.prepare("SELECT balance FROM kuro_coin_balances WHERE user_id=?").bind(user.id).first())?.balance || 0);
    if (balance < Number(latestItem.price_kc)) throw new KuroEconomyError(409, "KURO COINが不足しています。");
    throw new KuroEconomyError(409, "購入状態を確定できませんでした。ページを再読み込みしてください。");
  }

  if (action === "discard_item") {
    const inventoryId = String(body.inventoryId || "");
    if (!UUID_RE.test(inventoryId)) throw new KuroEconomyError(400, "所持アイテムIDが正しくありません。");
    const item = await db.prepare("SELECT inv.item_id,i.name FROM kuro_store_user_inventory inv JOIN kuro_store_items i ON i.id=inv.item_id WHERE inv.id=? AND inv.user_id=?").bind(inventoryId, user.id).first();
    if (!item) throw new KuroEconomyError(404, "このアイテムは所持品に見つかりません。ページを再読み込みしてください。");
    await db.batch([
      db.prepare("UPDATE kuro_store_transactions SET inventory_id=NULL WHERE inventory_id=? AND user_id=?").bind(inventoryId, user.id),
      db.prepare("DELETE FROM kuro_store_equipped_items WHERE user_id=? AND item_id=?").bind(user.id, item.item_id),
      db.prepare("DELETE FROM kuro_store_user_inventory WHERE id=? AND user_id=?").bind(inventoryId, user.id)
    ]);
    return { result: { ok: true, discarded: true, itemId: item.item_id, itemName: item.name } };
  }

  if (action === "equip") {
    const slot = String(body.slot || "");
    const itemId = body.itemId == null ? null : String(body.itemId);
    const slots = ["avatar","frame","background","theme","nameplate","banner"];
    if (!slots.includes(slot)) throw new KuroEconomyError(400, "装備スロットが正しくありません。");
    if (itemId !== null && !UUID_RE.test(itemId)) throw new KuroEconomyError(400, "アイテムIDが正しくありません。");
    if (itemId === null) {
      await db.prepare("DELETE FROM kuro_store_equipped_items WHERE user_id=? AND slot=?").bind(user.id, slot).run();
      return { result: { ok: true, equipped: false, slot } };
    }
    const item = await db.prepare("SELECT i.category FROM kuro_store_items i JOIN kuro_store_user_inventory inv ON inv.item_id=i.id AND inv.user_id=? WHERE i.id=?").bind(user.id, itemId).first();
    if (!item || (slot === "avatar" ? !["avatar","icon_image"].includes(item.category) : item.category !== slot)) {
      throw new KuroEconomyError(403, "このスロットに装備できる所持アイテムではありません。");
    }
    const now = isoNow();
    await db.prepare("INSERT INTO kuro_store_equipped_items(user_id,slot,item_id,updated_at) VALUES(?,?,?,?) ON CONFLICT(user_id,slot) DO UPDATE SET item_id=excluded.item_id,updated_at=excluded.updated_at")
      .bind(user.id, slot, itemId, now).run();
    return { result: { ok: true, equipped: true, slot, itemId } };
  }

  if (action === "studio_sales") {
    const summary = await db.prepare("SELECT COUNT(*) AS purchaseCount, COALESCE(SUM(amount_kc),0) AS totalKC FROM kuro_store_transactions WHERE transaction_type='shop_purchase' AND status='completed'").first();
    const recentSales = await getAll(db.prepare("SELECT t.id,t.amount_kc,t.created_at,i.name,i.item_key FROM kuro_store_transactions t LEFT JOIN kuro_store_items i ON i.id=t.item_id WHERE t.transaction_type='shop_purchase' AND t.status='completed' ORDER BY t.created_at DESC LIMIT 20"));
    return { summary: { purchaseCount: Number(summary?.purchaseCount || 0), totalKC: Number(summary?.totalKC || 0) }, recentSales: recentSales.map(row => ({ id: row.id, amount_kc: row.amount_kc, created_at: row.created_at, item: { name: row.name, item_key: row.item_key } })) };
  }

  throw new KuroEconomyError(400, "ストア操作が正しくありません。");
}

async function handlePublicCosmetics(url, db) {
  const singleUserId = String(url.searchParams.get("userId") || "").trim();
  const rawUserIds = String(url.searchParams.get("userIds") || "").trim();
  const userIds = rawUserIds
    ? Array.from(new Set(rawUserIds.split(",").map(value => value.trim()).filter(value => UUID_RE.test(value))))
    : (UUID_RE.test(singleUserId) ? [singleUserId] : []);
  if (!userIds.length || userIds.length > 100 || (rawUserIds && userIds.length !== rawUserIds.split(",").length)) {
    throw new KuroEconomyError(400, "プロフィールIDが正しくありません。");
  }
  const placeholders = userIds.map(() => "?").join(",");
  const items = await getAll(db.prepare(
    "SELECT e.user_id,e.slot,i.item_key,i.name,i.category,i.icon,i.image_url,i.rarity,i.frame_layer_mode " +
    "FROM kuro_store_equipped_items e " +
    "JOIN kuro_store_user_inventory inv ON inv.user_id=e.user_id AND inv.item_id=e.item_id " +
    "JOIN kuro_store_items i ON i.id=e.item_id " +
    "JOIN profiles p ON p.id=e.user_id " +
    "WHERE e.user_id IN (" + placeholders + ") ORDER BY e.user_id,e.slot"
  ).bind(...userIds));
  const users = {};
  for (const item of items) {
    if (!users[item.user_id]) users[item.user_id] = {};
    users[item.user_id][item.slot] = {
      itemKey: item.item_key,
      name: item.name,
      category: item.category,
      icon: item.icon,
      imageUrl: item.image_url,
      rarity: item.rarity,
      frameLayerMode: item.frame_layer_mode || "over"
    };
  }
  if (rawUserIds) return { users, source: "cloudflare-d1" };
  if (!users[singleUserId]) {
    const profile = await db.prepare("SELECT id FROM profiles WHERE id=? LIMIT 1").bind(singleUserId).first();
    if (!profile) throw new KuroEconomyError(404, "プロフィールが見つかりません。");
  }
  return { cosmetics: users[singleUserId] || {}, source: "cloudflare-d1" };
}

async function handleLevelActivity(db, user) {
  const [level, ledger] = await Promise.all([
    db.prepare("SELECT current_level,total_xp,updated_at FROM kuro_level_users WHERE user_id=?").bind(user.id).first(),
    getAll(db.prepare("SELECT id,xp_amount,total_xp_after,source_game_id,source_mode,created_at FROM kuro_level_ledger WHERE user_id=? ORDER BY created_at DESC LIMIT 40").bind(user.id))
  ]);
  return { level: level || null, ledger };
}

const KURO_SNS_NOTIFICATION_TYPES = new Set(["follow","follow_back","like","reply","message","mention","community","community_mention","community_message","community_reply","community_invite","group_invite","invite","system","announcement"]);
async function kuroHmacHex(secret, value) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value)));
  return Array.from(signature, byte => byte.toString(16).padStart(2, "0")).join("");
}
function kuroSafeHexEqual(left, right) {
  if (typeof left !== "string" || typeof right !== "string" || left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return diff === 0;
}
async function syncSnsReadState(env, userId, action, ids = []) {
  const secret = String(env?.KURO_SNS_NOTIFICATION_SECRET || "");
  if (!secret) {
    throw new KuroEconomyError(503, "KURO SNSの既読同期設定を確認できません。時間をおいて再度お試しください。");
  }
  const raw = JSON.stringify({ action, user_id: userId, ids });
  const timestamp = String(Date.now());
  try {
    const signature = await kuroHmacHex(secret, timestamp + "." + raw);
    const response = await fetch("https://api.kurosns.cc.cd/api/notifications/read-sync", {
      method: "POST", headers: { "content-type": "application/json", "x-kuro-sns-timestamp": timestamp, "x-kuro-sns-signature": signature },
      body: raw, signal: AbortSignal.timeout(5000)
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      console.error("KURO SNS read sync failed", { status: response.status, detail: detail.slice(0, 240) });
      throw new KuroEconomyError(503, "KURO SNSへの既読同期に失敗しました。再度お試しください。");
    }
  } catch (error) {
    if (error instanceof KuroEconomyError) throw error;
    console.error("KURO SNS read sync unavailable:", String(error?.message || error).slice(0, 160));
    throw new KuroEconomyError(503, "KURO SNSへの既読同期に接続できません。再度お試しください。");
  }
}
async function fetchKuroSnsAdminUserStats(env, userId) {
  const secret = String(env?.KURO_SNS_NOTIFICATION_SECRET || "");
  if (!secret) throw new Error("KURO SNSの集計用署名設定がありません。");
  if (!UUID_RE.test(String(userId || ""))) throw new Error("ユーザーIDが正しくありません。");

  const raw = JSON.stringify({ action: "get_user_social_stats", user_id: userId });
  const timestamp = String(Date.now());
  const signature = await kuroHmacHex(secret, timestamp + "." + raw);
  let upstream;
  try {
    upstream = await fetch("https://api.kurosns.cc.cd/api/admin/user-social-stats", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-kuro-sns-timestamp": timestamp,
        "x-kuro-sns-signature": signature
      },
      body: raw,
      signal: AbortSignal.timeout(7000)
    });
  } catch (error) {
    throw new Error("KURO SNSの本番集計APIに接続できません: " + String(error?.message || error).slice(0, 120));
  }

  const result = await upstream.json().catch(() => ({}));
  if (!upstream.ok || result?.ok !== true || result?.social?.available !== true) {
    throw new Error(String(result?.error || "KURO SNSの本番集計APIが利用できません。").slice(0, 180));
  }
  return result.social;
}

export async function handleKuroSnsNotificationBridge(request, env = {}) {
  if (request.method !== "POST") return response({ error: "POST required" }, 405);
  const secrets = [...new Set([env?.KURO_SNS_NOTIFICATION_SECRET, env?.KURO_MARKET_NEWS_SECRET].map(value => String(value || "").trim()).filter(Boolean))];
  if (!secrets.length) return response({ error: "KURO SNS notification bridge is not configured" }, 503);
  const raw = await request.text();
  if (new TextEncoder().encode(raw).byteLength > 16384) return response({ error: "Request too large" }, 413);
  const timestamp = String(request.headers.get("x-kuro-sns-timestamp") || "");
  const signature = String(request.headers.get("x-kuro-sns-signature") || "").toLowerCase();
  const timestampNumber = Number(timestamp);
  if (!/^[0-9]{10,16}$/.test(timestamp) || !Number.isFinite(timestampNumber) || Math.abs(Date.now() - timestampNumber) > 300000) return response({ error: "Invalid bridge timestamp" }, 401);
  let signatureValid = false;
  if (/^[a-f0-9]{64}$/.test(signature)) {
    for (const secret of secrets) {
      const expected = await kuroHmacHex(secret, timestamp + "." + raw);
      if (kuroSafeHexEqual(signature, expected)) { signatureValid = true; break; }
    }
  }
  if (!signatureValid) return response({ error: "Invalid bridge signature" }, 401);
  let body;
  try { body = raw ? JSON.parse(raw) : {}; } catch (_) { return response({ error: "Invalid JSON body" }, 400); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return response({ error: "Invalid JSON body" }, 400);
  const db = env?.KURO_BACKEND_DB;
  if (!db || typeof db.prepare !== "function") return response({ error: "Notification database unavailable" }, 503);
  const notificationDbs = Array.from(new Set([env?.KURO_BACKEND_DB, env?.KURO_ADMIN_DB, env?.KURO_STORE_DB].filter(source => source && typeof source.prepare === "function")));
  const isUuid = value => typeof value === "string" && new RegExp("^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$", "i").test(value);
  const action = String(body.action || "");
  if (action === "notification") {
    const item = body.notification && typeof body.notification === "object" ? body.notification : {};
    const id = String(item.id || ""), recipientId = String(item.recipient_id || ""), actorId = String(item.actor_id || ""), type = String(item.type || "");
    if (!isUuid(id) || !isUuid(recipientId) || !isUuid(actorId) || !KURO_SNS_NOTIFICATION_TYPES.has(type)) return response({ error: "Invalid SNS notification" }, 400);
    const date = new Date(item.created_at || Date.now());
    if (!Number.isFinite(date.getTime())) return response({ error: "Invalid notification timestamp" }, 400);
    const groupId = isUuid(item.group_id) ? item.group_id : null;
    const messageId = isUuid(item.message_id) ? item.message_id : null;
    const sourceDetails = item.notification_details && typeof item.notification_details === "object" && !Array.isArray(item.notification_details) ? item.notification_details : {};
    const details = { source: "kurosns" };
    for (const key of ["post_id","comment_id","parent_reply_id","conversation_id","story_id","channel_id","community_id"]) if (isUuid(sourceDetails[key])) details[key] = sourceDetails[key];
    const result = await db.prepare("INSERT OR IGNORE INTO notifications(id,recipient_id,actor_id,type,created_at,read_at,group_id,message_id,notification_details) VALUES(?,?,?,?,?,NULL,?,?,?)")
      .bind(id, recipientId, actorId, type, date.toISOString(), groupId, messageId, JSON.stringify(details)).run();
    const duplicate = Number(result?.meta?.changes || 0) === 0;
    const autoPushType = shouldAutoPushKuroSnsNotification(type, groupId);
    if (!duplicate && autoPushType) {
      try {
        const delivery = await sendKuroD1PushForNotification(env, {
          id, recipient_id: recipientId, actor_id: actorId, type,
          group_id: groupId, message_id: messageId, notification_details: details
        });
        console.info("[kuro-push] SNS notification delivery", {
          type,
          sent: Number(delivery?.sent) || 0,
          registered: Number(delivery?.registered) || 0,
          failed: Number(delivery?.failed) || 0,
          failureStatusCodes: Array.isArray(delivery?.failureStatusCodes) ? delivery.failureStatusCodes : [],
          skipped: delivery?.skipped || null
        });
      } catch (pushError) {
        console.warn("[kuro-push] SNS notification delivery error", { type, message: String(pushError?.message || pushError).slice(0, 160) });
      }
    }
    return response({ ok: true, duplicate });
  }
  if (action === "read") {
    const userId = String(body.user_id || ""), ids = Array.isArray(body.ids) ? Array.from(new Set(body.ids.filter(isUuid))) : [];
    if (!isUuid(userId) || !ids.length || ids.length > 200) return response({ error: "Invalid read sync request" }, 400);
    const readAt = isoNow();
    const results = await Promise.all(notificationDbs.map(async source => {
      let changed = 0;
      for (let offset = 0; offset < ids.length; offset += 90) {
        const batch = ids.slice(offset, offset + 90);
        const placeholders = batch.map(() => "?").join(",");
        const result = await source.prepare(
          "UPDATE notifications SET read_at=? WHERE recipient_id=? AND id IN (" + placeholders + ") AND read_at IS NULL"
        ).bind(readAt, userId, ...batch).run();
        changed += Number(result?.meta?.changes || 0);
      }
      return changed;
    }));
    const updated = Math.max(0, ...results);
    return response({ ok: true, updated });
  }
  if (action === "read_all") {
    const userId = String(body.user_id || "");
    if (!isUuid(userId)) return response({ error: "Invalid read sync user" }, 400);
    const placeholders = Array.from(KURO_SNS_NOTIFICATION_TYPES, () => "?").join(",");
    const result = await db.prepare("UPDATE notifications SET read_at=? WHERE recipient_id=? AND type IN (" + placeholders + ") AND read_at IS NULL")
      .bind(isoNow(), userId, ...KURO_SNS_NOTIFICATION_TYPES).run();
    return response({ ok: true, updated: Number(result?.meta?.changes || 0) });
  }
  return response({ error: "Unsupported bridge action" }, 400);
}

export async function handleNotifications(request, db, user, mirrorDbs = [], env = {}) {
  const sources = Array.from(new Set([db, ...mirrorDbs].filter(source => source && typeof source.prepare === "function")));
  if (!sources.length) throw new KuroEconomyError(503, "通知データベースに接続できません。");
  const url = new URL(request.url);
  if (request.method === "GET") {
    const limitInput = Number(url.searchParams.get("limit") || 100);
    const limit = Number.isFinite(limitInput) ? Math.max(1, Math.min(200, Math.floor(limitInput))) : 100;
    const unreadOnly = url.searchParams.get("unread") === "1";
    const query = "SELECT n.id,n.type,n.actor_id,n.created_at,n.read_at,n.group_id,n.message_id,n.notification_details,p.username,p.display_name FROM notifications n LEFT JOIN profiles p ON p.id=n.actor_id WHERE n.recipient_id=? ORDER BY n.created_at DESC LIMIT ?";
    const [statusSets, visibleSets] = await Promise.all([
      Promise.all(sources.map(source => getAll(source.prepare(
        "SELECT id,read_at FROM notifications WHERE recipient_id=?"
      ).bind(user.id)))),
      Promise.all(sources.map(source => getAll(source.prepare(query).bind(user.id, Math.min(200, limit * 2)))))
    ]);
    const readState = new Map();
    for (const rows of statusSets) {
      for (const row of rows) {
        const id = String(row.id || "");
        if (!id) continue;
        const current = readState.get(id);
        if (!current || (!current.read_at && row.read_at)) readState.set(id, { read_at: row.read_at || null });
      }
    }
    const merged = new Map();
    for (const rows of visibleSets) {
      for (const row of rows) {
        const id = String(row.id || "");
        if (!id) continue;
        const current = merged.get(id);
        if (!current) merged.set(id, { ...row });
        else {
          if (!current.username && row.username) current.username = row.username;
          if (!current.display_name && row.display_name) current.display_name = row.display_name;
          if (!current.notification_details && row.notification_details) current.notification_details = row.notification_details;
        }
      }
    }
    const result = Array.from(merged.values()).map(row => ({
      ...row,
      read_at: readState.get(String(row.id))?.read_at ?? null
    })).sort((a,b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
    const unreadCount = Array.from(readState.values()).filter(item => !item.read_at).length;
    const visible = (unreadOnly ? result.filter(row => !row.read_at) : result).slice(0, limit);
    return {
      notifications: visible.map(row => ({
        id: row.id, type: row.type, actor_id: row.actor_id, created_at: row.created_at, read_at: row.read_at,
        group_id: row.group_id, message_id: row.message_id,
        notification_details: (() => { try { return JSON.parse(row.notification_details || "{}"); } catch (_) { return {}; } })(),
        actor: row.actor_id ? { id: row.actor_id, username: row.username, display_name: row.display_name } : null
      })),
      unread_count: unreadCount
    };
  }
  if (request.method !== "POST") throw new KuroEconomyError(405, "Method not allowed");
  const body = await request.json().catch(() => ({}));
  const action = String(body.action || "");
  if (action === "mark_read") {
    const id = String(body.id || "");
    if (!UUID_RE.test(id)) throw new KuroEconomyError(400, "通知IDが正しくありません。");
    // Commit the local read state first. Cross-service mirroring is best-effort:
    // a temporary KURO SNS bridge outage must not make the user's notification unread.
    const readAt = isoNow();
    const results = await Promise.all(sources.map(source => source.prepare(
      "UPDATE notifications SET read_at=? WHERE id=? AND recipient_id=? AND read_at IS NULL"
    ).bind(readAt, id, user.id).run()));
    const updated = Math.max(0, ...results.map(result => Number(result?.meta?.changes || 0)));
    try { await syncSnsReadState(env, user.id, "read", [id]); }
    catch (error) { console.warn("KURO SNS notification read mirror deferred", String(error?.message || error).slice(0, 160)); }
    return { ok: true, updated, mirror: "best-effort" };
  }
  if (action === "mark_read_many") {
    const ids = Array.isArray(body.ids) ? Array.from(new Set(body.ids.map(value => String(value || "")).filter(value => UUID_RE.test(value)))) : [];
    if (!ids.length || ids.length > 200) throw new KuroEconomyError(400, "通知IDを1〜200件で指定してください。");
    const results = await Promise.all(sources.map(async source => {
      let changed = 0;
      for (let offset = 0; offset < ids.length; offset += 90) {
        const batch = ids.slice(offset, offset + 90);
        const placeholders = batch.map(() => "?").join(",");
        const result = await source.prepare(
          "UPDATE notifications SET read_at=? WHERE recipient_id=? AND read_at IS NULL AND id IN (" + placeholders + ")"
        ).bind(isoNow(), user.id, ...batch).run();
        changed += Number(result?.meta?.changes || 0);
      }
      return changed;
    }));
    const updated = Math.max(0, ...results);
    try { await syncSnsReadState(env, user.id, "read", ids); }
    catch (error) { console.warn("KURO SNS notification batch read mirror deferred", String(error?.message || error).slice(0, 160)); }
    return { ok: true, updated, mirror: "best-effort" };
  }
  if (action === "mark_all_read") {
    const results = await Promise.all(sources.map(source => source.prepare(
      "UPDATE notifications SET read_at=? WHERE recipient_id=? AND read_at IS NULL"
    ).bind(isoNow(), user.id).run()));
    const updated = Math.max(0, ...results.map(result => Number(result?.meta?.changes || 0)));
    try { await syncSnsReadState(env, user.id, "read_all"); }
    catch (error) { console.warn("KURO SNS mark-all-read mirror deferred", String(error?.message || error).slice(0, 160)); }
    return { ok: true, updated, mirror: "best-effort" };
  }
  throw new KuroEconomyError(400, "通知操作が正しくありません。");
}

async function readKuroAdminUserDetailExtras(env, userId) {
  const gameDb = env?.KURO_GAME_DATA_DB;
  let gameStatsAvailable = false;
  let gameStats = [];
  if (gameDb) {
    try {
      const rawStats = await getAll(gameDb.prepare(
        "SELECT s.game_id,s.mode,s.plays,s.wins,s.losses,s.draws,s.best_score,s.best_time_ms,s.best_time_us,s.total_time_ms,s.last_played_at,s.updated_at,s.metric,s.metadata,g.title AS game_title,g.icon AS game_icon " +
        "FROM kuro_game_user_stats s LEFT JOIN game_studio_games g ON g.id=s.game_id " +
        "WHERE s.user_id=? ORDER BY COALESCE(s.last_played_at,s.updated_at) DESC LIMIT 1000"
      ).bind(userId));
      gameStats = rawStats.filter(row => {
        let metadata = row.metadata;
        if (typeof metadata === "string") { try { metadata = JSON.parse(metadata); } catch (_) { metadata = {}; } }
        return !(metadata && typeof metadata === "object" && metadata.internalRankingMode === true);
      }).map(row => ({
        game_id: row.game_id, game_title: row.game_title || "名称未取得のゲーム", game_icon: row.game_icon || "",
        mode: row.mode || "default", plays: Number(row.plays || 0), wins: Number(row.wins || 0),
        losses: Number(row.losses || 0), draws: Number(row.draws || 0),
        best_score: row.best_score == null ? null : Number(row.best_score),
        best_time_ms: row.best_time_ms == null ? null : Number(row.best_time_ms),
        best_time_us: row.best_time_us == null ? null : Number(row.best_time_us),
        total_time_ms: Number(row.total_time_ms || 0), last_played_at: row.last_played_at || null,
        updated_at: row.updated_at || null, metric: row.metric || null
      }));
      gameStatsAvailable = true;
    } catch (error) {
      console.error("KURO Admin user game statistics read failed", String(error?.message || error).slice(0, 180));
    }
  }
  const gameSummary = gameStats.reduce((summary, row) => {
    summary.total_plays += row.plays; summary.total_wins += row.wins;
    summary.total_losses += row.losses; summary.total_draws += row.draws;
    summary.total_time_ms += row.total_time_ms;
    if (row.game_id) summary.game_ids.add(row.game_id);
    const playedAt = row.last_played_at || row.updated_at;
    if (playedAt && (!summary.last_played_at || Date.parse(playedAt) > Date.parse(summary.last_played_at))) summary.last_played_at = playedAt;
    return summary;
  }, { total_plays:0,total_wins:0,total_losses:0,total_draws:0,total_time_ms:0,last_played_at:null,game_ids:new Set() });
  const game_summary = {
    total_plays:gameSummary.total_plays, recorded_game_count:gameSummary.game_ids.size,
    total_wins:gameSummary.total_wins,total_losses:gameSummary.total_losses,total_draws:gameSummary.total_draws,
    total_time_ms:gameSummary.total_time_ms,last_played_at:gameSummary.last_played_at
  };
  let social = {
    available:false,posts:0,replies:0,likes_given:0,likes_received:0,followers:0,following:0,
    direct_messages_sent:0,group_messages_sent:0,groups_joined:0,direct_conversations:0
  };
  try {
    social = await fetchKuroSnsAdminUserStats(env, userId);
  } catch (error) {
    console.error("KURO Admin live SNS statistics read failed", String(error?.message || error).slice(0, 180));
  }
  return { game_summary, game_stats:gameStats, game_stats_available:gameStatsAvailable, social };
}


async function handlePublicStickers(db) {
  const rows = await getAll(db.prepare(
    "SELECT id,name,description,stickers_json,sort_order,updated_at FROM kuro_sns_sticker_packs WHERE is_published=1 ORDER BY sort_order ASC,updated_at DESC"
  ));
  const packs = rows.map(row => {
    let stickers = [];
    try { stickers = typeof row.stickers_json === "string" ? JSON.parse(row.stickers_json) : (row.stickers_json || []); } catch (_) {}
    return {
      id: String(row.id), name: String(row.name || ""), description: String(row.description || ""),
      stickers: (Array.isArray(stickers) ? stickers : []).map(item => ({
        id: String(item.id || ""), name: String(item.name || ""), imageUrl: String(item.imageUrl || "")
      })).filter(item => item.id && item.name && item.imageUrl)
    };
  }).filter(pack => pack.id && pack.name && pack.stickers.length);
  return { packs, source: "cloudflare-d1" };
}

export async function handleKuroEconomyRequest(request, env) {
  const origin = request.headers.get("Origin") || null;
  if (request.method === "OPTIONS") {
    const headers = {
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "authorization, apikey, content-type",
      "Access-Control-Max-Age": "600",
      "Vary": "Origin"
    };
    if (origin === "https://kurolab.cc.cd" || origin === "https://admin.kurolab.cc.cd") headers["Access-Control-Allow-Origin"] = origin;
    return new Response(null, { status: 204, headers });
  }

  try {
    const url = new URL(request.url);
    const isAdmin = url.pathname === "/api/kuro-economy/admin";
    const isStore = url.pathname === "/api/kuro-economy/store";
    const isNotifications = url.pathname === "/api/kuro-economy/notifications";
    const isLevelActivity = url.pathname === "/api/kuro-economy/level-activity";
    const isPublicCosmetics = url.pathname === "/api/kuro-economy/public-cosmetics";
    const isPublicStickers = url.pathname === "/api/kuro-economy/public-stickers";
    if (!isAdmin && !isStore && !isNotifications && !isLevelActivity && !isPublicCosmetics && !isPublicStickers) throw new KuroEconomyError(404, "not_found");
    const db = await requireDb(env, isNotifications ? "KURO_BACKEND_DB" : "KURO_STORE_DB");

    if (isPublicCosmetics) {
      if (request.method !== "GET") throw new KuroEconomyError(405, "GET required");
      const data = await handlePublicCosmetics(url, db);
      return response(data, 200, origin);
    }
    if (isPublicStickers) {
      if (request.method !== "GET") throw new KuroEconomyError(405, "GET required");
      const data = await handlePublicStickers(db);
      return response(data, 200, origin);
    }

    if (isStore && request.method === "GET") {
      const rows = await getAll(db.prepare(
        "SELECT id,item_key,name,description,category,icon,image_url,rarity,price_kc,is_free,sort_order FROM kuro_store_items WHERE is_active=1 AND deleted_at IS NULL ORDER BY sort_order ASC,created_at DESC"
      ));
      return response({ items: rows.map(row => ({ ...row, is_free: !!row.is_free })), source: "cloudflare-d1" }, 200, origin);
    }

    const user = await authenticate(request, db, env, {
      adminTool: isAdmin,
      studioTool: isStore && request.method === "POST" && (request.headers.get("X-KURO-Store-Tool") === "shop-studio")
    });

    if (isLevelActivity) {
      if (request.method !== "GET") throw new KuroEconomyError(405, "GET required");
      const data = await handleLevelActivity(db, user);
      return response(data, 200, origin);
    }
    if (isNotifications) {
      const notificationMirrors = [env?.KURO_SNS_DB, env?.KURO_STORE_DB, env?.KURO_ADMIN_DB];
      const data = await handleNotifications(request, db, user, notificationMirrors, env);
      return response(data, 200, origin);
    }
    if (request.method !== "POST") throw new KuroEconomyError(405, "POST required");
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > 32768) throw new KuroEconomyError(413, "Request body is too large.");
    let body;
    try { body = raw ? JSON.parse(raw) : {}; } catch (_) { throw new KuroEconomyError(400, "JSONが正しくありません。"); }
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new KuroEconomyError(400, "JSONが正しくありません。");
    const action = typeof body.action === "string" ? body.action : "";
    const requiresD1Authority = (isAdmin && ADMIN_WRITE_ACTIONS.has(action)) ||
      (isStore && (STORE_WRITE_ACTIONS.has(action) || STORE_STUDIO_WRITE_ACTIONS.has(action)));
    if (requiresD1Authority) await requireD1WriteAuthority(db);
    let data = isAdmin
      ? await handleAdmin(action, body, db, user)
      : await handleStore(action, body, db, user);
    if (isAdmin && action === "get_user_economy_detail") {
      const targetUserId = String(body.userId || "").trim();
      const extras = await readKuroAdminUserDetailExtras(env, targetUserId);
      data = { ...data, ...extras };
    }
    return response(data, 200, origin);
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) console.error("[KURO D1 economy]", String(error?.message || error).slice(0, 200));
    return response({ error: error?.message || "経済処理に失敗しました。" }, status, origin);
  }
}
