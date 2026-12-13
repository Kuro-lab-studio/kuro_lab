import test from "node:test";
import assert from "node:assert/strict";
import {
  readOwnAccountSuspension,
  readSupabaseProfile,
  updateOwnSupabaseProfile,
  findSupabaseProfileByUsername
} from "../kuro-account-authority.js";

const USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
function tokenFor(userId = USER_ID) {
  const encode = value => btoa(JSON.stringify(value)).replace(/=/g, "").replaceAll("+", "-").replaceAll("/", "_");
  return encode({ alg: "HS256", typ: "JWT" }) + "." +
    encode({ sub: userId, session_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", iat: Math.floor(Date.now() / 1000) }) +
    ".test-signature";
}

async function withFetch(mock, run) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    calls.push({ url: String(input), init });
    return mock(String(input), init);
  };
  try { await run(calls); } finally { globalThis.fetch = original; }
}

test("own suspension lookup sends the verified session to Supabase and only requests an active own row", async () => {
  await withFetch(async (url, init) => {
    assert.match(url, /^https:\/\/cprvpphlfpmiegjiutjn\.supabase\.co\/rest\/v1\/account_suspensions\?/);
    const parsed = new URL(url);
    assert.equal(parsed.searchParams.get("user_id"), "eq." + USER_ID);
    assert.equal(parsed.searchParams.get("revoked_at"), "is.null");
    assert.equal(parsed.searchParams.get("select").includes("reason"), true);
    assert.equal(new Headers(init.headers).get("Authorization"), "Bearer " + tokenFor());
    return new Response(JSON.stringify([{ id: "active" }]), { status: 200 });
  }, async calls => {
    const suspension = await readOwnAccountSuspension(tokenFor(), USER_ID);
    assert.equal(suspension.id, "active");
    assert.equal(calls.length, 1);
  });
});

test("own suspension lookup fails closed when the Supabase table is unavailable", async () => {
  await withFetch(async () => new Response("{}", { status: 500 }), async () => {
    await assert.rejects(
      readOwnAccountSuspension(tokenFor(), USER_ID),
      error => error.status === 503 && error.code === "SUSPENSION_CHECK_UNAVAILABLE"
    );
  });
});

test("own suspension lookup rejects a token subject mismatch before making a request", async () => {
  await withFetch(async () => { throw new Error("fetch must not be called"); }, async calls => {
    await assert.rejects(
      readOwnAccountSuspension(tokenFor(OTHER_ID), USER_ID),
      error => error.status === 401 && error.code === "AUTH_INVALID"
    );
    assert.equal(calls.length, 0);
  });
});

test("profile reads and username lookup use the canonical profiles table", async () => {
  await withFetch(async (url) => {
    assert.match(url, /\/rest\/v1\/profiles\?/);
    return new Response(JSON.stringify([{ id: USER_ID, username: "kuro_user" }]), { status: 200 });
  }, async () => {
    assert.equal((await readSupabaseProfile(tokenFor(), USER_ID)).username, "kuro_user");
    assert.equal((await findSupabaseProfileByUsername(tokenFor(), "kuro_user")).id, USER_ID);
  });
});

test("profile update is scoped to the authenticated user and uses PostgREST representation", async () => {
  await withFetch(async (url, init) => {
    assert.match(url, /\/rest\/v1\/profiles\?/);
    assert.equal(new URL(url).searchParams.get("id"), "eq." + USER_ID);
    assert.equal(init.method, "PATCH");
    assert.equal(new Headers(init.headers).get("Prefer"), "return=representation");
    const payload = JSON.parse(init.body);
    assert.equal(payload.username, "kuro_user");
    assert.equal(payload.display_name, "kuro_user");
    assert.ok(Number.isFinite(Date.parse(payload.updated_at)));
    return new Response(JSON.stringify([{ id: USER_ID, username: "kuro_user", display_name: "kuro_user" }]), { status: 200 });
  }, async () => {
    const updated = await updateOwnSupabaseProfile(tokenFor(), USER_ID, { username: "kuro_user", display_name: "kuro_user" });
    assert.equal(updated.id, USER_ID);
  });
});
