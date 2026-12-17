import test from "node:test";
import assert from "node:assert/strict";
import {
  buildOrderBookLevels,
  calculateCallAuction,
  isValidTickPrice,
  normalizePriceToTick,
  tickSizeForPrice,
  dailyPriceLimitBand,
  dailyPriceLimitWidth,
  specialQuoteUpdateWidth
} from "../market-exchange-engine.js";

test("price tick size changes by price band and rejects off-tick prices", () => {
  assert.equal(tickSizeForPrice(120.5), 0.1);
  assert.equal(tickSizeForPrice(1200), 0.1);
  assert.equal(tickSizeForPrice(1200, "other"), 1);
  assert.equal(tickSizeForPrice(8000), 1);
  assert.equal(normalizePriceToTick(1200.26), 1200.3);
  assert.equal(isValidTickPrice(1200.3), true);
  assert.equal(isValidTickPrice(1200.26), false);
});

test("call auction handles a large two-sided order set without losing fills", () => {
  const count = 600;
  const orders = [];
  for (let i = 0; i < count; i++) {
    orders.push({
      id: "large-bid-" + i, userId: "large-buyer-" + i,
      side: "buy", price: 120.5, quantity: 1, createdAtMs: i
    });
    orders.push({
      id: "large-ask-" + i, userId: "large-seller-" + i,
      side: "sell", price: 120.5, quantity: 1, createdAtMs: i
    });
  }
  const result = calculateCallAuction(orders);
  assert.equal(result.price, 120.5);
  assert.equal(result.quantity, count);
  assert.equal(result.fills.length, count);
  assert.equal(new Set(result.fills.map(fill => fill.buyOrderId)).size, count);
  assert.equal(new Set(result.fills.map(fill => fill.sellOrderId)).size, count);
});

test("call auction validates prices against the selected security tick class", () => {
  assert.equal(isValidTickPrice(1200.5, "topix500"), true);
  assert.equal(isValidTickPrice(1200.5, "other"), false);
  assert.equal(isValidTickPrice(1201, "other"), true);
  const result = calculateCallAuction([
    { id: "invalid", userId: "A", side: "buy", price: 1200.5, quantity: 8 },
    { id: "valid", userId: "B", side: "buy", price: 1201, quantity: 2 },
    { id: "seller", userId: "S", side: "sell", price: 1201, quantity: 2 }
  ], { securityClass: "other" });
  assert.equal(result.price, 1201);
  assert.equal(result.quantity, 2);
});

test("call auction selects the price with maximum executable volume", () => {
  const result = calculateCallAuction([
    { id: "b1", userId: "buyer-1", side: "buy", price: 110, quantity: 10, createdAtMs: 1 },
    { id: "b2", userId: "buyer-2", side: "buy", price: 105, quantity: 10, createdAtMs: 2 },
    { id: "s1", userId: "seller-1", side: "sell", price: 100, quantity: 8, createdAtMs: 1 },
    { id: "s2", userId: "seller-2", side: "sell", price: 105, quantity: 8, createdAtMs: 2 }
  ]);
  assert.equal(result.price, 105);
  assert.equal(result.quantity, 16);
  assert.equal(result.fills.reduce((sum, fill) => sum + fill.quantity, 0), 16);
  assert.ok(result.fills.every(fill => fill.price === 105));
});

test("call auction tie-breaks by distance to the reference price", () => {
  const orders = [
    { id: "b1", userId: "b1", side: "buy", price: 110, quantity: 10, createdAtMs: 1 },
    { id: "s1", userId: "s1", side: "sell", price: 100, quantity: 10, createdAtMs: 1 }
  ];
  const result = calculateCallAuction(orders, { referencePrice: 108 });
  assert.equal(result.price, 110);
});

test("call auction follows price-time priority and supports partial fills", () => {
  const result = calculateCallAuction([
    { id: "b-old", userId: "buyer-1", side: "buy", price: 120, quantity: 7, createdAtMs: 1 },
    { id: "b-new", userId: "buyer-2", side: "buy", price: 120, quantity: 7, createdAtMs: 2 },
    { id: "s", userId: "seller", side: "sell", price: 120, quantity: 9, createdAtMs: 3 }
  ]);
  assert.equal(result.quantity, 9);
  assert.deepEqual(result.fills.map(fill => [fill.buyOrderId, fill.quantity]), [
    ["b-old", 7], ["b-new", 2]
  ]);
});

test("call auction prevents self-trading while allowing other users to trade", () => {
  const result = calculateCallAuction([
    { id: "self-buy", userId: "same", side: "buy", price: 100, quantity: 5, createdAtMs: 1 },
    { id: "self-sell", userId: "same", side: "sell", price: 100, quantity: 5, createdAtMs: 2 },
    { id: "other-sell", userId: "other", side: "sell", price: 100, quantity: 3, createdAtMs: 3 }
  ]);
  assert.equal(result.quantity, 3);
  assert.ok(result.fills.every(fill => fill.buyerId !== fill.sellerId));
});

test("auction respects available account cash and shares", () => {
  const result = calculateCallAuction([
    { id: "b1", userId: "buyer", side: "buy", price: 100, quantity: 10, createdAtMs: 1 },
    { id: "s1", userId: "seller", side: "sell", price: 100, quantity: 10, createdAtMs: 2 }
  ], {
    feeRate: 0.001,
    accountLimits: {
      buyer: { cash: 300.3 },
      seller: { shares: 4 }
    }
  });
  assert.equal(result.quantity, 3);
});

test("order book aggregation groups levels and sorts best quotes first", () => {
  const book = buildOrderBookLevels([
    { sym: "ABC", side: "buy", lp: 100, q: 5 },
    { sym: "ABC", side: "buy", lp: 105, q: 3 },
    { sym: "ABC", side: "sell", lp: 110, q: 2 },
    { sym: "ABC", side: "sell", lp: 110, q: 4 },
    { sym: "XYZ", side: "sell", lp: 1, q: 99 }
  ], "ABC");
  assert.deepEqual(book.bids.map(item => item.price), [105, 100]);
  assert.deepEqual(book.asks, [{ side: "sell", price: 110, quantity: 6, orderCount: 2 }]);
  assert.equal(book.bidTotal, 8);
  assert.equal(book.askTotal, 6);
});

test("call auction does not reuse cash reserved by another active limit order", () => {
  const result = calculateCallAuction([
    { id: "b1", userId: "buyer", side: "buy", price: 100, quantity: 2, createdAtMs: 1 },
    { id: "b2", userId: "buyer", side: "buy", price: 90, quantity: 2, createdAtMs: 2 },
    { id: "s1", userId: "seller", side: "sell", price: 90, quantity: 10, createdAtMs: 1 }
  ], {
    feeRate: 0.001,
    accountLimits: { buyer: { cash: 300 }, seller: { shares: 10 } }
  });
  assert.equal(result.price, 90);
  assert.equal(result.quantity, 2);
});


test("JPX-style simultaneous auction groups aggregate participant quantity at each price", () => {
  const result = calculateCallAuction([
    { id: "a1", userId: "A", side: "buy", price: 100, quantity: 4, createdAtMs: 100, allocationGroup: 1 },
    { id: "a2", userId: "A", side: "buy", price: 100, quantity: 4, createdAtMs: 200, allocationGroup: 1 },
    { id: "b1", userId: "B", side: "buy", price: 100, quantity: 6, createdAtMs: 1, allocationGroup: 1 },
    { id: "s1", userId: "S", side: "sell", price: 100, quantity: 10, createdAtMs: 1, allocationGroup: 1 }
  ], { simultaneousGroups: [1] });
  assert.equal(result.quantity, 10);
  const byBuyer = new Map();
  for (const fill of result.fills) byBuyer.set(fill.buyerId, (byBuyer.get(fill.buyerId) || 0) + fill.quantity);
  assert.equal(byBuyer.get("A"), 8, "participant A's combined 8-share volume has priority");
  assert.equal(byBuyer.get("B"), 2);
});

test("continuous-session orders keep time priority inside the closing auction", () => {
  const result = calculateCallAuction([
    { id: "old", userId: "A", side: "buy", price: 100, quantity: 6, createdAtMs: 100, allocationGroup: 2 },
    { id: "new", userId: "B", side: "buy", price: 100, quantity: 8, createdAtMs: 200, allocationGroup: 2 },
    { id: "seller", userId: "S", side: "sell", price: 100, quantity: 10, createdAtMs: 1, allocationGroup: 2 }
  ], { simultaneousGroups: [1, 3] });
  assert.deepEqual(result.fills.map(fill => [fill.buyOrderId, fill.quantity]), [
    ["old", 6], ["new", 4]
  ]);
});

test("daily price limits and special quote update widths follow price bands", () => {
  assert.equal(dailyPriceLimitWidth(99), 30);
  assert.equal(dailyPriceLimitWidth(100), 30);
  assert.equal(dailyPriceLimitWidth(100.1), 50);
  assert.deepEqual(dailyPriceLimitBand(99), { lower: 69, upper: 129, width: 30 });
  assert.equal(specialQuoteUpdateWidth(199), 5);
  assert.equal(specialQuoteUpdateWidth(200), 5);
  assert.equal(specialQuoteUpdateWidth(200.1), 8);
});
