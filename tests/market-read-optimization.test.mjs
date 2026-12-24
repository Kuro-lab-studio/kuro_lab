import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const read = path => readFileSync(new URL(path, root), "utf8");
const marketApi = read("kuro-market-d1.js");
const tradeAggregation = read("market-trade-aggregation.js");
const marketPage = read("market/index.html");
const publicReader = read("market/market-data.js");
const tursoSnapshot = read("kuro-market-turso.js");
const botApi = read("market-bots-d1.js");
const realtime = read("kuro-market-realtime.js");
const worker = read("worker.js");

test("account-only market bootstrap does not load or calculate public market data", () => {
  const routeStart = marketApi.indexOf('if (url.pathname === "/api/kuro-market/state" && request.method === "GET")');
  const publicStateStart = marketApi.indexOf("let shared = await ensureSharedState(db);", routeStart);
  const routeEnd = marketApi.indexOf('if (url.pathname === "/api/kuro-market/admin/official-account")', routeStart);
  assert.ok(routeStart >= 0 && publicStateStart > routeStart && routeEnd > publicStateStart);
  const fastPath = marketApi.slice(routeStart, publicStateStart);
  assert.match(fastPath, /url\.searchParams\.get\("account"\) === "1"/);
  assert.match(fastPath, /ensureUserAccount\(db, auth\.user\.id\)/);
  for (const expensive of [
    "ensureSharedState(", "maybeRefreshFx(", "repairLegacyMarketOrders(",
    "executePendingOrders(", "getClientShareInventory(", "getClientOrderBook("
  ]) assert.equal(fastPath.includes(expensive), false, "fast account path must not call " + expensive);
});

test("market bootstrap loads private assets independently and previews holdings before quotes arrive", () => {
  const start = marketPage.indexOf("async function syncServerMarketState(");
  const end = marketPage.indexOf("\nconst marketTradeRequestIds", start);
  assert.ok(start >= 0 && end > start);
  const bootstrap = marketPage.slice(start, end);
  assert.match(bootstrap, /const publicSnapshotPromise=/);
  assert.match(bootstrap, /const tokenPromise=/);
  assert.match(bootstrap, /const accountPromise=/);
  assert.match(bootstrap, /publicSnapshotReady=true/);
  assert.match(bootstrap, /applyMarketAccount\(result\.ok\?result\.data\?\.account\|\|null:null\)/);
  assert.match(marketPage, /function refreshMarketAccountPreview\(/);
  assert.match(marketPage, /marketPublicStateReady\?sg\(d\):'取得中'/);
  assert.match(marketPage, /株価データ取得中/);
  assert.match(marketPage, /株価データ取得中[\s\S]*平均/);
});

test("market order submission is single-flight and uses a stable idempotency key after network failure", () => {
  assert.match(marketPage, /const marketTradeRequestIds=new Map\(\)/);
  assert.match(marketPage, /marketTradeInFlight\.get\(requestId\)/);
  assert.match(marketPage, /JSON\.stringify\(\{\.\.\.payload,requestId\}\)/);
  assert.match(marketPage, /Keep the same key after network failure/);
  assert.match(marketPage, /let marketOrderSubmitBusy=false/);
  assert.match(marketPage, /if\(marketOrderSubmitBusy\)return/);
  assert.match(marketPage, /finally\{\s*setMarketOrderSubmitBusy\(false\)/);
  assert.match(tradeAggregation, /CREATE TABLE IF NOT EXISTS \$\{REQUESTS\}/);
  assert.match(marketApi, /INSERT INTO market_trade_requests\(user_id,request_id,created_at\)/);
  assert.match(marketApi, /idempotentReplay:\s*true/);
});

test("market trade requests skip chart normalization and order-book-only writes avoid rewriting shared market JSON", () => {
  const stateNormalizer = marketApi.slice(
    marketApi.indexOf("function normalizeMarketState(value"),
    marketApi.indexOf("\nfunction ", marketApi.indexOf("function normalizeMarketState(value") + 20)
  );
  assert.match(stateNormalizer, /skipChartHistory = options\?\.skipChartHistory === true/);
  assert.match(stateNormalizer, /skipChartHistory\s*\?\s*\(source\.priceHistory/);
  assert.match(stateNormalizer, /skipChartHistory\s*\?\s*\(source\.priceBars/);

  const tradeStart = marketApi.indexOf('if (url.pathname === "/api/kuro-market/trade" && request.method === "POST")');
  const tradeEnd = marketApi.indexOf('if (url.pathname === "/api/kuro-market/admin" && request.method === "POST")', tradeStart);
  assert.ok(tradeStart >= 0 && tradeEnd > tradeStart);
  const trade = marketApi.slice(tradeStart, tradeEnd);
  assert.match(trade, /orderBookOnlyAction = \["place_limit_order", "cancel_order", "edit_order"\]\.includes\(action\)/);
  assert.match(trade, /const skipChartHistory = orderBookOnlyAction \|\|\s*\["stock_trade", "primary_stock_trade", "fx_trade"\]\.includes\(action\)/);
  assert.match(trade, /skipChartHistory: true|skipChartHistory\s*\}/);
  assert.match(trade, /const heldShares = isPrimaryPurchase \? await getTotalHeldStockShares\(db, symbol\) : 0/);
  assert.match(trade, /const corp = isPrimaryPurchase[\s\S]*ensureCompanyShareInventory\(state, symbol, heldShares\)/);
  assert.match(trade, /const marketVersionOperation = sharedMarketChanged/);
  assert.match(trade, /SET version=version\+1,updated_at=\?,updated_by=\? WHERE id=1 AND version=\?/);
  assert.match(trade, /const marketVersionOperation = sharedMarketChanged\s*\? db\.prepare\(/);
  assert.match(trade, /UPDATE market_shared_state SET state_json=\?,version=version\+1/);

  const matchingStart = marketApi.indexOf("async function executePendingOrders(");
  const matchingEnd = marketApi.indexOf("\nasync function matchAggregateBotOrders", matchingStart);
  const matching = marketApi.slice(matchingStart, matchingEnd);
  assert.match(matching, /skipChartHistory: Boolean\(target\)/);

  const immediateStart = marketApi.indexOf("async function executeImmediateMarketOrder(");
  const immediateEnd = marketApi.indexOf("\nasync function executePendingOrders", immediateStart);
  const immediate = marketApi.slice(immediateStart, immediateEnd);
  assert.match(immediate, /marketAccountWithOpenOrders\(db\)/);
  assert.doesNotMatch(immediate, /marketAccountAll\(db\)/);
});

test("public market snapshot caches and UI secondary refreshes use bounded intervals", () => {
  assert.match(publicReader, /const CACHE_MS = 5000/);
  assert.match(publicReader, /const STALE_CACHE_MS = 5 \* 60 \* 1000/);
  assert.match(tursoSnapshot, /const PUBLIC_SNAPSHOT_CACHE_MS = 5000/);
  assert.match(tursoSnapshot, /PUBLIC_SNAPSHOT_STALE_MAX_MS = 5 \* 60 \* 1000/);
  assert.match(marketPage, /setInterval\(refreshMarketOrderBook,30000\)/);
  assert.match(marketPage, /setInterval\(loadMarketNews,600000\)/);
  assert.doesNotMatch(marketPage, /setInterval\(syncServerMarketState/);
  assert.match(marketPage, /connectMarketRealtime\(\)/);
});

test("market writes debounce expensive public snapshot rebuilding through one Durable Object", () => {
  assert.match(realtime, /SNAPSHOT_DEBOUNCE_MS = 8000/);
  assert.match(realtime, /SNAPSHOT_REFRESH_KEY/);
  assert.match(realtime, /url\.pathname === "\/snapshot-refresh"/);
  assert.match(realtime, /publishKuroMarketPublicSnapshot\(this\.env\)/);
  assert.match(worker, /kuro-market-realtime\.internal\/snapshot-refresh/);
  assert.doesNotMatch(worker, /await publishKuroMarketPublicSnapshot\(env\);\s*\/\/ The Durable Object/);
});

test("BOT trade processing reads a rowid watermark and only new trade rows", () => {
  assert.match(botApi, /SELECT COALESCE\(MAX\(rowid\),0\) AS cursor FROM market_bot_trades/);
  assert.match(botApi, /FROM market_bot_trades WHERE rowid>\?/);
  assert.doesNotMatch(botApi, /SELECT id FROM market_bot_trades ORDER BY created_at DESC LIMIT 2000/);
  assert.doesNotMatch(botApi, /SELECT id,match_id,trade_type,bot_id,symbol,side,quantity,notional FROM market_bot_trades ORDER BY created_at DESC LIMIT 2000/);
});

test("BOT admin reads share a short resolved-value cache and use index-friendly time filters", () => {
  const start = botApi.indexOf("async function readBotAdmin(db)");
  const end = botApi.indexOf("export async function handleKuroMarketBotsRequest", start);
  assert.ok(start >= 0 && end > start);
  const adminRead = botApi.slice(start, end);
  assert.match(adminRead, /botAdminReadCache\.get\(db\)/);
  assert.match(adminRead, /BOT_ADMIN_CACHE_MS = 3000|expiresAt:Date\.now\(\)\+BOT_ADMIN_CACHE_MS/);
  assert.match(botApi, /botAdminReadCache\.delete\(db\)/);
  assert.match(adminRead, /created_at>=\?/);
  assert.doesNotMatch(adminRead, /datetime\(created_at\)/);
});


test("Turso usage is checked in the official dashboard without Worker polling", () => {
  const runner = read("market-bot-runner.js");
  const realtime = read("kuro-market-realtime.js");
  const db = read("kuro-market-turso-db.js");
  const snapshotWriter = read("kuro-market-turso.js");
  const migration = read("market-turso-migration.js");
  const admin = read("admin/index.html");
  assert.match(worker, /return handler\(env\)/);
  assert.doesNotMatch(worker, /createKuroMarketTursoUsageEnv|queueKuroMarketTursoUsage/);
  assert.doesNotMatch(worker, /\/api\/kuro-market\/turso-usage|handleKuroMarketTursoUsageAdmin/);
  assert.doesNotMatch(runner, /persistTursoUsage|createKuroMarketTursoUsageEnv/);
  assert.match(runner, /handleKuroMarketScheduledBots\(this\.env/);
  assert.doesNotMatch(realtime, /createKuroMarketTursoUsageEnv|snapshotKuroMarketTursoUsageScope/);
  assert.match(realtime, /getKuroMarketDb\(this\.env\)/);
  assert.doesNotMatch(db, /recordKuroMarketTursoUsage/);
  assert.doesNotMatch(snapshotWriter, /recordKuroMarketTursoUsage/);
  assert.doesNotMatch(migration, /recordKuroMarketTursoUsage/);
  assert.match(admin, /href="https:\/\/turso\.tech\/app"/);
  assert.doesNotMatch(admin, /loadMarketTursoUsage|\/api\/kuro-market\/turso-usage/);
});

test("Turso mode bypasses migration status reads and memoizes fallback status checks", () => {
  const db = read("kuro-market-turso-db.js");
  assert.match(db, /if \(env\?\.KURO_MARKET_DB_MODE === "turso"\) return createKuroMarketTursoDb\(env\)/);
  assert.match(db, /const migrationStatusCache = new WeakMap\(\)/);
  assert.match(db, /MIGRATION_STATUS_CACHE_MS = 15000/);
  assert.match(db, /clearKuroMarketMigrationStatusCache\(env\)/);
});

test("BOT admin cache short-circuits schema inspection", () => {
  const bot = read("market-bots-d1.js");
  const start = bot.indexOf("async function readBotAdmin(db)");
  const end = bot.indexOf("\nexport async function handleKuroMarketBotsRequest", start);
  const block = bot.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.ok(block.indexOf("botAdminReadCache.get(db)") < block.indexOf("ensureMarketTradeAggregationSchema(db)"));
});

test("company page uses the shared browser snapshot cache", () => {
  const site = read("market/company-site.html");
  assert.match(site, /KuroMarketPublicData\.load\(\)/);
  assert.doesNotMatch(site, /KuroMarketPublicData\.load\(\{force:true\}\)/);
});
