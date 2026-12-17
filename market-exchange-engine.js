const EPSILON = 1e-8;

// JPX tick-size tables in effect through 2027-02-28.
// The exchange announced a liquidity-based replacement effective 2027-03-01.
const TOPIX500_TICKS = [
  [1000,0.1],[3000,0.5],[10000,1],[30000,5],[100000,10],[300000,50],
  [1000000,100],[3000000,500],[10000000,1000],[30000000,5000],[Infinity,10000]
];
const OTHER_TICKS = [
  [3000,1],[5000,5],[30000,10],[50000,50],[300000,100],[500000,500],
  [3000000,1000],[5000000,5000],[30000000,10000],[50000000,50000],[Infinity,100000]
];
const PRICE_LIMIT_WIDTHS = [
  [100,30],[200,50],[500,80],[700,100],[1000,150],[1500,300],[2000,400],
  [3000,500],[5000,700],[7000,1000],[10000,1500],[15000,3000],[20000,4000],
  [30000,5000],[50000,7000],[70000,10000],[100000,15000],[150000,30000],
  [200000,40000],[300000,50000],[500000,70000],[700000,100000],
  [1000000,150000],[1500000,300000],[2000000,400000],[3000000,500000],
  [5000000,700000],[7000000,1000000],[10000000,1500000],[15000000,3000000],
  [20000000,4000000],[30000000,5000000],[50000000,7000000],[Infinity,10000000]
];
const SPECIAL_QUOTE_WIDTHS = [
  [200,5],[500,8],[700,10],[1000,15],[1500,30],[2000,40],[3000,50],
  [5000,70],[7000,100],[10000,150],[15000,300],[20000,400],[30000,500],
  [50000,700],[70000,1000],[100000,1500],[150000,3000],[200000,4000],
  [300000,5000],[500000,7000],[700000,10000],[1000000,15000],
  [1500000,30000],[2000000,40000],[3000000,50000],[5000000,70000],
  [7000000,100000],[10000000,150000],[15000000,300000],[20000000,400000],
  [30000000,500000],[50000000,700000],[Infinity,1000000]
];

function lookupStep(table, price, fallback) {
  const value = Number(price);
  if (!Number.isFinite(value) || value <= 0) return fallback;
  return table.find(([upper]) => value <= upper)?.[1] || fallback;
}

function lookupExclusiveStep(table, price, fallback) {
  const value = Number(price);
  if (!Number.isFinite(value) || value <= 0) return fallback;
  return table.find(([upper]) => value < upper)?.[1] || fallback;
}

export function tickSizeForPrice(price, securityClass = "topix500") {
  const table = securityClass === "other" ? OTHER_TICKS : TOPIX500_TICKS;
  return lookupStep(table, price, securityClass === "other" ? 1 : 0.1);
}

export function normalizePriceToTick(price, securityClass = "topix500") {
  const value = Number(price);
  if (!Number.isFinite(value) || value <= 0) return null;
  const tick = tickSizeForPrice(value, securityClass);
  const digits = Math.max(0, (String(tick).split(".")[1] || "").length);
  return Number((Math.round(value / tick) * tick).toFixed(digits));
}

export function isValidTickPrice(price, securityClass = "topix500") {
  const value = Number(price);
  if (!Number.isFinite(value) || value <= 0) return false;
  return Math.abs(value - normalizePriceToTick(value, securityClass)) <= EPSILON;
}

export function dailyPriceLimitWidth(referencePrice) {
  return lookupExclusiveStep(PRICE_LIMIT_WIDTHS, referencePrice, 30);
}

export function dailyPriceLimitBand(referencePrice) {
  const reference = Number(referencePrice);
  if (!Number.isFinite(reference) || reference <= 0) return null;
  const width = dailyPriceLimitWidth(reference);
  return { lower: Math.max(0, reference - width), upper: reference + width, width };
}

export function specialQuoteUpdateWidth(referencePrice) {
  return lookupExclusiveStep(SPECIAL_QUOTE_WIDTHS, referencePrice, 5);
}

function orderTime(order) {
  const value = Number(order?.createdAtMs ?? order?.time);
  return Number.isFinite(value) && value >= 0 ? value : 0;
}

function compareOrders(a, b, side, participantPriority = null, simultaneousGroups = new Set()) {
  const priceOrder = side === "buy"
    ? Number(b.price) - Number(a.price)
    : Number(a.price) - Number(b.price);
  if (priceOrder) return priceOrder;

  const groupA = Math.floor(Number(a.allocationGroup) || 0);
  const groupB = Math.floor(Number(b.allocationGroup) || 0);
  if (groupA !== groupB) return groupA - groupB;

  if (simultaneousGroups.has(groupA) && participantPriority) {
    const keyA = [a.price, groupA, a.userId].join("|");
    const keyB = [b.price, groupB, b.userId].join("|");
    const priorityA = participantPriority.get(keyA) || { quantity: 0, firstAt: 0 };
    const priorityB = participantPriority.get(keyB) || { quantity: 0, firstAt: 0 };
    if (priorityA.quantity !== priorityB.quantity) return priorityB.quantity - priorityA.quantity;
    if (priorityA.firstAt !== priorityB.firstAt) return priorityA.firstAt - priorityB.firstAt;
    const userOrder = String(a.userId || "").localeCompare(String(b.userId || ""));
    if (userOrder) return userOrder;
  }

  return orderTime(a) - orderTime(b) ||
    String(a.id || "").localeCompare(String(b.id || ""));
}

function simulateAtPrice(orders, price, accountLimits, feeRate, simultaneousGroups = new Set()) {
  // For simultaneous call-auction groups, first aggregate each participant's
  // quantity at a price. Larger participant totals receive allocation priority;
  // equal totals are resolved by that participant's earliest order timestamp.
  const participantPriority = new Map();
  for (const order of orders) {
    if (!simultaneousGroups.has(Math.floor(Number(order.allocationGroup) || 0))) continue;
    const key = [order.price, Math.floor(Number(order.allocationGroup) || 0), order.userId].join("|");
    const current = participantPriority.get(key) || { quantity: 0, firstAt: orderTime(order) };
    current.quantity += Math.max(0, Math.floor(Number(order.quantity) || 0));
    current.firstAt = Math.min(current.firstAt, orderTime(order));
    participantPriority.set(key, current);
  }
  const buys = orders.filter(order => order.side === "buy" && Number(order.price) + EPSILON >= price)
    .sort((a, b) => compareOrders(a, b, "buy", participantPriority, simultaneousGroups))
    .map(order => ({ ...order, remaining: Math.max(0, Math.floor(Number(order.quantity))) }));
  const sells = orders.filter(order => order.side === "sell" && Number(order.price) - EPSILON <= price)
    .sort((a, b) => compareOrders(a, b, "sell", participantPriority, simultaneousGroups))
    .map(order => ({ ...order, remaining: Math.max(0, Math.floor(Number(order.quantity))) }));

  const cashLeft = new Map();
  const sharesLeft = new Map();
  const buyReserveByOrder = new Map();
  const sellReserveByOrder = new Map();
  const totalBuyReserve = new Map();
  const totalSellReserve = new Map();
  for (const order of orders) {
    const id = String(order.userId || "");
    if (order.side === "buy") {
      const reserve = order.quantity * order.price * (1 + feeRate);
      buyReserveByOrder.set(order.id, reserve);
      totalBuyReserve.set(id, (totalBuyReserve.get(id) || 0) + reserve);
    } else if (order.side === "sell") {
      sellReserveByOrder.set(order.id, order.quantity);
      totalSellReserve.set(id, (totalSellReserve.get(id) || 0) + order.quantity);
    }
  }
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
      // Self-trade prevention: preserve the older order; for equal timestamps,
      // preserve the lexicographically smaller order ID.
      const buyTime = orderTime(buy);
      const sellTime = orderTime(sell);
      const retainBuy = buyTime < sellTime ||
        (buyTime === sellTime && String(buy.id).localeCompare(String(sell.id)) <= 0);
      if (retainBuy) sellIndex++;
      else buyIndex++;
      continue;
    }

    const buyerId = String(buy.userId || "");
    const sellerId = String(sell.userId || "");
    const buyerOtherReserve = Math.max(0, (totalBuyReserve.get(buyerId) || 0) -
      (buyReserveByOrder.get(buy.id) || 0));
    const buyerAvailableCash = cashLeft.get(buyerId) - buyerOtherReserve;
    const affordable = unitCost > 0
      ? Math.floor((buyerAvailableCash + EPSILON) / unitCost)
      : 0;
    const sellerOtherReserve = Math.max(0, (totalSellReserve.get(sellerId) || 0) -
      (sellReserveByOrder.get(sell.id) || 0));
    const availableShares = Math.max(0, sharesLeft.get(sellerId) - sellerOtherReserve);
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
    buyReserveByOrder.set(buy.id, Math.max(0, (buyReserveByOrder.get(buy.id) || 0) -
      fillQuantity * buy.price * (1 + feeRate)));
    totalBuyReserve.set(buyerId, Math.max(0, (totalBuyReserve.get(buyerId) || 0) -
      fillQuantity * buy.price * (1 + feeRate)));
    sharesLeft.set(sellerId, sharesLeft.get(sellerId) - fillQuantity);
    sellReserveByOrder.set(sell.id, Math.max(0, (sellReserveByOrder.get(sell.id) || 0) - fillQuantity));
    totalSellReserve.set(sellerId, Math.max(0, (totalSellReserve.get(sellerId) || 0) - fillQuantity));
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
  const simultaneousGroups = new Set((Array.isArray(options.simultaneousGroups)
    ? options.simultaneousGroups : []).map(value => Math.max(0, Math.floor(Number(value) || 0))));
  const securityClass = options.securityClass === "other" ? "other" : "topix500";
  const orders = (Array.isArray(inputOrders) ? inputOrders : []).map((order, index) => ({
    id: String(order?.id || "order-" + index),
    userId: String(order?.userId || ""),
    side: String(order?.side || "").toLowerCase(),
    price: Number(order?.price),
    quantity: Math.floor(Number(order?.quantity)),
    createdAtMs: orderTime(order),
    allocationGroup: Math.max(0, Math.floor(Number(order?.allocationGroup) || 0))
  })).filter(order => ["buy", "sell"].includes(order.side) &&
    Number.isFinite(order.price) && order.price > 0 && isValidTickPrice(order.price, securityClass) &&
    Number.isSafeInteger(order.quantity) && order.quantity > 0 && order.userId);

  const candidates = [...new Set(orders.map(order => order.price))].sort((a, b) => a - b);
  if (!candidates.length) return { price: null, quantity: 0, imbalance: 0, demand: 0, supply: 0, fills: [] };

  const evaluations = candidates.map(price => {
    const demand = orders.filter(order => order.side === "buy" && order.price + EPSILON >= price)
      .reduce((sum, order) => sum + order.quantity, 0);
    const supply = orders.filter(order => order.side === "sell" && order.price - EPSILON <= price)
      .reduce((sum, order) => sum + order.quantity, 0);
    const simulated = simulateAtPrice(orders, price, accountLimits, feeRate, simultaneousGroups);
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
