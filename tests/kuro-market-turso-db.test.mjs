import test from "node:test";
import assert from "node:assert/strict";
import {
  clearKuroMarketMigrationStatusCache,
  createKuroMarketTursoDb,
  getKuroMarketMigrationStatus,
  getKuroMarketDb
} from "../kuro-market-turso-db.js";

function statementResult(changes = 0) {
  return {
    cols: [],
    rows: [],
    affected_row_count: changes,
    last_insert_rowid: null,
    rows_read: 0,
    rows_written: changes
  };
}

test("Turso batch wraps market writes in an atomic transaction", async () => {
  const previousFetch = globalThis.fetch;
  let body;
  globalThis.fetch = async (_url, options) => {
    body = JSON.parse(options.body);
    return new Response(JSON.stringify({
      baton: null,
      base_url: null,
      results: [
        {
          type: "ok",
          response: {
            type: "batch",
            result: {
              step_results: [
                statementResult(),
                statementResult(1),
                statementResult(1),
                statementResult(),
                null
              ],
              step_errors: [null, null, null, null, null]
            }
          }
        },
        { type: "ok", response: { type: "close" } }
      ]
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const db = createKuroMarketTursoDb({
      TURSO_DATABASE_URL: "libsql://example.aws-ap-northeast-1.turso.io",
      TURSO_AUTH_TOKEN: "test-token"
    });
    const result = await db.batch([
      db.prepare("UPDATE market_shared_state SET version=version+1 WHERE id=1").bind(),
      db.prepare("UPDATE market_ai_companies SET cash=cash+? WHERE symbol=?").bind(10, "KRTC")
    ]);
    const steps = body.requests[0].batch.steps;
    assert.equal(body.requests[0].type, "batch");
    assert.equal(steps[0].stmt.sql, "BEGIN IMMEDIATE");
    assert.deepEqual(steps[1].condition, { type: "ok", step: 0 });
    assert.deepEqual(steps[2].condition, { type: "ok", step: 1 });
    assert.equal(steps[3].stmt.sql, "COMMIT");
    assert.deepEqual(steps[3].condition, { type: "ok", step: 2 });
    assert.equal(steps[4].stmt.sql, "ROLLBACK");
    assert.deepEqual(steps[4].condition, { type: "not", cond: { type: "ok", step: 3 } });
    assert.equal(result.length, 2);
    assert.equal(result[0].meta.changes, 1);
    assert.equal(result[1].meta.changes, 1);
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test("Turso batch propagates a failed write and does not report a committed transaction", async () => {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (_url, options) => {
    const payload = JSON.parse(options.body);
    const steps = payload.requests[0].batch.steps;
    assert.equal(steps.at(-2).stmt.sql, "COMMIT");
    assert.equal(steps.at(-1).stmt.sql, "ROLLBACK");
    return new Response(JSON.stringify({
      baton: null,
      base_url: null,
      results: [
        {
          type: "ok",
          response: {
            type: "batch",
            result: {
              step_results: [statementResult(), null, null, statementResult()],
              step_errors: [null, { message: "CHECK constraint failed", code: "SQLITE_CONSTRAINT_CHECK" }, null, null]
            }
          }
        },
        { type: "ok", response: { type: "close" } }
      ]
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const db = createKuroMarketTursoDb({
      TURSO_DATABASE_URL: "libsql://example.aws-ap-northeast-1.turso.io",
      TURSO_AUTH_TOKEN: "test-token"
    });
    await assert.rejects(
      db.batch([db.prepare("INSERT INTO market_tx_guard(ok) VALUES(?)").bind(0)]),
      /CHECK constraint failed/
    );
  } finally {
    globalThis.fetch = previousFetch;
  }
});


test("migration status is memoized per Worker env and can be invalidated", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response(JSON.stringify({
      results: [{
        type: "ok",
        response: {
          type: "execute",
          result: {
            cols: [{ name: "status" }],
            rows: [[{ type: "text", value: "verified" }]]
          }
        }
      }]
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  const env = {
    TURSO_DATABASE_URL: "https://example-market.turso.io",
    TURSO_AUTH_TOKEN: "test-token"
  };
  try {
    const first = await getKuroMarketMigrationStatus(env);
    const second = await getKuroMarketMigrationStatus(env);
    assert.equal(first.status, "verified");
    assert.equal(second.status, "verified");
    assert.equal(calls, 1);
    clearKuroMarketMigrationStatusCache(env);
    const third = await getKuroMarketMigrationStatus(env);
    assert.equal(third.status, "verified");
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("explicit Turso mode avoids migration-ledger reads on DB access", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    throw new Error("unexpected network request");
  };
  const env = {
    TURSO_DATABASE_URL: "https://example-market.turso.io",
    TURSO_AUTH_TOKEN: "test-token",
    TURSO_PRIVATE_DATA_KEY: "unused-in-this-test",
    KURO_MARKET_DB_MODE: "turso"
  };
  try {
    const db = await getKuroMarketDb(env);
    assert.ok(db);
    assert.equal(db.__kuroMarketDatabaseSource, "turso");
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("migration status is memoized per Worker env and can be invalidated", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response(JSON.stringify({
      results: [{
        type: "ok",
        response: {
          type: "execute",
          result: {
            cols: [{ name: "status" }],
            rows: [[{ type: "text", value: "verified" }]]
          }
        }
      }]
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  const env = {
    TURSO_DATABASE_URL: "https://example-market.turso.io",
    TURSO_AUTH_TOKEN: "test-token"
  };
  try {
    const first = await getKuroMarketMigrationStatus(env);
    const second = await getKuroMarketMigrationStatus(env);
    assert.equal(first.status, "verified");
    assert.equal(second.status, "verified");
    assert.equal(calls, 1);
    clearKuroMarketMigrationStatusCache(env);
    const third = await getKuroMarketMigrationStatus(env);
    assert.equal(third.status, "verified");
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("explicit Turso mode avoids migration-ledger reads on DB access", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    throw new Error("unexpected network request");
  };
  const env = {
    TURSO_DATABASE_URL: "https://example-market.turso.io",
    TURSO_AUTH_TOKEN: "test-token",
    TURSO_PRIVATE_DATA_KEY: "unused-in-this-test",
    KURO_MARKET_DB_MODE: "turso"
  };
  try {
    const db = await getKuroMarketDb(env);
    assert.ok(db);
    assert.equal(db.__kuroMarketDatabaseSource, "turso");
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
