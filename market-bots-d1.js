import {
  marketJson, marketParseJson, marketGetAll, marketRequireAdmin, marketGetSharedRow,
  marketExecutePendingOrders, marketApplyStockTrade, marketGetHeldStockShares,
  marketEnsureCompanyShareInventory, marketGuardedBatch, marketAdminAudit, marketNormalizeState
} from "./kuro-market-d1.js";
import { getMarketExchangeSession } from "./market-exchange-session.js";

import { getKuroMarketDb } from "./kuro-market-turso-db.js";

const ORIGINS = new Set([
  "https://kurolab.cc.cd",
  "https://www.kurolab.cc.cd",
  "https://admin.kurolab.cc.cd"
]);

// One aggregate market participant represents the previous 10,000-person pool.
// Only the aggregate portfolio and per-symbol fills are persisted.
export const MARKET_BOT_VIRTUAL_POPULATION = 10000;
export const MARKET_BOT_ACTIVE_PARTICIPANTS_PER_TICK = 250;
const MARKET_BOT_INITIAL_CASH = 125000000;
const MARKET_BOT_ID = "kuro-market-aggregate";
const MARKET_BOT_NAME = "統合市場BOT";
const BOT_SCHEDULE_INTERVAL_MS = 5 * 60 * 1000;
const BOT_EVENT_COOLDOWN_MS = 30 * 60 * 1000;
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const aggregatePortfolioReady = new WeakSet();

function hashSeed(value) {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash >>> 0;
}

export function getKuroMarketRandomBotSchedule(scheduledAt = Date.now()) {
  const timestamp = Number(scheduledAt);
  const safeTimestamp = Number.isFinite(timestamp) && timestamp > 0 ? timestamp : Date.now();
  const local = new Date(safeTimestamp + JST_OFFSET_MS);
  const year = local.getUTCFullYear();
  const month = String(local.getUTCMonth() + 1).padStart(2, "0");
  const day = String(local.getUTCDate()).padStart(2, "0");
  const dayKey = year + "-" + month + "-" + day;
  const currentMinute = local.getUTCHours() * 60 + local.getUTCMinutes();

  let seed = hashSeed("kuro-market-bot-random:" + dayKey);
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed;
  };
  const count = 2 + (next() % 2);
  const slots = [];
  for (let attempt = 0; slots.length < count && attempt < 1000; attempt++) {
    const minute = 1 + (next() % 1438);
    if (minute % 5 === 0) continue;
    const tooClose = slots.some(existing => {
      const distance = Math.abs(existing - minute);
      return Math.min(distance, 1440 - distance) < 180;
    });
    if (!tooClose) slots.push(minute);
  }
  if (slots.length < count) {
    const fallback = [7 * 60 + 13, 14 * 60 + 27, 21 * 60 + 41];
    for (const minute of fallback) {
      if (slots.length >= count) break;
      if (!slots.some(existing =>
        Math.min(Math.abs(existing - minute), 1440 - Math.abs(existing - minute)) < 180
      )) slots.push(minute);
    }
  }
  slots.sort((a, b) => a - b);
  return { dayKey, count, slots, currentMinute, due: slots.includes(currentMinute) };
}

async function ensureAggregateBotPortfolio(db) {
  if (!db || aggregatePortfolioReady.has(db)) return;
  if (typeof db.batch !== "function") {
    throw Object.assign(new Error("BOT統合ポートフォリオを初期化できません。"), { status: 503 });
  }

  const createPortfolio = db.prepare(
    "CREATE TABLE IF NOT EXISTS market_bot_portfolio (" +
    "id INTEGER PRIMARY KEY CHECK(id=1)," +
    "cash REAL NOT NULL DEFAULT 125000000," +
    "holdings_json TEXT NOT NULL DEFAULT '{}'," +
    "trade_count INTEGER NOT NULL DEFAULT 0," +
    "last_trade_at TEXT," +
    "version INTEGER NOT NULL DEFAULT 1," +
    "updated_at TEXT NOT NULL)"
  );
  const migrateLegacyAccounts = db.prepare(
    "WITH holding_totals AS (" +
      "SELECT holding.key AS symbol," +
      "SUM(CASE WHEN CAST(COALESCE(json_extract(holding.value,'$.q'),0) AS REAL)>0 " +
        "THEN CAST(json_extract(holding.value,'$.q') AS REAL) ELSE 0 END) AS quantity," +
      "SUM(CASE WHEN CAST(COALESCE(json_extract(holding.value,'$.q'),0) AS REAL)>0 " +
        "THEN CAST(json_extract(holding.value,'$.q') AS REAL) * " +
          "MAX(0,CAST(COALESCE(json_extract(holding.value,'$.a'),0) AS REAL)) ELSE 0 END) AS cost_basis " +
      "FROM market_bot_accounts AS account," +
      "json_each(CASE WHEN json_valid(account.holdings_json)=1 THEN account.holdings_json ELSE '{}' END) AS holding " +
      "GROUP BY holding.key HAVING quantity>0" +
    ") " +
    "INSERT OR IGNORE INTO market_bot_portfolio(" +
      "id,cash,holdings_json,trade_count,last_trade_at,version,updated_at" +
    ") SELECT 1," +
      "COALESCE((SELECT SUM(MAX(0,CAST(cash AS REAL))) FROM market_bot_accounts),?)," +
      "COALESCE((SELECT json_group_object(symbol,json_object(" +
        "'q',quantity,'a',CASE WHEN quantity>0 THEN cost_basis/quantity ELSE 0 END" +
      ")) FROM holding_totals),'{}')," +
      "COALESCE((SELECT SUM(trade_count) FROM market_bot_accounts),0)," +
      "(SELECT MAX(last_trade_at) FROM market_bot_accounts),1,?"
  ).bind(MARKET_BOT_INITIAL_CASH, new Date().toISOString());
  const clearLegacyAccounts = db.prepare("DELETE FROM market_bot_accounts");

  await db.batch([createPortfolio, migrateLegacyAccounts, clearLegacyAccounts]);
  aggregatePortfolioReady.add(db);
}

function newsBias(state, symbol) {
  const articles = (Array.isArray(state.newsArticles) ? state.newsArticles : [])
    .filter(article => article && article.status === "published" &&
      Array.isArray(article.factIds) && article.factIds.includes("quote-" + symbol));
  const body = articles.map(article =>
    [article.title, article.summary, article.body].join(" ")
  ).join(" ");
  if (!body) return 0;
  const up = ["上昇", "増加", "好調", "改善", "上回", "強気", "成長", "最高益", "上方修正", "好材料"]
    .filter(word => body.includes(word)).length;
  const down = ["下落", "減少", "悪化", "下回", "弱気", "赤字", "下方修正", "不振", "懸念", "悪材料"]
    .filter(word => body.includes(word)).length;
  return up > down ? 1 : down > up ? -1 : 0;
}

export function chooseAggregateSide(company, state, holding = {}) {
  const price = Number(company?.p);
  const open = Number(company?.o);
  if (!(price > 0) || !(open > 0)) return null;

  const quantity = Math.max(0, Number(holding?.q) || 0);
  const average = Number(holding?.a) || 0;
  const change = price / open - 1;
  const gain = average > 0 ? price / average - 1 : 0;
  const bias = newsBias(state, company.s);

  if (quantity > 0) {
    return gain >= 0.025 || gain <= -0.05 || bias < 0 ? "sell" : null;
  }
  if (bias < 0) return null;
  if (bias > 0) return change <= 0.18 ? "buy" : null;
  return change >= -0.05 && change <= 0.12 ? "buy" : null;
}

function aggregateBuyQuantity(company, price, cash) {
  const participantCount = MARKET_BOT_ACTIVE_PARTICIPANTS_PER_TICK;
  const sharesPerParticipant = Math.max(1, Math.min(5, Math.floor((Number(company.sh) || 1) * 0.0005)));
  const shareCap = sharesPerParticipant * participantCount;
  const budgetCap = 2500 * participantCount;
  const affordable = Math.max(0, Math.floor(
    Math.min(budgetCap, Math.max(0, cash)) / (price * 1.001)
  ));
  return Math.max(0, Math.min(shareCap, affordable));
}

async function readBotAdmin(db) {
  const [setting, portfolio, tradeTotals, trades, batches, runtime] = await Promise.all([
    db.prepare(
      "SELECT enabled,max_trades_per_tick,cooldown_seconds,updated_at FROM market_bot_settings WHERE id=1"
    ).first(),
    db.prepare(
      "SELECT cash,trade_count,last_trade_at,version FROM market_bot_portfolio WHERE id=1"
    ).first(),
    db.prepare(
      "SELECT COUNT(*) AS trade_count,COALESCE(SUM(quantity),0) AS volume," +
      "COALESCE(SUM(notional),0) AS notional FROM market_bot_trades"
    ).first(),
    marketGetAll(db.prepare(
      "SELECT t.id,CASE WHEN t.bot_id=? THEN ? ELSE '旧BOT履歴' END AS bot_name," +
      "t.symbol,t.side,t.quantity,t.price,t.notional,t.fee,t.created_at " +
      "FROM market_bot_trades t ORDER BY t.created_at DESC LIMIT 100"
    ).bind(MARKET_BOT_ID, MARKET_BOT_NAME)),
    marketGetAll(db.prepare(
      "SELECT batch_id,scheduled_at_ms,evaluated_count,trade_count,volume,notional,created_at " +
      "FROM market_bot_batches ORDER BY scheduled_at_ms DESC LIMIT 12"
    )),
    db.prepare(
      "SELECT cursor_bot_id,last_run_at,last_batch_id,version FROM market_bot_runtime WHERE id=1"
    ).first()
  ]);

  if (!setting || !portfolio) {
    throw Object.assign(new Error("統合市場BOTのテーブルが準備できていません。"), { status: 503 });
  }

  return {
    ok: true,
    settings: {
      enabled: Number(setting.enabled) === 1,
      maxTradesPerTick: Number(setting.max_trades_per_tick) || 3,
      cooldownSeconds: Number(setting.cooldown_seconds) || 180,
      virtualPopulation: MARKET_BOT_VIRTUAL_POPULATION,
      activeParticipantsPerTick: MARKET_BOT_ACTIVE_PARTICIPANTS_PER_TICK,
      updatedAt: setting.updated_at || null
    },
    summary: {
      botCount: 1,
      enabledCount: Number(setting.enabled) === 1 ? 1 : 0,
      totalCash: Number(portfolio.cash) || 0,
      tradeCount: Number(tradeTotals?.trade_count) || 0,
      volume: Number(tradeTotals?.volume) || 0,
      notional: Number(tradeTotals?.notional) || 0,
      portfolioTradeCount: Number(portfolio.trade_count) || 0
    },
    runtime: {
      lastRunAt: runtime?.last_run_at || null,
      lastBatchId: runtime?.last_batch_id || null
    },
    batches,
    trades
  };
}

export async function handleKuroMarketBotsRequest(request, env) {
  const origin = request.headers.get("Origin") || null;
  const db = await getKuroMarketDb(env);

  if (request.method === "OPTIONS") {
    const headers = {
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "authorization, content-type, accept",
      "Access-Control-Max-Age": "600",
      "Vary": "Origin"
    };
    if (origin && ORIGINS.has(origin)) headers["Access-Control-Allow-Origin"] = origin;
    return new Response(null, { status: 204, headers });
  }
  if (!db) return marketJson({ error: "市場データベースに接続できません。" }, 503, origin);
  if (request.method === "POST" && origin && !ORIGINS.has(origin)) {
    return marketJson({ error: "Origin not allowed" }, 403, origin);
  }

  try {
    if (request.method === "GET") {
      await marketRequireAdmin(request, env);
      await ensureAggregateBotPortfolio(db);
      return marketJson(await readBotAdmin(db), 200, origin);
    }
    if (request.method !== "POST") return marketJson({ error: "method_not_allowed" }, 405, origin);

    const auth = await marketRequireAdmin(request, env);
    await ensureAggregateBotPortfolio(db);
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > 12000) {
      throw Object.assign(new Error("リクエストが大きすぎます。"), { status: 413 });
    }
    let body;
    try { body = raw ? JSON.parse(raw) : {}; }
    catch (_) { throw Object.assign(new Error("JSONが正しくありません。"), { status: 400 }); }

    const action = String(body.action || "");
    const now = new Date().toISOString();
    if (action === "stop" || action === "resume") {
      const enabled = action === "resume" ? 1 : 0;
      const result = await db.prepare(
        "UPDATE market_bot_settings SET enabled=?,updated_at=?,updated_by=? WHERE id=1"
      ).bind(enabled, now, auth.user.id).run();
      if (Number(result?.meta?.changes || 0) !== 1) {
        throw Object.assign(new Error("BOT設定を更新できませんでした。"), { status: 503 });
      }
      await marketAdminAudit(
        db, auth.user.id,
        enabled ? "market_bots_resume" : "market_bots_stop",
        null, { enabled: Boolean(enabled), source: "aggregate_engine" }
      );
    } else if (action === "settings") {
      const enabled = body.enabled === true ? 1 : 0;
      const max = Math.floor(Number(body.maxTradesPerTick));
      const cooldown = Math.floor(Number(body.cooldownSeconds));
      if (!(max >= 1 && max <= 6) || !(cooldown >= 120 && cooldown <= 3600)) {
        throw Object.assign(new Error("取引数またはBOT実行間隔が範囲外です。"), { status: 400 });
      }
      await db.prepare(
        "UPDATE market_bot_settings SET enabled=?,max_trades_per_tick=?,cooldown_seconds=?,updated_at=?,updated_by=? WHERE id=1"
      ).bind(enabled, max, cooldown, now, auth.user.id).run();
      await marketAdminAudit(db, auth.user.id, "market_bots_settings", null, {
        enabled: Boolean(enabled), maxTradesPerTick: max, cooldownSeconds: cooldown,
        virtualPopulation: MARKET_BOT_VIRTUAL_POPULATION
      });
    } else if (action === "bot") {
      throw Object.assign(new Error("BOTは統合管理方式のため、投資家ごとの個別設定はできません。"), { status: 400 });
    } else {
      throw Object.assign(new Error("未対応のBOT管理操作です。"), { status: 400 });
    }
    return marketJson(await readBotAdmin(db), 200, origin);
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) {
      console.error("[KURO MARKET BOT API]", String(error?.message || error).slice(0, 180));
    }
    return marketJson({ error: error?.message || "BOT管理を処理できませんでした。" }, status, origin);
  }
}

export async function handleKuroMarketScheduledBots(env, options = {}) {
  const scheduledAt = Number(options?.scheduledTime) > 0 ? Number(options.scheduledTime) : Date.now();
  const session = getMarketExchangeSession(scheduledAt);
  if (!session.continuousTrading) {
    return { skipped: true, reason: "stock_exchange_not_in_continuous_session", phase: session.phase };
  }
  const db = await getKuroMarketDb(env);
  if (!db) return { skipped: true, reason: "market_database_unavailable" };

  try {
    await ensureAggregateBotPortfolio(db);
    const [setting, portfolio, runtime, triggerState] = await Promise.all([
      db.prepare(
        "SELECT enabled,max_trades_per_tick,cooldown_seconds FROM market_bot_settings WHERE id=1"
      ).first(),
      db.prepare(
        "SELECT cash,holdings_json,trade_count,last_trade_at,version FROM market_bot_portfolio WHERE id=1"
      ).first(),
      db.prepare(
        "SELECT cursor_bot_id,last_run_at,last_batch_id,version FROM market_bot_runtime WHERE id=1"
      ).first(),
      db.prepare(
        "SELECT market_signature,last_event_run_at_ms,version FROM market_bot_trigger_state WHERE id=1"
      ).first()
    ]);
    if (!setting) return { skipped: true, reason: "market_bot_schema_not_ready" };
    if (Number(setting.enabled) !== 1) return { skipped: true, reason: "market_bots_disabled" };
    if (!portfolio) return { skipped: true, reason: "market_bot_portfolio_not_ready" };
    if (!runtime) return { skipped: true, reason: "market_bot_runtime_not_ready" };
    if (!triggerState) return { skipped: true, reason: "market_bot_trigger_state_not_ready" };

    const triggerType = String(options?.triggerType || "scheduled");
    const scheduleBucket = Math.floor(scheduledAt / BOT_SCHEDULE_INTERVAL_MS);
    const randomSchedule = triggerType === "random" ? getKuroMarketRandomBotSchedule(scheduledAt) : null;
    const batchId = triggerType === "event-extra"
      ? "market-bots-event-extra-" + scheduleBucket
      : triggerType === "event"
        ? "market-bots-event-" + Math.floor(scheduledAt / 60000)
        : triggerType === "random"
          ? "market-bots-random-" + (randomSchedule?.dayKey ||
              new Date(scheduledAt + JST_OFFSET_MS).toISOString().slice(0, 10)) + "-" +
              String(randomSchedule?.currentMinute ?? 0).padStart(4, "0")
          : "market-bots-scheduled-" + scheduleBucket;

    const priorBatch = await db.prepare(
      "SELECT batch_id FROM market_bot_batches WHERE batch_id=? LIMIT 1"
    ).bind(batchId).first();
    if (priorBatch) return { skipped: true, reason: "duplicate_batch", batchId };

    const cooldownSeconds = Math.max(120, Math.min(3600, Number(setting.cooldown_seconds) || 180));
    const lastRunAt = runtime.last_run_at ? Date.parse(runtime.last_run_at) : 0;
    if (triggerType !== "event-extra" && lastRunAt > 0 &&
        scheduledAt - lastRunAt < cooldownSeconds * 1000) {
      return { skipped: true, reason: "market_bot_cooldown", batchId };
    }

    const shared = await marketGetSharedRow(db);
    if (!shared) return { skipped: true, reason: "market_state_unavailable" };
    const state = marketNormalizeState(marketParseJson(shared.state_json, {}));
    if (state.halt) return { skipped: true, reason: "market_halted" };

    const companies = state.cos.filter(company =>
      Number(company.p) > 0 && Number(company.o) > 0 && Number(company.sh) > 0
    );
    if (!companies.length) return { skipped: true, reason: "no_quoted_companies" };

    const currentMarketSignature = companies
      .filter(company => Math.abs(Number(company.p) / Number(company.o) - 1) >= 0.05)
      .map(company => {
        const change = Number(company.p) / Number(company.o) - 1;
        return String(company.s) + ":" + (change >= 0 ? "up" : "down");
      }).sort().slice(0, 40).join("|");
    const previousMarketSignature = String(triggerState.market_signature || "");
    const marketChanged = Boolean(currentMarketSignature &&
      currentMarketSignature !== previousMarketSignature);
    const newsEvent = options?.newsEvent === true;
    const eventSignal = newsEvent || marketChanged;
    const lastEventRunAt = Math.max(0, Number(triggerState.last_event_run_at_ms) || 0);
    const eventCooldownReady = scheduledAt - lastEventRunAt >= BOT_EVENT_COOLDOWN_MS;
    if (triggerType === "event" && !eventCooldownReady) {
      return { skipped: true, reason: "market_bot_event_cooldown", batchId };
    }
    const eventEligible = eventSignal && eventCooldownReady;
    const shouldRunEventExtra = options?.enableExtraTriggers === true &&
      triggerType === "scheduled" && eventEligible;
    const shouldCommitEventState = eventEligible && triggerType !== "scheduled";
    const shouldResetMarketSignature = !currentMarketSignature && Boolean(previousMarketSignature);

    const now = new Date(scheduledAt).toISOString();
    const holdings = marketParseJson(portfolio.holdings_json, {});
    const account = {
      cash: Math.max(0, Number(portfolio.cash) || 0),
      hold: holdings && typeof holdings === "object" && !Array.isArray(holdings) ? holdings : {},
      hist: []
    };
    const maxTrades = Math.max(1, Math.min(6, Number(setting.max_trades_per_tick) || 3));
    const orderedCompanies = companies.slice().sort((left, right) =>
      hashSeed(batchId + ":" + left.s) - hashSeed(batchId + ":" + right.s)
    );
    const intents = [];
    const usedSymbols = new Set();
    const humanHeldBySymbol = new Map();

    for (const company of orderedCompanies) {
      if (intents.length >= maxTrades) break;
      if (usedSymbols.has(company.s)) continue;
      const holding = account.hold[company.s] || { q: 0, a: 0 };
      const side = chooseAggregateSide(company, state, holding);
      if (!side) continue;

      const price = Number(company.p);
      const sharesPerParticipant = Math.max(1, Math.min(5, Math.floor(
        (Number(company.sh) || 1) * 0.0005
      )));
      const targetQuantity = sharesPerParticipant * MARKET_BOT_ACTIVE_PARTICIPANTS_PER_TICK;
      let quantity = 0;
      let availableShares = Infinity;

      if (side === "sell") {
        quantity = Math.min(Math.floor(Number(holding.q) || 0), targetQuantity);
      } else {
        if (!humanHeldBySymbol.has(company.s)) {
          humanHeldBySymbol.set(company.s, await marketGetHeldStockShares(db, company.s));
        }
        const humanHeld = humanHeldBySymbol.get(company.s);
        const botHeld = Math.max(0, Number(holding.q) || 0);
        const totalHeld = humanHeld + botHeld;
        const corp = marketEnsureCompanyShareInventory(state, company.s, totalHeld);
        const totalUnheld = Math.max(0, Math.floor(
          Number(company.sh) - totalHeld - Number(corp?.treasury || 0)
        ));
        const secondaryAvailable = corp
          ? Math.max(0, Math.floor(Number(corp.secondaryAvailableShares) || 0))
          : totalUnheld;
        availableShares = Math.min(totalUnheld, secondaryAvailable);
        quantity = Math.min(
          targetQuantity,
          aggregateBuyQuantity(company, price, account.cash),
          availableShares
        );
      }

      if (!(quantity > 0)) continue;
      const result = marketApplyStockTrade(
        account, state, side, company.s, quantity, price, availableShares
      );
      if (result.error) continue;

      const trade = account.hist[0] || {};
      intents.push({
        symbol: company.s,
        side,
        quantity,
        price,
        notional: price * quantity,
        fee: Number(trade.fee) || 0
      });
      usedSymbols.add(company.s);
    }

    const totalVolume = intents.reduce((sum, item) => sum + item.quantity, 0);
    const totalNotional = intents.reduce((sum, item) => sum + item.notional, 0);
    const operations = [
      db.prepare(
        "INSERT INTO market_bot_batches(batch_id,scheduled_at_ms,evaluated_count,trade_count,volume,notional,created_at) " +
        "VALUES(?,?,?,?,?,?,?)"
      ).bind(
        batchId, scheduledAt, MARKET_BOT_VIRTUAL_POPULATION, intents.length,
        totalVolume, totalNotional, now
      ),
      db.prepare(
        "UPDATE market_bot_runtime SET cursor_bot_id=?,last_run_at=?,last_batch_id=?,version=version+1,updated_at=? " +
        "WHERE id=1 AND version=? AND EXISTS(" +
        "SELECT 1 FROM market_bot_settings WHERE id=1 AND enabled=1)"
      ).bind(MARKET_BOT_ID, now, batchId, now, Number(runtime.version) || 1)
    ];

    if (shouldCommitEventState || shouldResetMarketSignature) {
      operations.push(db.prepare(
        "UPDATE market_bot_trigger_state SET market_signature=?,last_event_run_at_ms=?,version=version+1,updated_at=? " +
        "WHERE id=1 AND version=?"
      ).bind(
        shouldCommitEventState ? currentMarketSignature : "",
        shouldCommitEventState ? scheduledAt : lastEventRunAt,
        now, Number(triggerState.version) || 1
      ));
    }

    if (intents.length) {
      // Exactly one portfolio write per run, regardless of virtual population size.
      operations.push(db.prepare(
        "UPDATE market_bot_portfolio SET cash=?,holdings_json=?,trade_count=trade_count+?," +
        "last_trade_at=?,version=version+1,updated_at=? WHERE id=1 AND version=?"
      ).bind(
        account.cash, JSON.stringify(account.hold), intents.length, now, now,
        Number(portfolio.version) || 1
      ));
      operations.push(db.prepare(
        "UPDATE market_shared_state SET state_json=?,version=version+1,last_tick_ms=?,updated_at=?,updated_by=NULL " +
        "WHERE id=1 AND version=?"
      ).bind(JSON.stringify(state), scheduledAt, now, Number(shared.version)));
      for (const item of intents) {
        operations.push(db.prepare(
          "INSERT INTO market_bot_trades(id,bot_id,symbol,side,quantity,price,notional,fee,created_at) " +
          "VALUES(?,?,?,?,?,?,?,?,?)"
        ).bind(
          crypto.randomUUID(), MARKET_BOT_ID, item.symbol, item.side, item.quantity,
          item.price, item.notional, item.fee, now
        ));
      }
    }

    await marketGuardedBatch(db, operations);

    let pendingOrders = null;
    if (intents.length) {
      try {
        pendingOrders = await marketExecutePendingOrders(db, await marketGetSharedRow(db));
      } catch (pendingError) {
        console.error(
          "[KURO MARKET BOT] pending order pass failed",
          String(pendingError?.message || pendingError).slice(0, 160)
        );
      }
    }

    let eventExtra = null;
    if (shouldRunEventExtra) {
      eventExtra = await handleKuroMarketScheduledBots(env, {
        scheduledTime: scheduledAt,
        triggerType: "event-extra",
        newsEvent,
        enableExtraTriggers: false
      });
    }

    return {
      batchId,
      triggerType,
      evaluated: MARKET_BOT_VIRTUAL_POPULATION,
      virtualPopulation: MARKET_BOT_VIRTUAL_POPULATION,
      activeParticipantEquivalent: MARKET_BOT_ACTIVE_PARTICIPANTS_PER_TICK,
      executed: intents.length,
      volume: totalVolume,
      notional: totalNotional,
      executedAt: now,
      cursorBotId: MARKET_BOT_ID,
      portfolioWrites: intents.length ? 1 : 0,
      pendingOrdersProcessed: Boolean(pendingOrders),
      eventExtra: eventExtra ? {
        skipped: Boolean(eventExtra.skipped),
        reason: eventExtra.reason || null,
        evaluated: Number(eventExtra.evaluated) || 0,
        executed: Number(eventExtra.executed) || 0,
        batchId: eventExtra.batchId || null
      } : null
    };
  } catch (error) {
    const message = String(error?.message || error).slice(0, 180);
    if (/market_bot_batches\.batch_id|market_tx_guard|UNIQUE constraint failed/i.test(message)) {
      return { skipped: true, reason: "duplicate_or_concurrent_batch", error: message };
    }
    console.error("[KURO MARKET AGGREGATE BOT]", message);
    return { skipped: true, reason: "market_bot_tick_failed", error: message };
  }
}
