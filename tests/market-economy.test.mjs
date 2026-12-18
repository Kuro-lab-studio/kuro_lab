import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeBusinessOffer,
  normalizeBusinessPortfolio,
  calculateNpcMarketCycle,
  calculateAiBusinessMetrics,
  calculateNpcChurnPct,
  reviewUnlimitedSupply,
  getSupplyReviewInput,
  getAiCostProfile,
  getSupplyReviewKey,
  removeAutomatedFinancialRecords
} from "../market-economy-d1.js";

function offer(overrides = {}) {
  return {
    id: "offer-a",
    name: "テスト商品",
    model: "goods",
    segment: "food",
    price: 180,
    unitCost: 80,
    fixedCost: 1000,
    capacity: 10000,
    quality: 3,
    churnPct: 5,
    active: true,
    ...overrides
  };
}

test("one-time cleanup removes legacy automated statements and performance histories but keeps current/manual data", () => {
  const state = {
    corp: {
      KFA: {
        fin: [
          { q: "NPC record", source: "npc-market" },
          { q: "AI record", source: "ai-management" },
          { q: "NPC市場決算 2026-01-01" },
          { q: "AI経営シミュレーション 第3期" },
          { q: "Manual record", source: "manual" },
          { q: "Legacy manual record" }
        ],
        business: {
          lastCycleAt: "2026-01-02T00:00:00.000Z",
          lastRevenue: 1250,
          performanceHistory: [{ at: "2026-01-01" }, { at: "2026-01-02" }]
        },
        aiManagement: {
          lastDecisionAt: "2026-01-02T00:00:00.000Z",
          lastRevenue: 800,
          performanceHistory: [{ at: "2026-01-02" }]
        }
      },
      KFB: {
        fin: [{ q: "Another NPC record", source: "npc-market" }],
        business: { performanceHistory: [{ at: "2026-01-01" }] }
      },
      __MARKET_ECONOMY__: { lastProcessedAt: 123, fin: [{ q: "metadata is not a company" }] }
    }
  };
  const removed = removeAutomatedFinancialRecords(state);
  assert.deepEqual(removed, {
    npcMarket: 3, aiManagement: 2, total: 5,
    npcPerformanceHistory: 3, aiPerformanceHistory: 1, performanceHistoryTotal: 4
  });
  assert.deepEqual(state.corp.KFA.fin.map(row => row.q), ["Manual record", "Legacy manual record"]);
  assert.equal(state.corp.KFA.business.performanceHistory.length, 0);
  assert.equal(state.corp.KFA.business.performanceHistoryCleared, true);
  assert.equal(state.corp.KFA.business.lastRevenue, 1250);
  assert.equal(state.corp.KFA.aiManagement.performanceHistory.length, 0);
  assert.equal(state.corp.KFA.aiManagement.performanceHistoryCleared, true);
  assert.equal(state.corp.KFB.business.performanceHistory.length, 0);
  assert.equal(state.corp.KFB.business.performanceHistoryCleared, true);
  assert.equal(state.corp.__MARKET_ECONOMY__.lastProcessedAt, 123);
  assert.equal(state.corp.__MARKET_ECONOMY__.fin[0].q, "metadata is not a company");
});

test("business offers reject invalid prices and normalize a bounded portfolio", () => {
  assert.equal(normalizeBusinessOffer(offer({ price: 0 })), null);
  const portfolio = normalizeBusinessPortfolio({ offers: [offer(), offer({ id: "offer-b" }), offer({ id: "bad", price: -1 })] });
  assert.equal(portfolio.offers.length, 2);
  assert.equal(portfolio.offers[0].price, 180);
  assert.equal(portfolio.offers[0].unitCost, calculateAiBusinessMetrics(offer()).unitCost);
  assert.equal(portfolio.offers[0].quality, calculateAiBusinessMetrics(offer()).quality);
});

test("one shared NPC food market is divided between competing companies", () => {
  const result = calculateNpcMarketCycle([
    { symbol: "KFA", business: { offers: [offer()] }, reputation: 50 },
    { symbol: "KFB", business: { offers: [offer({ id: "offer-b", name: "競合商品" })] }, reputation: 50 }
  ], "2026-12-12T00:00:00.000Z");
  assert.equal(result.population, 100000);
  assert.equal(result.companies.length, 2);
  assert.equal(result.companies.reduce((sum, company) => sum + company.sales, 0), 4200);
  assert.equal(result.companies[0].sales, 2100);
  assert.ok(result.companies[0].netProfit > 0);
});

test("company-set higher prices reduce demand in the same product market", () => {
  const low = calculateNpcMarketCycle([
    { symbol: "KFA", business: { offers: [offer()] }, reputation: 50 }
  ]);
  const high = calculateNpcMarketCycle([
    { symbol: "KFA", business: { offers: [offer({ price: 360 })] }, reputation: 50 }
  ]);
  assert.ok(high.companies[0].sales < low.companies[0].sales);
});

test("legacy per-cycle supply caps are converted to an equivalent hourly cap", () => {
  const result = calculateNpcMarketCycle([
    { symbol: "KFA", business: { offers: [offer({ capacity: 25 })] }, reputation: 50 }
  ]);
  assert.equal(result.companies[0].sales, 25);
  assert.equal(result.companies[0].offers[0].capacityPerHour, 100);
});

test("hourly supply limits are converted to a 15-minute quarter", () => {
  const result = calculateNpcMarketCycle([
    { symbol: "KFA", business: { offers: [offer({ capacityPerHour: 100 })] }, reputation: 50 }
  ]);
  assert.equal(result.companies[0].sales, 25);
});

test("fractional hourly supply is carried between 15-minute cycles", () => {
  let currentOffers = [offer({ capacityPerHour: 3 })];
  let totalSales = 0;
  for (let cycle = 0; cycle < 4; cycle += 1) {
    const result = calculateNpcMarketCycle([
      { symbol: "KFA", business: { offers: currentOffers }, reputation: 50 }
    ]);
    totalSales += result.companies[0].sales;
    currentOffers = result.companies[0].offers;
  }
  assert.equal(totalSales, 3);
});

test("subscription customers accumulate and monthly revenue follows active contracts", () => {
  const subscription = offer({
    id: "cloud-plan",
    name: "クラウド月額プラン",
    model: "subscription",
    segment: "it",
    price: 1200,
    unitCost: 100,
    fixedCost: 5000,
    capacity: 10000,
    churnPct: 10
  });
  const first = calculateNpcMarketCycle([
    { symbol: "KIT", business: { offers: [subscription] }, reputation: 50 }
  ]);
  assert.equal(first.companies[0].newCustomers, 900);
  assert.equal(first.companies[0].activeCustomers, 900);
  const second = calculateNpcMarketCycle([
    { symbol: "KIT", business: { offers: first.companies[0].offers }, reputation: 50 }
  ]);
  const churned = Math.floor(900 * first.companies[0].offers[0].churnPct / 100);
  assert.equal(second.companies[0].activeCustomers, 900 - churned + 900);
  assert.equal(second.companies[0].revenue, (900 - churned + 900) * 1200);
});

test("inactive offers do not generate sales or company outcomes", () => {
  const result = calculateNpcMarketCycle([
    { symbol: "KFA", business: { offers: [offer({ active: false })] }, reputation: 50 }
  ]);
  assert.equal(result.companies.length, 0);
});

test("pausing a subscription cancels its aggregate NPC customers next cycle", () => {
  const result = calculateNpcMarketCycle([
    {
      symbol: "KIT",
      business: {
        offers: [offer({
          id: "paused-plan",
          model: "subscription",
          segment: "it",
          price: 1200,
          customers: 250,
          active: false,
          churnPct: 5,
          capacity: 10000
        })]
      },
      reputation: 50
    }
  ]);
  assert.equal(result.companies[0].newCustomers, 0);
  assert.equal(result.companies[0].activeCustomers, 0);
  assert.equal(result.companies[0].revenue, 0);
});

test("subscription market cannot exceed the virtual NPC population", () => {
  const result = calculateNpcMarketCycle([
    {
      symbol: "KIT",
      business: {
        offers: [offer({
          id: "full-market",
          model: "subscription",
          segment: "it",
          price: 1200,
          customers: 100000,
          churnPct: 0,
          capacity: 10000
        })]
      },
      reputation: 50
    }
  ]);
  assert.ok(result.companies[0].newCustomers > 0);
  assert.ok(result.companies[0].activeCustomers <= 100000);
});

test("adding many offers does not multiply a company's share of the shared market", () => {
  const portfolio = Array.from({ length: 10 }, (_, index) => offer({
    id: "food-" + index,
    name: "食品 " + index
  }));
  const result = calculateNpcMarketCycle([
    { symbol: "KFA", business: { offers: portfolio }, reputation: 50 },
    { symbol: "KFB", business: { offers: [offer({ id: "single", name: "競合商品" })] }, reputation: 50 }
  ]);
  const aSales = result.companies.find(company => company.symbol === "KFA").sales;
  const bSales = result.companies.find(company => company.symbol === "KFB").sales;
  assert.equal(aSales, bSales);
});

test("AI automatically estimates unit cost and quality from model, industry and price", () => {
  const standard = calculateAiBusinessMetrics({ model: "goods", segment: "food", price: 180 });
  const premium = calculateAiBusinessMetrics({ model: "goods", segment: "food", price: 540 });
  assert.ok(standard.unitCost > 0);
  assert.ok(standard.unitCost < 180);
  assert.ok(premium.unitCost > standard.unitCost);
  assert.ok(premium.quality > standard.quality);
});

test("telecom subscriptions use a low marginal-cost profile and separate shared infrastructure", () => {
  const profile = getAiCostProfile("subscription", "communication", 900);
  assert.ok(profile.targetRatio < 0.15);
  assert.ok(profile.targetUnitCost < 120);
  assert.ok(profile.maxUnitCost < 230);
  assert.match(profile.basis, /基地局/);

  const input = getSupplyReviewInput({
    name: "携帯キャリア月額プラン",
    model: "subscription",
    segment: "other",
    price: 900,
    fixedCost: 500000
  }, { sec: "通信事業", biz: "携帯通信キャリア" });
  assert.equal(input.costProfile.segment, "communication");
  assert.equal(input.costProfile.inferredFromBusiness, true);
  assert.equal(input.fixedCost, 500000);
});

test("NPC churn rises with an expensive subscription and improves with quality and reputation", () => {
  const baseline = { model: "subscription", segment: "it", price: 1200, quality: 3 };
  const expensive = { ...baseline, price: 3000 };
  const premiumQuality = { ...expensive, quality: 5 };
  assert.ok(calculateNpcChurnPct(expensive, 50) > calculateNpcChurnPct(baseline, 50));
  assert.ok(calculateNpcChurnPct(premiumQuality, 90) < calculateNpcChurnPct(expensive, 50));
});

test("unlimited supply requests remain queued until a Workers AI verdict is saved", () => {
  const review = reviewUnlimitedSupply({
    name: "セキュリティソフト",
    model: "subscription",
    segment: "it",
    unlimitedRequested: true
  });
  assert.equal(review.status, "pending");
  assert.equal(review.approved, false);
  assert.equal(review.source, "queue");
});

test("physical goods stay under their hourly cap while the AI review is queued", () => {
  const result = calculateNpcMarketCycle([
    { symbol: "KFA", business: { offers: [offer({
      name: "天然水",
      capacity: 10000,
      capacityPerHour: 4,
      unlimitedRequested: true
    })] }, reputation: 50 }
  ]);
  assert.equal(result.companies[0].offers[0].supplyReview.status, "pending");
  assert.equal(result.companies[0].sales, 1);
});

test("security software keeps its cap until the queued AI verdict approves it", () => {
  const result = calculateNpcMarketCycle([
    { symbol: "KIT", business: { offers: [offer({
      name: "セキュリティソフト",
      model: "subscription",
      segment: "it",
      price: 1200,
      capacity: 1,
      capacityPerHour: 4,
      unlimitedRequested: true
    })] }, reputation: 50 }
  ]);
  assert.equal(result.companies[0].offers[0].supplyReview.status, "pending");
  assert.equal(result.companies[0].sales, 1);
});

test("cloud infrastructure waits for AI review and remains capacity-limited", () => {
  const review = reviewUnlimitedSupply({
    name: "クラウドホスティング",
    model: "subscription",
    segment: "it",
    unlimitedRequested: true
  });
  assert.equal(review.status, "pending");
  assert.equal(review.approved, false);
});


test("a stored Workers AI verdict is reused only for the same company and product details", () => {
  const value = {
    name: "セキュリティソフト",
    model: "subscription",
    segment: "it",
    unlimitedRequested: true
  };
  const info = { sec: "IT", biz: "ダウンロード型セキュリティソフトの販売" };
  const reviewKey = getSupplyReviewKey(value, info);
  const stored = {
    source: "workers_ai",
    reviewKey,
    status: "approved",
    confidence: 98,
    reason: "ダウンロード型ライセンスで、物理在庫や稼働容量に依存しないため。"
  };
  assert.equal(reviewUnlimitedSupply({ ...value, supplyReview: stored }, info).status, "approved");
  assert.equal(reviewUnlimitedSupply({ ...value, supplyReview: stored }, { ...info, biz: "クラウド監視サービス" }).status, "pending");
});


test("new products stay out of NPC sales until their queued AI assessment completes", () => {
  const pending = offer({
    aiMetricsReview: {
      version: 1,
      status: "pending",
      source: "queue",
      reason: "AI原価・品質判定待ち"
    }
  });
  const result = calculateNpcMarketCycle([
    { symbol: "KFA", business: { offers: [pending] }, reputation: 50 }
  ]);
  assert.equal(result.companies.length, 0);
});

test("Workers AI product cost and quality are reused only while the reviewed details match", () => {
  const value = offer({ price: 240, capacityPerHour: 800, unlimitedRequested: false });
  const info = { sec: "IT", biz: "ソフトウェアの販売" };
  const reviewKey = getSupplyReviewKey(value, info);
  const reviewed = {
    source: "workers_ai",
    status: "completed",
    reviewKey,
    unitCost: 88,
    quality: 5,
    reason: "ダウンロード型ソフトウェアの原価と品質を判定しました。"
  };
  const current = normalizeBusinessOffer({ ...value, aiMetricsReview: reviewed }, 0, info);
  assert.equal(current.unitCost, 88);
  assert.equal(current.quality, 5);
  assert.equal(current.aiMetricsReview.status, "completed");

  const changed = normalizeBusinessOffer({ ...value, price: 300, aiMetricsReview: reviewed }, 0, info);
  assert.notEqual(changed.aiMetricsReview.status, "completed");
  assert.equal(changed.aiMetricsReview.status, "pending");
});
