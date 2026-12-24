import test from "node:test";
import assert from "node:assert/strict";
import {
  createKuroMarketTursoUsageScope,
  createKuroMarketTursoUsageEnv,
  recordKuroMarketTursoUsage,
  snapshotKuroMarketTursoUsageScope,
  storeKuroMarketTursoUsage,
  readKuroMarketTursoUsage
} from "../kuro-market-turso-usage.js";

function stats(rowsRead, rowsWritten, duration) {
  return { rows_read: rowsRead, rows_written: rowsWritten, query_duration_ms: duration };
}

test("Turso usage records server-provided row counts and safe table labels", () => {
  const scope = createKuroMarketTursoUsageScope("GET /api/kuro-market/state");
  const env = createKuroMarketTursoUsageEnv({ TURSO_DATABASE_URL: "secret-url" }, scope);
  assert.equal(env.TURSO_DATABASE_URL, "secret-url");
  recordKuroMarketTursoUsage(env, [
    { type: "execute", stmt: { sql: "SELECT * FROM market_shared_state WHERE id=1" } },
    { type: "execute", stmt: { sql: "UPDATE market_shared_state SET version=version+1" } },
    { type: "execute", stmt: { sql: "SELECT a.id FROM market_user_accounts a JOIN market_orders b ON b.user_id=a.user_id" } }
  ], [
    { type: "ok", response: { type: "execute", result: stats(1, 0, 1.5) } },
    { type: "ok", response: { type: "execute", result: stats(0, 1, 0.75) } },
    { type: "ok", response: { type: "execute", result: stats(8, 0, 2) } }
  ]);
  const report = snapshotKuroMarketTursoUsageScope(scope);
  assert.equal(report.source, "GET /api/kuro-market/state");
  assert.equal(report.requests, 1);
  assert.equal(report.pipelines, 1);
  assert.equal(report.statements, 3);
  assert.equal(report.rowsRead, 9);
  assert.equal(report.rowsWritten, 1);
  assert.equal(report.durationMs, 4.25);
  assert.deepEqual(report.tables.map(item => item.name).sort(), ["market_shared_state", "multi-table"]);
  assert.equal(JSON.stringify(report).includes("SELECT"), false);
  assert.equal(JSON.stringify(report).includes("secret-url"), false);
});

test("Turso batch statement metrics are accumulated from completed transaction steps", () => {
  const scope = createKuroMarketTursoUsageScope("POST /api/kuro-market/trade");
  const env = createKuroMarketTursoUsageEnv({}, scope);
  recordKuroMarketTursoUsage(env, [{
    type: "batch",
    batch: { steps: [
      { stmt: { sql: "BEGIN IMMEDIATE" } },
      { stmt: { sql: "UPDATE market_user_accounts SET cash=cash-1" } },
      { stmt: { sql: "INSERT INTO market_trade_history(id) VALUES(1)" } },
      { stmt: { sql: "COMMIT" } }
    ] }
  }], [{
    type: "ok",
    response: { type: "batch", result: { step_results: [
      stats(0, 0, 0), stats(1, 1, 0.4), stats(0, 1, 0.5), stats(0, 0, 0)
    ] } }
  }]);
  const report = snapshotKuroMarketTursoUsageScope(scope);
  assert.equal(report.statements, 4);
  assert.equal(report.rowsRead, 1);
  assert.equal(report.rowsWritten, 2);
});

test("usage aggregation retains daily totals by source and table", async () => {
  const map = new Map();
  const state = { storage: {
    async get(key) { return map.get(key) ?? null; },
    async put(key, value) { map.set(key, structuredClone(value)); }
  } };
  await storeKuroMarketTursoUsage(state, {
    timestamp: new Date().toISOString(), source: "GET /api/kuro-market/state",
    requests: 1, pipelines: 2, statements: 3, rowsRead: 12, rowsWritten: 1, durationMs: 4,
    tables: [{ name: "market_shared_state", statements: 2, rowsRead: 12, rowsWritten: 0, durationMs: 3 }]
  });
  await storeKuroMarketTursoUsage(state, {
    timestamp: new Date().toISOString(), source: "POST /api/kuro-market/trade",
    requests: 1, pipelines: 1, statements: 2, rowsRead: 5, rowsWritten: 4, durationMs: 6,
    tables: [{ name: "market_user_accounts", statements: 2, rowsRead: 5, rowsWritten: 4, durationMs: 6 }]
  });
  const result = await readKuroMarketTursoUsage(state, 7);
  assert.equal(result.totals.rowsRead, 17);
  assert.equal(result.totals.rowsWritten, 5);
  assert.equal(result.totals.statements, 5);
  assert.equal(result.sources.length, 2);
  assert.equal(result.tables.length, 2);
  assert.equal(result.sources[0].source, "GET /api/kuro-market/state");
  assert.equal(result.hourly.length, 1);
  assert.equal(result.hourly[0].rowsRead, 17);
  assert.equal(result.hourly[0].rowsWritten, 5);
});
