import { marketGetSharedRow, marketNormalizeState, marketParseJson } from "./kuro-market-d1.js";

import { getKuroMarketDb } from "./kuro-market-turso-db.js";
import { appendMarketPerformanceHistory } from "./market-performance-history.js";

const NPC_MARKET_POPULATION = 100000;
const ECONOMY_INTERVAL_MS = 15 * 60 * 1000;
const ECONOMY_META_KEY = "__MARKET_ECONOMY__";
const MODELS = new Set(["goods", "subscription", "service", "booking", "advertising"]);
const SEGMENTS = new Set([
  "food", "beverage", "daily", "apparel", "manufacturing", "it", "communication",
  "transport", "lodging", "finance", "media", "entertainment", "energy", "realestate", "other"
]);
const MODEL_LABELS = {
  goods: "商品販売", subscription: "サブスクリプション", service: "都度サービス",
  booking: "予約・宿泊", advertising: "広告契約"
};
const SEGMENT_LABELS = {
  food: "食品", beverage: "飲料", daily: "日用品", apparel: "アパレル",
  manufacturing: "製造", it: "IT", communication: "通信", transport: "運輸",
  lodging: "宿泊", finance: "金融", media: "メディア", entertainment: "娯楽",
  energy: "エネルギー", realestate: "不動産", other: "その他"
};
const MARKET_DEMAND = {
  "goods:food": 4200, "goods:beverage": 4600, "goods:daily": 2800,
  "goods:apparel": 1500, "goods:manufacturing": 1100, "goods:other": 1400,
  "subscription:it": 900, "subscription:communication": 1300,
  "subscription:entertainment": 850, "subscription:finance": 450,
  "subscription:media": 350, "subscription:other": 400,
  "service:food": 900, "service:transport": 1500, "service:finance": 850,
  "service:energy": 1000, "service:entertainment": 900, "service:other": 750,
  "booking:lodging": 850, "booking:realestate": 280,
  "booking:transport": 450, "booking:other": 250,
  "advertising:media": 650, "advertising:it": 350, "advertising:other": 220
};
const REFERENCE_PRICE = {
  "goods:food": 180, "goods:beverage": 150, "goods:daily": 260,
  "goods:apparel": 3200, "goods:manufacturing": 9000, "goods:other": 600,
  "subscription:it": 1200, "subscription:communication": 900,
  "subscription:entertainment": 1000, "subscription:finance": 1500,
  "subscription:media": 800, "subscription:other": 900,
  "service:food": 500, "service:transport": 800, "service:finance": 1600,
  "service:energy": 900, "service:entertainment": 700, "service:other": 700,
  "booking:lodging": 9000, "booking:realestate": 12000,
  "booking:transport": 2500, "booking:other": 1800,
  "advertising:media": 3000, "advertising:it": 2500, "advertising:other": 1800
};
const RECURRING_MODELS = new Set(["subscription", "advertising"]);

function num(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}
function clamp(value, min, max) {
  return Math.min(max, Math.max(min, num(value, min)));
}
function money(value) {
  return Math.round(num(value) * 100) / 100;
}
function cleanText(value, max, fallback = "") {
  return String(value || "").replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max) || fallback;
}
function modelKey(offer) {
  return offer.model + ":" + offer.segment;
}
function marketAnchor(offer) {
  return REFERENCE_PRICE[modelKey(offer)] || 700;
}
function marketDemand(offer) {
  return MARKET_DEMAND[modelKey(offer)] || 500;
}
function demandPriceFactor(offer) {
  return clamp(Math.pow(marketAnchor(offer) / offer.price, 0.55), 0.25, 1.6);
}

const SEGMENT_COST_FACTOR = {
  food: 1.0, beverage: 0.82, daily: 0.92, apparel: 1.08, manufacturing: 1.22,
  it: 0.78, communication: 0.62, transport: 1.12, lodging: 1.18,
  finance: 0.48, media: 0.58, entertainment: 0.72, energy: 1.15,
  realestate: 1.2, other: 0.9
};
const MODEL_COST_RATIO = {
  goods: 0.48, subscription: 0.2, service: 0.3, booking: 0.5, advertising: 0.1
};
const AI_COST_BASIS = {
  food: "食品: 原材料・加工・包装・廃棄・配送など販売量に連動する費用",
  beverage: "飲料: 原料・容器・充填・包装・配送など販売量に連動する費用",
  daily: "日用品: 仕入・材料・包装・物流など販売数量に連動する費用",
  apparel: "アパレル: 生地・縫製・加工・包装・物流など販売数量に連動する費用",
  manufacturing: "製造: 材料・部品・組立・歩留まり・個別物流など生産量に連動する費用",
  it: "IT: 契約ごとのクラウド利用量・外部API・ライセンス・決済など。共通開発費は固定費",
  communication: "通信: 契約や通信量に応じた回線卸・相互接続・ローミング等。基地局・ネットワーク設備・共通保守などは固定費側に分離",
  transport: "運輸: 燃料・外注輸送・通行料・荷役など運行量に連動する費用",
  lodging: "宿泊: 清掃・リネン・アメニティ・予約決済・追加光熱など宿泊数に連動する費用",
  finance: "金融: 決済ネットワーク・外部接続・取引処理など取引量に連動する費用。共通システム・規制対応は固定費",
  media: "メディア: 配信帯域・権利料・広告配信など視聴・配信量に連動する費用",
  entertainment: "娯楽: 消耗品・出演料歩合・決済・利用量に連動する費用",
  energy: "エネルギー: 燃料・電力調達・送配電ロスなど供給量に連動する費用",
  realestate: "不動産: 仲介歩合・契約処理・物件ごとの外注費など取引に連動する費用",
  other: "その他: 商品・サービスの提供1単位に直接追加される費用"
};

export function getAiCostProfile(modelValue, segmentValue, priceValue) {
  const model = MODELS.has(String(modelValue || "")) ? String(modelValue) : "goods";
  const segment = SEGMENTS.has(String(segmentValue || "")) ? String(segmentValue) : "other";
  const price = Math.max(0.01, num(priceValue, 0.01));
  const targetRatio = clamp(
    (MODEL_COST_RATIO[model] || 0.4) * (SEGMENT_COST_FACTOR[segment] || 0.9),
    0.01,
    0.85
  );
  // Mobile/telecom subscriptions commonly have low marginal cost per additional
  // contract; keep shared network investment and common maintenance in fixedCost.
  const minMultiplier = model === "subscription" && segment === "communication" ? 0.5 : 0.6;
  const maxMultiplier = model === "subscription" && segment === "communication" ? 2.0 : 1.65;
  const minRatio = clamp(targetRatio * minMultiplier, 0.005, targetRatio);
  const maxRatio = clamp(targetRatio * maxMultiplier, targetRatio, 0.88);
  return {
    version: 1,
    model,
    segment,
    targetRatio: Math.round(targetRatio * 10000) / 10000,
    minRatio: Math.round(minRatio * 10000) / 10000,
    maxRatio: Math.round(maxRatio * 10000) / 10000,
    targetUnitCost: money(price * targetRatio),
    minUnitCost: money(price * minRatio),
    maxUnitCost: money(price * maxRatio),
    basis: AI_COST_BASIS[segment] || AI_COST_BASIS.other
  };
}

// Lightweight management-AI estimates: no per-NPC calls or generative requests.
export function calculateAiBusinessMetrics(value) {
  const model = MODELS.has(String(value?.model || "")) ? String(value.model) : "goods";
  const segment = SEGMENTS.has(String(value?.segment || "")) ? String(value.segment) : "other";
  const price = Math.max(0.01, num(value?.price, 0.01));
  const anchor = REFERENCE_PRICE[model + ":" + segment] || 700;
  const pricePosition = price / anchor;
  const quality = Math.round(clamp(3 + Math.log2(Math.max(0.25, pricePosition)) * 0.8, 1, 5));
  const costProfile = getAiCostProfile(model, segment, price);
  return { unitCost: costProfile.targetUnitCost, quality };
}

export function calculateNpcChurnPct(offer, reputation = 50) {
  const anchor = marketAnchor(offer);
  const pricePressure = Math.max(0, Math.log2(Math.max(0.25, offer.price / anchor)));
  const qualityRelief = (offer.quality - 3) * 1.15;
  const reputationRelief = (clamp(reputation, 0, 100) - 50) * 0.035;
  const modelBase = offer.model === "advertising" ? 3.2 : 5.2;
  return money(clamp(modelBase + pricePressure * 4.2 - qualityRelief - reputationRelief, 1, 25));
}

export function getSupplyReviewInput(value, companyInfo = {}) {
  const model = MODELS.has(String(value?.model || "")) ? String(value.model) : "goods";
  const segment = SEGMENTS.has(String(value?.segment || "")) ? String(value.segment) : "other";
  const name = cleanText(value?.name, 48, "");
  const price = money(clamp(value?.price, 0.01, 1e9));
  const companyIndustry = cleanText(companyInfo?.sec, 100, "");
  const companyBusiness = cleanText(companyInfo?.biz, 500, "");
  const communicationBusiness = /通信キャリア|携帯キャリア|通信事業|携帯電話事業|移動体通信|通信回線事業|モバイル通信|telecom(?:munications)? carrier|mobile carrier|telecom operator/i
    .test([name, companyIndustry, companyBusiness].join(" "));
  const costSegment = communicationBusiness ? "communication" : segment;
  const costProfile = getAiCostProfile(model, costSegment, price);
  return {
    name,
    model,
    modelLabel: MODEL_LABELS[model] || model,
    segment,
    segmentLabel: SEGMENT_LABELS[segment] || segment,
    price,
    fixedCost: money(clamp(value?.fixedCost, 0, 1e12)),
    capacityPerHour: Math.floor(clamp(value?.capacityPerHour ?? Number(value?.capacity || 0) * 4, 0, 1e9)),
    unlimitedRequested: value?.unlimitedRequested === true,
    companyIndustry,
    companyBusiness,
    costProfile: {
      ...costProfile,
      inferredFromBusiness: communicationBusiness && segment !== "communication"
    }
  };
}

export function getSupplyReviewKey(value, companyInfo = {}) {
  return JSON.stringify(getSupplyReviewInput(value, companyInfo));
}

export function reviewUnlimitedSupply(value, companyInfo = {}) {
  if (value?.unlimitedRequested !== true) {
    return {
      version: 2, requested: false, approved: false, status: "not_requested",
      confidence: 100, reason: "無制限供給の申請はありません。"
    };
  }
  const reviewKey = getSupplyReviewKey(value, companyInfo);
  const previous = value?.supplyReview;
  if (previous?.source === "workers_ai" && previous?.reviewKey === reviewKey &&
      ["approved", "conditional", "rejected"].includes(String(previous.status))) {
    return {
      version: 2, requested: true, approved: previous.status === "approved",
      status: previous.status,
      confidence: clamp(previous.confidence, 0, 100),
      reason: cleanText(previous.reason, 240, "AI審査が完了しました。"),
      source: "workers_ai", reviewKey,
      reviewedAt: cleanText(previous.reviewedAt, 40, "")
    };
  }
  return {
    version: 2, requested: true, approved: false, status: "pending",
    confidence: 0,
    reason: "AI審査キューに登録され、登録順に審査されます。",
    source: "queue", reviewKey
  };
}

export function normalizeBusinessOffer(value, index = 0, companyInfo = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const model = MODELS.has(String(value.model || "")) ? String(value.model) : "goods";
  const segment = SEGMENTS.has(String(value.segment || "")) ? String(value.segment) : "other";
  const price = num(value.price, NaN);
  if (!Number.isFinite(price) || price <= 0 || price > 1e9) return null;
  // Legacy capacity was stored per 15-minute cycle. Convert it to an equivalent hourly rate.
  const hasHourlyCapacity = value.capacityPerHour !== undefined && value.capacityPerHour !== null && value.capacityPerHour !== "";
  const legacyCycleCapacity = Math.floor(num(value.capacity, 1000));
  const capacityPerHour = Math.floor(num(hasHourlyCapacity ? value.capacityPerHour : legacyCycleCapacity * 4, 4000));
  if (!Number.isSafeInteger(capacityPerHour) || capacityPerHour < 0 || capacityPerHour > 4e9) return null;
  const capacity = Math.floor(capacityPerHour / 4);
  const id = cleanText(value.id, 80, "offer-" + index);
  const name = cleanText(value.name, 48, "新しい商品・サービス");
  const reviewInput = { ...value, name, model, segment, price, capacityPerHour };
  const reviewDetails = getSupplyReviewInput(reviewInput, companyInfo);
  const reviewKey = JSON.stringify(reviewDetails);
  const costProfile = reviewDetails.costProfile;
  const savedMetrics = value.aiMetricsReview;
  const savedUnitCost = Number(savedMetrics?.unitCost);
  const metricsReady = savedMetrics?.source === "workers_ai" &&
    savedMetrics?.reviewKey === reviewKey &&
    Number.isFinite(savedUnitCost) &&
    savedUnitCost >= Number(costProfile.minUnitCost) - 0.01 &&
    savedUnitCost <= Number(costProfile.maxUnitCost) + 0.01 &&
    Number.isFinite(Number(savedMetrics.quality));
  const fallbackMetrics = calculateAiBusinessMetrics({ model, segment: costProfile.segment, price });
  const unitCost = metricsReady
    ? money(clamp(savedMetrics.unitCost, 0, price))
    : fallbackMetrics.unitCost;
  const quality = metricsReady
    ? Math.round(clamp(savedMetrics.quality, 1, 5))
    : fallbackMetrics.quality;
  const aiMetricsReview = metricsReady
    ? {
        version: 1, status: "completed", source: "workers_ai", reviewKey,
        unitCost, quality,
        reason: cleanText(savedMetrics.reason, 240, "AIが原価と品質を判定しました。"),
        costModel: cleanText(savedMetrics.costModel, 48, ""),
        costRange: savedMetrics.costRange && typeof savedMetrics.costRange === "object"
          ? {
              min: money(clamp(savedMetrics.costRange.min, 0, price)),
              target: money(clamp(savedMetrics.costRange.target, 0, price)),
              max: money(clamp(savedMetrics.costRange.max, 0, price))
            }
          : null,
        costConfidence: Number.isFinite(Number(savedMetrics.costConfidence))
          ? Math.round(clamp(savedMetrics.costConfidence, 0, 100))
          : null,
        reviewedAt: cleanText(savedMetrics.reviewedAt, 40, "")
      }
    : savedMetrics?.status === "pending" || savedMetrics?.source === "queue" ||
      (savedMetrics?.source === "workers_ai" && savedMetrics?.reviewKey !== reviewKey)
      ? {
          version: 1, status: "pending", source: "queue", reviewKey,
          reason: "AI原価・品質判定キューに登録され、登録順に処理されます。"
        }
      : {
          version: 1, status: "legacy", source: "legacy", reviewKey,
          reason: "既存商品の登録値を維持しています。"
        };
  const supplyReview = reviewUnlimitedSupply(reviewInput, companyInfo);
  // Product presentation data must survive NPC economy normalization and cycles.
  const isCloudinaryImage = url => /^https:\/\/res\.cloudinary\.com\/[A-Za-z0-9_-]+\/image\/upload\//.test(url);
  const productImages = (Array.isArray(value.images) ? value.images : [])
    .map(url => String(url || "").trim())
    .filter(isCloudinaryImage)
    .slice(0, 8);
  const rawImageUrl = String(value.imageUrl || value.image_url || productImages[0] || "").trim();
  const imageUrl = isCloudinaryImage(rawImageUrl) ? rawImageUrl.slice(0, 2000) : "";
  const description = String(value.description ?? value.summary ?? "").replace(/\u0000/g, "").slice(0, 500);
  const details = String(value.details ?? "").replace(/\u0000/g, "").slice(0, 5000);
  const isCloudinaryVideo = url => /^https:\/\/res\.cloudinary\.com\/[A-Za-z0-9_-]+\/video\/upload\//.test(url);
  const productVideos = (Array.isArray(value.videos) ? value.videos : [])
    .map(url => String(url || "").trim())
    .filter(isCloudinaryVideo)
    .slice(0, 3);
  return {
    id, name, model, segment, price: money(price),
    description, details, images: productImages, imageUrl, videos: productVideos,
    unitCost,
    fixedCost: money(clamp(value.fixedCost, 0, 1e12)),
    capacity, capacityPerHour, supplyRemainder: clamp(value.supplyRemainder, 0, 0.999999),
    unlimitedRequested: value.unlimitedRequested === true, supplyReview,
    quality,
    aiMetricsReview,
    churnPct: 0,
    aiMetricsVersion: 1,
    active: value.active !== false,
    customers: Math.floor(clamp(value.customers, 0, 1e9)),
    lifetimeSales: Math.floor(clamp(value.lifetimeSales, 0, 1e12)),
    lastSales: Math.floor(clamp(value.lastSales, 0, 1e9)),
    lastRevenue: money(clamp(value.lastRevenue, 0, 1e15)),
    lastExpenses: money(clamp(value.lastExpenses, 0, 1e15)),
    lastProfit: money(clamp(value.lastProfit, -1e15, 1e15)),
    lastProcessedAt: cleanText(value.lastProcessedAt, 40, "")
  };
}

export function normalizeBusinessPortfolio(value, companyInfo = {}) {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const rawOffers = Array.isArray(source.offers) ? source.offers.slice(0, 25) : [];
  return {
    offers: rawOffers.map((offer, index) => normalizeBusinessOffer(offer, index, companyInfo)).filter(Boolean)
  };
}

export function calculateNpcMarketCycle(companies, now = new Date().toISOString()) {
  const entries = [];
  for (const company of Array.isArray(companies) ? companies : []) {
    const symbol = cleanText(company?.symbol, 8, "").toUpperCase();
    const business = normalizeBusinessPortfolio(company?.business, company?.info || {});
    const reputation = clamp(company?.reputation, 0, 100);
    for (const offer of business.offers) {
      const recurring = RECURRING_MODELS.has(offer.model);
      if (offer.aiMetricsReview?.status === "pending") continue;
      if (!offer.active && !(recurring && offer.customers > 0)) continue;
      const priceFactor = offer.active ? demandPriceFactor(offer) : 1;
      const qualityFactor = offer.active ? 0.65 + offer.quality * 0.07 : 0;
      const reputationFactor = clamp(0.9 + (reputation - 50) * 0.002, 0.8, 1.1);
      entries.push({
        symbol, offer, priceFactor,
        score: offer.active ? priceFactor * qualityFactor * reputationFactor : 0,
        reputation
      });
    }
  }

  const groups = new Map();
  for (const entry of entries) {
    const key = modelKey(entry.offer);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(entry);
  }
  const outcomes = new Map();
  const groupSummaries = [];
  for (const [key, group] of groups) {
    const sample = group[0].offer;
    const activeEntries = group.filter(entry => entry.offer.active);
    const companyStats = new Map();
    for (const entry of activeEntries) {
      const stats = companyStats.get(entry.symbol) || { score: 0, priceFactor: 0, offers: 0, productScore: 0 };
      stats.score += entry.score;
      stats.priceFactor += entry.priceFactor;
      stats.offers += 1;
      stats.productScore += entry.score;
      companyStats.set(entry.symbol, stats);
    }
    for (const stats of companyStats.values()) {
      stats.score /= stats.offers;
      stats.priceFactor /= stats.offers;
    }
    const averagePriceFactor = companyStats.size
      ? [...companyStats.values()].reduce((sum, stats) => sum + stats.priceFactor, 0) / companyStats.size : 1;
    const demand = activeEntries.length
      ? Math.max(0, Math.floor(marketDemand(sample) * clamp(averagePriceFactor, 0.2, 1.6))) : 0;
    const totalCompanyScore = [...companyStats.values()].reduce((sum, stats) => sum + stats.score, 0) || 1;
    const recurring = RECURRING_MODELS.has(sample.model);
    const planned = group.map(entry => {
      const company = companyStats.get(entry.symbol);
      const share = entry.offer.active && company
        ? (company.score / totalCompanyScore) * (entry.score / Math.max(1e-9, company.productScore)) : 0;
      const rawQuarterCapacity = entry.offer.capacityPerHour / 4 + entry.offer.supplyRemainder;
      const quarterCapacity = entry.offer.supplyReview?.approved === true
        ? Number.MAX_SAFE_INTEGER : Math.floor(rawQuarterCapacity);
      const nextSupplyRemainder = entry.offer.supplyReview?.approved === true
        ? entry.offer.supplyRemainder : rawQuarterCapacity - Math.floor(rawQuarterCapacity);
      const targetUnits = entry.offer.active ? Math.floor(demand * share) : 0;
      return {
        entry, share, plannedSales: Math.min(quarterCapacity, targetUnits),
        sales: 0, supplyRemainder: nextSupplyRemainder
      };
    });
    let acquisitionLimit = planned.reduce((sum, item) => sum + item.plannedSales, 0);
    if (recurring) {
      const existingCustomers = group.reduce((sum, entry) => sum + entry.offer.customers, 0);
      const expectedChurn = group.reduce((sum, entry) =>
        sum + (entry.offer.active
          ? Math.floor(entry.offer.customers * calculateNpcChurnPct(entry.offer, entry.reputation) / 100)
          : entry.offer.customers), 0);
      const availableMarketSlots = Math.max(0, NPC_MARKET_POPULATION - existingCustomers + expectedChurn);
      acquisitionLimit = Math.min(acquisitionLimit, availableMarketSlots);
    }
    const plannedTotal = planned.reduce((sum, item) => sum + item.plannedSales, 0);
    let allocated = 0;
    for (const item of planned) {
      item.sales = plannedTotal > acquisitionLimit && plannedTotal > 0
        ? Math.floor(item.plannedSales * acquisitionLimit / plannedTotal)
        : item.plannedSales;
      allocated += item.sales;
    }
    let remainingAllocation = acquisitionLimit - allocated;
    for (const item of planned) {
      if (remainingAllocation <= 0) break;
      if (item.sales < item.plannedSales) {
        item.sales += 1;
        remainingAllocation -= 1;
      }
    }
    allocated = 0;
    for (const item of planned) {
      const { entry, share, sales } = item;
      const npcChurnPct = recurring
        ? calculateNpcChurnPct(entry.offer, entry.reputation) : 0;
      const churned = recurring
        ? (entry.offer.active ? Math.floor(entry.offer.customers * npcChurnPct / 100) : entry.offer.customers) : 0;
      const customers = recurring ? Math.min(NPC_MARKET_POPULATION, Math.max(0, entry.offer.customers - churned + sales)) : 0;
      const revenue = recurring ? customers * entry.offer.price : sales * entry.offer.price;
      const variableCost = recurring ? customers * entry.offer.unitCost : sales * entry.offer.unitCost;
      const expenses = entry.offer.active ? variableCost + entry.offer.fixedCost : 0;
      const profit = revenue - expenses;
      const updatedOffer = {
        ...entry.offer,
        supplyRemainder: item.supplyRemainder,
        churnPct: npcChurnPct,
        customers,
        lifetimeSales: entry.offer.lifetimeSales + sales,
        lastSales: sales,
        lastRevenue: money(revenue),
        lastExpenses: money(expenses),
        lastProfit: money(profit),
        lastProcessedAt: now
      };
      const current = outcomes.get(entry.symbol) || {
        symbol: entry.symbol, revenue: 0, expenses: 0, netProfit: 0, sales: 0,
        newCustomers: 0, activeCustomers: 0, offers: [], segments: []
      };
      current.revenue += revenue;
      current.expenses += expenses;
      current.netProfit += profit;
      current.sales += sales;
      if (recurring) current.newCustomers += sales;
      current.activeCustomers += customers;
      current.offers.push(updatedOffer);
      current.segments.push({ key, sales, demand, share });
      outcomes.set(entry.symbol, current);
      allocated += sales;
    }
    groupSummaries.push({ key, demand, supplied: allocated, offerCount: group.length });
  }

  return {
    population: NPC_MARKET_POPULATION,
    intervalMinutes: 15,
    cycleAt: now,
    groups: groupSummaries,
    companies: [...outcomes.values()].map(result => ({
      ...result,
      revenue: money(result.revenue),
      expenses: money(result.expenses),
      netProfit: money(result.netProfit),
      offers: result.offers
    }))
  };
}

function safePriceMove(company, profit, revenue, expenses) {
  const current = num(company?.p, 0);
  if (!(current > 0)) return null;
  const base = num(company?.o, current) > 0 ? num(company.o, current) : current;
  const margin = profit / Math.max(1000, revenue + expenses);
  const move = clamp(margin * 0.018, -0.02, 0.02);
  const next = Math.max(0.01, Math.round(clamp(current * (1 + move), base * 0.8, base * 1.2) * 100) / 100);
  return { before: current, after: next, percent: current > 0 ? (next / current - 1) * 100 : 0 };
}

function automatedFinancialRecordType(record) {
  const source = String(record?.source || "");
  const label = String(record?.q ?? record?.title ?? "").trim();
  if (source === "npc-market" || label.startsWith("NPC市場決算")) return "npcMarket";
  if (source === "ai-management" || label.startsWith("AI経営シミュレーション")) return "aiManagement";
  return null;
}

export function removeAutomatedFinancialRecords(state) {
  const corpMap = state?.corp && typeof state.corp === "object" && !Array.isArray(state.corp)
    ? state.corp : {};
  const removed = {
    npcMarket: 0, aiManagement: 0, total: 0,
    npcPerformanceHistory: 0, aiPerformanceHistory: 0, performanceHistoryTotal: 0
  };
  for (const [symbol, corp] of Object.entries(corpMap)) {
    if (symbol === ECONOMY_META_KEY || !corp || typeof corp !== "object" || Array.isArray(corp)) continue;
    if (Array.isArray(corp.fin) && corp.fin.length) {
      const kept = [];
      for (const record of corp.fin) {
        const type = automatedFinancialRecordType(record);
        if (type === "npcMarket") {
          removed.npcMarket += 1;
          removed.total += 1;
        } else if (type === "aiManagement") {
          removed.aiManagement += 1;
          removed.total += 1;
        } else {
          kept.push(record);
        }
      }
      if (kept.length !== corp.fin.length) corp.fin = kept;
    }

    const business = corp.business && typeof corp.business === "object" && !Array.isArray(corp.business)
      ? corp.business : null;
    if (business) {
      const history = Array.isArray(business.performanceHistory) ? business.performanceHistory : [];
      removed.npcPerformanceHistory += history.length;
      removed.performanceHistoryTotal += history.length;
      business.performanceHistory = [];
      business.performanceHistoryCleared = true;
    }

    const ai = corp.aiManagement && typeof corp.aiManagement === "object" && !Array.isArray(corp.aiManagement)
      ? corp.aiManagement : null;
    if (ai) {
      const history = Array.isArray(ai.performanceHistory) ? ai.performanceHistory : [];
      removed.aiPerformanceHistory += history.length;
      removed.performanceHistoryTotal += history.length;
      ai.performanceHistory = [];
      ai.performanceHistoryCleared = true;
    }
  }
  return removed;
}

async function ensureMarketCompanyOperatingLedger(db, state, now) {
  await db.prepare(`CREATE TABLE IF NOT EXISTS market_company_operating_ledger (
    id TEXT PRIMARY KEY, company_symbol TEXT NOT NULL, source TEXT NOT NULL,
    revenue REAL NOT NULL DEFAULT 0, expenses REAL NOT NULL DEFAULT 0,
    profit REAL NOT NULL DEFAULT 0, sales REAL NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL, UNIQUE(company_symbol, source, created_at)
  )`).run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_market_company_operating_ledger_period ON market_company_operating_ledger(company_symbol,source,created_at)").run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS market_company_operating_ledger_meta (
    company_symbol TEXT PRIMARY KEY, started_at TEXT NOT NULL,
    initial_cycle_count INTEGER NOT NULL DEFAULT 0,
    initial_revenue REAL NOT NULL DEFAULT 0,
    initial_expenses REAL NOT NULL DEFAULT 0,
    initial_profit REAL NOT NULL DEFAULT 0
  )`).run();
  await db.prepare("CREATE TABLE IF NOT EXISTS market_company_operating_tx_guard (ok INTEGER NOT NULL CHECK(ok=1))").run();
  const companies = (Array.isArray(state?.cos) ? state.cos : []).filter(company => company?.s);
  if (!companies.length) return;
  await db.batch(companies.map(company => {
    const business = state?.corp?.[company.s]?.business && typeof state.corp[company.s].business === "object"
      ? state.corp[company.s].business : {};
    const shopRevenue = Math.max(0, Number(business.shopRevenue) || 0);
    return db.prepare(
      "INSERT OR IGNORE INTO market_company_operating_ledger_meta(company_symbol,started_at,initial_cycle_count,initial_revenue,initial_expenses,initial_profit) VALUES(?,?,?,?,?,?)"
    ).bind(
      String(company.s), now,
      Math.max(0, Math.floor(Number(business.cycleCount) || 0)),
      (Number(business.totalRevenue) || 0) - shopRevenue,
      Number(business.totalExpenses) || 0,
      Number(business.totalProfit) || 0
    );
  }));
}

export async function handleKuroMarketScheduledEconomy(env, options = {}) {
  const db = await getKuroMarketDb(env);
  if (!db) return { skipped: true, reason: "market_database_unavailable" };
  const nowMs = Number(options.nowMs) || Date.now();
  const now = new Date(nowMs).toISOString();
  try {
    const shared = await marketGetSharedRow(db);
    if (!shared) return { skipped: true, reason: "market_state_unavailable" };
    const state = marketNormalizeState(marketParseJson(shared.state_json, {}));
    state.corp = state.corp && typeof state.corp === "object" && !Array.isArray(state.corp) ? state.corp : {};
    let sharedVersion = Number(shared.version || 1);
    let sharedConfigVersion = Number(shared.config_version || 1);
    let metadata = state.corp[ECONOMY_META_KEY] && typeof state.corp[ECONOMY_META_KEY] === "object"
      ? state.corp[ECONOMY_META_KEY] : {};

    // One-time V2 cleanup: remove old generated statement rows and historical
    // NPC/AI performance series while keeping latest company state and manual statements.
    let financialCleanup = {
      npcMarket: 0, aiManagement: 0, total: 0,
      npcPerformanceHistory: 0, aiPerformanceHistory: 0, performanceHistoryTotal: 0,
      alreadyDone: true
    };
    if (!metadata.automatedFinancialCleanupV2At) {
      financialCleanup = removeAutomatedFinancialRecords(state);
      financialCleanup.alreadyDone = false;
      metadata = {
        ...metadata,
        automatedFinancialCleanupV2At: now,
        automatedFinancialCleanupV2Removed: { ...financialCleanup }
      };
      state.corp[ECONOMY_META_KEY] = metadata;
      const cleanupSaved = await db.prepare(
        "UPDATE market_shared_state SET state_json=?,version=version+1,config_version=config_version+1,updated_at=?,updated_by=NULL WHERE id=1 AND version=? AND config_version=?"
      ).bind(JSON.stringify(state), now, sharedVersion, sharedConfigVersion).run();
      if (Number(cleanupSaved?.meta?.changes || 0) === 0) {
        return { skipped: true, reason: "automated_financial_cleanup_conflict" };
      }
      sharedVersion += 1;
      sharedConfigVersion += 1;
    } else {
      const previous = metadata.automatedFinancialCleanupV2Removed || {};
      financialCleanup = {
        npcMarket: num(previous.npcMarket),
        aiManagement: num(previous.aiManagement),
        total: num(previous.total),
        npcPerformanceHistory: num(previous.npcPerformanceHistory),
        aiPerformanceHistory: num(previous.aiPerformanceHistory),
        performanceHistoryTotal: num(previous.performanceHistoryTotal),
        alreadyDone: true
      };
    }

    await ensureMarketCompanyOperatingLedger(db, state, now);

    const lastProcessedAt = num(metadata.lastProcessedAt);
    if (!options.force && lastProcessedAt > 0 && nowMs - lastProcessedAt < ECONOMY_INTERVAL_MS) {
      return {
        skipped: true, reason: "economy_cycle_not_due",
        nextAt: new Date(lastProcessedAt + ECONOMY_INTERVAL_MS).toISOString(),
        financialCleanup
      };
    }
    const input = [];
    for (const company of state.cos) {
      const corp = state.corp[company.s];
      const business = corp && typeof corp === "object" ? corp.business : null;
      if (!business || !Array.isArray(business.offers) || !business.offers.some(offer =>
        offer?.active !== false || (RECURRING_MODELS.has(offer?.model) && num(offer?.customers) > 0))) continue;
      input.push({
        symbol: company.s,
        business,
        info: {
          ...(corp.info && typeof corp.info === "object" ? corp.info : {}),
          sec: company.sec || ""
        },
        reputation: num(corp.aiManagement?.reputation, num(business.reputation, 50))
      });
    }
    if (!input.length) return { skipped: true, reason: "no_active_business_offers", financialCleanup };

    const cycle = calculateNpcMarketCycle(input, now);
    const updatedCompanies = [];
    const operatingLedgerEntries = [];
    for (const result of cycle.companies) {
      const company = state.cos.find(item => item.s === result.symbol);
      const corp = state.corp[result.symbol];
      if (!company || !corp) continue;
      const business = corp.business && typeof corp.business === "object" ? corp.business : { offers: [] };
      const previousCash = Math.max(0, num(corp.cash));
      const previousDebt = Math.max(0, num(business.debt));
      let cashAfter = previousCash + result.netProfit;
      let debtAfter = previousDebt;
      if (cashAfter < 0) {
        debtAfter += Math.abs(cashAfter);
        cashAfter = 0;
      } else if (debtAfter > 0) {
        const debtPayment = Math.min(debtAfter, cashAfter);
        debtAfter -= debtPayment;
        cashAfter -= debtPayment;
      }
      corp.cash = money(cashAfter);
      business.debt = money(debtAfter);
      const processedOffers = new Map(result.offers.map(offer => [offer.id, offer]));
      business.offers = (Array.isArray(business.offers) ? business.offers : [])
        .map(offer => processedOffers.get(offer.id) || offer);
      business.cycleCount = Math.max(0, Math.floor(num(business.cycleCount))) + 1;
      const previousPerformanceHistory = Array.isArray(business.performanceHistory)
        ? business.performanceHistory
        : business.lastCycleAt ? [{
            at: business.lastCycleAt, revenue: business.lastRevenue,
            expenses: business.lastExpenses, profit: business.lastProfit,
            sales: business.lastSales, newCustomers: business.lastNewCustomers,
            activeCustomers: business.activeCustomers
          }] : [];
      business.performanceHistory = appendMarketPerformanceHistory(previousPerformanceHistory, {
        at: now, revenue: result.revenue, expenses: result.expenses, profit: result.netProfit,
        sales: result.sales, newCustomers: result.newCustomers, activeCustomers: result.activeCustomers
      });
      business.lastCycleAt = now;
      business.lastRevenue = result.revenue;
      business.lastExpenses = result.expenses;
      business.lastProfit = result.netProfit;
      business.lastSales = result.sales;
      business.lastNewCustomers = result.newCustomers;
      business.activeCustomers = result.activeCustomers;
      business.totalRevenue = money(num(business.totalRevenue) + result.revenue);
      business.totalExpenses = money(num(business.totalExpenses) + result.expenses);
      business.totalProfit = money(num(business.totalProfit) + result.netProfit);
      corp.business = business;
      // NPC operating cycles are operational metrics, not official financial statements.
      // Keep revenue, expenses and profit in business aggregates and logs only.
      corp.log = Array.isArray(corp.log) ? corp.log : [];
      corp.log.unshift({
        t: new Date(nowMs).toLocaleString("ja-JP"),
        a: "統合NPC市場：売上 " + result.revenue.toLocaleString("ja-JP") +
          " KCO／経費 " + result.expenses.toLocaleString("ja-JP") +
          " KCO／損益 " + result.netProfit.toLocaleString("ja-JP") +
          " KCO／販売・新規契約 " + result.sales.toLocaleString("ja-JP") + " 件"
      });
      corp.log = corp.log.slice(0, 200);
      const priceMove = safePriceMove(company, result.netProfit, result.revenue, result.expenses);
      if (priceMove) {
        company.p = priceMove.after;
        company.h = Math.max(num(company.h, priceMove.before), priceMove.after);
        company.l = Math.min(num(company.l, priceMove.before), priceMove.after);
        state.priceHistory = state.priceHistory && typeof state.priceHistory === "object" ? state.priceHistory : {};
        const history = Array.isArray(state.priceHistory[result.symbol]) ? state.priceHistory[result.symbol] : [];
        history.push([nowMs, priceMove.after, result.sales]);
        state.priceHistory[result.symbol] = history.slice(-500);
        business.lastStockChangePct = Math.round(priceMove.percent * 100) / 100;
      }
      operatingLedgerEntries.push({
        symbol: result.symbol, revenue: result.revenue, expenses: result.expenses,
        profit: result.netProfit, sales: result.sales, createdAt: now
      });
      updatedCompanies.push({
        symbol: result.symbol, revenue: result.revenue, expenses: result.expenses,
        netProfit: result.netProfit, sales: result.sales, newCustomers: result.newCustomers,
        activeCustomers: result.activeCustomers, cash: corp.cash, debt: business.debt
      });
    }
    if (!updatedCompanies.length) return { skipped: true, reason: "no_company_results", financialCleanup };

    state.corp[ECONOMY_META_KEY] = {
      ...metadata,
      lastProcessedAt: nowMs, intervalMinutes: 15, population: NPC_MARKET_POPULATION,
      cycleCount: Math.max(0, Math.floor(num(metadata.cycleCount))) + 1
    };
    const statements = [
      db.prepare(
        "UPDATE market_shared_state SET state_json=?,version=version+1,config_version=config_version+1,updated_at=?,updated_by=NULL WHERE id=1 AND version=? AND config_version=?"
      ).bind(JSON.stringify(state), now, sharedVersion, sharedConfigVersion),
      db.prepare("INSERT INTO market_company_operating_tx_guard(ok) VALUES(changes())"),
      db.prepare("DELETE FROM market_company_operating_tx_guard")
    ];
    for (const entry of operatingLedgerEntries) {
      const id = entry.symbol + ":npc-market:" + entry.createdAt;
      statements.push(db.prepare(
        "INSERT OR IGNORE INTO market_company_operating_ledger(id,company_symbol,source,revenue,expenses,profit,sales,created_at) VALUES(?,?,'npc-market',?,?,?,?,?)"
      ).bind(id, entry.symbol, entry.revenue, entry.expenses, entry.profit, entry.sales, entry.createdAt));
    }
    try {
      await db.batch(statements);
    } catch (error) {
      const message = String(error?.message || error);
      if (/market_company_operating_tx_guard|constraint failed|SQLITE_CONSTRAINT/i.test(message)) {
        return { skipped: true, reason: "market_state_changed_during_economy_cycle" };
      }
      throw error;
    }
    return {
      ok: true, population: NPC_MARKET_POPULATION, intervalMinutes: 15,
      cycleAt: now, companiesProcessed: updatedCompanies.length, companies: updatedCompanies, financialCleanup
    };
  } catch (error) {
    console.error("[KURO MARKET NPC ECONOMY]", String(error?.message || error).slice(0, 200));
    return { skipped: true, reason: "npc_economy_cycle_failed" };
  }
}
