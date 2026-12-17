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
