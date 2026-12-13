// KURO cross-service database mirror. Economy authority is active in production D1.
const SUPABASE_URL = "https://cprvpphlfpmiegjiutjn.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_BYPUfB0lrh26jV8_6ZQnpQ_wfAKOVyn";
const PULL_RPC = "/rest/v1/rpc/kuro_cloudflare_sync_pull";
const ACK_RPC = "/rest/v1/rpc/kuro_cloudflare_sync_ack";
const BATCH_SIZE = 1000;

const schemaInitializationCache = new WeakMap();

function ensureSchemaOnce(db, key, initialize) {
  if (!db || (typeof db !== "object" && typeof db !== "function")) {
    return Promise.reject(new Error("A D1 database binding is required"));
  }
  let initialized = schemaInitializationCache.get(db);
  if (!initialized) {
    initialized = new Map();
    schemaInitializationCache.set(db, initialized);
  }
  if (initialized.has(key)) return initialized.get(key);
  const pending = Promise.resolve().then(initialize).catch(error => {
    initialized.delete(key);
    throw error;
  });
  initialized.set(key, pending);
  return pending;
}

const SYNC_TARGETS = Object.freeze({
  "profiles": [
    "APP",
    "BACKEND",
    "ADMIN",
    "GAME_DATA",
    "GAME_ONLINE",
    "STORE"
  ],
  "notifications": [
    "BACKEND",
    "ADMIN",
    "STORE"
  ],
  "account_suspensions": [
    "ADMIN",
    "BACKEND",
    "STORE"
  ],
  // Supabase is the canonical role source; mirror every grant, role change and revoke into ADMIN D1.
  // Do not add admin_users to D1_AUTHORITATIVE_TARGETS or its events will be acknowledged without applying.
  "admin_users": [
    "ADMIN",
  ],
  "push_subscriptions": [
    "BACKEND"
  ],
  "account_suspension_appeal_messages": [
    "ADMIN"
  ],
  "account_suspension_appeals": [
    "ADMIN"
  ],
  "admin_audit_logs": [
    "ADMIN"
  ],
  "admin_email_logs": [
    "ADMIN"
  ],
  "admin_message_reads": [
    "ADMIN"
  ],
  "admin_messages": [
    "ADMIN"
  ],
  "kuro_ip_ban_logs": [
    "ADMIN"
  ],
  "kuro_ip_bans": [
    "ADMIN"
  ],
  "kuro_security_events": [
    "ADMIN"
  ],
  "user_last_activity": [
    "ADMIN"
  ],
  "kuro_username_auth_rate_limits": [
    "BACKEND"
  ],
});

// This allowlist contains only retained Supabase public tables that have an explicit
// D1 destination. D1-internal bookkeeping tables are never accepted as outbox sources.
const SYNC_TABLES = new Set(Object.keys(SYNC_TARGETS));

for (const tableName of SYNC_TABLES) {
  if (!Array.isArray(SYNC_TARGETS[tableName]) || !SYNC_TARGETS[tableName].length) {
    throw new Error("Missing multi-D1 routing for sync table: " + tableName);
  }
}

// Legacy favorites events are acknowledged without being copied to D1.
const RETIRED_SYNC_TABLES = new Set([
  "sns_user_reports",
  "portal_favorites",
  "chat_conversations",
  "chat_message_hides",
  "chat_message_reads",
  "chat_messages",
  "follows",
  "group_chat_members",
  "group_chat_mentions",
  "group_chat_message_reads",
  "group_chat_messages",
  "group_conversations",
  "post_likes",
  "post_replies",
  "posts",
  "portal_announcements",
  "pro_user_controls",
  "pro_invitations",
  "pro_applications",
  // Supabase public tables dropped on 2026-12-03. Acknowledge delayed
  // outbox events without copying these retired datasets into Cloudflare D1.
  "__kuro_economy_mirror_control",
  "feature_flags",
  "game_activity_presence",
  "game_daifugo_private_sessions",
  "game_daifugo_room_ready",
  "game_online_matchmaking",
  "game_online_room_members",
  "game_online_room_messages",
  "game_online_rooms",
  "game_online_settings",
  "game_saves",
  "game_scores",
  "game_sevens_private_sessions",
  "game_sevens_results",
  "game_sevens_room_votes",
  "game_studio_games",
  "game_tictactoe_verified_events",
  "game_tictactoe_verified_stats",
  "game_verification_sessions",
  "game_world_blocks",
  "kuro_coin_balances",
  "kuro_coin_game_rewards",
  "kuro_coin_ledger",
  "kuro_coin_verified_game_events",
  "kuro_economy_pending_events",
  "kuro_game_play_events",
  "kuro_game_user_stats",
  "kuro_game_win_events",
  "kuro_level_coin_reward_claims",
  "kuro_level_coin_rewards",
  "kuro_level_game_rewards",
  "kuro_level_ledger",
  "kuro_level_system_settings",
  "kuro_level_thresholds",
  "kuro_level_users",
  "kuro_store_design_drafts",
  "kuro_store_equipped_items",
  "kuro_store_items",
  "kuro_store_studio_members",
  "kuro_store_transactions",
  "kuro_store_user_inventory",
  "kurogames_home_banners",
  "portal_favorites",
  "portal_history",
  "portal_preferences",
  "portal_request_notifications",
  "portal_requests",
  "public_chat_daily_stats",
  "public_chat_messages",
  "usage_events",
  "werewolf_action_receipts",
  "werewolf_chat_messages",
  "werewolf_private_sessions",
  "werewolf_rooms",
  "kuro_username_accounts",
  "game_tictactoe_events_archive",
  "game_tictactoe_stats_archive"
]);;
const D1_ALWAYS_AUTHORITATIVE_TABLES = new Set([
  // Push endpoints, cloud saves, Studio game publishing, and generic multiplayer rooms are written through authenticated Cloudflare D1 APIs.
  "push_subscriptions", "game_saves", "game_world_blocks", "game_studio_games", "game_online_settings",
  "game_online_rooms", "game_online_room_members", "game_online_room_messages",
  // Studio game content and online feature settings are D1-authoritative; do not replay legacy Postgres mirror events.
  // Real-time game activity now writes directly through the authenticated
  // Worker endpoint; do not replay older Postgres presence events over D1.
  // Portal telemetry and the shared account activity timeline now write directly to ADMIN D1.
  "usage_events", "user_last_activity", "feature_flags",
  // IP/CIDR restrictions and their append-only history are now written directly to ADMIN D1.
  "kuro_ip_bans", "kuro_ip_ban_logs",
  "game_activity_presence",
  // Administration and moderation write authority lives in the ADMIN database. Other
  // routed databases still receive PostgreSQL compatibility projections where needed.
  // Seven's, Daifugo's, and Werewolf's private game state is written by
  // authenticated D1 engines; never replay older PostgreSQL mirror events.
  "game_sevens_private_sessions", "game_sevens_room_votes",
  "game_daifugo_private_sessions", "game_daifugo_room_ready",
  "werewolf_private_sessions", "werewolf_action_receipts"
]);

const D1_AUTHORITATIVE_TARGETS = Object.freeze({
  // Account and admin roles are provisioned in Supabase and must be mirrored to ADMIN D1.
  "account_suspensions": new Set(["ADMIN"]),
  "admin_messages": new Set(["ADMIN"]),
  "account_suspension_appeals": new Set(["ADMIN"]),
  "account_suspension_appeal_messages": new Set(["ADMIN"]),
  "kurogames_home_banners": new Set(["BACKEND"])
});

const D1_AUTHORITATIVE_TABLES = new Set([
  "kuro_coin_balances", "kuro_coin_game_rewards", "kuro_coin_ledger",
  "kuro_level_coin_reward_claims", "kuro_level_coin_rewards", "kuro_level_game_rewards",
  "kuro_level_ledger", "kuro_level_system_settings", "kuro_level_thresholds", "kuro_level_users",
  "kuro_store_items", "kuro_store_design_drafts", "kuro_store_studio_members",
  "kuro_store_equipped_items", "kuro_store_user_inventory", "kuro_store_transactions"
]);

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });
}



async function ensureEconomySchema(db) {
  return ensureSchemaOnce(db, "economy-schema", async () => {
  const statements = [
    "CREATE TABLE IF NOT EXISTS kuro_economy_pending_events (id TEXT PRIMARY KEY, event_type TEXT NOT NULL, source_table TEXT NOT NULL, source_id TEXT NOT NULL, user_id TEXT NOT NULL, game_id TEXT, mode TEXT, submission_id TEXT, cpu_difficulty TEXT, verified_score INTEGER, result TEXT, created_at TEXT NOT NULL)",
    "CREATE UNIQUE INDEX IF NOT EXISTS kuro_economy_pending_event_source_uq ON kuro_economy_pending_events(event_type, source_table, source_id)",
    "CREATE TABLE IF NOT EXISTS kuro_economy_processed_events (event_id TEXT PRIMARY KEY, process_state INTEGER NOT NULL DEFAULT 0, processed_at TEXT NOT NULL)",
    "CREATE UNIQUE INDEX IF NOT EXISTS kuro_coin_ledger_game_award_uq ON kuro_coin_ledger(user_id, source_game_id, source_submission_id) WHERE transaction_type='game_win_reward' AND source_game_id IS NOT NULL AND source_submission_id IS NOT NULL",
    "CREATE UNIQUE INDEX IF NOT EXISTS kuro_level_ledger_submission_uq ON kuro_level_ledger(user_id, source_game_id, source_mode, source_submission_id) WHERE source_submission_id IS NOT NULL",
    "CREATE UNIQUE INDEX IF NOT EXISTS kuro_level_coin_claim_user_level_uq ON kuro_level_coin_reward_claims(user_id, level)",
    "CREATE UNIQUE INDEX IF NOT EXISTS kuro_store_item_key_uq ON kuro_store_items(item_key)",
    "CREATE INDEX IF NOT EXISTS kuro_store_drafts_owner_updated_idx ON kuro_store_design_drafts(created_by, updated_at DESC)",
    "CREATE INDEX IF NOT EXISTS kuro_store_studio_member_active_idx ON kuro_store_studio_members(is_active, role)",
    "CREATE UNIQUE INDEX IF NOT EXISTS kuro_store_inventory_user_item_uq ON kuro_store_user_inventory(user_id, item_id)",
    "CREATE UNIQUE INDEX IF NOT EXISTS kuro_store_transaction_request_uq ON kuro_store_transactions(user_id, request_id) WHERE request_id IS NOT NULL",
    "CREATE INDEX IF NOT EXISTS kuro_notifications_recipient_created_idx ON notifications(recipient_id, created_at DESC)",
    "CREATE TABLE IF NOT EXISTS kuro_economy_schema_meta (id INTEGER PRIMARY KEY CHECK (id=1), version INTEGER NOT NULL, updated_at TEXT NOT NULL)",
  ];
  await db.batch(statements.map(sql => db.prepare(sql)));

  // Keep mirroring legacy Supabase writes until the explicit D1 authority switch.
  await db.prepare("CREATE TABLE IF NOT EXISTS __kuro_economy_mirror_control (id INTEGER PRIMARY KEY CHECK (id=1), snapshot_ready INTEGER NOT NULL DEFAULT 0, snapshot_at TEXT, d1_write_authority INTEGER NOT NULL DEFAULT 0)").run();
  const controlInfo = await db.prepare("PRAGMA table_info('__kuro_economy_mirror_control')").all();
  const controlColumns = Array.isArray(controlInfo?.results) ? controlInfo.results : [];
  if (!controlColumns.some(column => column.name === "d1_write_authority")) {
    await db.prepare("ALTER TABLE __kuro_economy_mirror_control ADD COLUMN d1_write_authority INTEGER NOT NULL DEFAULT 0").run();
  }
  await db.prepare("INSERT OR IGNORE INTO __kuro_economy_mirror_control(id,snapshot_ready,d1_write_authority) VALUES(1,0,0)").run();

  const current = await db.prepare(
    "SELECT version FROM kuro_economy_schema_meta WHERE id=1"
  ).first();
  if (Number(current?.version || 0) < 5) {
    const triggerStatements = [
      "DROP TRIGGER IF EXISTS kuro_economy_coin_notification",
      "CREATE TRIGGER kuro_economy_coin_notification AFTER INSERT ON kuro_coin_ledger WHEN NEW.amount > 0 AND (COALESCE((SELECT d1_write_authority FROM __kuro_economy_mirror_control WHERE id=1),0)=1 OR EXISTS(SELECT 1 FROM kuro_economy_pending_events p JOIN kuro_economy_processed_events e ON e.event_id=p.id WHERE p.user_id=NEW.user_id AND e.process_state=1)) BEGIN INSERT INTO notifications(id,recipient_id,actor_id,type,created_at,notification_details) VALUES(lower(hex(randomblob(4)))||'-'||lower(hex(randomblob(2)))||'-4'||substr(lower(hex(randomblob(2))),2)||'-a'||substr(lower(hex(randomblob(2))),2)||'-'||lower(hex(randomblob(6))),NEW.user_id,NEW.user_id,'coin_reward',NEW.created_at,json_object('ledgerId',NEW.id,'amount',NEW.amount,'balanceAfter',NEW.balance_after,'description',NEW.description,'transactionType',NEW.transaction_type,'gameId',NEW.source_game_id,'mode',NEW.source_mode,'createdAt',NEW.created_at)); END",
      "DROP TRIGGER IF EXISTS kuro_economy_level_coin_claim",
      "CREATE TRIGGER kuro_economy_level_coin_claim AFTER INSERT ON kuro_level_coin_reward_claims WHEN (COALESCE((SELECT d1_write_authority FROM __kuro_economy_mirror_control WHERE id=1),0)=1 OR EXISTS(SELECT 1 FROM kuro_economy_pending_events p JOIN kuro_economy_processed_events e ON e.event_id=p.id WHERE p.user_id=NEW.user_id AND e.process_state=1)) BEGIN INSERT OR IGNORE INTO kuro_coin_balances(user_id,balance,updated_at) VALUES(NEW.user_id,0,NEW.created_at); UPDATE kuro_coin_balances SET balance=balance+NEW.reward_amount,updated_at=NEW.created_at WHERE user_id=NEW.user_id; INSERT OR IGNORE INTO kuro_coin_ledger(id,user_id,amount,balance_after,transaction_type,description,metadata,created_at) SELECT NEW.id,NEW.user_id,NEW.reward_amount,balance,'level_reward','レベル到達報酬：Lv.'||NEW.level,json_object('source','kuro_level_milestone','level',NEW.level,'claimId',NEW.id),NEW.created_at FROM kuro_coin_balances WHERE user_id=NEW.user_id; UPDATE kuro_level_coin_reward_claims SET balance_after=(SELECT balance FROM kuro_coin_balances WHERE user_id=NEW.user_id),coin_ledger_id=NEW.id WHERE id=NEW.id; END",
      "DROP TRIGGER IF EXISTS kuro_economy_level_insert",
      "CREATE TRIGGER kuro_economy_level_insert AFTER INSERT ON kuro_level_users WHEN NEW.current_level > 1 AND (COALESCE((SELECT d1_write_authority FROM __kuro_economy_mirror_control WHERE id=1),0)=1 OR EXISTS(SELECT 1 FROM kuro_economy_pending_events p JOIN kuro_economy_processed_events e ON e.event_id=p.id WHERE p.user_id=NEW.user_id AND e.process_state=1)) BEGIN INSERT OR IGNORE INTO kuro_level_coin_reward_claims(id,user_id,level,reward_amount,balance_after,coin_ledger_id,created_at) SELECT lower(hex(randomblob(4)))||'-'||lower(hex(randomblob(2)))||'-4'||substr(lower(hex(randomblob(2))),2)||'-a'||substr(lower(hex(randomblob(2))),2)||'-'||lower(hex(randomblob(6))),NEW.user_id,r.level,r.reward_amount,0,NULL,NEW.updated_at FROM kuro_level_coin_rewards r WHERE r.enabled=1 AND r.reward_amount>0 AND r.level>1 AND r.level<=NEW.current_level ORDER BY r.level; INSERT INTO notifications(id,recipient_id,actor_id,type,created_at,notification_details) VALUES(lower(hex(randomblob(4)))||'-'||lower(hex(randomblob(2)))||'-4'||substr(lower(hex(randomblob(2))),2)||'-a'||substr(lower(hex(randomblob(2))),2)||'-'||lower(hex(randomblob(6))),NEW.user_id,NEW.user_id,'level_up',NEW.updated_at,json_object('fromLevel',1,'toLevel',NEW.current_level,'source','kuro_level_system')); END",
      "DROP TRIGGER IF EXISTS kuro_economy_level_update",
      "CREATE TRIGGER kuro_economy_level_update AFTER UPDATE OF current_level ON kuro_level_users WHEN NEW.current_level > OLD.current_level AND (COALESCE((SELECT d1_write_authority FROM __kuro_economy_mirror_control WHERE id=1),0)=1 OR EXISTS(SELECT 1 FROM kuro_economy_pending_events p JOIN kuro_economy_processed_events e ON e.event_id=p.id WHERE p.user_id=NEW.user_id AND e.process_state=1)) BEGIN INSERT OR IGNORE INTO kuro_level_coin_reward_claims(id,user_id,level,reward_amount,balance_after,coin_ledger_id,created_at) SELECT lower(hex(randomblob(4)))||'-'||lower(hex(randomblob(2)))||'-4'||substr(lower(hex(randomblob(2))),2)||'-a'||substr(lower(hex(randomblob(2))),2)||'-'||lower(hex(randomblob(6))),NEW.user_id,r.level,r.reward_amount,0,NULL,NEW.updated_at FROM kuro_level_coin_rewards r WHERE r.enabled=1 AND r.reward_amount>0 AND r.level>OLD.current_level AND r.level<=NEW.current_level ORDER BY r.level; INSERT INTO notifications(id,recipient_id,actor_id,type,created_at,notification_details) VALUES(lower(hex(randomblob(4)))||'-'||lower(hex(randomblob(2)))||'-4'||substr(lower(hex(randomblob(2))),2)||'-a'||substr(lower(hex(randomblob(2))),2)||'-'||lower(hex(randomblob(6))),NEW.user_id,NEW.user_id,'level_up',NEW.updated_at,json_object('fromLevel',OLD.current_level,'toLevel',NEW.current_level,'source','kuro_level_system')); END",
      "DROP TRIGGER IF EXISTS kuro_economy_process_pending_event",
      "CREATE TRIGGER kuro_economy_process_pending_event AFTER INSERT ON kuro_economy_pending_events BEGIN INSERT OR IGNORE INTO kuro_economy_processed_events(event_id,process_state,processed_at) VALUES(NEW.id,0,datetime('now')); UPDATE kuro_economy_processed_events SET process_state=1,processed_at=datetime('now') WHERE event_id=NEW.id AND process_state=0; INSERT OR IGNORE INTO kuro_level_ledger(id,user_id,xp_amount,total_xp_after,source_game_id,source_mode,source_win_event_id,reason,created_by,created_at,source_submission_id) SELECT NEW.id,NEW.user_id,CASE WHEN COALESCE((SELECT enabled FROM kuro_level_system_settings WHERE singleton=1),1)<>1 THEN 0 WHEN EXISTS(SELECT 1 FROM kuro_level_game_rewards WHERE game_id=NEW.game_id) THEN COALESCE((SELECT xp_per_win FROM kuro_level_game_rewards WHERE game_id=NEW.game_id AND enabled=1),0) ELSE COALESCE((SELECT default_win_xp FROM kuro_level_system_settings WHERE singleton=1),100) END,0,NEW.game_id,NEW.mode,NULL,'ゲーム勝利報酬',NULL,NEW.created_at,NEW.submission_id WHERE NEW.event_type='xp_win' AND (SELECT process_state FROM kuro_economy_processed_events WHERE event_id=NEW.id)=1 AND CASE WHEN COALESCE((SELECT enabled FROM kuro_level_system_settings WHERE singleton=1),1)<>1 THEN 0 WHEN EXISTS(SELECT 1 FROM kuro_level_game_rewards WHERE game_id=NEW.game_id) THEN COALESCE((SELECT xp_per_win FROM kuro_level_game_rewards WHERE game_id=NEW.game_id AND enabled=1),0) ELSE COALESCE((SELECT default_win_xp FROM kuro_level_system_settings WHERE singleton=1),100) END>0 AND NOT EXISTS(SELECT 1 FROM kuro_level_ledger WHERE user_id=NEW.user_id AND source_game_id=NEW.game_id AND source_mode=NEW.mode AND source_submission_id=NEW.submission_id); INSERT OR IGNORE INTO kuro_level_users(user_id,total_xp,current_level,updated_at) SELECT NEW.user_id,0,1,NEW.created_at WHERE (SELECT process_state FROM kuro_economy_processed_events WHERE event_id=NEW.id)=1 AND EXISTS(SELECT 1 FROM kuro_level_ledger WHERE id=NEW.id); UPDATE kuro_level_users SET total_xp=total_xp+(SELECT xp_amount FROM kuro_level_ledger WHERE id=NEW.id),current_level=(SELECT COALESCE(MAX(level),1) FROM kuro_level_thresholds WHERE required_xp<=total_xp+(SELECT xp_amount FROM kuro_level_ledger WHERE id=NEW.id)),updated_at=NEW.created_at WHERE user_id=NEW.user_id AND (SELECT process_state FROM kuro_economy_processed_events WHERE event_id=NEW.id)=1 AND EXISTS(SELECT 1 FROM kuro_level_ledger WHERE id=NEW.id); UPDATE kuro_level_ledger SET total_xp_after=(SELECT total_xp FROM kuro_level_users WHERE user_id=NEW.user_id) WHERE id=NEW.id AND (SELECT process_state FROM kuro_economy_processed_events WHERE event_id=NEW.id)=1; INSERT OR IGNORE INTO kuro_coin_balances(user_id,balance,updated_at) SELECT NEW.user_id,0,NEW.created_at WHERE (SELECT process_state FROM kuro_economy_processed_events WHERE event_id=NEW.id)=1 AND (NEW.event_type IN ('coin_verified_game','coin_verified_win','coin_werewolf')) AND ((NEW.event_type='coin_verified_game' AND ((NEW.game_id IN ('faa155cb-2143-4361-9a96-dc759d334e46','2eb37847-1b7e-43e4-ad98-901d5b830ac4') AND NEW.mode='wins-online') OR (NEW.game_id='4ccccb72-d5db-4098-a7d4-1c28a0755e7b' AND NEW.mode='online') OR (NEW.game_id='903a4c45-37bb-4a4b-a259-a5a8245de998' AND NEW.mode IN ('werewolf_villager_wins','werewolf_wolf_wins')))) OR (NEW.event_type='coin_verified_win' AND ((NEW.game_id IN ('faa155cb-2143-4361-9a96-dc759d334e46','2eb37847-1b7e-43e4-ad98-901d5b830ac4') AND NEW.mode='wins-online') OR (NEW.game_id='4ccccb72-d5db-4098-a7d4-1c28a0755e7b' AND NEW.mode='online') OR (NEW.game_id='903a4c45-37bb-4a4b-a259-a5a8245de998' AND NEW.mode IN ('werewolf_villager_wins','werewolf_wolf_wins')))) OR (NEW.event_type='coin_werewolf' AND NEW.game_id='903a4c45-37bb-4a4b-a259-a5a8245de998' AND NEW.mode IN ('werewolf_villager_wins','werewolf_wolf_wins'))) AND upper(COALESCE(NEW.cpu_difficulty,'NONE'))='NONE' AND EXISTS(SELECT 1 FROM kuro_coin_game_rewards gr WHERE gr.game_id=NEW.game_id AND gr.mode=NEW.mode AND gr.required_cpu_difficulty='NONE' AND gr.enabled=1 AND gr.reward_type='fixed' AND gr.reward_amount BETWEEN 1 AND 1000); INSERT OR IGNORE INTO kuro_coin_ledger(id,user_id,amount,balance_after,transaction_type,source_game_id,source_mode,source_submission_id,description,metadata,created_at) SELECT NEW.id,NEW.user_id,gr.reward_amount,(SELECT balance FROM kuro_coin_balances WHERE user_id=NEW.user_id)+gr.reward_amount,'game_win_reward',NEW.game_id,NEW.mode,NEW.submission_id,gr.reward_label,json_object('cpuDifficulty','NONE','source','verified-online-win','rewardType','fixed'),NEW.created_at FROM kuro_coin_game_rewards gr WHERE (SELECT process_state FROM kuro_economy_processed_events WHERE event_id=NEW.id)=1 AND NEW.event_type IN ('coin_verified_game','coin_verified_win','coin_werewolf') AND ((NEW.event_type='coin_verified_game' AND ((NEW.game_id IN ('faa155cb-2143-4361-9a96-dc759d334e46','2eb37847-1b7e-43e4-ad98-901d5b830ac4') AND NEW.mode='wins-online') OR (NEW.game_id='4ccccb72-d5db-4098-a7d4-1c28a0755e7b' AND NEW.mode='online') OR (NEW.game_id='903a4c45-37bb-4a4b-a259-a5a8245de998' AND NEW.mode IN ('werewolf_villager_wins','werewolf_wolf_wins')))) OR (NEW.event_type='coin_verified_win' AND ((NEW.game_id IN ('faa155cb-2143-4361-9a96-dc759d334e46','2eb37847-1b7e-43e4-ad98-901d5b830ac4') AND NEW.mode='wins-online') OR (NEW.game_id='4ccccb72-d5db-4098-a7d4-1c28a0755e7b' AND NEW.mode='online') OR (NEW.game_id='903a4c45-37bb-4a4b-a259-a5a8245de998' AND NEW.mode IN ('werewolf_villager_wins','werewolf_wolf_wins')))) OR (NEW.event_type='coin_werewolf' AND NEW.game_id='903a4c45-37bb-4a4b-a259-a5a8245de998' AND NEW.mode IN ('werewolf_villager_wins','werewolf_wolf_wins'))) AND upper(COALESCE(NEW.cpu_difficulty,'NONE'))='NONE' AND gr.game_id=NEW.game_id AND gr.mode=NEW.mode AND gr.required_cpu_difficulty='NONE' AND gr.enabled=1 AND gr.reward_type='fixed' AND gr.reward_amount BETWEEN 1 AND 1000 AND NOT EXISTS(SELECT 1 FROM kuro_coin_ledger l WHERE l.user_id=NEW.user_id AND l.source_game_id=NEW.game_id AND l.source_submission_id=NEW.submission_id AND l.transaction_type='game_win_reward'); UPDATE kuro_coin_balances SET balance=(SELECT balance_after FROM kuro_coin_ledger WHERE id=NEW.id),updated_at=NEW.created_at WHERE user_id=NEW.user_id AND EXISTS(SELECT 1 FROM kuro_coin_ledger WHERE id=NEW.id AND transaction_type='game_win_reward'); UPDATE kuro_economy_processed_events SET process_state=2,processed_at=datetime('now') WHERE event_id=NEW.id AND process_state=1; END",
    ];
    await db.batch(triggerStatements.map(sql => db.prepare(sql)));
    await db.prepare(
      "INSERT INTO kuro_economy_schema_meta(id,version,updated_at) VALUES(1,5,datetime('now')) ON CONFLICT(id) DO UPDATE SET version=excluded.version,updated_at=excluded.updated_at"
    ).run();
  }
  });
}
async function ensureStateTable(db) {
  return ensureSchemaOnce(db, "sync-state", async () => {
  await db.prepare(`
    CREATE TABLE IF NOT EXISTS __kuro_cloudflare_sync_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      last_attempt_at TEXT,
      last_success_at TEXT,
      last_event_id TEXT,
      last_batch_size INTEGER NOT NULL DEFAULT 0,
      total_events INTEGER NOT NULL DEFAULT 0,
      last_error TEXT
    )
  `).run();
  await db.prepare(
    "INSERT OR IGNORE INTO __kuro_cloudflare_sync_state (id, last_batch_size, total_events) VALUES (1, 0, 0)"
  ).run();
  });
}

function quoteIdentifier(value) {
  if (typeof value !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) {
    throw new Error("Sync event contains an invalid SQL identifier");
  }
  return '"' + value + '"';
}

function toD1Value(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Sync event contains a non-finite number");
    return value;
  }
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function makeDeleteStatement(db, tableName, key) {
  if (!key || typeof key !== "object" || Array.isArray(key)) {
    throw new Error("Sync delete event is missing its primary key");
  }
  const entries = Object.entries(key);
  if (!entries.length) throw new Error("Sync delete event has an empty primary key");
  const where = entries.map(([column]) => quoteIdentifier(column) + " = ?").join(" AND ");
  return db.prepare("DELETE FROM " + quoteIdentifier(tableName) + " WHERE " + where)
    .bind(...entries.map(([, value]) => toD1Value(value)));
}

function makeUpsertStatement(db, tableName, row) {
  if (!row || typeof row !== "object" || Array.isArray(row)) {
    throw new Error("Sync upsert event is missing its row data");
  }
  const entries = Object.entries(row);
  if (!entries.length) throw new Error("Sync upsert event contains an empty row");
  const columns = entries.map(([column]) => quoteIdentifier(column)).join(", ");
  const placeholders = entries.map(() => "?").join(", ");
  const values = entries.map(([, value]) => toD1Value(value));
  if (tableName === "profiles") {
    const assignments = entries.filter(([column]) => column !== "id").map(([column]) => quoteIdentifier(column) + " = excluded." + quoteIdentifier(column)).join(", ");
    return db.prepare(
      "INSERT INTO " + quoteIdentifier(tableName) + " (" + columns + ") VALUES (" + placeholders + ")" +
      " ON CONFLICT(" + quoteIdentifier("id") + ") DO UPDATE SET " + assignments +
      " WHERE julianday(excluded." + quoteIdentifier("updated_at") + ") > julianday(" + quoteIdentifier(tableName) + "." + quoteIdentifier("updated_at") + ")"
    ).bind(...values);
  }
  const conflictAction = tableName === "kuro_economy_pending_events" ? "INSERT OR IGNORE INTO " : "INSERT OR REPLACE INTO ";
  return db.prepare(conflictAction + quoteIdentifier(tableName) + " (" + columns + ") VALUES (" + placeholders + ")").bind(...values);
}

async function callSyncRpc(path, secret, body) {
  const response = await fetch(SUPABASE_URL + path, {
    method: "POST",
    headers: {
      "apikey": SUPABASE_PUBLISHABLE_KEY,
      "Authorization": "Bearer " + SUPABASE_PUBLISHABLE_KEY,
      "Content-Type": "application/json",
      "Accept": "application/json"
    },
    body: JSON.stringify({ ...body, p_secret: secret }),
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) {
    // Never log the RPC body: it can contain sensitive database diagnostics.
    throw new Error("Supabase sync RPC failed with HTTP " + response.status);
  }
  return response.json();
}

async function updateSyncState(db, values) {
  await db.prepare(`
    UPDATE __kuro_cloudflare_sync_state
    SET last_attempt_at = datetime('now'),
        last_success_at = COALESCE(?, last_success_at),
        last_event_id = COALESCE(?, last_event_id),
        last_batch_size = ?,
        total_events = total_events + ?,
        last_error = ?
    WHERE id = 1
  `).bind(
    values.lastSuccessAt ?? null,
    values.lastEventId ?? null,
    values.batchSize ?? 0,
    values.totalEvents ?? 0,
    values.error ? String(values.error).slice(0, 400) : null
  ).run();
}

export async function ensureProfilesMirrorSchema(db) {
  if (!db) throw new Error("ADMIN D1 database is required for profiles schema checks");
  return ensureSchemaOnce(db, "profiles-mirror-schema", async () => {
  const readColumns = async () => {
    const result = await db.prepare("PRAGMA table_info(profiles)").all();
    return new Set((Array.isArray(result?.results) ? result.results : []).map(column => String(column.name || "")));
  };
  let columns = await readColumns();
  const missingColumns = [
    ["website", "ALTER TABLE profiles ADD COLUMN website TEXT NOT NULL DEFAULT ''"],
    ["social_links", "ALTER TABLE profiles ADD COLUMN social_links TEXT NOT NULL DEFAULT '{}'"]
  ];
  for (const [name, statement] of missingColumns) {
    if (columns.has(name)) continue;
    try {
      await db.prepare(statement).run();
      columns.add(name);
    } catch (error) {
      // A concurrent scheduled invocation may have added the same column.
      columns = await readColumns();
      if (!columns.has(name)) throw error;
    }
  }
  });
}

async function runSync(env, scheduledAt) {
  if (!env?.KURO_SYNC_SECRET || env.KURO_SYNC_SECRET.length < 40) {
    console.warn("KURO mirror sync is not activated: KURO_SYNC_SECRET is missing");
    return { skipped: true, reason: "secret_not_configured" };
  }
  const databases = {
    APP: env?.KURO_APP_DB,
    ADMIN: env?.KURO_ADMIN_DB,
    GAME_DATA: env?.KURO_GAME_DATA_DB,
    GAME_ONLINE: env?.KURO_GAME_ONLINE_DB,
    BACKEND: env?.KURO_BACKEND_DB,
    STORE: env?.KURO_STORE_DB
  };
  const missing = Object.entries(databases).filter(([, db]) => !db).map(([name]) => name);
  if (missing.length) throw new Error("Missing D1 bindings: " + missing.join(", "));
  const stateDb = databases.ADMIN;
  const storeDb = databases.STORE;
  await ensureStateTable(stateDb);
  await ensureEconomySchema(storeDb);
  // Keep every routed D1 profile mirror compatible with canonical Supabase profiles.
  // This must run before pulling events so one schema mismatch cannot stall the whole ordered queue.
  for (const db of Object.values(databases)) {
    await ensureProfilesMirrorSchema(db);
  }
  try {
    const events = await callSyncRpc(PULL_RPC, env.KURO_SYNC_SECRET, { p_limit: BATCH_SIZE });
    if (!Array.isArray(events)) throw new Error("Supabase sync pull returned an invalid payload");
    if (events.length === 0) {
      await updateSyncState(stateDb, { lastSuccessAt: new Date().toISOString(), batchSize: 0, totalEvents: 0, error: null });
      return { processed: 0, acknowledged: 0 };
    }
    const ids = events.map(event => String(event?.event_id ?? ""));
    if (ids.length !== events.length || ids.some(id => !/^[0-9]+$/.test(id))) {
      throw new Error("Sync queue contains an invalid event id");
    }
    const authorityRow = await storeDb.prepare(
      "SELECT d1_write_authority FROM __kuro_economy_mirror_control WHERE id=1"
    ).first();
    const d1OwnsEconomy = Number(authorityRow?.d1_write_authority || 0) === 1;
    const statementsByTarget = new Map(Object.keys(databases).map(name => [name, []]));
    for (const event of events) {
      if (!event || typeof event !== "object") throw new Error("Sync queue contains an invalid event");
      const tableName = String(event.table_name || "");
      const operation = String(event.operation || "").toUpperCase();
      if (RETIRED_SYNC_TABLES.has(tableName) || D1_ALWAYS_AUTHORITATIVE_TABLES.has(tableName) ||
          (d1OwnsEconomy && D1_AUTHORITATIVE_TABLES.has(tableName))) {
        if (!["INSERT", "UPDATE", "DELETE"].includes(operation)) throw new Error("Sync queue contains an unsupported operation");
        continue;
      }
      if (!SYNC_TABLES.has(tableName)) throw new Error("Sync queue contains a table outside the allowlist");
      const targets = SYNC_TARGETS[tableName];
      if (!Array.isArray(targets) || !targets.length) throw new Error("Sync queue table has no D1 destination: " + tableName);
      if (!["INSERT", "UPDATE", "DELETE"].includes(operation)) throw new Error("Sync queue contains an unsupported operation");
      for (const target of targets) {
        if (D1_AUTHORITATIVE_TARGETS[tableName]?.has(target)) continue;
        const db = databases[target];
        if (!db) throw new Error("Sync route references a missing database: " + target);
        const statements = statementsByTarget.get(target);
        if (tableName === "kuro_economy_pending_events") {
          statements.push(operation === "DELETE"
            ? makeDeleteStatement(db, tableName, event.old_pk)
            : makeUpsertStatement(db, tableName, event.row_data));
          continue;
        }
        if ((operation === "UPDATE" || operation === "DELETE") && !(tableName === "profiles" && operation === "UPDATE")) {
          statements.push(makeDeleteStatement(db, tableName, event.old_pk));
        }
        if (operation === "INSERT" || operation === "UPDATE") {
          // STORE needs the published-game catalog metadata, not the game source.
          // Published HTML/JS is archived in GitHub and read from there at runtime.
          const rowForTarget = tableName === "game_studio_games" && target === "STORE"
            ? { ...event.row_data, html_content: "", shared_js_content: "", extra_js_content: "" }
            : event.row_data;
          statements.push(makeUpsertStatement(db, tableName, rowForTarget));
        }
      }
    }
    // The outbox is acknowledged only after every destination batch succeeds.
    const applied = {};
    for (const [target, statements] of statementsByTarget) {
      if (!statements.length) continue;
      await databases[target].batch(statements);
      applied[target] = statements.length;
    }
    await callSyncRpc(ACK_RPC, env.KURO_SYNC_SECRET, { p_event_ids: ids });
    const lastEventId = ids[ids.length - 1];
    await updateSyncState(stateDb, { lastSuccessAt: new Date().toISOString(), lastEventId, batchSize: events.length, totalEvents: events.length, error: null });
    console.log("KURO Cloudflare multi-D1 mirror sync completed", {
      processed: events.length, acknowledged: ids.length, destinations: applied, lastEventId, scheduledAt: scheduledAt || null
    });
    return { processed: events.length, acknowledged: ids.length, lastEventId, destinations: applied };
  } catch (error) {
    try {
      await updateSyncState(stateDb, { batchSize: 0, totalEvents: 0, error: error?.message || "sync_failed" });
    } catch (_) { /* Preserve the original sync error. */ }
    console.error("KURO Cloudflare multi-D1 mirror sync failed", error?.message || "unknown_error");
    throw error;
  }
}


export default {
  async scheduled(controller, env) {
    await runSync(env, controller?.scheduledTime ? new Date(controller.scheduledTime).toISOString() : null);
  },

  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/health" && (request.method === "GET" || request.method === "HEAD")) {
      if (!env?.KURO_ADMIN_DB || !env?.KURO_STORE_DB) return json({ ok: false, code: "d1_binding_missing" }, 503);
      try {
        await ensureStateTable(env.KURO_ADMIN_DB);
        await ensureEconomySchema(env.KURO_STORE_DB);
        const state = await env.KURO_ADMIN_DB.prepare(
          "SELECT last_attempt_at, last_success_at, last_event_id, last_batch_size, total_events, last_error FROM __kuro_cloudflare_sync_state WHERE id = 1"
        ).first();
        return json({ ok: true, worker: "kuro-data-sync", syncConfigured: Boolean(env.KURO_SYNC_SECRET), state });
      } catch (_) {
        return json({ ok: false, code: "sync_health_unavailable" }, 503);
      }
    }
    return json({ error: "not_found" }, 404);
  }
};
