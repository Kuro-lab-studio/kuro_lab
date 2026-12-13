import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = relative => fs.readFileSync(path.join(root, relative), "utf8");
const api = read("cloudflare/kuro-sns-api/worker.js");
const clients = [
  ["PC", read("kurosns/index.html")],
  ["mobile", read("kurosns/mobile/index.html")]
];

test("the conversation read endpoint validates membership, batches receipts, and broadcasts them", () => {
  const start = api.indexOf('x=p.match(/^\\/conversations\\/([^/]+)\\/read$/);');
  const end = api.indexOf('x=p.match(/^\\/conversations\\/([^/]+)\\/notifications\\/read$/);', start);
  assert.ok(start >= 0 && end > start, "conversation read route must exist");
  const route = api.slice(start, end);
  assert.match(route, /SELECT 1 FROM direct_participants WHERE conversation_id=\? AND user_id=\?/);
  assert.match(route, /group_members WHERE group_id=\? AND user_id=\? AND left_at IS NULL/);
  assert.match(route, /await env\.DB_DM\.batch\(/);
  assert.match(route, /await env\.DB_GROUP\.batch\(/);
  assert.match(route, /type:"read_receipt"/);
  assert.match(route, /messageIds:messageIds\.slice\(offset,offset\+200\)/);
  assert.match(route, /NOT EXISTS\(SELECT 1 FROM direct_read_receipts/);
  assert.match(route, /NOT EXISTS\(SELECT 1 FROM group_read_receipts/);
});

for (const [label, html] of clients) {
  test(label + " client handles read receipts without reloading the conversation", () => {
    assert.match(html, /function applyRealtimeChatRead\(event\)/);
    assert.match(html, /event\.type==='read_receipt'\)applyRealtimeChatRead\(event\)/);
    assert.match(html, /node\.replaceWith\(renderChatMessageNode\(message,conversationId,query\)\)/);
    assert.doesNotMatch(html, /LIVE_SYNC_BASE_INTERVALS/);
    assert.match(html, /function startLiveSync\(\)\{\s*\/\/ 定期的なデータ同期は廃止/);
    const start = html.indexOf("async function syncNewChatMessages(){");
    const end = html.indexOf("async function syncNewCommunityMessages(){", start);
    assert.ok(start >= 0 && end > start, "chat reconnect catch-up must exist");
    const sync = html.slice(start, end);
    assert.match(sync, /API\.messagesAfter\(conversationId,cursor\)/);
    assert.match(sync, /latestEventCursor\(chatMessagesCache\)/);
    assert.match(sync, /await loadMsgs\(\{silent:true,preserveScroll:true\}\)/, "only an uninitialized cursor falls back to initial page load");
    assert.doesNotMatch(html, /setInterval\([^)]*syncActiveData/s);
  });
}

test("direct-message receipt events update only matching sent messages in the cache", async () => {
  const html = clients[0][1];
  const start = html.indexOf("function applyRealtimeChatRead(event){");
  const end = html.indexOf("function handleRealtimeEvent(raw){", start);
  assert.ok(start >= 0 && end > start);
  const helper = html.slice(start, end);
  const replaced = [];
  const body = {
    querySelector(selector) {
      return {
        replaceWith(node) {
          replaced.push({ selector, node });
        }
      };
    }
  };
  const messages = [
    { id: "sent-1", mine: true, text: "hello" },
    { id: "received-1", mine: false, text: "reply" },
    { id: "sent-2", mine: true, text: "later" }
  ];
  const context = vm.createContext({
    ME: { id: "sender" },
    conv: { id: "conversation-1", group: false },
    lastChatMessageKey: "conversation-1",
    lastChatMessageSignature: "old",
    chatMessagesCache: messages,
    chatMessageNext: null,
    CSS: { escape: value => value },
    renderChatMessageNode: message => ({ message }),
    writeMobileChatCache: undefined,
    console: { warn() {} },
    $: selector => {
      if (selector === "#view-chat") return { classList: { contains: () => true } };
      if (selector === "#chatbody") return body;
      if (selector === "#msgsearch") return { value: "" };
      return null;
    }
  });
  vm.runInContext(helper + "\napplyRealtimeChatRead({conversationId:'conversation-1',readerId:'reader',readAt:123,messageIds:['sent-1'],group:false});", context);

  assert.equal(messages[0].readAt, 123);
  assert.equal(messages[0].status, "read");
  assert.equal(messages[1].readAt, undefined);
  assert.equal(messages[2].readAt, undefined);
  assert.equal(replaced.length, 1);
  assert.equal(replaced[0].selector, '[data-message-id="sent-1"]');
});

test("group-message receipt events update the unique reader list and count", async () => {
  const html = clients[0][1];
  const start = html.indexOf("function applyRealtimeChatRead(event){");
  const end = html.indexOf("function handleRealtimeEvent(raw){", start);
  const helper = html.slice(start, end);
  const messages = [
    { id: "group-message", mine: true, readBy: [{ id: "reader-a", name: "A" }], readCount: 1, readTotal: 3 }
  ];
  const context = vm.createContext({
    ME: { id: "sender" },
    conv: { id: "group-1", group: true },
    lastChatMessageKey: "group-1",
    lastChatMessageSignature: "old",
    chatMessagesCache: messages,
    chatMessageNext: null,
    CSS: { escape: value => value },
    renderChatMessageNode: message => ({ message }),
    console: { warn() {} },
    $: selector => {
      if (selector === "#view-chat") return { classList: { contains: () => true } };
      if (selector === "#chatbody") return { querySelector: () => ({ replaceWith() {} }) };
      if (selector === "#msgsearch") return { value: "" };
      return null;
    }
  });
  vm.runInContext(helper + "\napplyRealtimeChatRead({conversationId:'group-1',readerId:'reader-b',reader:{id:'reader-b',name:'B'},readAt:456,messageIds:['group-message'],group:true});", context);

  assert.equal(messages[0].readCount, 2);
  assert.equal(JSON.stringify(messages[0].readBy.map(person => person.id)), JSON.stringify(["reader-a", "reader-b"]));
});
