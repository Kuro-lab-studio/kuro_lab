import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const home = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const robots = readFileSync(new URL("../robots.txt", import.meta.url), "utf8");
const sitemap = readFileSync(new URL("../sitemap.xml", import.meta.url), "utf8");

test("homepage title identifies KURO Lab and the Japanese brand name", () => {
  assert.ok(home.includes("<title>KURO Lab（クロラボ）公式サイト｜ゲーム・SNS・Web検索</title>"));
});

test("homepage has a descriptive search snippet and canonical URL", () => {
  assert.ok(home.includes('meta name="description" content="KURO Lab（クロラボ）は、無料ブラウザゲーム'));
  assert.ok(home.includes('<link rel="canonical" href="https://kurolab.cc.cd/">'));
  assert.ok(home.includes('<meta name="robots" content="index,follow">'));
});

test("homepage structured data identifies the website, organization and homepage", () => {
  const marker = '<script type="application/ld+json">';
  const start = home.indexOf(marker);
  assert.notEqual(start, -1, "JSON-LD schema is missing");
  const bodyStart = start + marker.length;
  const end = home.indexOf("</script>", bodyStart);
  assert.notEqual(end, -1, "JSON-LD schema is not closed");
  const data = JSON.parse(home.slice(bodyStart, end));
  assert.ok(data["@graph"].some((node) => node["@type"] === "WebSite" && node.alternateName.includes("クロラボ")));
  assert.ok(data["@graph"].some((node) => node["@type"] === "Organization" && node.alternateName === "クロラボ"));
  assert.ok(data["@graph"].some((node) => node["@type"] === "WebPage" && node.url === "https://kurolab.cc.cd/"));
});

test("homepage describes and links to the core KURO services", () => {
  assert.ok(home.includes("KURO Labで使えるサービス"));
  for (const href of ["https://kurogame.cc.cd/", "/kurosns/", "/chat/", "/search/"]) {
    assert.ok(home.includes(`href="${href}"`), `missing service link: ${href}`);
  }
});

test("robots.txt and sitemap expose the public homepage to crawlers", () => {
  assert.ok(robots.includes("User-agent: *"));
  assert.ok(robots.includes("Allow: /"));
  assert.ok(robots.includes("Sitemap: https://kurolab.cc.cd/sitemap.xml"));
  assert.ok(sitemap.includes("<loc>https://kurolab.cc.cd/</loc>"));
});
