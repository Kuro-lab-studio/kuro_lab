import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Script } from "node:vm";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");

function inlineScripts(html) {
  return [...html.matchAll(/<script\\b(?![^>]*\\bsrc=)[^>]*>([\\s\\S]*?)<\\/script>/gi)]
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

test("company console saves a publication switch and per-section visibility through the existing mutation path", () => {
  const html = read("market/company.html");
  assert.match(html, /\\['site',\\s*'公式サイト'\\]/);
  assert.match(html, /function saveCompanySiteSettings\\(\\)/);
  assert.match(html, /published:!!\\$\\('site_published'\\)\\.checked/);
  assert.match(html, /k\\.site=\\{\\.\\.\\.next,updatedAt:new Date\\(\\)\\.toISOString\\(\\)\\}/);
  assert.match(html, /mut\\(\\(s,k\\)=>\\{k\\.site=/);
});

test("public company directory and detail page only show explicitly published sites", () => {
  const html = read("market/company-site.html");
  assert.match(html, /item\\.site\\?\\.published===true/);
  assert.match(html, /settings\\.published!==true/);
  assert.match(html, /KuroMarketPublicData\\.load\\(\\{force:true\\}\\)/);
  assert.match(html, /performance:show\\.performance/);
});

test("company publication settings are validated by the server and changes refresh the public snapshot", () => {
  const api = read("kuro-market-d1.js");
  const worker = read("worker.js");
  assert.match(api, /const site = corp\\.site;/);
  assert.match(api, /allowedSections\\.some\\(key => typeof sections\\[key\\] !== "boolean"\\)/);
  assert.match(worker, /if \\(url\\.pathname === "\\/api\\/kuro-market\\/company"\\)[\\s\\S]*?queueKuroMarketPublicSnapshot\\(ctx, env\\)/);
});

test("market and earnings pages expose links to published official company pages", () => {
  const market = read("market/index.html");
  const earnings = read("market/earnings.html");
  assert.match(market, /href="\\/market\\/company-site\\.html"/);
  assert.match(market, /S\\.corp\\?\\.\\[c\\.s\\]\\?\\.site\\?\\.published===true/);
  assert.match(earnings, /snap\\.corp\\.site\\?\\.published===true/);
  assert.match(earnings, /href="\\/market\\/company-site\\.html\\?symbol=/);
});
