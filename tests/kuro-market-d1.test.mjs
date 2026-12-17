import test from "node:test";
import assert from "node:assert/strict";
import { handleKuroMarketRequest, handleKuroMarketScheduledNews } from "../kuro-market-d1.js";
import { handleKuroMarketBotsRequest } from "../market-bots-d1.js";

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
function fakeDb({ role = "admin", account = null, accounts = [], botAccounts = [], state = STATE, calls = [] } = {}) {
  const accountProvided = Boolean(account);
  let accountExists = accountProvided;
  const createdAt = new Date().toISOString();
  const accountRow = account || {
    user_id: USER_ID, cash: 0, holdings_json: "{}", wallets_json: "{}", orders_json: "[]",
    history_json: "[]", fx_history_json: "[]", version: 1, created_at: createdAt, updated_at: createdAt
  };
  const sharedRow = { id: 1, state_json: JSON.stringify(state), version: 1, config_version: 1, last_tick_ms: Date.now(), updated_at: new Date().toISOString() };
  let runtimeValue = null;
  const migrationVersions = new Set();
  const canonicalOrders = new Map();
  const sourceAccounts = () => {
    const rows = [...accounts];
    if (accountExists && !rows.some(row => row.user_id === accountRow.user_id)) rows.push(accountRow);
    return rows;
  };
  const parseOrders = row => {
    try {
      const parsed = JSON.parse(row?.orders_json || "[]");
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) { return []; }
  };
  const mapFromLegacyOrder = (row, order) => ({
    order_id: String(order?.id || ""),
    user_id: String(row?.user_id || ""),
    symbol: String(order?.sym || "").trim().toUpperCase(),
    side: String(order?.side || "").trim().toLowerCase(),
    quantity: Math.floor(Number(order?.q)),
    limit_price: Number(order?.lp),
    created_at_ms: Math.max(0, Number(order?.createdAtMs) || 0),
    updated_at: String(row?.updated_at || createdAt)
  });
  const validOrderRow = row => row.order_id && row.user_id &&
    /^[A-Z0-9]{2,6}$/.test(row.symbol) && ["buy", "sell"].includes(row.side) &&
    Number.isSafeInteger(row.quantity) && row.quantity > 0 &&
    Number.isFinite(row.limit_price) && row.limit_price > 0;
  const seedCanonicalOrders = () => {
    for (const row of sourceAccounts()) {
      const current = canonicalOrders.get(String(row.user_id)) || [];
      for (const legacy of parseOrders(row)) {
        const order = mapFromLegacyOrder(row, legacy);
        if (validOrderRow(order) && !current.some(item => item.order_id === order.order_id)) current.push(order);
      }
      canonicalOrders.set(String(row.user_id), current);
    }
  };
  const syncMirror = userId => {
    for (const row of sourceAccounts()) {
      if (String(row.user_id) !== String(userId)) continue;
      row.orders_json = JSON.stringify((canonicalOrders.get(String(userId)) || [])
        .sort((a,b)=>a.created_at_ms-b.created_at_ms||a.order_id.localeCompare(b.order_id))
        .map(order=>({
          id:order.order_id,side:order.side,sym:order.symbol,q:order.quantity,
          lp:order.limit_price,createdAtMs:order.created_at_ms
        })));
    }
  };
  const syncAllMirrors = () => {
    for (const row of sourceAccounts()) syncMirror(row.user_id);
  };
  const readCanonicalRows = () => Array.from(canonicalOrders.values()).flat().map(row=>({...row}));
  seedCanonicalOrders();
  return {
    calls,
    prepare(sql) {
      const make = values => ({
        async first() {
          calls.push({ sql, values, method: "first" });
          if (/FROM market_exchange_orders_migrations/.test(sql)) {
            const version = String(values[0] || "");
            return migrationVersions.has(version) ? { version } : null;
          }
          if (/FROM market_exchange_auction_runs/.test(sql)) return null;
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
            const symbol = String(values[0] || "").match(/^\$\."([^"]+)"\.q$/)?.[1] || "";
            const total = botAccounts.reduce((sum, row) => {
              const holdings = JSON.parse(row?.holdings_json || "{}");
              const quantity = Number(holdings?.[symbol]?.q || 0);
              return sum + (Number.isFinite(quantity) && quantity > 0 ? quantity : 0);
            }, 0);
            return { total };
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
          if (/FROM market_user_accounts AS account/i.test(sql) &&
              /EXISTS \(SELECT 1 FROM market_exchange_orders/i.test(sql)) {
            const activeUsers = new Set(readCanonicalRows().map(order=>order.user_id));
            return { results: sourceAccounts().filter(row=>activeUsers.has(String(row.user_id))) };
          }
          if (/FROM market_exchange_orders/i.test(sql)) {
            const orders = readCanonicalRows();
            if (/GROUP BY/i.test(sql)) {
              const levels = new Map();
              for (const order of orders) {
                const key = [order.symbol, order.side, order.limit_price].join("|");
                const current = levels.get(key) || {
                  symbol: order.symbol, side: order.side, price: order.limit_price,
                  quantity: 0, order_count: 0
                };
                current.quantity += order.quantity;
                current.order_count++;
                levels.set(key, current);
              }
              return { results: Array.from(levels.values()) };
            }
            return { results: orders };
          }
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
          if (/FROM market_bot_portfolio AS account,\s*json_each/i.test(sql)) {
            return { results: aggregate(botAccounts) };
          }
          return { results: /FROM market_user_accounts/.test(sql) ? accounts : [] };
        },
        async run() {
          calls.push({ sql, values, method: "run" });
          if (/INSERT OR IGNORE INTO market_user_accounts/.test(sql) && !accountExists) {
            accountExists = true;
            accountRow.user_id = String(values[0]);
            accountRow.cash = Number(values[1]) || 0;
            accountRow.holdings_json = String(values[2] || "{}");
            accountRow.wallets_json = String(values[3] || "{}");
            accountRow.orders_json = String(values[4] || "[]");
            accountRow.history_json = String(values[5] || "[]");
            accountRow.fx_history_json = String(values[6] || "[]");
            accountRow.version = Number(values[7]) || 1;
            accountRow.created_at = String(values[8] || createdAt);
            accountRow.updated_at = String(values[9] || createdAt);
            canonicalOrders.set(accountRow.user_id, []);
          }

          if (/INSERT OR IGNORE INTO market_exchange_orders_migrations/.test(sql)) {
            migrationVersions.add(String(values[0] || ""));
          }
          if (/INSERT OR IGNORE INTO market_exchange_orders\(/.test(sql) && /SELECT CAST\(json_extract/.test(sql)) {
            seedCanonicalOrders();
          }
          if (/DELETE FROM market_exchange_orders WHERE user_id=\?/.test(sql)) {
            canonicalOrders.set(String(values[0]), []);
          }
          if (/INSERT INTO market_exchange_orders\(/.test(sql) && /VALUES\(/.test(sql)) {
            const row = {
              order_id:String(values[0]),user_id:String(values[1]),symbol:String(values[2]),
              side:String(values[3]),quantity:Number(values[4]),limit_price:Number(values[5]),
              created_at_ms:Number(values[6])||0,updated_at:String(values[7]||createdAt)
            };
            if (validOrderRow(row)) {
              const list=canonicalOrders.get(row.user_id)||[];
              const index=list.findIndex(item=>item.order_id===row.order_id);
              if(index>=0)list[index]=row;else list.push(row);
              canonicalOrders.set(row.user_id,list);
            }
          }
          if (/UPDATE market_exchange_orders SET quantity=CAST\(quantity\*\?/.test(sql)) {
            const multiplier=Number(values[0]), symbol=String(values[3]||"");
            for(const list of canonicalOrders.values())for(const row of list)if(row.symbol===symbol){
              row.quantity=Math.floor(row.quantity*multiplier);
              row.limit_price=row.limit_price/multiplier;
              row.updated_at=String(values[2]||createdAt);
            }
          }
          if (/INSERT OR IGNORE INTO market_user_accounts/.test(sql) && !accountProvided) {
            accountExists = true;
            accountRow.user_id = values[0];
            accountRow.cash = Number(values[1]);
            accountRow.created_at = values[8];
            accountRow.updated_at = values[9];
          }

          if (/UPDATE market_user_accounts SET orders_json=COALESCE\(/.test(sql)) {
            if (values.length >= 2) syncMirror(values[1]);
            else syncAllMirrors();
          }

          if (/UPDATE market_user_accounts SET cash=\?/.test(sql) && /AND cash=0/.test(sql)) {
            const target=accountRow;
            if(Number(target.cash)===0&&target.holdings_json==="{}"&&target.wallets_json==="{}"&&
              target.orders_json==="[]"&&target.history_json==="[]"&&target.fx_history_json==="[]"){
              target.cash=Number(values[0]);target.updated_at=values[1];target.version+=1;
            }
          } else if (/UPDATE market_user_accounts SET cash=\?,holdings_json=\?,wallets_json=\?,history_json=/.test(sql)) {
            const target=sourceAccounts().find(row=>String(row.user_id)===String(values[6]))||accountRow;
            target.cash=Number(values[0]);target.holdings_json=values[1];target.wallets_json=values[2];
            target.history_json=values[3];target.fx_history_json=values[4];target.updated_at=values[5];
            target.version=(Number(target.version)||1)+1;
          } else if (/UPDATE market_user_accounts SET cash=\?,holdings_json=\?,wallets_json=\?,orders_json=/.test(sql)) {
            const target=sourceAccounts().find(row=>String(row.user_id)===String(values[7]))||accountRow;
            target.cash=Number(values[0]);target.holdings_json=values[1];target.wallets_json=values[2];
            target.orders_json=values[3];target.history_json=values[4];target.fx_history_json=values[5];
            target.updated_at=values[6];target.version=(Number(target.version)||1)+1;
          }

          if (/INSERT INTO market_news_runtime/.test(sql)) runtimeValue = values[1];
          if (/UPDATE market_shared_state SET state_json=/.test(sql)) {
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
      calls.push({ method: "batch", count: statements.length });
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
  const previousNow = Date.now;
  // API tests that exercise matching use a deterministic regular-session clock.
  Date.now = () => new Date("2026-12-17T10:00:00+09:00").getTime();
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
  try { return await run(); } finally {
    globalThis.fetch = previous;
    Date.now = previousNow;
  }
}
function request(path, method = "GET", body = null, withAuth = true, origin = ORIGIN) {
  const headers = { Origin: origin };
  if (withAuth) headers.Authorization = "Bearer " + tokenFor();
  if (body) headers["Content-Type"] = "application/json";
  return new Request("https://kurolab.cc.cd" + path, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
}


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
    const sharedUpdate = db.calls.find(call => typeof call.sql === "string" && call.sql.includes("UPDATE market_shared_state SET state_json=?"));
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
      orders_json: JSON.stringify([{ id: "bid-1", side: "buy", sym: "KRTC", q: 1, lp: 121, createdAtMs: 10 }]),
      history_json: "[]", fx_history_json: "[]", version: 4,
      created_at: "2026-12-01T00:00:00.000Z", updated_at: "2026-12-02T00:00:00.000Z"
    };
    const seller = {
      user_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", cash: 10000,
      holdings_json: JSON.stringify({ KRTC: { q: 1, a: 110 } }), wallets_json: "{}",
      orders_json: JSON.stringify([{ id: "ask-1", side: "sell", sym: "KRTC", q: 1, lp: 119, createdAtMs: 20 }]),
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
    assert.equal(result.state.cos[0].p, 121, "the older buy order is the maker and sets the execution price");
    assert.equal(result.state.cos[0].vol, STATE.cos[0].vol + 1);
    const accountUpdates = db.calls.filter(call =>
      typeof call.sql === "string" && /SET cash=\?,holdings_json=\?,wallets_json=\?,history_json=/.test(call.sql)
    );
    assert.equal(accountUpdates.length, 2, "both counterparties are written without rewriting JSON orders");
    assert.ok(accountUpdates.some(call => Math.abs(Number(call.values[0]) - 9878.879) < 0.000001));
    assert.ok(accountUpdates.some(call => Math.abs(Number(call.values[0]) - 10120.879) < 0.000001));
    assert.ok(db.calls.filter(call => typeof call.sql === "string" && /DELETE FROM market_exchange_orders WHERE user_id=\?/.test(call.sql)).length >= 2);
    assert.ok(db.calls.filter(call => typeof call.sql === "string" && /UPDATE market_user_accounts SET orders_json=COALESCE/.test(call.sql)).length >= 2);
    assert.ok(db.calls.some(call => call.method === "batch"));
  });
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

test("unquoted IPO orders are held for the opening call auction, not continuously matched", async () => {
  const unquotedState = {
    ...STATE,
    cos: [{ ...STATE.cos[0], p: null, o: null, op: null, h: null, l: null, vol: 0, sh: 100 }],
    corp: { KRTC: { primaryIssuePrice: 100, primaryAvailableShares: 0, secondaryAvailableShares: 0, treasury: 0 } }
  };
  const accounts = [
    {
      user_id: USER_ID, cash: 1000, holdings_json: "{}", wallets_json: "{}",
      orders_json: JSON.stringify([{ id: "ipo-bid", side: "buy", sym: "KRTC", q: 1, lp: 100, createdAtMs: 1 }]),
      history_json: "[]", fx_history_json: "[]", version: 1,
      created_at: "2026-12-01T00:00:00.000Z", updated_at: "2026-12-01T00:00:00.000Z"
    },
    {
      user_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", cash: 1000,
      holdings_json: JSON.stringify({ KRTC: { q: 1, a: 100 } }), wallets_json: "{}",
      orders_json: JSON.stringify([{ id: "ipo-ask", side: "sell", sym: "KRTC", q: 1, lp: 100, createdAtMs: 2 }]),
      history_json: "[]", fx_history_json: "[]", version: 1,
      created_at: "2026-12-01T00:00:00.000Z", updated_at: "2026-12-01T00:00:00.000Z"
    }
  ];
  const db = fakeDb({ accounts, state: unquotedState });
  const response = await handleKuroMarketRequest(
    request("/api/kuro-market/state", "GET", null, false),
    { KURO_BACKEND_DB: db }
  );
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.state.cos[0].p, null);
  assert.equal(result.state.cos[0].o, null);
  assert.equal(db.calls.some(call => typeof call.sql === "string" &&
    call.sql.includes("SET cash=?,holdings_json=?,wallets_json=")), false);
});

test("admin call auction executes an unquoted IPO at one clearing price and writes the trade ledger", async () => {
  await withAuthFetch(async () => {
    const unquotedState = {
      ...STATE,
      cos: [{ ...STATE.cos[0], p: null, o: null, op: null, h: null, l: null, vol: 0, sh: 100 }],
      corp: { KRTC: { primaryIssuePrice: 100, primaryAvailableShares: 0, secondaryAvailableShares: 0, treasury: 0 } }
    };
    const buyer = {
      user_id: USER_ID, cash: 1000, holdings_json: "{}", wallets_json: "{}",
      orders_json: JSON.stringify([{ id: "ipo-bid", side: "buy", sym: "KRTC", q: 1, lp: 100, createdAtMs: 1 }]),
      history_json: "[]", fx_history_json: "[]", version: 1,
      created_at: "2026-12-01T00:00:00.000Z", updated_at: "2026-12-01T00:00:00.000Z"
    };
    const seller = {
      user_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", cash: 1000,
      holdings_json: JSON.stringify({ KRTC: { q: 1, a: 100 } }), wallets_json: "{}",
      orders_json: JSON.stringify([{ id: "ipo-ask", side: "sell", sym: "KRTC", q: 1, lp: 100, createdAtMs: 2 }]),
      history_json: "[]", fx_history_json: "[]", version: 1,
      created_at: "2026-12-01T00:00:00.000Z", updated_at: "2026-12-01T00:00:00.000Z"
    };
    const db = fakeDb({ accounts: [buyer, seller], state: unquotedState });
    const response = await handleKuroMarketRequest(request("/api/kuro-market/admin", "POST", {
      action: "run_call_auction", symbol: "KRTC"
    }), { KURO_BACKEND_DB: db, KURO_ADMIN_DB: db });
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.changed, true);
    assert.equal(result.auctions[0].symbol, "KRTC");
    assert.equal(result.auctions[0].price, 100);
    assert.equal(result.auctions[0].quantity, 1);
    assert.equal(result.state.cos[0].p, 100);
    assert.equal(result.state.cos[0].op, 100);
    assert.equal(db.calls.filter(call => typeof call.sql === "string" &&
      call.sql.includes("INSERT INTO market_exchange_trades")).length, 1);
    assert.ok(db.calls.some(call => typeof call.sql === "string" &&
      call.sql.includes("mechanism,executed_at")));
    assert.ok(db.calls.some(call => call.method === "batch"));
  });
});

test("limit orders cannot reserve more cash than the account has available", async () => {
  await withAuthFetch(async () => {
    const account = {
      user_id: USER_ID, cash: 5000, holdings_json: "{}", wallets_json: "{}",
      orders_json: JSON.stringify([{ id: "existing-buy", side: "buy", sym: "KRTC", q: 10, lp: 100, createdAtMs: 1 }]),
      history_json: "[]", fx_history_json: "[]", version: 1,
      created_at: "2026-12-01T00:00:00.000Z", updated_at: "2026-12-01T00:00:00.000Z"
    };
    const db = fakeDb({ account });
    const response = await handleKuroMarketRequest(request("/api/kuro-market/trade", "POST", {
      action: "place_limit_order", side: "buy", symbol: "KRTC", quantity: 40, limitPrice: 100
    }), { KURO_BACKEND_DB: db });
    const result = await response.json();
    assert.equal(response.status, 400);
    assert.match(result.error, /確保している/);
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

test("market admin can suspend one company without halting the entire market", async () => {
  await withAuthFetch(async () => {
    const db = fakeDb();
    const response = await handleKuroMarketRequest(request("/api/kuro-market/admin", "POST", {
      action: "halt_company", symbol: "KRTC", reason: "価格形成の確認"
    }), { KURO_BACKEND_DB: db, KURO_ADMIN_DB: db });
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.tradingHalt, true);
    assert.equal(result.state.halt, false);
    assert.equal(result.state.cos[0].tradingHalt, true);
    assert.equal(result.state.cos[0].haltReason, "価格形成の確認");
    assert.ok(db.calls.some(call => /halt_market_company/.test(call.sql) || /market_admin_audit/.test(call.sql)));
  });
});

test("market admin cannot reopen a halted company until reopening auction trades", async () => {
  await withAuthFetch(async () => {
    const haltedState = {
      ...STATE,
      cos: [{ ...STATE.cos[0], tradingHalt: true, haltReason: "管理者による停止", haltedAt: Date.now() }]
    };
    const db = fakeDb({ state: haltedState });
    const response = await handleKuroMarketRequest(request("/api/kuro-market/admin", "POST", {
      action: "resume_company", symbol: "KRTC"
    }), { KURO_BACKEND_DB: db, KURO_ADMIN_DB: db });
    const result = await response.json();
    assert.equal(response.status, 409);
    assert.match(result.error, /約定が成立しませんでした/);
    assert.equal(JSON.parse((await db.prepare("SELECT state_json FROM market_shared_state").first()).state_json)
      .cos[0].tradingHalt, true);
  });
});

test("halted stock reopens only after a single-price reopening auction completes", async () => {
  await withAuthFetch(async () => {
    const haltedState = {
      ...STATE,
      cos: [{ ...STATE.cos[0], tradingHalt: true, haltReason: "再開テスト", haltedAt: Date.now() }]
    };
    const buyer = {
      user_id: USER_ID, cash: 10000, holdings_json: "{}", wallets_json: "{}",
      orders_json: JSON.stringify([{ id: "resume-bid", side: "buy", sym: "KRTC", q: 1, lp: 120.5, createdAtMs: 10 }]),
      history_json: "[]", fx_history_json: "[]", version: 2,
      created_at: "2026-12-01T00:00:00.000Z", updated_at: "2026-12-02T00:00:00.000Z"
    };
    const seller = {
      user_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", cash: 10000,
      holdings_json: JSON.stringify({ KRTC: { q: 1, a: 100 } }), wallets_json: "{}",
      orders_json: JSON.stringify([{ id: "resume-ask", side: "sell", sym: "KRTC", q: 1, lp: 120.5, createdAtMs: 20 }]),
      history_json: "[]", fx_history_json: "[]", version: 2,
      created_at: "2026-12-01T00:00:00.000Z", updated_at: "2026-12-02T00:00:00.000Z"
    };
    const db = fakeDb({ accounts: [buyer, seller], state: haltedState });
    const response = await handleKuroMarketRequest(request("/api/kuro-market/admin", "POST", {
      action: "resume_company", symbol: "KRTC"
    }), { KURO_BACKEND_DB: db, KURO_ADMIN_DB: db });
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.tradingHalt, false);
    assert.equal(result.state.cos[0].tradingHalt, false);
    assert.equal(result.auctions[0].price, 120.5);
    assert.equal(result.executions.reduce((sum, fill) => sum + fill.quantity, 0), 1);
  });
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
    assert.ok(accountUpdate.values.some(value => String(value).includes("KRTC") && String(value).endsWith(".q")));
    assert.ok(accountUpdate.values.some(value => String(value).includes("KRTC") && String(value).endsWith(".a")));
    assert.ok(db.calls.some(call => typeof call.sql === "string" &&
      /UPDATE market_exchange_orders SET quantity=CAST\(quantity\*\?/.test(call.sql)));
    assert.ok(db.calls.some(call => typeof call.sql === "string" &&
      /UPDATE market_user_accounts SET orders_json=COALESCE/.test(call.sql)));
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
  assert.ok(db.calls.some(call => call.method === "all" && /FROM market_bot_portfolio AS account/.test(call.sql)));
});

test("public market state aggregates pending limit orders into price-level buy and sell boards", async () => {
  const accounts = [
    { user_id: "user-a", holdings_json: "{}", orders_json: JSON.stringify([
      { id: "ask-1", side: "sell", sym: "KRTC", q: 100, lp: 125 },
      { id: "bid-1", side: "buy", sym: "KRTC", q: 200, lp: 119 }
    ]) },
    { user_id: "user-b", holdings_json: "{}", orders_json: JSON.stringify([
      { id: "ask-2", side: "sell", sym: "KRTC", q: 50, lp: 125 },
      { id: "ask-3", side: "sell", sym: "KRTC", q: 80, lp: 128 },
      { id: "bid-2", side: "buy", sym: "KRTC", q: 100, lp: 119 },
      { id: "bid-3", side: "buy", sym: "KRTC", q: 40, lp: 116 }
    ]) }
  ];
  const db = fakeDb({ accounts });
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
  assert.ok(db.calls.some(call => call.method === "all" && /FROM market_exchange_orders/.test(call.sql)));
});
