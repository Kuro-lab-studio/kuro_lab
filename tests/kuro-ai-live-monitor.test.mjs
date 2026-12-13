import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { handleKuroAiAdminMonitor } from "../kuro-ai/admin.mjs";

function response(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const SEVENS = "4ccccb72-d5db-4098-a7d4-1c28a0755e7b";

function makeDatabase() {
  const currentMinute = new Date(Math.floor(Date.now() / 60_000) * 60_000).toISOString();
  const queries = [];
  const database = {
    queries,
    prepare(sql) {
      const statement = { sql: String(sql), values: [] };
      queries.push(statement);
      return {
        bind(...values) { statement.values = values; return this; },
        all: async () => {
          if (statement.sql.includes("kuro_ai_runtime_minute_rollups")) {
            return { results: [{
              bucket_start: currentMinute,
              game_id: SEVENS,
              run_count: 4,
              success_count: 3,
              error_count: 1,
              total_duration_ms: 800,
              max_duration_ms: 350,
              total_actions: 7
            }] };
          }
          if (statement.sql.includes("kuro_ai_runtime_events")) {
            return { results: [{
              event_id: "event-1",
              game_id: SEVENS,
              event_type: "ai_run_error",
              status: "error",
              duration_ms: 350,
              action_count: 2,
              error_code: "AI_ACTION_REJECTED",
              created_at: new Date().toISOString()
            }] };
          }
          if (statement.sql.includes("kuro_ai_active_rooms")) {
            return { results: [
              { status: "waiting", room_count: 1 },
              { status: "playing", room_count: 2 }
            ] };
          }
          throw new Error("Unexpected query: " + statement.sql);
        }
      };
    }
  };
  return { database, queries };
}

test("AI live monitor requires admin access before querying D1", async () => {
  let queried = false;
  const result = await handleKuroAiAdminMonitor(
    new Request("https://kurolab.cc.cd/api/kuro-d1/ai-admin-monitor", {
      headers: { Authorization: "Bearer test" }
    }),
    { KURO_GAME_ONLINE_DB: { prepare() { queried = true; throw new Error("must not query"); } } },
    { checkAdmin: async () => response({ isAdmin: false, error: "forbidden" }, 403) }
  );
  assert.equal(result.status, 403);
  assert.equal(queried, false);
});

test("AI live monitor aggregates rollups and returns privacy-safe live events", async () => {
  const { database, queries } = makeDatabase();
  const result = await handleKuroAiAdminMonitor(
    new Request("https://kurolab.cc.cd/api/kuro-d1/ai-admin-monitor?range=15m", {
      headers: { Authorization: "Bearer test" }
    }),
    { KURO_GAME_ONLINE_DB: database },
    { checkAdmin: async () => response({ isAdmin: true, userId: "private-admin-id" }) }
  );
  const data = await result.json();
  assert.equal(result.status, 200);
  assert.equal(data.range, "15m");
  assert.equal(data.available, true);
  assert.equal(data.eventsAvailable, true);
  assert.equal(data.summary.totalRuns, 4);
  assert.equal(data.summary.successfulRuns, 3);
  assert.equal(data.summary.errorRuns, 1);
  assert.equal(data.summary.successRate, 75);
  assert.equal(data.summary.averageDurationMs, 200);
  assert.equal(data.summary.activeRooms.total, 3);
  assert.equal(data.games.find(game => game.gameId === SEVENS).totalRuns, 4);
  assert.equal(data.events[0].gameName, "七ならべ");
  assert.equal(data.events[0].errorCode, "AI_ACTION_REJECTED");
  assert.equal(JSON.stringify(data).includes("private-admin-id"), false);
  assert.equal(JSON.stringify(data).includes("room_id"), false);
  assert.ok(queries.some(item => item.sql.includes("ORDER BY bucket_start ASC")));
  assert.ok(queries.some(item => item.sql.includes("ORDER BY created_at DESC LIMIT 100")));
});

test("AI live monitor handles missing telemetry tables without inventing data", async () => {
  const database = {
    prepare(sql) {
      return {
        bind() { return this; },
        all: async () => {
          if (String(sql).includes("kuro_ai_active_rooms")) throw new Error("no such table");
          throw new Error("no such table");
        }
      };
    }
  };
  const result = await handleKuroAiAdminMonitor(
    new Request("https://kurolab.cc.cd/api/kuro-d1/ai-admin-monitor?range=not-a-range", {
      headers: { Authorization: "Bearer test" }
    }),
    { KURO_GAME_ONLINE_DB: database },
    { checkAdmin: async () => response({ isAdmin: true }) }
  );
  const data = await result.json();
  assert.equal(result.status, 200);
  assert.equal(data.range, "1h");
  assert.equal(data.available, false);
  assert.equal(data.eventsAvailable, false);
  assert.equal(data.summary.totalRuns, 0);
  assert.equal(data.summary.successRate, null);
  assert.equal(data.summary.averageDurationMs, null);
  assert.equal(data.summary.activeRooms.available, false);
});

test("KURO Admin renders live charts, range selector, event list, and low-frequency polling", async () => {
  const html = await readFile(new URL("../admin/index.html", import.meta.url), "utf8");
  assert.ok(html.includes('id="opsAiLiveMonitorPanel"'));
  assert.ok(html.includes('id="opsAiRunsChart"'));
  assert.ok(html.includes('id="opsAiSuccessChart"'));
  assert.ok(html.includes('id="opsAiLatencyChart"'));
  assert.ok(html.includes('id="opsAiMonitorRange"'));
  assert.ok(html.includes('id="opsAiMonitorEvents"'));
  assert.ok(html.includes('/api/kuro-d1/ai-admin-monitor?range='));
  assert.ok(html.includes("},300000);"));
  assert.ok(html.includes('opsView!=="ai"'));
  assert.ok(html.includes('activeProduct!=="ops"'));
});
