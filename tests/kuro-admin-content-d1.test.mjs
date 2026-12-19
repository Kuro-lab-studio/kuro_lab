import test from "node:test";
import assert from "node:assert/strict";
import { handleKuroD1AdminContent } from "../kuro-admin-content-d1.js";

const USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const BANNER_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ORIGIN = "https://admin.kurolab.cc.cd";

function tokenFor(userId = USER_ID) {
  const encode = value => btoa(JSON.stringify(value)).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  return encode({ alg: "HS256", typ: "JWT" }) + "." + encode({
    sub: userId,
    session_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    iat: Math.floor(Date.now() / 1000),
    auth_time: Math.floor(Date.now() / 1000)
  }) + ".test-signature";
}

function fakeDb({ first = null, all = null, run = null } = {}) {
  const calls = [];
  function statement(sql, values = []) {
    const call = { sql, values };
    return {
      async first() {
        calls.push({ ...call, method: "first" });
        return first ? await first(sql, values, calls) : null;
      },
      async all() {
        calls.push({ ...call, method: "all" });
        return all ? await all(sql, values, calls) : { results: [] };
      },
      async run() {
        calls.push({ ...call, method: "run" });
        return run ? await run(sql, values, calls) : { meta: { changes: 1 } };
      }
    };
  }
  return {
    calls,
    prepare(sql) {
      return {
        bind(...values) { return statement(sql, values); },
        first() { return statement(sql).first(); },
        all() { return statement(sql).all(); },
        run() { return statement(sql).run(); }
      };
    }
  };
}

async function withAuthFetch(run, { role = "admin", roleStatus = 200 } = {}) {
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input?.url || input);
    if (url.includes("/auth/v1/user")) {
      return new Response(JSON.stringify({ id: USER_ID, is_anonymous: false }), {
        status: 200, headers: { "Content-Type": "application/json" }
      });
    }
    if (url.includes("/functions/v1/admin-console")) {
      const body = JSON.parse(String(init.body || "{}"));
      assert.equal(body.action, "check_admin_content_access");
      return new Response(JSON.stringify({
        isAdmin: roleStatus === 200,
        userId: USER_ID,
        role,
        error: roleStatus === 403 ? "権限がありません" : undefined
      }), { status: roleStatus, headers: { "Content-Type": "application/json" } });
    }
    throw new Error("Unexpected fetch in test: " + url);
  };
  try {
    return await run();
  } finally {
    globalThis.fetch = original;
  }
}

function makeRequest(action, body = {}, origin = ORIGIN) {
  return new Request("https://kurolab.cc.cd/api/kuro-d1/admin-content", {
    method: "POST",
    headers: {
      "Authorization": "Bearer " + tokenFor(),
      "Origin": origin,
      "Content-Type": "application/json",
      "User-Agent": "Mozilla/5.0 KURO Admin test",
      "CF-Connecting-IP": "203.0.113.10"
    },
    body: JSON.stringify({ action, ...body })
  });
}

const envWith = (adminDb, backendDb) => ({
  KURO_ADMIN_DB: adminDb,
  KURO_BACKEND_DB: backendDb,
  IP_BAN_EDGE_KEY: "test-secret-key-for-admin-content-at-least-32-chars"
});

test("D1 admin content rejects unknown origins before reading data", async () => {
  const adminDb = fakeDb();
  const backendDb = fakeDb();
  const response = await handleKuroD1AdminContent(makeRequest("list_game_banners", {}, "https://evil.example"), envWith(adminDb, backendDb));
  assert.equal(response.status, 403);
  assert.equal(backendDb.calls.length, 0);
});

test("D1 admin content requires POST", async () => {
  const response = await handleKuroD1AdminContent(new Request("https://kurolab.cc.cd/api/kuro-d1/admin-content", {
    method: "GET", headers: { Origin: ORIGIN }
  }), envWith(fakeDb(), fakeDb()));
  assert.equal(response.status, 405);
});

test("D1 admin content lists home banners from Backend D1", async () => {
  await withAuthFetch(async () => {
    const adminDb = fakeDb({
      first: async sql => /FROM admin_users/.test(sql) ? { user_id: USER_ID, role: "admin" } : null
    });
    const bannerRows = [{ id: BANNER_ID, name: "Launch", message: "Welcome", enabled: 1, sort_order: 10 }];
    const backendDb = fakeDb({ all: async sql => /FROM kurogames_home_banners/.test(sql) ? { results: bannerRows } : { results: [] } });
    const response = await handleKuroD1AdminContent(makeRequest("list_game_banners"), envWith(adminDb, backendDb));
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.source, "cloudflare-d1");
    assert.equal(result.banners[0].id, BANNER_ID);
    assert.ok(backendDb.calls.some(call => /FROM kurogames_home_banners/.test(call.sql)));
  });
});

test("D1 admin content saves a banner to Backend D1 and records an Admin D1 audit", async () => {
  await withAuthFetch(async () => {
    const adminDb = fakeDb({
      first: async sql => /FROM admin_users/.test(sql) ? { user_id: USER_ID, role: "admin" } : null
    });
    const backendDb = fakeDb({
      first: async sql => {
        if (/SELECT id,text_color,background_color,font_size,speed,icon,starts_at,ends_at FROM kurogames_home_banners/.test(sql)) {
          return {
            id: BANNER_ID, text_color: "#ffffff", background_color: "#2563eb",
            font_size: 14, speed: "normal", icon: "✦",
            starts_at: "2026-11-30T00:00:00.000Z", ends_at: null
          };
        }
        if (/SELECT id,name,message,enabled,sort_order FROM kurogames_home_banners/.test(sql)) {
          return { id: BANNER_ID, name: "Updated", message: "Hello", enabled: 1, sort_order: 10 };
        }
        return null;
      }
    });
    const response = await handleKuroD1AdminContent(makeRequest("save_game_banner", {
      id: BANNER_ID, name: "Updated", message: "Hello", href: "/games/",
      enabled: true, sort_order: 10, text_color: "#ffffff", background_color: "#2563eb",
      font_size: 14, speed: "normal", icon: "✦", is_bold: true,
      starts_at: "2026-11-30T00:00:00.000Z", ends_at: null
    }), envWith(adminDb, backendDb));
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.banner.id, BANNER_ID);
    assert.equal(result.source, "cloudflare-d1");
    assert.ok(backendDb.calls.some(call => /UPDATE kurogames_home_banners/.test(call.sql)));
    assert.ok(adminDb.calls.some(call => /INSERT INTO admin_audit_logs/.test(call.sql)));
    assert.ok(adminDb.calls.some(call => /INSERT INTO kuro_security_events/.test(call.sql)));
  });
});

test("D1 admin content validates banners before writing", async () => {
  await withAuthFetch(async () => {
    const adminDb = fakeDb({
      first: async sql => /FROM admin_users/.test(sql) ? { user_id: USER_ID, role: "admin" } : null
    });
    const backendDb = fakeDb();
    const response = await handleKuroD1AdminContent(makeRequest("save_game_banner", {
      name: "", message: "missing name", speed: "normal"
    }), envWith(adminDb, backendDb));
    const result = await response.json();
    assert.equal(response.status, 400);
    assert.match(result.error, /バナー名/);
    assert.equal(backendDb.calls.length, 0);
  });
});

test("D1 admin content deletes a banner from Backend D1 and writes audit", async () => {
  await withAuthFetch(async () => {
    const adminDb = fakeDb({
      first: async sql => /FROM admin_users/.test(sql) ? { user_id: USER_ID, role: "admin" } : null
    });
    const backendDb = fakeDb({
      first: async sql => /SELECT id,name FROM kurogames_home_banners/.test(sql) ? { id: BANNER_ID, name: "Old" } : null
    });
    const response = await handleKuroD1AdminContent(makeRequest("delete_game_banner", { id: BANNER_ID }), envWith(adminDb, backendDb));
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.ok, true);
    assert.ok(backendDb.calls.some(call => /DELETE FROM kurogames_home_banners/.test(call.sql)));
    assert.ok(adminDb.calls.some(call => /INSERT INTO admin_audit_logs/.test(call.sql)));
  });
});


test("D1 banner edits preserve background color, icon, and schedule when the legacy form omits them", async () => {
  await withAuthFetch(async () => {
    const adminDb = fakeDb({
      first: async sql => /FROM admin_users/.test(sql) ? { user_id: USER_ID, role: "admin" } : null
    });
    const backendDb = fakeDb({
      first: async sql => {
        if (/SELECT id,text_color,background_color,font_size,speed,icon,starts_at,ends_at FROM kurogames_home_banners/.test(sql)) {
          return {
            id: BANNER_ID,
            text_color: "#fefefe",
            background_color: "#102030",
            font_size: 18,
            speed: "fast",
            icon: "◆",
            starts_at: "2026-11-30T01:00:00.000Z",
            ends_at: "2026-12-02T01:00:00.000Z"
          };
        }
        if (/SELECT id,name,message,enabled,sort_order FROM kurogames_home_banners/.test(sql)) {
          return { id: BANNER_ID, name: "Updated", message: "Changed", enabled: 1, sort_order: 20 };
        }
        return null;
      }
    });
    const response = await handleKuroD1AdminContent(makeRequest("save_game_banner", {
      id: BANNER_ID,
      name: "Updated",
      message: "Changed",
      href: "/games/",
      enabled: true,
      sort_order: 20,
      text_color: "#fefefe",
      font_size: 18,
      speed: "fast",
      is_bold: true
    }), envWith(adminDb, backendDb));
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.banner.id, BANNER_ID);
    const update = backendDb.calls.find(call => /UPDATE kurogames_home_banners/.test(call.sql));
    assert.ok(update);
    assert.equal(update.values[6], "#102030");
    assert.equal(update.values[9], "◆");
    assert.equal(update.values[11], "2026-11-30T01:00:00.000Z");
    assert.equal(update.values[12], "2026-12-02T01:00:00.000Z");
  });
});

test("D1 admin content lists portal announcements from Backend D1", async () => {
  await withAuthFetch(async () => {
    const adminDb = fakeDb({
      first: async sql => /FROM admin_users/.test(sql) ? { user_id: USER_ID, role: "admin" } : null
    });
    const rows = [{
      id: BANNER_ID, title: "Service notice", body: "Maintenance complete",
      href: "/status/", published: 1, created_at: "2026-12-05T00:00:00.000Z",
      starts_at: "2026-12-05T00:00:00.000Z", ends_at: null
    }];
    const backendDb = fakeDb({
      all: async sql => /FROM portal_announcements/.test(sql) ? { results: rows } : { results: [] }
    });
    const response = await handleKuroD1AdminContent(makeRequest("list_announcements"), envWith(adminDb, backendDb));
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.source, "cloudflare-d1");
    assert.equal(result.announcements[0].published, true);
    assert.ok(backendDb.calls.some(call => /FROM portal_announcements/.test(call.sql)));
  });
});

test("D1 admin content creates a portal announcement and records an Admin audit", async () => {
  await withAuthFetch(async () => {
    const adminDb = fakeDb({
      first: async sql => /FROM admin_users/.test(sql) ? { user_id: USER_ID, role: "admin" } : null
    });
    const backendDb = fakeDb({
      first: async sql => /FROM portal_announcements WHERE id=\?/.test(sql) ? {
        id: BANNER_ID, title: "Service notice", body: "Maintenance complete",
        href: "/status/", published: 1, created_at: "2026-12-05T00:00:00.000Z",
        starts_at: "2026-12-05T00:00:00.000Z", ends_at: null
      } : null
    });
    const response = await handleKuroD1AdminContent(makeRequest("save_announcement", {
      title: "Service notice",
      content: "Maintenance complete",
      href: "/status/",
      published: true,
      starts_at: "2026-12-05T00:00:00.000Z",
      ends_at: null
    }), envWith(adminDb, backendDb));
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.announcement.id, BANNER_ID);
    assert.equal(result.announcement.published, true);
    assert.ok(backendDb.calls.some(call => /INSERT INTO portal_announcements/.test(call.sql)));
    assert.ok(adminDb.calls.some(call => /INSERT INTO admin_audit_logs/.test(call.sql)));
  });
});

test("D1 admin content unpublishes a portal announcement and records an Admin audit", async () => {
  await withAuthFetch(async () => {
    const adminDb = fakeDb({
      first: async sql => /FROM admin_users/.test(sql) ? { user_id: USER_ID, role: "admin" } : null
    });
    const backendDb = fakeDb({
      first: async sql => /SELECT id,title FROM portal_announcements/.test(sql)
        ? { id: BANNER_ID, title: "Service notice" }
        : null
    });
    const response = await handleKuroD1AdminContent(makeRequest("unpublish_announcement", { id: BANNER_ID }), envWith(adminDb, backendDb));
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.ok, true);
    assert.ok(backendDb.calls.some(call => /UPDATE portal_announcements SET published=0/.test(call.sql)));
    assert.ok(adminDb.calls.some(call => /INSERT INTO admin_audit_logs/.test(call.sql)));
  });
});


test("D1 admin content checks the live Supabase role and rejects Moderator", async () => {
  await withAuthFetch(async () => {
    const backendDb = fakeDb();
    const response = await handleKuroD1AdminContent(makeRequest("list_game_banners"), envWith(fakeDb(), backendDb));
    const result = await response.json();
    assert.equal(response.status, 403);
    assert.match(result.error, /権限/);
    assert.equal(backendDb.calls.length, 0);
  }, { role: "moderator", roleStatus: 403 });
});
