import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../kuro-market-company-auth-d1.js", import.meta.url), "utf8");

test("company password PBKDF2 stays within the Cloudflare Workers Web Crypto limit", () => {
  const match = source.match(/const PASSWORD_ITERATIONS\s*=\s*(\d+)\s*;/);
  assert.ok(match, "PASSWORD_ITERATIONS must be explicitly configured");
  assert.ok(Number(match[1]) <= 100000, "Cloudflare Workers supports at most 100,000 PBKDF2 iterations");
});


test("company console grants access to all four KUROADMIN levels without widening the Market admin API", () => {
  const page = readFileSync(new URL("../market/company.html", import.meta.url), "utf8");
  const handler = readFileSync(new URL("../kuro-market-company-auth-d1.js", import.meta.url), "utf8");
  const sharedAuth = readFileSync(new URL("../kuro-market-admin-auth.js", import.meta.url), "utf8");
  assert.match(page, /KuroSecurityGate\.verify\(authDb,"admin"\)/);
  assert.match(page, /support:"サポート",moderator:"モデレーター",admin:"管理者",owner:"オーナー"/);
  assert.match(page, /Object\.prototype\.hasOwnProperty\.call\(COMPANY_ADMIN_ROLE_LABELS,role\)/);
  assert.match(handler, /verifyKuroMarketCompanyAccess/);
  assert.match(sharedAuth, /verifyKuroMarketAdmin\(request\)[\s\S]*?verifyKuroMarketRole\(request, "admin"\)/);
});


test("company data API uses the four-tier company manager gate, not the full Market admin gate", () => {
  const market = readFileSync(new URL("../kuro-market-d1.js", import.meta.url), "utf8");
  const helperStart = market.indexOf("async function requireMarketCompanyManager(");
  const helperEnd = market.indexOf("\n}", helperStart);
  const handlerStart = market.indexOf("async function handleKuroMarketCompanyRequest(");
  const handlerEnd = market.indexOf("\n}", handlerStart);
  assert.ok(helperStart >= 0 && helperEnd > helperStart);
  assert.ok(handlerStart >= 0 && handlerEnd > handlerStart);
  const helper = market.slice(helperStart, helperEnd);
  const handler = market.slice(handlerStart, handlerEnd);
  assert.match(helper, /verifyKuroMarketCompanyAccess/);
  assert.match(helper, /access\.userId !== auth\.user\.id/);
  assert.match(handler, /requireMarketCompanyManager\(request, env\)/);
  assert.doesNotMatch(handler, /requireMarketAdmin\(request, env\)/);
  assert.match(market, /async function requireMarketAdmin\(request, env\)[\s\S]*?verifyKuroMarketAdmin\(request\)/);
});
