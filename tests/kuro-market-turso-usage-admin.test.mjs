import test from "node:test";
import assert from "node:assert/strict";
import { handleKuroMarketTursoUsageAdmin } from "../kuro-market-turso-usage-admin.js";

const userId = "00000000-0000-4000-8000-000000000001";
const jwtPayload = btoa(JSON.stringify({ sub: userId })).replace(/=/g, "");
const authorization = "Bearer header." + jwtPayload + ".signature";

test("Turso usage endpoint fetches official usage and SQL stats only for an admin", async () => {
  const previousFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    requests.push({ url, headers: init.headers || {} });
    if (url.includes("/functions/v1/admin-console")) {
      return new Response(JSON.stringify({
        isAdmin: true, userId, role: "admin"
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.includes("/usage?")) {
      return new Response(JSON.stringify({
        database: {
          uuid: "database-uuid",
          total: { rows_read: 123456, rows_written: 7890, storage_bytes: 4096, bytes_synced: 256 },
          instances: [{
            uuid: "instance-uuid",
            usage: { rows_read: 123456, rows_written: 7890, storage_bytes: 4096, bytes_synced: 256 }
          }]
        }
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.endsWith("/stats")) {
      return new Response(JSON.stringify({
        top_queries: [{ query: "SELECT * FROM market_shared_state", rows_read: 123, rows_written: 0 }]
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    throw new Error("Unexpected request: " + url);
  };
  try {
    const request = new Request("https://kurolab.cc.cd/api/kuro-market/turso-usage?days=7", {
      headers: { Authorization: authorization }
    });
    const response = await handleKuroMarketTursoUsageAdmin(request, {
      TURSO_PLATFORM_API_TOKEN: "test-platform-token",
      TURSO_ORG_SLUG: "kurogamesmaker",
      TURSO_DATABASE_NAME: "kuromarket-kurogamesmaker"
    });
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.equal(data.ok, true);
    assert.equal(data.totals.rows_read, 123456);
    assert.equal(data.totals.rows_written, 7890);
    assert.equal(data.instances[0].uuid, "instance-uuid");
    assert.equal(data.top_queries[0].rows_read, 123);
    assert.equal(data.period.days, 7);
    assert.equal(requests.length, 3);
    assert.ok(requests[1].url.startsWith("https://api.turso.tech/v1/organizations/kurogamesmaker/databases/kuromarket-kurogamesmaker/usage?"));
    assert.ok(requests[1].url.includes("from="));
    assert.ok(requests[1].url.includes("to="));
    assert.ok(requests[2].url.endsWith("/stats"));
    assert.equal(JSON.stringify(data).includes("test-platform-token"), false);
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test("Turso usage endpoint explains required Platform API configuration without returning secrets", async () => {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    assert.ok(String(input).includes("/functions/v1/admin-console"));
    return new Response(JSON.stringify({
      isAdmin: true, userId, role: "admin"
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const request = new Request("https://kurolab.cc.cd/api/kuro-market/turso-usage", {
      headers: { Authorization: authorization }
    });
    const response = await handleKuroMarketTursoUsageAdmin(request, {});
    const data = await response.json();
    assert.equal(response.status, 503);
    assert.equal(data.error, "turso_platform_api_not_configured");
    assert.deepEqual(data.missing, [
      "TURSO_PLATFORM_API_TOKEN", "TURSO_ORG_SLUG", "TURSO_DATABASE_NAME"
    ]);
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test("non-admin callers cannot read Turso usage", async () => {
  const previousFetch = globalThis.fetch;
  let tursoCalls = 0;
  globalThis.fetch = async input => {
    const url = String(input);
    if (url.includes("/functions/v1/admin-console")) {
      return new Response(JSON.stringify({
        isAdmin: true, userId, role: "support"
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    tursoCalls++;
    throw new Error("Turso API must not be called for non-admin users");
  };
  try {
    const request = new Request("https://kurolab.cc.cd/api/kuro-market/turso-usage", {
      headers: { Authorization: authorization }
    });
    const response = await handleKuroMarketTursoUsageAdmin(request, {
      TURSO_PLATFORM_API_TOKEN: "test-platform-token",
      TURSO_ORG_SLUG: "kurogamesmaker",
      TURSO_DATABASE_NAME: "kuromarket-kurogamesmaker"
    });
    assert.equal(response.status, 403);
    assert.equal(tursoCalls, 0);
  } finally {
    globalThis.fetch = previousFetch;
  }
});
