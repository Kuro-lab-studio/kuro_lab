import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = relative => fs.readFileSync(path.join(root, relative), "utf8");
const clients = [
  ["PC", read("kurosns/index.html")],
  ["mobile", read("kurosns/mobile/index.html")]
];
const worker = read("cloudflare/kuro-sns-api/worker.js");

for (const [label, html] of clients) {
  test(label + " push registrations save the current site origin for notification click-through", () => {
    assert.match(html, /subscription:\{\.\.\.subscription\.toJSON\(\),origin:window\.location\.origin\}/);
    assert.match(html, /const KURO_PUSH_ENDPOINT="https:\/\/kurolab\.cc\.cd\/api\/kuro-d1\/push"/);
  });

  test(label + " chat sticker button opens the picker and sends the selected sticker", () => {
    assert.match(html, /id="chsticker"/);
    assert.match(html, /\$\('#chsticker'\)\.onclick=\(\)=>\{if\(conv\)openKuroStickerPicker\(sticker=>sendChat\(\{sticker\}\)\)\}/);
    assert.match(html, /stickerPacks:\(\)=>R\('GET','\/stickers'\)/);
  });

  test(label + " selected sticker carries its gateway image URL for immediate optimistic rendering", () => {
    const start = html.indexOf("async function openKuroStickerPicker(onSelect){");
    const end = html.indexOf("\nfunction ", start + 20);
    assert.ok(start >= 0 && end > start, "sticker picker function must exist");
    const picker = html.slice(start, end);
    assert.match(picker, /imageUrl:source/);
    assert.match(picker, /stillSameTarget/);
    assert.match(picker, /targetContext\.kind==="community"/);
    assert.match(html, /function appendKuroStickerContent\(target,sticker\)/);
  });

  test(label + " sticker-only messages render without a chat bubble background", () => {
    assert.match(html, /classList\.add\("sticker-only"\)/);
    assert.match(html, /\.msg \.bubble\.sticker-only/);
    assert.match(html, /background:transparent!important/);
    assert.match(html, /\.cm\.sticker-only:hover\{background:transparent\}/);
  });

  test(label + " chat and community messages render custom stickers", () => {
    assert.match(html, /appendKuroStickerContent\(bubble,m\.sticker\)/);
    assert.match(html, /appendKuroStickerContent\(w,m\.sticker\)/);
    assert.match(html, /function appendRealtimeChatMessage\(event\)/);
    assert.match(html, /function appendRealtimeCommunityMessage\(event\)/);
  });
}

test("the API reads published sticker packs and Cloudinary URLs from KURO SNS D1", () => {
  assert.ok(worker.includes('if(p==="/stickers"&&m==="GET")'));
  assert.ok(worker.includes("kuro_sns_sticker_packs WHERE is_published=1"));
  assert.ok(worker.includes("stickerAssetUrl(sticker?.imageUrl)"));
  assert.equal(worker.includes("kurolab.cc.cd/api/kuro-economy/public-stickers"), false);
  assert.equal(worker.includes("kuro-storage-relay"), false);
});

test("the worker validates custom sticker pack and sticker IDs before accepting a send", () => {
  const start = worker.indexOf("async function normalizeSticker(env,value){");
  const end = worker.indexOf("\nconst clientMessageId", start);
  assert.ok(start >= 0 && end > start, "sticker validator must exist");
  const validator = worker.slice(start, end);
  assert.match(validator, /packId=String\(value\.packId\|\|""\)/);
  assert.match(validator, /customStickerId=String\(value\.stickerId\|\|""\)/);
  assert.match(validator, /uuidPattern\.test\(packId\)/);
  assert.match(validator, /uuidPattern\.test\(customStickerId\)/);
  assert.match(validator, /return\{id:"custom",packId,stickerId:customStickerId/);
});
