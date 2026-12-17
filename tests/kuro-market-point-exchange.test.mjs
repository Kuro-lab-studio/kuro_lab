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
