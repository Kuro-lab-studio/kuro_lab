import { parseKuroIpNetwork, isKuroIpInNetwork, findKuroIpBan } from "../kuro-ip-utils.js";
import test from "node:test";
import assert from "node:assert/strict";
import { handleKuroD1AdminActivity, handleKuroD1AdminCheck, handleKuroD1SecurityGate } from "../kuro-security-d1.js";

const USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SESSION_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const ORIGIN = "https://kurolab.cc.cd";

function tokenFor(userId = USER_ID) {
  const encode = value => btoa(JSON.stringify(value)).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  return encode({ alg: "HS256", typ: "JWT" }) + "." + encode({
    sub: userId,
    session_id: SESSION_ID,
    iat: Math.floor(Date.now() / 1000),
    auth_time: Math.floor(Date.now() / 1000)
  }) + ".test-signature";
}

function fakeDb({ admin = true, adminRole = "admin", activityRows = [], errorRows = [], auditRows = [], first = null, queryAll = null, writes = [] } = {}) {
  return {
    prepare(sql) {
      const makeStatement = values => ({
        first: async () => {
          const custom = first ? await first(sql, values) : null;
          if (custom === false) return null;
          if (custom !== null && custom !== undefined) return custom;
          return /FROM admin_users/i.test(sql)
            ? (admin ? { user_id: USER_ID, role: adminRole } : null)
            : null;
        },
        all: async () => {
          if (typeof queryAll === "function") {
            const result = await queryAll(sql, values);
            if (result && Array.isArray(result.results)) return result;
            return { results: Array.isArray(result) ? result : [] };
          }
          if (/FROM user_last_activity/i.test(sql)) return { results: activityRows };
          if (/FROM usage_events/i.test(sql)) return { results: errorRows };
          if (/FROM admin_audit_logs/i.test(sql)) return { results: auditRows };
          if (/FROM kuro_security_events/i.test(sql)) return { results: [] };
          return { results: [] };
        },
        run: async () => {
          writes.push({ sql, values });
          return { meta: { changes: 1 } };
        }
      });
      return {
        ...makeStatement([]),
        bind(...values) {
          return makeStatement(values);
        }
      };
    },
    async batch(statements) {
      return Promise.all(statements.map(statement => statement.run()));
    }
  };
}

async function withAuthFetch(run) {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (input) => {
    requests.push(String(input));
    if (String(input).endsWith("/auth/v1/user")) {
      return new Response(JSON.stringify({ id: USER_ID, is_anonymous: false }), { status: 200 });
    }
    if (String(input).includes("/rest/v1/account_suspensions?")) {
      return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (String(input).includes("/rest/v1/profiles?")) {
      return new Response(JSON.stringify([{ id: OTHER_ID, username: "target-user", display_name: "Target User" }]), {
        status: 200, headers: { "Content-Type": "application/json" }
      });
    }
    throw new Error("Unexpected fetch target: " + String(input));
  };
  try {
    return await run(requests);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

function request(path, action, body = {}, origin = ORIGIN) {
  return new Request("https://kurolab.cc.cd" + path, {
    method: "POST",
    headers: {
      "Authorization": "Bearer " + tokenFor(),
      "Origin": origin,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ action, ...body })
  });
}

test("D1 admin activity accepts KURO Games origins and rejects unrelated origins", async () => {
  await withAuthFetch(async () => {
    for (const origin of ["https://kurogame.cc.cd", "https://www.kurogame.cc.cd"]) {
      const response = await handleKuroD1AdminActivity(
        request("/api/kuro-d1/admin-activity", "suspension-check", {}, origin),
        { KURO_ADMIN_DB: fakeDb() }
      );
      const result = await response.json();
      assert.equal(response.status, 200);
      assert.equal(result.suspended, false);
      assert.equal(result.source, "supabase");
      assert.equal(response.headers.get("Access-Control-Allow-Origin"), origin);
    }
    const denied = await handleKuroD1AdminActivity(
      request("/api/kuro-d1/admin-activity", "suspension-check", {}, "https://attacker.example"),
      { KURO_ADMIN_DB: fakeDb() }
    );
    assert.equal(denied.status, 403);
    assert.equal(denied.headers.get("Access-Control-Allow-Origin"), null);
  });
});

test("D1 admin activity endpoint returns only requested user activity", async () => {
  await withAuthFetch(async () => {
    const activityRows = [{ user_id: USER_ID, last_activity_at: "2026-11-29T07:00:00.000Z", last_page_key: "games", activity_source: "games" }];
    let captured = null;
    const db = fakeDb({ activityRows });
    const originalPrepare = db.prepare.bind(db);
    db.prepare = sql => {
      const statement = originalPrepare(sql);
      return {
        bind(...values) {
          captured = { sql, values };
          return statement.bind(...values);
        }
      };
    };
    const response = await handleKuroD1AdminActivity(request("/api/kuro-d1/admin-activity", "users", {
      userIds: [USER_ID, OTHER_ID, USER_ID]
    }), { KURO_ADMIN_DB: db });
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.source, "cloudflare-d1");
    assert.deepEqual(result.activities, activityRows);
    assert.match(captured.sql, /FROM user_last_activity/);
    assert.deepEqual(captured.values, [USER_ID, OTHER_ID]);
  });
});

test("D1 admin activity endpoint rejects non-admin callers", async () => {
  await withAuthFetch(async () => {
    const response = await handleKuroD1AdminActivity(request("/api/kuro-d1/admin-activity", "users", {
      userIds: [USER_ID]
    }), { KURO_ADMIN_DB: fakeDb({ admin: false }) });
    assert.equal(response.status, 403);
  });
});

test("D1 admin activity endpoint validates user IDs and does not run arbitrary actions", async () => {
  await withAuthFetch(async () => {
    const invalid = await handleKuroD1AdminActivity(request("/api/kuro-d1/admin-activity", "users", {
      userIds: ["not-a-uuid"]
    }), { KURO_ADMIN_DB: fakeDb() });
    assert.equal(invalid.status, 400);

    const unsupported = await handleKuroD1AdminActivity(request("/api/kuro-d1/admin-activity", "delete-everything"), {
      KURO_ADMIN_DB: fakeDb()
    });
    assert.equal(unsupported.status, 400);
  });
});

test("D1 admin activity endpoint reads individual error logs from usage_events", async () => {
  await withAuthFetch(async () => {
    const errorRows = [{ created_at: "2026-11-29T07:00:00.000Z", event_name: "api_error", page_key: "games", widget_key: null, service_key: "portal", status_code: 502, error_code: "UPSTREAM" }];
    let captured = null;
    const db = fakeDb({ errorRows });
    const originalPrepare = db.prepare.bind(db);
    db.prepare = sql => {
      const statement = originalPrepare(sql);
      return {
        bind(...values) {
          captured = { sql, values };
          return statement.bind(...values);
        }
      };
    };
    const response = await handleKuroD1AdminActivity(request("/api/kuro-d1/admin-activity", "user-errors", {
      userId: USER_ID
    }), { KURO_ADMIN_DB: db });
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.source, "cloudflare-d1");
    assert.deepEqual(result.logs, errorRows);
    assert.match(captured.sql, /FROM usage_events/);
    assert.match(captured.sql, /event_name IN/);
    assert.equal(captured.values[0], USER_ID);
  });
});

test("D1 admin-check and security gate both authorize through mirrored admin_users", async () => {
  await withAuthFetch(async () => {
    const db = fakeDb();
    const check = await handleKuroD1AdminCheck(new Request("https://kurolab.cc.cd/api/kuro-d1/admin-check", {
      method: "GET",
      headers: { "Authorization": "Bearer " + tokenFor(), "Origin": ORIGIN }
    }), { KURO_ADMIN_DB: db });
    const checkData = await check.json();
    assert.equal(check.status, 200);
    assert.equal(checkData.isAdmin, true);

    const gate = await handleKuroD1SecurityGate(request("/api/kuro-d1/security-gate", "check", { tool: "admin" }), {
      KURO_ADMIN_DB: db,
      IP_BAN_EDGE_KEY: "test-secret-with-at-least-thirty-two-characters"
    });
    const gateData = await gate.json();
    assert.equal(gate.status, 200);
    assert.equal(gateData.allowed, true);
  });
});

test("D1 admin-check rejects accounts missing from the allowlist or holding an invalid role", async () => {
  await withAuthFetch(async () => {
    const authRequest = () => new Request("https://kurolab.cc.cd/api/kuro-d1/admin-check", {
      method: "GET",
      headers: { "Authorization": "Bearer " + tokenFor(), "Origin": ORIGIN }
    });
    const missing = await handleKuroD1AdminCheck(authRequest(), { KURO_ADMIN_DB: fakeDb({ admin: false }) });
    assert.equal(missing.status, 403);
    assert.equal((await missing.json()).isAdmin, false);

    const invalidRole = await handleKuroD1AdminCheck(authRequest(), { KURO_ADMIN_DB: fakeDb({ admin: true, adminRole: "user" }) });
    assert.equal(invalidRole.status, 403);
    assert.equal((await invalidRole.json()).isAdmin, false);
  });
});


test("D1 admin audit writer records the verified actor and bounded metadata", async () => {
  await withAuthFetch(async () => {
    const writes = [];
    const response = await handleKuroD1AdminActivity(request("/api/kuro-d1/admin-activity", "audit", {
      auditAction: "account.test_change",
      actorUserId: OTHER_ID,
      targetUserId: OTHER_ID,
      metadata: { source: "test", values: [1, 2, 3] }
    }), { KURO_ADMIN_DB: fakeDb({ writes }) });
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.ok, true);
    assert.equal(result.source, "cloudflare-d1");
    assert.equal(writes.length, 1);
    assert.match(writes[0].sql, /INSERT INTO admin_audit_logs/);
    assert.equal(writes[0].values[1], USER_ID);
    assert.equal(writes[0].values[2], "account.test_change");
    assert.equal(writes[0].values[3], OTHER_ID);
    assert.deepEqual(JSON.parse(writes[0].values[4]), { source: "test", values: [1, 2, 3] });
  });
});

test("D1 admin audit writer rejects invalid targets and oversized metadata", async () => {
  await withAuthFetch(async () => {
    const invalidTarget = await handleKuroD1AdminActivity(request("/api/kuro-d1/admin-activity", "audit", {
      auditAction: "account.test_change",
      targetUserId: "not-a-uuid",
      metadata: {}
    }), { KURO_ADMIN_DB: fakeDb() });
    assert.equal(invalidTarget.status, 400);

    const oversized = await handleKuroD1AdminActivity(request("/api/kuro-d1/admin-activity", "audit", {
      auditAction: "account.test_change",
      metadata: { value: "x".repeat(13000) }
    }), { KURO_ADMIN_DB: fakeDb() });
    assert.equal(oversized.status, 413);
  });
});

test("D1 admin audit list parses JSON metadata and keeps newest-first query bounded", async () => {
  await withAuthFetch(async () => {
    const auditRows = [{
      id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      actor_user_id: USER_ID,
      action: "account.test_change",
      target_user_id: OTHER_ID,
      metadata: '{"source":"test"}',
      created_at: "2026-11-29T07:00:00.000Z"
    }];
    let captured = null;
    const db = fakeDb({ auditRows });
    const originalPrepare = db.prepare.bind(db);
    db.prepare = sql => {
      const statement = originalPrepare(sql);
      return {
        bind(...values) {
          captured = { sql, values };
          return statement.bind(...values);
        }
      };
    };
    const response = await handleKuroD1AdminActivity(request("/api/kuro-d1/admin-activity", "audit-list", {
      limit: 900
    }), { KURO_ADMIN_DB: db });
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.source, "cloudflare-d1");
    assert.deepEqual(result.logs[0].metadata, { source: "test" });
    assert.match(captured.sql, /FROM admin_audit_logs/);
    assert.match(captured.sql, /ORDER BY created_at DESC/);
    assert.equal(captured.values[0], 300);
  });
});


test("D1 feature flag list, save, and delete are bounded and normalize booleans", async () => {
  await withAuthFetch(async () => {
    const writes = [];
    const db = fakeDb({
      writes,
      first: async sql => /SELECT key,label,description,enabled,rollout_percentage,allowed_user_ids/.test(sql)
        ? { key:"sample_flag", label:"Sample flag", description:"A test flag", enabled:1, rollout_percentage:25,
            allowed_user_ids:JSON.stringify([USER_ID]), created_at:"2026-11-29T00:00:00.000Z",
            updated_at:"2026-11-29T00:01:00.000Z", updated_by:USER_ID }
        : null
    });
    const saved = await handleKuroD1AdminActivity(request("/api/kuro-d1/admin-activity", "feature-flag-save", {
      key: "sample_flag",
      label: "Sample flag",
      description: "A test flag",
      enabled: true,
      rollout_percentage: 25,
      allowed_user_ids: [USER_ID, "not-a-uuid"]
    }), { KURO_ADMIN_DB: db });
    const savedData = await saved.json();
    assert.equal(saved.status, 200);
    assert.equal(savedData.flag.enabled, true);
    assert.equal(savedData.flag.rollout_percentage, 25);
    assert.deepEqual(savedData.flag.allowed_user_ids, [USER_ID]);
    assert.match(writes[0].sql, /INSERT INTO feature_flags/);
    assert.equal(writes[0].values[0], "sample_flag");
    assert.equal(writes[0].values[3], 1);
    assert.equal(writes[0].values[4], 25);

    const listedDb = fakeDb({queryAll: async sql => /FROM feature_flags/i.test(sql) ? [
      { key:"sample_flag", label:"Sample flag", description:"A test flag", enabled:1, rollout_percentage:25,
        allowed_user_ids:JSON.stringify([USER_ID]), created_at:"2026-11-29T00:00:00.000Z",
        updated_at:"2026-11-29T00:01:00.000Z", updated_by:USER_ID }
    ] : []});
    const listed = await handleKuroD1AdminActivity(request("/api/kuro-d1/admin-activity", "feature-flags-list"), {
      KURO_ADMIN_DB: listedDb
    });
    const listedData = await listed.json();
    assert.equal(listed.status, 200);
    assert.equal(listedData.flags[0].enabled, true);
    assert.deepEqual(listedData.flags[0].allowed_user_ids, [USER_ID]);

    const deleteDb = fakeDb({first: async sql => /FROM feature_flags/i.test(sql) ? {key:"sample_flag",label:"Sample flag"} : null});
    const deleted = await handleKuroD1AdminActivity(request("/api/kuro-d1/admin-activity", "feature-flag-delete", {
      key:"sample_flag"
    }), { KURO_ADMIN_DB: deleteDb });
    const deletedData = await deleted.json();
    assert.equal(deleted.status, 200);
    assert.equal(deletedData.flag.key, "sample_flag");
  });
});

test("D1 feature flag save rejects malformed keys and rollout percentages", async () => {
  await withAuthFetch(async () => {
    const invalid = await handleKuroD1AdminActivity(request("/api/kuro-d1/admin-activity", "feature-flag-save", {
      key: "bad key", label:"Invalid", description:"", enabled:true, rollout_percentage:200
    }), { KURO_ADMIN_DB: fakeDb() });
    assert.equal(invalid.status, 400);
  });
});


test("Admin moderation, notifications and suspension queues read from D1", async () => {
  await withAuthFetch(async () => {
    const reportId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const messageId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    const appealId = "ffffffff-ffff-4fff-8fff-ffffffffffff";
    const suspensionId = "99999999-9999-4999-8999-999999999999";
    const reportRow = {
      id: reportId, reporter_id: USER_ID, target_user_id: OTHER_ID, target_username: "target",
      reason: "spam", details: "test", status: "open", admin_note: null, reviewed_by: null,
      reviewed_at: null, created_at: "2026-11-29T00:00:00.000Z"
    };
    const messageRow = {
      id: messageId, title: "Notice", body: "Body", href: null, audience: "user",
      recipient_id: OTHER_ID, published: 1, created_at: "2026-11-29T00:00:00.000Z",
      service_scope: "sns", portal_announcement_id: null
    };
    const appealRow = {
      id: appealId, user_id: USER_ID, suspension_id: suspensionId, subject: "Review",
      status: "open", created_at: "2026-11-29T00:00:00.000Z", updated_at: "2026-11-29T00:01:00.000Z"
    };
    const activeSuspension = {
      id: suspensionId, user_id: USER_ID, starts_at: "2026-11-28T00:00:00.000Z",
      ends_at: "2026-12-01T00:00:00.000Z", reason: "test"
    };
    const db = fakeDb({
      queryAll: async (sql) => {
        if (/FROM sns_user_reports/i.test(sql)) return [reportRow];
        if (/FROM admin_messages/i.test(sql)) return [messageRow];
        if (/FROM admin_message_reads/i.test(sql)) return [{ message_id: messageId, read_count: 3 }];
        if (/FROM account_suspension_appeals/i.test(sql)) return [appealRow];
        if (/FROM account_suspension_appeal_messages/i.test(sql)) return [{
          id: "11111111-1111-4111-8111-111111111111", appeal_id: appealId, sender_id: USER_ID,
          sender_role: "admin", message: "We are reviewing.", created_at: "2026-11-29T00:02:00.000Z"
        }];
        if (/FROM account_suspensions/i.test(sql)) return [activeSuspension];
        if (/FROM profiles/i.test(sql)) return [
          { id: USER_ID, username: "reporter", display_name: "Reporter" },
          { id: OTHER_ID, username: "target", display_name: "Target" }
        ];
        return [];
      }
    });

    const reportsResponse = await handleKuroD1AdminActivity(request("/api/kuro-d1/admin-activity", "admin-list-reports", {
      status: "open", limit: 25
    }), { KURO_ADMIN_DB: db });
    const reports = await reportsResponse.json();
    assert.equal(reportsResponse.status, 200);
    assert.equal(reports.source, "cloudflare-d1");
    assert.equal(reports.reports[0].reporter.username, "reporter");
    assert.equal(reports.reports[0].target.username, "target");

    const messagesResponse = await handleKuroD1AdminActivity(request("/api/kuro-d1/admin-activity", "admin-list-messages", {
      serviceScope: "sns", limit: 25
    }), { KURO_ADMIN_DB: db });
    const messages = await messagesResponse.json();
    assert.equal(messagesResponse.status, 200);
    assert.equal(messages.messages[0].published, true);
    assert.equal(messages.messages[0].read_count, 3);
    assert.equal(messages.messages[0].recipient.username, "target");

    const appealsResponse = await handleKuroD1AdminActivity(request("/api/kuro-d1/admin-activity", "admin-list-appeals"), {
      KURO_ADMIN_DB: db
    });
    const appeals = await appealsResponse.json();
    assert.equal(appealsResponse.status, 200);
    assert.equal(appeals.appeals[0].profile.username, "reporter");
    assert.equal(appeals.appeals[0].suspension.id, suspensionId);
    assert.equal(appeals.appeals[0].messages.length, 1);

    const suspensionsResponse = await handleKuroD1AdminActivity(request("/api/kuro-d1/admin-activity", "user-suspensions", {
      userIds: [USER_ID, OTHER_ID]
    }), { KURO_ADMIN_DB: db });
    const suspensions = await suspensionsResponse.json();
    assert.equal(suspensionsResponse.status, 200);
    assert.equal(suspensions.suspensions[0].user_id, USER_ID);
  });
});

test("Admin D1 queue readers reject invalid and oversized user suspension requests", async () => {
  await withAuthFetch(async () => {
    const invalid = await handleKuroD1AdminActivity(request("/api/kuro-d1/admin-activity", "user-suspensions", {
      userIds: ["not-a-uuid"]
    }), { KURO_ADMIN_DB: fakeDb() });
    assert.equal(invalid.status, 400);
    const oversized = await handleKuroD1AdminActivity(request("/api/kuro-d1/admin-activity", "user-suspensions", {
      userIds: Array.from({length: 501}, () => USER_ID)
    }), { KURO_ADMIN_DB: fakeDb() });
    assert.equal(oversized.status, 400);
  });
});


test("IP address and CIDR matching handles IPv4, IPv6 and PostgreSQL-style network validation", () => {
  assert.equal(parseKuroIpNetwork("192.0.2.0/24").prefix, 24);
  assert.equal(isKuroIpInNetwork("192.0.2.123", "192.0.2.0/24"), true);
  assert.equal(isKuroIpInNetwork("192.0.3.1", "192.0.2.0/24"), false);
  assert.equal(isKuroIpInNetwork("2001:db8::1234", "2001:db8::/32"), true);
  assert.equal(isKuroIpInNetwork("2001:db9::1", "2001:db8::/32"), false);
  assert.equal(isKuroIpInNetwork("::ffff:192.0.2.1", "0.0.0.0/0"), false);
  assert.equal(parseKuroIpNetwork("192.0.2.1/24"), null);
  assert.equal(parseKuroIpNetwork("2001:db8::/129"), null);
});

test("IP BAN matching preserves all-scope and longest-prefix precedence and expiry", () => {
  const base = {
    starts_at: "2026-11-28T00:00:00.000Z",
    created_at: "2026-11-28T00:00:00.000Z",
    revoked_at: null
  };
  const bans = [
    { ...base, id: "write", network: "192.0.2.0/24", scope: "write", expires_at: null },
    { ...base, id: "all-broad", network: "192.0.0.0/16", scope: "all", expires_at: null },
    { ...base, id: "expired", network: "192.0.2.0/24", scope: "all", expires_at: "2026-11-28T23:59:59.000Z" }
  ];
  assert.equal(findKuroIpBan("192.0.2.8", bans, Date.parse("2026-11-29T00:00:00.000Z")).id, "all-broad");
  const writeOnly = bans.filter(row => row.id === "write");
  assert.equal(findKuroIpBan("192.0.2.8", writeOnly, Date.parse("2026-11-29T00:00:00.000Z")).id, "write");
  assert.equal(findKuroIpBan("198.51.100.1", bans, Date.parse("2026-11-29T00:00:00.000Z")), null);
});

test("D1 IP BAN create, list and revoke use verified administrator identity and atomic audit writes", async () => {
  await withAuthFetch(async () => {
    const writes = [];
    const db = fakeDb({
      writes,
      queryAll: async sql => /FROM kuro_ip_bans/i.test(sql)
        ? [{ id:"dddddddd-dddd-4ddd-8ddd-dddddddddddd", network:"203.0.113.0/24", scope:"write",
             reason:"test", starts_at:"2026-11-29T00:00:00.000Z", expires_at:null, created_at:"2026-11-29T00:00:00.000Z",
             created_by:USER_ID, revoked_at:null, revoked_by:null }]
        : /FROM kuro_ip_ban_logs/i.test(sql)
          ? [{ id:1, ban_id:"dddddddd-dddd-4ddd-8ddd-dddddddddddd", network:"203.0.113.0/24",
               scope:"write", reason:"test", action:"created", actor_user_id:USER_ID, created_at:"2026-11-29T00:00:00.000Z" }]
          : []
    });
    const created = await handleKuroD1AdminActivity(request("/api/kuro-d1/admin-activity", "ip-ban-create", {
      network:"203.0.113.0/24", scope:"write", reason:"test",
      starts_at:"2026-11-29T00:00:00.000Z", expires_at:null
    }), { KURO_ADMIN_DB:db });
    const createdData = await created.json();
    assert.equal(created.status, 200);
    assert.equal(createdData.source, "cloudflare-d1");
    assert.equal(createdData.ban.created_by, USER_ID);
    assert.equal(writes.length, 3);
    assert.match(writes[0].sql, /INSERT INTO kuro_ip_bans/);
    assert.equal(writes[1].values[4], "created");
    assert.equal(writes[2].values[2], "moderation.ip_ban.create");

    const listed = await handleKuroD1AdminActivity(request("/api/kuro-d1/admin-activity", "ip-ban-list"), {
      KURO_ADMIN_DB:db
    });
    assert.equal((await listed.json()).bans.length, 1);

    const revokeDb = fakeDb({
      writes,
      first: async sql => /FROM kuro_ip_bans/i.test(sql)
        ? { id:"dddddddd-dddd-4ddd-8ddd-dddddddddddd", network:"203.0.113.0/24", scope:"write",
            reason:"test", starts_at:"2026-11-29T00:00:00.000Z", expires_at:null,
            created_at:"2026-11-29T00:00:00.000Z", created_by:USER_ID, revoked_at:null, revoked_by:null }
        : null
    });
    const revoked = await handleKuroD1AdminActivity(request("/api/kuro-d1/admin-activity", "ip-ban-revoke", {
      id:"dddddddd-dddd-4ddd-8ddd-dddddddddddd"
    }), { KURO_ADMIN_DB:revokeDb });
    const revokedData = await revoked.json();
    assert.equal(revoked.status, 200);
    assert.equal(revokedData.revoked, true);
    assert.match(writes.at(-3).sql, /UPDATE kuro_ip_bans/);
    assert.match(writes.at(-2).sql, /INSERT INTO kuro_ip_ban_logs/);
    assert.equal(writes.at(-1).values[2], "moderation.ip_ban.revoke");
  });
});

test("D1 IP BAN create rejects malformed, broad and invalid-period networks", async () => {
  await withAuthFetch(async () => {
    const invalid = await handleKuroD1AdminActivity(request("/api/kuro-d1/admin-activity", "ip-ban-create", {
      network:"203.0.113.1/24", scope:"all", reason:"test", starts_at:"2026-11-29T00:00:00.000Z"
    }), { KURO_ADMIN_DB:fakeDb() });
    assert.equal(invalid.status, 400);
    const broad = await handleKuroD1AdminActivity(request("/api/kuro-d1/admin-activity", "ip-ban-create", {
      network:"10.0.0.0/7", scope:"all", reason:"test", starts_at:"2026-11-29T00:00:00.000Z"
    }), { KURO_ADMIN_DB:fakeDb() });
    assert.equal(broad.status, 400);
    const invalidPeriod = await handleKuroD1AdminActivity(request("/api/kuro-d1/admin-activity", "ip-ban-create", {
      network:"203.0.113.0/24", scope:"all", reason:"test",
      starts_at:"2026-11-29T00:00:00.000Z", expires_at:"2026-11-28T00:00:00.000Z"
    }), { KURO_ADMIN_DB:fakeDb() });
    assert.equal(invalidPeriod.status, 400);
  });
});

test("Worker Supabase relay uses the ADMIN D1 binding for IP BAN checks", async () => {
  const fs = await import("node:fs/promises");
  const source = await fs.readFile(new URL("../worker.js", import.meta.url), "utf8");
  assert.match(source, /checkActiveIpBan\(clientIp, adminDb\)/);
  assert.match(source, /isIpBanAdminRecoveryPayload\(payload, target\)/);
  assert.doesNotMatch(source, /checkActiveIpBan\(clientIp, edgeKey\)/);
  assert.match(source, /async function proxy\(payload, clientIp = null, env = null, clientRequest = null\)/);
  assert.match(source, /const adminDb = env\?\.KURO_ADMIN_DB/);
  assert.match(source, /proxy\(await request\.json\(\), request\.headers\.get\("CF-Connecting-IP"\), env, request\)/);
  assert.match(source, /proxy\(payload, request\.headers\.get\("CF-Connecting-IP"\), env, request\)/);
});

test("Game Studio publishing relies on the D1 Security Gate rather than a second Postgres admin_users lookup", async () => {
  const fs = await import("node:fs/promises");
  const source = await fs.readFile(new URL("../game-studio/code-core-v4.js", import.meta.url), "utf8");
  assert.match(source, /verifyKuroAdminAccess\(session\)/);
  assert.doesNotMatch(source, /from\(["']admin_users["']\)/);
});


test("D1 accepts user reports from verified identity and ignores caller-supplied reporter IDs", async () => {
  await withAuthFetch(async () => {
    const writes = [];
    const db = fakeDb({
      admin: false,
      writes,
      first: async sql => {
        if (/FROM profiles/i.test(sql)) return { username: "target-user" };
        return null;
      }
    });
    const response = await handleKuroD1AdminActivity(request("/api/kuro-d1/admin-activity", "report-create", {
      reporterId: OTHER_ID,
      targetUserId: OTHER_ID,
      reason: "spam",
      details: "test report"
    }), { KURO_ADMIN_DB: db });
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.source, "cloudflare-d1");
    assert.equal(writes.length, 1);
    assert.match(writes[0].sql, /INSERT INTO sns_user_reports/);
    assert.equal(writes[0].values[1], USER_ID);
    assert.equal(writes[0].values[2], OTHER_ID);
  });
});

test("legacy D1 suspension support writes are rejected after Supabase cutover", async () => {
  await withAuthFetch(async () => {
    const writes = [];
    const db = fakeDb({ admin: false, writes });
    const response = await handleKuroD1AdminActivity(request("/api/kuro-d1/admin-activity", "support-create-appeal", {
      suspensionId: SESSION_ID,
      subject: "利用停止について",
      message: "内容を確認してください。"
    }), { KURO_ADMIN_DB: db });
    const result = await response.json();
    assert.equal(response.status, 410);
    assert.equal(result.code, "supabase_authoritative");
    assert.equal(writes.length, 0);
  });
});

test("legacy D1 admin-role writes are rejected after Supabase cutover", async () => {
  await withAuthFetch(async () => {
    const writes = [];
    const db = fakeDb({ admin: true, adminRole: "owner", writes });
    const response = await handleKuroD1AdminActivity(request("/api/kuro-d1/admin-activity", "admin-role-set", {
      userId: OTHER_ID,
      role: "admin"
    }), { KURO_ADMIN_DB: db });
    const result = await response.json();
    assert.equal(response.status, 410);
    assert.equal(result.code, "supabase_authoritative");
    assert.equal(writes.length, 0);
  });
});


test("D1 analytics uses bounded summary queries instead of returning the raw usage event history", async () => {
  await withAuthFetch(async () => {
    const db = fakeDb({
      first: async sql => {
        if (/FROM usage_events/i.test(sql) && /events_30d/i.test(sql)) {
          return { events_30d: 25000, page_views_30d: 1200, dau_visitors: 14, mau_visitors: 400 };
        }
        if (/SELECT created_at FROM usage_events/i.test(sql)) {
          return { created_at: "2026-11-15T10:30:19.937462+00:00" };
        }
        return null;
      },
      queryAll: async sql => {
        if (/GROUP BY date\(created_at/i.test(sql)) {
          return [{ date: "2026-12-08", active_users: 4, active_visitors: 12, guest_users: 8 }];
        }
        if (/GROUP BY widget_key/i.test(sql)) {
          return [{ widget_key: "games", views: 100, adds: 4, removes: 1 }];
        }
        if (/GROUP BY service_key/i.test(sql)) {
          return [
            { service_key: "api", event_name: "api_success", status_code: 200, error_code: null, count: 80 },
            { service_key: "api", event_name: "api_error", status_code: 500, error_code: "http_500", count: 2 }
          ];
        }
        return [];
      }
    });
    const response = await handleKuroD1AdminActivity(request("/api/kuro-d1/admin-activity", "usage-summary", {
      since30: "2026-11-09T00:00:00.000Z",
      since7: "2026-12-02T00:00:00.000Z",
      since24: "2026-12-08T00:00:00.000Z",
      todayKey: "2026-12-09"
    }), { KURO_ADMIN_DB: db });
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.aggregated, true);
    assert.equal(result.summary.totals.events_30d, 25000);
    assert.equal(result.summary.daily[0].active_visitors, 12);
    assert.equal(result.summary.widgets[0].widget_key, "games");
    assert.equal(result.summary.apis[0].requests, 82);
    assert.equal(result.summary.apis[0].errors, 2);
    assert.equal(result.summary.first_event.created_at, "2026-11-15T10:30:19.937462+00:00");
  });
});

test("D1 retention summary calculates cohorts without reading every page-view event into the Edge Function", async () => {
  await withAuthFetch(async () => {
    const db = fakeDb({
      first: async sql => /WITH user_rows AS/i.test(sql)
        ? { day1_eligible: 20, day1_retained: 4, day7_eligible: 10, day7_retained: 2, day30_eligible: 0, day30_retained: 0 }
        : null
    });
    const response = await handleKuroD1AdminActivity(request("/api/kuro-d1/admin-activity", "usage-retention", {
      users: [{ id: OTHER_ID, created_at: "2026-11-15T10:00:00.000Z" }],
      now: "2026-12-09T00:00:00.000Z",
      trackingStartedAt: "2026-11-15T00:00:00.000Z"
    }), { KURO_ADMIN_DB: db });
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.aggregated, true);
    assert.equal(result.retention.day1.eligible, 20);
    assert.equal(result.retention.day1.retained, 4);
    assert.equal(result.retention.day1.rate, 20);
    assert.equal(result.retention.day30.rate, null);
  });
});
