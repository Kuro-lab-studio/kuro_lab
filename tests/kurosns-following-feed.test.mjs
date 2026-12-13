import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = relative => fs.readFileSync(path.join(root, relative), "utf8");
const worker = read("cloudflare/kuro-sns-api/worker.js");
const clients = [
  ["PC", read("kurosns/index.html")],
  ["mobile", read("kurosns/mobile/index.html")]
];

const routeStart = worker.indexOf('if(p==="/posts"&&m==="GET"){');
const routeEnd = worker.indexOf('if(p==="/posts"&&m==="POST"){', routeStart);
assert.ok(routeStart >= 0 && routeEnd > routeStart, "GET /posts handler must exist");
const feedRoute = worker.slice(routeStart, routeEnd);

test("following feed is filtered by the authenticated account's Supabase follows", () => {
  assert.ok(feedRoute.includes('tab=String(url.searchParams.get("tab")||"")'));
  assert.ok(feedRoute.includes("getSupabaseFollowingIds(env,u._accessToken,u.id)"));
  assert.ok(feedRoute.includes("if(target===u.id||await blocked(env,u.id,target))continue"));
  assert.ok(feedRoute.includes('author_id IN ("+followingIds.map(value=>"\'"+value+"\'").join(",")+")'));
  assert.equal(feedRoute.split('"+followingFilter+"').length - 1, 3,
    "hashtag, normal, and timestamp-delta feed queries must use the same follow filter");
  assert.ok(feedRoute.includes('return json({items:[],next:null,followingIds:[]})'),
    "an account with no follows must receive an empty following feed");
  assert.ok(feedRoute.includes('{items,next,...(tab==="following"?{followingIds}:{})}'),
    "the server must return the follow IDs for realtime filtering");
});

for (const [label, html] of clients) {
  test(label + " following feed caches the server follow list and filters incoming realtime posts", () => {
    assert.ok(html.includes("let feedFollowingIds=new Set();"));
    assert.ok(html.includes("if(tab==='following')feedFollowingIds=new Set((cache.followingIds||[]).map(String));"));
    assert.ok(html.includes("if(tab==='following')feedFollowingIds=new Set(followingIds);"));
    assert.ok(html.includes("feed.tab==='following'&&!feedFollowingIds.has(String(post.uid??post.author_id??''))"));
    assert.ok(html.includes("followingIds}: {})"));
  });

  test(label + " follow and unfollow changes invalidate the following feed cache", () => {
    assert.ok(html.includes("async function refreshFollowingFeedAfterFollowChange(){"));
    assert.ok(html.includes("String(key).startsWith('following::')"));
    assert.ok(html.includes("await loadFeed(true,{forceFetch:true,preserveScroll:true,silent:true})"));
    assert.ok(html.includes("await refreshFollowingFeedAfterFollowChange();"));
  });
}
