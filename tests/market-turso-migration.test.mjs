import test from "node:test";
import assert from "node:assert/strict";
import {
  runKuroMarketTursoMigration,
  verifyKuroMarketTursoPrepared,
  activateKuroMarketTurso,
  cleanupKuroMarketD1AfterCutover,
  handleKuroMarketTursoMigrationAdmin
} from "../market-turso-migration.js";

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
