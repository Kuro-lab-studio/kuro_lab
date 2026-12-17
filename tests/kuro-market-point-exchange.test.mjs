import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("market exchange reads points from Supabase and requires Turso for KCO", () => {
  const market = read("kuro-market-d1.js");
  const start = market.indexOf("const MARKET_EXCHANGE_RATE = 100;");
  const end = market.indexOf("export async function handleKuroMarketRequest", start);
  assert.ok(start >= 0 && end > start);
  const exchange = market.slice(start, end);
  assert.match(exchange, /requireMarketTursoDb\(db\)/);
  assert.match(exchange, /getKuroMarketPointsSummary\(auth\.token\)/);
  assert.match(exchange, /applyKuroMarketPointExchange\(token, exchange\)/);
  assert.match(exchange, /source: "supabase\+turso"/);
  assert.doesNotMatch(exchange, /KURO_STORE_DB|kuro_coin_balances|kuro_coin_ledger/);
});

test("market points Edge Function uses verified auth and the idempotent database RPC", () => {
  const edge = read("supabase/functions/kuro-market-points/index.ts");
  assert.match(edge, /admin\.auth\.getUser\(token\)/);
  assert.match(edge, /kuro_market_apply_point_exchange/);
  assert.match(edge, /exchangeId/);
  assert.match(edge, /insufficient_points/);
});

test("points history page does not fall back to the old D1 coin summary", () => {
  const page = read("account/points/index.html");
  assert.match(page, /kuro-market-points/);
  assert.doesNotMatch(page, /api\/kuro-d1\/coin-summary|kurogames-online/);
});

test("point balance and ledger rows are RLS protected and exchange RPC is server-only", () => {
  const migration = read("supabase/migrations/20261217054238_create_kurolab_market_points.sql");
  assert.match(migration, /ENABLE ROW LEVEL SECURITY/);
  assert.match(migration, /auth\.uid\(\).*user_id/);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.kuro_market_apply_point_exchange/);
  assert.match(migration, /GRANT EXECUTE[\s\S]*TO service_role/);
});

test("legacy coin summary route proxies to the Supabase points summary", () => {
  const worker = read("worker.js");
  const start = worker.indexOf('if (url.pathname === "/api/kuro-d1/coin-summary")');
  const end = worker.indexOf('if (url.pathname === "/api/kuro-d1/published-games")', start);
  assert.ok(start >= 0 && end > start);
  const block = worker.slice(start, end);
  assert.ok(block.includes("/functions/v1/kuro-market-points"));
  assert.doesNotMatch(block, /handleKuroD1CoinSummary/);
});

test("KuroGames my page loads the shared points from Supabase, not the D1 coin mirror", () => {
  const page = read("games/mypage/index.html");
  assert.match(page, /kuro-market-points/);
  assert.equal(page.includes("/api/kuro-d1/coin-summary"), false);
});

test("market exchange UI catches session failures and prevents duplicate submissions", () => {
  const page = read("market/index.html");
  const loadStart = page.indexOf("async function loadExchangeView(){");
  const executeStart = page.indexOf("async function executeExchange(){", loadStart);
  const end = page.indexOf("\n\nconst f=", executeStart);
  assert.ok(loadStart >= 0 && executeStart > loadStart && end > executeStart);
  const load = page.slice(loadStart, executeStart);
  const execute = page.slice(executeStart, end);
  assert.match(load, /try\s*\{\s*const token=await marketAccessToken\(\)/);
  assert.match(execute, /exchangeBusy=true;[\s\S]*?try\s*\{\s*const token=await marketAccessToken\(\)/);
  assert.match(execute, /finally\s*\{[\s\S]*?exchangeBusy=false/);
  assert.match(execute, /console\.error\('KURO MARKET exchange request failed:'/);
  assert.match(page, /exchangeLoadSequence=0/);
});
