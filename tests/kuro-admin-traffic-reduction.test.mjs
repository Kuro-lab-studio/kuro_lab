import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = (path) => readFile(new URL("../" + path, import.meta.url), "utf8");

test("KURO Admin identity login input remains editable", async () => {
  const html = await read("admin/index.html");
  const match = html.match(/<input id="email" name="admin-login-identity"[^>]*>/);
  assert.ok(match, "admin identity input exists");
  assert.match(match[0], /type="text"/);
  assert.doesNotMatch(match[0], /\\breadonly\\b|\\bdisabled\\b/);
});

test("KURO SNS Admin initially reads bounded pages and loads further rows only on demand", async () => {
  const html = await read("admin/index.html");
  assert.ok(html.includes('.range(0,49)'));
  assert.ok(html.includes('id="snsLoadMore"'));
  assert.ok(html.includes('addEventListener("click",loadMoreSns)'));
  assert.ok(html.includes("async function loadMoreSns()"));
  assert.ok(!html.includes("fetchAllAdminRows"));
});

test("KURO SNS analytics uses server aggregates instead of transferring raw event histories", async () => {
  const worker = await read("kuro-sns-posts-d1.js");
  const html = await read("admin/index.html");
  assert.ok(worker.includes("LIMIT ? OFFSET ?"));
  assert.ok(worker.includes("postsByDay"));
  assert.ok(worker.includes("top_hashtags"));
  assert.ok(!worker.includes("LIMIT 50000"));
  assert.ok(html.includes("activity.daily"));
  assert.ok(!html.includes("fetchAllAdminRows"));
});

test("KURO SNS Admin refreshes only rows newer than its last sync cursor", async () => {
  const worker = await read("kuro-sns-posts-d1.js");
  const html = await read("admin/index.html");
  assert.ok(worker.includes('const parseSince = key =>'));
  assert.ok(worker.includes('parseSince("posts_since")'));
  assert.ok(worker.includes('parseSince("replies_since")'));
  assert.ok(worker.includes('WHERE created_at>=? ORDER BY created_at DESC,id DESC LIMIT ?'));
  assert.ok(html.includes("async function refreshSnsIncremental()"));
  assert.ok(html.includes("posts_since:overlapSince"));
  assert.ok(html.includes(".gte(\"created_at\",overlapSince)"));
  assert.ok(html.includes("else refreshSnsIncremental()"));
});

test("KURO Admin pauses hidden-page polling and uses five-minute dashboard refresh", async () => {
  const html = await read("admin/index.html");
  assert.ok(html.includes("document.addEventListener(\"visibilitychange\""));
  assert.ok(html.includes('refreshTimer=setInterval(()=>{'));
  assert.ok(html.includes("},300000);"));
  assert.ok(html.includes("opsReadInFlight"));
  assert.ok(html.includes("opsCosmeticsCache"));
});

test("KURO Admin server coalesces and caches authenticated read-only metrics", async () => {
  const edge = await read("supabase/functions/admin-console/index.ts");
  assert.ok(edge.includes("async function withAdminReadCache"));
  assert.ok(edge.includes('withAdminReadCache("admin:overview:v1", 300000'));
  assert.ok(edge.includes('withAdminReadCache("admin:usage-analytics:v1", 300000'));
  assert.ok(edge.includes('withAdminReadCache("admin:realtime:v1", 60000'));
});

test("KURO Admin realtime monitor receives SQL aggregates instead of thousands of raw events", async () => {
  const securityWorker = await read("kuro-security-d1.js");
  const edge = await read("supabase/functions/admin-console/index.ts");
  assert.ok(securityWorker.includes('action === "usage-realtime-summary"'));
  assert.ok(securityWorker.includes("COUNT(DISTINCT CASE WHEN created_at >= ? THEN user_id END)"));
  assert.ok(securityWorker.includes("recent_events: recentRows?.results || []"));
  assert.ok(edge.includes('action: "usage-realtime-summary"'));
  assert.ok(!edge.includes('action: "usage-events", since: since15, limit: 5000'));
});
