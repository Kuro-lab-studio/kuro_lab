const SUPABASE_URL = "https://cprvpphlfpmiegjiutjn.supabase.co";
const SUPABASE_KEY = "sb_publishable_BYPUfB0lrh26jV8_6ZQnpQ_wfAKOVyn";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ALLOWED_ORIGINS = new Set([
  "https://kurolab.cc.cd",
  "https://www.kurolab.cc.cd",
  "https://admin.kurolab.cc.cd",
  "https://kurosns.cc.cd",
  "https://www.kurosns.cc.cd",
  "https://kuro2.cc.cd",
  "https://www.kuro2.cc.cd"
]);

const KUROLAB_LEGACY_PUSH_ORIGINS = new Set([
  "https://kurolab.cc.cd",
  "https://www.kurolab.cc.cd",
  "https://admin.kurolab.cc.cd"
]);

function pushClickUrl(subscription, targetUrl) {
  const requestedOrigin = String(subscription?.origin || "");
  const origin = ALLOWED_ORIGINS.has(requestedOrigin) ? requestedOrigin : "https://kurolab.cc.cd";
  let path = String(targetUrl || "/kurosns/");
  if (!path.startsWith("/")) path = "/kurosns/";
  if (KUROLAB_LEGACY_PUSH_ORIGINS.has(origin)) {
    if (!path.startsWith("/kurosns/")) path = "/kurosns/";
  } else if (path === "/kurosns/" || path.startsWith("/kurosns/?")) {
    path = path.slice("/kurosns".length) || "/";
  }
  try { return new URL(path, origin).href; }
  catch (_) { return origin + "/"; }
}

class KuroPushError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code || "KURO_PUSH_ERROR";
  }
}

function json(body, status = 200, origin = null) {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Vary": "Origin"
  };
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Headers"] = "authorization, content-type, accept";
    headers["Access-Control-Allow-Methods"] = "POST, OPTIONS";
  }
  return new Response(JSON.stringify(body), { status, headers });
}

function decodeJwtPayload(token) {
  try {
    const part = String(token || "").split(".")[1];
    if (!part) return null;
    const base64 = part.replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(base64 + "=".repeat((4 - base64.length % 4) % 4)));
  } catch (_) {
    return null;
  }
}

async function authenticate(request) {
  const header = request.headers.get("Authorization") || "";
  const token = header.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() || "";
  if (!token || token.length > 8192 || token.split(".").length !== 3) {
    throw new KuroPushError(401, "ログイン状態を確認できません。再ログインしてください。", "AUTH_REQUIRED");
  }
  let user;
  try {
    const response = await fetch(SUPABASE_URL + "/auth/v1/user", {
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: "Bearer " + token,
        Accept: "application/json"
      },
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) throw new KuroPushError(401, "ログイン状態を確認できません。再ログインしてください。", "AUTH_INVALID");
    user = await response.json();
  } catch (error) {
    if (error instanceof KuroPushError) throw error;
    throw new KuroPushError(503, "認証サービスに接続できません。", "AUTH_UNAVAILABLE");
  }
  const claims = decodeJwtPayload(token) || {};
  if (!user || !UUID_RE.test(String(user.id || "")) || user.is_anonymous === true ||
      String(claims.sub || "") !== String(user.id || "") || claims.is_anonymous === true) {
    throw new KuroPushError(401, "KUROアカウントでログインしてください。", "AUTH_INVALID");
  }
  return user;
}

function validateEndpoint(value) {
  const endpoint = String(value || "").trim();
  if (!endpoint || endpoint.length > 2048) {
    throw new KuroPushError(400, "通知登録先が正しくありません。", "INVALID_ENDPOINT");
  }
  let url;
  try { url = new URL(endpoint); } catch (_) {
    throw new KuroPushError(400, "通知登録先が正しくありません。", "INVALID_ENDPOINT");
  }
  const allowedHost = url.hostname === "fcm.googleapis.com" ||
    url.hostname === "web.push.apple.com" ||
    url.hostname.endsWith(".push.services.mozilla.com");
  if (url.protocol !== "https:" || url.username || url.password || url.hash ||
      !allowedHost || (url.port && url.port !== "443")) {
    throw new KuroPushError(400, "対応するHTTPS通知サービスの登録先のみ利用できます。", "INVALID_ENDPOINT");
  }
  return url.href;
}

function normalizeSubscription(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new KuroPushError(400, "通知登録データが正しくありません。", "INVALID_SUBSCRIPTION");
  }
  const endpoint = validateEndpoint(value.endpoint);
  const keys = value.keys && typeof value.keys === "object" ? value.keys : {};
  const p256dh = String(keys.p256dh || "");
  const auth = String(keys.auth || "");
  if (!/^[A-Za-z0-9_-]{16,256}$/.test(p256dh) || !/^[A-Za-z0-9_-]{8,128}$/.test(auth)) {
    throw new KuroPushError(400, "通知登録キーが正しくありません。", "INVALID_SUBSCRIPTION_KEYS");
  }
  const expirationTime = value.expirationTime == null ? null : Number(value.expirationTime);
  if (expirationTime !== null && (!Number.isFinite(expirationTime) || expirationTime < 0)) {
    throw new KuroPushError(400, "通知登録の有効期限が正しくありません。", "INVALID_EXPIRATION");
  }
  const requestedOrigin = String(value.origin || "");
  const origin = ALLOWED_ORIGINS.has(requestedOrigin) ? requestedOrigin : "https://kurolab.cc.cd";
  return {
    endpoint,
    expirationTime,
    origin,
    keys: { p256dh, auth }
  };
}

async function verifyKuroCallBridge(request, rawBody, env, user, event) {
  const timestamp = String(request.headers.get("x-kuro-sns-timestamp") || "");
  const signature = String(request.headers.get("x-kuro-sns-signature") || "").toLowerCase();
  const timestampNumber = Number(timestamp);
  const secret = String(env?.KURO_SNS_NOTIFICATION_SECRET || "");
  if (!secret || !/^[0-9]{10,16}$/.test(timestamp) ||
      !Number.isFinite(timestampNumber) || Math.abs(Date.now() - timestampNumber) > 300000) {
    throw new KuroPushError(401, "通話通知の署名を確認できません。", "CALL_BRIDGE_AUTH_REQUIRED");
  }
  const key = await crypto.subtle.importKey(
    "raw", PUSH_TEXT_ENCODER.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const digest = new Uint8Array(await crypto.subtle.sign(
    "HMAC", key, PUSH_TEXT_ENCODER.encode(timestamp + "." + rawBody)
  ));
  const expected = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
  if (!/^[a-f0-9]{64}$/.test(signature) || signature.length !== expected.length) {
    throw new KuroPushError(401, "通話通知の署名が正しくありません。", "CALL_BRIDGE_SIGNATURE_INVALID");
  }
  let difference = 0;
  for (let index = 0; index < expected.length; index += 1) difference |= expected.charCodeAt(index) ^ signature.charCodeAt(index);
  if (difference !== 0 || String(event?.senderId || "") !== String(user.id)) {
    throw new KuroPushError(401, "通話通知の送信元を確認できません。", "CALL_BRIDGE_SIGNATURE_INVALID");
  }
  const recipientIds = [...new Set(
    (Array.isArray(event?.recipientIds) ? event.recipientIds : [])
      .map(value => String(value || ""))
      .filter(value => UUID_RE.test(value) && value !== String(user.id))
  )].slice(0, 200);
  if (!recipientIds.length) {
    throw new KuroPushError(400, "通話通知の送信先がありません。", "CALL_RECIPIENTS_EMPTY");
  }
  return recipientIds;
}

async function resolveEvent(snsDb, user, event, trustedCallRecipients = null) {
  if (!event || typeof event !== "object" || Array.isArray(event)) {
    throw new KuroPushError(400, "通知イベントが正しくありません。", "INVALID_EVENT");
  }

  if (event.type === "call_invite" || event.type === "call_clear") {
    const callId = String(event.callId || "");
    const conversationId = String(event.conversationId || "");
    const conversationType = String(event.conversationType || "");
    if (!UUID_RE.test(callId) || !UUID_RE.test(conversationId) ||
        !["dm", "group"].includes(conversationType)) {
      throw new KuroPushError(400, "通話通知の情報が正しくありません。", "INVALID_CALL_EVENT");
    }
    if (!Array.isArray(trustedCallRecipients) || !trustedCallRecipients.length) {
      throw new KuroPushError(401, "通話通知は通話サーバーからのみ送信できます。", "CALL_BRIDGE_AUTH_REQUIRED");
    }
    const recipientIds = trustedCallRecipients;
    const fromName = String(event.fromName || "KURO SNSユーザー").trim().slice(0, 60) || "KURO SNSユーザー";
    const fromAvatar = String(event.fromAvatar || "").trim().slice(0, 2048);
    const fromAgoraUid = Number(event.fromAgoraUid) || 0;
    const tag = "kuro-call-" + callId;
    const callUrlParams = new URLSearchParams({
      call: callId,
      conversationType,
      conversationId,
      fromName,
      mode: event.mode === "video" ? "video" : "audio"
    });
    if (fromAvatar) callUrlParams.set("fromAvatar", fromAvatar);
    if (Number.isSafeInteger(fromAgoraUid) && fromAgoraUid > 0) callUrlParams.set("fromAgoraUid", String(fromAgoraUid));
    const url = "/kurosns/?" + callUrlParams.toString();
    if (event.type === "call_clear") {
      return { recipientIds, title: "KURO", message: "", tag: "kuro-call-clear-" + callId, closeTag: tag, url: "/kurosns/" };
    }
    return {
      recipientIds,
      title: fromName + "さんから着信",
      message: event.mode === "video" ? "ビデオ通話の着信があります" : "音声通話の着信があります",
      tag,
      url
    };
  }

  if (event.type === "test") {
    return {
      recipientIds: [user.id],
      title: "KURO",
      message: "KUROのプッシュ通知テストだよ",
      tag: "kuro-push-test-" + Date.now()
    };
  }

  const groupMessageId = typeof event.groupMessageId === "string" ? event.groupMessageId : "";
  if (groupMessageId) {
    if (!UUID_RE.test(groupMessageId)) throw new KuroPushError(400, "グループメッセージIDが正しくありません。", "INVALID_MESSAGE_ID");
    const message = await snsDb.prepare(
      "SELECT id,group_id,sender_id,content FROM group_chat_messages WHERE id=? LIMIT 1"
    ).bind(groupMessageId).first();
    if (!message || message.sender_id !== user.id) {
      throw new KuroPushError(403, "自分が送信したグループメッセージを確認できません。", "GROUP_MESSAGE_FORBIDDEN");
    }
    const members = await snsDb.prepare(
      "SELECT user_id FROM group_chat_members WHERE group_id=? LIMIT 200"
    ).bind(message.group_id).all();
    const mentions = await snsDb.prepare(
      "SELECT mentioned_user_id FROM group_chat_mentions WHERE message_id=? AND group_id=? LIMIT 200"
    ).bind(groupMessageId, message.group_id).all();
    const mentionedIds = [...new Set((mentions?.results || []).map(row => String(row.mentioned_user_id)).filter(id => id && id !== user.id))];
    const memberIds = [...new Set((members?.results || []).map(row => String(row.user_id)).filter(Boolean))];
    if (!memberIds.includes(user.id)) {
      throw new KuroPushError(403, "グループへの参加を確認できません。", "GROUP_MEMBERSHIP_REQUIRED");
    }
    const group = await snsDb.prepare("SELECT name FROM group_conversations WHERE id=? LIMIT 1")
      .bind(message.group_id).first();
    return {
      recipientIds: memberIds.filter(id => id !== user.id && !mentionedIds.includes(id)),
      title: group?.name ? String(group.name).slice(0, 80) : "KURO グループチャット",
      message: String(message.content || "新しいグループメッセージが届いたよ").slice(0, 160),
      tag: "kuro-group-" + message.group_id
    };
  }

  const messageId = typeof event.messageId === "string" ? event.messageId : "";
  if (messageId) {
    if (!UUID_RE.test(messageId)) throw new KuroPushError(400, "メッセージIDが正しくありません。", "INVALID_MESSAGE_ID");
    const message = await snsDb.prepare(
      "SELECT id,conversation_id,sender_id,content FROM chat_messages WHERE id=? LIMIT 1"
    ).bind(messageId).first();
    // Some legacy clients submit a group message's ID in messageId instead of
    // groupMessageId. Resolve it against the group table without relaxing ownership.
    if (!message) {
      const groupMessage = await snsDb.prepare(
        "SELECT id,group_id,sender_id,content FROM group_chat_messages WHERE id=? LIMIT 1"
      ).bind(messageId).first();
      if (groupMessage) {
        if (String(groupMessage.sender_id) !== String(user.id)) {
          throw new KuroPushError(403, "自分が送信したグループメッセージを確認できません。", "GROUP_MESSAGE_FORBIDDEN");
        }
        const members = await snsDb.prepare(
          "SELECT user_id FROM group_chat_members WHERE group_id=? LIMIT 200"
        ).bind(groupMessage.group_id).all();
        const memberIds = [...new Set((members?.results || []).map(row => String(row.user_id)).filter(Boolean))];
        if (!memberIds.includes(String(user.id))) {
          throw new KuroPushError(403, "グループへの参加を確認できません。", "GROUP_MEMBERSHIP_REQUIRED");
        }
        const group = await snsDb.prepare("SELECT name FROM group_conversations WHERE id=? LIMIT 1")
          .bind(groupMessage.group_id).first();
        return {
          recipientIds: memberIds.filter(id => id !== String(user.id)),
          title: group?.name ? String(group.name).slice(0, 80) : "KURO グループチャット",
          message: String(groupMessage.content || "新しいグループメッセージが届いたよ").slice(0, 160),
          tag: "kuro-group-" + groupMessage.group_id
        };
      }
      throw new KuroPushError(403, "自分が送信したメッセージを確認できません。", "MESSAGE_FORBIDDEN");
    }
    if (String(message.sender_id) !== String(user.id)) {
      throw new KuroPushError(403, "自分が送信したメッセージを確認できません。", "MESSAGE_FORBIDDEN");
    }
    const conversation = await snsDb.prepare(
      "SELECT user_a,user_b FROM chat_conversations WHERE id=? LIMIT 1"
    ).bind(message.conversation_id).first();
    if (!conversation || ![conversation.user_a, conversation.user_b].includes(user.id)) {
      throw new KuroPushError(403, "チャットへの参加を確認できません。", "CONVERSATION_FORBIDDEN");
    }
    const recipientId = conversation.user_a === user.id ? conversation.user_b : conversation.user_a;
    return {
      recipientIds: [String(recipientId)],
      title: "KURO",
      message: String(message.content || "新しいメッセージが届いたよ").slice(0, 160),
      tag: "kuro-message-" + message.conversation_id
    };
  }

  const replyId = typeof event.replyId === "string" ? event.replyId : "";
  if (replyId) {
    if (!UUID_RE.test(replyId)) throw new KuroPushError(400, "返信IDが正しくありません。", "INVALID_REPLY_ID");
    const reply = await snsDb.prepare(
      "SELECT id,post_id,user_id,content FROM post_replies WHERE id=? LIMIT 1"
    ).bind(replyId).first();
    if (!reply || reply.user_id !== user.id) {
      throw new KuroPushError(403, "自分が送信した返信を確認できません。", "REPLY_FORBIDDEN");
    }
    const post = await snsDb.prepare("SELECT id,user_id FROM posts WHERE id=? LIMIT 1")
      .bind(reply.post_id).first();
    if (!post || post.user_id === user.id) {
      return { recipientIds: [], title: "KURO", message: "新しい返信があります", tag: "kuro-reply-" + reply.post_id };
    }
    return {
      recipientIds: [String(post.user_id)],
      title: "KURO",
      message: ("あなたの投稿に返信しました: " + String(reply.content || "返信が届きました")).slice(0, 160),
      tag: "kuro-reply-" + reply.post_id
    };
  }

  const notificationId = typeof event.notificationId === "string" ? event.notificationId : "";
  if (notificationId) {
    if (!UUID_RE.test(notificationId)) throw new KuroPushError(400, "通知IDが正しくありません。", "INVALID_NOTIFICATION_ID");
    const notification = await snsDb.prepare(
      "SELECT id,recipient_id,actor_id,type,group_id,message_id,notification_details FROM notifications WHERE id=? LIMIT 1"
    ).bind(notificationId).first();
    if (!notification || notification.actor_id !== user.id) {
      throw new KuroPushError(403, "通知の送信元を確認できません。", "NOTIFICATION_FORBIDDEN");
    }
    if (!UUID_RE.test(String(notification.recipient_id || "")) || notification.recipient_id === user.id) {
      return { recipientIds: [], title: "KURO", message: "新しい通知があります", tag: "kuro-notification-" + notificationId };
    }
    const kind = String(notification.type || "").toLowerCase();
    const labels = {
      mention: "あなたがメンションされました",
      community_mention: "コミュニティでメンションされました",
      community_message: "コミュニティに新しいメッセージがあります",
      community_reply: "コミュニティに新しい返信があります",
      community_invite: "コミュニティへの招待が届きました",
      group_invite: "グループチャットへの招待が届きました",
      invite: "招待が届きました",
      system: "KUROからお知らせがあります",
      announcement: "新しいお知らせがあります",
      reply: "あなたの投稿に返信がありました",
      like: "あなたの投稿にいいねしました",
      follow: "あなたをフォローしました",
      follow_back: "フォローがありました",
      message: "新しいメッセージが届きました"
    };
    let details = {};
    try {
      details = notification.notification_details ? JSON.parse(notification.notification_details) : {};
      if (!details || typeof details !== "object" || Array.isArray(details)) details = {};
    } catch (_) { details = {}; }
    const group = notification.group_id
      ? await snsDb.prepare("SELECT name FROM group_conversations WHERE id=? LIMIT 1").bind(notification.group_id).first()
      : null;
    const preview = typeof details.message === "string" ? details.message : "";
    return {
      recipientIds: [String(notification.recipient_id)],
      title: group?.name ? String(group.name).slice(0, 80) : "KURO",
      message: (preview || labels[kind] || "新しい通知が届きました").slice(0, 160),
      tag: "kuro-notification-" + notificationId,
      url: "/kurosns/?notification=" + encodeURIComponent(notificationId)
    };
  }

  const groupMentionMessageId = typeof event.groupMentionMessageId === "string" ? event.groupMentionMessageId : "";
  if (groupMentionMessageId) {
    if (!UUID_RE.test(groupMentionMessageId)) throw new KuroPushError(400, "メッセージIDが正しくありません。", "INVALID_MESSAGE_ID");
    const message = await snsDb.prepare(
      "SELECT id,group_id,sender_id,content FROM group_chat_messages WHERE id=? LIMIT 1"
    ).bind(groupMentionMessageId).first();
    if (!message || message.sender_id !== user.id) {
      throw new KuroPushError(403, "メンション元のメッセージを確認できません。", "GROUP_MENTION_FORBIDDEN");
    }
    const mentions = await snsDb.prepare(
      "SELECT m.mentioned_user_id FROM group_chat_mentions m INNER JOIN group_chat_members g ON g.group_id=m.group_id AND g.user_id=m.mentioned_user_id WHERE m.message_id=? AND m.group_id=? LIMIT 200"
    ).bind(groupMentionMessageId, message.group_id).all();
    const recipientIds = [...new Set((mentions?.results || []).map(row => String(row.mentioned_user_id)).filter(id => UUID_RE.test(id) && id !== user.id))];
    const group = await snsDb.prepare("SELECT name FROM group_conversations WHERE id=? LIMIT 1")
      .bind(message.group_id).first();
    return {
      recipientIds,
      title: group?.name ? String(group.name).slice(0, 80) : "KURO グループチャット",
      message: ("あなたがメンションされました: " + String(message.content || "メッセージでメンションされました")).slice(0, 160),
      tag: "kuro-group-mention-" + groupMentionMessageId,
      url: "/kurosns/?group=" + encodeURIComponent(message.group_id)
    };
  }

  const targetId = typeof event.targetUserId === "string" ? event.targetUserId : "";
  const type = event.type === "like" ? "like" : event.type === "follow" ? "follow" : "";
  if (!UUID_RE.test(targetId) || targetId === user.id || !type) {
    throw new KuroPushError(400, "通知イベントの対象が正しくありません。", "INVALID_NOTIFICATION");
  }

  if (type === "follow") {
    const follow = await snsDb.prepare(
      "SELECT follower_id FROM follows WHERE follower_id=? AND following_id=? LIMIT 1"
    ).bind(user.id, targetId).first();
    if (!follow) throw new KuroPushError(403, "フォロー操作を確認できません。", "FOLLOW_NOT_FOUND");
    return {
      recipientIds: [targetId],
      title: "KURO",
      message: "あなたをフォローしました",
      tag: "kuro-follow-" + user.id
    };
  }

  const postId = typeof event.postId === "string" ? event.postId : "";
  if (!UUID_RE.test(postId)) throw new KuroPushError(400, "投稿IDが正しくありません。", "INVALID_POST_ID");
  const post = await snsDb.prepare("SELECT id,user_id FROM posts WHERE id=? LIMIT 1").bind(postId).first();
  if (!post || post.user_id !== targetId) {
    throw new KuroPushError(403, "投稿の通知先を確認できません。", "POST_RECIPIENT_MISMATCH");
  }
  const like = await snsDb.prepare(
    "SELECT post_id FROM post_likes WHERE post_id=? AND user_id=? LIMIT 1"
  ).bind(postId, user.id).first();
  if (!like) throw new KuroPushError(403, "いいね操作を確認できません。", "LIKE_NOT_FOUND");
  return {
    recipientIds: [targetId],
    title: "KURO",
    message: "あなたの投稿にいいねしました",
    tag: "kuro-like-" + user.id
  };
}

export function shouldAutoPushKuroSnsNotification(type, groupId = null) {
  const value = String(type || "").toLowerCase();
  return [
    "follow", "follow_back", "like", "reply", "message", "mention",
    "community", "community_mention", "community_message", "community_reply",
    "community_invite", "group_invite", "invite", "system", "announcement"
  ].includes(value) && (value !== "mention" || !groupId);
}

const PUSH_TARGET_RECIPIENT_CHUNK = 100;
const PUSH_TARGET_PAGE_SIZE = 500;

async function pushTargetRecipientFingerprint(ids) {
  const bytes = new TextEncoder().encode(ids.join(","));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest.slice(0, 16), byte => byte.toString(16).padStart(2, "0")).join("");
}

function encodePushTargetCursor(value) {
  return btoa(JSON.stringify(value)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/g, "");
}

function decodePushTargetCursor(value) {
  const raw = String(value || "");
  if (!raw) return null;
  if (!/^[A-Za-z0-9_-]{1,2048}$/.test(raw)) {
    throw new KuroPushError(400, "通知配信カーソルが正しくありません。", "INVALID_PUSH_CURSOR");
  }
  try {
    const base64 = raw.replace(/-/g, "+").replace(/_/g, "/");
    const json = atob(base64 + "=".repeat((4 - base64.length % 4) % 4));
    const parsed = JSON.parse(json);
    if (!parsed || !Number.isInteger(parsed.chunk) || parsed.chunk < 0 ||
        typeof parsed.lastId !== "string" || (parsed.lastId && !UUID_RE.test(parsed.lastId)) ||
        typeof parsed.fingerprint !== "string") throw new Error("Invalid cursor fields");
    return parsed;
  } catch (_) {
    throw new KuroPushError(400, "通知配信カーソルが正しくありません。", "INVALID_PUSH_CURSOR");
  }
}

export async function getTargetSubscriptionsPage(db, recipientIds, cursorValue = null) {
  if (!db || typeof db.prepare !== "function") {
    throw new KuroPushError(503, "通知データベースに接続できません。", "D1_UNAVAILABLE");
  }
  const ids = [...new Set((recipientIds || []).map(String).filter(id => UUID_RE.test(id)))].sort();
  if (!ids.length) return { subscriptions: [], nextCursor: null };
  const chunks = [];
  for (let index = 0; index < ids.length; index += PUSH_TARGET_RECIPIENT_CHUNK) {
    chunks.push(ids.slice(index, index + PUSH_TARGET_RECIPIENT_CHUNK));
  }
  const fingerprint = await pushTargetRecipientFingerprint(ids);
  const cursor = decodePushTargetCursor(cursorValue);
  if (cursor && (cursor.chunk >= chunks.length || cursor.fingerprint !== fingerprint)) {
    throw new KuroPushError(400, "通知配信対象が前回と一致しません。最初から再試行してください。", "PUSH_CURSOR_SCOPE_MISMATCH");
  }

  const subscriptions = [];
  let scanned = 0;
  for (let chunkIndex = cursor?.chunk || 0; chunkIndex < chunks.length; chunkIndex += 1) {
    const chunk = chunks[chunkIndex];
    const remaining = PUSH_TARGET_PAGE_SIZE - scanned;
    const placeholders = chunk.map(() => "?").join(",");
    const lastId = chunkIndex === (cursor?.chunk || 0) ? (cursor?.lastId || "") : "";
    const result = await db.prepare(
      "SELECT id,user_id,subscription FROM push_subscriptions WHERE user_id IN (" + placeholders + ") AND id>? ORDER BY id ASC LIMIT ?"
    ).bind(...chunk, lastId, remaining + 1).all();
    const rows = Array.isArray(result?.results) ? result.results : [];
    const hasExtra = rows.length > remaining;
    const consumed = hasExtra ? rows.slice(0, remaining) : rows;
    for (const row of consumed) {
      try {
        const subscription = JSON.parse(String(row.subscription || ""));
        if (!subscription || typeof subscription.endpoint !== "string") continue;
        subscriptions.push({ id: String(row.id), user_id: String(row.user_id), subscription });
      } catch (_) {}
    }
    scanned += consumed.length;
    if (hasExtra) {
      return {
        subscriptions,
        nextCursor: encodePushTargetCursor({
          chunk: chunkIndex,
          lastId: String(consumed[consumed.length - 1]?.id || lastId),
          fingerprint
        })
      };
    }
    if (scanned >= PUSH_TARGET_PAGE_SIZE) {
      if (chunkIndex + 1 < chunks.length) {
        return {
          subscriptions,
          nextCursor: encodePushTargetCursor({ chunk: chunkIndex + 1, lastId: "", fingerprint })
        };
      }
      return { subscriptions, nextCursor: null };
    }
  }
  return { subscriptions, nextCursor: null };
}

async function prunePushSubscriptionPairs(db, pairs) {
  const valid = [...new Map((pairs || [])
    .filter(row => row && UUID_RE.test(String(row.id || "")) && UUID_RE.test(String(row.user_id || "")))
    .map(row => [String(row.id) + ":" + String(row.user_id), { id: String(row.id), user_id: String(row.user_id) }])).values()];
  let deleted = 0;
  for (let index = 0; index < valid.length; index += 50) {
    const chunk = valid.slice(index, index + 50);
    if (!chunk.length) continue;
    const clause = chunk.map(() => "(id=? AND user_id=?)").join(" OR ");
    const result = await db.prepare("DELETE FROM push_subscriptions WHERE " + clause)
      .bind(...chunk.flatMap(row => [row.id, row.user_id])).run();
    deleted += Number(result?.meta?.changes) || 0;
  }
  return deleted;
}

export async function sendKuroD1PushForNotification(env, row) {
  const db = env?.KURO_BACKEND_DB;
  const recipientId = String(row?.recipient_id || "");
  const notificationId = String(row?.id || "");
  if (!db || !UUID_RE.test(recipientId) || !UUID_RE.test(notificationId)) {
    return { sent: 0, registered: 0, skipped: "invalid_notification" };
  }

  const kind = String(row?.type || "").toLowerCase();
  const labels = {
    mention: "あなたがメンションされました",
    community: "コミュニティに新しい通知があります",
    community_mention: "コミュニティでメンションされました",
    community_message: "コミュニティに新しいメッセージがあります",
    community_reply: "コミュニティに新しい返信があります",
    community_invite: "コミュニティへの招待が届きました",
    group_invite: "グループチャットへの招待が届きました",
    invite: "招待が届きました",
    system: "KUROからお知らせがあります",
    announcement: "新しいお知らせがあります",
    follow: "あなたをフォローしました",
    follow_back: "フォローがありました",
    like: "あなたの投稿にいいねしました",
    reply: "あなたの投稿に返信がありました",
    message: "新しいメッセージが届きました"
  };
  let details = {};
  try {
    details = typeof row.notification_details === "string"
      ? JSON.parse(row.notification_details)
      : (row.notification_details || {});
    if (!details || typeof details !== "object" || Array.isArray(details)) details = {};
  } catch (_) { details = {}; }
  let title = "KURO";
  if (row.group_id && env?.KURO_SNS_DB) {
    const group = await env.KURO_SNS_DB.prepare("SELECT name FROM group_conversations WHERE id=? LIMIT 1")
      .bind(String(row.group_id)).first().catch(() => null);
    if (group?.name) title = String(group.name).slice(0, 80);
  }
  const body = String(details.message || labels[kind] || "新しい通知が届きました").slice(0, 160);

  let cursor = null;
  let registered = 0, sent = 0, failed = 0, pruned = 0;
  const failureStatusCodes = [];
  let vapidReady = false;
  do {
    const page = await getTargetSubscriptionsPage(db, [recipientId], cursor);
    if (page.subscriptions.length) {
      if (!vapidReady) {
        getVapidConfig(env);
        vapidReady = true;
      }
      const results = await mapWithConcurrency(page.subscriptions, 20, async subscription => {
        try {
          const payload = JSON.stringify({
            title,
            body,
            url: pushClickUrl(subscription.subscription, "/kurosns/?notification=" + encodeURIComponent(notificationId)),
            tag: "kuro-notification-" + notificationId
          });
          await sendWebPush(subscription.subscription, payload, env);
          return { id: subscription.id, user_id: subscription.user_id, ok: true, stale: false };
        } catch (error) {
          const statusCode = Number(error?.statusCode) || 0;
          console.warn("[kuro-push] notification bridge delivery failed", { statusCode, type: kind });
          return { id: subscription.id, user_id: subscription.user_id, ok: false, statusCode, stale: statusCode === 404 || statusCode === 410 };
        }
      });
      registered += results.length;
      sent += results.filter(result => result.ok).length;
      const failedResults = results.filter(result => !result.ok && !result.stale);
      failed += failedResults.length;
      for (const result of failedResults) if (failureStatusCodes.length < 10) failureStatusCodes.push(Number(result.statusCode) || 0);
      const stalePairs = results.filter(result => !result.ok && result.stale);
      if (stalePairs.length) pruned += await prunePushSubscriptionPairs(db, stalePairs);
    }
    cursor = page.nextCursor;
  } while (cursor);

  if (!registered) return { sent: 0, registered: 0, skipped: "no_subscription" };
  return { sent, registered, failed, failureStatusCodes, pruned };
}

const PUSH_TEXT_ENCODER = new TextEncoder();

function base64UrlToBytes(value) {
  const input = String(value || "").trim();
  if (!/^[A-Za-z0-9_-]+$/.test(input)) throw new Error("Invalid base64url value");
  const base64 = input.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - base64.length % 4) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function bytesToBase64Url(value) {
  const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function deriveVapidPublicKey(privateKey) {
  const scalarBytes = base64UrlToBytes(privateKey);
  if (scalarBytes.length !== 32) throw new Error("Invalid VAPID private key");
  let scalar = 0n;
  for (const byte of scalarBytes) scalar = (scalar << 8n) | BigInt(byte);
  const p = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn;
  const n = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
  if (scalar <= 0n || scalar >= n) throw new Error("Invalid VAPID private scalar");
  const mod = value => ((value % p) + p) % p;
  const pow = (base, exponent) => {
    let result = 1n, value = mod(base), power = exponent;
    while (power > 0n) {
      if (power & 1n) result = mod(result * value);
      value = mod(value * value);
      power >>= 1n;
    }
    return result;
  };
  const inv = value => pow(value, p - 2n);
  const add = (left, right) => {
    if (!left) return right;
    if (!right) return left;
    if (left.x === right.x && mod(left.y + right.y) === 0n) return null;
    const slope = left.x === right.x && left.y === right.y
      ? mod((3n * left.x * left.x - 3n) * inv(2n * left.y))
      : mod((right.y - left.y) * inv(right.x - left.x));
    const x = mod(slope * slope - left.x - right.x);
    return { x, y: mod(slope * (left.x - x) - left.y) };
  };
  const generator = {
    x: 0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296n,
    y: 0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5n
  };
  let result = null, point = generator, remaining = scalar;
  while (remaining > 0n) {
    if (remaining & 1n) result = add(result, point);
    point = add(point, point);
    remaining >>= 1n;
  }
  if (!result) throw new Error("VAPID public key derivation failed");
  const toBytes = value => {
    const out = new Uint8Array(32);
    let current = value;
    for (let index = 31; index >= 0; index -= 1) {
      out[index] = Number(current & 255n);
      current >>= 8n;
    }
    return out;
  };
  const publicBytes = new Uint8Array(65);
  publicBytes[0] = 4;
  publicBytes.set(toBytes(result.x), 1);
  publicBytes.set(toBytes(result.y), 33);
  return bytesToBase64Url(publicBytes);
}

function concatBytes() {
  const arrays = Array.from(arguments);
  const total = arrays.reduce((sum, value) => sum + value.length, 0);
  const output = new Uint8Array(total);
  let offset = 0;
  for (const value of arrays) {
    output.set(value, offset);
    offset += value.length;
  }
  return output;
}

async function hmacSha256(keyBytes, messageBytes) {
  const key = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, messageBytes));
}

async function hkdfExtract(salt, inputKeyMaterial) {
  return hmacSha256(salt, inputKeyMaterial);
}

async function hkdfExpand(pseudorandomKey, info, length) {
  const blocks = [];
  let previous = new Uint8Array(0);
  let produced = 0;
  for (let counter = 1; produced < length; counter += 1) {
    if (counter > 255) throw new Error("HKDF output is too long");
    previous = await hmacSha256(
      pseudorandomKey,
      concatBytes(previous, info, new Uint8Array([counter]))
    );
    blocks.push(previous);
    produced += previous.length;
  }
  return concatBytes.apply(null, blocks).slice(0, length);
}

function getVapidConfig(env) {
  const privateKey = String(env?.VAPID_PRIVATE_KEY || "").trim();
  let publicKey = String(env?.VAPID_PUBLIC_KEY || "").trim();
  if (!publicKey && privateKey) publicKey = deriveVapidPublicKey(privateKey);
  const subject = String(env?.VAPID_SUBJECT || "").trim();
  if (!publicKey || !privateKey || !subject) {
    throw new KuroPushError(503, "CloudflareのVAPID設定が不足しています。", "VAPID_CONFIG_MISSING");
  }
  let subjectUrl;
  try { subjectUrl = new URL(subject); } catch (_) {
    throw new KuroPushError(503, "VAPID_SUBJECTの形式が正しくありません。", "VAPID_SUBJECT_INVALID");
  }
  if (subjectUrl.protocol !== "mailto:" && subjectUrl.protocol !== "https:") {
    throw new KuroPushError(503, "VAPID_SUBJECTはmailtoまたはHTTPSで設定してください。", "VAPID_SUBJECT_INVALID");
  }
  let publicBytes;
  let privateBytes;
  try {
    publicBytes = base64UrlToBytes(publicKey);
    privateBytes = base64UrlToBytes(privateKey);
  } catch (_) {
    throw new KuroPushError(503, "VAPID鍵の形式が正しくありません。", "VAPID_KEY_INVALID");
  }
  if (publicBytes.length !== 65 || publicBytes[0] !== 4 || privateBytes.length !== 32) {
    throw new KuroPushError(503, "VAPID鍵の長さが正しくありません。", "VAPID_KEY_INVALID");
  }
  return { publicKey, privateKey, subject, publicBytes, privateBytes };
}

export async function createVapidJwt(endpoint, env, now = Date.now()) {
  const config = getVapidConfig(env);
  const audience = new URL(validateEndpoint(endpoint)).origin;
  const jwk = {
    kty: "EC",
    crv: "P-256",
    x: bytesToBase64Url(config.publicBytes.slice(1, 33)),
    y: bytesToBase64Url(config.publicBytes.slice(33, 65)),
    d: bytesToBase64Url(config.privateBytes),
    ext: true,
    key_ops: ["sign"]
  };
  let key;
  try {
    key = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign"]
    );
  } catch (_) {
    throw new KuroPushError(503, "CloudflareのVAPID公開鍵と秘密鍵が一致しません。", "VAPID_KEY_MISMATCH");
  }
  const header = bytesToBase64Url(PUSH_TEXT_ENCODER.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const payload = bytesToBase64Url(PUSH_TEXT_ENCODER.encode(JSON.stringify({
    aud: audience,
    exp: Math.floor(now / 1000) + 12 * 60 * 60,
    sub: config.subject
  })));
  const signingInput = header + "." + payload;
  const signature = new Uint8Array(await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    PUSH_TEXT_ENCODER.encode(signingInput)
  ));
  if (signature.length !== 64) {
    throw new KuroPushError(503, "Web Cryptoの署名形式を確認できません。", "VAPID_SIGNATURE_INVALID");
  }
  const publicVerifyKey = await crypto.subtle.importKey(
    "raw",
    config.publicBytes,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"]
  );
  const keyPairMatches = await crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    publicVerifyKey,
    signature,
    PUSH_TEXT_ENCODER.encode(signingInput)
  );
  if (!keyPairMatches) {
    throw new KuroPushError(503, "CloudflareのVAPID公開鍵と秘密鍵が一致しません。", "VAPID_KEY_MISMATCH");
  }
  return signingInput + "." + bytesToBase64Url(signature);
}

export async function encryptWebPushPayload(subscription, payloadText) {
  const keys = subscription?.keys && typeof subscription.keys === "object" ? subscription.keys : {};
  const receiverPublicKey = base64UrlToBytes(keys.p256dh);
  const authSecret = base64UrlToBytes(keys.auth);
  if (receiverPublicKey.length !== 65 || receiverPublicKey[0] !== 4 || authSecret.length !== 16) {
    throw new Error("Push subscription encryption keys are invalid");
  }

  const receiverKey = await crypto.subtle.importKey(
    "raw",
    receiverPublicKey,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    []
  );
  const senderPair = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"]
  );
  const senderPublicKey = new Uint8Array(await crypto.subtle.exportKey("raw", senderPair.publicKey));
  const sharedSecret = new Uint8Array(await crypto.subtle.deriveBits(
    { name: "ECDH", public: receiverKey },
    senderPair.privateKey,
    256
  ));

  const keyInfo = concatBytes(
    PUSH_TEXT_ENCODER.encode("WebPush: info\0"),
    receiverPublicKey,
    senderPublicKey
  );
  const inputKeyMaterial = await hkdfExpand(
    await hkdfExtract(authSecret, sharedSecret),
    keyInfo,
    32
  );
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const pseudorandomKey = await hkdfExtract(salt, inputKeyMaterial);
  const contentEncryptionKey = await hkdfExpand(
    pseudorandomKey,
    PUSH_TEXT_ENCODER.encode("Content-Encoding: aes128gcm\0"),
    16
  );
  const nonce = await hkdfExpand(
    pseudorandomKey,
    PUSH_TEXT_ENCODER.encode("Content-Encoding: nonce\0"),
    12
  );

  const message = PUSH_TEXT_ENCODER.encode(String(payloadText || ""));
  const plaintext = concatBytes(message, new Uint8Array([2]));
  const aesKey = await crypto.subtle.importKey(
    "raw",
    contentEncryptionKey,
    { name: "AES-GCM" },
    false,
    ["encrypt"]
  );
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: nonce, tagLength: 128 },
    aesKey,
    plaintext
  ));
  const recordSize = 4096;
  if (ciphertext.length > recordSize) throw new Error("Push payload exceeds the Web Push record limit");

  const recordHeader = concatBytes(
    salt,
    new Uint8Array([0, 0, 16, 0]),
    new Uint8Array([senderPublicKey.length]),
    senderPublicKey
  );
  return concatBytes(recordHeader, ciphertext);
}

export async function sendWebPush(subscription, payloadText, env, fetcher = fetch) {
  const endpoint = validateEndpoint(subscription?.endpoint);
  const config = getVapidConfig(env);
  const token = await createVapidJwt(endpoint, env);
  const encryptedBody = await encryptWebPushPayload(subscription, payloadText);
  const response = await fetcher(endpoint, {
    method: "POST",
    headers: {
      "Authorization": "vapid t=" + token + ", k=" + config.publicKey,
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      "TTL": "86400",
      "Urgency": "normal"
    },
    body: encryptedBody,
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) {
    const error = new Error("Push service returned HTTP " + response.status);
    error.statusCode = response.status;
    throw error;
  }
  return response.status;
}

async function mapWithConcurrency(items, concurrency, mapper) {
  const output = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      output[index] = await mapper(items[index], index);
    }
  });
  await Promise.all(workers);
  return output;
}

export async function handleKuroD1Push(request, env) {
  const origin = request.headers.get("Origin");
  if (request.method === "GET") {
    try {
      const config = getVapidConfig(env);
      return json({ success: true, publicKey: config.publicKey }, 200, origin);
    } catch (error) {
      return json({ error: { message: error?.message || "VAPID設定を読み込めません。", code: error?.code || "VAPID_CONFIG_MISSING" } }, 503, origin);
    }
  }
  if (request.method === "OPTIONS") {
    if (origin && !ALLOWED_ORIGINS.has(origin)) return new Response(null, { status: 403 });
    const headers = new Headers({
      "Cache-Control": "no-store",
      "Vary": "Origin",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "authorization, content-type, accept",
      "Access-Control-Max-Age": "86400"
    });
    if (origin && ALLOWED_ORIGINS.has(origin)) headers.set("Access-Control-Allow-Origin", origin);
    return new Response(null, { status: 204, headers });
  }
  if (origin && !ALLOWED_ORIGINS.has(origin)) {
    return json({ error: { message: "Origin not allowed", code: "ORIGIN_NOT_ALLOWED" } }, 403, origin);
  }
  if (request.method !== "POST") {
    return json({ error: { message: "POST required", code: "METHOD_NOT_ALLOWED" } }, 405, origin);
  }

  try {
    const user = await authenticate(request);
    const rawBody = await request.text();
    if (new TextEncoder().encode(rawBody).byteLength > 32768) {
      throw new KuroPushError(413, "リクエストが大きすぎます。", "REQUEST_TOO_LARGE");
    }
    let body;
    try { body = rawBody ? JSON.parse(rawBody) : {}; }
    catch (_) { throw new KuroPushError(400, "JSONが正しくありません。", "INVALID_JSON"); }

    const db = env?.KURO_BACKEND_DB;
    const snsDb = env?.KURO_SNS_DB;
    if (!db || !snsDb) throw new KuroPushError(503, "Cloudflare D1に接続できません。", "D1_UNAVAILABLE");
    const action = String(body?.action || "");
    let trustedCallRecipients = null;
    if (body?.event?.type === "call_invite" || body?.event?.type === "call_clear") {
      trustedCallRecipients = await verifyKuroCallBridge(request, rawBody, env, user, body.event);
    }

    if (action === "upsert") {
      const subscription = normalizeSubscription(body.subscription);
      const now = new Date().toISOString();
      const result = await db.prepare(
        "INSERT INTO push_subscriptions (id,user_id,endpoint,subscription,created_at,updated_at) " +
        "VALUES (?,?,?,?,?,?) " +
        "ON CONFLICT(endpoint) DO UPDATE SET subscription=excluded.subscription,updated_at=excluded.updated_at " +
        "WHERE push_subscriptions.user_id=excluded.user_id"
      ).bind(
        crypto.randomUUID(), user.id, subscription.endpoint, JSON.stringify(subscription), now, now
      ).run();
      if (Number(result?.meta?.changes) < 1) {
        throw new KuroPushError(409, "この端末の通知登録は別のアカウントに紐づいています。", "ENDPOINT_ALREADY_REGISTERED");
      }
      return json({ success: true, source: "cloudflare-d1" }, 200, origin);
    }

    if (action === "delete") {
      const endpoint = validateEndpoint(body.endpoint);
      const result = await db.prepare(
        "DELETE FROM push_subscriptions WHERE user_id=? AND endpoint=?"
      ).bind(user.id, endpoint).run();
      return json({ success: true, deleted: Number(result?.meta?.changes) || 0, source: "cloudflare-d1" }, 200, origin);
    }


    if (action === "send") {
      // Chat messages are committed to the primary KURO SNS databases, which
      // already emit their push event server-side. Ignore legacy browser pushes
      // that send a message ID to this mirrored KURO LAB database.
      const chatMessageEvent = body?.event && typeof body.event === "object" &&
        (typeof body.event.messageId === "string" && body.event.messageId ||
         typeof body.event.groupMessageId === "string" && body.event.groupMessageId);
      if (chatMessageEvent) {
        return json({
          success: true, sent: 0, registered: 0, failures: [], pruned: 0,
          skipped: "chat_push_server_authoritative",
          source: "cloudflare-worker"
        }, 200, origin);
      }
      const resolved = await resolveEvent(snsDb, user, body.event, trustedCallRecipients);
      const title = String(resolved.title || "KURO").slice(0, 80);
      const message = String(resolved.message || "新しい通知が届きました").slice(0, 160);
      const tag = String(resolved.tag || "kuro-notification").slice(0, 120);
      let cursor = null;
      let registered = 0, sent = 0, failed = 0, pruned = 0;
      const failures = [];
      let vapidReady = false;
      do {
        const currentPage = await getTargetSubscriptionsPage(db, resolved.recipientIds, cursor);
        if (currentPage.subscriptions.length) {
          if (!vapidReady) {
            getVapidConfig(env);
            vapidReady = true;
          }
          const results = await mapWithConcurrency(currentPage.subscriptions, 20, async row => {
            try {
              const payload = JSON.stringify({
                title,
                body: message,
                tag,
                url: pushClickUrl(row.subscription, resolved.url || "/kurosns/"),
                ...(resolved.closeTag ? { closeTag: String(resolved.closeTag).slice(0, 120) } : {})
              });
              await sendWebPush(row.subscription, payload, env);
              return { id: String(row.id), user_id: String(row.user_id), ok: true, statusCode: null, stale: false };
            } catch (error) {
              const statusCode = Number(error?.statusCode) || 0;
              console.warn("[kuro-push] delivery failed", { statusCode });
              return { id: String(row.id), user_id: String(row.user_id), ok: false, statusCode, stale: statusCode === 404 || statusCode === 410 };
            }
          });
          registered += results.length;
          sent += results.filter(result => result.ok).length;
          const failedResults = results.filter(result => !result.ok);
          failed += failedResults.length;
          for (const row of failedResults) if (failures.length < 100) failures.push({
            statusCode: row.statusCode || null,
            message: row.statusCode ? "HTTP " + row.statusCode : "Push送信に失敗しました"
          });
          const stalePairs = results.filter(result => !result.ok && result.stale);
          if (stalePairs.length) pruned += await prunePushSubscriptionPairs(db, stalePairs);
        }
        cursor = currentPage.nextCursor;
      } while (cursor);
      if (!registered) {
        return json({
          success: true, sent: 0, registered: 0, failures: [], pruned: 0,
          skipped: "no_subscription", source: "cloudflare-worker"
        }, 200, origin);
      }
      return json({
        success: true,
        sent,
        registered,
        failed,
        failures,
        failuresTruncated: failed > failures.length,
        pruned,
        source: "cloudflare-worker",
        ok: sent > 0
      }, 200, origin);
    }

    if (action === "targets" || action === "prune") {
      const event = body.event;
      const resolved = await resolveEvent(snsDb, user, event, trustedCallRecipients);
      if (action === "targets") {
        const page = await getTargetSubscriptionsPage(db, resolved.recipientIds, body.cursor || null);
        return json({
          success: true,
          subscriptions: page.subscriptions,
          nextCursor: page.nextCursor,
          hasMore: !!page.nextCursor,
          title: resolved.title,
          message: resolved.message,
          tag: resolved.tag,
          url: resolved.url || "/kurosns/",
          closeTag: resolved.closeTag || null,
          source: "cloudflare-d1"
        }, 200, origin);
      }

      const allowedRecipients = new Set((resolved.recipientIds || []).map(String).filter(id => UUID_RE.test(id)));
      if (Array.isArray(body.subscriptionPairs)) {
        const pairs = body.subscriptionPairs
          .filter(row => row && typeof row === "object")
          .map(row => ({ id: String(row.id || ""), user_id: String(row.user_id || "") }))
          .filter(row => UUID_RE.test(row.id) && allowedRecipients.has(row.user_id));
        const deleted = await prunePushSubscriptionPairs(db, pairs);
        return json({ success: true, deleted, source: "cloudflare-d1" }, 200, origin);
      }

      // Backward compatibility for older callers. Never silently truncate either
      // dimension: reject oversized legacy payloads and require paged pair cleanup.
      const subscriptionIds = Array.isArray(body.subscriptionIds)
        ? [...new Set(body.subscriptionIds.map(String).filter(id => UUID_RE.test(id)))]
        : [];
      const recipientIds = [...allowedRecipients];
      if (subscriptionIds.length > 500 || recipientIds.length > 10000) {
        throw new KuroPushError(413, "削除対象が多すぎます。ページ単位で再試行してください。", "PUSH_PRUNE_BATCH_TOO_LARGE");
      }
      let deleted = 0;
      for (let idOffset = 0; idOffset < subscriptionIds.length; idOffset += 100) {
        const idChunk = subscriptionIds.slice(idOffset, idOffset + 100);
        const idMarks = idChunk.map(() => "?").join(",");
        for (let userOffset = 0; userOffset < recipientIds.length; userOffset += 100) {
          const userChunk = recipientIds.slice(userOffset, userOffset + 100);
          const userMarks = userChunk.map(() => "?").join(",");
          const result = await db.prepare(
            "DELETE FROM push_subscriptions WHERE id IN (" + idMarks + ") AND user_id IN (" + userMarks + ")"
          ).bind(...idChunk, ...userChunk).run();
          deleted += Number(result?.meta?.changes) || 0;
        }
      }
      return json({ success: true, deleted, source: "cloudflare-d1" }, 200, origin);
    }

    throw new KuroPushError(400, "操作が正しくありません。", "INVALID_ACTION");
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) console.error("[kuro-push-d1]", error?.code || "ERROR", error?.message || error);
    return json({
      error: {
        message: error?.message || "プッシュ通知を処理できませんでした。",
        code: error?.code || "D1_PUSH_FAILED"
      }
    }, status, origin);
  }
}
