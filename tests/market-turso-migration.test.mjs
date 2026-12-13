import test from "node:test";
import assert from "node:assert/strict";
import {
  runKuroMarketTursoMigration,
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
