import test from "node:test";
import assert from "node:assert/strict";
import {
  runKuroMarketTursoMigration,
  handleKuroMarketTursoMigrationAdmin
} from "../market-turso-migration.js";

test("Turso migration stays idle when source market databases are not bound", async () => {
  assert.deepEqual(
    await runKuroMarketTursoMigration({}),
    { ok: false, status: "blocked", reason: "public_token_revocation_not_confirmed" }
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
