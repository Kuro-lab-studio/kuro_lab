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
    "portal", "sns", "games", "market", "chat",
    "cloudflare-provider", "supabase-provider", "cloudinary-provider"
  ]);
  for (const id of KURO_STATUS_PUBLIC_COMPONENT_IDS) assert.equal(isKuroStatusComponentPublic(id), true);
  for (const id of [
    "app-db", "admin-db", "store-db", "market-db",
    "unknown-internal-component"
  ]) assert.equal(isKuroStatusComponentPublic(id), false);
});

test("public incident feed maps provider names to user-facing feature names", () => {
  const rows = [
    { id: "service", component_id: "sns" },
    { id: "global", component_id: null },
    { id: "database", component_id: "app-db" },
    { id: "provider", component_id: "supabase-provider", source: "auto", service_name: "Supabase 共通基盤", title: "Supabase 共通基盤 で障害を検知しました", message: "Supabase status check failed" },
    { id: "cloud", component_id: "cloudflare-provider", source: "auto", service_name: "Cloudflare 共通基盤", title: "Cloudflare 共通基盤 で障害を検知しました", message: "failed" },
    { id: "media", component_id: "cloudinary-provider", source: "auto", service_name: "Cloudinary 共通基盤", title: "Cloudinary 共通基盤 で障害を検知しました", message: "failed" },
    { id: "unknown", component_id: "not-in-catalog" }
  ];
  const visible = filterPublicKuroStatusIncidents(rows);
  assert.deepEqual(visible.map(row => row.id), ["service", "global", "provider", "cloud", "media"]);
  assert.equal(visible[2].service_name, "ログイン・アカウント");
  assert.equal(visible[2].component_id, "account");
  assert.match(visible[2].title, /ログイン・アカウントに関する障害/);
  assert.doesNotMatch(JSON.stringify(visible), /Cloudflare|Supabase|Cloudinary/);
});

test("public uptime history maps provider identifiers to user-facing feature IDs", () => {
  const rows = [
    { component_id: "portal", bucket: "2026-12-19T00:00:00Z" },
    { component_id: "market", bucket: "2026-12-19T00:00:00Z" },
    { component_id: "market-db", bucket: "2026-12-19T00:00:00Z" },
    { component_id: "cloudflare-provider", bucket: "2026-12-19T00:00:00Z" },
    { component_id: "supabase-provider", bucket: "2026-12-19T00:00:00Z" },
    { component_id: "cloudinary-provider", bucket: "2026-12-19T00:00:00Z" }
  ];
  assert.deepEqual(filterPublicKuroStatusHistory(rows).map(row => row.component_id), [
    "portal", "market", "site-access", "account", "media"
  ]);
});
