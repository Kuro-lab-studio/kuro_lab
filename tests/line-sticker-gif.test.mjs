import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = path => fs.readFileSync(new URL(path, import.meta.url), "utf8");
const studio = read("../shop-studio/index.html");
const pc = read("../kurosns/index.html");
const mobile = read("../kurosns/mobile/index.html");
const siteWorker = read("../worker.js");
const snsWorker = read("../cloudflare/kuro-sns-api/worker.js");
const migration = read("../supabase/migrations/20261208000000_allow_gif_line_stickers.sql");

test("LINE Studio accepts GIF files for sticker packs", () => {
  assert.ok(studio.includes('id="lineStickerFiles" type="file" accept="image/jpeg,image/png,image/webp,image/gif" multiple'));
  assert.ok(studio.includes("GIFはアニメーションを保ったまま追加します"));
});

test("GIF upload is permitted only in the sticker asset folder", () => {
  const start = studio.indexOf('async function uploadImage(file,folder="items"){');
  const end = studio.indexOf("\nasync function refresh()", start);
  assert.ok(start >= 0 && end > start, "image upload helper must exist");
  const upload = studio.slice(start, end);
  assert.ok(upload.includes('const stickerAsset=String(folder||"").split("/")[0]==="stickers";'));
  assert.ok(upload.includes('...(stickerAsset?["image/gif"]:[])'));
  assert.ok(upload.includes('"image/gif":"gif"'));
  assert.ok(upload.includes("contentType:mime"));
});

test("GIFs bypass canvas cropping and retain their original animated file", () => {
  const start = studio.indexOf("function lineStickerCropNext(){");
  const end = studio.indexOf("\nfunction lineStickerCropStart", start);
  assert.ok(start >= 0 && end > start, "GIF import handler must exist");
  const handler = studio.slice(start, end);
  assert.ok(handler.includes(String.raw`isGif=fileMime==="image/gif"||/\.gif$/i.test`));
  assert.ok(handler.includes('new File([file],file.name||"sticker.gif",{type:"image/gif"})'));
  assert.ok(handler.includes("previewUrl:URL.createObjectURL(gifFile),originalFile:gifFile"));
  assert.ok(handler.includes("lineStickerCropNext();return"));
});

test("LINE Studio uploads the original GIF instead of a canvas-converted PNG", () => {
  const start = studio.indexOf("async function lineStickerSave(){");
  const end = studio.indexOf('\n$("lineStudioButton")', start);
  assert.ok(start >= 0 && end > start, "sticker save handler must exist");
  const save = studio.slice(start, end);
  assert.ok(save.includes('uploadImage(item.originalFile,"stickers/"+lineStickerEditingId)'));
  assert.ok(save.includes("else if(item.cropBlob)"));
});

test("PC and mobile chat render sticker assets through an image element that preserves GIF animation", () => {
  for (const [label, html] of [["PC", pc], ["mobile", mobile]]) {
    assert.ok(html.includes('const image=h("img","kuro-message-sticker");image.src=source;'), label);
    assert.ok(html.includes("kuroStickerImageSource(sticker.imageUrl)"), label);
  }
});

test("KuroLab storage relay preserves GIF MIME types and KURO SNS serves migrated stickers from Cloudinary", () => {
  assert.ok(siteWorker.includes('gif: "image/gif"'));
  assert.ok(siteWorker.includes('headers.set("Content-Type", liveContentType)'));
  assert.ok(snsWorker.includes("stickerAssetUrl(sticker?.imageUrl)"));
  assert.ok(snsWorker.includes("kuro_sns_sticker_packs WHERE is_published=1"));
  assert.ok(snsWorker.includes("res.cloudinary.com"));
  assert.equal(snsWorker.includes("kuro-storage-relay"), false);
});

test("Supabase bucket migration allows GIF without changing the existing file-size setting", () => {
  assert.ok(migration.includes("'image/gif'"));
  assert.ok(migration.includes("WHERE id = 'kuro-store-assets'"));
  assert.ok(!migration.includes("file_size_limit"));
});
