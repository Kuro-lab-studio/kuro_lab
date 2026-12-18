import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Script } from "node:vm";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const inlineScripts = html => [...html.matchAll(/<script\\b(?![^>]*\\bsrc=)[^>]*>([\\s\\S]*?)<\\/script>/gi)]
  .map(match => match[1].trim())
  .filter(Boolean);

test("KURO MARKET help center contains all main guide chapters and useful links", () => {
  const help = read("market/help.html");
  for (const id of ["start", "market", "trading", "chart", "company", "management", "shop", "news", "assets", "trouble"]) {
    assert.match(help, new RegExp('id="' + id + '"'));
  }
  for (const term of ["成行注文", "指値注文", "板情報", "自動集計", "訂正報告", "自己株式の取得", "KCO", "EPS", "PER"]) {
    assert.ok(help.includes(term), "missing help topic: " + term);
  }
  for (const path of ["/market/", "/market/company/", "/market/earnings.html", "/market/shop.html", "/market/news.html", "/market/company-site.html"]) {
    assert.ok(help.includes('href="' + path), "missing related link: " + path);
  }
});

test("KURO MARKET help center search script is valid JavaScript", () => {
  const help = read("market/help.html");
  const scripts = inlineScripts(help);
  assert.equal(scripts.length, 1);
  scripts.forEach((source, index) => {
    assert.doesNotThrow(() => new Script(source, { filename: "market/help.html#script-" + index }));
  });
});

test("all main Market pages link to the help center", () => {
  for (const path of [
    "market/index.html",
    "market/company.html",
    "market/admin.html",
    "market/news.html",
    "market/earnings.html",
    "market/shop.html",
    "market/company-site.html"
  ]) {
    assert.match(read(path), /href="\\/market\\/help\\.html"/, path + " should link to the help center");
  }
});
