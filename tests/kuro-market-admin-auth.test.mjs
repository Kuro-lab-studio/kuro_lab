import test from "node:test";
import assert from "node:assert/strict";
import { verifyKuroMarketAdmin, verifyKuroMarketCompanyAccess } from "../kuro-market-admin-auth.js";

const USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function tokenFor(userId = USER_ID) {
  const encode = value => btoa(JSON.stringify(value)).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  return encode({ alg: "HS256", typ: "JWT" }) + "." + encode({ sub: userId }) + ".test-signature";
}

function request(token = tokenFor(), origin = "https://kurolab.cc.cd") {
  return new Request("https://kurolab.cc.cd/api/kuro-market/turso-migration", {
    method: "POST",
    headers: {
      ...(token ? { Authorization: "Bearer " + token } : {}),
      ...(origin ? { Origin: origin } : {}),
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ action: "initialize" })
  });
}

async function withFetch(run, payload, status = 200) {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    calls.push({ url: String(input), init });
    return new Response(JSON.stringify(payload), {
      status,
      headers: { "Content-Type": "application/json" }
    });
  };
  try {
    return await run(calls);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test("KURO MARKET admin authorization uses the canonical Supabase admin-console", async () => {
  await withFetch(async calls => {
    const result = await verifyKuroMarketAdmin(request());
    assert.equal(result.ok, true);
    assert.equal(result.userId, USER_ID);
    assert.equal(result.role, "owner");
    assert.equal(result.source, "supabase");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://cprvpphlfpmiegjiutjn.supabase.co/functions/v1/admin-console");
    assert.equal(calls[0].init.headers.Authorization, "Bearer " + tokenFor());
    assert.deepEqual(JSON.parse(calls[0].init.body), { action: "check_admin_access" });
  }, { isAdmin: true, userId: USER_ID, role: "owner", source: "supabase" });
});

test("KURO MARKET rejects support and moderator roles from the canonical Supabase table", async () => {
  for (const role of ["support", "moderator"]) {
    await withFetch(async () => {
      const result = await verifyKuroMarketAdmin(request());
      assert.equal(result.ok, false);
      assert.equal(result.status, 403);
    }, { isAdmin: true, userId: USER_ID, role, source: "supabase" });
  }
});

test("KURO MARKET rejects a Supabase identity mismatch", async () => {
  await withFetch(async () => {
    const result = await verifyKuroMarketAdmin(request());
    assert.equal(result.ok, false);
    assert.equal(result.status, 403);
  }, { isAdmin: true, userId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", role: "admin" });
});

test("KURO MARKET rejects missing sessions and untrusted origins before contacting Supabase", async () => {
  await withFetch(async calls => {
    const missing = await verifyKuroMarketAdmin(request(""));
    assert.equal(missing.status, 401);
    const origin = await verifyKuroMarketAdmin(request(tokenFor(), "https://attacker.example"));
    assert.equal(origin.status, 403);
    assert.equal(calls.length, 0);
  }, { isAdmin: true, userId: USER_ID, role: "owner" });
});

test("KURO MARKET maps Supabase authorization failures without trusting D1", async () => {
  await withFetch(async () => {
    const result = await verifyKuroMarketAdmin(request());
    assert.equal(result.ok, false);
    assert.equal(result.status, 403);
  }, { error: "このアカウントには管理者権限がありません。" }, 403);
});


test("KURO MARKET company console accepts all four KUROADMIN roles", async () => {
  for (const role of ["support", "moderator", "admin", "owner"]) {
    await withFetch(async () => {
      const result = await verifyKuroMarketCompanyAccess(request());
      assert.equal(result.ok, true, role + " should access the company console");
      assert.equal(result.role, role);
      assert.equal(result.userId, USER_ID);
    }, { isAdmin: true, userId: USER_ID, role, source: "supabase" });
  }
});

test("KURO MARKET company console still rejects accounts without a recognized admin role", async () => {
  await withFetch(async () => {
    const result = await verifyKuroMarketCompanyAccess(request());
    assert.equal(result.ok, false);
    assert.equal(result.status, 403);
  }, { isAdmin: true, userId: USER_ID, role: "guest", source: "supabase" });
});
