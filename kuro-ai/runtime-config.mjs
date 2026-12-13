export const KURO_AI_GAMES = Object.freeze([
  { gameId: "faa155cb-2143-4361-9a96-dc759d334e46", name: "UNON", runtime: "Durable Objects" },
  { gameId: "4ccccb72-d5db-4098-a7d4-1c28a0755e7b", name: "七ならべ", runtime: "Cloudflare D1" },
  { gameId: "2eb37847-1b7e-43e4-ad98-901d5b830ac4", name: "大富豪", runtime: "Cloudflare D1" },
]);

export const KURO_AI_DIFFICULTIES = Object.freeze(["easy", "normal", "hard", "expert"]);
const GAME_IDS = new Set(KURO_AI_GAMES.map(game => game.gameId));
const DEFAULT_GLOBAL_LIMIT = 30;
const DEFAULT_GAME_LIMIT = 15;
const DEFAULT_HUMAN_WAIT_SECONDS = 30;
const DEFAULT_ADAPTIVE_MIN_WAIT_SECONDS = 5;
const DEFAULT_ADAPTIVE_MAX_WAIT_SECONDS = 90;
const RESERVATION_TTL_MS = 24 * 60 * 60 * 1000;

export async function cleanupKuroAiActiveRooms(database, now = Date.now()) {
  if (!database) return 0;
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  if (!Number.isFinite(nowMs)) throw new Error("Invalid KURO AI reservation cleanup time");

  const timestamp = new Date(nowMs).toISOString();
  const cutoff = new Date(nowMs - RESERVATION_TTL_MS).toISOString();
  const result = await database.prepare(
    "DELETE FROM kuro_ai_active_rooms WHERE reserved_at < ? OR NOT EXISTS (" +
    "SELECT 1 FROM game_online_rooms r " +
    "WHERE r.id=kuro_ai_active_rooms.room_id AND r.game_id=kuro_ai_active_rooms.game_id " +
    "AND COALESCE(r.status,'') NOT IN ('closed','finished','cancelled','expired') " +
    "AND (r.expires_at IS NULL OR r.expires_at > ?))"
  ).bind(cutoff, timestamp).run();
  return Math.max(0, Number(result?.meta?.changes || 0));
}

export function defaultKuroAiSettings(enabled = false) {
  return {
    enabled: enabled === true,
    emergencyStop: false,
    // Test-release bots stay dormant by default and never resume merely because D1 quota resets.
    testReleaseEnabled: false,
    // AI LAB experiments run only when explicitly enabled in Admin.
    labAutoRunEnabled: false,
    humanWaitSeconds: DEFAULT_HUMAN_WAIT_SECONDS,
    adaptiveMatchmaking: false,
    adaptiveMinWaitSeconds: DEFAULT_ADAPTIVE_MIN_WAIT_SECONDS,
    adaptiveMaxWaitSeconds: DEFAULT_ADAPTIVE_MAX_WAIT_SECONDS,
    autoThrottleEnabled: true,
    maxAutonomousAdvancesPerTick: 12,
    maxConcurrentRooms: DEFAULT_GLOBAL_LIMIT,
    games: KURO_AI_GAMES.map(game => ({
      gameId: game.gameId,
      name: game.name,
      enabled: true,
      difficulty: "normal",
      humanWaitSeconds: null,
      maxConcurrentRooms: DEFAULT_GAME_LIMIT,
      maxAiPerRoom: ["4ccccb72-d5db-4098-a7d4-1c28a0755e7b", "2eb37847-1b7e-43e4-ad98-901d5b830ac4"].includes(game.gameId) ? 4 : 1,
    })),
  };
}

export function normalizeKuroAiSettings(input, fallback = defaultKuroAiSettings(false)) {
  const source = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  const base = fallback && typeof fallback === "object" ? fallback : defaultKuroAiSettings(false);
  const sourceGames = Array.isArray(source.games) ? source.games : [];
  const games = KURO_AI_GAMES.map(game => {
    const supplied = sourceGames.find(item => item && item.gameId === game.gameId) || {};
    const baseItem = (Array.isArray(base.games) ? base.games : []).find(item => item && item.gameId === game.gameId) || {};
    const difficulty = KURO_AI_DIFFICULTIES.includes(supplied.difficulty)
      ? supplied.difficulty
      : (KURO_AI_DIFFICULTIES.includes(baseItem.difficulty) ? baseItem.difficulty : "normal");
    return {
      gameId: game.gameId,
      name: game.name,
      enabled: supplied.enabled === undefined ? baseItem.enabled !== false : supplied.enabled === true,
      difficulty,
      maxConcurrentRooms: Math.max(1, Math.min(200, Math.floor(Number(
        supplied.maxConcurrentRooms ?? baseItem.maxConcurrentRooms ?? DEFAULT_GAME_LIMIT
      ) || DEFAULT_GAME_LIMIT))),
      // Seven and Daifugo have four seats; the AI share is configurable from zero to four. UNON keeps its current one-AI path.
      maxAiPerRoom: Math.max(0, Math.min(
        ["4ccccb72-d5db-4098-a7d4-1c28a0755e7b", "2eb37847-1b7e-43e4-ad98-901d5b830ac4"].includes(game.gameId) ? 4 : 1,
        Math.floor(Number(supplied.maxAiPerRoom ?? baseItem.maxAiPerRoom ?? (
          ["4ccccb72-d5db-4098-a7d4-1c28a0755e7b", "2eb37847-1b7e-43e4-ad98-901d5b830ac4"].includes(game.gameId) ? 4 : 1
        )) || 0)
      )),
      humanWaitSeconds: supplied.humanWaitSeconds === undefined
        ? (baseItem.humanWaitSeconds == null ? null : Math.max(0, Math.min(180, Math.floor(Number(baseItem.humanWaitSeconds) || 0))))
        : (supplied.humanWaitSeconds === null ? null : Math.max(0, Math.min(180, Math.floor(Number.isFinite(Number(supplied.humanWaitSeconds)) ? Number(supplied.humanWaitSeconds) : DEFAULT_HUMAN_WAIT_SECONDS)))),
    };
  });
  const humanWaitSeconds = Math.max(0, Math.min(180, Math.floor(Number(
    source.humanWaitSeconds ?? base.humanWaitSeconds ?? DEFAULT_HUMAN_WAIT_SECONDS
  ))));
  const adaptiveMinWaitSeconds = Math.max(0, Math.min(180, Math.floor(Number(
    source.adaptiveMinWaitSeconds ?? base.adaptiveMinWaitSeconds ?? DEFAULT_ADAPTIVE_MIN_WAIT_SECONDS
  ))));
  const adaptiveMaxWaitSeconds = Math.max(adaptiveMinWaitSeconds, Math.min(180, Math.floor(Number(
    source.adaptiveMaxWaitSeconds ?? base.adaptiveMaxWaitSeconds ?? DEFAULT_ADAPTIVE_MAX_WAIT_SECONDS
  ))));
  return {
    enabled: source.enabled === undefined ? base.enabled === true : source.enabled === true,
    emergencyStop: source.emergencyStop === undefined ? base.emergencyStop === true : source.emergencyStop === true,
    testReleaseEnabled: source.testReleaseEnabled === undefined ? base.testReleaseEnabled === true : source.testReleaseEnabled === true,
    labAutoRunEnabled: source.labAutoRunEnabled === undefined ? base.labAutoRunEnabled === true : source.labAutoRunEnabled === true,
    humanWaitSeconds,
    adaptiveMatchmaking: source.adaptiveMatchmaking === undefined ? base.adaptiveMatchmaking === true : source.adaptiveMatchmaking === true,
    adaptiveMinWaitSeconds,
    adaptiveMaxWaitSeconds,
    autoThrottleEnabled: source.autoThrottleEnabled === undefined ? base.autoThrottleEnabled !== false : source.autoThrottleEnabled === true,
    maxAutonomousAdvancesPerTick: Math.max(1, Math.min(12, Math.floor(Number(source.maxAutonomousAdvancesPerTick ?? base.maxAutonomousAdvancesPerTick ?? 12) || 12))),
    maxConcurrentRooms: Math.max(1, Math.min(500, Math.floor(Number(
      source.maxConcurrentRooms ?? base.maxConcurrentRooms ?? DEFAULT_GLOBAL_LIMIT
    ) || DEFAULT_GLOBAL_LIMIT))),
    games,
  };
}

export async function readKuroAiRuntimeSettings(database, env = {}) {
  if (!database) throw new Error("KURO_GAME_ONLINE_DB is not configured");
  // Global hard stop: keep all KURO AI matchmaking and AI-seat joins disabled,
  // regardless of persisted Admin settings or the legacy environment flag.
  const fallback = defaultKuroAiSettings(false);
  const row = await database.prepare(
    "SELECT settings_json FROM kuro_ai_runtime_settings WHERE config_id='global' LIMIT 1"
  ).first();
  let parsed = {};
  if (row && typeof row.settings_json === "string") {
    try { parsed = JSON.parse(row.settings_json); } catch (_) {
      throw new Error("KURO AI runtime settings are invalid JSON");
    }
  }
  const configured = normalizeKuroAiSettings(parsed, fallback);
  return {
    ...configured,
    enabled: false,
    // Do not interrupt AI turns in rooms that already exist; this only blocks new AI joins.
    emergencyStop: false,
    games: configured.games.map(game => ({ ...game, enabled: false, maxAiPerRoom: 0 })),
  };
}

export function getKuroAiGameSettings(settings, gameId) {
  const normalized = normalizeKuroAiSettings(settings);
  const game = normalized.games.find(item => item.gameId === String(gameId));
  if (!game) return { enabled: false, difficulty: "normal", maxConcurrentRooms: 1, maxAiPerRoom: 0 };
  return {
    enabled: normalized.enabled && !normalized.emergencyStop && game.enabled,
    difficulty: game.difficulty,
    humanWaitSeconds: game.humanWaitSeconds == null ? normalized.humanWaitSeconds : game.humanWaitSeconds,
    hasCustomHumanWait: game.humanWaitSeconds != null,
    adaptiveMatchmaking: normalized.adaptiveMatchmaking,
    adaptiveMinWaitSeconds: normalized.adaptiveMinWaitSeconds,
    adaptiveMaxWaitSeconds: normalized.adaptiveMaxWaitSeconds,
    emergencyStop: normalized.emergencyStop,
    autoThrottleEnabled: normalized.autoThrottleEnabled,
    maxAutonomousAdvancesPerTick: normalized.maxAutonomousAdvancesPerTick,
    maxConcurrentRooms: game.maxConcurrentRooms,
    maxAiPerRoom: game.maxAiPerRoom,
    globalEnabled: normalized.enabled,
    globalMaxConcurrentRooms: normalized.maxConcurrentRooms,
  };
}

export async function reserveKuroAiRoom(database, gameId, roomId, settings) {
  const runtime = normalizeKuroAiSettings(settings);
  const game = runtime.games.find(item => item.gameId === String(gameId));
  if (!game || !runtime.enabled || runtime.emergencyStop || !game.enabled) return { ok: false, code: "AI_DISABLED" };
  const existing = await database.prepare(
    "SELECT room_id FROM kuro_ai_active_rooms WHERE game_id=? AND room_id=? LIMIT 1"
  ).bind(String(gameId), String(roomId)).first();
  if (existing) return { ok: true, alreadyReserved: true };

  const now = Date.now();
  const timestamp = new Date(now).toISOString();
  const cutoff = new Date(now - RESERVATION_TTL_MS).toISOString();
  await cleanupKuroAiActiveRooms(database, now);
  const result = await database.prepare(
    "INSERT OR IGNORE INTO kuro_ai_active_rooms(game_id,room_id,status,reserved_at) " +
    "SELECT ?,?, 'waiting', ? WHERE " +
    "(SELECT COUNT(*) FROM kuro_ai_active_rooms WHERE reserved_at>=?) < ? AND " +
    "(SELECT COUNT(*) FROM kuro_ai_active_rooms WHERE game_id=? AND reserved_at>=?) < ?"
  ).bind(
    String(gameId), String(roomId), timestamp, cutoff, runtime.maxConcurrentRooms,
    String(gameId), cutoff, game.maxConcurrentRooms
  ).run();
  if (Number(result?.meta?.changes || 0) === 1) return { ok: true, alreadyReserved: false };

  const raced = await database.prepare(
    "SELECT room_id FROM kuro_ai_active_rooms WHERE game_id=? AND room_id=? LIMIT 1"
  ).bind(String(gameId), String(roomId)).first();
  if (raced) return { ok: true, alreadyReserved: true };
  const counts = await database.prepare(
    "SELECT COUNT(*) AS total, SUM(CASE WHEN game_id=? THEN 1 ELSE 0 END) AS game_total " +
    "FROM kuro_ai_active_rooms WHERE reserved_at>=?"
  ).bind(String(gameId), cutoff).first();
  return {
    ok: false,
    code: "AI_LIMIT_REACHED",
    activeRooms: Math.max(0, Number(counts?.total || 0)),
    activeGameRooms: Math.max(0, Number(counts?.game_total || 0)),
  };
}

export async function setKuroAiRoomStatus(database, gameId, roomId, status) {
  if (!database || !["waiting", "playing"].includes(status)) return;
  await database.prepare(
    "UPDATE kuro_ai_active_rooms SET status=? WHERE game_id=? AND room_id=?"
  ).bind(status, String(gameId), String(roomId)).run();
}

export async function releaseKuroAiRoom(database, gameId, roomId) {
  if (!database) return;
  await database.prepare(
    "DELETE FROM kuro_ai_active_rooms WHERE game_id=? AND room_id=?"
  ).bind(String(gameId), String(roomId)).run();
}
