import test from "node:test";
import assert from "node:assert/strict";
import { handleKuroMarketRequest, handleKuroMarketScheduledNews, buildKuroMarketPublicSnapshot, processMarketNewsImageQueueMessage, enableKuroMarketNewsImageGeneration, marketExecutePendingOrders } from "../kuro-market-d1.js";
import { handleKuroMarketBotsRequest } from "../market-bots-d1.js";
import { ensureMarketTradeAggregationSchema } from "../market-trade-aggregation.js";

test("Turso market history schema initialization is reused across request-scoped DB wrappers", async () => {
  const url = "libsql://market-schema-cache-unit-test.turso.io";
  let batchCount = 0;
  const makeDb = () => ({
    __kuroMarketDatabaseSource: "turso",
    env: { TURSO_DATABASE_URL: url },
    prepare(sql) { return { sql }; },
    async batch(statements) { batchCount++; return statements.map(() => ({})); }
  });
  await ensureMarketTradeAggregationSchema(makeDb());
  await ensureMarketTradeAggregationSchema(makeDb());
  assert.equal(batchCount, 1, "the same Turso database receives the schema batch only once per warm isolate");
});

const USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ORIGIN = "https://kurolab.cc.cd";
const STATE = {
  cos: [{ s: "KRTC", n: "KURO TECH", sec: "テクノロジー", p: 120.5, o: 114.55, sh: 1000000, op: 120.5, h: 120.5, l: 120.5, vol: 1000 }],
  fx: [{ k: "KCO/USD", v: 1, o: 1 }],
  news: [], notice: null, halt: false, peg: { c: "USD", n: 1 }, corp: {}, fxUpdatedAt: Date.now()
};
function tokenFor(userId = USER_ID) {
  const encode = value => btoa(JSON.stringify(value)).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  return encode({ alg: "HS256", typ: "JWT" }) + "." + encode({ sub: userId, session_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", iat: Math.floor(Date.now() / 1000) }) + ".test-signature";
}
function fakeDb({ role = "admin", account = null, accounts = [], botAccounts = [], botPortfolio = null, botPortfolios = null, state = STATE, calls = [], companySessionHash = "", legacyIdentityState = false, marketTickConflictOnce = false, marketTradeWriteConflictOnce = false, pendingMatcherFailureOnce = false } = {}) {
  const accountProvided = Boolean(account);
  let accountExists = accountProvided;
  const createdAt = new Date().toISOString();
  const accountRow = account || {
    user_id: USER_ID, cash: 0, holdings_json: "{}", wallets_json: "{}", orders_json: "[]",
    history_json: "[]", fx_history_json: "[]", version: 1, created_at: createdAt, updated_at: createdAt
  };
  const initialState = structuredClone(state);
  if (!legacyIdentityState) {
    initialState.cos = (Array.isArray(initialState.cos) ? initialState.cos : []).map((company, index) => ({
      ...company,
      companyId: String(company?.companyId || "KCO-" + String(index + 1).padStart(6, "0"))
    }));
    initialState.corp = initialState.corp && typeof initialState.corp === "object" ? initialState.corp : {};
    let identitySeq = Math.max(0, Number(initialState.companyIdentitySeq) || 0);
    for (const company of initialState.cos) {
      const sequence = Number(String(company.companyId || "").replace(/^KCO-/, "")) || 0;
      identitySeq = Math.max(identitySeq, sequence);
      if (initialState.corp[company.s] && typeof initialState.corp[company.s] === "object") {
        initialState.corp[company.s].companyId = company.companyId;
      }
    }
    initialState.companyIdentityVersion = 1;
    initialState.companyIdentitySeq = identitySeq;
  }
  const sharedRow = { id: 1, state_json: JSON.stringify(initialState), version: 1, config_version: 1, last_tick_ms: Date.now(), updated_at: new Date().toISOString() };
  const botPortfolioRows = botPortfolios || (botPortfolio
    ? [Object.assign(botPortfolio,{
        bot_id:"kuro-market-maker",bot_name:"BOT A：マーケットメーカー",
        role:"market_maker",user_id:"kuro-market-maker"
      })]
    : botAccounts.map((row,index)=>({
        bot_id:"kuro-market-bot-"+(index+1),bot_name:"テストBOT "+(index+1),role:"market_maker",
        cash:100000,holdings_json:row.holdings_json||"{}",orders_json:row.orders_json||"[]",
        trade_count:0,last_trade_at:null,version:1,updated_at:createdAt
      })));
  const botTradeRows=[];
  let runtimeValue = null;
  let simulateMarketTickConflict = Boolean(marketTickConflictOnce);
  let simulateMarketTradeWriteConflict = Boolean(marketTradeWriteConflictOnce);
  let simulatePendingMatcherFailure = Boolean(pendingMatcherFailureOnce);
  const marketTradeRequests = new Map();
  let batchCalls = 0;
  return {
    calls,botPortfolioRows,botTradeRows,
    prepare(sql) {
      const make = values => ({
        sql,
        async first() {
          calls.push({ sql, values, method: "first" });
          if (/FROM market_trade_requests/.test(sql)) {
            return marketTradeRequests.get(String(values[0] || "") + "|" + String(values[1] || "")) || null;
          }
          if (/FROM market_shared_state/.test(sql)) return sharedRow;
          if (/FROM market_news_runtime/.test(sql)) return runtimeValue ? { value_json: runtimeValue, updated_at: new Date().toISOString() } : null;
          if (/FROM market_user_accounts/.test(sql) && /SUM\(/i.test(sql)) {
            const symbol = String(values[0] || "").match(/^\$\."([^"]+)"\.q$/)?.[1] || "";
            const total = accounts.reduce((sum, row) => {
              const holdings = JSON.parse(row?.holdings_json || "{}");
              const quantity = Number(holdings?.[symbol]?.q || 0);
              return sum + (Number.isFinite(quantity) && quantity > 0 ? quantity : 0);
            }, 0);
            return { total };
          }
          if (/FROM market_bot_portfolio/.test(sql)) {
            if (/\b(?:SUM|MAX)\s*\(/i.test(sql)) {
              const symbol = String(values[0] || "").match(/^\$\."([^"]+)"\.q$/)?.[1] || "";
              const total = botPortfolioRows.reduce((sum, row) => {
                const holdings = JSON.parse(row?.holdings_json || "{}");
                const quantity = Number(holdings?.[symbol]?.q || 0);
                return sum + (Number.isFinite(quantity) && quantity > 0 ? quantity : 0);
              }, 0);
              return { total };
            }
            return botPortfolio || { id: 1, cash: 125000000, holdings_json: "{}", orders_json: "[]", trade_count: 0, last_trade_at: null, version: 1, updated_at: new Date().toISOString() };
          }
          if (/FROM market_company_sessions/.test(sql)) {
            const valid = String(values[0] || "") === companySessionHash && String(values[1] || "") === "KRTC" &&
              String(values[2] || "") === USER_ID && Number(values[3] || 0) > 0;
            return valid ? { token_hash: companySessionHash } : null;
          }
          if (/FROM market_user_accounts/.test(sql)) return accountExists ? accountRow : null;
          if (/FROM account_suspensions/.test(sql)) return null;
          if (/FROM admin_users/.test(sql)) return { user_id: USER_ID, role };
          return null;
        },
        async all() {
          calls.push({ sql, values, method: "all" });
          const aggregate = rows => {
            const totals = new Map();
            for (const row of rows) {
              let holdings = {};
              try { holdings = JSON.parse(row?.holdings_json || "{}"); } catch (_) {}
              for (const [symbol, holding] of Object.entries(holdings)) {
                const quantity = Number(holding?.q || 0);
                if (Number.isFinite(quantity) && quantity > 0) {
                  totals.set(symbol, (totals.get(symbol) || 0) + quantity);
                }
              }
            }
            return Array.from(totals, ([symbol, total]) => ({ symbol, total }));
          };
          if (/json_each\(CASE WHEN json_valid\(account\.orders_json\)/i.test(sql)) {
            const sourceRows = [...accounts];
            if (accountExists && !sourceRows.some(row => row.user_id === accountRow.user_id)) sourceRows.push(accountRow);
            const levels = new Map();
            for (const row of sourceRows) {
              let orders = [];
              try { orders = JSON.parse(row?.orders_json || "[]"); } catch (_) {}
              for (const order of Array.isArray(orders) ? orders : []) {
                const symbol = String(order?.sym || "").trim().toUpperCase();
                const side = String(order?.side || "").trim().toLowerCase();
                const price = Number(order?.lp);
                const quantity = Math.floor(Number(order?.q));
                if (!symbol || !["buy", "sell"].includes(side) || !(price > 0) || !(quantity > 0)) continue;
                const key = [symbol, side, price].join("|");
                const current = levels.get(key) || { symbol, side, price, quantity: 0, order_count: 0 };
                current.quantity += quantity;
                current.order_count += 1;
                levels.set(key, current);
              }
            }
            return { results: Array.from(levels.values()) };
          }
          if (/FROM market_user_accounts AS account,\s*json_each/i.test(sql)) {
            return { results: aggregate(accounts) };
          }
          if (/FROM market_bot_portfolios? AS account,\s*json_each/i.test(sql)) {
            return { results: aggregate(botPortfolioRows) };
          }
          if (/FROM market_bot_portfolios/.test(sql) && /orders_json/.test(sql)) {
            const rows=botPortfolioRows.filter(row=>{
              let orders=[];try{orders=JSON.parse(row.orders_json||"[]")}catch(_){}
              return Array.isArray(orders)&&orders.length>0;
            }).map(row=>({...row,user_id:row.bot_id}));
            return { results: rows };
          }
          if (/FROM market_user_accounts/.test(sql)) {
            const sourceRows = [...accounts];
            if (accountExists && !sourceRows.some(row => String(row?.user_id || "") === String(accountRow.user_id || ""))) {
              sourceRows.push(accountRow);
            }
            return { results: sourceRows };
          }
          return { results: [] };
        },
        async run() {
          calls.push({ sql, values, method: "run" });
          if (/INSERT INTO market_trade_requests/.test(sql)) {
            const key = String(values[0] || "") + "|" + String(values[1] || "");
            if (marketTradeRequests.has(key)) {
              throw new Error("UNIQUE constraint failed: market_trade_requests.user_id, market_trade_requests.request_id");
            }
            marketTradeRequests.set(key, { user_id: values[0], request_id: values[1], created_at: values[2] });
          }
          if (/INSERT OR IGNORE INTO market_user_accounts/.test(sql) && !accountProvided) {
            accountExists = true;
            accountRow.user_id = values[0];
            accountRow.cash = Number(values[1]);
            accountRow.created_at = values[2];
            accountRow.updated_at = values[3];
          }
          if (sql.includes("UPDATE market_user_accounts SET cash=") && sql.includes("AND cash=0") &&
              Number(accountRow.cash) === 0 && accountRow.holdings_json === "{}" &&
              accountRow.wallets_json === "{}" && accountRow.orders_json === "[]" &&
              accountRow.history_json === "[]" && accountRow.fx_history_json === "[]") {
            accountRow.cash = Number(values[0]);
            accountRow.updated_at = values[1];
            accountRow.version += 1;
          }
          if (sql.includes("SET cash=?,holdings_json=?,wallets_json=")) {
            const targetUserId = String(values[7] || "");
            const target = [...(accountExists ? [accountRow] : []), ...accounts].find(row => String(row?.user_id || "") === targetUserId);
            if (target && Number(target.version || 1) === Number(values[8])) {
              target.cash = Number(values[0]);
              target.holdings_json = values[1];
              target.wallets_json = values[2];
              target.orders_json = values[3];
              target.history_json = values[4];
              target.fx_history_json = values[5];
              target.updated_at = values[6];
              target.version = Number(target.version || 1) + 1;
            }
          }
          if (/UPDATE market_bot_portfolios SET cash=.*orders_json/.test(sql)) {
            const target=botPortfolioRows.find(row=>String(row.bot_id)===String(values[7]||""));
            if(target&&Number(target.version||1)===Number(values[8]||1)){
              target.cash=Number(values[0]);target.holdings_json=values[1];target.orders_json=values[2];
              target.trade_count=Number(target.trade_count||0)+Number(values[3]||0);
              if(Number(values[4]||0)>0)target.last_trade_at=values[5];
              target.updated_at=values[6];target.version=Number(target.version||1)+1;
            }
          }
          if (/UPDATE market_bot_portfolios SET holdings_json=/.test(sql)) {
            const target=botPortfolioRows.find(row=>String(row.bot_id)===String(values[2]||""));
            if(target&&Number(target.version||1)===Number(values[3]||1)){
              target.holdings_json=values[0];target.updated_at=values[1];target.version++;
            }
          }
          if (/UPDATE market_bot_portfolios SET cash=cash\+/.test(sql)) {
            const path=String(values[1]||"");
            const symbol=path.match(/^\$\."([^"]+)"\.q$/)?.[1]||"";
            for(const target of botPortfolioRows){
              let holdings={};try{holdings=JSON.parse(target.holdings_json||"{}")}catch(_){}
              const quantity=Math.max(0,Number(holdings?.[symbol]?.q)||0);
              if(quantity>0){
                target.cash=Number(target.cash||0)+Number(values[0])*quantity;
                target.updated_at=values[2];target.version=Number(target.version||1)+1;
              }
            }
          }
          if (/UPDATE market_bot_portfolio SET cash=.*orders_json/.test(sql) && botPortfolio) {
            if (Number(botPortfolio.version || 1) === Number(values[7] || 1)) {
              botPortfolio.cash = Number(values[0]);
              botPortfolio.holdings_json = values[1];
              botPortfolio.orders_json = values[2];
              botPortfolio.trade_count = Number(botPortfolio.trade_count || 0) + Number(values[3] || 0);
              if (Number(values[4] || 0) > 0) botPortfolio.last_trade_at = values[5];
              botPortfolio.updated_at = values[6];
              botPortfolio.version = Number(botPortfolio.version || 1) + 1;
              const aggregate = botAccounts[0] || {};
              aggregate.holdings_json = botPortfolio.holdings_json;
              botAccounts[0] = aggregate;
            }
          }
          if (/INSERT INTO market_bot_trades/.test(sql)) {
            calls.push({ sql, values, method: "bot-trade" });
            botTradeRows.push({
              id:values[0],bot_id:values[1],symbol:values[2],side:values[3],
              quantity:values[4],price:values[5],notional:values[6],fee:values[7],
              created_at:values[8],match_id:values[9],counterparty_bot_id:values[10],trade_type:values[11]
            });
          }
          if (/INSERT INTO market_news_runtime/.test(sql)) runtimeValue = values[1];
          if (/UPDATE market_shared_state SET state_json=/.test(sql)) {
            if (simulateMarketTickConflict && /AND version=\? AND config_version=\?/.test(sql)) {
              simulateMarketTickConflict = false;
              const tickedState = JSON.parse(sharedRow.state_json);
              if (Array.isArray(tickedState.cos) && tickedState.cos[0]) {
                tickedState.cos[0].p = 123.75;
                tickedState.cos[0].h = Math.max(Number(tickedState.cos[0].h) || 0, 123.75);
              }
              sharedRow.state_json = JSON.stringify(tickedState);
              sharedRow.version += 1;
              sharedRow.updated_at = new Date().toISOString();
              return { meta: { changes: 0 } };
            }
            sharedRow.state_json = values[0];
            sharedRow.version += 1;
            sharedRow.updated_at = new Date().toISOString();
          }
          return { meta: { changes: 1 } };
        }
      });
      return {
        ...make([]),
        bind(...values) { return make(values); }
      };
    },
    async batch(statements) {
      batchCalls++;
      calls.push({ method: "batch", count: statements.length });
      const sqlText = statements.map(statement => String(statement?.sql || "")).join("\n");
      const hasMarketRevisionUpdate =
        sqlText.includes("UPDATE market_shared_state SET state_json=?,version=version+1,updated_at=?,updated_by=? WHERE id=1 AND version=?") ||
        sqlText.includes("UPDATE market_shared_state SET version=version+1,updated_at=?,updated_by=? WHERE id=1 AND version=?");
      const isUserTradeCommit = hasMarketRevisionUpdate &&
        sqlText.includes("UPDATE market_user_accounts SET cash=?,holdings_json=?,wallets_json=");
      const isPendingMatcherCommit = /last_tick_ms=CASE WHEN \?=1 THEN \? ELSE last_tick_ms END/.test(sqlText);
      if (simulateMarketTradeWriteConflict && isUserTradeCommit) {
        simulateMarketTradeWriteConflict = false;
        throw Object.assign(new Error("CHECK constraint failed: ok = 1"), { code: "SQLITE_CONSTRAINT_CHECK" });
      }
      if (simulatePendingMatcherFailure && isPendingMatcherCommit) {
        simulatePendingMatcherFailure = false;
        throw new Error("simulated pending matcher lock");
      }
      const results=[];
      for (let index=0;index<statements.length;index++) {
        const statement=statements[index];
        if (typeof statement?.run!=="function") {
          throw new Error("fake D1 batch item "+index+" is not runnable: "+JSON.stringify({type:typeof statement,keys:statement&&Object.keys(statement)}));
        }
        results.push(await statement.run());
      }
      return results;
    }
  };
}
async function withAuthFetch(run, { adminRole = "admin" } = {}) {
  const previous = globalThis.fetch;
  globalThis.fetch = async input => {
    const url = String(input?.url || input);
    if (url.includes("/auth/v1/user")) {
      return new Response(JSON.stringify({ id: USER_ID, is_anonymous: false }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.includes("/rest/v1/account_suspensions?")) {
      return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.includes("/functions/v1/admin-console")) {
      return new Response(JSON.stringify({
        isAdmin: true, userId: USER_ID, role: adminRole, source: "supabase"
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    throw new Error("Unexpected fetch: " + url);
  };
  try { return await run(); } finally { globalThis.fetch = previous; }
}
function request(path, method = "GET", body = null, withAuth = true, origin = ORIGIN) {
  const headers = { Origin: origin };
  if (withAuth) headers.Authorization = "Bearer " + tokenFor();
  if (body) headers["Content-Type"] = "application/json";
  return new Request("https://kurolab.cc.cd" + path, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
}


async function companySessionHashFor(token) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  let binary = "";
  for (const value of new Uint8Array(digest)) binary += String.fromCharCode(value);
  return btoa(binary);
}
function sellerAccount(userId, { cash, shares, orderQuantity, price, orderId }) {
  const now = new Date().toISOString();
  return {
    user_id: userId, cash, holdings_json: JSON.stringify({ KRTC: { q: shares, a: price } }),
    wallets_json: "{}",
    orders_json: JSON.stringify([{ id: orderId, side: "sell", sym: "KRTC", q: orderQuantity, lp: price, createdAtMs: price * 1000 }]),
    history_json: "[]", fx_history_json: "[]", version: 1, created_at: now, updated_at: now
  };
}

test("legacy companies receive a permanent identity number once and retain it on later reads", async () => {
  const db = fakeDb({ legacyIdentityState: true, state: { ...STATE, corp: { KRTC: { cash: 1000, treasury: 0, auth: 1000000, log: [] } } } });
  await withAuthFetch(async () => {
    const first = await handleKuroMarketRequest(
      request("/api/kuro-market/state"),
      { KURO_BACKEND_DB: db }
    );
    const result = await first.json();
    assert.equal(first.status, 200, JSON.stringify(result));
    const company = result.state.cos.find(item => item.s === "KRTC");
    assert.ok(/^KCO-[0-9]{6,}$/.test(company.companyId));
    assert.equal(result.state.corp.KRTC.companyId, company.companyId);
    assert.ok(db.calls.some(call =>
      /UPDATE market_shared_state SET state_json=.*config_version=/.test(call.sql || "")
    ), "the one-time migration should persist the generated company ID");
    db.calls.length = 0;
    const second = await handleKuroMarketRequest(
      request("/api/kuro-market/state"),
      { KURO_BACKEND_DB: db }
    );
    assert.equal(second.status, 200);
    const secondResult = await second.json();
    assert.equal(secondResult.state.cos.find(item => item.s === "KRTC").companyId, company.companyId);
    assert.equal(db.calls.some(call =>
      /UPDATE market_shared_state SET state_json=.*config_version=/.test(call.sql || "")
    ), false, "an already migrated company must not be renumbered or rewritten");
  });
});

test("company ticker rename preserves user shares, open orders, chart history, and moves the company record", async () => {
  const companySessionToken = "kuro-company-session-token-for-symbol-rename-0001";
  const companySessionHash = await companySessionHashFor(companySessionToken);
  const now = new Date().toISOString();
  const account = {
    user_id: USER_ID, cash: 2500,
    holdings_json: JSON.stringify({ KRTC: { q: 12, a: 100 } }),
    wallets_json: "{}",
    orders_json: JSON.stringify([{ id: "rename-order", side: "sell", sym: "KRTC", q: 3, lp: 120 }]),
    history_json: JSON.stringify([{ t: now, side: "buy", sym: "KRTC", companySymbol: "KRTC", q: 12, p: 100 }]),
    fx_history_json: "[]", version: 1, created_at: now, updated_at: now
  };
  const state = structuredClone(STATE);
  state.corp = { KRTC: { cash: 1500, treasury: 0, auth: 1000000, info: { ceo: "代表者" }, log: [] } };
  state.priceHistory = { KRTC: [[Date.now() - 1000, 120, 4]] };
  state.priceBars = { KRTC: { "1000": [[Date.now() - 1000, 120, 121, 119, 120, 4]] } };
  const db = fakeDb({ account, state, companySessionHash });
  let resultCompanyId = "";
  await withAuthFetch(async () => {
    const response = await handleKuroMarketRequest(request("/api/kuro-market/company?symbol=KRTC", "POST", {
      action: "rename_symbol", symbol: "KRTC", newSymbol: "KLAB", companySessionToken
    }), { KURO_BACKEND_DB: db, KURO_ADMIN_DB: db });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    assert.equal(result.oldSymbol, "KRTC");
    assert.equal(result.newSymbol, "KLAB");
    assert.equal(result.updatedAccounts, 1);
    resultCompanyId = result.companyId;
    assert.ok(/^KCO-[0-9]{6,}$/.test(result.companyId));
  });
  const shared = await db.prepare("SELECT id,state_json,version,config_version FROM market_shared_state").first();
  const saved = JSON.parse(shared.state_json);
  assert.equal(saved.cos[0].s, "KLAB");
  assert.equal(saved.cos[0].companyId, saved.corp.KLAB.companyId);
  assert.ok(/^KCO-[0-9]{6,}$/.test(saved.cos[0].companyId));
  assert.equal(saved.cos[0].companyId, resultCompanyId);
  assert.equal(saved.corp.KLAB.cash, 1500);
  assert.equal(saved.corp.KRTC, undefined);
  assert.ok(saved.priceHistory.KLAB);
  assert.equal(saved.priceHistory.KRTC, undefined);
  assert.ok(saved.priceBars.KLAB);
  const nextAccount = await db.prepare("SELECT * FROM market_user_accounts").first();
  assert.deepEqual(JSON.parse(nextAccount.holdings_json), { KLAB: { q: 12, a: 100 } });
  assert.equal(JSON.parse(nextAccount.orders_json)[0].sym, "KLAB");
  assert.equal(JSON.parse(nextAccount.history_json)[0].sym, "KLAB");
  assert.equal(JSON.parse(nextAccount.history_json)[0].companySymbol, "KLAB");
  assert.ok(db.calls.some(call => call.method === "batch"), "symbol and account references commit in one transaction");
});

test("company POST endpoint accepts cancel_primary_issue and preserves all other share balances", async () => {
  const companySessionToken = "kuro-company-session-token-for-primary-cancel-test-0001";
  const companySessionHash = await companySessionHashFor(companySessionToken);
  const now = new Date().toISOString();
  const holder = {
    user_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", cash: 1000,
    holdings_json: JSON.stringify({ KRTC: { q: 200, a: 10 } }),
    wallets_json: "{}", orders_json: "[]", history_json: "[]", fx_history_json: "[]",
    version: 1, created_at: now, updated_at: now
  };
  const state = structuredClone(STATE);
  state.cos[0].sh = 1000;
  state.corp = { KRTC: {
    cash: 900, treasury: 20, auth: 5000,
    primaryAvailableShares: 60, secondaryAvailableShares: 720,
    primaryIssuePrice: 12,
    primaryIssueLots: [
      { id: "older-lot", quantity: 30, price: 10, createdAt: "2026-12-01" },
      { id: "newer-lot", quantity: 30, price: 12, createdAt: "2026-12-02" }
    ],
    log: []
  } };
  const db = fakeDb({ state, accounts: [holder], companySessionHash });
  await withAuthFetch(async () => {
    const response = await handleKuroMarketRequest(request("/api/kuro-market/company?symbol=KRTC", "POST", {
      action: "cancel_primary_issue", symbol: "KRTC", quantity: 40, companySessionToken
    }), { KURO_BACKEND_DB: db, KURO_ADMIN_DB: db });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    assert.equal(result.cancellation.cancelledQuantity, 40);
    assert.equal(result.cancellation.previousShares, 1000);
    assert.equal(result.cancellation.remainingShares, 960);
    assert.equal(result.cancellation.previousPrimaryAvailableShares, 60);
    assert.equal(result.cancellation.primaryAvailableShares, 20);
  });
  const saved = JSON.parse((await db.prepare("SELECT state_json FROM market_shared_state").first()).state_json);
  assert.equal(saved.cos[0].sh, 960);
  assert.equal(saved.corp.KRTC.primaryAvailableShares, 20);
  assert.deepEqual(saved.corp.KRTC.primaryIssueLots, [
    { id: "older-lot", quantity: 20, price: 10, createdAt: "2026-12-01" }
  ], "newest unsold issue lot is cancelled first");
  assert.equal(saved.corp.KRTC.secondaryAvailableShares, 720);
  assert.equal(saved.corp.KRTC.treasury, 20);
  assert.equal(saved.corp.KRTC.cash, 900);
  assert.match(saved.corp.KRTC.log[0].a, /未購入の新株を取消/);
  assert.match(saved.news[0][1], /未購入の新株 40 株を取り消し/);
  assert.deepEqual(JSON.parse(holder.holdings_json), { KRTC: { q: 200, a: 10 } });
  assert.ok(db.calls.some(call =>
    call.sql?.includes("INSERT INTO market_admin_audit") &&
    call.values?.[2] === "company_primary_issue_cancelled"
  ), "the cancellation is recorded in the server audit log");
});

test("company share issuance repairs a missing legacy authorized-share limit", async () => {
  const companySessionToken = "kuro-company-session-token-for-legacy-share-limit-repair";
  const companySessionHash = await companySessionHashFor(companySessionToken);
  const state = structuredClone(STATE);
  state.cos[0].sh = 1000;
  state.corp = {
    KRTC: {
      cash: 0, treasury: 0,
      primaryAvailableShares: 0, secondaryAvailableShares: 0,
      primaryIssueLots: [], log: []
    }
  };
  const db = fakeDb({ state, companySessionHash });
  await withAuthFetch(async () => {
    const response = await handleKuroMarketRequest(request("/api/kuro-market/company?symbol=KRTC", "POST", {
      action: "issue", symbol: "KRTC", quantity: 100, price: 125,
      configVersion: 1, companySessionToken
    }), { KURO_BACKEND_DB: db, KURO_ADMIN_DB: db });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    assert.equal(result.issue.issuedShares, 1100);
    assert.equal(result.issue.primaryAvailableShares, 100);
  });
  const saved = JSON.parse((await db.prepare("SELECT state_json FROM market_shared_state").first()).state_json);
  assert.equal(saved.corp.KRTC.auth, 1000000);
  assert.equal(saved.cos[0].sh, 1100);
  assert.equal(saved.corp.KRTC.primaryAvailableShares, 100);
  assert.ok(saved.corp.KRTC.log.some(entry => /発行可能株式総数を補完/.test(entry.a)));
});

test("company share issuance retries a market tick conflict and preserves the latest quote", async () => {
  const companySessionToken = "kuro-company-session-token-for-share-issue-race-test";
  const companySessionHash = await companySessionHashFor(companySessionToken);
  const state = structuredClone(STATE);
  state.cos[0].sh = 1000;
  state.corp = { KRTC: {
    cash: 0, treasury: 0, auth: 5000,
    primaryAvailableShares: 0, secondaryAvailableShares: 0,
    primaryIssueLots: [], log: []
  } };
  const db = fakeDb({ state, companySessionHash, marketTickConflictOnce: true });

  await withAuthFetch(async () => {
    const response = await handleKuroMarketRequest(request("/api/kuro-market/company?symbol=KRTC", "POST", {
      action: "issue", symbol: "KRTC", quantity: 100, price: 125,
      configVersion: 1, companySessionToken
    }), { KURO_BACKEND_DB: db, KURO_ADMIN_DB: db });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    assert.equal(result.issue.previousShares, 1000);
    assert.equal(result.issue.issuedShares, 1100);
    assert.equal(result.state.cos[0].p, 123.75, "the concurrent market tick is retained");
    assert.equal(result.state.cos[0].h, 123.75);
  });

  const shared = await db.prepare("SELECT state_json,version,config_version FROM market_shared_state").first();
  const saved = JSON.parse(shared.state_json);
  assert.equal(saved.cos[0].sh, 1100);
  assert.equal(saved.cos[0].p, 123.75);
  assert.equal(saved.corp.KRTC.primaryAvailableShares, 100);
  assert.equal(shared.version, 3, "one market tick and one successful share issue are committed");
  const successfulIssueUpdate = db.calls.filter(call =>
    /UPDATE market_shared_state SET state_json=.*AND version=/.test(call.sql || "")
  ).at(-1);
  assert.match(successfulIssueUpdate.sql, /config_version=config_version\+1/,
    "the successful share issue advances the configuration version");
  assert.equal(db.calls.filter(call => /UPDATE market_shared_state SET state_json=.*AND version=/.test(call.sql || "")).length, 2,
    "the first compare-and-swap fails and the request retries against the refreshed row");
  assert.ok(db.calls.some(call =>
    call.sql?.includes("INSERT INTO market_admin_audit") && call.values?.[2] === "company_share_issue"
  ), "the successful issuance is recorded once in the audit log");
});

test("company cannot cancel primary shares that have already been purchased", async () => {
  const companySessionToken = "kuro-company-session-token-for-primary-cancel-test-0002";
  const companySessionHash = await companySessionHashFor(companySessionToken);
  const state = structuredClone(STATE);
  state.cos[0].sh = 1000;
  state.corp = { KRTC: {
    cash: 900, treasury: 20, auth: 5000,
    primaryAvailableShares: 60, secondaryAvailableShares: 720,
    primaryIssuePrice: 12,
    primaryIssueLots: [{ id: "only-lot", quantity: 60, price: 12 }],
    log: []
  } };
  const db = fakeDb({ state, companySessionHash });
  await withAuthFetch(async () => {
    const response = await handleKuroMarketRequest(request("/api/kuro-market/company?symbol=KRTC", "POST", {
      action: "cancel_primary_issue", symbol: "KRTC", quantity: 61, companySessionToken
    }), { KURO_BACKEND_DB: db, KURO_ADMIN_DB: db });
    const result = await response.json();
    assert.equal(response.status, 400);
    assert.match(result.error, /未購入の新株/);
  });
  const saved = JSON.parse((await db.prepare("SELECT state_json FROM market_shared_state").first()).state_json);
  assert.equal(saved.cos[0].sh, 1000);
  assert.equal(saved.corp.KRTC.primaryAvailableShares, 60);
  assert.equal(db.calls.some(call => /UPDATE market_shared_state SET state_json=/.test(call.sql || "")), false);
});

test("company buyback API executes real seller orders, caps fills by company cash, and updates both sides atomically", async () => {
  const companySessionToken = "kuro-company-session-token-for-buyback-test-0001";
  const companySessionHash = await companySessionHashFor(companySessionToken);
  const accounts = [
    sellerAccount(USER_ID, { cash: 0, shares: 100, orderQuantity: 100, price: 50, orderId: "owner-sell" }),
    sellerAccount("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", { cash: 100, shares: 2, orderQuantity: 7, price: 100, orderId: "seller-a" }),
    {
      ...sellerAccount("cccccccc-cccc-4ccc-8ccc-cccccccccccc", {
        cash: 100, shares: 10, orderQuantity: 7, price: 105, orderId: "seller-b"
      }),
      orders_json: JSON.stringify([
        { id: "seller-b", side: "sell", sym: "KRTC", q: 7, lp: 105, createdAtMs: 105000 },
        { id: "seller-b-duplicate", side: "sell", sym: "KRTC", q: 7, lp: 110, createdAtMs: 110000 }
      ])
    }
  ];
  const state = structuredClone(STATE);
  state.corp = { KRTC: { cash: 350, treasury: 2, auth: 1000000, log: [] } };
  const db = fakeDb({ state, accounts, companySessionHash });
  await withAuthFetch(async () => {
    const response = await handleKuroMarketRequest(request("/api/kuro-market/company?symbol=KRTC", "POST", {
      action: "buyback", symbol: "KRTC", quantity: 10, price: 110, companySessionToken
    }), { KURO_BACKEND_DB: db, KURO_ADMIN_DB: db });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    assert.equal(result.buyback.requestedQuantity, 10);
    assert.equal(result.buyback.executedQuantity, 3);
    assert.equal(result.buyback.remainingQuantity, 7);
    assert.equal(result.buyback.totalCost, 305);
    assert.ok(Math.abs(result.buyback.averagePrice - (305 / 3)) < 1e-9);
  });
  const shared = await db.prepare("SELECT id,state_json,version,config_version,last_tick_ms,updated_at FROM market_shared_state").first();
  const saved = JSON.parse(shared.state_json);
  assert.equal(saved.corp.KRTC.cash, 45);
  assert.equal(saved.corp.KRTC.treasury, 5);
  assert.match(saved.corp.KRTC.log[0].a, /自社株買い/);
  const owner = accounts.find(row => row.user_id === USER_ID);
  assert.equal(JSON.parse(owner.orders_json)[0].q, 100, "company owner cannot sell to its own buyback");
  const sellerA = accounts.find(row => row.user_id.startsWith("bbbb"));
  assert.equal(sellerA.cash, 299.8);
  assert.equal(JSON.parse(sellerA.holdings_json).KRTC, undefined);
  assert.deepEqual(JSON.parse(sellerA.orders_json), [], "unbacked remainder of the seller order is removed");
  assert.equal(JSON.parse(sellerA.history_json)[0].tradeType, "buyback");
  const sellerB = accounts.find(row => row.user_id.startsWith("cccc"));
  assert.ok(Math.abs(sellerB.cash - 204.895) < 1e-9);
  assert.equal(JSON.parse(sellerB.holdings_json).KRTC.q, 9);
  assert.equal(JSON.parse(sellerB.orders_json)[0].q, 6);
  assert.equal(JSON.parse(sellerB.orders_json)[1].q, 3,
    "duplicate sell orders are trimmed to the seller's remaining holdings");
  const publicSnapshot = await buildKuroMarketPublicSnapshot(db);
  const sellerBook = publicSnapshot.orderBook.KRTC;
  assert.deepEqual(sellerBook.asks, [
    { price: 50, quantity: 100, orderCount: 1 },
    { price: 105, quantity: 6, orderCount: 1 },
    { price: 110, quantity: 3, orderCount: 1 }
  ]);
  assert.equal(sellerBook.askTotal, 109,
    "the public book includes the owner's independent order plus only backed seller shares");
  assert.equal(JSON.parse(sellerB.history_json)[0].tradeType, "buyback");
  assert.ok(db.calls.some(call => call.method === "batch"), "shared state and seller accounts commit in one batch");
});

test("company buyback API limits fills to the remaining issued shares instead of rejecting a larger request", async () => {
  const companySessionToken = "kuro-company-session-token-for-buyback-test-0002";
  const companySessionHash = await companySessionHashFor(companySessionToken);
  const accounts = [
    sellerAccount("dddddddd-dddd-4ddd-8ddd-dddddddddddd", { cash: 0, shares: 5, orderQuantity: 5, price: 100, orderId: "seller-capacity" })
  ];
  const state = structuredClone(STATE);
  state.cos[0].sh = 100;
  state.corp = { KRTC: { cash: 1000, treasury: 99, auth: 1000000, log: [] } };
  const db = fakeDb({ state, accounts, companySessionHash });
  await withAuthFetch(async () => {
    const response = await handleKuroMarketRequest(request("/api/kuro-market/company?symbol=KRTC", "POST", {
      action: "buyback", symbol: "KRTC", quantity: 5, price: 110, companySessionToken
    }), { KURO_BACKEND_DB: db, KURO_ADMIN_DB: db });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    assert.equal(result.buyback.executedQuantity, 1);
    assert.equal(result.buyback.remainingQuantity, 4);
  });
  const shared = await db.prepare("SELECT id,state_json,version,config_version,last_tick_ms,updated_at FROM market_shared_state").first();
  assert.equal(JSON.parse(shared.state_json).corp.KRTC.treasury, 100);
});

test("company buyback API rejects when no eligible seller orders exist without writing balances", async () => {
  const companySessionToken = "kuro-company-session-token-for-buyback-test-0003";
  const companySessionHash = await companySessionHashFor(companySessionToken);
  const state = structuredClone(STATE);
  state.corp = { KRTC: { cash: 1000, treasury: 0, auth: 1000000, log: [] } };
  const db = fakeDb({ state, accounts: [], companySessionHash });
  await withAuthFetch(async () => {
    const response = await handleKuroMarketRequest(request("/api/kuro-market/company?symbol=KRTC", "POST", {
      action: "buyback", symbol: "KRTC", quantity: 5, price: 110, companySessionToken
    }), { KURO_BACKEND_DB: db, KURO_ADMIN_DB: db });
    const result = await response.json();
    assert.equal(response.status, 409);
    assert.match(result.error, /売り注文がありません/);
  });
  assert.equal(db.calls.some(call => /UPDATE market_shared_state/.test(call.sql || "")), false);
  assert.equal(db.calls.some(call => /UPDATE market_user_accounts SET cash=/.test(call.sql || "")), false);
});
test("company treasury shares match an investor limit bid and settle both sides correctly", async () => {
  const now = new Date().toISOString();
  const companyOwner = {
    user_id: USER_ID, cash: 1000, holdings_json: "{}", wallets_json: "{}",
    orders_json: JSON.stringify([{
      id: "company-treasury-ask", side: "sell", sym: "KRTC", q: 5, lp: 105,
      createdAtMs: 10, treasurySale: true
    }]),
    history_json: "[]", fx_history_json: "[]", version: 1,
    created_at: now, updated_at: now
  };
  const investor = {
    user_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", cash: 2000,
    holdings_json: "{}", wallets_json: "{}",
    orders_json: JSON.stringify([{
      id: "investor-bid", side: "buy", sym: "KRTC", q: 3, lp: 110,
      createdAtMs: 20
    }]),
    history_json: "[]", fx_history_json: "[]", version: 1,
    created_at: now, updated_at: now
  };
  const state = structuredClone(STATE);
  state.corp = { KRTC: { cash: 1000, treasury: 5, auth: 2000000, log: [] } };
  const db = fakeDb({ state, accounts: [companyOwner, investor] });

  const response = await handleKuroMarketRequest(
    request("/api/kuro-market/state", "GET", null, false),
    { KURO_BACKEND_DB: db }
  );
  const result = await response.json();
  assert.equal(response.status, 200, JSON.stringify(result));

  const saved = JSON.parse((await db.prepare("SELECT state_json FROM market_shared_state").first()).state_json);
  assert.equal(saved.corp.KRTC.treasury, 2, "three treasury shares are transferred to the investor");
  assert.equal(saved.corp.KRTC.cash, 1314.69, "the company receives proceeds after the 0.1% seller fee");
  assert.equal(saved.cos[0].vol, STATE.cos[0].vol + 3, "the execution is included in market volume");

  assert.equal(JSON.parse(companyOwner.orders_json).length, 1);
  assert.equal(JSON.parse(companyOwner.orders_json)[0].q, 2, "unfilled treasury shares remain offered");
  assert.equal(companyOwner.cash, 1000, "the company's administrator cash is not used");
  assert.equal(companyOwner.holdings_json, "{}", "treasury shares are not deducted from personal holdings");

  assert.equal(investor.cash, 1684.685);
  assert.deepEqual(JSON.parse(investor.holdings_json).KRTC, { q: 3, a: 105 });
  assert.deepEqual(JSON.parse(investor.orders_json), [], "the filled investor bid is removed");
  const history = JSON.parse(investor.history_json);
  assert.equal(history[0].side, "buy");
  assert.equal(history[0].tradeType, "matched");
  assert.equal(history[0].q, 3);
  assert.equal(history[0].p, 105);
  assert.ok(db.calls.some(call => call.method === "batch"), "company inventory and investor account settle in one batch");
});

test("company treasury sale registers a resting public sell limit order", async () => {
  const companySessionToken = "kuro-company-session-token-for-treasury-sale-0001";
  const companySessionHash = await companySessionHashFor(companySessionToken);
  const now = new Date().toISOString();
  const owner = {
    user_id: USER_ID, cash: 5000, holdings_json: "{}", wallets_json: "{}",
    orders_json: "[]", history_json: "[]", fx_history_json: "[]",
    version: 1, created_at: now, updated_at: now
  };
  const state = structuredClone(STATE);
  state.corp = { KRTC: { cash: 100, treasury: 20, auth: 1000000, log: [] } };
  const db = fakeDb({ state, accounts: [owner], companySessionHash });
  await withAuthFetch(async () => {
    const response = await handleKuroMarketRequest(request("/api/kuro-market/company?symbol=KRTC", "POST", {
      action: "treasury_sale", symbol: "KRTC", quantity: 10, price: 105, companySessionToken
    }), { KURO_BACKEND_DB: db, KURO_ADMIN_DB: db });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    assert.equal(result.treasurySale.requestedQuantity, 10);
    assert.equal(result.treasurySale.executedQuantity, 0);
    assert.equal(result.treasurySale.remainingQuantity, 10);
    assert.equal(result.treasurySale.limitPrice, 105);
    assert.equal(result.treasurySale.status, "open");
  });
  const saved = JSON.parse((await db.prepare("SELECT state_json FROM market_shared_state").first()).state_json);
  assert.equal(saved.corp.KRTC.cash, 100);
  assert.equal(saved.corp.KRTC.treasury, 20);
  assert.equal(JSON.parse(owner.orders_json).length, 1);
  assert.equal(JSON.parse(owner.orders_json)[0].treasurySale, true);
  assert.equal(JSON.parse(owner.orders_json)[0].lp, 105);
  assert.equal(JSON.parse(owner.orders_json)[0].q, 10);
});


test("treasury sale order can be placed without any buy orders", async () => {
  const companySessionToken = "kuro-company-session-token-for-treasury-sale-0002";
  const companySessionHash = await companySessionHashFor(companySessionToken);
  const now = new Date().toISOString();
  const owner = {
    user_id: USER_ID, cash: 1000, holdings_json: "{}", wallets_json: "{}",
    orders_json: "[]", history_json: "[]", fx_history_json: "[]",
    version: 1, created_at: now, updated_at: now
  };
  const state = structuredClone(STATE);
  state.corp = { KRTC: { cash: 1000, treasury: 5, auth: 1000000, log: [] } };
  const db = fakeDb({ state, accounts: [owner], companySessionHash });
  await withAuthFetch(async () => {
    const response = await handleKuroMarketRequest(request("/api/kuro-market/company?symbol=KRTC", "POST", {
      action: "treasury_sale", symbol: "KRTC", quantity: 5, price: 100, companySessionToken
    }), { KURO_BACKEND_DB: db, KURO_ADMIN_DB: db });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    assert.equal(result.treasurySale.status, "open");
  });
  assert.equal(JSON.parse(owner.orders_json)[0].q, 5);
  const saved = JSON.parse((await db.prepare("SELECT state_json FROM market_shared_state").first()).state_json);
  assert.equal(saved.corp.KRTC.treasury, 5);
  assert.equal(saved.corp.KRTC.cash, 1000);
});


test("market BOT API requires a full KURO MARKET admin role", async () => {
  await withAuthFetch(async () => {
    const db = fakeDb({ role: "support" });
    const response = await handleKuroMarketBotsRequest(request("/api/kuro-market/bots", "GET"), {
      KURO_BACKEND_DB: db, KURO_ADMIN_DB: db
    });
    assert.equal(response.status, 403);
  }, { adminRole: "support" });
});

test("public market news endpoint only returns published AI articles and related D1 chart data", async () => {
  const state = {
    ...STATE,
    priceHistory: {
      KRTC: [[Date.now() - 60000, 115, 10], [Date.now(), 120.5, 5]]
    },
    newsArticles: [
      { id: "draft-1", status: "draft", title: "下書き記事", summary: "非公開", body: "下書き本文です。" },
      {
        id: "live-1", status: "published", title: "公開記事", summary: "公開要約",
        body: "公開本文です。", category: "市場速報", factIds: ["quote-KRTC"],
        sourceFacts: [{ id: "quote-KRTC", type: "市場価格データ", symbol: "KRTC", company: "KURO TECH" }]
      }
    ]
  };
  const db = fakeDb({ state });
  const response = await handleKuroMarketRequest(
    request("/api/kuro-market/news", "GET", null, false),
    { KURO_BACKEND_DB: db }
  );
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.deepEqual(result.articles.map(article => article.id), ["live-1"]);
  assert.equal(result.summary.companyCount, 1);
  assert.equal(result.marketData.topMovers[0].symbol, "KRTC");
  assert.equal(result.marketData.articleQuotes[0].articleId, "live-1");
  assert.deepEqual(result.marketData.articleQuotes[0].quotes[0].points.map(point => point.price), [115, 120.5]);
});

test("news admin endpoint requires a KURO admin account and can read drafts", async () => {
  await withAuthFetch(async () => {
    const state = {
      ...STATE,
      newsArticles: [
        { id: "draft-1", status: "draft", title: "下書き記事", summary: "要約", body: "本文" }
      ]
    };
    const db = fakeDb({ state });
    const response = await handleKuroMarketRequest(
      request("/api/kuro-market/news?admin=1"),
      { KURO_BACKEND_DB: db, KURO_ADMIN_DB: db }
    );
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.articles.length, 1);
    assert.equal(result.settings.autoGenerate, false);
  });
});

test("market news minute monitor initializes state and exposes seven specialist agents", async () => {
  const db = fakeDb();
  const scheduled = await handleKuroMarketScheduledNews({ KURO_BACKEND_DB: db });
  assert.equal(scheduled.monitor.detected, 0);
  assert.ok(scheduled.monitor.checkedAt > 0);
  await withAuthFetch(async () => {
    const response = await handleKuroMarketRequest(
      request("/api/kuro-market/news?admin=1"),
      { KURO_BACKEND_DB: db, KURO_ADMIN_DB: db }
    );
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.agents.length, 36);
    assert.equal(result.monitor.monitorStatus, "稼働中");
    assert.equal(result.settings.eventCooldownMinutes, 2);
    assert.equal(result.settings.dailyArticleLimit, 120);
  });
});

test("market news newsroom accepts higher publishing limits and retains a larger article archive", async () => {
  await withAuthFetch(async () => {
    const db = fakeDb();
    const response = await handleKuroMarketRequest(
      request("/api/kuro-market/news", "POST", {
        action: "settings",
        autoGenerate: true,
        intervalHours: 2,
        eventCooldownMinutes: 1,
        dailyArticleLimit: 300
      }),
      { KURO_BACKEND_DB: db, KURO_ADMIN_DB: db }
    );
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.settings.eventCooldownMinutes, 1);
    assert.equal(result.settings.dailyArticleLimit, 300);
    assert.equal(result.settings.intervalHours, 2);

    const archived = Array.from({ length: 140 }, (_, index) => ({
      id: "news-" + index,
      status: "published",
      category: "経済分析",
      title: "保存記事 " + index,
      summary: "保存記事の要約",
      body: "保存記事の本文です。市場データの記録を保持します。",
      createdAt: new Date(Date.now() - index * 60000).toISOString()
    }));
    const archiveDb = fakeDb({ state: { ...STATE, newsArticles: archived } });
    const archiveResponse = await handleKuroMarketRequest(
      request("/api/kuro-market/news?admin=1"),
      { KURO_BACKEND_DB: archiveDb, KURO_ADMIN_DB: archiveDb }
    );
    const archiveResult = await archiveResponse.json();
    assert.equal(archiveResponse.status, 200);
    assert.equal(archiveResult.articles.length, 140);
  });
});

test("news management rejects unauthenticated publish requests", async () => {
  const db = fakeDb();
  const response = await handleKuroMarketRequest(
    request("/api/kuro-market/news", "POST", { action: "publish", articleId: "x" }, false),
    { KURO_BACKEND_DB: db, KURO_ADMIN_DB: db }
  );
  assert.equal(response.status, 401);
});

test("AI news generation saves a fact-linked draft, never auto-publishes it", async () => {
  await withAuthFetch(async () => {
    const db = fakeDb();
    const response = await handleKuroMarketRequest(
      request("/api/kuro-market/news", "POST", { action: "generate" }),
      {
        KURO_BACKEND_DB: db,
        KURO_ADMIN_DB: db,
        AI: {
          async run(model, options) {
            assert.equal(model, "@cf/meta/llama-3.3-70b-instruct-fp8-fast");
            assert.equal(options.max_tokens, 1800);
            assert.ok(options.messages.some(message => String(message.content).includes("quote-KRTC")));
            return {
              response: JSON.stringify({
                title: "KURO TECHの価格動向を確認",
                category: "価格分析",
                importance: "normal",
                summary: "KURO TECHの現在価格は基準価格を上回っています。",
                body: "取得時点の市場データでは、KURO TECHの現在価格が基準価格を上回っています。これは価格の差を示すもので、企業の発表や将来の業績を示す情報ではありません。今回確認できる範囲では、価格の動きを事実として整理することができます。",
                factIds: ["quote-KRTC"]
              })
            };
          }
        }
      }
    );
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.article.status, "draft");
    assert.equal(result.article.agentId, "editor");
    assert.deepEqual(result.article.factIds, ["quote-KRTC"]);
    assert.equal(result.articles[0].status, "draft");
    assert.ok(db.calls.some(call => call.values?.[2] === "market_news_generated"));
  });
});

test("AI news retries once when generated numeric claims are unsupported by source facts", async () => {
  await withAuthFetch(async () => {
    const db = fakeDb();
    let attempts = 0;
    const response = await handleKuroMarketRequest(
      request("/api/kuro-market/news", "POST", { action: "generate" }),
      {
        KURO_BACKEND_DB: db,
        KURO_ADMIN_DB: db,
        AI: {
          async run(model, options) {
            attempts += 1;
            assert.equal(model, "@cf/meta/llama-3.3-70b-instruct-fp8-fast");
            assert.equal(options.max_tokens, 1800);
            if (attempts === 1) {
              return { response: JSON.stringify({
                title: "KURO TECHの価格動向を確認",
                category: "価格分析",
                importance: "normal",
                summary: "KURO TECHの価格動向を確認します。",
                body: "取得時点の市場データでは、KURO TECHの価格動向を確認できます。今回の数値は999です。企業の発表や将来の業績を示すものではなく、確認できる価格情報の範囲で整理しています。",
                factIds: ["quote-KRTC"]
              }) };
            }
            assert.ok(options.messages.some(message => String(message.content).includes("検証に通りませんでした")));
            return { response: JSON.stringify({
              title: "KURO TECHの価格動向を確認",
              category: "価格分析",
              importance: "normal",
              summary: "KURO TECHの現在価格は基準価格を上回っています。",
              body: "取得時点の市場データでは、KURO TECHの現在価格が基準価格を上回っています。これは価格の差を示すもので、企業の発表や将来の業績を示す情報ではありません。今回確認できる範囲では、価格の動きを事実として整理することができます。",
              factIds: ["quote-KRTC"]
            }) };
          }
        }
      }
    );
    const result = await response.json();
    assert.equal(attempts, 2);
    assert.equal(response.status, 200);
    assert.equal(result.article.status, "draft");
    assert.equal(result.article.agentId, "editor");
    assert.deepEqual(result.article.factIds, ["quote-KRTC"]);
  });
});

test("AI news validation returns 422, not 502, after the single retry also fails", async () => {
  await withAuthFetch(async () => {
    const db = fakeDb();
    let attempts = 0;
    const response = await handleKuroMarketRequest(
      request("/api/kuro-market/news", "POST", { action: "generate" }),
      {
        KURO_BACKEND_DB: db,
        KURO_ADMIN_DB: db,
        AI: {
          async run() {
            attempts += 1;
            return { response: JSON.stringify({
              title: "KURO TECHの価格動向を確認",
              category: "価格分析",
              importance: "normal",
              summary: "KURO TECHの価格動向を確認します。",
              body: "取得時点の市場データでは、KURO TECHの価格動向を確認できます。今回の数値は999です。企業の発表や将来の業績を示すものではなく、確認できる価格情報の範囲で整理しています。",
              factIds: ["quote-KRTC"]
            }) };
          }
        }
      }
    );
    const result = await response.json();
    assert.equal(attempts, 2);
    assert.equal(response.status, 422);
    assert.match(result.error, /元データで確認できない数値/);
  });
});

test("public market state is readable without a login and comes from the shared D1 row", async () => {
  const db = fakeDb();
  const response = await handleKuroMarketRequest(request("/api/kuro-market/state", "GET", null, false), { KURO_BACKEND_DB: db });
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.source, "cloudflare-d1");
  assert.equal(result.state.cos[0].s, "KRTC");
  assert.equal(result.account, null);
});

test("signed-in market state creates and returns a per-user wallet", async () => {
  await withAuthFetch(async () => {
    const db = fakeDb();
    const response = await handleKuroMarketRequest(request("/api/kuro-market/state"), { KURO_BACKEND_DB: db });
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.userId, USER_ID);
    assert.equal(result.account.cash, 10000);
    assert.deepEqual(result.account.hold, {});
    assert.ok(db.calls.some(call => /INSERT OR IGNORE INTO market_user_accounts/.test(call.sql)));
  });
});

test("account-only market bootstrap avoids public state, FX refresh, order matching and order-book scans", async () => {
  await withAuthFetch(async () => {
    const db = fakeDb();
    const response = await handleKuroMarketRequest(
      request("/api/kuro-market/state?account=1"),
      { KURO_BACKEND_DB: db }
    );
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.userId, USER_ID);
    assert.equal(result.account.cash, 10000);
    const statements = db.calls.map(call => String(call.sql || "")).join("\n");
    assert.doesNotMatch(statements, /FROM market_shared_state/);
    assert.doesNotMatch(statements, /market_ai_companies/);
    assert.doesNotMatch(statements, /market_bot_portfolios/);
    assert.doesNotMatch(statements, /market_bot_trades/);
    assert.doesNotMatch(statements, /FROM market_user_accounts WHERE orders_json/);
    assert.equal(statements.split("SELECT * FROM market_user_accounts WHERE user_id=? LIMIT 1").length - 1, 2,
      "the endpoint reads only the authenticated account row");
  });
});

test("legacy empty zero-cash accounts receive starting KCO despite version and timestamp drift", async () => {
  await withAuthFetch(async () => {
    const createdAt = "2026-12-01T00:00:00.000Z";
    const db = fakeDb({ account: {
      user_id: USER_ID, cash: 0, holdings_json: "{}", wallets_json: "{}", orders_json: "[]",
      history_json: "[]", fx_history_json: "[]", version: 2, created_at: createdAt, updated_at: "2026-12-02T00:00:00.000Z"
    }});
    const response = await handleKuroMarketRequest(request("/api/kuro-market/state"), { KURO_BACKEND_DB: db });
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.account.cash, 10000);
    assert.equal(result.account.version, 3);
    assert.ok(db.calls.some(call => typeof call.sql === "string" && call.sql.includes("UPDATE market_user_accounts SET cash=") && call.sql.includes("AND cash=0")));
  });
});

test("legacy accounts with any existing market assets or history do not receive a second starting grant", async () => {
  await withAuthFetch(async () => {
    const db = fakeDb({ account: {
      user_id: USER_ID, cash: 0, holdings_json: "{}", wallets_json: "{}", orders_json: "[]",
      history_json: '[{"side":"buy","sym":"KRTC","q":1}]', fx_history_json: "[]",
      version: 3, created_at: "2026-12-01T00:00:00.000Z", updated_at: "2026-12-03T00:00:00.000Z"
    }});
    const response = await handleKuroMarketRequest(request("/api/kuro-market/state"), { KURO_BACKEND_DB: db });
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.account.cash, 0);
    assert.equal(result.account.version, 3);
  });
});

test("market sell orders execute against resting buy orders and credit the seller", async () => {
  await withAuthFetch(async () => {
    const seller = {
      user_id: USER_ID, cash: 1000,
      holdings_json: JSON.stringify({ KRTC: { q: 2, a: 100 } }),
      wallets_json: "{}", orders_json: "[]", history_json: "[]", fx_history_json: "[]",
      version: 1, created_at: new Date().toISOString(), updated_at: new Date().toISOString()
    };
    const buyer = {
      user_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", cash: 5000,
      holdings_json: "{}", wallets_json: "{}",
      orders_json: JSON.stringify([{ id: "bid-market-sell", side: "buy", sym: "KRTC", q: 2, lp: 120.5, createdAtMs: 10 }]),
      history_json: "[]", fx_history_json: "[]", version: 1,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString()
    };
    const db = fakeDb({ account: seller, accounts: [buyer] });
    const response = await handleKuroMarketRequest(request("/api/kuro-market/trade", "POST", {
      action: "stock_trade", side: "sell", symbol: "KRTC", quantity: 2
    }), { KURO_BACKEND_DB: db });
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.ok, true);
    assert.equal(result.marketExecution.filledQuantity, 2);
    assert.equal(result.marketExecution.remainingQuantity, 0);
    assert.equal(result.marketExecution.averagePrice, 120.5);
    const updates = db.calls.filter(call => typeof call.sql === "string" &&
      call.sql.includes("SET cash=?,holdings_json=?,wallets_json="));
    assert.equal(updates.length, 2, "seller and buyer balances are both persisted");
    const sellerWrite = updates[0];
    const buyerWrite = updates[1];
    assert.ok(Math.abs(sellerWrite.values[0] - 1240.759) < 0.000001);
    assert.deepEqual(JSON.parse(sellerWrite.values[1]), {});
    const sellerHistory = JSON.parse(sellerWrite.values[4]);
    assert.equal(sellerHistory[0].side, "sell");
    assert.equal(sellerHistory[0].q, 2);
    assert.equal(sellerHistory[0].tradeType, "matched");
    assert.ok(Math.abs(buyerWrite.values[0] - 4758.759) < 0.000001);
    assert.equal(JSON.parse(buyerWrite.values[1]).KRTC.q, 2);
    assert.equal(JSON.parse(buyerWrite.values[3]).length, 0);
  });
});

test("market trade retries a transient transaction guard conflict before saving a limit sell", async () => {
  await withAuthFetch(async () => {
    const seller = {
      user_id: USER_ID, cash: 1000,
      holdings_json: JSON.stringify({ KRTC: { q: 5, a: 100 } }),
      wallets_json: "{}", orders_json: "[]", history_json: "[]", fx_history_json: "[]",
      version: 1, created_at: new Date().toISOString(), updated_at: new Date().toISOString()
    };
    const db = fakeDb({
      account: seller, accounts: [seller],
      state: { ...STATE, orderPolicyVersion: 1, legacyOrderCleanupVersion: 1 },
      marketTradeWriteConflictOnce: true
    });
    const response = await handleKuroMarketRequest(request("/api/kuro-market/trade", "POST", {
      action: "place_limit_order", side: "sell", symbol: "KRTC", quantity: 2, limitPrice: 125
    }), { KURO_BACKEND_DB: db });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    assert.equal(result.ok, true);
    assert.equal(result.account.ord.length, 1);
    assert.equal(result.account.ord[0].side, "sell");
    assert.equal(result.account.ord[0].q, 2);
    assert.equal(db.calls.filter(call => call.method === "batch").length, 3,
      "the guarded save fails once and the request succeeds on its single retry");
  });
});

test("market trade request IDs replay the saved result without placing a duplicate order", async () => {
  await withAuthFetch(async () => {
    const seller = {
      user_id: USER_ID, cash: 1000,
      holdings_json: JSON.stringify({ KRTC: { q: 5, a: 100 } }),
      wallets_json: "{}", orders_json: "[]", history_json: "[]", fx_history_json: "[]",
      version: 1, created_at: new Date().toISOString(), updated_at: new Date().toISOString()
    };
    const db = fakeDb({
      account: seller, accounts: [seller],
      state: { ...STATE, orderPolicyVersion: 1, legacyOrderCleanupVersion: 1 }
    });
    const payload = {
      action: "place_limit_order", side: "sell", symbol: "KRTC",
      quantity: 2, limitPrice: 125, requestId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
    };
    const first = await handleKuroMarketRequest(request("/api/kuro-market/trade", "POST", payload), { KURO_BACKEND_DB: db });
    const firstResult = await first.json();
    assert.equal(first.status, 200, JSON.stringify(firstResult));
    assert.equal(firstResult.account.ord.length, 1);
    const countAccountWrites = () => db.calls.filter(call =>
      call.method === "run" && typeof call.sql === "string" &&
      call.sql.includes("UPDATE market_user_accounts SET cash=") &&
      call.sql.includes("orders_json=")).length;
    const writesAfterFirst = countAccountWrites();

    const second = await handleKuroMarketRequest(request("/api/kuro-market/trade", "POST", payload), { KURO_BACKEND_DB: db });
    const secondResult = await second.json();
    assert.equal(second.status, 200, JSON.stringify(secondResult));
    assert.equal(secondResult.idempotentReplay, true);
    assert.equal(secondResult.requestId, payload.requestId);
    assert.equal(secondResult.account.ord.length, 1);
    const writesAfterSecond = countAccountWrites();
    assert.equal(writesAfterSecond, writesAfterFirst, "a replay must not write the account a second time");
    assert.equal(db.calls.filter(call => call.method === "run" && /INSERT INTO market_trade_requests/.test(call.sql)).length, 1);
  });
});

test("a post-save order matcher failure does not report an already-saved sell order as failed", async () => {
  await withAuthFetch(async () => {
    const seller = {
      user_id: USER_ID, cash: 1000,
      holdings_json: JSON.stringify({ KRTC: { q: 5, a: 100 } }),
      wallets_json: "{}", orders_json: "[]", history_json: "[]", fx_history_json: "[]",
      version: 1, created_at: new Date().toISOString(), updated_at: new Date().toISOString()
    };
    const buyer = {
      user_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", cash: 5000,
      holdings_json: "{}", wallets_json: "{}",
      orders_json: JSON.stringify([{ id: "bid-deferred", side: "buy", sym: "KRTC", q: 2, lp: 121, createdAtMs: 10 }]),
      history_json: "[]", fx_history_json: "[]", version: 1,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString()
    };
    const db = fakeDb({
      account: seller, accounts: [seller, buyer],
      state: { ...STATE, orderPolicyVersion: 1 },
      pendingMatcherFailureOnce: true
    });
    const response = await handleKuroMarketRequest(request("/api/kuro-market/trade", "POST", {
      action: "place_limit_order", side: "sell", symbol: "KRTC", quantity: 2, limitPrice: 120
    }), { KURO_BACKEND_DB: db });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    assert.equal(result.ok, true);
    assert.equal(result.account.ord.length, 1);
    assert.equal(result.account.ord[0].side, "sell");
    assert.equal(result.account.ord[0].q, 2);
    assert.equal(JSON.parse(seller.holdings_json).KRTC.q, 5,
      "the deferred matcher must not consume shares after its transaction failed");
  });
});

test("limit sell orders match existing buy limits and persist the seller's remaining holding", async () => {
  await withAuthFetch(async () => {
    const seller = {
      user_id: USER_ID, cash: 1000,
      holdings_json: JSON.stringify({ KRTC: { q: 5, a: 100 } }),
      wallets_json: "{}", orders_json: "[]", history_json: "[]", fx_history_json: "[]",
      version: 1, created_at: new Date().toISOString(), updated_at: new Date().toISOString()
    };
    const buyer = {
      user_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", cash: 5000,
      holdings_json: "{}", wallets_json: "{}",
      orders_json: JSON.stringify([{ id: "bid-limit-sell", side: "buy", sym: "KRTC", q: 2, lp: 121, createdAtMs: 10 }]),
      history_json: "[]", fx_history_json: "[]", version: 1,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString()
    };
    const db = fakeDb({ account: seller, accounts: [buyer, seller] });
    const response = await handleKuroMarketRequest(request("/api/kuro-market/trade", "POST", {
      action: "place_limit_order", side: "sell", symbol: "KRTC", quantity: 2, limitPrice: 120
    }), { KURO_BACKEND_DB: db });
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.ok, true);
    assert.equal(result.account.hold.KRTC.q, 3);
    assert.equal(result.account.ord.length, 0);
    assert.equal(result.account.hist[0].side, "sell");
    assert.equal(result.account.hist[0].q, 2);
    assert.equal(result.state.cos[0].p, 121);
    assert.equal(result.state.cos[0].vol, STATE.cos[0].vol + 2);
  });
});

test("a user can place a crossing buy order against their own sell order without self execution", async () => {
  await withAuthFetch(async () => {
    const owner = {
      user_id: USER_ID, cash: 1000,
      holdings_json: JSON.stringify({ KRTC: { q: 5, a: 100 } }), wallets_json: "{}",
      orders_json: JSON.stringify([{ id: "own-ask", side: "sell", sym: "KRTC", q: 2, lp: 120, createdAtMs: 10 }]),
      history_json: "[]", fx_history_json: "[]", version: 1,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString()
    };
    const db = fakeDb({ account: owner, accounts: [owner] });
    const response = await handleKuroMarketRequest(request("/api/kuro-market/trade", "POST", {
      action: "place_limit_order", side: "buy", symbol: "KRTC", quantity: 2, limitPrice: 125
    }), { KURO_BACKEND_DB: db });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    assert.equal(result.ok, true);
    assert.deepEqual(result.account.ord.map(order => [order.id, order.side, order.q]), [
      ["own-ask", "sell", 2],
      [result.account.ord.find(order => order.side === "buy")?.id, "buy", 2]
    ]);
    assert.equal(result.account.hold.KRTC.q, 5, "the user's own ask must not transfer shares");
    assert.equal(result.account.cash, 1000, "the user's own bid must not spend cash");
    assert.equal(result.account.hist.length, 0, "self-crossing orders must not create trade history");
    assert.equal(result.state.cos[0].vol, STATE.cos[0].vol, "self-crossing orders must not add volume");
  });
});

test("editing a limit order may cross the same user's opposite order without self execution", async () => {
  await withAuthFetch(async () => {
    const owner = {
      user_id: USER_ID, cash: 1000,
      holdings_json: JSON.stringify({ KRTC: { q: 5, a: 100 } }), wallets_json: "{}",
      orders_json: JSON.stringify([
        { id: "own-ask-edit", side: "sell", sym: "KRTC", q: 2, lp: 120, createdAtMs: 10 },
        { id: "own-bid-edit", side: "buy", sym: "KRTC", q: 1, lp: 110, createdAtMs: 20 }
      ]),
      history_json: "[]", fx_history_json: "[]", version: 1,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString()
    };
    const db = fakeDb({ account: owner, accounts: [owner] });
    const response = await handleKuroMarketRequest(request("/api/kuro-market/trade", "POST", {
      action: "edit_order", orderId: "own-bid-edit", quantity: 1, limitPrice: 125
    }), { KURO_BACKEND_DB: db });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    assert.equal(result.ok, true);
    assert.equal(result.account.ord.length, 2);
    assert.equal(result.account.ord.find(order => order.id === "own-bid-edit").lp, 125);
    assert.equal(result.account.ord.find(order => order.id === "own-ask-edit").q, 2);
    assert.equal(result.account.hold.KRTC.q, 5);
    assert.equal(result.account.cash, 1000);
    assert.equal(result.account.hist.length, 0);
    assert.equal(result.state.cos[0].vol, STATE.cos[0].vol);
  });
});

test("market buys transfer already-issued shares from a seller without creating new shares", async () => {
  await withAuthFetch(async () => {
    const limitedState = {
      ...STATE,
      cos: [{ ...STATE.cos[0], sh: 100 }]
    };
    const seller = {
      user_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", cash: 0,
      holdings_json: JSON.stringify({ KRTC: { q: 99, a: 120 } }), wallets_json: "{}",
      orders_json: JSON.stringify([{ id: "ask-99", side: "sell", sym: "KRTC", q: 99, lp: 120.5, createdAtMs: 10 }]),
      history_json: "[]", fx_history_json: "[]", version: 1,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString()
    };
    const db = fakeDb({ state: limitedState, accounts: [seller] });
    const response = await handleKuroMarketRequest(request("/api/kuro-market/trade", "POST", {
      action: "stock_trade", side: "buy", symbol: "KRTC", quantity: 2
    }), { KURO_BACKEND_DB: db });
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.marketExecution.filledQuantity, 2);
    assert.equal(result.state.cos[0].sh, 100);
    const sellerUpdate = db.calls.find(call => typeof call.sql === "string" &&
      call.sql.includes("SET cash=?,holdings_json=?,wallets_json=") && call.values[1].includes('"q":97'));
    assert.ok(sellerUpdate);
    const updates = db.calls.filter(call => typeof call.sql === "string" &&
      call.sql.includes("SET cash=?,holdings_json=?,wallets_json="));
    assert.equal(updates.length, 2);
    assert.ok(Math.abs(updates[0].values[0] - 9758.759) < 0.000001);
    assert.match(updates[0].values[1], /KRTC/);
    assert.ok(Math.abs(updates[1].values[0] - 240.759) < 0.000001);
  });
});

test("market buys settle against resting sell orders and write both accounts and execution volume", async () => {
  await withAuthFetch(async () => {
    const seller = {
      user_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", cash: 1000,
      holdings_json: JSON.stringify({ KRTC: { q: 1, a: 110 } }), wallets_json: "{}",
      orders_json: JSON.stringify([{ id: "ask-1", side: "sell", sym: "KRTC", q: 1, lp: 120.5, createdAtMs: 10 }]),
      history_json: "[]", fx_history_json: "[]", version: 1,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString()
    };
    const db = fakeDb({
      account: { user_id: USER_ID, cash: 10000, holdings_json: "{}", wallets_json: "{}", orders_json: "[]", history_json: "[]", fx_history_json: "[]", version: 1, created_at: new Date().toISOString(), updated_at: new Date().toISOString() },
      accounts: [seller]
    });
    const response = await handleKuroMarketRequest(request("/api/kuro-market/trade", "POST", {
      action: "stock_trade", side: "buy", symbol: "KRTC", quantity: 1
    }), { KURO_BACKEND_DB: db });
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.ok, true);
    assert.equal(result.marketExecution.filledQuantity, 1);
    assert.equal(result.marketExecution.averagePrice, 120.5);
    const updates = db.calls.filter(call => typeof call.sql === "string" &&
      call.sql.includes("SET cash=?,holdings_json=?,wallets_json="));
    assert.equal(updates.length, 2, "buyer and seller are both persisted");
    assert.ok(Math.abs(updates[0].values[0] - 9879.3795) < 0.000001);
    assert.ok(Math.abs(updates[1].values[0] - 1120.3795) < 0.000001);
    assert.match(updates[0].values[1], /KRTC/);
    assert.equal(result.state.cos[0].p, 120.5);
    assert.equal(result.state.cos[0].vol, STATE.cos[0].vol + 1);
    const archivedSecondBars = result.state.priceBars.KRTC["1000"];
    assert.ok(Array.isArray(archivedSecondBars) && archivedSecondBars.length > 0);
    assert.equal(archivedSecondBars.at(-1)[4], 120.5, "the last executed price is archived as the candle close");
    assert.equal(archivedSecondBars.at(-1)[5], 1, "the OHLCV archive retains executed share volume");
    assert.equal(result.account.hist[0].p, 120.5);
  });
});

test("the first purchase of newly issued shares credits the company once", async () => {
  await withAuthFetch(async () => {
    const issuedState = {
      ...STATE,
      corp: { KRTC: { cash: 500, primaryAvailableShares: 10, secondaryAvailableShares: 0, auth: 1000, treasury: 0, log: [] } }
    };
    const db = fakeDb({
      state: issuedState,
      account: {
        user_id: USER_ID, cash: 10000, holdings_json: "{}", wallets_json: "{}",
        orders_json: "[]", history_json: "[]", fx_history_json: "[]", version: 1,
        created_at: new Date().toISOString(), updated_at: new Date().toISOString()
      }
    });
    const response = await handleKuroMarketRequest(request("/api/kuro-market/trade", "POST", {
      action: "primary_stock_trade", symbol: "KRTC", issueLotId: "legacy-KRTC", quantity: 2
    }), { KURO_BACKEND_DB: db });
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.ok, true);
    const sharedUpdate = db.calls.filter(call => typeof call.sql === "string" && call.sql.includes("UPDATE market_shared_state SET state_json=?")).at(-1);
    assert.ok(sharedUpdate);
    const saved = JSON.parse(sharedUpdate.values[0]);
    assert.equal(saved.corp.KRTC.cash, 741);
    assert.equal(saved.corp.KRTC.primaryAvailableShares, 8);
    assert.equal(saved.corp.KRTC.secondaryAvailableShares, 0);
    assert.ok(Math.abs(result.account.cash - 9758.759) < 0.000001);
    const companyCashUpdate = db.calls.find(call =>
      typeof call.sql === "string" && call.sql.includes("UPDATE market_ai_companies SET cash=cash+?")
    );
    assert.ok(companyCashUpdate);
    assert.equal(companyCashUpdate.values[0], 241);
    assert.equal(companyCashUpdate.values[2], "KRTC");
  });
});

test("primary stock purchases cannot use stock or FX holdings as cash", async () => {
  await withAuthFetch(async () => {
    const issuedState = {
      ...STATE,
      cos: [{ ...STATE.cos[0], sh: 2000000 }],
      corp: {
        KRTC: {
          cash: 500, treasury: 0, auth: 1000000,
          primaryAvailableShares: 10, secondaryAvailableShares: 0,
          primaryIssuePrice: 120.5, log: []
        }
      }
    };
    const account = {
      user_id: USER_ID, cash: 100,
      holdings_json: JSON.stringify({ KRTC: { q: 1000000, a: 100 } }),
      wallets_json: JSON.stringify({ USD: { q: 1000000, c: 1000000 } }),
      orders_json: "[]", history_json: "[]", fx_history_json: "[]", version: 1,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString()
    };
    const db = fakeDb({ state: issuedState, account, accounts: [account] });
    const response = await handleKuroMarketRequest(request("/api/kuro-market/trade", "POST", {
      action: "primary_stock_trade", symbol: "KRTC", issueLotId: "legacy-KRTC", quantity: 1
    }), { KURO_BACKEND_DB: db });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /利用可能な現金が不足/);
    assert.equal(account.cash, 100);
  });
});

test("primary stock purchases cannot spend cash reserved by existing buy orders", async () => {
  await withAuthFetch(async () => {
    const issuedState = {
      ...STATE,
      corp: {
        KRTC: {
          cash: 500, treasury: 0, auth: 1000,
          primaryAvailableShares: 10, secondaryAvailableShares: 0,
          primaryIssuePrice: 120.5, log: []
        }
      }
    };
    const account = {
      user_id: USER_ID, cash: 500, holdings_json: "{}", wallets_json: "{}",
      orders_json: JSON.stringify([{ id: "reserved-bid", side: "buy", sym: "KRTC", q: 1, lp: 400, createdAtMs: 1 }]),
      history_json: "[]", fx_history_json: "[]", version: 1,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString()
    };
    const db = fakeDb({ state: issuedState, account, accounts: [account] });
    const response = await handleKuroMarketRequest(request("/api/kuro-market/trade", "POST", {
      action: "primary_stock_trade", symbol: "KRTC", issueLotId: "legacy-KRTC", quantity: 1
    }), { KURO_BACKEND_DB: db });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /利用可能な現金が不足/);
  });
});

test("immediate market buys fill corporate treasury-sale orders without personal seller holdings", async () => {
  await withAuthFetch(async () => {
    const now = new Date().toISOString();
    const buyer = {
      user_id: USER_ID, cash: 1000, holdings_json: "{}", wallets_json: "{}",
      orders_json: "[]", history_json: "[]", fx_history_json: "[]",
      version: 1, created_at: now, updated_at: now
    };
    const companySeller = {
      user_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", cash: 500,
      holdings_json: "{}", wallets_json: "{}",
      orders_json: JSON.stringify([{
        id: "treasury-ask", side: "sell", sym: "KRTC", q: 5, lp: 120.5,
        createdAtMs: 10, treasurySale: true
      }]),
      history_json: "[]", fx_history_json: "[]",
      version: 1, created_at: now, updated_at: now
    };
    const state = structuredClone(STATE);
    state.corp = { KRTC: { cash: 1000, treasury: 5, auth: 2000000, log: [] } };
    const db = fakeDb({ account: buyer, accounts: [companySeller], state });
    const response = await handleKuroMarketRequest(request("/api/kuro-market/trade", "POST", {
      action: "stock_trade", side: "buy", symbol: "KRTC", quantity: 3
    }), { KURO_BACKEND_DB: db });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    assert.equal(result.marketExecution.filledQuantity, 3);
    assert.equal(result.marketExecution.remainingQuantity, 0);
    assert.equal(result.marketExecution.averagePrice, 120.5);
    assert.equal(result.account.hold.KRTC.q, 3);
    assert.ok(Math.abs(result.account.cash - 638.1385) < 1e-8);

    const saved = db.calls.filter(call =>
      typeof call.sql === "string" && call.sql.includes("UPDATE market_shared_state SET state_json=?")
    ).at(-1);
    assert.ok(saved, "the corporate treasury and cash changes are persisted");
    const persistedState = JSON.parse(saved.values[0]);
    assert.equal(persistedState.corp.KRTC.treasury, 2);
    assert.equal(persistedState.corp.KRTC.cash, 1361.14);
    assert.equal(persistedState.cos[0].vol, STATE.cos[0].vol + 3);

    const remainingOrder = JSON.parse(companySeller.orders_json);
    assert.equal(remainingOrder.length, 1);
    assert.equal(remainingOrder[0].q, 2);
    assert.equal(companySeller.cash, 500, "the company administrator's personal cash is unchanged");
    assert.equal(companySeller.holdings_json, "{}", "the company administrator needs no personal shares");
    assert.equal(result.account.hist[0].tradeType, "matched");
  });
});

test("market sells transfer held shares to resting buyers without paying the company", async () => {
  await withAuthFetch(async () => {
    const issuedState = {
      ...STATE,
      corp: { KRTC: { cash: 500, primaryAvailableShares: 5, secondaryAvailableShares: 0, auth: 1000, treasury: 0, log: [] } }
    };
    const buyer = {
      user_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", cash: 10000,
      holdings_json: "{}", wallets_json: "{}",
      orders_json: JSON.stringify([{ id: "bid-1", side: "buy", sym: "KRTC", q: 2, lp: 120.5, createdAtMs: 10 }]),
      history_json: "[]", fx_history_json: "[]", version: 1,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString()
    };
    const db = fakeDb({
      state: issuedState,
      account: {
        user_id: USER_ID, cash: 10000,
        holdings_json: JSON.stringify({ KRTC: { q: 2, a: 110 } }),
        wallets_json: "{}", orders_json: "[]", history_json: "[]", fx_history_json: "[]", version: 1,
        created_at: new Date().toISOString(), updated_at: new Date().toISOString()
      },
      accounts: [buyer]
    });
    const response = await handleKuroMarketRequest(request("/api/kuro-market/trade", "POST", {
      action: "stock_trade", side: "sell", symbol: "KRTC", quantity: 2
    }), { KURO_BACKEND_DB: db });
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.marketExecution.filledQuantity, 2);
    const saved = db.calls.find(call => typeof call.sql === "string" &&
      call.sql.includes("UPDATE market_shared_state SET state_json=?"));
    assert.equal(JSON.parse(saved.values[0]).corp.KRTC.cash, 500);
    const accountUpdates = db.calls.filter(call => typeof call.sql === "string" &&
      call.sql.includes("SET cash=?,holdings_json=?,wallets_json="));
    assert.equal(accountUpdates.length, 2);
    assert.ok(Math.abs(accountUpdates[0].values[0] - 10240.759) < 0.000001);
    assert.equal(JSON.parse(accountUpdates[0].values[1]).KRTC, undefined);
    assert.ok(Math.abs(accountUpdates[1].values[0] - 9758.759) < 0.000001);
    assert.match(accountUpdates[1].values[1], /KRTC/);
  });
});

test("crossed limit orders execute at the older maker price and update both accounts and volume", async () => {
  await withAuthFetch(async () => {
    const buyer = {
      user_id: USER_ID, cash: 10000, holdings_json: "{}", wallets_json: "{}",
      orders_json: JSON.stringify([{ id: "bid-1", side: "buy", sym: "KRTC", q: 1, lp: 150, createdAtMs: 10 }]),
      history_json: "[]", fx_history_json: "[]", version: 4,
      created_at: "2026-12-01T00:00:00.000Z", updated_at: "2026-12-02T00:00:00.000Z"
    };
    const seller = {
      user_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", cash: 10000,
      holdings_json: JSON.stringify({ KRTC: { q: 1, a: 110 } }), wallets_json: "{}",
      orders_json: JSON.stringify([{ id: "ask-1", side: "sell", sym: "KRTC", q: 1, lp: 149, createdAtMs: 20 }]),
      history_json: "[]", fx_history_json: "[]", version: 2,
      created_at: "2026-12-01T00:00:00.000Z", updated_at: "2026-12-02T00:00:00.000Z"
    };
    const db = fakeDb({ accounts: [buyer, seller] });
    const response = await handleKuroMarketRequest(
      request("/api/kuro-market/state", "GET", null, false),
      { KURO_BACKEND_DB: db }
    );
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.state.cos[0].p, 150, "the older buy order is the maker and sets the execution price");
    assert.equal(result.state.cos[0].vol, STATE.cos[0].vol + 1);
    const accountUpdates = db.calls.filter(call =>
      typeof call.sql === "string" && call.sql.includes("SET cash=?,holdings_json=?,wallets_json=")
    );
    assert.equal(accountUpdates.length, 2, "both counterparties are written");
    assert.ok(accountUpdates.some(call => Math.abs(Number(call.values[0]) - 9849.85) < 0.000001));
    assert.ok(accountUpdates.some(call => Math.abs(Number(call.values[0]) - 10149.85) < 0.000001));
    assert.ok(accountUpdates.every(call => call.values[3] === "[]"));
    assert.ok(db.calls.some(call => call.method === "batch"));
  });
});

test("symbol-scoped matching handles multiple same-user orders without touching other symbols", async () => {
  const now = new Date().toISOString();
  const state = {
    ...STATE,
    cos: [
      ...STATE.cos,
      { s: "KALT", n: "KURO ALT", sec: "テスト", p: 100, o: 100, sh: 1000000, op: 100, h: 100, l: 100, vol: 0 }
    ]
  };
  const buyer = {
    user_id: USER_ID, cash: 10000, holdings_json: "{}", wallets_json: "{}",
    orders_json: JSON.stringify([
      { id: "krtc-bid-1", side: "buy", sym: "KRTC", q: 1, lp: 155, createdAtMs: 10 },
      { id: "krtc-bid-2", side: "buy", sym: "KRTC", q: 1, lp: 150, createdAtMs: 20 },
      { id: "kalt-bid", side: "buy", sym: "KALT", q: 1, lp: 155, createdAtMs: 30 }
    ]),
    history_json: "[]", fx_history_json: "[]", version: 1,
    created_at: now, updated_at: now
  };
  const sellerOne = {
    user_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", cash: 0,
    holdings_json: JSON.stringify({ KRTC: { q: 1, a: 100 }, KALT: { q: 1, a: 100 } }),
    wallets_json: "{}",
    orders_json: JSON.stringify([
      { id: "krtc-ask-1", side: "sell", sym: "KRTC", q: 1, lp: 148, createdAtMs: 11 },
      { id: "kalt-ask", side: "sell", sym: "KALT", q: 1, lp: 149, createdAtMs: 31 }
    ]),
    history_json: "[]", fx_history_json: "[]", version: 1,
    created_at: now, updated_at: now
  };
  const sellerTwo = {
    user_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", cash: 0,
    holdings_json: JSON.stringify({ KRTC: { q: 1, a: 100 } }), wallets_json: "{}",
    orders_json: JSON.stringify([
      { id: "krtc-ask-2", side: "sell", sym: "KRTC", q: 1, lp: 149, createdAtMs: 21 }
    ]),
    history_json: "[]", fx_history_json: "[]", version: 1,
    created_at: now, updated_at: now
  };
  const db = fakeDb({
    account: {
      user_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", cash: 0,
      holdings_json: "{}", wallets_json: "{}", orders_json: "[]",
      history_json: "[]", fx_history_json: "[]", version: 1,
      created_at: now, updated_at: now
    },
    accounts: [buyer, sellerOne, sellerTwo],
    state
  });
  const shared = await db.prepare("SELECT state_json,version FROM market_shared_state WHERE id=1").first();
  await marketExecutePendingOrders(db, shared, "KRTC");

  assert.equal(JSON.parse(buyer.orders_json).filter(order => order.sym === "KRTC").length, 0,
    "both same-symbol bids from one buyer should be matched");
  assert.equal(JSON.parse(sellerOne.orders_json).find(order => order.sym === "KRTC"), undefined);
  assert.equal(JSON.parse(sellerTwo.orders_json).find(order => order.sym === "KRTC"), undefined);
  assert.equal(JSON.parse(buyer.orders_json).some(order => order.sym === "KALT"), true,
    "orders for other symbols must remain untouched by a symbol-scoped match");
  assert.equal(JSON.parse(sellerOne.orders_json).some(order => order.sym === "KALT"), true);
  assert.equal(JSON.parse(buyer.history_json).filter(item => item.sym === "KRTC").length, 2);
  assert.equal(JSON.parse(buyer.history_json).some(item => item.sym === "KALT"), false);
});

test("pending order matching includes crossing orders after the first 200 open-order accounts", async () => {
  const now = new Date().toISOString();
  const earlierNonCrossingBids = Array.from({ length: 200 }, (_, index) => ({
    user_id: `legacy-${index}`, cash: 5000, holdings_json: "{}", wallets_json: "{}",
    orders_json: JSON.stringify([{
      id: `legacy-bid-${index}`, side: "buy", sym: "KRTC",
      q: 1, lp: 50, createdAtMs: index + 1
    }]),
    history_json: "[]", fx_history_json: "[]", version: 1,
    created_at: now, updated_at: now
  }));
  const buyer = {
    user_id: USER_ID, cash: 10000, holdings_json: "{}", wallets_json: "{}",
    orders_json: JSON.stringify([{
      id: "late-crossing-bid", side: "buy", sym: "KRTC",
      q: 1, lp: 150, createdAtMs: 500
    }]),
    history_json: "[]", fx_history_json: "[]", version: 1,
    created_at: now, updated_at: now
  };
  const seller = {
    user_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", cash: 0,
    holdings_json: JSON.stringify({ KRTC: { q: 1, a: 100 } }), wallets_json: "{}",
    orders_json: JSON.stringify([{
      id: "late-crossing-ask", side: "sell", sym: "KRTC",
      q: 1, lp: 149, createdAtMs: 600
    }]),
    history_json: "[]", fx_history_json: "[]", version: 1,
    created_at: now, updated_at: now
  };
  const db = fakeDb({
    // Keep fakeDb's implicit account row separate so the buyer remains in the queried account list.
    account: {
      user_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", cash: 0,
      holdings_json: "{}", wallets_json: "{}", orders_json: "[]",
      history_json: "[]", fx_history_json: "[]", version: 1,
      created_at: now, updated_at: now
    },
    accounts: [...earlierNonCrossingBids, buyer, seller]
  });
  const response = await handleKuroMarketRequest(
    request("/api/kuro-market/state", "GET", null, false),
    { KURO_BACKEND_DB: db }
  );
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.state.cos[0].p, 150);
  assert.equal(result.state.cos[0].vol, STATE.cos[0].vol + 1);
  assert.deepEqual(JSON.parse(buyer.orders_json), []);
  assert.deepEqual(JSON.parse(seller.orders_json), []);
  assert.equal(JSON.parse(buyer.holdings_json).KRTC.q, 1);
  assert.equal(JSON.parse(seller.holdings_json).KRTC, undefined);
  assert.ok(db.calls.some(call => call.method === "batch"));
});

test("matched sell orders retain the remaining quantity still backed by the seller's holdings", async () => {
  const state = { ...STATE, orderPolicyVersion: 1 };
  const now = new Date().toISOString();
  const buyer = {
    user_id: USER_ID, cash: 10000, holdings_json: "{}", wallets_json: "{}",
    orders_json: JSON.stringify([{
      id: "backed-remainder-bid", side: "buy", sym: "KRTC",
      q: 1, lp: 150, createdAtMs: 10
    }]),
    history_json: "[]", fx_history_json: "[]", version: 1,
    created_at: now, updated_at: now
  };
  const seller = {
    user_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", cash: 0,
    holdings_json: JSON.stringify({ KRTC: { q: 3, a: 100 } }), wallets_json: "{}",
    orders_json: JSON.stringify([{
      id: "oversized-legacy-ask", side: "sell", sym: "KRTC",
      q: 5, lp: 149, createdAtMs: 20
    }]),
    history_json: "[]", fx_history_json: "[]", version: 1,
    created_at: now, updated_at: now
  };
  const db = fakeDb({ state, accounts: [buyer, seller] });
  const response = await handleKuroMarketRequest(
    request("/api/kuro-market/state", "GET", null, false),
    { KURO_BACKEND_DB: db }
  );
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(JSON.parse(seller.holdings_json).KRTC.q, 2);
  assert.equal(JSON.parse(seller.orders_json)[0].q, 2);
  assert.deepEqual(result.orderBook.KRTC.asks, [
    { price: 149, quantity: 2, orderCount: 1 }
  ]);
});

test("one-sided limit orders remain open until a counterparty submits a crossing order", async () => {
  await withAuthFetch(async () => {
    const pendingAccount = {
      user_id: USER_ID, cash: 10000, holdings_json: "{}", wallets_json: "{}",
      orders_json: JSON.stringify([{ id: "bid-only", side: "buy", sym: "KRTC", q: 1, lp: 121 }]),
      history_json: "[]", fx_history_json: "[]", version: 4,
      created_at: "2026-12-01T00:00:00.000Z", updated_at: "2026-12-02T00:00:00.000Z"
    };
    const db = fakeDb({ accounts: [pendingAccount] });
    const response = await handleKuroMarketRequest(
      request("/api/kuro-market/state", "GET", null, false),
      { KURO_BACKEND_DB: db }
    );
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.state.cos[0].p, STATE.cos[0].p);
    assert.equal(result.state.cos[0].vol, STATE.cos[0].vol);
    assert.equal(db.calls.some(call => typeof call.sql === "string" &&
      call.sql.includes("SET cash=?,holdings_json=?,wallets_json=")), false);
  });
});

test("market trading rejects unauthenticated callers", async () => {
  const db = fakeDb();
  const response = await handleKuroMarketRequest(request("/api/kuro-market/trade", "POST", {
    action: "stock_trade", side: "buy", symbol: "KRTC", quantity: 1
  }, false), { KURO_BACKEND_DB: db });
  assert.equal(response.status, 401);
});

test("market admin can publish the first quote for an unpriced company", async () => {
  await withAuthFetch(async () => {
    const unpricedState = {
      ...STATE,
      cos: [{
        ...STATE.cos[0], p: null, o: null, op: null, h: null, l: null, sh: 0, vol: 0
      }],
      priceHistory: {}
    };
    const db = fakeDb({ state: unpricedState });
    const response = await handleKuroMarketRequest(request("/api/kuro-market/admin", "POST", {
      action: "save",
      state: {
        ...unpricedState,
        cos: [{
          ...unpricedState.cos[0], p: 120.5, o: 120.5, op: 120.5,
          h: 120.5, l: 120.5, sh: 1000000, vol: 0
        }]
      },
      configVersion: 1,
      priceChanges: [{ symbol: "KRTC", p: 120.5, o: 120.5 }]
    }), { KURO_BACKEND_DB: db, KURO_ADMIN_DB: db });
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.ok, true);
    assert.equal(result.state.cos[0].p, 120.5);
    assert.equal(result.state.cos[0].o, 120.5);
    assert.equal(result.state.cos[0].sh, 1000000);
  });
});

test("market admin can save a newly listed company with zero initial shares", async () => {
  await withAuthFetch(async () => {
    const db = fakeDb();
    const zeroShareCompany = {
      s: "KZERO", n: "ZERO SHARE", sec: "その他",
      p: 10, o: 10, op: 10, h: 10, l: 10, sh: 0, vol: 0
    };
    const response = await handleKuroMarketRequest(request("/api/kuro-market/admin", "POST", {
      action: "save",
      state: { ...STATE, cos: [...STATE.cos, zeroShareCompany] },
      configVersion: 1
    }), { KURO_BACKEND_DB: db, KURO_ADMIN_DB: db });
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.ok, true);
    assert.equal(result.state.cos.find(company => company.s === "KZERO")?.sh, 0);
  });
});

test("market admin endpoints reject support/moderator roles from Supabase admin_users", async () => {
  for (const role of ["support", "moderator"]) {
    await withAuthFetch(async () => {
      const db = fakeDb();
      const response = await handleKuroMarketRequest(request("/api/kuro-market/admin"), {
        KURO_BACKEND_DB: db, KURO_ADMIN_DB: db
      });
      assert.equal(response.status, 403);
    }, { adminRole: role });
  }
});

test("market trades reject invalid symbols and insufficient balances without D1 writes", async () => {
  await withAuthFetch(async () => {
    const db = fakeDb();
    const invalid = await handleKuroMarketRequest(request("/api/kuro-market/trade", "POST", {
      action: "stock_trade", side: "buy", symbol: "NOPE", quantity: 1
    }), { KURO_BACKEND_DB: db });
    assert.equal(invalid.status, 400);
    assert.equal(db.calls.some(call => typeof call.sql === "string" && call.sql.includes("UPDATE market_user_accounts SET cash=?,holdings_json=?,wallets_json=")), false);
  });
});

test("market mutations reject foreign origins", async () => {
  await withAuthFetch(async () => {
    const db = fakeDb();
    const response = await handleKuroMarketRequest(request("/api/kuro-market/trade", "POST", {
      action: "stock_trade", side: "buy", symbol: "KRTC", quantity: 1
    }, true, "https://attacker.example"), { KURO_BACKEND_DB: db });
    assert.equal(response.status, 403);
  });
});

test("KCO FX trade is rejected while the shared market is halted", async () => {
  await withAuthFetch(async () => {
    const haltedState = { ...STATE, halt: true };
    const db = fakeDb({ state: haltedState });
    const response = await handleKuroMarketRequest(request("/api/kuro-market/trade", "POST", {
      action: "fx_trade", side: "buy", currency: "USD", quantity: 10
    }), { KURO_BACKEND_DB: db });
    assert.equal(response.status, 423);
    assert.equal(db.calls.some(call => typeof call.sql === "string" && call.sql.includes("UPDATE market_user_accounts SET cash=?,holdings_json=?,wallets_json=")), false);
  });
});

test("KCO FX buy and sell normalize legacy wallet strings and persist balances and history", async () => {
  await withAuthFetch(async () => {
    const now = new Date().toISOString();
    const account = {
      user_id: USER_ID, cash: 100, holdings_json: "{}",
      wallets_json: JSON.stringify({ USD: { q: "10", c: "10" } }),
      orders_json: "[]", history_json: "[]", fx_history_json: "[]",
      version: 1, created_at: now, updated_at: now
    };
    const db = fakeDb({ account });
    const buy = await handleKuroMarketRequest(request("/api/kuro-market/trade", "POST", {
      action: "fx_trade", side: "buy", currency: "USD", quantity: 5
    }), { KURO_BACKEND_DB: db });
    const bought = await buy.json();
    assert.equal(buy.status, 200, JSON.stringify(bought));
    const buyRate = 1 * (1 - 0.0004 / 2);
    const buyCost = 5 / buyRate;
    assert.ok(Math.abs(bought.account.cash - (100 - buyCost)) < 1e-8);
    assert.deepEqual(bought.account.wal.USD, { q: 15, c: 10 + buyCost });
    assert.equal(bought.account.fxh[0].side, "buy");

    const sell = await handleKuroMarketRequest(request("/api/kuro-market/trade", "POST", {
      action: "fx_trade", side: "sell", currency: "USD", quantity: 3
    }), { KURO_BACKEND_DB: db });
    const sold = await sell.json();
    assert.equal(sell.status, 200, JSON.stringify(sold));
    const sellRate = 1 * (1 + 0.0004 / 2);
    const proceeds = 3 / sellRate;
    const allocatedCost = (10 + buyCost) * (3 / 15);
    assert.ok(Math.abs(sold.account.cash - (100 - buyCost + proceeds)) < 1e-8);
    assert.ok(Math.abs(sold.account.wal.USD.q - 12) < 1e-8);
    assert.ok(Math.abs(sold.account.wal.USD.c - (10 + buyCost - allocatedCost)) < 1e-8);
    assert.ok(Math.abs(sold.account.fxh[0].pl - (proceeds - allocatedCost)) < 1e-8);
    assert.equal(sold.account.fxh[0].side, "sell");
    assert.equal(sold.account.fxh[1].side, "buy");
  });
});

test("FX purchases use only unreserved KCO cash, not other holdings", async () => {
  await withAuthFetch(async () => {
    const state = { ...STATE, fx: [{ k: "KCO/USD", v: 1, o: 1 }] };
    const account = {
      user_id: USER_ID, cash: 100,
      holdings_json: JSON.stringify({ KRTC: { q: 1000000, a: 100 } }),
      wallets_json: JSON.stringify({ USD: { q: 1000000, c: 1000000 } }),
      orders_json: JSON.stringify([{ id: "reserved-bid", side: "buy", sym: "KRTC", q: 1, lp: 80, createdAtMs: 1 }]),
      history_json: "[]", fx_history_json: "[]", version: 1,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString()
    };
    const db = fakeDb({ state, account, accounts: [account] });
    const response = await handleKuroMarketRequest(request("/api/kuro-market/trade", "POST", {
      action: "fx_trade", side: "buy", currency: "USD", quantity: 30
    }), { KURO_BACKEND_DB: db });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /利用可能な現金が不足/);
    assert.equal(account.cash, 100);
  });
});

test("company share split updates only the shared market when no account holds shares", async () => {
  await withAuthFetch(async () => {
    const db = fakeDb();
    const response = await handleKuroMarketRequest(request("/api/kuro-market/admin", "POST", {
      action: "split_company", symbol: "KRTC", multiplier: 2
    }), { KURO_BACKEND_DB: db, KURO_ADMIN_DB: db });
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.ok, true);
    const update = db.calls.find(call => /UPDATE market_shared_state/.test(call.sql));
    assert.ok(update);
    const saved = JSON.parse(update.values[0]);
    assert.equal(saved.cos[0].p, 60.25);
    assert.equal(saved.cos[0].sh, 2000000);
    assert.ok(db.calls.some(call => /INSERT INTO market_admin_audit/.test(call.sql)));
  });
});

test("company share split adjusts all user shares and outstanding limit orders", async () => {
  await withAuthFetch(async () => {
    const accounts = [{
      user_id: USER_ID,
      holdings_json: JSON.stringify({ KRTC: { q: 5, a: 100 } }),
      orders_json: JSON.stringify([{ id: "o1", side: "buy", sym: "KRTC", q: 2, lp: 90 }])
    }];
    const db = fakeDb({ accounts });
    const response = await handleKuroMarketRequest(request("/api/kuro-market/admin", "POST", {
      action: "split_company", symbol: "KRTC", multiplier: 2
    }), { KURO_BACKEND_DB: db, KURO_ADMIN_DB: db });
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.ok, true);
    const accountUpdate = db.calls.find(call => /UPDATE market_user_accounts/.test(call.sql) && /holdings_json/.test(call.sql));
    assert.ok(accountUpdate);
    assert.equal(accountUpdate.values.includes("$.KRTC.q"), true);
    assert.equal(accountUpdate.values.includes("$.KRTC.a"), true);
    assert.ok(db.calls.some(call => call.method === "batch"));
    assert.ok(db.calls.some(call => /INSERT INTO market_admin_audit/.test(call.sql)));
  });
});

test("changing KCO peg recalculates the shared FX pairs server-side", async () => {
  await withAuthFetch(async () => {
    const state = {
      ...STATE,
      fx: [{ k: "KCO/USD", v: 1, o: 1 }, { k: "KCO/JPY", v: 150, o: 145 }],
      peg: { c: "USD", n: 1 }
    };
    const db = fakeDb({ state });
    const response = await handleKuroMarketRequest(request("/api/kuro-market/admin", "POST", {
      action: "save",
      state: { ...state, peg: { c: "JPY", n: 1 } },
      configVersion: 1
    }), { KURO_BACKEND_DB: db, KURO_ADMIN_DB: db });
    assert.equal(response.status, 200);
    const update = db.calls.find(call => /UPDATE market_shared_state SET state_json/.test(call.sql));
    const saved = JSON.parse(update.values[0]);
    assert.ok(Math.abs(saved.fx.find(x => x.k === "KCO/JPY").v - 1) < 1e-9);
    assert.ok(Math.abs(saved.fx.find(x => x.k === "KCO/USD").v - 1 / 150) < 1e-9);
    assert.equal(saved.fxUpdatedAt, 0);
  });
});

test("admin market config saves use config_version independently from quote ticks", async () => {
  await withAuthFetch(async () => {
    const db = fakeDb();
    const sharedRow = await db.prepare("SELECT id,state_json,version,config_version,last_tick_ms,updated_at FROM market_shared_state").first();
    sharedRow.version = 72;
    sharedRow.config_version = 4;
    const response = await handleKuroMarketRequest(request("/api/kuro-market/admin", "POST", {
      action: "save",
      state: { ...STATE, notice: { text: "市場メンテナンスのお知らせ", lv: "info" } },
      configVersion: 4
    }), { KURO_BACKEND_DB: db, KURO_ADMIN_DB: db });
    assert.equal(response.status, 200);
    const update = db.calls.find(call => /UPDATE market_shared_state SET state_json/.test(call.sql));
    assert.match(update.sql, /config_version=\?/);
    assert.equal(update.values.at(-1), 4);
    assert.equal(update.values.at(-1), sharedRow.config_version);
  });
});


test("public market state reports current share inventory including human and BOT holdings", async () => {
  const state = {
    ...STATE,
    corp: {
      KRTC: {
        cash: 1000, treasury: 50, auth: 1000000,
        primaryAvailableShares: 2000, primaryIssuePrice: 120,
        info: {}, policy: { payout: 0 }, fin: [], ir: [], log: []
      }
    }
  };
  const accounts = [
    { holdings_json: JSON.stringify({ KRTC: { q: 1200, a: 100 } }) },
    { holdings_json: JSON.stringify({ KRTC: { q: 300, a: 110 } }) }
  ];
  const botAccounts = [
    { holdings_json: JSON.stringify({ KRTC: { q: 250, a: 105 } }) }
  ];
  const db = fakeDb({ state, accounts, botAccounts });
  const response = await handleKuroMarketRequest(
    request("/api/kuro-market/state", "GET", null, false),
    { KURO_BACKEND_DB: db }
  );
  const result = await response.json();
  assert.equal(response.status, 200);
  const inventory = result.shareInventory.KRTC;
  assert.equal(inventory.issuedShares, 1000000);
  assert.equal(inventory.participantHeldShares, 1750);
  assert.equal(inventory.heldShares, 1750, "legacy aggregate total remains available");
  assert.equal(Object.hasOwn(inventory, "userHeldShares"), false);
  assert.equal(Object.hasOwn(inventory, "botHeldShares"), false);
  assert.equal(inventory.treasuryShares, 50);
  assert.equal(inventory.primaryAvailableShares, 2000);
  assert.equal(inventory.secondaryAvailableShares, 996200);
  assert.equal(inventory.totalAvailableShares, 998200);
  assert.equal(inventory.unallocatedShares, 0);
  assert.equal(inventory.isConsistent, true);
  assert.ok(db.calls.some(call => call.method === "all" && /FROM market_user_accounts AS account/.test(call.sql)));
  assert.ok(db.calls.some(call => call.method === "all" && /FROM market_bot_portfolios AS account/.test(call.sql)));
});

test("two independent market BOT accounts can trade against each other through the regular matcher", async () => {
  const now=new Date().toISOString();
  const state={
    ...STATE,
    cos:[{s:"KRTC",n:"KURO TECH",p:100,o:100,op:100,h:100,l:100,sh:1000000,vol:0}],
    corp:{KRTC:{cash:0,treasury:0,auth:1000000,primaryAvailableShares:0,secondaryAvailableShares:999987,log:[]}},
    legacyOrderCleanupVersion:1,
    orderPolicyVersion:1,
    priceHistory:{},priceBars:{}
  };
  const botPortfolios=[
    {
      bot_id:"kuro-market-maker",bot_name:"BOT A：マーケットメーカー",role:"market_maker",
      cash:10000,holdings_json:JSON.stringify({KRTC:{q:10,a:90}}),
      orders_json:JSON.stringify([{id:"a-ask",side:"sell",sym:"KRTC",q:5,lp:100,createdAtMs:1}]),
      trade_count:0,last_trade_at:null,version:1,updated_at:now
    },
    {
      bot_id:"kuro-market-trader",bot_name:"BOT B：アクティブトレーダー",role:"active_trader",
      cash:10000,holdings_json:"{}",
      orders_json:JSON.stringify([{id:"b-bid",side:"buy",sym:"KRTC",q:5,lp:100,createdAtMs:2}]),
      trade_count:0,last_trade_at:null,version:1,updated_at:now
    }
  ];
  const db=fakeDb({state,botPortfolios});
  const shared=await db.prepare("SELECT id,state_json,version FROM market_shared_state WHERE id=1").first();
  await marketExecutePendingOrders(db,shared);

  const maker=db.botPortfolioRows.find(row=>row.bot_id==="kuro-market-maker");
  const trader=db.botPortfolioRows.find(row=>row.bot_id==="kuro-market-trader");
  assert.equal(JSON.parse(maker.holdings_json).KRTC.q,5);
  assert.equal(JSON.parse(trader.holdings_json).KRTC.q,5);
  assert.equal(JSON.parse(maker.orders_json).length,0);
  assert.equal(JSON.parse(trader.orders_json).length,0);
  assert.ok(maker.cash>10000,"maker receives the sale proceeds after the fee");
  assert.ok(trader.cash<10000,"trader pays the purchase price and fee");
  assert.equal(db.botTradeRows.length,2,"both bot legs are independently recorded");
  assert.deepEqual(new Set(db.botTradeRows.map(row=>row.trade_type)),new Set(["bot_to_bot"]));
  assert.equal(db.botTradeRows[0].match_id,db.botTradeRows[1].match_id);
  assert.equal(db.botTradeRows[0].counterparty_bot_id,db.botTradeRows[1].bot_id);
  assert.equal(db.botTradeRows[1].counterparty_bot_id,db.botTradeRows[0].bot_id);
});

test("public market state aggregates pending limit orders into price-level buy and sell boards", async () => {
  const accounts = [
    { user_id: "user-a", cash: 100000, holdings_json: JSON.stringify({ KRTC: { q: 100, a: 100 } }), orders_json: JSON.stringify([
      { id: "ask-1", side: "sell", sym: "KRTC", q: 100, lp: 125 },
      { id: "bid-1", side: "buy", sym: "KRTC", q: 200, lp: 119 }
    ]) },
    { user_id: "user-b", cash: 100000, holdings_json: JSON.stringify({ KRTC: { q: 130, a: 100 } }), orders_json: JSON.stringify([
      { id: "ask-2", side: "sell", sym: "KRTC", q: 50, lp: 125 },
      { id: "ask-3", side: "sell", sym: "KRTC", q: 80, lp: 128 },
      { id: "bid-2", side: "buy", sym: "KRTC", q: 100, lp: 119 },
      { id: "bid-3", side: "buy", sym: "KRTC", q: 40, lp: 116 }
    ]) }
  ];
  const db = fakeDb({ accounts, state: { ...STATE, orderPolicyVersion: 1 } });
  const response = await handleKuroMarketRequest(
    request("/api/kuro-market/state", "GET", null, false),
    { KURO_BACKEND_DB: db }
  );
  const result = await response.json();
  assert.equal(response.status, 200);
  const book = result.orderBook.KRTC;
  assert.deepEqual(book.asks, [
    { price: 125, quantity: 150, orderCount: 2 },
    { price: 128, quantity: 80, orderCount: 1 }
  ]);
  assert.deepEqual(book.bids, [
    { price: 119, quantity: 300, orderCount: 2 },
    { price: 116, quantity: 40, orderCount: 1 }
  ]);
  assert.equal(book.askTotal, 230);
  assert.equal(book.bidTotal, 340);
  assert.equal(book.askOrderCount, 3);
  assert.equal(book.bidOrderCount, 3);
  assert.ok(db.calls.some(call => call.method === "all" && /FROM market_user_accounts/.test(call.sql)));
});

test("explicit market matching removes cash-unbacked buy orders even when no opposite order exists", async () => {
  const buyer = {
    user_id: USER_ID, cash: 50, holdings_json: "{}", wallets_json: "{}",
    orders_json: JSON.stringify([{ id: "unfunded-bid", side: "buy", sym: "KRTC", q: 10, lp: 100 }]),
    history_json: "[]", fx_history_json: "[]", version: 1,
    created_at: new Date().toISOString(), updated_at: new Date().toISOString()
  };
  const db = fakeDb({ accounts: [buyer], state: { ...STATE, orderPolicyVersion: 1 } });
  const shared = await db.prepare("SELECT state_json,version FROM market_shared_state WHERE id=1").first();
  await marketExecutePendingOrders(db, shared);
  const snapshot = await buildKuroMarketPublicSnapshot(db);
  assert.deepEqual(snapshot.orderBook.KRTC.bids, []);
  assert.deepEqual(JSON.parse(buyer.orders_json), [],
    "an unbacked bid is removed even when there is no ask to trigger matching");
  assert.ok(db.calls.some(call => typeof call.sql === "string" &&
    call.sql.includes("UPDATE market_shared_state SET state_json=?,version=version+1")),
    "removing an unbacked order advances the public book revision");
});

test("public snapshot generation is read-only and leaves matching to the mutation path", async () => {
  const now = new Date().toISOString();
  const buyer = {
    user_id: USER_ID, cash: 10000, holdings_json: "{}", wallets_json: "{}",
    orders_json: JSON.stringify([{ id: "snapshot-read-bid", side: "buy", sym: "KRTC", q: 2, lp: 130, createdAtMs: 10 }]),
    history_json: "[]", fx_history_json: "[]", version: 1, created_at: now, updated_at: now
  };
  const seller = {
    user_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", cash: 1000,
    holdings_json: JSON.stringify({ KRTC: { q: 2, a: 120 } }), wallets_json: "{}",
    orders_json: JSON.stringify([{ id: "snapshot-read-ask", side: "sell", sym: "KRTC", q: 2, lp: 125, createdAtMs: 20 }]),
    history_json: "[]", fx_history_json: "[]", version: 1, created_at: now, updated_at: now
  };
  const db = fakeDb({ account: buyer, accounts: [seller] });
  const snapshot = await buildKuroMarketPublicSnapshot(db);
  assert.equal(snapshot.state.cos[0].p, STATE.cos[0].p);
  assert.equal(snapshot.state.cos[0].vol, STATE.cos[0].vol);
  assert.deepEqual(JSON.parse(buyer.orders_json).map(order => order.id), ["snapshot-read-bid"]);
  assert.deepEqual(JSON.parse(seller.orders_json).map(order => order.id), ["snapshot-read-ask"]);
  assert.deepEqual(JSON.parse(buyer.history_json), []);
  assert.deepEqual(JSON.parse(seller.history_json), []);
  assert.deepEqual(snapshot.orderBook.KRTC.bids, [{ price: 130, quantity: 2, orderCount: 1 }]);
  assert.deepEqual(snapshot.orderBook.KRTC.asks, [{ price: 125, quantity: 2, orderCount: 1 }]);
  assert.equal(db.calls.some(call => String(call.sql || "").includes("UPDATE market_shared_state SET state_json=?,version=version+1")), false);
});

test("canceling a limit order advances the public book revision and returns the empty book", async () => {
  const account = {
    user_id: USER_ID, cash: 1000,
    holdings_json: JSON.stringify({ KRTC: { q: 1, a: 100 } }), wallets_json: "{}",
    orders_json: JSON.stringify([{ id: "cancel-me", side: "sell", sym: "KRTC", q: 1, lp: 125 }]),
    history_json: "[]", fx_history_json: "[]", version: 1,
    created_at: new Date().toISOString(), updated_at: new Date().toISOString()
  };
  const db = fakeDb({ account, accounts: [account], state: { ...STATE, orderPolicyVersion: 1 }, marketTradeWriteConflictOnce: true });
  await withAuthFetch(async () => {
    const response = await handleKuroMarketRequest(
      request("/api/kuro-market/trade", "POST", { action: "cancel_order", orderId: "cancel-me" }),
      { KURO_BACKEND_DB: db }
    );
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    assert.deepEqual(result.account.ord, []);
    assert.equal(Object.hasOwn(result, "orderBook"), false,
      "trade responses defer public book aggregation to the coalesced snapshot");
    assert.ok(Number(result.marketVersion) > 1);
  });
  assert.deepEqual(JSON.parse(account.orders_json), []);
  assert.ok(db.calls.filter(call => call.method === "batch").length >= 2,
    "a transient shared-market write conflict is retried from fresh account state");
  assert.ok(db.calls.some(call => typeof call.sql === "string" &&
    (call.sql.includes("UPDATE market_shared_state SET state_json=?,version=version+1,updated_at=?,updated_by=?") ||
     call.sql.includes("UPDATE market_shared_state SET version=version+1,updated_at=?,updated_by=?"))),
    "cancel requests advance a new market revision in the same guarded batch");
});

test("canceling an order that already filled or disappeared is idempotent", async () => {
  const account = {
    user_id: USER_ID, cash: 1000, holdings_json: "{}", wallets_json: "{}",
    orders_json: "[]", history_json: "[]", fx_history_json: "[]", version: 2,
    created_at: new Date().toISOString(), updated_at: new Date().toISOString()
  };
  const db = fakeDb({ account, accounts: [account], state: { ...STATE, orderPolicyVersion: 1 } });
  await withAuthFetch(async () => {
    const response = await handleKuroMarketRequest(
      request("/api/kuro-market/trade", "POST", { action: "cancel_order", orderId: "already-filled-order" }),
      { KURO_BACKEND_DB: db }
    );
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    assert.equal(result.orderAlreadyClosed, true);
    assert.deepEqual(result.account.ord, []);
  });
  assert.deepEqual(JSON.parse(account.orders_json), [],
    "an idempotent cancel must not recreate or alter a missing order");
});

test("limit order registration rejects prices more precise than one cent", async () => {
  const account = {
    user_id: USER_ID, cash: 10000, holdings_json: "{}", wallets_json: "{}",
    orders_json: "[]", history_json: "[]", fx_history_json: "[]", version: 1,
    created_at: new Date().toISOString(), updated_at: new Date().toISOString()
  };
  const db = fakeDb({ account, accounts: [account], state: { ...STATE, orderPolicyVersion: 1 } });
  await withAuthFetch(async () => {
    const response = await handleKuroMarketRequest(
      request("/api/kuro-market/trade", "POST", {
        action: "place_limit_order", side: "buy", symbol: "KRTC", quantity: 1, limitPrice: 100.001
      }),
      { KURO_BACKEND_DB: db }
    );
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /0.01 KCO/);
  });
});

test("public market order book caps legacy duplicate sell orders to each seller's real holdings", async () => {
  const accounts = [{
    user_id: "seller-limited",
    cash: 0,
    holdings_json: JSON.stringify({ KRTC: { q: 20, a: 100 } }),
    wallets_json: "{}",
    orders_json: JSON.stringify([
      { id: "old-best-ask", side: "sell", sym: "KRTC", q: 14, lp: 125, createdAtMs: 10 },
      { id: "excess-ask", side: "sell", sym: "KRTC", q: 10, lp: 126, createdAtMs: 20 }
    ]),
    history_json: "[]", fx_history_json: "[]", version: 1,
    created_at: new Date().toISOString(), updated_at: new Date().toISOString()
  }];
  const state = { ...STATE, orderPolicyVersion: 1 };
  const db = fakeDb({ state, accounts });
  const response = await handleKuroMarketRequest(
    request("/api/kuro-market/state", "GET", null, false),
    { KURO_BACKEND_DB: db }
  );
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.deepEqual(result.orderBook.KRTC.asks, [
    { price: 125, quantity: 14, orderCount: 1 },
    { price: 126, quantity: 6, orderCount: 1 }
  ]);
  assert.equal(result.orderBook.KRTC.askTotal, 20);
});

test("legacy duplicate market orders are removed and sell quantity is capped to actual holdings", async () => {
  await withAuthFetch(async () => {
    const createdAt = "2026-12-01T00:00:00.000Z";
    const account = {
      user_id: USER_ID, cash: 10000,
      holdings_json: JSON.stringify({ KRTC: { q: 10, a: 100 } }),
      wallets_json: "{}",
      orders_json: JSON.stringify([
        { id: "ask-old", side: "sell", sym: "KRTC", q: 14, lp: 125, createdAtMs: 10 },
        { id: "ask-duplicate", side: "sell", sym: "KRTC", q: 4, lp: 126, createdAtMs: 20 },
        { id: "bid", side: "buy", sym: "KRTC", q: 2, lp: 118, createdAtMs: 30 }
      ]),
      history_json: "[]", fx_history_json: "[]", version: 4,
      created_at: createdAt, updated_at: createdAt
    };
    const db = fakeDb({ account, accounts: [account] });
    const response = await handleKuroMarketRequest(
      request("/api/kuro-market/state"),
      { KURO_BACKEND_DB: db }
    );
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.state.orderPolicyVersion, 1);
    assert.deepEqual(result.account.ord.map(order => order.id), ["ask-old", "bid"]);
    assert.equal(result.account.ord[0].q, 10);
    assert.equal(result.account.ord[0].lp, 125);
    assert.ok(db.calls.some(call => typeof call.sql === "string" && call.sql.includes("UPDATE market_shared_state SET state_json=?")));
  });
});

test("confirmed stale coat sell order is removed once without changing account assets", async () => {
  await withAuthFetch(async () => {
    const state = structuredClone(STATE);
    state.orderPolicyVersion = 1;
    state.cos.push({
      s: "SUZUKI", n: "coat", sec: "transportation",
      p: 700, o: 700, op: 700, h: 700, l: 700, sh: 350, vol: 0
    });
    const account = {
      user_id: USER_ID, cash: 1000,
      holdings_json: JSON.stringify({
        SUZUKI: { q: 2, a: 700 },
        KRTC: { q: 5, a: 100 }
      }),
      wallets_json: JSON.stringify({ USD: { q: 3, c: 3 } }),
      orders_json: JSON.stringify([
        { id: "coat-stale-ask", side: "sell", sym: "SUZUKI", q: 2, lp: 700, createdAtMs: 100 },
        { id: "keep-coat-bid", side: "buy", sym: "SUZUKI", q: 1, lp: 650, createdAtMs: 200 },
        { id: "keep-other-ask", side: "sell", sym: "KRTC", q: 1, lp: 120, createdAtMs: 300 }
      ]),
      history_json: JSON.stringify([{ type: "unchanged", amount: 1 }]),
      fx_history_json: "[]", version: 9,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString()
    };
    const originalHoldings = JSON.parse(account.holdings_json);
    const db = fakeDb({ state, account, accounts: [account] });
    const response = await handleKuroMarketRequest(
      request("/api/kuro-market/state"),
      { KURO_BACKEND_DB: db }
    );
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    assert.equal(result.state.legacyOrderCleanupVersion, 1);
    assert.deepEqual(result.account.ord.map(order => order.id), [
      "keep-coat-bid", "keep-other-ask"
    ]);
    assert.deepEqual(JSON.parse(account.holdings_json), originalHoldings);
    assert.equal(account.cash, 1000);
    assert.deepEqual(JSON.parse(account.wallets_json), { USD: { q: 3, c: 3 } });
    assert.deepEqual(JSON.parse(account.history_json), [{ type: "unchanged", amount: 1 }]);
    assert.deepEqual(result.orderBook.SUZUKI.asks, []);
    assert.deepEqual(result.orderBook.SUZUKI.bids, [
      { price: 650, quantity: 1, orderCount: 1 }
    ]);
  });
});

test("market allows multiple limit sell orders up to remaining shares", async () => {
  await withAuthFetch(async () => {
    const account = {
      user_id: USER_ID, cash: 10000,
      holdings_json: JSON.stringify({ KRTC: { q: 10, a: 100 } }),
      wallets_json: "{}",
      orders_json: JSON.stringify([
        { id: "ask-open", side: "sell", sym: "KRTC", q: 7, lp: 125, createdAtMs: 10 }
      ]),
      history_json: "[]", fx_history_json: "[]", version: 5,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString()
    };
    const db = fakeDb({ account, accounts: [account] });
    const immediate = await handleKuroMarketRequest(
      request("/api/kuro-market/trade", "POST", {
        action: "stock_trade", side: "sell", symbol: "KRTC", quantity: 4
      }),
      { KURO_BACKEND_DB: db }
    );
    const immediateResult = await immediate.json();
    assert.equal(immediate.status, 400);
    assert.match(immediateResult.error, /売却可能株数/);

    const additional = await handleKuroMarketRequest(
      request("/api/kuro-market/trade", "POST", {
        action: "place_limit_order", side: "sell", symbol: "KRTC", quantity: 1, limitPrice: 127
      }),
      { KURO_BACKEND_DB: db }
    );
    const additionalResult = await additional.json();
    assert.equal(additional.status, 200, JSON.stringify(additionalResult));
    assert.equal(JSON.parse(account.orders_json).length, 2,
      "a second sell order for the same symbol is retained independently");

    const overReserved = await handleKuroMarketRequest(
      request("/api/kuro-market/trade", "POST", {
        action: "place_limit_order", side: "sell", symbol: "KRTC", quantity: 3, limitPrice: 128
      }),
      { KURO_BACKEND_DB: db }
    );
    const overReservedResult = await overReserved.json();
    assert.equal(overReserved.status, 400);
    assert.match(overReservedResult.error, /今回売却可能 2 株/);
    assert.equal(JSON.parse(account.orders_json).length, 2,
      "a third order cannot reserve shares already committed to the first two orders");
  });
});

test("market allows multiple limit buy orders while reserving cash across all orders", async () => {
  await withAuthFetch(async () => {
    const account = {
      user_id: USER_ID, cash: 5000, holdings_json: "{}", wallets_json: "{}",
      orders_json: JSON.stringify([
        { id: "bid-open", side: "buy", sym: "KRTC", q: 1, lp: 1000, createdAtMs: 10 }
      ]),
      history_json: "[]", fx_history_json: "[]", version: 1,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString()
    };
    const db = fakeDb({ account, accounts: [account] });
    const additional = await handleKuroMarketRequest(
      request("/api/kuro-market/trade", "POST", {
        action: "place_limit_order", side: "buy", symbol: "KRTC", quantity: 1, limitPrice: 3000
      }),
      { KURO_BACKEND_DB: db }
    );
    const additionalResult = await additional.json();
    assert.equal(additional.status, 200, JSON.stringify(additionalResult));
    assert.equal(JSON.parse(account.orders_json).length, 2,
      "a second buy order for the same symbol is retained independently");

    const overReserved = await handleKuroMarketRequest(
      request("/api/kuro-market/trade", "POST", {
        action: "place_limit_order", side: "buy", symbol: "KRTC", quantity: 1, limitPrice: 1500
      }),
      { KURO_BACKEND_DB: db }
    );
    const overReservedResult = await overReserved.json();
    assert.equal(overReserved.status, 400);
    assert.match(overReservedResult.error, /買い注文に必要な資金が不足/);
    assert.equal(JSON.parse(account.orders_json).length, 2,
      "additional bids cannot reserve more than the remaining cash");
  });
});

test("personal sell orders remain available alongside company treasury-sale orders", async () => {
  await withAuthFetch(async () => {
    const account = {
      user_id: USER_ID, cash: 10000,
      holdings_json: JSON.stringify({ KRTC: { q: 10, a: 100 } }),
      wallets_json: "{}",
      orders_json: JSON.stringify([
        { id: "treasury-ask", side: "sell", sym: "KRTC", q: 100, lp: 120, createdAtMs: 10, treasurySale: true }
      ]),
      history_json: "[]", fx_history_json: "[]", version: 5,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString()
    };
    const state = { ...STATE, orderPolicyVersion: 1, corp: {
      ...(STATE.corp || {}),
      KRTC: { cash: 1000, treasury: 100, auth: 1000000, log: [] }
    } };
    const db = fakeDb({ state, account, accounts: [account] });
    const placed = await handleKuroMarketRequest(
      request("/api/kuro-market/trade", "POST", {
        action: "place_limit_order", side: "sell", symbol: "KRTC", quantity: 10, limitPrice: 130
      }),
      { KURO_BACKEND_DB: db }
    );
    const placedResult = await placed.json();
    assert.equal(placed.status, 200, JSON.stringify(placedResult));
    assert.deepEqual(
      placedResult.account.ord.map(order => order.id).sort(),
      ["treasury-ask", placedResult.account.ord.find(order => !order.treasurySale).id].sort()
    );
    assert.equal(Object.hasOwn(placedResult, "orderBook"), false);
    const snapshotResponse = await handleKuroMarketRequest(
      request("/api/kuro-market/state", "GET", null, false),
      { KURO_BACKEND_DB: db }
    );
    const snapshotResult = await snapshotResponse.json();
    assert.equal(snapshotResponse.status, 200);
    assert.deepEqual(snapshotResult.orderBook.KRTC.asks, [
      { price: 120, quantity: 100, orderCount: 1 },
      { price: 130, quantity: 10, orderCount: 1 }
    ]);

    const personalOrder = placedResult.account.ord.find(order => order.treasurySale !== true);
    const edited = await handleKuroMarketRequest(
      request("/api/kuro-market/trade", "POST", {
        action: "edit_order", orderId: personalOrder.id, quantity: 8, limitPrice: 131
      }),
      { KURO_BACKEND_DB: db }
    );
    const editedResult = await edited.json();
    assert.equal(edited.status, 200, JSON.stringify(editedResult));
    assert.equal(editedResult.account.ord.find(order => order.id === personalOrder.id).q, 8);
  });
});

test("market sell orders can be edited but cannot be increased above unreserved holdings", async () => {
  await withAuthFetch(async () => {
    const account = {
      user_id: USER_ID, cash: 10000,
      holdings_json: JSON.stringify({ KRTC: { q: 10, a: 100 } }),
      wallets_json: "{}",
      orders_json: JSON.stringify([
        { id: "ask-edit", side: "sell", sym: "KRTC", q: 7, lp: 125, createdAtMs: 10 }
      ]),
      history_json: "[]", fx_history_json: "[]", version: 7,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString()
    };
    const db = fakeDb({ account, accounts: [account] });
    const tooLarge = await handleKuroMarketRequest(
      request("/api/kuro-market/trade", "POST", {
        action: "edit_order", orderId: "ask-edit", quantity: 11, limitPrice: 126
      }),
      { KURO_BACKEND_DB: db }
    );
    assert.equal(tooLarge.status, 400);
    assert.match((await tooLarge.json()).error, /売却可能株数/);

    const changed = await handleKuroMarketRequest(
      request("/api/kuro-market/trade", "POST", {
        action: "edit_order", orderId: "ask-edit", quantity: 5, limitPrice: 126
      }),
      { KURO_BACKEND_DB: db }
    );
    const result = await changed.json();
    assert.equal(changed.status, 200);
    assert.equal(result.account.ord.length, 1);
    assert.equal(result.account.ord[0].q, 5);
    assert.equal(result.account.ord[0].lp, 126);
  });
});


test("market limit orders accept prices outside the daily band and above the former edit ceiling", async () => {
  await withAuthFetch(async () => {
    const account = {
      user_id: USER_ID, cash: 2e13,
      holdings_json: "{}", wallets_json: "{}", orders_json: "[]",
      history_json: "[]", fx_history_json: "[]", version: 8,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString()
    };
    const db = fakeDb({ account, accounts: [account] });
    const placed = await handleKuroMarketRequest(
      request("/api/kuro-market/trade", "POST", {
        action: "place_limit_order", side: "buy", symbol: "KRTC",
        quantity: 1, limitPrice: 150
      }),
      { KURO_BACKEND_DB: db }
    );
    const placedResult = await placed.json();
    assert.equal(placed.status, 200);
    assert.equal(placedResult.account.ord[0].lp, 150);

    const edited = await handleKuroMarketRequest(
      request("/api/kuro-market/trade", "POST", {
        action: "edit_order", orderId: placedResult.account.ord[0].id,
        quantity: 1, limitPrice: 1e13
      }),
      { KURO_BACKEND_DB: db }
    );
    const editedResult = await edited.json();
    assert.equal(edited.status, 200);
    assert.equal(editedResult.account.ord[0].lp, 1e13);
  });
});

test("market news image settings select a provider and queue existing articles", async () => {
  await withAuthFetch(async () => {
    const state = {
      ...STATE,
      newsArticles: [{
        id: "image-settings-1", status: "published", category: "市場速報",
        title: "画像生成設定のテスト", summary: "設定テストの要約",
        body: "この記事は画像生成設定のテストです。", imageStatus: "disabled"
      }]
    };
    const db = fakeDb({ state });
    const queueMessages = [];
    const env = {
      KURO_BACKEND_DB: db, KURO_ADMIN_DB: db,
      MARKET_NEWS_IMAGE_QUEUE: { async send(message) { queueMessages.push(message); } }
    };
    const response = await handleKuroMarketRequest(
      request("/api/kuro-market/news", "POST", {
        action: "settings",
        imageEnabled: true,
        imageProvider: "openai",
        autoGenerate: true,
        intervalHours: 2,
        eventCooldownMinutes: 2,
        dailyArticleLimit: 120
      }),
      env
    );
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(queueMessages.length, 1, "enabling images should start the queue immediately");
    assert.equal(queueMessages[0].type, "process_next");
    assert.equal(result.settings.imageEnabled, true);
    assert.equal(result.settings.imageProvider, "openai");
    assert.equal(result.articles[0].imageStatus, "pending");
    assert.equal(result.articles[0].imageProvider, "openai");
    assert.equal(result.imageProviders.openai, false, "provider readiness must not be reported until its secret is configured");
  });
});


test("market news image activation enables the live database and queues up to 50 articles", async () => {
  const state = {
    ...STATE,
    newsSettings: { imageProvider: "openai" },
    newsArticles: Array.from({ length: 52 }, (_, index) => ({
      id: "image-activation-" + index,
      status: "published",
      category: "市場速報",
      title: "有効化テスト " + index,
      summary: "有効化テストの要約",
      body: "画像生成の有効化テストです。",
      imageStatus: "disabled"
    }))
  };
  const db = fakeDb({ state });
  const activation = await enableKuroMarketNewsImageGeneration(db, {});
  assert.equal(activation.enabled, true);
  assert.equal(activation.provider, "openai", "OpenAI should remain selected until its secret is configured");
  assert.equal(activation.totalArticles, 52);
  assert.equal(activation.queued, 50);
  const saved = await db.prepare("SELECT state_json FROM market_shared_state WHERE id=1").first();
  const savedState = JSON.parse(saved.state_json);
  assert.equal(savedState.newsSettings.imageEnabled, true);
  assert.equal(savedState.newsSettings.imageProvider, "openai");
  assert.equal(savedState.newsSettings.imageQueuedArticles, 50);
  assert.equal(savedState.newsArticles.slice(0, 50).filter(article => article.imageStatus === "pending").length, 50);
  assert.equal(savedState.newsArticles.slice(50).filter(article => article.imageStatus === "disabled").length, 2);
});


test("market news image queue waits safely when the OpenAI secret is missing", async () => {
  const state = {
    ...STATE,
    newsSettings: { imageEnabled: true, imageProvider: "cloudflare" },
    newsArticles: [{
      id: "image-queue-no-key", status: "published", title: "APIキー待機テスト",
      summary: "キー設定前の待機確認", body: "OpenAIのAPIキーが未設定の場合に待機します。",
      imageProvider: "cloudflare", imageStatus: "pending", imageAttempts: 0
    }]
  };
  const db = fakeDb({ state });
  const queueMessages = [];
  const result = await processMarketNewsImageQueueMessage(db, {
    KURO_BACKEND_DB: db,
    MARKET_NEWS_IMAGE_QUEUE: { async send(message) { queueMessages.push(message); } }
  });
  assert.equal(result.skipped, true);
  assert.equal(result.reason, "openai_api_key_missing");
  assert.equal(queueMessages.length, 0, "missing credentials must not create an endless queue loop");
  const saved = await db.prepare("SELECT state_json FROM market_shared_state WHERE id=1").first();
  const savedState = JSON.parse(saved.state_json);
  assert.equal(savedState.newsArticles[0].imageStatus, "pending");
  assert.equal(savedState.newsArticles[0].imageAttempts, 0);
});

test("market news image retry resets a failed article and requeues it", async () => {
  await withAuthFetch(async () => {
    const state = {
      ...STATE,
      newsSettings: { imageEnabled: true, imageProvider: "cloudflare" },
      newsArticles: [{
        id: "image-retry-1", status: "published", title: "再試行テスト",
        summary: "再試行の要約", body: "再試行する本文です。",
        imageStatus: "failed", imageAttempts: 3, imageError: "一時的な保存エラー"
      }]
    };
    const db = fakeDb({ state });
    const queueMessages = [];
    const response = await handleKuroMarketRequest(
      request("/api/kuro-market/news", "POST", { action: "retry_image", articleId: "image-retry-1" }),
      {
        KURO_BACKEND_DB: db, KURO_ADMIN_DB: db,
        MARKET_NEWS_IMAGE_QUEUE: { async send(message) { queueMessages.push(message); } }
      }
    );
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.articles[0].imageStatus, "pending");
    assert.equal(result.articles[0].imageAttempts, 0);
    assert.equal(result.articles[0].imageError, "");
    assert.equal(queueMessages.length, 1, "manual retry should enqueue processing immediately");
  });
});

test("market news image queue generates one image and persists its Cloudinary URL", async () => {
  const state = {
    ...STATE,
    newsSettings: { imageEnabled: true, imageProvider: "cloudflare" },
    newsArticles: [{
      id: "image-queue-1", status: "published", category: "価格分析",
      title: "KURO TECHの値動き", summary: "市場データに基づく画像生成テスト",
      body: "このテスト記事に合わせた画像を生成します。",
      sourceFacts: [{ company: "KURO TECH", symbol: "KRTC", type: "市場価格データ" }],
      imageStatus: "pending", imageAttempts: 0
    }, {
      id: "image-queue-2", status: "published", category: "市場速報",
      title: "次の記事の画像", summary: "次の画像も順番に処理します",
      body: "2件目の記事の画像生成キュー継続を確認します。",
      imageStatus: "pending", imageAttempts: 0
    }]
  };
  const db = fakeDb({ state });
  const previousFetch = globalThis.fetch;
  let imageCalls = 0;
  let uploadCalls = 0;
  globalThis.fetch = async (input, init = {}) => {
    if (String(input) === "https://api.openai.com/v1/images/generations") {
      imageCalls++;
      assert.equal(init.method, "POST");
      assert.equal(init.headers?.Authorization, "Bearer test-openai-key");
      const payload = JSON.parse(init.body);
      assert.equal(payload.model, "gpt-image-2.6-flare");
      assert.equal(payload.size, "1536x1024");
      assert.equal(payload.output_format, "jpeg");
      assert.match(payload.prompt, /KURO TECHの値動き/);
      return new Response(JSON.stringify({ data: [{ b64_json: btoa("fake-generated-image") }] }), {
        status: 200, headers: { "Content-Type": "application/json" }
      });
    }
    assert.match(String(input), /^https:\/\/api\.cloudinary\.com\/v1_1\/test-cloud\/image\/upload$/);
    uploadCalls++;
    assert.equal(init.body?.get("upload_preset"), "test_unsigned");
    assert.ok(init.body?.get("file"));
    return new Response(JSON.stringify({
      secure_url: "https://res.cloudinary.com/test-cloud/image/upload/v1/market-news-image-queue-1.jpg"
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const queueMessages = [];
    const result = await processMarketNewsImageQueueMessage(db, {
      KURO_BACKEND_DB: db,
      OPENAI_API_KEY: "test-openai-key",
      CLOUDINARY_CLOUD_NAME: "test-cloud",
      CLOUDINARY_UPLOAD_PRESET: "test_unsigned",
      MARKET_NEWS_IMAGE_QUEUE: { async send(message) { queueMessages.push(message); } }
    });
    assert.equal(imageCalls, 1);
    assert.equal(uploadCalls, 1);
    assert.equal(result.status, "ready");
    assert.equal(result.provider, "openai");
    assert.equal(queueMessages.length, 1, "the next pending article should be chained as a queue message");
    assert.equal(queueMessages[0].type, "process_next");
    const saved = await db.prepare("SELECT state_json FROM market_shared_state WHERE id=1").first();
    const savedState = JSON.parse(saved.state_json);
    assert.equal(savedState.newsArticles[0].imageStatus, "ready");
    assert.equal(savedState.newsArticles[0].imageUrl, "https://res.cloudinary.com/test-cloud/image/upload/v1/market-news-image-queue-1.jpg");
    assert.equal(savedState.newsArticles[1].imageStatus, "pending");
  } finally {
    globalThis.fetch = previousFetch;
  }
});



test("explicit order matching commits fills before a public snapshot read", async () => {
  const buyer = {
    user_id: USER_ID, cash: 10000, holdings_json: "{}", wallets_json: "{}",
    orders_json: JSON.stringify([{ id: "snapshot-bid", side: "buy", sym: "KRTC", q: 2, lp: 130, createdAtMs: 10 }]),
    history_json: "[]", fx_history_json: "[]", version: 1,
    created_at: new Date().toISOString(), updated_at: new Date().toISOString()
  };
  const seller = {
    user_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", cash: 1000,
    holdings_json: JSON.stringify({ KRTC: { q: 2, a: 120 } }), wallets_json: "{}",
    orders_json: JSON.stringify([{ id: "snapshot-ask", side: "sell", sym: "KRTC", q: 2, lp: 125, createdAtMs: 20 }]),
    history_json: "[]", fx_history_json: "[]", version: 1,
    created_at: new Date().toISOString(), updated_at: new Date().toISOString()
  };
  const db = fakeDb({ account: buyer, accounts: [seller] });
  const shared = await db.prepare("SELECT state_json,version FROM market_shared_state WHERE id=1").first();
  await marketExecutePendingOrders(db, shared);
  const snapshot = await buildKuroMarketPublicSnapshot(db);
  assert.equal(snapshot.state.cos[0].p, 130);
  assert.equal(snapshot.state.cos[0].vol, STATE.cos[0].vol + 2);
  assert.deepEqual(snapshot.orderBook.KRTC.asks, []);
  assert.deepEqual(snapshot.orderBook.KRTC.bids, []);
  assert.equal(JSON.parse(buyer.history_json)[0].tradeType, "matched");
  assert.equal(JSON.parse(seller.history_json)[0].tradeType, "matched");
});


test("limit buy orders reject quantities that exceed available cash including fees", async () => {
  await withAuthFetch(async () => {
    const account = {
      user_id: USER_ID, cash: 5000, holdings_json: "{}", wallets_json: "{}",
      orders_json: "[]", history_json: "[]", fx_history_json: "[]", version: 1,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString()
    };
    const db = fakeDb({ account, accounts: [account] });
    const response = await handleKuroMarketRequest(
      request("/api/kuro-market/trade", "POST", {
        action: "place_limit_order", side: "buy", symbol: "KRTC",
        quantity: 2, limitPrice: 3000
      }),
      { KURO_BACKEND_DB: db }
    );
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /必要な資金が不足/);
  });
});

test("explicit market matching reduces legacy buy orders to cash-backed quantity", async () => {
  const buyer = {
    user_id: USER_ID, cash: 3050, holdings_json: "{}", wallets_json: "{}",
    orders_json: JSON.stringify([{
      id: "underfunded-bid", side: "buy", sym: "KRTC", q: 2, lp: 3000, createdAtMs: 10
    }]),
    history_json: "[]", fx_history_json: "[]", version: 1,
    created_at: new Date().toISOString(), updated_at: new Date().toISOString()
  };
  const seller = {
    user_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", cash: 1000,
    holdings_json: JSON.stringify({ KRTC: { q: 2, a: 120 } }), wallets_json: "{}",
    orders_json: JSON.stringify([{
      id: "backed-ask", side: "sell", sym: "KRTC", q: 2, lp: 3000, createdAtMs: 20
    }]),
    history_json: "[]", fx_history_json: "[]", version: 1,
    created_at: new Date().toISOString(), updated_at: new Date().toISOString()
  };
  const db = fakeDb({ account: buyer, accounts: [seller] });
  const shared = await db.prepare("SELECT state_json,version FROM market_shared_state WHERE id=1").first();
  await marketExecutePendingOrders(db, shared);
  const snapshot = await buildKuroMarketPublicSnapshot(db);
  assert.deepEqual(snapshot.orderBook.KRTC.bids, []);
  assert.deepEqual(snapshot.orderBook.KRTC.asks, [{ price: 3000, quantity: 1, orderCount: 1 }]);
  assert.deepEqual(JSON.parse(buyer.orders_json), [], "the filled bid is removed from the buyer account");
  assert.ok(db.calls.some(call => typeof call.sql === "string" &&
    call.sql.includes("SET cash=?,holdings_json=?,wallets_json=") &&
    call.values[3] === "[]"));
});


test("stock price reset preserves issued shares, treasury stock, primary inventory, holders and open orders", async () => {
  const now = new Date().toISOString();
  const state = structuredClone(STATE);
  state.corp = { KRTC: {
    cash: 5000, treasury: 25, auth: 2000000,
    primaryAvailableShares: 120, secondaryAvailableShares: 40,
    primaryIssueLots: [{ id: "lot-1", quantity: 120, price: 100 }], log: []
  } };
  const holder = {
    user_id: USER_ID, cash: 1000,
    holdings_json: JSON.stringify({ KRTC: { q: 7, a: 100 } }),
    wallets_json: "{}", orders_json: JSON.stringify([{ id: "open-1", side: "sell", sym: "KRTC", q: 2, lp: 120 }]),
    history_json: "[]", fx_history_json: "[]", version: 1, created_at: now, updated_at: now
  };
  const db = fakeDb({ state, account: holder, accounts: [holder] });
  await withAuthFetch(async () => {
    const response = await handleKuroMarketRequest(request("/api/kuro-market/admin", "POST", {
      action: "reset_stock_prices", configVersion: 1
    }), { KURO_BACKEND_DB: db, KURO_ADMIN_DB: db });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
  });
  const saved = JSON.parse((await db.prepare("SELECT state_json FROM market_shared_state").first()).state_json);
  assert.equal(saved.cos[0].sh, 1000000);
  assert.equal(saved.cos[0].p, null);
  assert.equal(saved.corp.KRTC.treasury, 25);
  assert.equal(saved.corp.KRTC.primaryAvailableShares, 120);
  assert.equal(saved.corp.KRTC.secondaryAvailableShares, 40);
  assert.equal(saved.corp.KRTC.primaryIssueLots[0].quantity, 120);
  assert.deepEqual(JSON.parse(holder.holdings_json), { KRTC: { q: 7, a: 100 } });
  assert.equal(JSON.parse(holder.orders_json)[0].q, 2);
});

test("stock split updates the active aggregate BOT portfolio rather than the deleted legacy table", async () => {
  await withAuthFetch(async () => {
    const db = fakeDb({ botAccounts: [{
      holdings_json: JSON.stringify({ KRTC: { q: 9, a: 120 } })
    }] });
    const response = await handleKuroMarketRequest(request("/api/kuro-market/admin", "POST", {
      action: "split_company", symbol: "KRTC", multiplier: 3
    }), { KURO_BACKEND_DB: db, KURO_ADMIN_DB: db });
    assert.equal(response.status, 200);
    assert.ok(db.calls.some(call => /UPDATE market_bot_portfolio/.test(call.sql || "")),
      "the active aggregate BOT holdings table must be updated");
    assert.equal(db.calls.some(call => /UPDATE market_bot_accounts/.test(call.sql || "")), false,
      "the retired per-BOT table must not be used for split updates");
  });
});

test("treasury sale order can be edited using corporate treasury even when owner has no personal shares", async () => {
  const now = new Date().toISOString();
  const account = {
    user_id: USER_ID, cash: 1000, holdings_json: "{}",
    wallets_json: "{}",
    orders_json: JSON.stringify([{ id: "treasury-edit", side: "sell", sym: "KRTC", q: 5, lp: 110, treasurySale: true }]),
    history_json: "[]", fx_history_json: "[]", version: 1, created_at: now, updated_at: now
  };
  const state = structuredClone(STATE);
  state.corp = { KRTC: { cash: 1000, treasury: 20, auth: 2000000, log: [] } };
  const db = fakeDb({ account, accounts: [account], state });
  await withAuthFetch(async () => {
    const response = await handleKuroMarketRequest(request("/api/kuro-market/trade", "POST", {
      action: "edit_order", orderId: "treasury-edit", quantity: 12, limitPrice: 112
    }), { KURO_BACKEND_DB: db });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    assert.equal(result.account.ord[0].q, 12);
    assert.equal(result.account.ord[0].lp, 112);
  });
});

test("treasury retirement cannot consume shares reserved by open treasury sale orders", async () => {
  const companySessionToken = "kuro-company-session-token-for-reserved-retire-test";
  const companySessionHash = await companySessionHashFor(companySessionToken);
  const now = new Date().toISOString();
  const owner = {
    user_id: USER_ID, cash: 1000, holdings_json: "{}", wallets_json: "{}",
    orders_json: JSON.stringify([{ id: "reserved-treasury", side: "sell", sym: "KRTC", q: 10, lp: 120, treasurySale: true }]),
    history_json: "[]", fx_history_json: "[]", version: 1, created_at: now, updated_at: now
  };
  const state = structuredClone(STATE);
  state.corp = { KRTC: { cash: 1000, treasury: 20, auth: 2000000, log: [] } };
  const db = fakeDb({ state, account: owner, accounts: [owner], companySessionHash });
  await withAuthFetch(async () => {
    const response = await handleKuroMarketRequest(request("/api/kuro-market/company?symbol=KRTC", "POST", {
      action: "retire", symbol: "KRTC", quantity: 15, companySessionToken
    }), { KURO_BACKEND_DB: db, KURO_ADMIN_DB: db });
    assert.equal(response.status, 409);
    assert.match((await response.json()).error, /予約済み/);
  });
});

test("company buyback is rejected while the market is halted", async () => {
  const companySessionToken = "kuro-company-session-token-for-halted-buyback-test";
  const companySessionHash = await companySessionHashFor(companySessionToken);
  const now = new Date().toISOString();
  const seller = {
    user_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", cash: 0,
    holdings_json: JSON.stringify({ KRTC: { q: 10, a: 100 } }), wallets_json: "{}",
    orders_json: JSON.stringify([{ id: "halted-ask", side: "sell", sym: "KRTC", q: 10, lp: 100 }]),
    history_json: "[]", fx_history_json: "[]", version: 1, created_at: now, updated_at: now
  };
  const state = structuredClone(STATE);
  state.halt = true;
  state.corp = { KRTC: { cash: 5000, treasury: 0, auth: 2000000, log: [] } };
  const db = fakeDb({ state, accounts: [seller], companySessionHash });
  await withAuthFetch(async () => {
    const response = await handleKuroMarketRequest(request("/api/kuro-market/company?symbol=KRTC", "POST", {
      action: "buyback", symbol: "KRTC", quantity: 5, price: 110, companySessionToken
    }), { KURO_BACKEND_DB: db, KURO_ADMIN_DB: db });
    assert.equal(response.status, 423);
    assert.match((await response.json()).error, /停止中/);
  });
});

test("company dividend includes and credits the aggregate BOT shareholder portfolio", async () => {
  const companySessionToken = "kuro-company-session-token-for-bot-dividend-test";
  const companySessionHash = await companySessionHashFor(companySessionToken);
  const now = new Date().toISOString();
  const owner = {
    user_id: USER_ID, cash: 1000, holdings_json: "{}", wallets_json: "{}",
    orders_json: "[]", history_json: "[]", fx_history_json: "[]",
    version: 1, created_at: now, updated_at: now
  };
  const state = structuredClone(STATE);
  state.corp = { KRTC: { cash: 1000, treasury: 0, auth: 2000000, log: [] } };
  const db = fakeDb({
    state, account: owner, accounts: [owner], botAccounts: [{
      holdings_json: JSON.stringify({ KRTC: { q: 5, a: 100 } })
    }], companySessionHash
  });
  await withAuthFetch(async () => {
    const response = await handleKuroMarketRequest(request("/api/kuro-market/company?symbol=KRTC", "POST", {
      action: "dividend", symbol: "KRTC", perShare: 2, companySessionToken
    }), { KURO_BACKEND_DB: db, KURO_ADMIN_DB: db });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    assert.equal(result.totalShares, 5);
    assert.equal(result.botShares, 5);
    assert.equal(result.total, 10);
  });
  assert.ok(db.calls.some(call => /UPDATE market_bot_portfolios SET cash=cash\+\?/.test(call.sql || "")),
    "BOT dividend cash must be credited to the independent BOT portfolio");
  assert.equal(db.botPortfolioRows[0].cash,100010);
});


test("company endpoint reports the unsupported action name for stale or unknown client actions", async () => {
  const companySessionToken = "kuro-company-session-token-for-unsupported-action-diagnostic";
  const companySessionHash = await companySessionHashFor(companySessionToken);
  const state = structuredClone(STATE);
  state.corp = { KRTC: { cash: 1000, treasury: 0, auth: 2000000, log: [] } };
  const db = fakeDb({ state, companySessionHash });
  await withAuthFetch(async () => {
    const response = await handleKuroMarketRequest(request("/api/kuro-market/company?symbol=KRTC", "POST", {
      action: "unsupported_action_for_diagnostic_test",
      symbol: "KRTC",
      companySessionToken
    }), { KURO_BACKEND_DB: db, KURO_ADMIN_DB: db });
    const result = await response.json();
    assert.equal(response.status, 400);
    assert.match(result.error, /unsupported_action_for_diagnostic_test/);
  });
});


test("public order book shows the aggregate BOT's cash-backed maker bid",async()=>{
 const now=new Date().toISOString();
 const botPortfolio={
  id:1,cash:10000,
  holdings_json:"{}",
  orders_json:JSON.stringify([{id:"maker-bid-visible",sym:"KRTC",side:"buy",q:5,lp:99,createdAtMs:1,marketMaker:true}]),
  trade_count:0,last_trade_at:null,version:1,updated_at:now
 };
 const db=fakeDb({botPortfolio});
 const snapshot=await buildKuroMarketPublicSnapshot(db);
 assert.deepEqual(snapshot.orderBook.KRTC.bids,[{price:99,quantity:5,orderCount:1}]);
 assert.deepEqual(snapshot.orderBook.KRTC.asks,[]);
});

test("explicit market matching fills a user sell order against the aggregate BOT's resting maker bid",async()=>{
 const now=new Date().toISOString();
 const seller={
  user_id:"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",cash:100,
  holdings_json:JSON.stringify({KRTC:{q:5,a:80}}),wallets_json:"{}",
  orders_json:JSON.stringify([{id:"seller-maker-test",sym:"KRTC",side:"sell",q:3,lp:99,createdAtMs:2}]),
  history_json:"[]",fx_history_json:"[]",version:1,created_at:now,updated_at:now
 };
 const botPortfolio={
  id:1,cash:10000,holdings_json:"{}",
  orders_json:JSON.stringify([{id:"bot-maker-bid-fill",sym:"KRTC",side:"buy",q:3,lp:100,createdAtMs:1,marketMaker:true}]),
  trade_count:0,last_trade_at:null,version:1,updated_at:now
 };
 const db=fakeDb({accounts:[seller],botPortfolio});
 const shared=await db.prepare("SELECT state_json,version FROM market_shared_state WHERE id=1").first();
 await marketExecutePendingOrders(db,shared);
 const snapshot=await buildKuroMarketPublicSnapshot(db);
 assert.equal(botPortfolio.cash,9699.7);
 assert.equal(JSON.parse(botPortfolio.holdings_json).KRTC.q,3);
 assert.deepEqual(JSON.parse(botPortfolio.orders_json),[]);
 assert.equal(botPortfolio.trade_count,1);
 assert.deepEqual(JSON.parse(seller.holdings_json).KRTC,{q:2,a:80});
 assert.deepEqual(JSON.parse(seller.orders_json),[]);
 assert.equal(JSON.parse(seller.history_json)[0].side,"sell");
 assert.equal(snapshot.state.cos[0].vol,STATE.cos[0].vol+3);
 assert.deepEqual(snapshot.orderBook.KRTC.bids,[]);
 assert.ok(db.calls.some(call=>call.method==="bot-trade"),"BOT fills must be added to aggregate trade history");
});

test("explicit market matching fills a user buy order against the aggregate BOT's inventory-backed maker ask",async()=>{
 const now=new Date().toISOString();
 const buyer={
  user_id:"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",cash:2000,
  holdings_json:"{}",wallets_json:"{}",
  orders_json:JSON.stringify([{id:"buyer-maker-test",sym:"KRTC",side:"buy",q:3,lp:105,createdAtMs:2}]),
  history_json:"[]",fx_history_json:"[]",version:1,created_at:now,updated_at:now
 };
 const botPortfolio={
  id:1,cash:1000,holdings_json:JSON.stringify({KRTC:{q:5,a:90}}),
  orders_json:JSON.stringify([{id:"bot-maker-ask-fill",sym:"KRTC",side:"sell",q:3,lp:101,createdAtMs:1,marketMaker:true}]),
  trade_count:0,last_trade_at:null,version:1,updated_at:now
 };
 const db=fakeDb({accounts:[buyer],botPortfolio,botAccounts:[{holdings_json:botPortfolio.holdings_json}]});
 const shared=await db.prepare("SELECT state_json,version FROM market_shared_state WHERE id=1").first();
 await marketExecutePendingOrders(db,shared);
 const snapshot=await buildKuroMarketPublicSnapshot(db);
 assert.ok(Math.abs(botPortfolio.cash-1302.697)<1e-8);
 assert.equal(JSON.parse(botPortfolio.holdings_json).KRTC.q,2);
 assert.deepEqual(JSON.parse(botPortfolio.orders_json),[]);
 assert.equal(botPortfolio.trade_count,1);
 assert.deepEqual(JSON.parse(buyer.holdings_json).KRTC,{q:3,a:101});
 assert.deepEqual(JSON.parse(buyer.orders_json),[]);
 assert.equal(JSON.parse(buyer.history_json)[0].side,"buy");
 assert.equal(snapshot.state.cos[0].vol,STATE.cos[0].vol+3);
 assert.deepEqual(snapshot.orderBook.KRTC.asks,[]);
 assert.ok(db.calls.some(call=>call.method==="bot-trade"),"BOT sells must be added to aggregate trade history");
});
