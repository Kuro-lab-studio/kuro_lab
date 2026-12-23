import test from "node:test";
import assert from "node:assert/strict";
import {
  runKuroMarketTursoMigration,
  verifyKuroMarketTursoPrepared,
  activateKuroMarketTurso,
  cleanupKuroMarketD1AfterCutover,
  handleKuroMarketTursoMigrationAdmin
} from "../market-turso-migration.js";
import {
  MARKET_TURSO_SYSTEM_SCHEMA,
  MARKET_TURSO_SEEDED_ROW_COUNTS
} from "../market-turso-schema.js";

test("Turso migration stays idle when source market databases are not bound", async () => {
  assert.deepEqual(
    await runKuroMarketTursoMigration({}),
    { skipped: true, reason: "source_database_unavailable" }
  );
});

test("migration admin handler rejects unsupported HTTP methods", async () => {
  const response = await handleKuroMarketTursoMigrationAdmin(
    new Request("https://kurolab.cc.cd/api/kuro-market/turso-migration", { method: "DELETE" }),
    {}
  );
  assert.equal(response.status, 405);
});


test("private market migration stays blocked until the exposed Turso token is revoked", async () => {
  const untouchedDb = { prepare() { throw new Error("migration must not touch source D1 before revocation"); } };
  assert.deepEqual(
    await runKuroMarketTursoMigration({
      KURO_BACKEND_DB: untouchedDb,
      KURO_ADMIN_DB: untouchedDb,
      TURSO_PUBLIC_READONLY_TOKEN: "",
      KURO_MARKET_TURSO_PUBLIC_TOKEN_REVOKED: "false"
    }),
    { ok: false, status: "blocked", reason: "public_token_revocation_not_confirmed" }
  );
  assert.deepEqual(
    await runKuroMarketTursoMigration({
      KURO_BACKEND_DB: untouchedDb,
      KURO_ADMIN_DB: untouchedDb,
      TURSO_PUBLIC_READONLY_TOKEN: "still-present"
    }),
    { ok: false, status: "blocked", reason: "legacy_public_token_still_configured" }
  );
});


test("old D1 cleanup cannot run before a backup is explicitly confirmed", async () => {
  const untouchedDb = { prepare() { throw new Error("D1 must not be touched before backup confirmation"); } };
  const result = await cleanupKuroMarketD1AfterCutover({
    KURO_BACKEND_DB: untouchedDb,
    KURO_ADMIN_DB: untouchedDb,
    KURO_MARKET_D1_BACKUP_CONFIRMED: "false",
    KURO_MARKET_D1_CLEANUP_APPROVED: "true"
  });
  assert.equal(result.status, "blocked");
  assert.equal(result.reason, "d1_backup_not_confirmed");
});

test("old D1 cleanup also requires a separate final approval", async () => {
  const untouchedDb = { prepare() { throw new Error("D1 must not be touched before final approval"); } };
  const result = await cleanupKuroMarketD1AfterCutover({
    KURO_BACKEND_DB: untouchedDb,
    KURO_ADMIN_DB: untouchedDb,
    KURO_MARKET_D1_BACKUP_CONFIRMED: "true",
    KURO_MARKET_D1_CLEANUP_APPROVED: "false"
  });
  assert.equal(result.status, "blocked");
  assert.equal(result.reason, "d1_cleanup_not_approved");
});


test("Turso verification cannot be run before the private database connection is configured", async () => {
  const result = await verifyKuroMarketTursoPrepared({});
  assert.equal(result.status, "blocked");
  assert.equal(result.reason, "turso_connection_not_configured");
});

test("Turso production activation requires a completed validation stage", async () => {
  const result = await activateKuroMarketTurso({});
  assert.equal(result.status, "blocked");
  assert.equal(result.reason, "turso_connection_not_configured");
});


test("fresh Turso preparation uses only canonical schema and never reads or copies D1 rows", async () => {
  const originalFetch = globalThis.fetch;
  let d1Touched = false;
  const indexByTable = new Map(MARKET_TURSO_SYSTEM_SCHEMA.map(table => [
    table.name,
    (table.indexes || []).map(sql => String(sql).match(/CREATE INDEX IF NOT EXISTS\s+([A-Za-z0-9_]+)/i)?.[1]).filter(Boolean)
  ]));
  const triggerNames = MARKET_TURSO_SYSTEM_SCHEMA.flatMap(table =>
    (table.triggers || []).map(sql => String(sql).match(/CREATE TRIGGER IF NOT EXISTS\s+([A-Za-z0-9_]+)/i)?.[1]).filter(Boolean)
  );
  let fetchCalls = 0;
  globalThis.fetch = async (_input, init = {}) => {
    fetchCalls++;
    const body = JSON.parse(init.body || "{}");
    const results = (body.requests || []).map(item => {
      if (item.type !== "execute") return {type:"ok"};
      const sql = String(item.stmt?.sql || "").trim();
      let cols = [];
      let rows = [];
      if (/^PRAGMA table_info\("market_turso_migration_progress"\)/i.test(sql)) {
        cols = [{name:"name"}];
        rows = [
          [{type:"text",value:"cleanup_status"}],
          [{type:"text",value:"cleanup_at"}]
        ];
      } else if (/^PRAGMA table_info/i.test(sql)) {
        cols = [{name:"cid"},{name:"name"},{name:"type"}];
        rows = [[
          {type:"integer",value:"0"},
          {type:"text",value:"id"},
          {type:"text",value:"INTEGER"}
        ]];
      } else if (/^SELECT name FROM sqlite_master WHERE type='table'/i.test(sql)) {
        cols = [{name:"name"}];
        rows = [];
      } else if (/^SELECT name FROM sqlite_master WHERE type='index'/i.test(sql)) {
        cols = [{name:"name"}];
        const names = [...indexByTable.values()].flat();
        rows = names.map(name=>[{type:"text",value:name}]);
      } else if (/^SELECT name FROM sqlite_master WHERE type='trigger'/i.test(sql)) {
        cols = [{name:"name"}];
        rows = triggerNames.map(name=>[{type:"text",value:name}]);
      } else if (/^SELECT status,tables_json/i.test(sql)) {
        cols = [{name:"status"},{name:"tables_json"}];
        rows = [];
      } else if (/^SELECT 'market_/i.test(sql)) {
        cols = [{name:"table_name"},{name:"row_count"}];
        const matches = [...sql.matchAll(/SELECT '([^']+)' AS table_name, COUNT\(\*\) AS row_count FROM "?([^" ]+)"?/gi)];
        rows = matches.map(match=>[
          {type:"text",value:match[1]},
          {type:"integer",value:String(MARKET_TURSO_SEEDED_ROW_COUNTS[match[2]]||0)}
        ]);
      }
      return {type:"ok",response:{result:{cols,rows}}};
    });
    return new Response(JSON.stringify({results}), {
      status:200,headers:{"Content-Type":"application/json"}
    });
  };
  const untouchedD1 = {
    prepare() {
      d1Touched = true;
      throw new Error("Prepare must never query source D1");
    },
    batch() {
      d1Touched = true;
      throw new Error("Prepare must never write source D1");
    }
  };
  try {
    const result = await runKuroMarketTursoMigration({
      KURO_BACKEND_DB:untouchedD1,
      KURO_ADMIN_DB:untouchedD1,
      TURSO_DATABASE_URL:"libsql://unit-test.turso.io",
      TURSO_AUTH_TOKEN:"test-token",
      TURSO_PRIVATE_DATA_KEY:"test-private-key",
      KURO_MARKET_TURSO_PUBLIC_TOKEN_REVOKED:"true"
    },{forceReset:true});
    assert.equal(result.ok,true);
    assert.equal(result.status,"prepared");
    assert.equal(result.migratedRows,0);
    assert.equal(result.seededRows,9);
    assert.equal(result.d1Cleanup,"pending");
    assert.equal(d1Touched,false);
    assert.ok(fetchCalls <= 20, `Turso setup should stay within the Worker subrequest budget (used ${fetchCalls} fetches)`);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
