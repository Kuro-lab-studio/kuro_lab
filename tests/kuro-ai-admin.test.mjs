import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { Script } from "node:vm";
import { handleKuroAiAdminStatus, handleKuroAiAdminSettings } from "../kuro-ai/admin.mjs";
import { handleKuroAiAdminRelease } from "../kuro-ai/release.mjs";

function response(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

test("AI admin status requires an administrator before reading online D1", async () => {
  let queried = false;
  const result = await handleKuroAiAdminStatus(
    new Request("https://kurolab.cc.cd/api/kurogame-admin/ai-admin-status", { headers: { Authorization: "Bearer test" } }),
    { KURO_GAME_ONLINE_DB: { prepare() { queried = true; throw new Error("must not query"); } } },
    { checkAdmin: async () => response({ isAdmin: false, error: "forbidden" }, 403) }
  );
  assert.equal(result.status, 403);
  assert.equal(queried, false);
});

test("AI admin status reports real server gates and aggregates AI room counts without exposing players", async () => {
  let sql = "";
  const queries = [];
  const onlineDb = {
    prepare(query) {
      sql = query;
      queries.push(String(query));
      return {
        bind(...values) {
          if (query.includes("kuro_ai_runtime_settings")) return this;
          return {
            all: async () => ({ results: [
              { game_id: "4ccccb72-d5db-4098-a7d4-1c28a0755e7b", status: "waiting", room_count: 2 },
              { game_id: "2eb37847-1b7e-43e4-ad98-901d5b830ac4", status: "playing", room_count: 1 }
            ] })
          };
        },
        first: async () => null,
        all: async () => ({ results: [
          { game_id: "4ccccb72-d5db-4098-a7d4-1c28a0755e7b", status: "waiting", room_count: 2 },
          { game_id: "2eb37847-1b7e-43e4-ad98-901d5b830ac4", status: "playing", room_count: 1 }
        ] })
      };
    }
  };
  const result = await handleKuroAiAdminStatus(
    new Request("https://kurolab.cc.cd/api/kurogame-admin/ai-admin-status", { headers: { Authorization: "Bearer test" } }),
    { KURO_GAME_ONLINE_DB: onlineDb, KURO_AI_ENABLED: "false" },
    {
      checkAdmin: async (_request, _env) => response({ isAdmin: true, userId: "admin-user" }),
      fetch: async () => response({ ok: true, service: "kuro-online-room", aiEnabled: true })
    }
  );
  const data = await result.json();
  assert.equal(result.status, 200);
  assert.match(sql, /^SELECT /i);
  assert.ok(queries.some(query => /kuro_ai_active_rooms/.test(query)));
  assert.ok(queries.every(query => !/INSERT|UPDATE|DELETE|DROP|CREATE/i.test(query)));
  assert.equal(data.gates.d1.enabled, false);
  assert.equal(data.gates.unon.enabled, true);
  assert.equal(data.games.find(game => game.name === "七ならべ").activeRooms.waiting, 2);
  assert.equal(data.games.find(game => game.name === "大富豪").activeRooms.playing, 1);
  assert.equal(data.games.find(game => game.name === "UNON").roomStatsAvailable, true);
  assert.equal(data.games.find(game => game.name === "七ならべ").roomStatsAvailable, true);
  assert.equal(data.results.persisted, false);
  assert.equal(data.aiven.persistenceConnected, false);
  assert.equal(JSON.stringify(data).includes("admin-user"), false);
});

test("AI admin status marks the separate UNON worker unknown when health is unreachable", async () => {
  const onlineDb = { prepare: () => ({ first: async () => null, all: async () => ({ results: [] }) }) };
  const result = await handleKuroAiAdminStatus(
    new Request("https://kurolab.cc.cd/api/kurogame-admin/ai-admin-status", { headers: { Authorization: "Bearer test" } }),
    { KURO_GAME_ONLINE_DB: onlineDb, KURO_AI_ENABLED: "true" },
    { checkAdmin: async () => response({ isAdmin: true }), fetch: async () => { throw new Error("offline"); } }
  );
  const data = await result.json();
  assert.equal(data.gates.d1.enabled, true);
  assert.equal(data.gates.unon.reachable, false);
  assert.equal(data.games.find(game => game.name === "UNON").enabled, false);
});

test("AI admin status endpoint only accepts GET", async () => {
  const result = await handleKuroAiAdminStatus(new Request("https://kurolab.cc.cd/api/kurogame-admin/ai-admin-status", { method: "POST" }), {});
  assert.equal(result.status, 405);
});

test("KURO Admin contains a dedicated AI management tab and refresh flow", async () => {
  const html = await readFile(new URL("../admin/index.html", import.meta.url), "utf8");
  assert.ok(html.includes('data-ops-tab="ai"'));
  assert.ok(html.includes('id="opsAiView"'));
  assert.ok(html.includes('id="opsAiSettingsPanel"'));
  assert.ok(html.includes('id="opsAiSettingsSave"'));
  assert.ok(html.includes("/api/kurogame-admin/ai-admin-settings"));
  assert.ok(html.includes("/api/kurogame-admin/ai-admin-status"));
  assert.ok(html.includes("opsAiRefresh"));
  assert.ok(html.includes('data-ai-tab="dashboard"'));
  assert.ok(html.includes('data-ai-tab="lab"'));
  assert.ok(html.includes('data-ai-tab="agents"'));
  assert.ok(html.includes('data-ai-tab="settings"'));
  assert.ok(html.includes('data-ai-tab="monitor"'));
  assert.ok(html.includes('id="opsAiLabCreate"'));
  assert.ok(html.includes('id="opsAiPermanentPoolsBody"'));
  assert.ok(html.includes('value="faa155cb-2143-4361-9a96-dc759d334e46">UNON'));
  assert.ok(html.includes('id="opsAiLabUnonRules"'));
  assert.ok(html.includes('id="opsAiLabAgentVersion1"'));
  assert.ok(html.includes('id="opsAiLabVersionPreset"'));
  assert.ok(html.includes('tempo-v2'));
  assert.ok(html.includes('control-v2'));
  assert.ok(html.includes('Authorization:"Bearer "+accessToken'));
});

test("AI admin status handles preview D1 without room tables without reporting false zeroes", async () => {
  const result = await handleKuroAiAdminStatus(
    new Request("https://kurolab.cc.cd/api/kurogame-admin/ai-admin-status", { headers: { Authorization: "Bearer test" } }),
    {
      KURO_GAME_ONLINE_DB: { prepare: query => ({
        first: async () => null,
        all: async () => { if (query.includes("kuro_ai_active_rooms")) throw new Error("no such table"); return { results: [] }; }
      }) },
      KURO_AI_ENABLED: "false"
    },
    {
      checkAdmin: async () => response({ isAdmin: true }),
      fetch: async () => response({ ok: true, aiEnabled: false })
    }
  );
  const data = await result.json();
  assert.equal(result.status, 200);
  assert.equal(data.activeRoomStats.available, false);
  assert.equal(data.games[0].activeRooms.waiting, 0);
});

test("AI admin status permits only the configured Admin origins", async () => {
  const allowed = await handleKuroAiAdminStatus(
    new Request("https://kurolab.cc.cd/api/kurogame-admin/ai-admin-status", {
      method: "OPTIONS", headers: { Origin: "https://admin.kurolab.cc.cd" }
    }), {}
  );
  assert.equal(allowed.status, 204);
  assert.equal(allowed.headers.get("Access-Control-Allow-Origin"), "https://admin.kurolab.cc.cd");
  const rejected = await handleKuroAiAdminStatus(
    new Request("https://kurolab.cc.cd/api/kurogame-admin/ai-admin-status", {
      method: "OPTIONS", headers: { Origin: "https://attacker.example" }
    }), {}
  );
  assert.equal(rejected.status, 403);
});

test("KURO Admin inline JavaScript parses successfully", async () => {
  const html = await readFile(new URL("../admin/index.html", import.meta.url), "utf8");
  const start = html.lastIndexOf("<script>");
  const end = start >= 0 ? html.indexOf("</script>", start) : -1;
  assert.ok(start >= 0 && end > start, "inline admin script should exist");
  try {
    new Script(html.slice(start + "<script>".length, end), { filename: "admin/index.html:inline-script" });
  } catch (error) {
    error.message += " [inline script parser details: " + (error.stack || error.message) + "]";
    throw error;
  }
});


test("AI settings endpoint only permits GET and PUT after admin validation", async () => {
  let checked = false;
  const denied = await handleKuroAiAdminSettings(
    new Request("https://kurolab.cc.cd/api/kurogame-admin/ai-admin-settings", { method: "PUT", headers: { Authorization: "Bearer test" }, body: JSON.stringify({ settings: { enabled: true } }) }),
    { KURO_GAME_ONLINE_DB: {} },
    { checkAdmin: async () => { checked = true; return response({ isAdmin: false }, 403); } }
  );
  assert.equal(denied.status, 403);
  assert.equal(checked, true);
});

test("AI release rejects non-admin requests before reading or writing the queue", async () => {
  let queried = false;
  const result = await handleKuroAiAdminRelease(
    new Request("https://kurolab.cc.cd/api/kuro-d1/ai-admin-release", {
      method: "POST",
      headers: { Authorization: "Bearer test", "Content-Type": "application/json" },
      body: JSON.stringify({ action: "create", gameId: "2eb37847-1b7e-43e4-ad98-901d5b830ac4", count: 10 })
    }),
    { KURO_GAME_ONLINE_DB: { prepare() { queried = true; throw new Error("must not query"); } } },
    { checkAdmin: async () => response({ isAdmin: false }, 403) }
  );
  assert.equal(result.status, 403);
  assert.equal(queried, false);
});

test("AI release validates game IDs and caps total release size", async () => {
  const database = { prepare: () => ({ first: async () => null, all: async () => ({ results: [] }) }) };
  const checkAdmin = async () => response({ isAdmin: true, userId: "admin-test" });
  const unsupported = await handleKuroAiAdminRelease(
    new Request("https://kurolab.cc.cd/api/kuro-d1/ai-admin-release", {
      method: "POST", headers: { Authorization: "Bearer test", "Content-Type": "application/json" },
      body: JSON.stringify({ action: "create", gameId: "faa155cb-2143-4361-9a96-dc759d334e46", count: 10 })
    }),
    { KURO_GAME_ONLINE_DB: database, KURO_AI_ENABLED: "true" },
    { checkAdmin }
  );
  assert.equal(unsupported.status, 400);
  const excessive = await handleKuroAiAdminRelease(
    new Request("https://kurolab.cc.cd/api/kuro-d1/ai-admin-release", {
      method: "POST", headers: { Authorization: "Bearer test", "Content-Type": "application/json" },
      body: JSON.stringify({ action: "create", gameId: "2eb37847-1b7e-43e4-ad98-901d5b830ac4", count: 1001 })
    }),
    { KURO_GAME_ONLINE_DB: database, KURO_AI_ENABLED: "true" },
    { checkAdmin }
  );
  assert.equal(excessive.status, 400);
});

test("AI release stores AI-only permission and supports four Daifugo AI seats", async () => {
  const statements = [];
  const makeStatement = query => ({
    query,
    values: [],
    bind(...values) { this.values = values; return this; },
    first: async () => String(query).includes("kuro_ai_runtime_settings") ? { settings_json: JSON.stringify({ enabled: true, testReleaseEnabled: true, games: [{ gameId: "2eb37847-1b7e-43e4-ad98-901d5b830ac4", enabled: true, maxAiPerRoom: 4 }] }) } : null,
    all: async () => ({ results: [] }),
    run: async () => ({ meta: { changes: 1 } })
  });
  const database = {
    prepare(query) { const statement = makeStatement(query); statements.push(statement); return statement; },
    async batch(batch) { statements.push(...batch); return batch.map(() => ({ meta: { changes: 1 } })); }
  };
  const result = await handleKuroAiAdminRelease(
    new Request("https://kurolab.cc.cd/api/kuro-d1/ai-admin-release", {
      method: "POST", headers: { Authorization: "Bearer test", "Content-Type": "application/json" },
      body: JSON.stringify({ action: "create", gameId: "2eb37847-1b7e-43e4-ad98-901d5b830ac4", count: 4, difficulty: "hard", testMode: true, allowAiOnly: true })
    }),
    { KURO_GAME_ONLINE_DB: database, KURO_AI_ENABLED: "true" },
    { checkAdmin: async () => response({ isAdmin: true, userId: "admin-test" }) }
  );
  const data = await result.json();
  assert.equal(result.status, 200);
  assert.equal(data.count, 4);
  assert.equal(data.maxAiPerRoom, 4);
  const queueWrites = statements.filter(item => String(item.query).includes("INSERT INTO kuro_d1_matchmaking_queue"));
  const botWrites = statements.filter(item => String(item.query).includes("INSERT INTO kuro_ai_release_bots"));
  const optionWrite = statements.find(item => String(item.query).includes("INSERT INTO kuro_ai_release_job_options"));
  assert.ok(optionWrite);
  assert.equal(optionWrite.values[1], 1);
  assert.equal(data.allowAiOnly, true);
  assert.equal(new Set(queueWrites).size, 4);
  assert.equal(new Set(botWrites).size, 4);
  assert.ok(queueWrites.every(item => String(item.query).includes("'official'")));
  assert.ok(queueWrites.every(item => item.values.length === 4));
});

test("KURO Admin displays four-player Daifugo AI capacity and AI release controls", async () => {
  const html = await readFile(new URL("../admin/index.html", import.meta.url), "utf8");
  assert.ok(html.includes("大富豪（最大4体/試合）"));
  assert.ok(html.includes('id="opsAiTestProfile"'));
  assert.ok(html.includes('id="opsAiPermanentProfile"'));
  assert.ok(html.includes('id="opsAiTestGame"'));
  assert.ok(html.includes('id="opsAiPermanentGame"'));
  assert.ok(html.includes('id="opsAiTestAllowAiOnly"'));
  assert.ok(html.includes('id="opsAiPermanentAllowAiOnly"'));
  assert.ok(html.includes('id="opsAiTestSave"'));
  assert.ok(html.includes('id="opsAiPermanentSave"'));
  assert.ok(html.includes('profileType:"test"') || html.includes('createOpsAiRelease("test")'));
  assert.equal(html.includes('createOpsAiRelease("permanent")'), false);
  assert.ok(html.includes('id="opsAiPermanentPoolEnabled"'));
  assert.ok(html.includes('常備AIプール'));
  assert.ok(html.includes('自動補充'));
  const worker = await readFile(new URL("../worker.js", import.meta.url), "utf8");
  assert.match(worker, /async function maintainKuroAiPermanentPools/);
  assert.match(worker, /pool_enabled/);
  assert.match(worker, /常備システムAI/);
  assert.equal(html.includes("opsAiReleaseTestMode"), false);
  assert.ok(html.includes('id="opsAiMatches"'));
  assert.ok(html.includes("loadOpsAiReleaseMatches"));
  assert.ok(html.includes("function renderOpsAiMatchSpectator(match)"));
  assert.ok(html.includes("state.lastPlay"));
  assert.ok(html.includes("state.board"));
  assert.ok(html.includes("cardCount"));
  assert.ok(html.includes('id="opsAiReleasePanel"'));
  assert.ok(html.includes('id="opsAiTestCount"'));
  assert.ok(html.includes('id="opsAiPermanentCount"'));
  assert.ok(html.includes('id="opsAiReleaseJobsStatus"'));
  assert.ok(html.includes('data-ai-game-max-per-room='));
  assert.match(html, /<select data-ai-game-max-per-room=/);
  assert.ok(html.includes("/api/kuro-d1/ai-admin-release"));
});

test("AI live monitor returns public state only and never exposes private hands", async () => {
  const sessionState = {
    public: { phase: "playing", currentUserId: "00000000-0000-4000-8000-000000000001", players: [{ userId: "00000000-0000-4000-8000-000000000001", displayName: "AI A", cardCount: 13 }] },
    hands: { "00000000-0000-4000-8000-000000000001": [{ id: 1, rank: 3 }] }
  };
  const database = {
    prepare(query) {
      return {
        values: [],
        bind(...values) { this.values = values; return this; },
        all: async () => {
          if (String(query).includes("SELECT DISTINCT r.id")) return { results: [{
            id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            game_id: "4ccccb72-d5db-4098-a7d4-1c28a0755e7b",
            status: "playing", player_count: 2, max_players: 4,
            created_at: new Date(Date.now() - 60000).toISOString(), game_data: "{}"
          }] };
          if (String(query).includes("SELECT m.user_id,p.username,p.display_name")) return { results: [
            { user_id: "00000000-0000-4000-8000-000000000001", username: "ai_one", display_name: "AI A" },
            { user_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", username: "player", display_name: "Player" }
          ] };
          return { results: [] };
        },
        first: async () => ({ session_state: JSON.stringify(sessionState), version: 8, updated_at: new Date().toISOString() })
      };
    }
  };
  const result = await handleKuroAiAdminRelease(
    new Request("https://kurolab.cc.cd/api/kuro-d1/ai-admin-release?view=matches", {
      method: "GET", headers: { Authorization: "Bearer test" }
    }),
    { KURO_GAME_ONLINE_DB: database },
    { checkAdmin: async () => response({ isAdmin: true, userId: "admin-test" }) }
  );
  const data = await result.json();
  assert.equal(result.status, 200);
  assert.equal(data.matches.length, 1);
  assert.equal(data.matches[0].aiCount, 1);
  assert.equal(data.matches[0].publicState.phase, "playing");
  assert.equal("hands" in data.matches[0].publicState, false);
});

test("AI-only release metadata is persisted per job and the match scheduler only creates opted-in groups", async () => {
  const migration = await readFile(new URL("../migrations/20261201_kuro_ai_ai_only.sql", import.meta.url), "utf8");
  const worker = await readFile(new URL("../worker.js", import.meta.url), "utf8");
  const release = await readFile(new URL("../kuro-ai/release.mjs", import.meta.url), "utf8");
  assert.match(migration, /CREATE TABLE IF NOT EXISTS kuro_ai_release_job_options/);
  assert.match(worker, /JOIN kuro_ai_release_job_options o ON o\.job_id=j\.id AND o\.allow_ai_only=1/);
  assert.match(worker, /async scheduled\(controller, env, ctx\)/);
  assert.match(worker, /async function runKuroAiAutonomousMatches/);
  assert.match(worker, /AND EXISTS\(SELECT 1 FROM selected WHERE is_ai=0\)/);
  assert.match(release, /const allowAiOnly = body\.allowAiOnly === true/);
});

test("AI-only release requires at least two AI seats in the configured per-match cap", async () => {
  const statements = [];
  const database = {
    prepare(query) {
      return {
        query,
        values: [],
        bind(...values) { this.values = values; return this; },
        first: async () => String(query).includes("kuro_ai_runtime_settings")
          ? { settings_json: JSON.stringify({ enabled: true, games: [{ gameId: "2eb37847-1b7e-43e4-ad98-901d5b830ac4", enabled: true, maxAiPerRoom: 1 }] }) }
          : null,
        all: async () => ({ results: [] }),
        run: async () => ({ meta: { changes: 1 } })
      };
    },
    async batch(batch) { statements.push(...batch); return batch.map(() => ({ meta: { changes: 1 } })); }
  };
  const result = await handleKuroAiAdminRelease(
    new Request("https://kurolab.cc.cd/api/kuro-d1/ai-admin-release", {
      method: "POST", headers: { Authorization: "Bearer test", "Content-Type": "application/json" },
      body: JSON.stringify({ action: "create", gameId: "2eb37847-1b7e-43e4-ad98-901d5b830ac4", count: 4, allowAiOnly: true })
    }),
    { KURO_GAME_ONLINE_DB: database, KURO_AI_ENABLED: "true" },
    { checkAdmin: async () => response({ isAdmin: true, userId: "admin-test" }) }
  );
  assert.equal(result.status, 409);
  assert.equal(statements.length, 0);
});
