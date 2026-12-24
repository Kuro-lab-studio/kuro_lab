import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const wrangler = JSON.parse(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"));
const marketMain = readFileSync(new URL("../market/index.html", import.meta.url), "utf8");
const marketAdmin = readFileSync(new URL("../market/admin.html", import.meta.url), "utf8");
const marketCompany = readFileSync(new URL("../market/company.html", import.meta.url), "utf8");
const worker = readFileSync(new URL("../worker.js", import.meta.url), "utf8");
const reader = readFileSync(new URL("../market/market-data.js", import.meta.url), "utf8");

test("static assets bypass Worker while HTML middleware and API routes remain Worker-first", () => {
  const patterns = wrangler.assets.run_worker_first;
  assert.ok(Array.isArray(patterns));
  assert.ok(patterns.includes("/"));
  assert.ok(patterns.includes("/*.html"));
  assert.ok(patterns.includes("/*/"));
  assert.ok(patterns.includes("/api/*"));
  assert.equal(patterns.includes("/world-realtime*"), false);
  assert.match(worker, /world_realtime_retired/);
  assert.equal(patterns.includes("/*"), false);
});

test("all KURO MARKET Supabase SDK clients send Supabase traffic through the same-origin Worker relay", () => {
  assert.match(marketMain, /fetch\("\/api\/cloudflare-relay"/);
  assert.match(marketMain, /global:\{fetch:relayFetch\}/);
  assert.match(marketAdmin, /fetch\("\/api\/cloudflare-relay"/);
  assert.match(marketAdmin, /global:\{fetch:cloudflareFetch\}/);
  assert.match(marketCompany, /fetch\("\/api\/cloudflare-relay"/);
  assert.match(marketCompany, /global:\{fetch:cloudflareFetch\}/);
  assert.match(worker, /url\.pathname === "\/api\/cloudflare-relay"/);
});

test("public market reads use the same-origin Worker cache without exposing database credentials", () => {
  assert.match(reader, /fetch\(SNAPSHOT_PATH/);
  assert.match(reader, /SNAPSHOT_PATH = "\/api\/kuro-market\/public-snapshot"/);
  assert.match(reader, /credentials:\s*"same-origin"/);
  assert.doesNotMatch(reader, /Authorization|TURSO_|market_public_snapshot/);
  assert.match(worker, /readKuroMarketPublicSnapshot/);
  assert.match(worker, /\/api\/kuro-market\/public-snapshot/);
  assert.doesNotMatch(worker, /TURSO_PUBLIC_READONLY_TOKEN/);
});

test("KURO MARKET archived trade history is routed through the Worker market API handler", () => {
  assert.match(worker, /"\/api\/kuro-market\/trade-history"/);
  assert.match(worker, /handleKuroMarketRequest\(request, scopedEnv\)/);
});

test("Worker and browser cache public market snapshots briefly and retain validated stale data during outages", () => {
  assert.match(reader, /CACHE_MS = 5000/);
  assert.match(reader, /STALE_CACHE_MS = 5 \* 60 \* 1000/);
  assert.match(worker, /"Cache-Control": forceSnapshot \? "no-store" : "public, max-age=5, s-maxage=15, stale-while-revalidate=0"/);
  assert.match(worker, /readKuroMarketPublicSnapshot/);
  assert.doesNotMatch(worker, /config\.token/);
});


test("market order-book reads use the shared cache and hidden tabs stop nonessential traffic", () => {
  assert.doesNotMatch(marketMain, /KuroMarketPublicData\?\.load\(\{force:true\}\)/);
  assert.match(marketMain, /document\.visibilityState!=='visible'\|\|tab!=='market'/);
  assert.match(marketMain, /document\.visibilityState!=='visible'\|\|tab!=='home'/);
  assert.match(marketMain, /socket\.close\(1000,'page hidden'\)/);
  assert.match(marketMain, /setInterval\(refreshMarketOrderBook,30000\)/);
  assert.match(marketMain, /setInterval\(loadMarketNews,600000\)/);
});
