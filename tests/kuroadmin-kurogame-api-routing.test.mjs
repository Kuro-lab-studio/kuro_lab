import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = path => readFile(new URL("../" + path, import.meta.url), "utf8");
const [admin, center, gate, security, edge, legacyWorker, suspension, games, marketCompany, gameStudio, securityFunction] = await Promise.all([
  read("admin/index.html"),
  read("admin-center/index.html"),
  read("security/kuro-security-gate.js"),
  read("admin/security.html"),
  read("supabase/functions/admin-console/index.ts"),
  read("worker.js"),
  read("suspension-guard.js"),
  read("games/index.html"),
  read("market/company.html"),
  read("game-studio/code-core-v4.js"),
  read("supabase/functions/kuro-security-gate/index.ts")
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


test("other migrated security and suspension consumers use KuroGame", () => {
  assert.ok(suspension.includes(API + "/api/kuro-d1/admin-activity"));
  assert.ok(games.includes(API + "/api/kuro-d1/admin-activity"));
  assert.ok(marketCompany.includes(API + "/api/kuro-d1/admin-check"));
  assert.ok(gameStudio.includes(API + "/api/kuro-d1/security-gate"));
  assert.ok(securityFunction.includes(API + "/api/kuro-d1/security-gate"));
});

test("KUROLAB Worker keeps moved game APIs retired instead of serving stale local handlers", () => {
  assert.match(legacyWorker, /KUROGAME_MOVED_API_PATHS/);
  assert.match(legacyWorker, /https:\/\/api\.kurogame\.cc\.cd/);
});

test("KUROLAB Worker keeps its authentication gate outside moved-game retirement", () => {
  const pathsStart = legacyWorker.indexOf("const KUROGAME_MOVED_API_PATHS = new Set([");
  const pathsEnd = legacyWorker.indexOf("]);", pathsStart);
  const prefixesStart = legacyWorker.indexOf("const KUROGAME_MOVED_API_PREFIXES = [");
  const prefixesEnd = legacyWorker.indexOf("];", prefixesStart);
  assert.ok(pathsStart >= 0 && pathsEnd > pathsStart);
  assert.ok(prefixesStart >= 0 && prefixesEnd > prefixesStart);
  const movedPaths = legacyWorker.slice(pathsStart, pathsEnd);
  const movedPrefixes = legacyWorker.slice(prefixesStart, prefixesEnd);
  assert.equal(movedPaths.includes("/api/kuro-auth/gate"), false);
  assert.equal(movedPrefixes.includes("/api/kuro-auth"), false);
  assert.ok(legacyWorker.includes('if (url.pathname === "/api/kuro-auth/gate")'));
  assert.ok(legacyWorker.includes('return await handleKuroAuthGate(request, env);'));
  assert.ok(legacyWorker.includes('if (url.pathname === "/api/kuro-auth/credentials")'));
});

test("KUROLAB login preflight calls the local KUROLAB Worker gate", async () => {
  const paths = [
    "admin/index.html",
    "admin-center/index.html",
    "account/account.js",
    "games/play/launcher.js",
    "games/index.html",
    "market/index.html",
    "supabase/functions/username-auth/index.ts"
  ];
  const sources = await Promise.all(paths.map(read));
  for (const source of sources.slice(0, 6)) {
    assert.match(source, /fetch\(["']\/api\/kuro-auth\/gate/);
    assert.doesNotMatch(source, /https:\/\/api\.kurogame\.cc\.cd\/api\/kuro-auth\/gate/);
  }
  assert.ok(sources[6].includes('const KUROGAME_API_URL = "' + API + '"'));
  assert.ok(sources[6].includes('KUROLAB_GATE_URL + "/api/kuro-auth/gate"'));
  assert.ok(sources[6].includes('KUROGAME_API_URL + "/api/kuro-auth/gate"'));
});
