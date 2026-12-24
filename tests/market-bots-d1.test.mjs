import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildAggregateMarketMakerOrders,
  buildAggregateTraderOrders,
  chooseAggregateSide,
  handleKuroMarketBotsRequest,
  handleKuroMarketScheduledBots,
  normalizeMarketBotInstructionPlan,
  normalizeMarketBotAutopilotPlan,
  parseMarketBotInstructionModelOutput,
  mergeMarketBotAutopilotPlan,
  resolveMarketBotInstructionSettings,
  rankAggregateCompanies,
  splitAggregateTraderOrders
} from "../market-bots-d1.js";
import { KuroMarketBotRunner } from "../market-bot-runner.js";

const workerConfig = JSON.parse(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"));
const botSource = readFileSync(new URL("../market-bots-d1.js", import.meta.url), "utf8");

test("BOT portfolio rows are only persisted when their generated state changes", () => {
  assert.match(botSource, /if\(makerChanged\)addBotUpdate\(roundMakerRow,makerAccount,seedTrades\)/);
  assert.match(botSource, /if\(traderChanged\)addBotUpdate\(roundTraderRow,traderAccount,\[\]\)/);
  assert.match(botSource, /portfolioWrites\+=\(makerChanged\?1:0\)\+\(traderChanged\?1:0\)/);
  assert.doesNotMatch(botSource, /^\s*addBotUpdate\(roundMakerRow,makerAccount,seedTrades\);$/m);
});

test("KURO MARKET high-activity scheduler stays within platform resource limits without custom overrides", () => {
  assert.equal(workerConfig.limits, undefined, "Cloudflare Worker subrequest limits are enforced by the platform");
});

function makeAggregateDb({ enabled = 1, companies = null, settings: overrides = {} } = {}) {
  const now = Date.UTC(2026, 11, 17, 0, 0, 0);
  const state = {
    cos: companies || [{
      s: "KRTC", n: "KURO TECH", sec: "Technology",
      p: 110, o: 100, op: 100, h: 110, l: 100, sh: 1000000, vol: 0
    }],
    fx: [], news: [], newsArticles: [], notice: null, halt: false,
    peg: { c: "USD", n: 1 },
    corp: { KRTC: { cash: 0, treasury: 0, primaryAvailableShares: 0, secondaryAvailableShares: 1000000, auth: 1000000 } },
    priceHistory: {}
  };
  const shared = {
    id: 1, state_json: JSON.stringify(state), version: 1,
    config_version: 1, last_tick_ms: now, updated_at: new Date(now).toISOString()
  };
  const portfolio = {
    id: 1, cash: 125000000, holdings_json: "{}", orders_json: "[]", trade_count: 0,
    last_trade_at: null, version: 1
  };
  const portfolios = [];
  const botTrades = [];
  const runtime = { cursor_bot_id: "", last_run_at: null, last_batch_id: null, version: 1 };
  const settings = {
    enabled, max_symbols_per_tick: 6, min_interval_seconds: 60,
    activity_percent: 100, max_order_value_kco: 625000, level: 50,
    strategy_mode: "balanced",
    strategy_levels_json: JSON.stringify({ balanced: 50, active: 500, trend: 50, volatility: 50, defensive: 50, news: 50 }),
    timing_mode: "interval", adaptive_frequency: 0,
    trading_start_minute: 0, trading_end_minute: 1439,
    ...overrides
  };
  const savedBatches = new Map();
  const trades = [];
  const calls = { portfolioUpdates: 0, accountReads: 0, batches: 0, batchStatements: 0, legacyDeletes: 0, droppedLegacyTables: 0, tradeCursorReads: 0, incrementalTradeRowsRead: 0 };

  function statement(sql, values = []) {
    return {
      sql, values,
      bind(...args) { return statement(sql, args); },
      async first() {
        if (/FROM market_bot_settings/.test(sql)) return { ...settings };
        if (/FROM market_bot_portfolio/.test(sql) && /SUM\(/i.test(sql)) {
          const symbol=String(values[0]||"").match(/^\$\."([^"]+)"\.q$/)?.[1]||"";
          const total=portfolios.reduce((sum,row)=>{
            let holdings={};try{holdings=JSON.parse(row.holdings_json||"{}")}catch(_){}
            return sum+Math.max(0,Number(holdings?.[symbol]?.q)||0);
          },0);
          return {total};
        }
        if (/FROM market_bot_portfolio WHERE id=1/.test(sql)) return portfolio;
        if (/FROM market_bot_runtime/.test(sql)) return runtime;
        if (sql.includes("MAX(rowid)") && sql.includes("FROM market_bot_trades")) {
          calls.tradeCursorReads++;
          return { cursor: trades.reduce((max,row)=>Math.max(max,Number(row.rowid)||0),0) };
        }
        if (/FROM market_bot_batches WHERE batch_id/.test(sql)) {
          return savedBatches.has(values[0]) ? { batch_id: values[0] } : null;
        }
        if (/sqlite_master/.test(sql)) return null;
        if (/FROM market_user_accounts/.test(sql) && /SUM\(/i.test(sql)) return { total: 0 };
        if (/FROM market_shared_state/.test(sql)) return shared;
        return null;
      },
      async all() {
        if (/FROM market_user_accounts/.test(sql) && /orders_json/.test(sql)) {
          calls.accountReads++;
          return { results: [] };
        }
        if (/FROM market_bot_portfolios/.test(sql)) {
          if (/SELECT bot_id FROM market_bot_portfolios/.test(sql)) {
            return { results: portfolios.map(row=>({bot_id:row.bot_id})) };
          }
          return { results: portfolios.map(row=>({...row,user_id:row.bot_id})) };
        }
        if (/FROM market_bot_trades/.test(sql)) {
          const cursorQuery=sql.includes("WHERE rowid>?");
          const selected=cursorQuery
            ?trades.filter(row=>(Number(row.rowid)||0)>Number(values[0]||0)).sort((a,b)=>(Number(a.rowid)||0)-(Number(b.rowid)||0))
            :trades.slice().reverse();
          if(cursorQuery)calls.incrementalTradeRowsRead+=selected.length;
          return { results: selected };
        }
        return { results: [] };
      },
      async run() {
        if (/DROP TABLE IF EXISTS market_bot_accounts/.test(sql)) {
          calls.droppedLegacyTables++;
          return { meta: { changes: 0 } };
        }
        if (/DELETE FROM market_bot_accounts/.test(sql)) {
          calls.legacyDeletes++;
          return { meta: { changes: 0 } };
        }
        if (/INSERT OR IGNORE INTO market_bot_portfolios/.test(sql)) {
          const row={
            bot_id:values[0],bot_name:values[1],role:values[2],cash:Number(values[3]),
            holdings_json:values[4],orders_json:"[]",trade_count:Number(values[5]||0),
            last_trade_at:values[6]||null,version:1,updated_at:values[7]
          };
          if(!portfolios.some(item=>item.bot_id===row.bot_id))portfolios.push(row);
          return {meta:{changes:1}};
        }
        if (/UPDATE market_bot_portfolio SET cash=0/.test(sql)) {
          portfolio.cash=0;portfolio.holdings_json="{}";portfolio.orders_json="[]";portfolio.trade_count=0;portfolio.version++;
          return {meta:{changes:1}};
        }
        if (/INSERT INTO market_bot_batches/.test(sql)) {
          if (savedBatches.has(values[0])) throw new Error("UNIQUE constraint failed: market_bot_batches.batch_id");
          savedBatches.set(values[0], { batch_id: values[0], scheduled_at_ms:values[1],evaluated_count:values[2],trade_count:values[3],volume:values[4],notional:values[5],created_at:values[6] });
          return { meta: { changes: 1 } };
        }
        if (/UPDATE market_bot_runtime SET/.test(sql)) {
          if (settings.enabled !== 1) return { meta: { changes: 0 } };
          runtime.cursor_bot_id = values[0];
          runtime.last_run_at = values[1];
          runtime.last_batch_id = values[2];
          runtime.version++;
          return { meta: { changes: 1 } };
        }
        if (/UPDATE market_bot_batches SET evaluated_count=evaluated_count\+/.test(sql)) {
          const row=savedBatches.get(values[4]);
          if(row){
            row.evaluated_count=Number(row.evaluated_count||0)+Number(values[0]||0);
            row.trade_count=Number(row.trade_count||0)+Number(values[1]||0);
            row.volume=Number(row.volume||0)+Number(values[2]||0);
            row.notional=Number(row.notional||0)+Number(values[3]||0);
          }
          return {meta:{changes:1}};
        }
        if (/INSERT INTO market_bot_trades/.test(sql)) {
          trades.push({
            rowid:trades.length+1,
            id:values[0],bot_id:values[1],symbol:values[2],side:values[3],quantity:values[4],
            price:values[5],notional:values[6],fee:values[7],created_at:values[8],
            match_id:values[9]||"",counterparty_bot_id:values[10]||"",trade_type:values[11]||"bot_user"
          });
          return {meta:{changes:1}};
        }
        if (/UPDATE market_bot_portfolios SET cash=/.test(sql)) {
          const row=portfolios.find(item=>String(item.bot_id)===String(values[7]||""));
          if(row&&Number(row.version||1)===Number(values[8]||1)){
            row.cash=Number(values[0]);row.holdings_json=values[1];row.orders_json=values[2];
            row.trade_count=Number(row.trade_count||0)+Number(values[3]||0);
            if(Number(values[4]||0)>0)row.last_trade_at=values[5];
            row.version++;row.updated_at=values[6];calls.portfolioUpdates++;
          }
          return {meta:{changes:1}};
        }
        if (/UPDATE market_bot_portfolio SET/.test(sql)) {
          portfolio.cash = values[0];
          portfolio.holdings_json = values[1];
          portfolio.orders_json = values[2];
          portfolio.trade_count += Number(values[3] || 0);
          if (Number(values[4] || 0) > 0) portfolio.last_trade_at = values[5];
          portfolio.version++;
          calls.portfolioUpdates++;
          return { meta: { changes: 1 } };
        }
        if (/UPDATE market_shared_state SET state_json=/.test(sql)) {
          shared.state_json = values[0];
          shared.version++;
          return { meta: { changes: 1 } };
        }
        if (/INSERT INTO market_bot_trades/.test(sql)) {
          trades.push({
            rowid:trades.length+1,
            id: values[0], bot_id: values[1], symbol: values[2], side: values[3],
            quantity: values[4], price: values[5], notional: values[6], fee: values[7]
          });
          return { meta: { changes: 1 } };
        }
        if (/INSERT INTO market_tx_guard/.test(sql)) return { meta: { changes: 1 } };
        if (/DELETE FROM market_tx_guard/.test(sql)) return { meta: { changes: 0 } };
        return { meta: { changes: 1 } };
      }
    };
  }

  const db = {
    calls,
    prepare(sql) { return statement(sql); },
    async batch(statements) {
      calls.batches++;
      calls.batchStatements += statements.length;
      const results = [];
      for (const item of statements) results.push(await item.run());
      return results;
    }
  };
  return { db, shared, portfolio, portfolios, runtime, settings, savedBatches, trades, calls, now };
}

test("market AI level affects decision thresholds without creating individual BOT accounts", () => {
  const company = { s: "KRTC", p: 106, o: 100 };
  const state = { newsArticles: [] };
  assert.equal(chooseAggregateSide(company, state, {}, 1), "buy");
  assert.equal(chooseAggregateSide(company, state, {}, 1000), null);
  assert.equal(chooseAggregateSide({ ...company, p: 110 }, state, {}), "buy");
  assert.equal(chooseAggregateSide({ ...company, p: 140 }, state, {}), null);
});

test("strategy modes apply their own level to entry and exit decisions", () => {
  const state = { newsArticles: [] };
  const rising = { s: "KRTC", p: 120, o: 100 };
  assert.equal(chooseAggregateSide(rising, state, {}, 1000, "balanced"), null);
  assert.equal(chooseAggregateSide(rising, state, {}, 1000, "active"), "buy");
  assert.equal(chooseAggregateSide(rising, state, {}, 1000, "trend"), null);
  assert.equal(chooseAggregateSide({ s: "KRTC", p: 100.5, o: 100 }, state, { q: 10, a: 100 }, 1000, "active"), "sell");
  assert.equal(chooseAggregateSide({ s: "KRTC", p: 100, o: 100 }, state, {}, 500, "defensive"), null);
  const positiveNews = { newsArticles: [{ status: "published", factIds: ["quote-KRTC"], title: "KRTC 業績好調", summary: "成長を発表" }] };
  assert.equal(chooseAggregateSide({ s: "KRTC", p: 100, o: 100 }, positiveNews, {}, 50, "news"), "buy");
 });

test("maximum activity maker quotes a bounded real spread on both backed sides", () => {
  const company = { s: "KRTC", p: 100, o: 100, sh: 1000 };
  const settings = {
    activity_percent: 1000,
    max_order_value_kco: 50000000,
    max_activity_mode: true
  };
  const portfolio = { cash: 1000000, hold: { KRTC: { q: 200, a: 100 } } };
  const orders = buildAggregateMarketMakerOrders(
    [company], { newsArticles: [] }, portfolio, settings, "active", 1000, 30, 3000
  );
  const bid = orders.find(order => order.sym === "KRTC" && order.side === "buy");
  const ask = orders.find(order => order.sym === "KRTC" && order.side === "sell");
  assert.ok(bid && ask, "both quotes should be backed by BOT cash and held shares");
  assert.ok(bid.lp < company.p, "the bid should be below the current market price");
  assert.ok(ask.lp > company.p, "the ask should be above the current market price");
  assert.ok(company.p - bid.lp < 1, "spread must remain controlled");
  assert.ok(ask.lp - company.p < 1, "spread must remain controlled");
  const repeated = buildAggregateMarketMakerOrders(
    [company], { newsArticles: [] }, portfolio, settings, "active", 1000, 30, 3000
  );
  assert.deepEqual(repeated.map(order => [order.side, order.lp]), orders.map(order => [order.side, order.lp]),
    "the quote variation must be deterministic for the same symbol and round");
});

test("BOT symbol priority rotates between independent alarm rounds", () => {
  const companies = ["KRA", "KRB", "KRC", "KRD"].map(s => ({
    s, p: 100, o: 100, sh: 1000
  }));
  const state = { newsArticles: [] };
  const first = rankAggregateCompanies(companies, state, "active", "market-bots-1:round:0");
  const second = rankAggregateCompanies(companies, state, "active", "market-bots-1:round:1");
  const third = rankAggregateCompanies(companies, state, "active", "market-bots-1:round:2");
  assert.notEqual(first[0].s, second[0].s);
  assert.notEqual(second[0].s, third[0].s);
  assert.deepEqual(first.map(item => item.s).sort(), second.map(item => item.s).sort(),
    "round-robin rotation must retain every tradeable symbol");
});

test("maximum activity trader submits one backed strategy direction per symbol", () => {
  const company = { s: "KRTC", p: 100, o: 100, sh: 1000 };
  const counterpartyOrders = [
    { sym: "KRTC", side: "buy", q: 50, lp: 100 },
    { sym: "KRTC", side: "sell", q: 50, lp: 100 }
  ];
  const orders = buildAggregateTraderOrders(
    [company],
    { newsArticles: [] },
    { cash: 1000000, hold: { KRTC: { q: 10, a: 100 } } },
    { activity_percent: 1000, max_order_value_kco: 625000, max_activity_mode: true },
    "active", 1000, 30, 1234, counterpartyOrders, 1000, true
  );
  assert.ok(orders.some(order => order.sym === "KRTC" && order.side === "sell"));
  assert.equal(orders.some(order => order.sym === "KRTC" && order.side === "buy"), false,
    "a single BOT must not buy and sell the same symbol in the same minute");
  assert.ok(orders.find(order => order.sym === "KRTC" && order.side === "sell").q > 0);
});

test("maximum activity splits real orders across symbols within a forty-fill minute budget", () => {
  const source = ["KRA", "KRB", "KRC"].map((sym, index) => ({
    id: "trader-" + sym, sym, side: "buy", q: 100, lp: 100, createdAtMs: 1000 + index
  }));
  const split = splitAggregateTraderOrders(source, 20, 40);
  assert.equal(split.length, 40);
  for (const order of source) {
    const children = split.filter(item => item.id.startsWith(order.id + "-slice-"));
    assert.ok(children.length > 0);
    assert.ok(children.length <= 20);
    assert.equal(children.reduce((sum, item) => sum + item.q, 0), order.q,
      "splitting must conserve the original backed quantity");
    assert.ok(children.every(item => item.q > 0));
  }
  const smallerBudget = splitAggregateTraderOrders(source, 20, 2);
  assert.equal(smallerBudget.length, 2, "the aggregate cap must apply across all symbols");
  assert.equal(smallerBudget.reduce((sum, item) => sum + item.q, 0), 200,
    "unselected orders must not create quantity beyond their original intents");
});

test("maximum activity does not leave a resting buy without backed BOT liquidity", () => {
  const orders = buildAggregateTraderOrders(
    [{ s: "KRTC", p: 110, o: 100, sh: 1000000 }],
    { newsArticles: [] },
    { cash: 1000000, hold: {} },
    { activity_percent: 1000, max_order_value_kco: 625000, max_activity_mode: true },
    "active", 1000, 30, 1234, [], 1000, true
  );
  assert.deepEqual(orders, [],
    "maximum-activity mode must not accumulate unfillable resting orders without a backed maker ask");
});

test("active strategy uses its own level to keep quiet-market cadence active", async () => {
  const quietCompany = {
    s: "KRTC", n: "KURO TECH", sec: "Technology",
    p: 100.5, o: 100, op: 100, h: 101, l: 100, sh: 1000000, vol: 0
  };
  const fixture = makeAggregateDb({
    companies: [quietCompany],
    settings: {
      min_interval_seconds: 300,
      adaptive_frequency: 1,
      strategy_mode: "active",
      strategy_levels_json: JSON.stringify({ active: 1000, balanced: 50, trend: 50, volatility: 50, defensive: 50, news: 50 })
    }
  });
  const first = await handleKuroMarketScheduledBots(
    { KURO_BACKEND_DB: fixture.db }, { scheduledTime: fixture.now }
  );
  assert.ok(first.marketMakerOrdersPlaced > 0);
  assert.ok(first.traderOrdersPlaced > 0);
  assert.equal(first.settings.strategyMode, "active");
  assert.equal(first.settings.level, 1000);
  assert.equal(first.settings.effectiveIntervalSeconds, 60);
  assert.equal(first.diagnostics.symbols.length,1,"the scheduled run should expose per-symbol BOT decision diagnostics");
  assert.equal(first.diagnostics.symbols[0].symbol,"KRTC");
  assert.equal(first.diagnostics.symbols[0].signal,"buy");
  assert.equal(first.diagnostics.symbols[0].status,"maker_ask_candidate");
  assert.equal(first.diagnostics.symbols[0].matched,true);
  assert.equal(first.executed,1,"BOT B should buy against BOT A's backed midpoint ask");
  assert.equal(first.diagnostics.botToBotMatches,1);
  const nextMinute = await handleKuroMarketScheduledBots(
    { KURO_BACKEND_DB: fixture.db }, { scheduledTime: fixture.now + 60000 }
  );
  assert.equal(nextMinute.skipped, undefined);
  assert.equal(nextMinute.settings.effectiveIntervalSeconds, 60);
 });

test("active 1000% mode keeps the backed small-cap inventory target and caps each spaced round", async () => {
  const fixture = makeAggregateDb({
    companies: [{
      s: "KRTC", n: "KURO TECH", sec: "Technology",
      p: 110, o: 100, op: 100, h: 110, l: 100, sh: 100, vol: 0
    }],
    settings: {
      activity_percent: 1000,
      strategy_mode: "active",
      strategy_levels_json: JSON.stringify({
        active: 1000, balanced: 50, trend: 50, volatility: 50, defensive: 50, news: 50
      })
    }
  });
  const result = await handleKuroMarketScheduledBots(
    { KURO_BACKEND_DB: fixture.db },
    { scheduledTime: fixture.now }
  );
  assert.equal(result.executed, 2, "each independent round should consume only its two-slice budget");
  assert.equal(result.diagnostics.botToBotMatches, 2);
  assert.equal(result.tradeSliceBudgetPerRound, 2);
  assert.equal(result.microRoundsTarget, 20);
  assert.equal(result.inventorySeedTrades, 1);
  assert.equal(result.settings.targetShareRatio, 0.2);
  const seeded = fixture.trades.find(item => item.trade_type === "inventory_seed");
  assert.equal(seeded.quantity, 20, "the maker must acquire only available shares, not mint inventory");
});

test("maximum activity tops up an existing maker position from backed secondary inventory", async () => {
  const fixture = makeAggregateDb({
    settings: {
      activity_percent: 1000,
      strategy_mode: "active",
      max_order_value_kco: 50000000,
      strategy_levels_json: JSON.stringify({
        active: 1000, balanced: 50, trend: 50, volatility: 50, defensive: 50, news: 50
      })
    }
  });
  await handleKuroMarketScheduledBots(
    { KURO_BACKEND_DB: fixture.db }, { scheduledTime: fixture.now }
  );
  const maker = fixture.portfolios.find(row => row.bot_id === "kuro-market-maker");
  assert.ok(maker, "the independent market-maker portfolio should be initialized");
  assert.ok(fixture.trades.some(item => item.trade_type === "inventory_seed"),
    "the initial allocation should use a real available share lot");

  const makerHoldings = JSON.parse(maker.holdings_json);
  makerHoldings.KRTC = { q: 1, a: 110 };
  maker.holdings_json = JSON.stringify(makerHoldings);
  const state = JSON.parse(fixture.shared.state_json);
  state.corp.KRTC.secondaryAvailableShares = 500000;
  fixture.shared.state_json = JSON.stringify(state);

  const second = await handleKuroMarketScheduledBots(
    { KURO_BACKEND_DB: fixture.db }, { scheduledTime: fixture.now + 60000 }
  );
  assert.equal(second.inventorySeedTrades, 1,
    "an existing one-share position should be replenished instead of skipped");
  const topUp = fixture.trades.filter(item => item.trade_type === "inventory_seed").at(-1);
  assert.ok(topUp.quantity > 1, "the top-up must purchase only backed, unowned shares");
  const finalMaker = fixture.portfolios.find(row => row.bot_id === "kuro-market-maker");
  assert.ok(JSON.parse(finalMaker.holdings_json).KRTC.q > 1);
});

test("active 1000% mode is driven by twenty spaced Durable Object alarm rounds", async () => {
  const fixture = makeAggregateDb({
    settings: {
      activity_percent: 1000,
      strategy_mode: "active",
      strategy_levels_json: JSON.stringify({
        active: 1000, balanced: 50, trend: 50, volatility: 50, defensive: 50, news: 50
      })
    }
  });
  // The runner expires a minute after the real Cron timestamp. Align the
  // in-memory market fixture with the test clock instead of its fixed historic
  // seed date so the alarm lifecycle is exercised rather than pre-expired.
  // Start at +45 seconds so rounds 6-19 cross into the next wall-clock
  // minute and exercise the stable batch anchor explicitly.
  fixture.now = Math.floor(Date.now() / 60000) * 60000 + 45000;
  fixture.shared.last_tick_ms = fixture.now;
  fixture.shared.updated_at = new Date(fixture.now).toISOString();

  const values = new Map();
  let alarmTime = null;
  const storage = {
    async get(key) { return values.has(key) ? structuredClone(values.get(key)) : undefined; },
    async put(key, value) { values.set(key, structuredClone(value)); },
    async delete(key) { values.delete(key); },
    async setAlarm(timestamp) { alarmTime = Number(timestamp); },
    async getAlarm() { return alarmTime; },
    async deleteAlarm() { alarmTime = null; }
  };
  const realtimeEvents = [];
  const runner = new KuroMarketBotRunner({ storage }, { KURO_BACKEND_DB: fixture.db });
  // Isolate the runner's event hook from the Durable Object namespace adapter.
  // The actual namespace path and auth marker are verified in the realtime test.
  runner.publishRealtimeEvent = async () => {
    realtimeEvents.push({ hook: "publishRealtimeEvent" });
  };
  const startedAt = fixture.now;
  const invalidMethod = await runner.fetch(new Request("https://market-bot-runner.internal/start", { method: "GET" }));
  assert.equal(invalidMethod.status, 404);
  const startedResponse = await runner.fetch(new Request("https://market-bot-runner.internal/start", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ scheduledTime: startedAt })
  }));
  assert.equal(startedResponse.status, 200);
  const started = await startedResponse.json();
  assert.equal(started.started, true);
  assert.equal(started.intervalMs, 3000);
  const savedRun = await storage.get("market-bot-activity-run");
  assert.equal(savedRun.scheduledAt, startedAt,
    "the runner must preserve the exact Cron timestamp, including its seconds offset");
  assert.equal(savedRun.minuteKey, String(Math.floor(startedAt / 60000) * 60000),
    "the idempotency key should still be grouped to the same minute");

  for (let roundIndex = 0; roundIndex < 20; roundIndex++) {
    await runner.alarm();
    const run = await storage.get("market-bot-activity-run");
    if (roundIndex < 19) {
      assert.ok(run, "the runner should keep scheduling the remaining rounds");
      assert.equal(run.nextRoundIndex, roundIndex + 1);
    } else {
      assert.equal(run, undefined, "the run should finish after round twenty");
    }
  }

  const batchId = "market-bots-" + Math.floor(Math.floor(startedAt / 60000) * 60000 / 60000);
  assert.equal(fixture.savedBatches.size, 1, "all rounds should aggregate into one minute batch");
  assert.equal(fixture.savedBatches.get(batchId).evaluated_count, 20);
  assert.equal(fixture.calls.accountReads, 20, "each alarm must obtain a fresh order-book account snapshot");
  assert.ok(fixture.trades.some(item => item.trade_type === "bot_to_bot"),
    "distributed rounds should continue to create actual backed matches");
  assert.equal(realtimeEvents.length, 20, "each completed BOT round should notify connected market charts");
  assert.ok(realtimeEvents.every(event => event.hook === "publishRealtimeEvent"));
});
test("unauthorized BOT API requests do not initialize market BOT storage", async () => {
  const fixture = makeAggregateDb();
  const response = await handleKuroMarketBotsRequest(
    new Request("https://kurolab.cc.cd/api/kuro-market/bots", { method: "GET" }),
    { KURO_BACKEND_DB: fixture.db }
  );
  assert.equal(response.status, 401);
  assert.equal(fixture.calls.batches, 0);
});

test("maximum activity allocates only already-issued unallocated shares to BOT A", async () => {
  const fixture = makeAggregateDb({
    settings: {
      activity_percent: 1000,
      max_order_value_kco: 50000000,
      strategy_mode: "active",
      max_symbols_per_tick: 1,
      strategy_levels_json: JSON.stringify({
        active: 1000, balanced: 50, trend: 50, volatility: 50, defensive: 50, news: 50
      })
    }
  });
  const before = JSON.parse(fixture.shared.state_json);
  before.corp.KRTC.secondaryAvailableShares = 0;
  before.corp.KRTC.primaryAvailableShares = 0;
  before.corp.KRTC.treasury = 0;
  fixture.shared.state_json = JSON.stringify(before);
  const issuedShares = Number(before.cos[0].sh);
  const result = await handleKuroMarketScheduledBots(
    { KURO_BACKEND_DB: fixture.db },
    { scheduledTime: fixture.now }
  );

  const after = JSON.parse(fixture.shared.state_json);
  const botHeld = fixture.portfolios.reduce((sum, row) => {
    const holdings = JSON.parse(row.holdings_json || "{}");
    return sum + Math.max(0, Number(holdings.KRTC?.q) || 0);
  }, 0);
  const seededShares = fixture.trades
    .filter(row => row.trade_type === "inventory_seed" && row.bot_id === "kuro-market-maker")
    .reduce((sum, row) => sum + Number(row.quantity || 0), 0);
  const primary = Number(after.corp.KRTC.primaryAvailableShares) || 0;
  const treasury = Number(after.corp.KRTC.treasury) || 0;
  const secondary = Number(after.corp.KRTC.secondaryAvailableShares) || 0;
  const unallocatedAfter = issuedShares - botHeld - primary - treasury - secondary;

  assert.ok(seededShares > 0, "BOT A should receive backed stock from unallocated issued shares");
  assert.equal(result.inventorySeedTrades, 1);
  assert.equal(
    result.diagnostics.activity.inventorySeed.allocatedFromUnallocatedShares,
    seededShares,
    "the diagnostic must account for all shares sourced from unallocated inventory"
  );
  assert.equal(issuedShares, botHeld + primary + treasury + secondary + unallocatedAfter,
    "issued shares must remain fully conserved after allocation");
  assert.equal(unallocatedAfter, issuedShares - seededShares,
    "allocation must reduce unallocated shares by exactly the BOT holdings created");
});

test("BOT inventory allocation cannot use shares already held in treasury", async () => {
  const fixture = makeAggregateDb({
    settings: {
      activity_percent: 1000,
      max_order_value_kco: 50000000,
      strategy_mode: "active",
      max_symbols_per_tick: 1,
      strategy_levels_json: JSON.stringify({
        active: 1000, balanced: 50, trend: 50, volatility: 50, defensive: 50, news: 50
      })
    }
  });
  const state = JSON.parse(fixture.shared.state_json);
  state.corp.KRTC.secondaryAvailableShares = 0;
  state.corp.KRTC.primaryAvailableShares = 0;
  state.corp.KRTC.treasury = Number(state.cos[0].sh);
  fixture.shared.state_json = JSON.stringify(state);

  const result = await handleKuroMarketScheduledBots(
    { KURO_BACKEND_DB: fixture.db },
    { scheduledTime: fixture.now }
  );
  assert.equal(result.inventorySeedTrades, 0);
  assert.equal(result.diagnostics.activity.inventorySeed.allocatedFromUnallocatedShares, 0);
  assert.equal(
    fixture.portfolios.reduce((sum, row) => {
      const holdings = JSON.parse(row.holdings_json || "{}");
      return sum + Math.max(0, Number(holdings.KRTC?.q) || 0);
    }, 0),
    0,
    "treasury stock must never be allocated as BOT-held market inventory"
  );
});

test("scheduled market AI initializes two independent portfolios and sends both sides to the shared book", async () => {
  const fixture = makeAggregateDb();
  const result = await handleKuroMarketScheduledBots(
    { KURO_BACKEND_DB: fixture.db },
    { scheduledTime: fixture.now }
  );
  assert.equal(result.evaluated, 1);
  assert.ok(result.executed > 0,"BOT B should take liquidity from BOT A when both sides have backed, crossing orders");
  assert.ok(result.diagnostics.botToBotMatches > 0);
  assert.ok(result.marketMakerOrdersPlaced > 0);
  assert.ok(result.traderOrdersPlaced > 0);
  assert.equal("virtualPopulation" in result, false);
  assert.equal(result.portfolioWrites, 2);
  assert.ok(fixture.calls.portfolioUpdates >= 2);
  assert.equal(fixture.calls.tradeCursorReads, 1, "one aggregate rowid watermark replaces the full recent-ID read");
  assert.ok(fixture.calls.incrementalTradeRowsRead > 0, "only rows inserted after the watermark are fetched");
  assert.ok(fixture.trades.some(item=>item.trade_type==="inventory_seed"));
  assert.equal(JSON.parse(fixture.shared.state_json).cos[0].vol,result.volume,"only actual BOT-to-BOT executions add public market volume; inventory allocation does not");
  assert.equal(fixture.portfolios.length,2);
  const accountedCapital=fixture.portfolios.reduce((sum,item)=>sum+item.cash,0)+
    fixture.trades.filter(item=>item.trade_type==="inventory_seed").reduce((sum,item)=>sum+item.notional+item.fee,0);
  assert.ok(accountedCapital<=125000000+1e-7,"two BOT accounts must never create capital");
  assert.ok(accountedCapital>125000000-100000,"only backed orders, fees and execution flows may change the split pool");
  assert.equal(fixture.runtime.cursor_bot_id, "kuro-market-maker");
  const maker=fixture.portfolios.find(item=>item.bot_id==="kuro-market-maker");
  const trader=fixture.portfolios.find(item=>item.bot_id==="kuro-market-trader");
  assert.ok(fixture.trades.some(item=>item.bot_id==="kuro-market-maker"&&item.side==="sell"),"BOT A's real inventory must be sold through a matched order");
  assert.ok(JSON.parse(trader.holdings_json).KRTC.q>0,"BOT B must receive shares from real matched BOT A asks");
  assert.ok(fixture.trades.some(item=>item.trade_type==="bot_to_bot"));
  assert.equal(fixture.portfolio.cash,0,"the legacy singleton is cleared after splitting assets");

  const savedTradeCount=fixture.trades.length;
  const retry = await handleKuroMarketScheduledBots(
    { KURO_BACKEND_DB: fixture.db },
    { scheduledTime: fixture.now }
  );
  assert.equal(retry.reason, "duplicate_batch");
  assert.equal(fixture.trades.length,savedTradeCount,"duplicate batches cannot create additional BOT trades");
});

test("market AI stop switch prevents automatic trades", async () => {
  const fixture = makeAggregateDb({ enabled: 0 });
  const result = await handleKuroMarketScheduledBots(
    { KURO_BACKEND_DB: fixture.db },
    { scheduledTime: fixture.now }
  );
  assert.equal(result.skipped, true);
  assert.equal(result.reason, "market_bots_disabled");
  assert.equal(fixture.calls.portfolioUpdates, 0);
  assert.equal(fixture.trades.length, 0);
});

test("active Lv.1000 bypasses random jitter and refreshes liquidity every minute", async () => {
  const fixture = makeAggregateDb({
    settings: {
      min_interval_seconds: 300,
      timing_mode: "random",
      strategy_mode: "active",
      strategy_levels_json: JSON.stringify({ active: 1000, balanced: 50, trend: 50, volatility: 50, defensive: 50, news: 50 })
    }
  });
  const first = await handleKuroMarketScheduledBots(
    { KURO_BACKEND_DB: fixture.db }, { scheduledTime: fixture.now }
  );
  assert.equal(first.skipped, undefined);
  assert.equal(first.settings.effectiveIntervalSeconds, 60);

  const nextMinute = await handleKuroMarketScheduledBots(
    { KURO_BACKEND_DB: fixture.db }, { scheduledTime: fixture.now + 60000 }
  );
  assert.equal(nextMinute.skipped, undefined);
  assert.equal(nextMinute.settings.effectiveIntervalSeconds, 60);
});

test("configured minimum interval is enforced even when scheduler calls run every minute", async () => {
  const fixture = makeAggregateDb({ settings: { min_interval_seconds: 120 } });
  const first = await handleKuroMarketScheduledBots(
    { KURO_BACKEND_DB: fixture.db }, { scheduledTime: fixture.now }
  );
  assert.ok(first.executed > 0,"a compatible BOT B order can fill against BOT A during the first scheduled cycle");
  assert.ok(first.marketMakerOrdersPlaced > 0);
  const tooSoon = await handleKuroMarketScheduledBots(
    { KURO_BACKEND_DB: fixture.db }, { scheduledTime: fixture.now + 60000 }
  );
  assert.equal(tooSoon.skipped, true);
  assert.equal(tooSoon.reason, "minimum_interval");
  assert.ok(fixture.calls.portfolioUpdates >= 1);
});

test("adaptive frequency waits longer in a quiet market", async () => {
  const quietCompany = {
    s: "KRTC", n: "KURO TECH", sec: "Technology",
    p: 100.5, o: 100, op: 100, h: 101, l: 100, sh: 1000000, vol: 0
  };
  const fixture = makeAggregateDb({
    companies: [quietCompany],
    settings: { min_interval_seconds: 60, adaptive_frequency: 1 }
  });
  const first = await handleKuroMarketScheduledBots(
    { KURO_BACKEND_DB: fixture.db }, { scheduledTime: fixture.now }
  );
  assert.ok(first.executed > 0,"active BOT B should cross a compatible BOT A maker quote");
  assert.ok(first.marketMakerOrdersPlaced > 0);
  const second = await handleKuroMarketScheduledBots(
    { KURO_BACKEND_DB: fixture.db }, { scheduledTime: fixture.now + 60000 }
  );
  assert.equal(second.skipped, true);
  assert.equal(second.reason, "adaptive_frequency_wait");
});

test("scheduled timing mode only executes on configured minute boundaries", async () => {
  const fixture = makeAggregateDb({ settings: { min_interval_seconds: 300, timing_mode: "scheduled" } });
  const result = await handleKuroMarketScheduledBots(
    { KURO_BACKEND_DB: fixture.db }, { scheduledTime: fixture.now + 60000 }
  );
  assert.equal(result.skipped, true);
  assert.equal(result.reason, "not_scheduled_minute");
});


test("market BOT AI parser accepts Workers AI JSON Mode object and text envelopes", () => {
  const objectResponse = { response: { allowed: true, summary: "市場全体の取引を活性化", strategyMode: "active", strategyLevel: 850, activityPercent: 800 } };
  assert.deepEqual(parseMarketBotInstructionModelOutput(objectResponse), objectResponse.response);
  assert.deepEqual(parseMarketBotInstructionModelOutput({ response: '{"allowed":true,"summary":"安定運転","strategyMode":"defensive"}' }), { allowed: true, summary: "安定運転", strategyMode: "defensive" });
  assert.throws(() => parseMarketBotInstructionModelOutput({ response: "I cannot return valid JSON." }), error => error.status === 502);
  assert.match(botSource, /response_format:\s*\{\s*type:\s*"json_object"/);
});
test("market BOT AI instructions are normalized to bounded strategy controls", () => {
  const plan = normalizeMarketBotInstructionPlan({
    allowed: true,
    summary: "市場全体の取引参加を増やす",
    strategyMode: "active",
    strategyLevel: 1200,
    activityPercent: 1000,
    minIntervalMinutes: 1,
    maxSymbolsPerTick: 30,
    adaptiveFrequency: false,
    arbitraryOrder: "ignore"
  });
  assert.deepEqual(plan, {
    summary: "市場全体の取引参加を増やす",
    strategyMode: "active",
    strategyLevel: 1000,
    activityPercent: 1000,
    minIntervalMinutes: 1,
    maxSymbolsPerTick: 30,
    adaptiveFrequency: false
  });
  assert.throws(
    () => normalizeMarketBotInstructionPlan({ allowed: false, reason: "価格操作につながる指示です" }),
    error => error.status === 422
  );
  assert.throws(
    () => normalizeMarketBotInstructionPlan({ allowed: true, strategyMode: "unknown" }),
    error => error.status === 502
  );
});


test("market BOT autopilot normalizes every supported control inside hard bounds", () => {
  const plan = normalizeMarketBotAutopilotPlan({
    summary: "取引活動と流動性を確認して調整",
    strategyMode: "active",
    strategyLevel: 1200,
    activityPercent: 1500,
    minIntervalMinutes: 0,
    maxSymbolsPerTick: 40,
    maxOrderValueKco: 80000000,
    timingMode: "random",
    adaptiveFrequency: false,
    tradingStartTime: "09:00",
    tradingEndTime: "23:59",
    makerSpreadBps: 900,
    makerQuoteSizePercent: 250,
    traderOrderSizePercent: 5
  });
  assert.equal(plan.strategyLevel, 1000);
  assert.equal(plan.activityPercent, 1000);
  assert.equal(plan.minIntervalMinutes, 1);
  assert.equal(plan.maxSymbolsPerTick, 30);
  assert.equal(plan.maxOrderValueKco, 50000000);
  assert.equal(plan.makerSpreadBps, 500);
  assert.equal(plan.makerQuoteSizePercent, 200);
  assert.equal(plan.traderOrderSizePercent, 10);
  assert.equal(plan.tradingStartTime, "09:00");
  const unchanged = normalizeMarketBotAutopilotPlan({ summary: "調整不要" });
  assert.equal(unchanged.summary, "調整不要");
  assert.equal(unchanged.activityPercent, null);
  assert.throws(() => normalizeMarketBotAutopilotPlan({ timingMode: "instant", activityPercent: 100 }), error => error.status === 502);
  assert.throws(() => normalizeMarketBotAutopilotPlan({ tradingStartTime: "9:00", activityPercent: 100 }), error => error.status === 502);
});

test("hybrid AI autopilot respects per-setting manual locks and records changes", () => {
  const settings = {
    strategy_mode: "balanced",
    strategy_levels_json: JSON.stringify({ balanced: 50, active: 500, trend: 50 }),
    level: 50, activity_percent: 100, min_interval_seconds: 300,
    max_symbols_per_tick: 3, max_order_value_kco: 625000, timing_mode: "interval",
    adaptive_frequency: 1, trading_start_minute: 0, trading_end_minute: 1439,
    maker_spread_bps: 80, maker_quote_size_percent: 100, trader_order_size_percent: 100
  };
  const plan = normalizeMarketBotAutopilotPlan({
    strategyMode: "active", strategyLevel: 900, activityPercent: 800,
    maxSymbolsPerTick: 20, makerSpreadBps: 120, traderOrderSizePercent: 150
  });
  const hybrid = mergeMarketBotAutopilotPlan(settings, plan, "hybrid", ["activityPercent", "maxSymbolsPerTick"]);
  assert.equal(hybrid.strategyMode, "active");
  assert.equal(hybrid.strategyLevel, 900);
  assert.equal(hybrid.activityPercent, 100);
  assert.equal(hybrid.maxSymbolsPerTick, 3);
  assert.equal(hybrid.makerSpreadBps, 120);
  assert.equal(hybrid.traderOrderSizePercent, 150);
  assert.deepEqual(hybrid.changes.map(item => item.key).sort(), ["makerSpreadBps", "strategyLevel", "strategyMode", "traderOrderSizePercent"].sort());
  const levelLocked = mergeMarketBotAutopilotPlan(
    settings, normalizeMarketBotAutopilotPlan({ strategyMode: "active" }), "hybrid", ["strategyLevel"]
  );
  assert.equal(levelLocked.strategyMode, "active");
  assert.equal(levelLocked.strategyLevel, 50, "a manual level lock survives an AI strategy switch");
  const automatic = mergeMarketBotAutopilotPlan(settings, plan, "auto", ["activityPercent"]);
  assert.equal(automatic.activityPercent, 800, "full auto mode ignores per-setting locks");
});

test("scheduled BOT runner loads and invokes AI autopilot outside micro-round continuations", () => {
  assert.match(botSource, /ai_control_mode,ai_control_locks_json,ai_control_goal,ai_control_interval_minutes/);
  assert.match(botSource, /if\(!isContinuation\)await runMarketBotAutopilot\(db,env,setting,state,botRows,scheduledAt\)/);
  assert.match(botSource, /ai_control_last_changed_json/);
  assert.match(botSource, /ai_control_lock_until/);
  assert.match(botSource, /max_trades_per_tick=\?,cooldown_seconds=\?/);
  assert.match(botSource, /Math\.max\(120000, Math\.min\(300000, intervalMinutes \* 60000\)\)/);
});

test("market BOT AI instruction overrides only supported controls and preserves base limits", () => {
  const effective = resolveMarketBotInstructionSettings({
    strategy_mode: "balanced",
    strategy_levels_json: JSON.stringify({ balanced: 50, active: 500, trend: 70 }),
    level: 50,
    min_interval_seconds: 600,
    max_symbols_per_tick: 3,
    activity_percent: 100,
    adaptive_frequency: 1,
    max_order_value_kco: 625000
  }, {
    strategyMode: "active",
    strategyLevel: 1000,
    activityPercent: 900,
    minIntervalMinutes: 2,
    maxSymbolsPerTick: 20,
    adaptiveFrequency: false
  });
  assert.equal(effective.strategyMode, "active");
  assert.equal(effective.level, 1000);
  assert.equal(effective.activityPercent, 900);
  assert.equal(effective.minIntervalSeconds, 120);
  assert.equal(effective.maxSymbolsPerTick, 20);
  assert.equal(effective.adaptiveFrequency, false);
  assert.equal(effective.strategyLevels.balanced, 50);
});
