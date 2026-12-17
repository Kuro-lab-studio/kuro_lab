const EPSILON = 1e-8;

export function tickSizeForPrice(price) {
  const value = Number(price);
  if (!Number.isFinite(value) || value <= 0) return 0.01;
  if (value < 1000) return 0.01;
  if (value < 5000) return 0.1;
  return 1;
}

export function normalizePriceToTick(price) {
  const value = Number(price);
  if (!Number.isFinite(value) || value <= 0) return null;
  const tick = tickSizeForPrice(value);
  const digits = tick < 1 ? (tick === 0.1 ? 1 : 2) : 0;
  return Number((Math.round(value / tick) * tick).toFixed(digits));
}

export function isValidTickPrice(price) {
  const value = Number(price);
  if (!Number.isFinite(value) || value <= 0) return false;
  return Math.abs(value - normalizePriceToTick(value)) <= EPSILON;
}

function orderTime(order) {
  const value = Number(order?.createdAtMs ?? order?.time);
  return Number.isFinite(value) && value >= 0 ? value : 0;
}

function compareOrders(a, b, side) {
  const priceOrder = side === "buy" ? Number(b.price) - Number(a.price) : Number(a.price) - Number(b.price);
  return priceOrder || orderTime(a) - orderTime(b) ||
    String(a.id || "").localeCompare(String(b.id || ""));
}

function simulateAtPrice(orders, price, accountLimits, feeRate) {
  const buys = orders.filter(order => order.side === "buy" && Number(order.price) + EPSILON >= price)
    .sort((a, b) => compareOrders(a, b, "buy"))
    .map(order => ({ ...order, remaining: Math.max(0, Math.floor(Number(order.quantity))) }));
  const sells = orders.filter(order => order.side === "sell" && Number(order.price) - EPSILON <= price)
    .sort((a, b) => compareOrders(a, b, "sell"))
    .map(order => ({ ...order, remaining: Math.max(0, Math.floor(Number(order.quantity))) }));

  const cashLeft = new Map();
  const sharesLeft = new Map();
  for (const order of buys) {
    const id = String(order.userId || "");
    if (!cashLeft.has(id)) {
      const raw = Number(accountLimits[id]?.cash);
      cashLeft.set(id, Number.isFinite(raw) ? Math.max(0, raw) : Infinity);
    }
  }
  for (const order of sells) {
    const id = String(order.userId || "");
    if (!sharesLeft.has(id)) {
      const raw = Number(accountLimits[id]?.shares);
      sharesLeft.set(id, Number.isFinite(raw) ? Math.max(0, Math.floor(raw)) : Infinity);
    }
  }

  const fills = [];
  let buyIndex = 0;
  let sellIndex = 0;
  let quantity = 0;
  const unitCost = price * (1 + feeRate);

  while (buyIndex < buys.length && sellIndex < sells.length) {
    const buy = buys[buyIndex];
    const sell = sells[sellIndex];
    if (buy.remaining <= 0) { buyIndex++; continue; }
    if (sell.remaining <= 0) { sellIndex++; continue; }

    if (String(buy.userId || "") === String(sell.userId || "")) {
      // Self-trade prevention: retain the order with the higher priority and
      // skip the lower-priority order for this auction.
      const buyIsHigherPriority = compareOrders(buy, buys.find(item => item.id === buy.id) || buy, "buy") === 0;
      const buyPriority = [-Number(buy.price), orderTime(buy), String(buy.id || "")].join("|");
      const sellPriority = [Number(sell.price), orderTime(sell), String(sell.id || "")].join("|");
      const buyKey = [Number(buy.price), -orderTime(buy), String(buy.id || "")].join("|");
      const sellKey = [-Number(sell.price), -orderTime(sell), String(sell.id || "")].join("|");
      void buyIsHigherPriority; void buyPriority; void sellPriority;
      const buyRank = [-Number(buy.price), orderTime(buy), String(buy.id || "")];
      const sellRank = [Number(sell.price), orderTime(sell), String(sell.id || "")];
      let skipBuy = false;
      for (let index = 0; index < Math.max(buyRank.length, sellRank.length); index++) {
        if (buyRank[index] === sellRank[index]) continue;
        skipBuy = buyRank[index] > sellRank[index];
        break;
      }
      if (skipBuy) { buyIndex++; } else { sellIndex++; }
      continue;
    }

    const buyerId = String(buy.userId || "");
    const sellerId = String(sell.userId || "");
    const affordable = unitCost > 0
      ? Math.floor((cashLeft.get(buyerId) + EPSILON) / unitCost)
      : 0;
    const availableShares = sharesLeft.get(sellerId);
    const fillQuantity = Math.min(
      buy.remaining,
      sell.remaining,
      affordable,
      availableShares
    );
    if (!(fillQuantity > 0)) {
      if (!(affordable > 0)) buyIndex++;
      if (!(availableShares > 0)) sellIndex++;
      if (affordable > 0 && availableShares > 0) break;
      continue;
    }

    fills.push({
      buyOrderId: String(buy.id || ""),
      sellOrderId: String(sell.id || ""),
      buyerId,
      sellerId,
      quantity: fillQuantity,
      price
    });
    buy.remaining -= fillQuantity;
    sell.remaining -= fillQuantity;
    cashLeft.set(buyerId, cashLeft.get(buyerId) - fillQuantity * unitCost);
    sharesLeft.set(sellerId, availableShares - fillQuantity);
    quantity += fillQuantity;
  }

  return { fills, quantity };
}

export function calculateCallAuction(inputOrders, options = {}) {
  const feeRate = Number.isFinite(Number(options.feeRate)) && Number(options.feeRate) >= 0
    ? Number(options.feeRate) : 0;
  const referencePrice = Number(options.referencePrice) > 0
    ? Number(options.referencePrice) : 0;
  const accountLimits = options.accountLimits && typeof options.accountLimits === "object"
    ? options.accountLimits : {};
  const orders = (Array.isArray(inputOrders) ? inputOrders : []).map((order, index) => ({
    id: String(order?.id || "order-" + index),
    userId: String(order?.userId || ""),
    side: String(order?.side || "").toLowerCase(),
    price: Number(order?.price),
    quantity: Math.floor(Number(order?.quantity)),
    createdAtMs: orderTime(order)
  })).filter(order => ["buy", "sell"].includes(order.side) &&
    Number.isFinite(order.price) && order.price > 0 && isValidTickPrice(order.price) &&
    Number.isSafeInteger(order.quantity) && order.quantity > 0 && order.userId);

  const candidates = [...new Set(orders.map(order => order.price))].sort((a, b) => a - b);
  if (!candidates.length) return { price: null, quantity: 0, imbalance: 0, demand: 0, supply: 0, fills: [] };

  const evaluations = candidates.map(price => {
    const demand = orders.filter(order => order.side === "buy" && order.price + EPSILON >= price)
      .reduce((sum, order) => sum + order.quantity, 0);
    const supply = orders.filter(order => order.side === "sell" && order.price - EPSILON <= price)
      .reduce((sum, order) => sum + order.quantity, 0);
    const simulated = simulateAtPrice(orders, price, accountLimits, feeRate);
    return {
      price,
      quantity: simulated.quantity,
      demand,
      supply,
      imbalance: Math.abs(demand - supply),
      distance: referencePrice > 0 ? Math.abs(price - referencePrice) : 0,
      fills: simulated.fills
    };
  });

  evaluations.sort((a, b) =>
    b.quantity - a.quantity ||
    a.imbalance - b.imbalance ||
    (referencePrice > 0 ? a.distance - b.distance : a.price - b.price) ||
    a.price - b.price
  );
  const best = evaluations[0];
  if (!best || best.quantity <= 0) {
    return {
      price: null, quantity: 0, imbalance: best?.imbalance || 0,
      demand: best?.demand || 0, supply: best?.supply || 0, fills: []
    };
  }
  return {
    price: best.price,
    quantity: best.quantity,
    imbalance: best.imbalance,
    demand: best.demand,
    supply: best.supply,
    fills: best.fills
  };
}

export function buildOrderBookLevels(orders, symbol = null, depth = 10) {
  const levels = new Map();
  for (const order of Array.isArray(orders) ? orders : []) {
    if (symbol && String(order?.symbol || order?.sym || "").toUpperCase() !== String(symbol).toUpperCase()) continue;
    const side = String(order?.side || "").toLowerCase();
    const price = Number(order?.price ?? order?.lp);
    const quantity = Math.floor(Number(order?.quantity ?? order?.q));
    if (!["buy", "sell"].includes(side) || !Number.isFinite(price) || price <= 0 ||
        !Number.isSafeInteger(quantity) || quantity <= 0) continue;
    const key = side + "|" + price;
    const current = levels.get(key) || { side, price, quantity: 0, orderCount: 0 };
    current.quantity += quantity;
    current.orderCount += 1;
    levels.set(key, current);
  }
  const rows = [...levels.values()];
  const asks = rows.filter(item => item.side === "sell")
    .sort((a, b) => a.price - b.price).slice(0, Math.max(1, depth));
  const bids = rows.filter(item => item.side === "buy")
    .sort((a, b) => b.price - a.price).slice(0, Math.max(1, depth));
  return {
    asks, bids,
    askTotal: asks.reduce((sum, item) => sum + item.quantity, 0),
    bidTotal: bids.reduce((sum, item) => sum + item.quantity, 0),
    askOrderCount: asks.reduce((sum, item) => sum + item.orderCount, 0),
    bidOrderCount: bids.reduce((sum, item) => sum + item.orderCount, 0)
  };
}
