import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = relative => fs.readFileSync(path.join(root, relative), "utf8");

test("Worker security gates call the existing D1 handler in-process", () => {
  const worker = read("worker.js");
  assert.match(worker, /async function runKuroD1SecurityGate\(/);
  assert.match(worker, /return handleKuroD1SecurityGate\(gateRequest, env\)/);
  assert.match(worker, /runKuroD1SecurityGate\(\s*clientRequest,\s*env,\s*authorization,\s*protectedTool/s);
  assert.match(worker, /runKuroD1SecurityGate\(\s*request,\s*env,\s*authorization,\s*"admin"/s);
  assert.doesNotMatch(worker, /fetch\(SUPABASE_URL\s*\+\s*["']\/functions\/v1\/kuro-security-gate/);
});

test("economy authorization invokes the D1 security gate handler without an Edge Function hop", () => {
  const economy = read("kuro-economy-d1.js");
  assert.match(economy, /import \{ handleKuroD1SecurityGate \} from ["']\.\/kuro-security-d1\.js["']/);
  assert.match(economy, /handleKuroD1SecurityGate\(gateRequest, env\)/);
  assert.doesNotMatch(economy, /\/functions\/v1\/kuro-security-gate/);
});

test("retired Pro and Secret Edge Function stubs are no longer exposed through the main relay", () => {
  const worker = read("worker.js");
  assert.doesNotMatch(worker, /["']\/functions\/v1\/pro-access["']/);
  assert.doesNotMatch(worker, /["']\/functions\/v1\/kurogames-secret["']/);
  assert.match(worker, /["']\/functions\/v1\/username-auth["']/);
  assert.doesNotMatch(worker, /["']\/functions\/v1\/send-chat-push["']/);
});

test("KURO PRO membership code and data routes are retired", () => {
  const admin = read("supabase/functions/admin-console/index.ts");
  const deleteAccount = read("supabase/functions/delete-account/index.ts");
  const sync = read("kuro-data-sync.js");
  const worker = read("worker.js");
  const relay = read("functions/api/cloudflare-relay.js");
  const access = read("supabase/functions/pro-access/index.ts");

  assert.ok(admin.includes("retiredPlanActions"));
  assert.ok(admin.includes("プラン区分は終了しました"));
  assert.doesNotMatch(admin, /admin\\.from\\("(?:pro_memberships|pro_applications|pro_invitations|pro_user_controls)"\\)/);
  assert.doesNotMatch(deleteAccount, /pro_invitations/);
  for (const table of ["pro_applications", "pro_invitations", "pro_user_controls"]) {
    assert.doesNotMatch(sync, new RegExp('"' + table + '"\\s*:\\s*\\['));
    assert.ok(sync.includes('"' + table + '"'), table + " should be acknowledged as retired");
  }
  assert.ok(!worker.includes('["/pro", "pro/index.html"]'));
  assert.ok(!worker.includes('["/pro/", "pro/index.html"]'));
  assert.ok(!relay.includes("/functions/v1/pro-access"));
  assert.ok(access.includes("plan_tiers_retired"));
  assert.ok(access.includes("return retiredResponse(origin, 410)"));
});


test("Shop Studio management and public Store catalogue route through Cloudflare D1", () => {
  const economy = read("kuro-economy-d1.js");
  const studio = read("kuro-store-studio-d1.js");
  const edge = read("supabase/functions/kurogames-store/index.ts");
  const page = read("shop-studio/index.html");
  for (const action of [
    "studio_dashboard", "studio_list_drafts", "studio_save_draft", "studio_delete_draft",
    "studio_save_item", "studio_delete_item", "studio_restore_item", "studio_set_status", "studio_set_member"
  ]) {
    assert.match(studio, new RegExp(action));
  }
  assert.match(economy, /handleKuroD1StoreStudioAction\(action, body, db, user\)/);
  assert.match(studio, /export const KURO_D1_STORE_STUDIO_ACTIONS/);
  assert.match(edge, /d1StudioActions\.has\(action\)/);
  assert.match(edge, /callD1PublicStoreCatalog\(\)/);
  assert.match(page, /fetch\("\/api\/kuro-economy\/store"/);
  assert.match(page, /X-KURO-Store-Tool/);
  assert.match(page, /if\(action==="studio_set_member"\)/);
});

test("Shop Studio membership remains service data while suspension decisions use Supabase", () => {
  const studio = read("kuro-store-studio-d1.js");
  const edge = read("supabase/functions/kurogames-store/index.ts");
  assert.match(studio, /role='owner' AND is_active=1/);
  assert.match(studio, /最後のowner/);
  assert.doesNotMatch(studio, /FROM account_suspensions/);
  assert.match(studio, /canonical Supabase access gate/);
  assert.match(edge, /D1 is the sole permission source of truth/);
  assert.match(edge, /action === "studio_set_member"[\s\S]*?callD1Store\(req, body, true\)/);
  assert.doesNotMatch(edge, /admin\.from\("kuro_store_studio_members"\)/);
  assert.doesNotMatch(edge, /admin\.rpc\("kuro_store_studio_set_member"/);
});
test("Admin home banner management writes Backend D1 through the authenticated Worker API", () => {
  const worker = read("worker.js");
  const content = read("kuro-admin-content-d1.js");
  const admin = read("supabase/functions/admin-console/index.ts");
  const sync = read("kuro-data-sync.js");
  assert.match(worker, /import \{ handleKuroD1AdminContent \} from "\.\/kuro-admin-content-d1\.js"/);
  assert.match(worker, /url\.pathname === "\/api\/kuro-d1\/admin-content"/);
  assert.match(worker, /handleKuroD1AdminContent\(request, env\)/);
  assert.match(content, /requireAdminContentRole\(request, actor\)/);
  assert.match(content, /functions\/v1\/admin-console/);
  assert.match(content, /check_admin_content_access/);
  assert.match(content, /env\?\.KURO_BACKEND_DB/);
  assert.match(content, /INSERT INTO admin_audit_logs/);
  assert.match(admin, /callD1AdminContent\(req, body\)/);
  assert.doesNotMatch(admin, /admin\.from\("kurogames_home_banners"\)/);
  assert.match(sync, /"kurogames_home_banners": new Set\(\["BACKEND"\]\)/);
});

test("Store metadata and Shop Studio D1 writes are protected from old Postgres outbox replay", () => {
  const sync = read("kuro-data-sync.js");
  assert.match(sync, /"kuro_store_items", "kuro_store_design_drafts", "kuro_store_studio_members"/);
  assert.match(sync, /kuro_store_item_key_uq/);
  assert.match(sync, /kuro_store_drafts_owner_updated_idx/);
});



test("Public Storefront relay does not use the privileged Game Studio identity", () => {
  const page = read("games/store/index.html");
  const worker = read("worker.js");
  assert.ok(worker.includes('["game-studio", "game-studio"]'), "Game Studio must remain a protected tool");
  assert.ok(page.includes('clientId:"storefront"'), "Storefront must use its own relay identity");
  assert.ok(!page.includes('clientId:"game-studio"'), "Storefront must not use the privileged Game Studio identity");
  assert.ok(!worker.includes('["storefront", "storefront"]'), "Storefront must not be added to the protected-client registry");
});


test("Storefront loads the public catalog directly from the same-origin D1 API", () => {
  const page = read("games/store/index.html");
  assert.match(page, /async function requestStoreApi\(body,accessToken\)/);
  assert.match(page, /fetch\(["']\/api\/kuro-economy\/store["'],init\)/);
  assert.match(page, /requestStoreApi\(null,null\)/);
  assert.match(page, /requestStoreApi\(\{action:"catalog"\},session\.access_token\)/);
  assert.match(page, /personalDataError/);
  assert.doesNotMatch(page, /storeDb\.functions\.invoke\(["']kurogames-store["']/);
});

test("KURO Admin user details combine points and XP in one authenticated D1 view", () => {
  const economy = read("kuro-economy-d1.js");
  const edge = read("supabase/functions/admin-console/index.ts");
  const page = read("admin/index.html");
  assert.match(economy, /action === "get_user_economy_detail"/);
  assert.match(economy, /FROM kuro_coin_ledger WHERE user_id=/);
  assert.match(economy, /FROM kuro_level_ledger l LEFT JOIN game_studio_games/);
  assert.match(edge, /"get_user_economy_detail"/);
  assert.ok(edge.includes("admin.auth.admin.getUserById(userId)"));
  assert.match(page, /data-user-detail=/);
  assert.match(page, /adjust_coin_balance/);
  assert.match(page, /adjust_level_xp/);
  assert.match(page, /opsUserCoinLedger/);
  assert.match(page, /opsUserXpLedger/);
  assert.match(economy, /readKuroAdminUserDetailExtras/);
  assert.match(economy, /KURO_GAME_DATA_DB/);
  assert.match(economy, /kuro_game_user_stats/);
  assert.match(economy, /KURO_SNS_DB/);
  assert.match(economy, /likes_received/);
  assert.match(page, /opsUserGameSummary/);
  assert.match(page, /opsUserGameStats/);
  assert.match(page, /opsUserSocialStats/);
  assert.match(page, /プレイゲーム数/);
  assert.match(page, /勝率/);
});

test("KUROADMIN account economy actions remain clickable and validate in-page", () => {
  const page = read("admin/index.html");
  const css = read("admin/admin-modern.css");
  assert.match(page, /<form id="opsUserPointForm" class="ops-user-adjust-form" novalidate>/);
  assert.match(page, /<form id="opsUserXpForm" class="ops-user-adjust-form" novalidate>/);
  assert.match(page, /id="opsUserPointSubmit">/);
  assert.match(page, /id="opsUserXpSubmit">/);
  const previewStart = page.indexOf("function updateOpsUserAdjustmentPreview");
  const submitStart = page.indexOf("async function submitOpsUserAdjustment", previewStart);
  assert.ok(previewStart >= 0 && submitStart > previewStart, "account economy preview and submit handlers should exist");
  assert.ok(page.slice(previewStart, submitStart).includes("submit.disabled=false;"),
    "preview validation must not disable the account economy submit button");
  assert.ok(css.includes("position:relative;z-index:2;pointer-events:auto"),
    "the account detail panel must receive pointer events above the backdrop");
  assert.ok(css.includes(".ops-user-detail-panel button,"),
    "account economy controls must explicitly receive pointer events");
});

test("KURO Admin user list renders profile and equipped store avatars with a safe fallback", () => {
  const edge = read("supabase/functions/admin-console/index.ts");
  const page = read("admin/index.html");
  const economy = read("kuro-economy-d1.js");
  assert.ok(edge.includes('select("id,username,display_name,avatar_url").in("id", ids)'));
  assert.ok(edge.includes("avatar_url: profile?.avatar_url || null"));
  assert.ok(page.includes('fetch("/api/kurogame-public/public-cosmetics?userIds="'),
    "equipped cosmetics should use the current same-origin public API");
  assert.ok(page.includes("data-user-avatar-host"));
  assert.ok(page.includes('/api/kurogame-public/storage-relay?resource='),
    "avatar images should use the current same-origin public Storage Relay");
  assert.ok(page.includes('"/api/supabase-proxy/storage/v1/object/public/"'), "legacy KURO SNS avatar proxy URLs should be normalized to the public Storage Relay");
  assert.ok(page.includes("opsRenderUserAvatar(host,user)"));
  assert.ok(page.includes("ops-user-avatar-fallback"));
  assert.ok(page.includes('addEventListener("error"'));
  assert.ok(economy.includes('if (rawUserIds) return { users, source: "cloudflare-d1" };'));
});

test("username-auth remains reachable before login without weakening other protected relay endpoints", () => {
  const worker = read("worker.js");
  const pagesRelay = read("functions/api/cloudflare-relay.js");

  assert.ok(worker.includes('["game-studio", "game-studio"]'), "Game Studio must remain a protected tool");
  assert.ok(worker.includes('const publicAuthFunction = target.pathname === "/functions/v1/username-auth";'));
  assert.ok(worker.includes('!publicAuthFunction);'));

  assert.ok(pagesRelay.includes('const publicAuthFunction=target.pathname==="/functions/v1/username-auth";'));
  assert.ok(pagesRelay.includes('!publicAuthFunction);'));

  for (const source of [worker, pagesRelay]) {
    assert.ok(source.includes('target.pathname.startsWith("/rest/v1/")'));
    assert.ok(source.includes('target.pathname.startsWith("/storage/v1/")'));
  }
});


test("KURO Admin economy API is restricted to the Worker admin endpoint with Cloudflare-managed routes", () => {
  const config = JSON.parse(read("wrangler.jsonc"));
  const deployWorkflow = read(".github/workflows/deploy-kuro-lab.yml");
  const worker = read("worker.js");
  const economy = read("kuro-economy-d1.js");
  const edge = read("supabase/functions/admin-console/index.ts");

  assert.equal(config.workers_dev, false,
    "Production Workers routes are managed directly in Cloudflare");
  assert.equal(Object.hasOwn(config, "routes"), false,
    "Do not require GitHub Actions to sync zone routes");
  assert.ok(deployWorkflow.includes("Custom host routes are managed directly in Cloudflare"));
  assert.ok(worker.includes('url.pathname === "/api/kuro-economy/admin"'));
  assert.ok(economy.includes('const isAdmin = url.pathname === "/api/kuro-economy/admin"'));
  assert.ok(edge.includes('fetch("https://api.kurogame.cc.cd/api/kuro-economy/admin"'));
});


test("KURO Admin user detail read is available to moderators without granting coin adjustment rights", () => {
  const edge = read("supabase/functions/admin-console/index.ts");
  const start = edge.indexOf("const MODERATOR_ACTIONS = new Set([");
  const end = edge.indexOf("]);", start);
  assert.ok(start >= 0 && end > start, "moderator action set should exist");
  const moderatorBlock = edge.slice(start, end);
  assert.ok(moderatorBlock.includes('"get_user_economy_detail"'));
  assert.equal(moderatorBlock.includes('"get_coin_user_detail"'), false);
  assert.equal(moderatorBlock.includes('"adjust_coin_balance"'), false);
  assert.equal(moderatorBlock.includes('"adjust_level_xp"'), false);
});

test("KURO COIN manual adjustment binds the exact number of ledger SQL parameters", () => {
  const economy = read("kuro-economy-d1.js");
  const start = economy.indexOf('if (action === "adjust_coin_balance")');
  const end = economy.indexOf('throw new KuroEconomyError(400, "経済管理操作が正しくありません。")', start);
  assert.ok(start >= 0 && end > start, "coin adjustment handler should exist");
  const block = economy.slice(start, end);
  const sqlStart = block.indexOf('"INSERT INTO kuro_coin_ledger(');
  const sqlEnd = block.indexOf('"', sqlStart + 1);
  assert.ok(sqlStart >= 0 && sqlEnd > sqlStart, "coin ledger INSERT should exist");
  const sql = block.slice(sqlStart + 1, sqlEnd);
  assert.equal(sql.split("?").length - 1, 7, "coin ledger INSERT must have seven placeholders");
  assert.ok(block.includes('.bind(ledgerId, amount, user.id, reason, JSON.stringify({ actorUserId: user.id, reason }), now, userId)'),
    "coin ledger INSERT must bind exactly seven values in SQL order");
});

test("KURO Admin visible user-detail coin adjustment buttons are bound directly", () => {
  const page = read("admin/index.html");
  assert.ok(page.includes('type="button" id="opsUserPointSubmit"'));
  assert.ok(page.includes('type="button" id="opsUserXpSubmit"'));
  assert.ok(page.includes('$("#opsUserPointSubmit").addEventListener("click",e=>submitOpsUserAdjustment("point",e))'));
  assert.ok(page.includes('$("#opsUserXpSubmit").addEventListener("click",e=>submitOpsUserAdjustment("xp",e))'));
  assert.ok(page.includes('$("#opsUserPointForm").addEventListener("keydown",e=>{if(e.key==="Enter"&&e.target.matches("input"))submitOpsUserAdjustment("point",e);})'));
  assert.ok(page.includes('$("#opsUserXpForm").addEventListener("keydown",e=>{if(e.key==="Enter"&&e.target.matches("input"))submitOpsUserAdjustment("xp",e);})'));
  assert.doesNotMatch(page, /document\.addEventListener\("click",event=>\{[\s\S]*?opsUserPointSubmit/);
  assert.ok(page.includes('if(!userId||!opsUserDetailData){statusEl.textContent="対象ユーザーの詳細を読み込み中です。読み込み完了後にもう一度お試しください。";return;}'),
    "missing user detail state must show a visible status instead of silently returning");
  assert.ok(page.includes('id="opsCoinAdjustSubmit" type="submit"'),
    "the unused legacy form should not receive the visible detail-button handler");
});
