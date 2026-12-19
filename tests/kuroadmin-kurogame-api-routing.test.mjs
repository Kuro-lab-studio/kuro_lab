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
const RELAY = "/api/kurogame-admin/";

test("KUROADMIN admin-check uses the same-origin KuroGame relay", () => {
  assert.ok(admin.includes(RELAY + "admin-check"));
  assert.ok(center.includes(RELAY + "admin-check"));
  assert.doesNotMatch(admin, /https:\/\/api\.kurogame\.cc\.cd\/api\/kuro-d1\/admin-check/);
  assert.doesNotMatch(center, /https:\/\/api\.kurogame\.cc\.cd\/api\/kuro-d1\/admin-check/);
});

test("shared Security Gate and Security Monitor use the same-origin KuroGame relay", () => {
  assert.ok(gate.includes(RELAY + "security-gate"));
  assert.ok(security.includes(RELAY + "security-gate"));
  assert.ok(gameStudio.includes(RELAY + "security-gate"));
});

test("KUROADMIN content and AI management use allowlisted same-origin relays", () => {
  assert.ok(admin.includes(RELAY + "admin-content"));
  for (const endpoint of ["ai-admin-settings", "ai-admin-release", "ai-admin-monitor", "ai-admin-status"]) {
    assert.ok(admin.includes(RELAY + endpoint));
    assert.equal(admin.includes("/api/kuro-d1/" + endpoint), false);
  }
  assert.ok(admin.includes(API + "/api/kuro-economy/admin"));
});

test("admin-console Edge Function forwards moved APIs server-to-server to KuroGame", () => {
  assert.ok(edge.includes(API + "/api/kuro-d1/admin-activity"));
  assert.ok(edge.includes(API + "/api/kuro-d1/admin-content"));
  assert.ok(edge.includes(API + "/api/kuro-economy/admin"));
  assert.doesNotMatch(edge, /fetch\(["']https:\/\/kurolab\.cc\.cd\/api\/kuro-(?:d1|economy)\/(?:admin-activity|admin-content|admin)/);
});

test("suspension consumers use the same-origin relay and reduce polling frequency", () => {
  assert.ok(suspension.includes('const D1_URL = "' + RELAY + 'admin-activity"'));
  assert.ok(games.includes('fetch("' + RELAY + 'admin-activity"'));
  assert.doesNotMatch(suspension, /https:\/\/api\.kurogame\.cc\.cd\/api\/kuro-d1\/admin-activity/);
});

test("other browser admin-check consumers use the same-origin relay", () => {
  assert.ok(marketCompany.includes(RELAY + "admin-check"));
});

test("KUROLAB Worker exposes allowlisted KuroGame security and admin relay routes", () => {
  assert.match(legacyWorker, /const KUROGAME_ADMIN_RELAY_ENDPOINTS = new Map\(/);
  assert.match(legacyWorker, /"\/api\/kurogame-admin\/admin-activity".*method: "POST"/);
  assert.match(legacyWorker, /"\/api\/kurogame-admin\/admin-check".*method: "GET"/);
  assert.match(legacyWorker, /"\/api\/kurogame-admin\/security-gate".*method: "POST"/);
  assert.match(legacyWorker, /"\/api\/kurogame-admin\/admin-content".*method: "POST"/);
  for (const endpoint of ["ai-admin-settings", "ai-admin-release", "ai-admin-monitor", "ai-admin-status"]) {
    assert.ok(legacyWorker.includes('"/api/kurogame-admin/' + endpoint + '"'));
  }
  assert.match(legacyWorker, /upstreamUrl\.search = url\.search/);
  assert.match(legacyWorker, /async function handleKuroGameAdminRelay\(request\)/);
  assert.match(legacyWorker, /new URL\("https:\/\/api\.kurogame\.cc\.cd" \+ route\.path\)/);\n  assert.match(legacyWorker, /fetch\(upstreamUrl\.toString\(\)/);
  const relay = legacyWorker.indexOf("if (KUROGAME_ADMIN_RELAY_ENDPOINTS.has(url.pathname))");
  const retired = legacyWorker.indexOf("if (KUROGAME_MOVED_API_PATHS.has(url.pathname)");
  assert.ok(relay >= 0 && retired > relay, "same-origin relay must run before legacy moved-API retirement");
  assert.match(legacyWorker, /Origin not allowed/);
  assert.match(legacyWorker, /Request too large/);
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


test("KUROLAB exposes allowlisted same-origin relays for KuroGame public cosmetics and avatar media", () => {
  assert.ok(legacyWorker.includes('["/api/kurogame-public/public-cosmetics", "/api/kuro-economy/public-cosmetics"]'));
  assert.ok(legacyWorker.includes('["/api/kurogame-public/storage-relay", "/api/kuro-storage-relay"]'));
  assert.ok(legacyWorker.includes("async function handleKuroGamePublicRelay(request)"));
  assert.ok(legacyWorker.includes("Only public Storage objects are allowed"));
  assert.ok(legacyWorker.includes("userId or userIds is required"));
  const relay = legacyWorker.indexOf("if (KUROGAME_PUBLIC_RELAY_PATHS.has(url.pathname))");
  const retired = legacyWorker.indexOf("if (KUROGAME_MOVED_API_PATHS.has(url.pathname)");
  assert.ok(relay >= 0 && retired > relay, "public relays must run before moved-API retirement");
});

test("market cosmetics and avatar images use the same-origin KuroGame public relay", async () => {
  const [store, marketPage] = await Promise.all([
    read("kuro-store-public.js"),
    read("market/index.html")
  ]);
  assert.ok(store.includes("/api/kurogame-public/public-cosmetics?userId="));
  assert.ok(marketPage.includes("/api/kurogame-public/storage-relay?resource="));
  assert.equal(store.includes("/api/kuro-economy/public-cosmetics?userId="), false);
  assert.equal(marketPage.includes("/api/kuro-storage-relay?resource="), false);
});
