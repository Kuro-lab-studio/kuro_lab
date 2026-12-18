import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Script } from "node:vm";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("shared shop page inline JavaScript parses", () => {
  const html = read("market/shop.html");
  const scripts = [...html.matchAll(/<script\\b(?![^>]*\\bsrc=)[^>]*>([\\s\\S]*?)<\\/script>/gi)]
    .map(match => match[1].trim()).filter(Boolean);
  assert.equal(scripts.length, 1);
  scripts.forEach((source, index) => new Script(source, { filename: "market/shop.html#" + index }));
});

test("shared shop API is routed through the KURO MARKET Worker", () => {
  const worker = read("worker.js");
  assert.match(worker, /import \\{ handleKuroMarketShopRequest \} from "\\.\\/kuro-market-shop\\.js"/);
  assert.match(worker, /url\\.pathname === "\\/api\\/kuro-market\\/shop"/);
});

test("shop listings enforce ownership and authenticated users", () => {
  const api = read("kuro-market-shop.js");
  assert.match(api, /auth\\.user\\.id/);
  assert.match(api, /他の利用者の商品は編集できません/);
  assert.match(api, /seller_user_id=\\?/);
  assert.match(api, /readOwnAccountSuspension/);
});

test("shop checkout atomically updates stock, both balances and sales", () => {
  const api = read("kuro-market-shop.js");
  assert.match(api, /market_shop_tx_guard/);
  assert.match(api, /stock>=\\?/);
  assert.match(api, /accountUpdate\\(db,buyerNext/);
  assert.match(api, /accountUpdate\\(db,sellerNext/);
  assert.match(api, /INSERT INTO market_shop_sales/);
  assert.match(api, /自分の商品は購入できません/);
});
