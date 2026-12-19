import test from "node:test";
import assert from "node:assert/strict";
import {
  KURO_STATUS_PUBLIC_COMPONENT_IDS,
  isKuroStatusComponentPublic,
  filterPublicKuroStatusIncidents,
  filterPublicKuroStatusHistory
} from "../status-monitor.js";

test("public status contains only user-facing KUROLAB services", () => {
  assert.deepEqual(KURO_STATUS_PUBLIC_COMPONENT_IDS, [
    "portal", "sns", "games", "market", "chat"
  ]);
  for (const id of KURO_STATUS_PUBLIC_COMPONENT_IDS) assert.equal(isKuroStatusComponentPublic(id), true);
  for (const id of [
    "app-db", "admin-db", "store-db", "market-db",
    "cloudflare-provider", "supabase-provider", "cloudinary-provider",
    "unknown-internal-component"
  ]) assert.equal(isKuroStatusComponentPublic(id), false);
});

test("public incident feed hides infrastructure incidents but keeps service and global incidents", () => {
  const rows = [
    { id: "service", component_id: "sns" },
    { id: "global", component_id: null },
    { id: "database", component_id: "app-db" },
    { id: "provider", component_id: "supabase-provider" },
    { id: "unknown", component_id: "not-in-catalog" }
  ];
  assert.deepEqual(filterPublicKuroStatusIncidents(rows).map(row => row.id), ["service", "global"]);
});

test("public uptime history hides database and provider component identifiers", () => {
  const rows = [
    { component_id: "portal", bucket: "2026-12-19T00:00:00Z" },
    { component_id: "market", bucket: "2026-12-19T00:00:00Z" },
    { component_id: "market-db", bucket: "2026-12-19T00:00:00Z" },
    { component_id: "cloudflare-provider", bucket: "2026-12-19T00:00:00Z" }
  ];
  assert.deepEqual(filterPublicKuroStatusHistory(rows).map(row => row.component_id), ["portal", "market"]);
});
