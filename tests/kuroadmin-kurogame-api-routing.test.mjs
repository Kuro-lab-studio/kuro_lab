import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = path => readFile(new URL("../" + path, import.meta.url), "utf8");
const [admin, center, gate, security, edge, legacyWorker] = await Promise.all([
  read("admin/index.html"),
  read("admin-center/index.html"),
  read("security/kuro-security-gate.js"),
  read("admin/security.html"),
  read("supabase/functions/admin-console/index.ts"),
  read("worker.js")
]);

const API = "https://api.kurogame.cc.cd";

test("KUROADMIN admin-check uses the dedicated KuroGame API", () => {
  assert.ok(admin.includes(API + "/api/kuro-d1/admin-check"));
  assert.ok(center.includes(API + "/api/kuro-d1/admin-check"));
  assert.doesNotMatch(admin, /fetch\(["']\/api\/kuro-d1\/admin-check/);
  assert.doesNotMatch(center, /fetch\(["']\/api\/kuro-d1\/admin-check/);
});

test("shared Security Gate and Security Monitor use the dedicated KuroGame API", () => {
  assert.ok(gate.includes(API + "/api/kuro-d1/security-gate"));
  assert.ok(security.includes(API + "/api/kuro-d1/security-gate"));
});

test("KUROADMIN game management endpoints use the dedicated KuroGame API", () => {
  assert.ok(admin.includes(API + "/api/kuro-d1/admin-content"));
  assert.ok(admin.includes(API + "/api/kuro-economy/admin"));
  assert.doesNotMatch(admin, /fetch\(["']\/api\/kuro-d1\/admin-content/);
  assert.doesNotMatch(admin, /fetch\(["']\/api\/kuro-economy\/admin/);
});

test("admin-console Edge Function forwards moved APIs to KuroGame", () => {
  assert.ok(edge.includes(API + "/api/kuro-d1/admin-activity"));
  assert.ok(edge.includes(API + "/api/kuro-d1/admin-content"));
  assert.ok(edge.includes(API + "/api/kuro-economy/admin"));
  assert.doesNotMatch(edge, /fetch\(["']https:\/\/kurolab\.cc\.cd\/api\/kuro-(?:d1|economy)\/(?:admin-activity|admin-content|admin)/);
});

test("KUROLAB Worker keeps moved game APIs retired instead of serving stale local handlers", () => {
  assert.match(legacyWorker, /KUROGAME_MOVED_API_PATHS/);
  assert.match(legacyWorker, /https:\/\/api\.kurogame\.cc\.cd/);
});
