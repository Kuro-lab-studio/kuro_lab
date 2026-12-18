import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Script } from "node:vm";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("shared shop page inline JavaScript parses", () => {
  const html = read("market/shop.html");
  const start = html.lastIndexOf("<script>");
  const end = html.lastIndexOf("</script>");
  assert.ok(start >= 0 && end > start);
  new Script(html.slice(start + 8, end), { filename: "market/shop.html" });
});

test("shared shop API is routed through the KURO MARKET Worker", () => {
  const worker = read("worker.js");
  assert.ok(worker.includes('import { handleKuroMarketShopRequest } from "./kuro-market-shop.js";'));
  assert.ok(worker.includes('url.pathname === "/api/kuro-market/shop"'));
});

test("shop listings enforce account ownership and suspension checks", () => {
  const api = read("kuro-market-shop.js");
  assert.ok(api.includes("readOwnAccountSuspension"));
  assert.ok(api.includes("他の利用者の商品は編集できません"));
  assert.ok(api.includes("seller_user_id=?"));
  assert.ok(api.includes("auth.user.id"));
});

test("shop checkout guards inventory and both account balances in one transaction", () => {
  const api = read("kuro-market-shop.js");
  assert.ok(api.includes("market_shop_tx_guard"));
  assert.ok(api.includes("stock>=?"));
  assert.ok(api.includes("accountUpdate(db,buyerNext"));
  assert.ok(api.includes("accountUpdate(db,sellerNext"));
  assert.ok(api.includes("INSERT INTO market_shop_sales"));
  assert.ok(api.includes("自分の商品は購入できません"));
});
