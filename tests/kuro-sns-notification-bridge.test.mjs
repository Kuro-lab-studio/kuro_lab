import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import snsWorker from "../cloudflare/kuro-sns-api/worker.js";
import { handleKuroSnsNotificationBridge, handleNotifications } from "../kuro-economy-d1.js";

if (!globalThis.crypto) globalThis.crypto = webcrypto;

const SECRET = "bridge-test-secret-not-used-in-production";
const USER = "11111111-1111-4111-8111-111111111111";
const ACTOR = "22222222-2222-4222-8222-222222222222";
const NOTICE = "33333333-3333-4333-8333-333333333333";
const POST = "44444444-4444-4444-8444-444444444444";
const MANY_NOTICE_IDS = Array.from({ length: 120 }, (_, index) => {
  const tail = String(index + 1).padStart(12, "0");
  return "55555555-5555-4555-8555-" + tail;
});

async function sign(secret, timestamp, raw) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const bytes = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(timestamp + "." + raw)));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}
async function signedRequest(url, secret, payload) {
  const timestamp = String(Date.now()), raw = JSON.stringify(payload), signature = await sign(secret, timestamp, raw);
  return new Request(url, { method: "POST", headers: { "content-type": "application/json", "x-kuro-sns-timestamp": timestamp, "x-kuro-sns-signature": signature }, body: raw });
}

async function signedMarketNewsRequest(url, secret, payload) {
  const timestamp = String(Date.now()), raw = JSON.stringify(payload);
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const bytes = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode("kuro-market-news:v1\n" + timestamp + "\n" + raw)));
  const signature = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  return new Request(url, { method: "POST", headers: { "content-type": "application/json", "x-kuro-market-timestamp": timestamp, "x-kuro-market-signature": signature }, body: raw });
}
class MarketNewsProfileD1 {
  constructor() { this.calls = []; }
  prepare(sql) {
    const owner = this;
    return { bind(...args) { return {
      run: async () => { owner.calls.push({ sql, args }); return { meta: { changes: 1 } }; },
      first: async () => {
        owner.calls.push({ sql, args });
        return { display_name: "KURO MARKET NEWS", bio: "", avatar_url: "", website: "" };
      }
    }; } };
  }
}
class CaptureD1 {
  constructor(changes = 1) { this.calls = []; this.changes = changes; }
  prepare(sql) {
    const owner = this;
    return { bind(...args) { return {
      run: async () => { owner.calls.push({ sql, args }); return { meta: { changes: owner.changes } }; },
      all: async () => ({ results: [] })
    }; } };
  }
}

test("KURO LAB accepts authenticated SNS notifications and strips unapproved metadata", async () => {
  const db = new CaptureD1();
  const request = await signedRequest("https://kurolab.cc.cd/api/kuro-sns-notifications", SECRET, {
    action: "notification",
    notification: {
      id: NOTICE, recipient_id: USER, actor_id: ACTOR, type: "reply", created_at: "2026-12-05T00:00:00.000Z",
      notification_details: { post_id: POST, source: "attacker", body: "DM本文は保存しない", arbitrary: "drop-me" }
    }
  });
  const response = await handleKuroSnsNotificationBridge(request, { KURO_SNS_NOTIFICATION_SECRET: SECRET, KURO_BACKEND_DB: db });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, duplicate: false });
  assert.match(db.calls[0].sql, /INSERT OR IGNORE INTO notifications/);
  assert.deepEqual(JSON.parse(db.calls[0].args[7]), { source: "kurosns", post_id: POST });
  assert.equal(JSON.stringify(db.calls[0].args).includes("DM本文は保存しない"), false);
});

test("KURO LAB accepts the shared Market News secret as a compatibility key for SNS notifications", async () => {
  const db = new CaptureD1();
  const request = await signedRequest("https://kurolab.cc.cd/api/kuro-sns-notifications", SECRET, {
    action: "notification",
    notification: { id: NOTICE, recipient_id: USER, actor_id: ACTOR, type: "like", created_at: Date.now() }
  });
  const response = await handleKuroSnsNotificationBridge(request, {
    KURO_SNS_NOTIFICATION_SECRET: "a-different-rotated-secret",
    KURO_MARKET_NEWS_SECRET: SECRET,
    KURO_BACKEND_DB: db
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, duplicate: false });
});

test("KURO LAB notification ingestion ignores repeated event IDs", async () => {
  const db = new CaptureD1(0);
  const request = await signedRequest("https://kurolab.cc.cd/api/kuro-sns-notifications", SECRET, {
    action: "notification", notification: { id: NOTICE, recipient_id: USER, actor_id: ACTOR, type: "like", created_at: Date.now() }
  });
  const response = await handleKuroSnsNotificationBridge(request, { KURO_SNS_NOTIFICATION_SECRET: SECRET, KURO_BACKEND_DB: db });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, duplicate: true });
});

test("KURO LAB rejects unsigned or invalidly signed events", async () => {
  const db = new CaptureD1();
  const request = new Request("https://kurolab.cc.cd/api/kuro-sns-notifications", {
    method: "POST", headers: { "content-type": "application/json", "x-kuro-sns-timestamp": String(Date.now()), "x-kuro-sns-signature": "0".repeat(64) },
    body: JSON.stringify({ action: "notification" })
  });
  const response = await handleKuroSnsNotificationBridge(request, { KURO_SNS_NOTIFICATION_SECRET: SECRET, KURO_BACKEND_DB: db });
  assert.equal(response.status, 401);
  assert.equal(db.calls.length, 0);
});

test("KURO LAB applies KURO SNS read sync to all mirrored notification databases", async () => {
  const backend = new CaptureD1();
  const admin = new CaptureD1();
  const store = new CaptureD1();
  const request = await signedRequest("https://kurolab.cc.cd/api/kuro-sns-notifications", SECRET, {
    action: "read", user_id: USER, ids: [NOTICE]
  });
  const response = await handleKuroSnsNotificationBridge(request, {
    KURO_SNS_NOTIFICATION_SECRET: SECRET,
    KURO_BACKEND_DB: backend,
    KURO_ADMIN_DB: admin,
    KURO_STORE_DB: store
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, updated: 1 });
  for (const db of [backend, admin, store]) {
    assert.equal(db.calls.length, 1);
    assert.match(db.calls[0].sql, /UPDATE notifications SET read_at/);
    assert.deepEqual(db.calls[0].args.slice(1), [USER, NOTICE]);
  }
});

test("KURO LAB chunks large read syncs below the D1 bind-variable limit", async () => {
  const backend = new CaptureD1();
  const admin = new CaptureD1();
  const store = new CaptureD1();
  const request = await signedRequest("https://kurolab.cc.cd/api/kuro-sns-notifications", SECRET, {
    action: "read", user_id: USER, ids: MANY_NOTICE_IDS
  });
  const response = await handleKuroSnsNotificationBridge(request, {
    KURO_SNS_NOTIFICATION_SECRET: SECRET,
    KURO_BACKEND_DB: backend,
    KURO_ADMIN_DB: admin,
    KURO_STORE_DB: store
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, updated: 2 });
  for (const db of [backend, admin, store]) {
    assert.equal(db.calls.length, 2);
    assert.ok(db.calls.every(call => call.args.length <= 92));
    assert.deepEqual(db.calls.map(call => call.args.length), [92, 32]);
  }
});


test("KURO SNS accepts the dedicated Market News secret even when the notification secret has rotated", async () => {
  const db = new MarketNewsProfileD1();
  const request = await signedMarketNewsRequest(
    "https://api.kurosns.cc.cd/api/internal/market-news",
    SECRET,
    { action: "get_profile" }
  );
  const response = await snsWorker.fetch(request, {
    KURO_SNS_NOTIFICATION_SECRET: "old-rotated-notification-secret",
    KURO_MARKET_NEWS_SECRET: SECRET,
    DB_SOCIAL: db,
    ALLOWED_ORIGIN: ""
  });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.ok, true);
  assert.equal(result.profile.username, "kuro_market_news");
  assert.ok(db.calls.some(call => /CREATE TABLE IF NOT EXISTS market_news_official_profile/.test(call.sql)));
});

test("KURO SNS still rejects invalid Market News signatures", async () => {
  const db = new MarketNewsProfileD1();
  const request = await signedMarketNewsRequest(
    "https://api.kurosns.cc.cd/api/internal/market-news",
    "not-the-configured-secret",
    { action: "get_profile" }
  );
  const response = await snsWorker.fetch(request, {
    KURO_SNS_NOTIFICATION_SECRET: "old-rotated-notification-secret",
    KURO_MARKET_NEWS_SECRET: SECRET,
    DB_SOCIAL: db,
    ALLOWED_ORIGIN: ""
  });
  assert.equal(response.status, 401);
  assert.equal(db.calls.length, 0);
});

test("KURO SNS accepts a valid signed LAB read-sync request", async () => {
  const db = new CaptureD1();
  const request = await signedRequest("https://api.kurosns.cc.cd/api/notifications/read-sync", SECRET, { action: "read", user_id: USER, ids: [NOTICE] });
  const response = await snsWorker.fetch(request, { KURO_SNS_NOTIFICATION_SECRET: SECRET, DB_SOCIAL: db, ALLOWED_ORIGIN: "" });
  assert.equal(response.status, 200);
  assert.match(db.calls[0].sql, /UPDATE notifications SET read_at/);
  assert.deepEqual(db.calls[0].args.slice(1), [USER, NOTICE]);
});

test("KURO SNS chunks large authenticated LAB read-syncs below the D1 bind-variable limit", async () => {
  const db = new CaptureD1();
  const request = await signedRequest("https://api.kurosns.cc.cd/api/notifications/read-sync", SECRET, {
    action: "read", user_id: USER, ids: MANY_NOTICE_IDS
  });
  const response = await snsWorker.fetch(request, { KURO_SNS_NOTIFICATION_SECRET: SECRET, DB_SOCIAL: db, ALLOWED_ORIGIN: "" });
  assert.equal(response.status, 200);
  assert.equal(db.calls.length, 2);
  assert.ok(db.calls.every(call => call.args.length <= 92));
  assert.deepEqual(db.calls.map(call => call.args.length), [92, 32]);
});

test("KURO SNS rejects invalid read-sync signatures without touching D1", async () => {
  const db = new CaptureD1();
  const request = new Request("https://api.kurosns.cc.cd/api/notifications/read-sync", {
    method: "POST", headers: { "content-type": "application/json", "x-kuro-sns-timestamp": String(Date.now()), "x-kuro-sns-signature": "f".repeat(64) },
    body: JSON.stringify({ action: "read_all", user_id: USER })
  });
  const response = await snsWorker.fetch(request, { KURO_SNS_NOTIFICATION_SECRET: SECRET, DB_SOCIAL: db, ALLOWED_ORIGIN: "" });
  assert.equal(response.status, 401);
  assert.equal(db.calls.length, 0);
});

const COMMUNITY = "66666666-6666-4666-8666-666666666666";
const CHANNEL = "77777777-7777-4777-8777-777777777777";

test("KURO LAB accepts community notifications and preserves safe community references", async () => {
  const db = new CaptureD1();
  const request = await signedRequest("https://kurolab.cc.cd/api/kuro-sns-notifications", SECRET, {
    action: "notification",
    notification: {
      id: NOTICE, recipient_id: USER, actor_id: ACTOR, type: "community", created_at: "2026-12-05T00:00:00.000Z",
      notification_details: { community_id: COMMUNITY, channel_id: CHANNEL, arbitrary: "drop-me" }
    }
  });
  const response = await handleKuroSnsNotificationBridge(request, { KURO_SNS_NOTIFICATION_SECRET: SECRET, KURO_BACKEND_DB: db });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, duplicate: false });
  assert.deepEqual(JSON.parse(db.calls[0].args[7]), {
    source: "kurosns", channel_id: CHANNEL, community_id: COMMUNITY
  });
});


function notificationReadRequest(action) {
  const body = action === "mark_read"
    ? { action, id: NOTICE }
    : action === "mark_read_many"
      ? { action, ids: [NOTICE] }
      : { action };
  return new Request("https://kurolab.cc.cd/api/kuro-economy/notifications", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body)
  });
}
function notificationReadDb(name, events) {
  const calls = [];
  return {
    name, calls,
    prepare(sql) {
      return { bind(...args) {
        return { run: async () => {
          calls.push({ sql, args });
          events.push("d1:" + name);
          return { meta: { changes: 1 } };
        } };
      } };
    }
  };
}
test("KURO LAB keeps notification reads successful when KURO SNS sync fails", async t => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("bridge unavailable", { status: 503 });
  t.after(() => { globalThis.fetch = originalFetch; });
  for (const action of ["mark_read", "mark_read_many", "mark_all_read"]) {
    const events = [];
    const backend = notificationReadDb("backend", events);
    const mirrors = [notificationReadDb("sns", events), notificationReadDb("store", events), notificationReadDb("admin", events)];
    const result = await handleNotifications(notificationReadRequest(action), backend, { id: USER }, mirrors, { KURO_SNS_NOTIFICATION_SECRET: SECRET });
    assert.equal(result.ok, true, action + " must not fail because the bridge is unavailable");
    assert.equal(result.mirror, "best-effort");
    assert.deepEqual([backend, ...mirrors].map(db => db.calls.length), [1, 1, 1, 1], action + " must save the local read state");
  }
});
test("KURO LAB chunks 120 selected notification IDs into bounded D1 updates", async () => {
  const events = [];
  const backend = notificationReadDb("backend", events);
  const mirrors = [notificationReadDb("sns", events), notificationReadDb("store", events), notificationReadDb("admin", events)];
  const request = new Request("https://kurolab.cc.cd/api/kuro-economy/notifications", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "mark_read_many", ids: MANY_NOTICE_IDS })
  });
  const result = await handleNotifications(request, backend, { id: USER }, mirrors, {});
  assert.equal(result.ok, true);
  for (const db of [backend, ...mirrors]) {
    assert.equal(db.calls.length, 2);
    assert.ok(db.calls.every(call => call.args.length <= 92));
    assert.deepEqual(db.calls.map(call => call.args.length), [92, 32]);
  }
});

test("KURO LAB saves local notification read state before best-effort SNS mirroring", async t => {
  const originalFetch = globalThis.fetch;
  const events = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.hostname, "api.kurosns.cc.cd");
    const payload = JSON.parse(init.body || "{}");
    events.push("sns:" + payload.action);
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
  };
  t.after(() => { globalThis.fetch = originalFetch; });
  for (const action of ["mark_read", "mark_read_many", "mark_all_read"]) {
    events.length = 0;
    const backend = notificationReadDb("backend", events);
    const mirrors = [notificationReadDb("sns", events), notificationReadDb("store", events), notificationReadDb("admin", events)];
    const result = await handleNotifications(notificationReadRequest(action), backend, { id: USER }, mirrors, { KURO_SNS_NOTIFICATION_SECRET: SECRET });
    assert.equal(result.ok, true);
    assert.equal(events[0], "d1:backend");
    assert.equal(events[events.length - 1], "sns:" + (action === "mark_all_read" ? "read_all" : "read"));
    assert.equal(events.filter(event => event.startsWith("d1:")).length, 4);
  }
});


const MARKET_FOLLOWER = "88888888-8888-4888-8888-888888888888";
class MarketNewsDeliveryD1 {
  constructor(kind) {
    this.kind = kind;
    this.deliveries = new Map();
    this.posts = new Map();
    this.conversations = [];
    this.participants = [];
    this.messages = [];
    this.notifications = [];
  }
  prepare(sql) {
    const owner = this;
    return { bind(...args) {
      return {
        first: async () => {
          if (sql.includes("SELECT display_name,bio,avatar_url,website FROM market_news_official_profile")) {
            return { display_name: "KURO MARKET NEWS", bio: "公式ニュース", avatar_url: "", website: "" };
          }
          if (sql.includes("SELECT post_id,post_status FROM market_news_deliveries")) {
            return owner.deliveries.get(String(args[0])) || null;
          }
          if (sql.includes("SELECT id FROM posts WHERE id=? AND author_id=?")) {
            const row = owner.posts.get(String(args[0]));
            return row && row.author_id === String(args[1]) ? { id: row.id } : null;
          }
          if (sql.includes("SELECT c.id FROM direct_conversations")) {
            const authorId = String(args[0]), followerId = String(args[1]);
            const conversation = owner.conversations.find(item =>
              owner.participants.some(p => p.conversation_id === item.id && p.user_id === authorId) &&
              owner.participants.some(p => p.conversation_id === item.id && p.user_id === followerId)
            );
            return conversation ? { id: conversation.id } : null;
          }
          if (sql.includes("SELECT id FROM direct_messages WHERE conversation_id=?")) {
            const conversationId = String(args[0]), senderId = String(args[1]), articleId = String(args[2]);
            const row = owner.messages.find(item => item.conversation_id === conversationId &&
              item.sender_id === senderId && item.payload?.marketNews?.articleId === articleId);
            return row ? { id: row.id } : null;
          }
          return null;
        },
        run: async () => {
          if (sql.includes("INSERT OR IGNORE INTO market_news_deliveries")) {
            const articleId = String(args[0]);
            if (!owner.deliveries.has(articleId)) owner.deliveries.set(articleId, {
              article_id: articleId, post_id: String(args[1]), post_status: "pending"
            });
          } else if (sql.includes("UPDATE market_news_deliveries SET post_status='delivered'")) {
            const row = owner.deliveries.get(String(args[1]));
            if (row) row.post_status = "delivered";
          } else if (sql.includes("INSERT OR IGNORE INTO posts")) {
            const [id, author_id, body, payload, created_at] = args;
            if (!owner.posts.has(String(id))) owner.posts.set(String(id), { id: String(id), author_id: String(author_id), body, payload: JSON.parse(payload), created_at });
          } else if (sql.includes("INSERT INTO direct_conversations")) {
            owner.conversations.push({ id: String(args[0]), created_by: String(args[1]) });
          } else if (sql.includes("INSERT INTO direct_participants")) {
            for (let i = 0; i < args.length; i += 3) owner.participants.push({
              conversation_id: String(args[i]), user_id: String(args[i + 1]), joined_at: args[i + 2]
            });
          } else if (sql.includes("INSERT INTO direct_messages")) {
            const [id, conversation_id, sender_id, body, , , payload, created_at] = args;
            owner.messages.push({ id: String(id), conversation_id: String(conversation_id), sender_id: String(sender_id), body, payload: JSON.parse(payload), created_at });
          } else if (sql.includes("INSERT INTO notifications")) {
            owner.notifications.push({ id: String(args[0]), user_id: String(args[1]) });
          }
          return { meta: { changes: 1 } };
        },
        all: async () => ({ results: [] })
      };
    } };
  }
}

test("KURO SNS publishes Market News and sends follower DMs exactly once", async t => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    const url = new URL(typeof input === "string" ? input : input.url);
    if (url.pathname === "/rest/v1/profiles") {
      return new Response(JSON.stringify([{
        id: USER, username: "kuro_market_news", display_name: "KURO MARKET NEWS",
        bio: "公式ニュース", avatar_url: null, website: "", social_links: {}, kuro_id: ""
      }]), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.pathname === "/rest/v1/follows") {
      return new Response(JSON.stringify([{ follower_id: MARKET_FOLLOWER }]), {
        status: 200, headers: { "content-type": "application/json" }
      });
    }
    return new Response("unexpected test fetch", { status: 500 });
  };
  t.after(() => { globalThis.fetch = originalFetch; });
  const social = new MarketNewsDeliveryD1("social");
  const posts = new MarketNewsDeliveryD1("posts");
  const dm = new MarketNewsDeliveryD1("dm");
  const env = {
    KURO_MARKET_NEWS_SECRET: SECRET,
    KURO_MARKET_NEWS_USER_ID: USER,
    SUPABASE_URL: "https://project.test",
    SUPABASE_ANON_KEY: "test-anon-key",
    DB_SOCIAL: social,
    DB_POSTS: posts,
    DB_DM: dm,
    ALLOWED_ORIGIN: ""
  };
  const payload = {
    articleId: "market-article-20261214-001",
    title: "市場ニュースのテスト",
    summary: "これは配信テストです。",
    body: "本文のテスト内容です。",
    category: "経済",
    importance: "normal",
    publishedAt: "2026-12-14T00:00:00.000Z",
    postEnabled: true,
    chatEnabled: true
  };
  for (let i = 0; i < 2; i++) {
    const request = await signedMarketNewsRequest(
      "https://api.kurosns.cc.cd/api/internal/market-news", SECRET, payload
    );
    const response = await snsWorker.fetch(request, env);
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.ok, true);
    assert.equal(result.chatFailed, 0);
    assert.equal(result.delivered, 1);
  }
  assert.equal(posts.posts.size, 1);
  assert.equal(dm.conversations.length, 1);
  assert.equal(dm.messages.length, 1);
});
