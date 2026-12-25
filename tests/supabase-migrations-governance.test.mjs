import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const migrationsDir = path.join(root, "supabase", "migrations");
const migrationNames = fs.readdirSync(migrationsDir)
  .filter(name => name.endsWith(".sql"))
  .sort();

test("Supabase migration filenames have unique ordered numeric versions", () => {
  assert.ok(migrationNames.length > 0, "canonical Supabase migrations must exist");
  const versions = [];
  for (const name of migrationNames) {
    const match = name.match(/^(\d{8}|\d{14})_[a-z0-9_]+\.sql$/);
    assert.ok(match, "migration filename must use an 8- or 14-digit version and snake_case name: " + name);
    versions.push(match[1]);
  }
  assert.equal(new Set(versions).size, versions.length, "migration versions must be unique");
  assert.deepEqual(versions, [...versions].sort(), "migration files must be ordered by numeric version");
});

test("shared Supabase governance documents one canonical migration owner", () => {
  const doc = fs.readFileSync(path.join(root, "docs", "SUPABASE_MIGRATION_GOVERNANCE.md"), "utf8");
  assert.match(doc, /Kuro-lab-studio\/kuro_lab\/supabase\/migrations/);
  assert.match(doc, /shared project/);
  assert.match(doc, /Schema baseline and empty-project replay are \*\*not yet complete\*\*/);
});

test("precise public profile stats RPC no longer grants execution to PUBLIC", () => {
  const migration = fs.readFileSync(
    path.join(migrationsDir, "20261225102602_revoke_public_execute_precise_profile_stats_rpc.sql"),
    "utf8"
  );
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.kuro_get_public_profile_game_stats_precise\(uuid\) FROM PUBLIC/i);
  assert.match(migration, /GRANT EXECUTE[\s\S]*TO anon, authenticated, service_role/i);
});
