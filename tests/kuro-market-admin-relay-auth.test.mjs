import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const worker = readFileSync(new URL("../worker.js", import.meta.url), "utf8");
const marketAdmin = readFileSync(new URL("../market/admin.html", import.meta.url), "utf8");
const adminFunction = readFileSync(new URL("../supabase/functions/admin-console/index.ts", import.meta.url), "utf8");

test("canonical admin-console validates Supabase identity without a duplicate D1 relay gate", () => {
  assert.match(worker, /selfAuthorizingAdminFunction = target\.pathname === "\/functions\/v1\/admin-console"/);
  assert.match(worker, /if \(protectedTool && guardedPath && !selfAuthorizingAdminFunction\)/);
  assert.match(adminFunction, /admin\.from\("admin_users"\)/);
  assert.match(adminFunction, /auth\.getClaims\(accessToken\)/);
  assert.match(adminFunction, /if \(action === "check_admin_access" \|\| action === "check_admin_content_access"\)/);
});

test("Market admin refreshes expired sessions and displays the Edge Function response body", () => {
  assert.match(marketAdmin, /db\.auth\.refreshSession\(\)/);
  assert.match(marketAdmin, /response=functionError\.context/);
  assert.match(marketAdmin, /response\.clone\(\)\.text\(\)/);
  assert.match(marketAdmin, /payload\?\.error/);
  assert.match(marketAdmin, /requiredRole:payload\?\.required_role/);
});
