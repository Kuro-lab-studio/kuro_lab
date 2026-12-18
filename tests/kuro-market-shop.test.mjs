import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import { applyCompanyShopSale } from "../kuro-market-shop.js";
import { normalizeBusinessOffer } from "../market-economy-d1.js";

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


test("shop page is buyer-facing and does not expose product registration or deletion", () => {
  const html = read("market/shop.html");
  assert.ok(html.includes('id="products"'));
  assert.ok(html.includes('id="sales"'));
  assert.ok(html.includes("window.buyCompanyProduct"));
  assert.ok(html.includes('action:"buy_company"'));
  assert.ok(!html.includes('id="productForm"'));
  assert.ok(!html.includes('id="listingPanel"'));
  assert.ok(!html.includes('id="mine"'));
  assert.ok(!html.includes("商品を出品する"));
  assert.ok(!html.includes("自分の出品"));
  assert.ok(!html.includes("window.removeProduct"));
  assert.ok(!html.includes("window.editProduct"));
});

test("buying a company product credits the company and increments sales totals", () => {
  const state = {
    cos: [{ s: "AB", n: "Example Company" }],
    corp: {
      AB: {
        cash: 250,
        log: [],
        business: {
          totalRevenue: 100,
          offers: [{
            id: "offer-1",
            name: "Example Product",
            price: 12.5,
            active: true,
            lifetimeSales: 2,
            aiMetricsReview: { status: "completed", source: "workers_ai" }
          }]
        }
      }
    }
  };

  const sale = applyCompanyShopSale(state, "AB", "offer-1", 3, "2026-12-18T00:00:00.000Z");

  assert.deepEqual(sale, {
    symbol: "AB",
    companyName: "Example Company",
    productId: "offer-1",
    productName: "Example Product",
    unitPrice: 12.5,
    quantity: 3,
    total: 37.5
  });
  assert.equal(state.corp.AB.cash, 287.5);
  assert.equal(state.corp.AB.business.totalRevenue, 137.5);
  assert.equal(state.corp.AB.business.shopSales, 3);
  assert.equal(state.corp.AB.business.shopRevenue, 37.5);
  assert.equal(state.corp.AB.business.offers[0].lifetimeSales, 5);
  assert.match(state.corp.AB.log[0].a, /Example Product/);
});

test("company checkout rejects AI-pending and stopped offers", () => {
  const createState = () => ({
    cos: [{ s: "AB", n: "Example Company" }],
    corp: {
      AB: {
        cash: 10,
        business: { offers: [{
          id: "offer-1", name: "Example Product", price: 5, active: true,
          aiMetricsReview: { status: "pending", source: "queue" }
        }] }
      }
    }
  });

  assert.throws(() => applyCompanyShopSale(createState(), "AB", "offer-1", 1), /AI審査中/);
  const inactive = createState();
  inactive.corp.AB.business.offers[0].active = false;
  inactive.corp.AB.business.offers[0].aiMetricsReview = { status: "completed" };
  assert.throws(() => applyCompanyShopSale(inactive, "AB", "offer-1", 1), /販売停止中/);
});

test("company purchases reserve supply and atomically update buyer and company state", () => {
  const api = read("kuro-market-shop.js");
  assert.ok(api.includes("market_shop_company_supply"));
  assert.ok(api.includes("sold_quantity=market_shop_company_supply.sold_quantity+excluded.sold_quantity"));
  assert.ok(api.includes("UPDATE market_shared_state SET state_json=?,version=version+1,config_version=config_version+1"));
  assert.ok(api.includes("WHERE id=1 AND version=? AND config_version=?"));
  assert.ok(api.includes("accountUpdate(db,buyerNext"));
  assert.ok(api.includes("INSERT INTO market_shop_company_sales"));
  assert.ok(api.includes("market_shop_tx_guard"));
});


test("company product descriptions, galleries, and videos survive NPC economy normalization", () => {
  const normalized = normalizeBusinessOffer({
    id: "offer-media",
    name: "Gallery Product",
    model: "goods",
    segment: "other",
    price: 25,
    description: "A product summary",
    details: "Line one\\nLine two",
    imageUrl: "https://res.cloudinary.com/demo/image/upload/main.jpg",
    images: [
      "https://res.cloudinary.com/demo/image/upload/main.jpg",
      "https://res.cloudinary.com/demo/image/upload/second.jpg",
      "https://example.com/not-allowed.jpg"
    ],
    videos: [
      "https://res.cloudinary.com/demo/video/upload/product.mp4",
      "https://res.cloudinary.com/demo/video/upload/demo.webm",
      "https://example.com/not-allowed.mp4"
    ],
    capacityPerHour: 400,
    aiMetricsReview: { status: "completed", source: "legacy" }
  });
  assert.equal(normalized.description, "A product summary");
  assert.equal(normalized.details, "Line one\\nLine two");
  assert.equal(normalized.imageUrl, "https://res.cloudinary.com/demo/image/upload/main.jpg");
  assert.deepEqual(normalized.images, [
    "https://res.cloudinary.com/demo/image/upload/main.jpg",
    "https://res.cloudinary.com/demo/image/upload/second.jpg"
  ]);
  assert.deepEqual(normalized.videos, [
    "https://res.cloudinary.com/demo/video/upload/product.mp4",
    "https://res.cloudinary.com/demo/video/upload/demo.webm"
  ]);
});

test("shop API exposes video media and the product detail player does not autoplay", () => {
  const api = read("kuro-market-shop.js");
  const shop = read("market/shop.html");
  assert.match(api, /videos:\(Array\.isArray\(offer\.videos\)/);
  assert.match(shop, /product-detail-videos/);
  assert.match(shop, /controls playsinline preload="metadata"/);
  assert.doesNotMatch(shop, /autoplay/);
});
