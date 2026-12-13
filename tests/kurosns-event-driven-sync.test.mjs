import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = relative => fs.readFileSync(path.join(root, relative), "utf8");
const api = read("cloudflare/kuro-sns-api/worker.js");
const clients = [
  ["PC", read("kurosns/index.html")],
  ["mobile", read("kurosns/mobile/index.html")]
];

test("the posts API supports timestamp and ID cursor recovery", () => {
  assert.match(api, /afterRaw=url\.searchParams\.has\("after"\)/);
  assert.match(api, /created_at>\? OR \(created_at=\? AND id>\?\)/);
  assert.match(api, /ORDER BY created_at ASC,id ASC LIMIT \?/);
  assert.match(api, /next=rows\.length>limit&&last\?\{after:last\.created_at,afterId:last\.id\}:null/);
});

for (const [label, html] of clients) {
  test(label + " reconnect recovery covers home feed, chat, community, notifications, and threads", () => {
    assert.match(html, /async function syncNewFeedPosts\(\)/);
    assert.match(html, /API\.feed\(\{q:feed\.q,tab,after:nextCursor\.after,afterId:nextCursor\.afterId,limit:50\}\)/);
    assert.match(html, /if\(view==='home'\)jobs\.push\(syncNewFeedPosts\(\)\)/);
    assert.match(html, /else if\(view==='chat'\)jobs\.push\(syncNewChatMessages\(\)\)/);
    assert.match(html, /else if\(view==='community'&&C\.cid&&C\.chid\)jobs\.push\(syncNewCommunityMessages\(\)\)/);
    assert.match(html, /else if\(view==='notif'\)jobs\.push\(syncNewNotifications\(\)\)/);
    assert.match(html, /else if\(view==='thread'\)jobs\.push\(loadThread\(\{silent:true,preserveScroll:true\}\)\)/);
    assert.match(html, /await Promise\.all\(jobs\)/);
    assert.doesNotMatch(html, /LIVE_SYNC_BASE_INTERVALS/);
    assert.doesNotMatch(html, /if\(!items\.length\|\|!next\)break/);
    assert.doesNotMatch(html, /if\(!incoming\.length\|\|!next\)break/);
    assert.match(html, /const cursor=latestEventCursor\(badgeNotificationCache\)\|\|\{after:"0",afterId:""\}/);
    assert.match(html, /function resumeRealtime\(\)/);
    assert.match(html, /syncActiveData\(\{reason:'realtime-connected'\}\)/);
  });
}
