import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Script } from "node:vm";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");

function inlineScripts(html) {
  return [...html.matchAll(/<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)]
    .map(match => match[1].trim())
    .filter(Boolean);
}

test("company official website inline scripts are valid JavaScript", () => {
  for (const path of ["market/company-site.html", "market/company.html", "market/index.html", "market/earnings.html"]) {
    const scripts = inlineScripts(read(path));
    assert.ok(scripts.length > 0, path + " should contain an inline application script");
    scripts.forEach((source, index) => {
      assert.doesNotThrow(() => new Script(source, { filename: path + "#script-" + index }), path + " inline script " + index);
    });
  }
});

test("company console exposes optional company icon and top image settings", () => {
  const html = read("market/company.html");
  assert.match(html, /\['site',\s*'公式サイト'\]/);
  assert.match(html, /siteTopImageFile/);
  assert.match(html, /uploadCompanySiteTopImage/);
  assert.match(html, /removeCompanySiteTopImage/);
  assert.match(html, /siteCompanyIconFile/);
  assert.match(html, /uploadCompanySiteIcon/);
  assert.match(html, /removeCompanySiteIcon/);
  assert.ok(html.includes("iconImageUrl:imageUrl"));
  assert.ok(html.includes("...(k.site||{})"));
  assert.doesNotMatch(html, /site_published|site_show_company|site_show_policy|site_show_business|site_show_ir|site_show_market|site_show_performance|saveCompanySiteSettings/);
  assert.match(html, /kuroMarketCompanySiteImageUpload/);
  assert.match(html, /beginEditBusinessOffer/);
  assert.match(html, /商品動画（最大3本/);
  assert.match(html, /selectBusinessOfferVideos/);
  assert.match(html, /product-video/);
  assert.match(html, /変更を保存/);
});

test("public company pages automatically reflect registered company information", () => {
  const html = read("market/company-site.html");
  assert.match(html, /companies\.slice\(\)/);
  assert.doesNotMatch(html, /published===true|published!==true/);
  assert.match(html, /corp\.info/);
  assert.match(html, /corp\.policy/);
  assert.match(html, /corp\.business/);
  assert.match(html, /corp\.fin/);
  assert.match(html, /corp\.ir/);
  assert.match(html, /heroImageUrl/);
  assert.match(html, /iconImageUrl/);
  assert.match(html, /company-link-icon/);
  assert.match(html, /company-identity-icon/);
  assert.match(html, /KuroMarketPublicData\.load\(\)/);
  assert.doesNotMatch(html, /load\(\{force:true\}\)/);
  assert.match(html, /company-product-videos/);
  assert.match(html, /controls playsinline preload="metadata"/);
});

test("company top image upload is persistent and protected by company session", () => {
  const api = read("kuro-market-d1.js");
  const worker = read("worker.js");
  assert.match(api, /handleKuroMarketCompanySiteImageRequest/);
  assert.match(api, /verifyCompanySession\(env, auth\.user, symbol/);
  assert.match(api, /const folder = productAsset \? "kuro-market\/company-products\/" \+ symbol : "kuro-market\/company-sites\/" \+ symbol/);
  assert.match(api, /const publicId = productAsset/);
  assert.match(api, /kuro_market_company_product/);
  assert.match(api, /"product-video"/);
  assert.ok(api.includes('"/" + resourceType + "/upload"'));
  assert.match(api, /resourceType = videoAsset \? "video" : "image"/);
  assert.ok(api.includes("25 * 1024 * 1024"));
  assert.match(api, /productAsset \? "\|media=" \+ mediaId : ""/);
  assert.ok(api.includes('url.pathname === "/api/kuro-market/company-site-image"'));
  assert.match(api, /site\.heroImageUrl/);
  assert.match(api, /site\.iconImageUrl/);
  assert.ok(api.includes('const asset = String(url.searchParams.get("asset") || "top")'));
  assert.match(api, /CLOUDINARY_API_KEY/);
  assert.match(api, /CLOUDINARY_API_SECRET/);
  assert.match(api, /cloudinarySha1Hex/);
  assert.ok(api.includes('form.append("public_id", publicId)'));
  assert.ok(api.includes('"context=" + context + "&public_id=" + publicId + "&tags=" + tags + "&timestamp="'));
  assert.match(api, /Unsigned presets may lock folder\/context parameters/);
  assert.match(api, /result\?\.error\?\.message/);
  assert.ok(worker.includes('url.pathname === "/api/kuro-market/company-site-image"'));
});

test("market and earnings pages always link to company websites", () => {
  const market = read("market/index.html");
  const earnings = read("market/earnings.html");
  assert.match(market, /href="\/market\/company-site\.html\?symbol=/);
  assert.match(earnings, /href="\/market\/company-site\.html\?symbol=/);
  assert.doesNotMatch(market, /site\?\.published===true/);
  assert.doesNotMatch(earnings, /site\?\.published===true/);
});


test("invalid Cloudinary unsigned upload presets return an actionable configuration error", () => {
  const api = read("kuro-market-d1.js");
  assert.match(api, /upload preset not found/i);
  assert.match(api, /CloudinaryのUnsigned Upload Presetが見つかりません/);
  assert.match(api, /CLOUDINARY_UPLOAD_PRESET/);
  assert.match(api, /CLOUDINARY_API_KEYとCLOUDINARY_API_SECRET/);
  assert.match(api, /\{ status: 503 \}/);
});
