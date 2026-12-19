import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { verifyKuroStatusAdmin } from "../status-monitor.js";

test("status administration verifies the existing KUROADMIN bearer session", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify({
      isAdmin: true,
      userId: "123e4567-e89b-42d3-a456-426614174000",
      role: "moderator"
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const request = new Request("https://kurolab.cc.cd/api/status/admin/audit", {
      headers: {
        Authorization: "Bearer existing-supabase-access-token",
        "CF-Connecting-IP": "203.0.113.8",
        "User-Agent": "KUROADMIN test"
      }
    });
    const admin = await verifyKuroStatusAdmin(request);
    assert.deepEqual(admin, {
      userId: "123e4567-e89b-42d3-a456-426614174000",
      role: "moderator"
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://api.kurogame.cc.cd/api/kuro-d1/admin-check");
    assert.equal(calls[0].init.headers.get("Authorization"), "Bearer existing-supabase-access-token");
    assert.equal(calls[0].init.headers.get("CF-Connecting-IP"), "203.0.113.8");

    const noToken = await verifyKuroStatusAdmin(new Request("https://kurolab.cc.cd/api/status/admin/audit"));
    assert.equal(noToken, null);
    assert.equal(calls.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("status administration rejects users without an allowed KUROADMIN role", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    isAdmin: true,
    userId: "123e4567-e89b-42d3-a456-426614174000",
    role: "member"
  }), { status: 200, headers: { "Content-Type": "application/json" } });
  try {
    const result = await verifyKuroStatusAdmin(new Request("https://kurolab.cc.cd/api/status/admin/audit", {
      headers: { Authorization: "Bearer ordinary-user-token" }
    }));
    assert.equal(result, null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("legacy status token authentication has been removed", async () => {
  const source = await readFile(new URL("../status-monitor.js", import.meta.url), "utf8");
  assert.doesNotMatch(source, /KURO_STATUS_ADMIN_TOKEN/);
});
