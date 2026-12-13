import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = relative => fs.readFileSync(path.join(root, relative), "utf8");

test("Supabase cleanup keeps sync allowlist aligned with retained table routes", () => {
  const sync = read("kuro-data-sync.js");
  const targetBlock = sync.match(/const SYNC_TARGETS = Object\.freeze\(\{([\s\S]*?)\n\}\);/);
  assert.ok(targetBlock, "SYNC_TARGETS must be present");
  const targetTables = [...targetBlock[1].matchAll(/^\s*"([^"]+)":\s*\[/gm)].map(match => match[1]);

  assert.match(sync, /const SYNC_TABLES = new Set\(Object\.keys\(SYNC_TARGETS\)\)/);
  assert.equal(new Set(targetTables).size, targetTables.length, "sync source table names must be unique");
  assert.ok(targetTables.length >= 15, "remaining account, game, and Store mirror tables should remain routable");
  assert.doesNotMatch(targetBlock[1], /"SNS"/, "retired SNS D1 must not remain a sync destination");
  assert.ok(!targetTables.includes("kuro_economy_processed_events"));
  assert.ok(!targetTables.includes("kuro_economy_schema_meta"));

  const droppedTables = [
    "__kuro_economy_mirror_control", "feature_flags", "game_activity_presence",
    "game_daifugo_private_sessions", "game_daifugo_room_ready", "game_online_matchmaking",
    "game_online_room_members", "game_online_room_messages", "game_online_rooms",
    "game_online_settings", "game_saves", "game_scores", "game_sevens_private_sessions",
    "game_sevens_results", "game_sevens_room_votes", "game_studio_games",
    "game_tictactoe_verified_events", "game_tictactoe_verified_stats",
    "game_verification_sessions", "game_world_blocks", "kuro_coin_balances",
    "kuro_coin_game_rewards", "kuro_coin_ledger", "kuro_coin_verified_game_events",
    "kuro_economy_pending_events", "kuro_game_play_events", "kuro_game_user_stats",
    "kuro_game_win_events", "kuro_level_coin_reward_claims", "kuro_level_coin_rewards",
    "kuro_level_game_rewards", "kuro_level_ledger", "kuro_level_system_settings",
    "kuro_level_thresholds", "kuro_level_users", "kuro_store_design_drafts",
    "kuro_store_equipped_items", "kuro_store_items", "kuro_store_studio_members",
    "kuro_store_transactions", "kuro_store_user_inventory", "kurogames_home_banners",
    "chat_conversations", "chat_message_hides", "chat_message_reads", "chat_messages",
    "follows", "group_chat_members", "group_chat_mentions", "group_chat_message_reads",
    "group_chat_messages", "group_conversations", "post_likes", "post_replies", "posts",
    "portal_favorites", "portal_history", "portal_preferences",
    "portal_request_notifications", "portal_requests", "public_chat_daily_stats",
    "public_chat_messages", "usage_events", "werewolf_action_receipts",
    "werewolf_chat_messages", "werewolf_private_sessions", "werewolf_rooms"
  ];
  const retiredBlock = sync.match(/const RETIRED_SYNC_TABLES = new Set\(\[([\s\S]*?)\n\]\);/);
  assert.ok(retiredBlock, "RETIRED_SYNC_TABLES must be present");
  const retiredTables = new Set([...retiredBlock[1].matchAll(/"([^"]+)"/g)].map(match => match[1]));

  for (const table of droppedTables) {
    assert.ok(retiredTables.has(table), "dropped Supabase table must be acknowledged as retired: " + table);
    assert.ok(!targetTables.includes(table), "dropped Supabase table must not receive a live D1 route: " + table);
  }
});

test("Admin overview stays available without retired SNS or chat D1 services", () => {
  const admin = read("supabase/functions/admin-console/index.ts");
  assert.doesNotMatch(admin, /\/api\/kuro-d1\/sns-posts/);
  assert.doesNotMatch(admin, /\/api\/kuro-d1\/chat-admin-stats/);
  assert.match(admin, /sns_metrics_available:\s*false/);
  assert.match(admin, /chat_metrics_available:\s*false/);
  assert.doesNotMatch(admin, /admin\.from\(["']public_chat_messages["']/);
  assert.doesNotMatch(admin, /admin\.from\(["']public_chat_daily_stats["']/);
});

test("Notification clients do not query removed Portal tables", () => {
  for (const file of [
    "service-notification-box.js",
    "notification-center.js",
    "games/notifications/index.html"
  ]) {
    const source = read(file);
    assert.doesNotMatch(source, /(?:from|\.from)\(["']portal_(?:preferences|request_notifications|requests)["']/);
    assert.match(source, /kuro-notification-preferences:/);
  }
});

test("My Page loads game history from the Cloudflare D1 player stats endpoint", () => {
  const page = read("games/mypage/index.html");
  const worker = read("worker.js");
  assert.match(page, /\/api\/kuro-d1\/player-game-stats/);
  assert.doesNotMatch(page, /\.from\(["']kuro_game_user_stats["']/);
  assert.doesNotMatch(page, /\.from\(["']game_studio_games["']/);
  assert.match(worker, /url\.pathname === "\/api\/kuro-d1\/player-game-stats"/);
  assert.match(worker, /FROM kuro_game_user_stats s/);
});

test("Private D1 player game stats require the matching authenticated account", () => {
  const worker = read("worker.js");
  assert.match(worker, /async function handleKuroD1PlayerGameStats/);
  assert.match(worker, /authResponse = await fetch\(SUPABASE_URL \+ "\/auth\/v1\/user"/);
  assert.match(worker, /authUser\?\.id !== userId/);
  assert.match(worker, /readOwnAccountSuspension\(token, userId\)/);
  assert.doesNotMatch(worker, /FROM account_suspensions/);
  const page = read("games/mypage/index.html");
  assert.match(page, /Authorization:"Bearer "\+accessToken/);
});

test("Personal stats, recent score limits, and verified score writes use D1 routes", () => {
  const edge = read("supabase/functions/kurogames-online/index.ts");
  const worker = read("worker.js");
  assert.match(edge, /getD1PlayerGameStats\(req, user\.id\)/);
  assert.match(edge, /\/api\/kuro-d1\/recent-score-count/);
  assert.match(edge, /\/api\/kuro-d1\/game-result/);
  assert.match(worker, /url\.pathname === "\/api\/kuro-d1\/recent-score-count"/);
  assert.match(worker, /url\.pathname === "\/api\/kuro-d1\/game-result"/);
  assert.match(worker, /FROM game_scores WHERE game_id=\? AND user_id=\? AND created_at>=\?/);
});

test("Cloudflare Worker no longer falls back to deleted Supabase game room tables", () => {
  const worker = read("worker.js");
  assert.match(worker, /Supabase public game room tables were retired; D1 is the only room authority/);
  assert.doesNotMatch(worker, /return fallback\(\)/);
});


test("Games profile XP notification state declares its previous level", () => {
  const profile = read("kuro-profile.js");
  assert.match(profile, /var levelXpKnownLevel = 1/);
  assert.match(profile, /levelXpKnownLevel = 1/);
});

test("Shared notification box loads portal announcements from authenticated Backend D1", () => {
  const notificationBox = read("service-notification-box.js");
  const worker = read("worker.js");
  const endpoint = read("kuro-portal-announcements-d1.js");
  assert.ok(notificationBox.includes("/api/kuro-d1/portal-announcements"));
  assert.equal(notificationBox.includes('from("portal_announcements")'), false);
  assert.ok(worker.includes("handleKuroD1PortalAnnouncements"));
  assert.ok(endpoint.includes("KURO_BACKEND_DB"));
  assert.ok(endpoint.includes("WHERE published=1"));
});


test("Games ranking showcase loads the published game catalog from D1", () => {
  const page = read("games/index.html");
  const start = page.indexOf("async function loadRankings()");
  const end = page.indexOf("games=await loadRankings()", start);
  assert.ok(start >= 0 && end > start);
  const loader = page.slice(start, end);
  assert.ok(loader.includes("/api/kuro-d1/published-games?limit=60"));
  assert.ok(loader.includes("/api/kuro-d1/game-settings"));
  assert.equal(loader.includes('functions.invoke("kurogames-online"'), false);
  assert.equal(loader.includes('.from("game_studio_games")'), false);
});
