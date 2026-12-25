import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { createVapidJwt, encryptWebPushPayload, getTargetSubscriptionsPage, handleKuroD1Push, sendWebPush, shouldAutoPushKuroSnsNotification } from "../kuro-push-d1.js";

if (!globalThis.crypto?.subtle) {
  Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });
}

const encoder = new TextEncoder();

function toBase64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).split("+").join("-").split("/").join("_").replace(/=+$/g, "");
}

function fromBase64Url(value) {
  const base64 = String(value).replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - base64.length % 4) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

async function makeVapidConfig() {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"]
  );
  const publicBytes = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const privateJwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  return {
    pair,
    env: {
      VAPID_PUBLIC_KEY: toBase64Url(publicBytes),
      VAPID_PRIVATE_KEY: privateJwk.d,
      VAPID_SUBJECT: "mailto:admin@kurolab.cc.cd"
    }
  };
}

async function makeSubscription() {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"]
  );
  const publicBytes = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  return {
    endpoint: "https://fcm.googleapis.com/fcm/send/test-endpoint",
    keys: {
      p256dh: toBase64Url(publicBytes),
      auth: toBase64Url(crypto.getRandomValues(new Uint8Array(16)))
    }
  };
}

test("KURO SNS public domains can preflight authenticated push requests", async () => {
  for (const origin of ["https://kurosns.cc.cd", "https://kuro2.cc.cd"]) {
    const response = await handleKuroD1Push(new Request("https://kurolab.cc.cd/api/kuro-d1/push", {
      method: "OPTIONS",
      headers: {
        Origin: origin,
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "authorization,content-type"
      }
    }), {});
    assert.equal(response.status, 204);
    assert.equal(response.headers.get("Access-Control-Allow-Origin"), origin);
    assert.match(response.headers.get("Access-Control-Allow-Headers") || "", /authorization/i);
  }
});

test("VAPID JWT uses the push endpoint origin and a verifiable ES256 signature", async () => {
  const { pair, env } = await makeVapidConfig();
  const endpoint = "https://fcm.googleapis.com/fcm/send/test-endpoint";
  const token = await createVapidJwt(endpoint, env, 1_800_000_000_000);
  const [headerPart, payloadPart, signaturePart] = token.split(".");
  const header = JSON.parse(new TextDecoder().decode(fromBase64Url(headerPart)));
  const payload = JSON.parse(new TextDecoder().decode(fromBase64Url(payloadPart)));
  assert.equal(header.alg, "ES256");
  assert.equal(header.typ, "JWT");
  assert.equal(payload.aud, "https://fcm.googleapis.com");
  assert.equal(payload.sub, "mailto:admin@kurolab.cc.cd");
  assert.equal(payload.exp, 1_800_000_000 + 12 * 60 * 60);
  assert.equal(
    await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      pair.publicKey,
      fromBase64Url(signaturePart),
      encoder.encode(headerPart + "." + payloadPart)
    ),
    true
  );
});

test("Web Push encryption creates an aes128gcm record with the expected header", async () => {
  const subscription = await makeSubscription();
  const first = await encryptWebPushPayload(subscription, JSON.stringify({ title: "KURO", body: "テスト" }));
  const second = await encryptWebPushPayload(subscription, JSON.stringify({ title: "KURO", body: "テスト" }));
  assert.ok(first instanceof Uint8Array);
  assert.ok(first.length > 16 + 4 + 1 + 65 + 16);
  assert.equal(first[20], 65);
  assert.equal(first[16], 0);
  assert.equal(first[17], 0);
  assert.equal(first[18], 16);
  assert.equal(first[19], 0);
  assert.notDeepEqual(first.slice(0, 16), second.slice(0, 16));
});

test("sendWebPush signs the provider request and sends encrypted binary content", async () => {
  const { pair, env } = await makeVapidConfig();
  const subscription = await makeSubscription();
  let captured = null;
  const status = await sendWebPush(
    subscription,
    JSON.stringify({ title: "KURO", body: "通知テスト", url: "/sns/mobile/" }),
    env,
    async (url, options) => {
      captured = { url: String(url), options };
      return new Response(null, { status: 201 });
    }
  );
  assert.equal(status, 201);
  assert.equal(captured.url, subscription.endpoint);
  assert.equal(captured.options.method, "POST");
  assert.equal(captured.options.headers["Content-Encoding"], "aes128gcm");
  assert.equal(captured.options.headers.TTL, "86400");
  assert.ok(captured.options.body instanceof Uint8Array);
  const authorization = captured.options.headers.Authorization;
  assert.match(authorization, /^vapid t=/);
  const token = authorization.match(/^vapid t=([^,]+), k=/)[1];
  const [header, payload, signature] = token.split(".");
  assert.equal(
    await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      pair.publicKey,
      fromBase64Url(signature),
      encoder.encode(header + "." + payload)
    ),
    true
  );
});

test("Web Push encryption rejects malformed subscription keys", async () => {
  await assert.rejects(
    encryptWebPushPayload({
      keys: { p256dh: "bad", auth: "bad" }
    }, "test"),
    /Invalid base64url|invalid/i
  );
});


test("VAPID creation detects a public/private key mismatch", async () => {
  const first = await makeVapidConfig();
  const second = await makeVapidConfig();
  first.env.VAPID_PRIVATE_KEY = second.env.VAPID_PRIVATE_KEY;
  await assert.rejects(
    createVapidJwt("https://fcm.googleapis.com/fcm/send/test-endpoint", first.env),
    error => error && error.code === "VAPID_KEY_MISMATCH"
  );
});

test("legacy DM and group message push requests are skipped because KURO SNS is authoritative", async () => {
  const USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const MESSAGE_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const payloadPart = toBase64Url(encoder.encode(JSON.stringify({ sub: USER_ID })));
  const token = "e30." + payloadPart + ".signature";
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    if (String(input).endsWith("/auth/v1/user")) {
      return new Response(JSON.stringify({ id: USER_ID, is_anonymous: false }), { status: 200 });
    }
    throw new Error("legacy chat push must not call the push provider");
  };
  try {
    for (const event of [{ messageId: MESSAGE_ID }, { groupMessageId: MESSAGE_ID }]) {
      const request = new Request("https://kurolab.cc.cd/api/kuro-d1/push", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + token,
          Origin: "https://kurolab.cc.cd",
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ action: "send", event })
      });
      const response = await handleKuroD1Push(request, {
        KURO_BACKEND_DB: { prepare() { throw new Error("legacy chat push must not query mirrored D1"); } },
        KURO_SNS_DB: { prepare() { throw new Error("legacy chat push must not query mirrored D1"); } }
      });
      const result = await response.json();
      assert.equal(response.status, 200);
      assert.equal(result.success, true);
      assert.equal(result.sent, 0);
      assert.equal(result.skipped, "chat_push_server_authoritative");
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("notificationId resolves only the authenticated actor's community and system notifications", async () => {
  const USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const RECIPIENT_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const NOTIFICATION_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const backendQueries = [];
  const backendDb = {
    prepare(sql) {
      return { bind(...values) {
        backendQueries.push({ sql, values });
        return { async all() { return { results: [] }; } };
      }};
    }
  };
  const snsDb = {
    prepare(sql) {
      return { bind(...values) {
        return { async first() {
          if (sql.includes("FROM notifications")) return {
            id: NOTIFICATION_ID,
            recipient_id: RECIPIENT_ID,
            actor_id: USER_ID,
            type: "community_mention",
            group_id: null,
            message_id: null,
            notification_details: JSON.stringify({ message: "コミュニティでメンションされました" })
          };
          return null;
        }};
      }};
    }
  };
  const token = "e30." + toBase64Url(encoder.encode(JSON.stringify({ sub: USER_ID }))) + ".signature";
  const request = new Request("https://kurolab.cc.cd/api/kuro-d1/push", {
    method: "POST",
    headers: { Authorization: "Bearer " + token, Origin: "https://kurolab.cc.cd", "Content-Type": "application/json" },
    body: JSON.stringify({ action: "targets", event: { notificationId: NOTIFICATION_ID } })
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => String(url).endsWith("/auth/v1/user")
    ? new Response(JSON.stringify({ id: USER_ID, is_anonymous: false }), { status: 200 })
    : new Response("unexpected", { status: 500 });
  try {
    const response = await handleKuroD1Push(request, { KURO_BACKEND_DB: backendDb, KURO_SNS_DB: snsDb });
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.success, true);
    assert.equal(result.message, "コミュニティでメンションされました");
    assert.equal(result.url, "/kurosns/?notification=" + NOTIFICATION_ID);
    assert.ok(backendQueries.some(query => query.values.includes(RECIPIENT_ID)));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("group mention pushes are addressed only to members mentioned in the saved message", async () => {
  const USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const RECIPIENT_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const MESSAGE_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const GROUP_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const backendQueries = [];
  const backendDb = {
    prepare(sql) {
      return { bind(...values) {
        backendQueries.push({ sql, values });
        return { async all() { return { results: [] }; } };
      }};
    }
  };
  const snsDb = {
    prepare(sql) {
      return { bind(...values) {
        return {
          async first() {
            if (sql.includes("FROM group_chat_messages")) return {
              id: MESSAGE_ID, group_id: GROUP_ID, sender_id: USER_ID, content: "@recipient hello"
            };
            if (sql.includes("FROM group_conversations")) return { name: "KUROグループ" };
            return null;
          },
          async all() {
            if (sql.includes("FROM group_chat_mentions")) return { results: [{ mentioned_user_id: RECIPIENT_ID }] };
            return { results: [] };
          }
        };
      }};
    }
  };
  const token = "e30." + toBase64Url(encoder.encode(JSON.stringify({ sub: USER_ID }))) + ".signature";
  const request = new Request("https://kurolab.cc.cd/api/kuro-d1/push", {
    method: "POST",
    headers: { Authorization: "Bearer " + token, Origin: "https://kurolab.cc.cd", "Content-Type": "application/json" },
    body: JSON.stringify({ action: "targets", event: { groupMentionMessageId: MESSAGE_ID } })
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => String(url).endsWith("/auth/v1/user")
    ? new Response(JSON.stringify({ id: USER_ID, is_anonymous: false }), { status: 200 })
    : new Response("unexpected", { status: 500 });
  try {
    const response = await handleKuroD1Push(request, { KURO_BACKEND_DB: backendDb, KURO_SNS_DB: snsDb });
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.success, true);
    assert.match(result.message, /^あなたがメンションされました/);
    assert.ok(backendQueries.some(query => query.values.includes(RECIPIENT_ID)));
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("automatic push delivery includes direct messages and all user-visible notification types", () => {
  for (const type of ["follow", "follow_back", "like", "reply", "message", "mention", "community", "community_mention", "community_message", "community_reply", "community_invite", "group_invite", "invite", "system", "announcement"]) {
    assert.equal(shouldAutoPushKuroSnsNotification(type), true, type);
  }
  assert.equal(shouldAutoPushKuroSnsNotification("mention", "community-id"), false);
  assert.equal(shouldAutoPushKuroSnsNotification("unknown"), false);
});


const CALL_BRIDGE_SECRET = "test-call-bridge-secret";

async function signedCallRequest(userId, event, action = "targets") {
  const body = JSON.stringify({ action, event: { ...event, senderId: userId, recipientIds: event.recipientIds } });
  const timestamp = String(Date.now());
  const key = await crypto.subtle.importKey("raw", encoder.encode(CALL_BRIDGE_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(timestamp + "." + body)));
  const signature = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
  const token = "e30." + toBase64Url(encoder.encode(JSON.stringify({ sub: userId }))) + ".signature";
  return new Request("https://kurolab.cc.cd/api/kuro-d1/push", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + token,
      Origin: "https://kurolab.cc.cd",
      "Content-Type": "application/json",
      "x-kuro-sns-timestamp": timestamp,
      "x-kuro-sns-signature": signature
    },
    body
  });
}

test("signed call invite pushes use the participant list verified by the primary call API", async () => {
  const USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const RECIPIENT_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const CALL_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const CONVERSATION_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const backendDb = { prepare() { return { bind() { return { async all() { return { results: [] }; } }; } }; } };
  const tokenFetch = globalThis.fetch;
  globalThis.fetch = async url => String(url).endsWith("/auth/v1/user")
    ? new Response(JSON.stringify({ id: USER_ID, is_anonymous: false }), { status: 200 })
    : new Response("unexpected", { status: 500 });
  try {
    const response = await handleKuroD1Push(await signedCallRequest(USER_ID, {
      type: "call_invite", callId: CALL_ID, conversationType: "dm",
      conversationId: CONVERSATION_ID, fromName: "Kuro", mode: "video",
      recipientIds: [RECIPIENT_ID]
    }), { KURO_BACKEND_DB: backendDb, KURO_SNS_DB: {}, KURO_SNS_NOTIFICATION_SECRET: CALL_BRIDGE_SECRET });
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.success, true);
    assert.equal(result.title, "Kuroさんから着信");
    assert.equal(result.message, "ビデオ通話の着信があります");
    assert.match(result.url, /call=cccccccc-cccc-4ccc-8ccc-cccccccccccc/);
    assert.match(result.url, /conversationType=dm/);
    assert.match(result.url, /conversationId=dddddddd-dddd-4ddd-8ddd-dddddddddddd/);
    assert.equal(result.tag, "kuro-call-" + CALL_ID);
  } finally {
    globalThis.fetch = tokenFetch;
  }
});

test("signed group call clear targets the verified group members and closes the matching notification", async () => {
  const USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const RECIPIENT_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const CALL_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const GROUP_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const backendDb = { prepare() { return { bind() { return { async all() { return { results: [] }; } }; } }; } };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => String(url).endsWith("/auth/v1/user")
    ? new Response(JSON.stringify({ id: USER_ID, is_anonymous: false }), { status: 200 })
    : new Response("unexpected", { status: 500 });
  try {
    const invite = await handleKuroD1Push(await signedCallRequest(USER_ID, {
      type: "call_invite", callId: CALL_ID, conversationType: "group",
      conversationId: GROUP_ID, fromName: "Kuro", mode: "audio", recipientIds: [RECIPIENT_ID]
    }), { KURO_BACKEND_DB: backendDb, KURO_SNS_DB: {}, KURO_SNS_NOTIFICATION_SECRET: CALL_BRIDGE_SECRET });
    const inviteResult = await invite.json();
    assert.equal(invite.status, 200);
    assert.equal(inviteResult.title, "Kuroさんから着信");
    assert.match(inviteResult.url, /conversationType=group/);

    const clear = await handleKuroD1Push(await signedCallRequest(USER_ID, {
      type: "call_clear", callId: CALL_ID, conversationType: "group",
      conversationId: GROUP_ID, fromName: "Kuro", mode: "audio", recipientIds: [RECIPIENT_ID]
    }), { KURO_BACKEND_DB: backendDb, KURO_SNS_DB: {}, KURO_SNS_NOTIFICATION_SECRET: CALL_BRIDGE_SECRET });
    const clearResult = await clear.json();
    assert.equal(clear.status, 200);
    assert.equal(clearResult.closeTag, "kuro-call-" + CALL_ID);
    assert.equal(clearResult.url, "/kurosns/");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("unsigned call push requests are rejected", async () => {
  const USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const token = "e30." + toBase64Url(encoder.encode(JSON.stringify({ sub: USER_ID }))) + ".signature";
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => String(url).endsWith("/auth/v1/user")
    ? new Response(JSON.stringify({ id: USER_ID, is_anonymous: false }), { status: 200 })
    : new Response("unexpected", { status: 500 });
  try {
    const response = await handleKuroD1Push(new Request("https://kurolab.cc.cd/api/kuro-d1/push", {
      method: "POST",
      headers: { Authorization: "Bearer " + token, Origin: "https://kurolab.cc.cd", "Content-Type": "application/json" },
      body: JSON.stringify({ action: "targets", event: {
        type: "call_invite", callId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        conversationType: "dm", conversationId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
      } })
    }), { KURO_BACKEND_DB: {}, KURO_SNS_DB: {}, KURO_SNS_NOTIFICATION_SECRET: CALL_BRIDGE_SECRET });
    const result = await response.json();
    assert.equal(response.status, 401);
    assert.equal(result.error.code, "CALL_BRIDGE_AUTH_REQUIRED");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("push target pagination includes more than 200 recipients and 500 subscriptions without duplicates", async () => {
  const recipients = Array.from({ length: 250 }, (_, index) =>
    "aaaa0000-0000-4000-8000-" + String(index + 1).padStart(12, "0"));
  const subscriptions = Array.from({ length: 750 }, (_, index) => ({
    id: "bbbb0000-0000-4000-8000-" + String(index + 1).padStart(12, "0"),
    user_id: recipients[Math.floor(index / 3)],
    subscription: JSON.stringify({
      endpoint: "https://push.example.test/" + (index + 1),
      keys: { p256dh: "valid", auth: "valid" }
    })
  }));
  const queries = [];
  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async all() {
              queries.push({ sql, args });
              const limit = Number(args[args.length - 1]);
              const afterId = String(args[args.length - 2] || "");
              const recipientIds = new Set(args.slice(0, -2).map(String));
              return {
                results: subscriptions
                  .filter(row => recipientIds.has(row.user_id) && row.id > afterId)
                  .sort((left, right) => left.id.localeCompare(right.id))
                  .slice(0, limit)
              };
            }
          };
        }
      };
    }
  };

  const seen = new Set();
  const pageSizes = [];
  let cursor = null;
  do {
    const page = await getTargetSubscriptionsPage(db, recipients.concat(recipients[0]), cursor);
    pageSizes.push(page.subscriptions.length);
    for (const row of page.subscriptions) {
      assert.equal(seen.has(row.id), false, "subscription must not repeat across pages");
      seen.add(row.id);
    }
    cursor = page.nextCursor;
  } while (cursor);

  assert.equal(seen.size, 750);
  assert.deepEqual(pageSizes, [500, 250]);
  assert.ok(queries.length >= 4, "recipient IDs are queried in bounded chunks across pages");
  assert.ok(queries.every(query => query.sql.includes("ORDER BY id ASC") && query.sql.includes("id>?")));
});

test("push target cursor cannot be reused for a different recipient set", async () => {
  const firstId = "aaaa0000-0000-4000-8000-000000000001";
  const secondId = "aaaa0000-0000-4000-8000-000000000002";
  const rows = Array.from({ length: 501 }, (_, index) => ({
    id: "bbbb0000-0000-4000-8000-" + String(index + 1).padStart(12, "0"),
    user_id: firstId,
    subscription: JSON.stringify({ endpoint: "https://push.example.test/" + (index + 1) })
  }));
  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async all() {
              const limit = Number(args[args.length - 1]);
              const afterId = String(args[args.length - 2] || "");
              const recipientIds = new Set(args.slice(0, -2).map(String));
              return {
                results: rows
                  .filter(row => recipientIds.has(row.user_id) && row.id > afterId)
                  .slice(0, limit)
              };
            }
          };
        }
      };
    }
  };
  const page = await getTargetSubscriptionsPage(db, [firstId]);
  assert.equal(page.subscriptions.length, 500);
  assert.ok(page.nextCursor);
  await assert.rejects(
    getTargetSubscriptionsPage(db, [firstId, secondId], page.nextCursor),
    /通知配信対象/
  );
});
