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
  assert.ok(patterns.includes("/world-realtime*"));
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

test("public market SQL reads go straight to Turso with no cookies or Supabase relay", () => {
  assert.match(reader, /fetch\(endpointFor\(config\.url\)/);
  assert.match(reader, /mode:\s*"cors"/);
  assert.match(reader, /credentials:\s*"omit"/);
  assert.doesNotMatch(reader, /cloudflare-relay|supabase-proxy/);
});

test("Turso public connection settings are cached in the browser to reduce Worker config calls", () => {
  assert.match(reader, /CONFIG_CACHE_MS = 300000/);
  assert.match(reader, /async function getConfig\(\)/);
  assert.match(worker, /"Cache-Control": "public, max-age=300"/);
});
