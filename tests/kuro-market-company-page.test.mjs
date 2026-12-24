import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ChartCore from "../market/chart-core.js";

const html = readFileSync(new URL("../market/company.html", import.meta.url), "utf8");
const marketHtml = readFileSync(new URL("../market/index.html", import.meta.url), "utf8");
const marketAdminHtml = readFileSync(new URL("../market/admin.html", import.meta.url), "utf8");
const publicStoreSource = readFileSync(new URL("../kuro-store-public.js", import.meta.url), "utf8");
const industryOptionsSource = readFileSync(new URL("../market/industry-options.js", import.meta.url), "utf8");
const worker = readFileSync(new URL("../kuro-market-d1.js", import.meta.url), "utf8");
const marketDataSource = readFileSync(new URL("../market/market-data.js", import.meta.url), "utf8");
const workerEntrySource = readFileSync(new URL("../worker.js", import.meta.url), "utf8");
const marketTursoSource = readFileSync(new URL("../kuro-market-turso.js", import.meta.url), "utf8");
const earningsHtml = readFileSync(new URL("../market/earnings.html", import.meta.url), "utf8");

function functionSource(source, name, nextName) {
  const start = source.indexOf(`function ${name}(`);
  const end = source.indexOf(`function ${nextName}(`, start + 1);
  assert.notEqual(start, -1, `${name} exists`);
  assert.notEqual(end, -1, `${nextName} exists after ${name}`);
  return source.slice(start, end);
}

function workerFunction(name, nextName) {
  const start = worker.indexOf(`function ${name}(`);
  const end = worker.indexOf(`async function ${nextName}(`, start + 1);
  assert.notEqual(start, -1, `${name} exists in Worker`);
  assert.notEqual(end, -1, `${nextName} exists after ${name}`);
  return worker.slice(start, end);
}

test("company industry fields use a shared categorized list of 150+ options and preserve legacy values", () => {
  const sandbox = { window: {} };
  assert.doesNotThrow(() => new vm.Script(industryOptionsSource));
  vm.runInNewContext(industryOptionsSource, sandbox);
  const industries = sandbox.window.KuroMarketIndustryOptions;
  assert.ok(industries.count >= 150, `expected at least 150 industries, got ${industries.count}`);
  assert.ok(industries.groups.length >= 8);
  assert.ok(industries.groups.some(group => group.items.includes("半導体")));
  assert.ok(industries.groups.some(group => group.items.includes("ゲーム")));
  assert.ok(industries.groups.some(group => group.items.includes("農業")));
  assert.ok(industries.groups.some(group => group.items.includes("医薬品")));

  const known = industries.select("industry", "ゲーム");
  assert.ok(known.includes('<optgroup label="IT・通信・デジタル">'));
  assert.ok(known.includes('<option value="ゲーム" selected>ゲーム</option>'));
  const legacy = industries.select("industry", "旧業種");
  assert.ok(legacy.includes("現在の業種：旧業種"));
  const escaped = industries.select("industry", '<img src=x>');
  assert.ok(escaped.includes("&lt;img src=x&gt;"));
  assert.ok(!escaped.includes("<img src=x>"));

  for (const page of [html, marketAdminHtml]) {
    assert.ok(page.includes("industry-options.js?v=20261217-industry-options1"));
  }
  assert.ok(html.includes("KuroMarketIndustryOptions.select('nf_s','その他')"));
  assert.ok(html.includes("infoField('業種','i_sec',c.sec,'industry')"));
  assert.ok(html.includes("type==='industry'?window.KuroMarketIndustryOptions.select"));
  assert.ok(marketAdminHtml.includes("KuroMarketIndustryOptions.select('ac','その他')"));
  assert.ok(marketAdminHtml.includes("KuroMarketIndustryOptions.select('dr_c'"));
  assert.ok(marketAdminHtml.includes("現在の業種：'+currentSector"));
});

test("company page inline JavaScript parses and loads the shared chart core", () => {
  assert.match(html, /chart-core\.js\?v=20261223-chart-integrity2/);
  assert.match(html, /const ChartCore=window\.KuroMarketChartCore/);
  const scripts = [...html.matchAll(/<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi)]
    .map(match => match[1])
    .filter(source => source.trim());
  assert.ok(scripts.length > 0, "inline scripts exist");
  scripts.forEach((source, index) => {
    assert.doesNotThrow(() => new vm.Script(source, { filename: `company-inline-${index}.js` }));
  });
});

test("company GET requests are deduplicated and retry one transient 409 conflict", () => {
  assert.match(html, /const companyReadRequests=new Map\(\)/);
  assert.match(html, /companyReadRequests\.has\(requestKey\)/);
  assert.match(html, /companyReadRequests\.set\(requestKey,task\)/);
  assert.match(html, /requestMethod==="GET"\?2:1/);
  assert.match(html, /response\.status!==409/);
  assert.match(html, /setTimeout\(resolve,180\)/);
  assert.match(html, /finally\{if\(companyReadRequests\.get\(requestKey\)===task\)companyReadRequests\.delete\(requestKey\);\}/);
});

test("company ticker code can be changed from company information settings", () => {
  assert.match(html, /企業認識番号（変更不可）/);
  assert.match(html, /c\.companyId/);
  assert.match(html, /id="i_symbol"/);
  assert.match(html, /銘柄コードを変更/);
  assert.match(html, /async function saveCompanySymbol\(\)/);
  assert.match(html, /action:'rename_symbol'/);
  assert.match(worker, /body\.action === "rename_symbol"/);
  assert.match(worker, /market_company_sessions/);
  assert.match(worker, /market_bot_trades/);
  assert.match(worker, /market_shop_company_sales/);
});

test("company console serializes saves to avoid stale config-version conflicts", () => {
  assert.match(html, /companySaveQueue=Promise\.resolve\(\)/);
  const start = html.indexOf("async function save(s,a){");
  const end = html.indexOf("\nfunction addLog(a){", start);
  assert.ok(start >= 0 && end > start);
  const saveSource = html.slice(start, end);
  assert.match(saveSource, /companySaveQueue\.then\(perform,perform\)/);
  assert.match(saveSource, /marketSharedVersion/);
});

test("company ID is restored from the server-owned record during profile saves", () => {
  const source = functionSource(worker, "mergeCompanyScopedState", "validateCompanyState");
  const sandbox = {};
  vm.runInNewContext(source + "; this.mergeCompanyScopedState = mergeCompanyScopedState;", sandbox);
  const current = {
    cos: [{ s: "AB", n: "Old name", sec: "Technology", sh: 1000, companyId: "KCO-000123" }],
    corp: { AB: {
      companyId: "KCO-000123", cash: 100, treasury: 0, auth: 4000,
      primaryAvailableShares: 0, secondaryAvailableShares: 0,
      primaryIssueLots: [], primaryIssuePrice: 10, fin: [], business: { offers: [] }
    } },
    priceHistory: {}
  };
  const submitted = {
    cos: [{ s: "AB", n: "New name", sec: "Technology", sh: 1000 }],
    corp: { AB: {
      companyId: "KCO-999999", cash: 999, treasury: 9, auth: 4000,
      primaryAvailableShares: 9, secondaryAvailableShares: 0,
      primaryIssueLots: [], primaryIssuePrice: 10, fin: [], business: { offers: [] }
    } }
  };
  const merged = sandbox.mergeCompanyScopedState(submitted, current, "AB");
  assert.equal(merged.cos[0].companyId, "KCO-000123");
  assert.equal(merged.corp.AB.companyId, "KCO-000123");
  assert.equal(merged.corp.AB.cash, 100);
  assert.equal(merged.corp.AB.treasury, 0);
});

test("company information and policy fields have independent save actions", () => {
  for (const id of ["i_legal", "i_ceo", "i_found", "i_hq", "i_sec", "i_url", "i_biz"]) {
    assert.match(html, new RegExp(id + ":\\["));
  }
  for (const id of ["p_vis", "p_mid", "p_ret", "p_div", "p_pay"]) {
    assert.match(html, new RegExp(id + ":\\["));
  }
  assert.match(functionSource(html, "saveInfoField", "savePolicyField"), /k\.info\[key\]=value/);
  assert.match(functionSource(html, "savePolicyField", "saveInfo"), /k\.policy\[key\]=value/);
});

test("changing the formal company name also updates the market listing name", () => {
  const source = functionSource(html, "saveInfoField", "savePolicyField");
  assert.match(source, /if\(key==='legal'\)co\.n=value/);
  assert.match(worker, /n: submittedCompany\.n/);
  assert.match(marketHtml, /S\.cos\.map\(c=>sp\([^\n]*c\.n/);
});

test("company Worker validates only company core fields that actually changed", () => {
  const source = workerFunction("validateCompanyState", "handleKuroMarketCompanyRequest");
  assert.match(source, /!equalValue\(before\?\.n, after\?\.n\)/);
  assert.match(source, /!equalValue\(before\?\.sec, after\?\.sec\)/);
  assert.match(source, /!equalValue\(before\?\.sh, after\?\.sh\)/);

  const sandbox = {
    equalValue: (left, right) => JSON.stringify(left ?? null) === JSON.stringify(right ?? null)
  };
  vm.runInNewContext(`${source}; this.validateCompanyState = validateCompanyState;`, sandbox);
  const current = {
    cos: [{ s: "AB", n: "", sec: "", sh: 0 }],
    corp: { AB: {
      cash: 0, treasury: 0, auth: 0,
      info: { emp: 0 }, policy: { payout: 0 }, fin: [], ir: [], log: []
    } },
    fx: [], news: [], newsArticles: [], newsSettings: {}, notice: null,
    halt: false, peg: { c: "USD", n: 1 }, fxUpdatedAt: 0
  };
  const next = structuredClone(current);
  next.corp.AB.info.ceo = "新しい代表者";
  assert.doesNotThrow(() => sandbox.validateCompanyState(next, current, "AB"));
});

test("company Worker still rejects an invalid company-sector change", () => {
  const source = workerFunction("validateCompanyState", "handleKuroMarketCompanyRequest");
  const sandbox = {
    equalValue: (left, right) => JSON.stringify(left ?? null) === JSON.stringify(right ?? null)
  };
  vm.runInNewContext(`${source}; this.validateCompanyState = validateCompanyState;`, sandbox);
  const current = {
    cos: [{ s: "AB", n: "Company", sec: "Technology", sh: 1000 }],
    corp: { AB: {
      cash: 0, treasury: 0, auth: 1000,
      info: { emp: 0 }, policy: { payout: 0 }, fin: [], ir: [], log: []
    } },
    fx: [], news: [], newsArticles: [], newsSettings: {}, notice: null,
    halt: false, peg: { c: "USD", n: 1 }, fxUpdatedAt: 0
  };
  const next = structuredClone(current);
  next.cos[0].sec = "";
  assert.throws(() => sandbox.validateCompanyState(next, current, "AB"), /変更後の業種/);
});

test("company saves merge only own company data and preserve market-wide settings", () => {
  const source = workerFunction("mergeCompanyScopedState", "handleKuroMarketCompanyRequest");
  const sandbox = {};
  vm.runInNewContext(`${source}; this.mergeCompanyScopedState = mergeCompanyScopedState;`, sandbox);
  const current = {
    cos: [
      { s: "AB", n: "Old", sec: "Tech", sh: 1000, p: 20 },
      { s: "CD", n: "Other", sec: "Finance", sh: 2000, p: 30 }
    ],
    corp: {
      AB: {
        cash: 500, treasury: 20, auth: 5000,
        info: { emp: 5 }, policy: { vision: "old" },
        business: { totalRevenue: 900, shopRevenue: 300, shopSales: 12, offers: [] },
        fin: [{ id: "existing-statement", q: "2026 Q1", rev: 100, op: 20, net: 10, source: "company-declaration", verified: false }]
      },
      CD: { info: { emp: 9 } }
    },
    fx: [{ pair: "USDJPY", rate: 150 }],
    news: [["today", "market-wide news"]],
    newsSettings: { enabled: true },
    halt: false,
    priceHistory: { AB: [1, 2] }
  };
  const submitted = structuredClone(current);
  submitted.cos[0].n = "New";
  submitted.cos[0].sec = "New sector";
  submitted.cos[0].sh = 1200;
  submitted.cos[1].n = "Tampered";
  submitted.fx = [];
  submitted.news = [];
  submitted.newsSettings = {};
  submitted.halt = true;
  submitted.corp.AB.info.emp = 12;
  submitted.corp.AB.policy.vision = "new";
  submitted.corp.AB.cash = 999999999;
  submitted.corp.AB.treasury = 999;
  submitted.corp.AB.business.shopRevenue = 999999999;
  submitted.corp.AB.business.shopSales = 999999;
  submitted.corp.AB.fin = [{ id: "forged", q: "2026 Q2", rev: 999999999, op: 999999999, net: 999999999, source: "manual", verified: true }];
  submitted.corp.CD.info.emp = 999;
  const merged = sandbox.mergeCompanyScopedState(submitted, current, "AB");
  assert.equal(merged.cos[0].n, "New");
  assert.equal(merged.cos[0].sec, "New sector");
  assert.equal(merged.cos[0].sh, 1200);
  assert.equal(merged.cos[1].n, "Other");
  assert.equal(merged.corp.AB.info.emp, 12);
  assert.equal(merged.corp.AB.policy.vision, "new");
  assert.equal(merged.corp.AB.cash, 500, "company console cannot forge company cash");
  assert.equal(merged.corp.AB.treasury, 20, "company console cannot forge treasury shares");
  assert.equal(merged.corp.AB.business.shopRevenue, 300, "company console cannot forge shop revenue");
  assert.equal(merged.corp.AB.business.shopSales, 12, "company console cannot forge shop sales count");
  assert.deepEqual(JSON.parse(JSON.stringify(merged.corp.AB.fin)), JSON.parse(JSON.stringify(current.corp.AB.fin)), "company console cannot alter the append-only earnings history");
  assert.equal(merged.corp.CD.info.emp, 9);
  assert.equal(JSON.stringify(merged.fx), JSON.stringify(current.fx));
  assert.equal(JSON.stringify(merged.news), JSON.stringify(current.news));
  assert.equal(JSON.stringify(merged.newsSettings), JSON.stringify(current.newsSettings));
  assert.equal(merged.halt, false);
  assert.equal(JSON.stringify(merged.priceHistory), JSON.stringify(current.priceHistory));
});

test("company state validation rejects direct cash and treasury balance changes", () => {
  const source = workerFunction("validateCompanyState", "handleKuroMarketCompanyRequest");
  const sandbox = {
    equalValue: (left, right) => JSON.stringify(left ?? null) === JSON.stringify(right ?? null)
  };
  vm.runInNewContext(`${source}; this.validateCompanyState = validateCompanyState;`, sandbox);
  const current = {
    cos: [{ s: "AB", n: "Company", sec: "Technology", sh: 1000 }],
    corp: { AB: {
      cash: 500, treasury: 20, auth: 5000,
      info: { emp: 5 }, policy: { payout: 0 }, fin: [], ir: [], log: [],
      business: { offers: [] }
    } },
    fx: [], news: [], newsArticles: [], newsSettings: {}, notice: null,
    halt: false, peg: { c: "USD", n: 1 }, fxUpdatedAt: 0
  };
  for (const [key, value] of [["cash", 999999], ["treasury", 999]]) {
    const next = structuredClone(current);
    next.corp.AB[key] = value;
    assert.throws(() => sandbox.validateCompanyState(next, current, "AB"), /会社資金・自己株式/);
  }
});

test("company state validation rejects editing or deleting a registered earnings statement", () => {
  const source = workerFunction("validateCompanyState", "handleKuroMarketCompanyRequest");
  const sandbox = {
    equalValue: (left, right) => JSON.stringify(left ?? null) === JSON.stringify(right ?? null)
  };
  vm.runInNewContext(`${source}; this.validateCompanyState = validateCompanyState;`, sandbox);
  const current = {
    cos: [{ s: "AB", n: "Company", sec: "Technology", sh: 1000 }],
    corp: { AB: {
      cash: 500, treasury: 0, auth: 5000,
      info: { emp: 5 }, policy: { payout: 0 },
      fin: [{ id: "s1", q: "2026 Q1", rev: 100, op: 20, net: 10, source: "company-declaration", verified: false }],
      ir: [], log: [], business: { offers: [] }
    } },
    fx: [], news: [], newsArticles: [], newsSettings: {}, notice: null,
    halt: false, peg: { c: "USD", n: 1 }, fxUpdatedAt: 0
  };
  for (const mutate of [
    next => { next.corp.AB.fin[0].rev = 999999; },
    next => { next.corp.AB.fin = []; },
    next => { next.corp.AB.fin.push({ q: "fake", rev: 1e12, verified: true }); }
  ]) {
    const next = structuredClone(current);
    mutate(next);
    assert.throws(() => sandbox.validateCompanyState(next, current, "AB"), /決算履歴/);
  }
});

test("company earnings statements are server-created, explicitly unverified, and append-only", () => {
  const start = worker.indexOf("function createCompanyEarningsStatement(");
  const end = worker.indexOf("function mergeCompanyScopedState(", start + 1);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const source = worker.slice(start, end);
  const sandbox = { crypto: { randomUUID: () => "server-generated-id" } };
  vm.runInNewContext(`${source}; this.createCompanyEarningsStatement = createCompanyEarningsStatement;`, sandbox);
  const corp = { fin: [{ id: "old", q: "2026 Q1" }], log: [] };
  const payload = {
    periodType: "1week", periodKind: "regular",
    periodStart: "2026-12-12", periodEnd: "2026-12-18",
    revenue: 1200, operatingProfit: 180, netProfit: 90,
    source: "verified-ledger", verified: true
  };
  const record = sandbox.createCompanyEarningsStatement(corp, payload, "AB", "2026-12-18T00:00:00.000Z");
  assert.equal(record.id, "server-generated-id");
  assert.equal(record.rev, 1200);
  assert.equal(record.op, 180);
  assert.equal(record.net, 90);
  assert.equal(record.source, "company-declaration");
  assert.equal(record.verified, false);
  assert.equal(record.verificationStatus, "unverified");
  assert.equal(record.periodType, "1week");
  assert.equal(record.periodKind, "regular");
  assert.equal(record.periodStart, "2026-12-12");
  assert.equal(record.periodEnd, "2026-12-18");
  assert.equal(corp.fin.length, 2);
  assert.equal(corp.fin[0].id, "server-generated-id");
  assert.equal(corp.fin[1].id, "old");
  assert.throws(() => sandbox.createCompanyEarningsStatement(corp, {
    ...payload, periodStart: "2026-12-11", revenue: -1
  }, "AB", "2026-12-18T00:00:00.000Z"), /期間/);
  assert.throws(() => sandbox.createCompanyEarningsStatement(corp, {
    ...payload, periodEnd: "2026-12-19"
  }, "AB", "2026-12-18T00:00:00.000Z"), /期間/);
  assert.throws(() => sandbox.createCompanyEarningsStatement(corp, {
    ...payload, periodType: "custom", periodStart: "2025-12-17"
  }, "AB", "2026-12-18T00:00:00.000Z"), /366日/);
  assert.throws(() => sandbox.createCompanyEarningsStatement(corp, payload, "AB", "2026-12-18T00:00:00.000Z"), /同じ期間/);
  const correction = sandbox.createCompanyEarningsStatement(corp, {
    ...payload, periodKind: "correction", correctionOf: record.id,
    revenue: 1250, operatingProfit: 185, netProfit: 95
  }, "AB", "2026-12-18T00:00:00.000Z");
  assert.equal(correction.correctsRecordId, record.id);
  assert.equal(corp.fin.length, 3);
  const fullCorp = { fin: Array.from({ length: 40 }, (_, i) => ({ id: String(i) })) };
  assert.throws(() => sandbox.createCompanyEarningsStatement(fullCorp, {
    ...payload, periodStart: "2026-12-12", periodEnd: "2026-12-18"
  }, "AB", "2026-12-18T00:00:00.000Z"), /40件/);
});

test("company earnings registration uses the dedicated API, auto-calculates amounts, and preserves append-only records", () => {
  const start = html.indexOf("function addFin()");
  const end = html.indexOf("function postIr()", start + 1);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const source = html.slice(start, end);
  assert.match(source, /action:'earnings_register'/);
  assert.match(source, /periodType,periodKind,periodStart,periodEnd/);
  assert.match(source, /correctionOf/);
  assert.doesNotMatch(source, /k\.fin\.(?:unshift|splice)|s\.news\.unshift/);
  const registerStart = source.indexOf("action:'earnings_register'");
  const registerEnd = source.indexOf("});", registerStart);
  assert.doesNotMatch(source.slice(registerStart, registerEnd), /\b(revenue|operatingProfit|netProfit)\s*:/);
  assert.doesNotMatch(html, /function delFin\(/);
  assert.match(html, /verified===true&&x\?\.source==='verified-ledger'/);
  assert.match(html, /企業申告・未検証/);
  assert.match(html, /id="f_period_type"/);
  assert.match(html, /id="f_start" type="date"/);
  assert.match(html, /id="f_end" type="date"/);
  assert.doesNotMatch(html, /id="f_start"[^>]*readonly/i);
  assert.match(html, /updateFinPeriodControls\(&quot;start&quot;\)/);
  assert.match(html, /id="f_preview_status"/);
  assert.match(html, /action:'earnings_preview'/);
  assert.match(html, /id="f_kind"/);
  assert.match(html, /function updateFinPeriodControls\(/);
  assert.match(html, /同じ期間の決算が登録済みです/);
  assert.doesNotMatch(html, /id="f_[ron]"/);
  assert.match(worker, /body\.action === "earnings_preview"/);
  assert.match(worker, /calculateCompanyEarningsFromLedger/);
});

test("market page inline JavaScript parses and lists issued shares and market capitalization", () => {
  const scripts = [...marketHtml.matchAll(/<script(?![^>]*src)[^>]*>([\s\S]*?)<\/script>/gi)]
    .map(match => match[1])
    .filter(source => source.trim());
  assert.ok(scripts.length > 0, "market inline scripts exist");
  scripts.forEach((source, index) => {
    assert.doesNotThrow(() => new vm.Script(source, { filename: `market-inline-${index}.js` }));
  });
  assert.ok(marketHtml.includes("<th>発行済株式数</th>"));
  assert.ok(marketHtml.includes("<th>時価総額</th>"));
  assert.ok(marketHtml.includes("f(shares,0)+' 株'"));
  assert.ok(marketHtml.includes("最良売気配（売り最安値）"));
  assert.ok(marketHtml.includes("最良買気配（買い最高値）"));
  assert.ok(marketHtml.includes("スプレッド"));
  assert.ok(marketHtml.includes("買い数量比率"));
  assert.ok(marketHtml.includes("売累計"));
  assert.ok(marketHtml.includes("買累計"));
  assert.ok(marketHtml.includes("function mTradeHistory(c)"));
  assert.ok(marketHtml.includes("約定時刻"));
  assert.ok(marketHtml.includes("保存履歴VWAP（最大500件）"));
  assert.ok(marketHtml.includes("$('trd').innerHTML=mTradeHistory(c)"));
});

test("company share issuance updates the market listing data and news", () => {
  const start = worker.indexOf("function applyCompanyShareIssue(");
  const end = worker.indexOf("function mergeCompanyScopedState(", start + 1);
  assert.notEqual(start, -1, "share-issue helper exists");
  assert.notEqual(end, -1, "company merge helper follows share-issue helper");
  const source = worker.slice(start, end);
  const sandbox = {};
  vm.runInNewContext(`${source}; this.applyCompanyShareIssue = applyCompanyShareIssue;`, sandbox);
  const state = {
    cos: [{ s: "AB", n: "Alpha", p: 25, sh: 1000 }],
    corp: { AB: { cash: 500, auth: 5000, treasury: 10, log: [] } },
    news: [["本日", "既存ニュース"]]
  };
  const result = sandbox.applyCompanyShareIssue(state, "AB", 2000, 30, "2026/12/11 19:00");
  assert.equal(result.previousShares, 1000);
  assert.equal(result.issuedShares, 3000);
  assert.equal(result.proceeds, 0, "issuing shares does not immediately fund the company");
  assert.equal(result.cashReceived, 0);
  assert.equal(result.potentialProceeds, 60000);
  assert.equal(state.cos[0].sh, 3000);
  assert.equal(state.cos[0].p, 25, "issue price does not force a market quote change");
  assert.equal(state.corp.AB.cash, 500, "company cash remains unchanged until first purchase");
  assert.equal(state.corp.AB.primaryAvailableShares, 2000);
  assert.equal(state.corp.AB.secondaryAvailableShares, undefined,
    "legacy market float is initialized later from shared account holdings");
  assert.equal(state.corp.AB.treasury, 10);
  assert.match(state.news[0][1], /新株 2,000 株/);
  assert.match(state.corp.AB.log[0].a, /新株発行/);
  assert.equal(state.cos[0].p * state.cos[0].sh, 75000, "market capitalization recalculates from live price and issued shares");
  const unpriced = {
    cos: [{ s: "CD", n: "NewCo", p: null, o: null, op: null, h: null, l: null, sh: 0 }],
    corp: { CD: { cash: 0, auth: 10000, log: [] } },
    news: []
  };
  sandbox.applyCompanyShareIssue(unpriced, "CD", 1000, 12.5, "2026/12/11 19:10");
  for (const key of ["p", "o", "op", "h", "l"]) assert.equal(unpriced.cos[0][key], null, key + " stays unquoted until a real execution");
  assert.equal(unpriced.corp.CD.primaryAvailableShares, 1000);
  assert.equal(unpriced.corp.CD.primaryIssueLots[0].price, 12.5);
  assert.throws(
    () => sandbox.applyCompanyShareIssue(state, "AB", 3000, 30, "test"),
    error => error.status === 400
  );
});

test("company share issue form calls the atomic market API", () => {
  const source = functionSource(html, "raise", "buyback");
  assert.match(source, /action:'issue'/);
  assert.match(source, /quantity:q,price:pr/);
  assert.match(source, /go\(\{title:'新株を発行します'/);
  assert.match(source, /authorizedShareLimit\(c,k\)/);
  assert.match(html, /function authorizedShareLimit\(company,corp\)/);
  assert.match(html, /k\.auth=authorizedShareLimit\(c,k\)/);
  assert.match(html, /function defaultCompanyIssuePrice\(company,corp\)/);
  assert.match(source, /発行時の会社入金：0 KCO/);
  assert.match(source, /初めて購入した時点で/);
  assert.match(source, /会社への入金は購入成立時に反映/);
});

test("legacy company share limits fall back to the company-creation authorization rule", () => {
  const helperStart = html.indexOf("function authorizedShareLimit(");
  const helperEnd = html.indexOf("function ens(", helperStart + 1);
  assert.ok(helperStart >= 0 && helperEnd > helperStart);
  const helper = html.slice(helperStart, helperEnd);
  const sandbox = {};
  vm.runInNewContext(helper + "; this.authorizedShareLimit=authorizedShareLimit;", sandbox);
  assert.equal(sandbox.authorizedShareLimit({ sh: 1000 }, { auth: 0 }), 1000000);
  assert.equal(sandbox.authorizedShareLimit({ sh: 300000 }, {}), 1200000);
  assert.equal(sandbox.authorizedShareLimit({ sh: 1000 }, { auth: 5000 }), 5000);
  assert.equal(sandbox.authorizedShareLimit({ sh: 1000 }, { auth: 500 }), 1000000);
});

test("new share issue confirmation can use the prior offer price when the stock has no market quote", () => {
  const start = html.indexOf("function defaultCompanyIssuePrice(");
  const end = html.indexOf("function ens(", start + 1);
  assert.ok(start >= 0 && end > start);
  const source = html.slice(start, end);
  const sandbox = {};
  vm.runInNewContext(source + "; this.defaultCompanyIssuePrice=defaultCompanyIssuePrice;", sandbox);
  assert.equal(sandbox.defaultCompanyIssuePrice({ p: 150 }, { primaryIssuePrice: 100 }), 150);
  assert.equal(sandbox.defaultCompanyIssuePrice({ p: null }, { primaryIssuePrice: 100 }), 100);
  assert.ok(Number.isNaN(sandbox.defaultCompanyIssuePrice({ p: null }, {})));
});

test("company console exposes an API-backed cancellation form for unsold new shares", () => {
  assert.ok(html.includes("未購入の新株を取り消す"));
  assert.ok(html.includes('id="pi_cancel_q"'));
  const source = functionSource(html, "cancelPrimaryIssue", "buyback");
  assert.match(source, /action:'cancel_primary_issue'/);
  assert.match(source, /primaryAvailableShares/);
  assert.match(worker, /body\.action === "cancel_primary_issue"/);
});

test("ordinary company saves update only the selected company without scanning shareholder accounts", () => {
  const route = workerFunction("handleKuroMarketCompanyRequest", "ensureCompanyWorkSchema");
  assert.match(route, /if \(body\.action === "save"\)\s*\{\s*return await handleKuroMarketCompanyStateSave\(db, auth, symbol, body, origin\);/);
  const save = workerFunction("handleKuroMarketCompanyStateSave", "handleKuroMarketCompanyRequest");
  assert.match(save, /json_extract\(state_json,'\$\.cos'\)/);
  assert.match(save, /json_extract\(state_json,'\$\.corp\.' \|\| \?\)/);
  assert.match(save, /Number\(body\?\.configVersion\)/);
  assert.match(save, /json_set\(state_json/);
  assert.match(save, /AND config_version=\?/);
  assert.doesNotMatch(save, /marketAccountAll\(db\)/);
  assert.doesNotMatch(save, /sharedStateForClient\(await getSharedRow\(db\)\)/);
  const validation = workerFunction("validateCompanyState", "handleKuroMarketCompanyRequest");
  assert.match(validation, /発行済株式数は株式管理の専用操作/);
  assert.match(validation, /if \(!equalValue\(before\?\.sh, after\?\.sh\)\)/);
});

test("company state validation rejects direct issued-share count changes", () => {
  const source = workerFunction("validateCompanyState", "handleKuroMarketCompanyRequest");
  const sandbox = {
    equalValue: (left, right) => JSON.stringify(left ?? null) === JSON.stringify(right ?? null)
  };
  vm.runInNewContext(`${source}; this.validateCompanyState = validateCompanyState;`, sandbox);
  const current = {
    cos: [{ s: "AB", n: "Company", sec: "Technology", sh: 1000 }],
    corp: { AB: {
      cash: 500, treasury: 20, auth: 5000,
      primaryAvailableShares: 200, secondaryAvailableShares: 0,
      primaryIssueLots: [{ id: "lot", quantity: 200, price: 10 }],
      info: { emp: 5 }, policy: { payout: 0 }, fin: [], ir: [], log: [],
      business: { offers: [] }
    } },
    fx: [], news: [], newsArticles: [], newsSettings: {}, notice: null,
    halt: false, peg: { c: "USD", n: 1 }, fxUpdatedAt: 0
  };
  const next = structuredClone(current);
  next.cos[0].sh = 100;
  assert.throws(
    () => sandbox.validateCompanyState(next, current, "AB"),
    /発行済株式数は株式管理の専用操作/
  );
});

test("share issuance retries against the latest shared state after market-version conflicts", () => {
  const start = worker.indexOf('if (body.action === "issue") {');
  const end = worker.indexOf('if (body.action === "save") {', start + 1);
  assert.notEqual(start, -1, "share issue API route exists");
  assert.notEqual(end, -1, "company save route follows share issue route");
  const source = worker.slice(start, end);
  assert.ok(source.includes('body.action === "issue"'));
  assert.match(source, /for \(let attempt = 0; attempt < 5; attempt\+\+\)/);
  assert.match(source, /attempt === 0 \? sharedRow : await getSharedRow\(db\)/);
  assert.match(source, /AND version=\? AND config_version=\?/);
  assert.match(source, /company_share_issue/);
  assert.match(source, /市場データの更新が続いているため発行できませんでした/);
});

test("company console exposes a treasury share sale form and submits it through the company API", () => {
  assert.ok(html.includes("自己株式の売却（市場へ売却）"));
  assert.ok(html.includes('id="ts_q"'));
  assert.ok(html.includes('id="ts_p"'));
  const source = functionSource(html, "sellTreasury", "retire");
  assert.match(source, /action:'treasury_sale'/);
  assert.match(source, /quantity:q,price:pr/);
  assert.match(source, /自己株式の保有数を超えて売却できません/);
  assert.match(source, /手数料0\.1%控除後/);
});

test("legacy listings recover missing opening quote from their existing market quote", () => {
  const start = worker.indexOf("function initCompany(");
  const end = worker.indexOf("function defaultMarketState(", start + 1);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const source = worker.slice(start, end);
  const sandbox = {};
  vm.runInNewContext(`${source}; this.initCompany = initCompany;`, sandbox);
  const repaired = sandbox.initCompany({ s: "AB", p: 42.5, o: null, op: null, h: null, l: null, sh: 5000 });
  assert.equal(repaired.p, 42.5);
  assert.equal(repaired.o, 42.5);
  assert.equal(repaired.op, 42.5);
  assert.equal(repaired.h, 42.5);
  assert.equal(repaired.l, 42.5);
  assert.equal(repaired.sh, 5000);
  const noPrice = sandbox.initCompany({ s: "CD", p: null, o: null, sh: 5000 });
  assert.equal(noPrice.p, null, "do not invent an initial price");
  assert.equal(noPrice.o, null, "do not invent a reference price");
});

test("market OHLC aggregation preserves executed share volume", () => {
  const bars = JSON.parse(JSON.stringify(ChartCore.toOHLC([
    { t: 1001, price: 10, volume: 3 },
    { t: 1500, price: 12, volume: 4 },
    { t: 2200, price: 11, volume: 2 }
  ], "1秒")));
  assert.deepEqual(bars, [
    { t: 1000, o: 10, h: 12, l: 10, c: 12, v: 7 },
    { t: 2000, o: 11, h: 11, l: 11, c: 11, v: 2 }
  ]);
});

test("market index averages retain unchanged companies and group simultaneous trades across a filled time axis", () => {
  const start = marketHtml.indexOf("function idxData(");
  const end = marketHtml.indexOf("const tshort=", start + 1);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const source = marketHtml.slice(start, end);
  const now = 200000000;
  const sandbox = {
    S: { cos: [
      { s: "AB" }, { s: "CD" }, { s: "EF" }
    ], priceHistory: {
      AB: [[100000000, 10, 0], [199950000, 12, 2]],
      CD: [[100000000, 20, 0], [199950000, 22, 3]],
      EF: [[100000000, 40, 0]]
    } },
    ChartCore: {
      ...ChartCore,
      buildIndexBars: () => [],
      buildIndexSamples: (companies, history, range) =>
        ChartCore.buildIndexSamples(companies, history, range, now),
      fillGaps: (bars, range) => ChartCore.fillGaps(bars, range, now)
    },
    realtime: { average: {} },
    toOHLC: (points, range) => ChartCore.toOHLC(points, range),
    mergeLiveBars: history => history
  };
  vm.runInNewContext(`${source}; this.idxData = idxData;`, sandbox);
  const points = JSON.parse(JSON.stringify(sandbox.idxData("1日")));
  assert.ok(points.length >= 24, "the chart includes empty hourly intervals");
  assert.equal(points[0].o, (10 + 20 + 40) / 3, "unchanged companies remain in the index baseline");
  assert.equal(points.at(-1).c, (12 + 22 + 40) / 3);
  assert.equal(points.reduce((sum, bar) => sum + bar.v, 0), 5,
    "simultaneous executions are grouped into one index point without duplicating volume");
});

test("market candles fill non-trading intervals with the previous close", () => {
  const now = 10000000000;
  const start = ChartCore.bucketStart(now - 60 * 60 * 1000, "1秒");
  const bars = ChartCore.fillGaps([
    { t: start - 1000, o: 10, h: 10, l: 10, c: 10, v: 3 },
    { t: start + 1000, o: 11, h: 12, l: 11, c: 12, v: 5 }
  ], "1秒", now);
  assert.equal(bars[0].t, start);
  assert.equal(bars[0].o, 10);
  assert.equal(bars[0].c, 10);
  const traded = bars.find(bar => bar.t === start + 1000);
  assert.equal(traded.h, 12);
  assert.equal(traded.v, 5);
  const empty = bars.find(bar => bar.t === start + 2000);
  assert.equal(empty.o, 12);
  assert.equal(empty.c, 12);
  assert.equal(empty.v, 0);
});

test("daily and weekly chart buckets align to Japan Standard Time", () => {
  const dailyTrade = Date.UTC(2026, 11, 16, 16, 30);
  assert.equal(ChartCore.bucketStart(dailyTrade, "1か月"), Date.UTC(2026, 11, 16, 15));
  const weeklyTrade = Date.UTC(2026, 11, 17, 16, 30);
  assert.equal(ChartCore.bucketStart(weeklyTrade, "1年"), Date.UTC(2026, 11, 13, 15));
});

test("index keeps the latest archived price when a component has no selected-period trades", () => {
  const now = 200000000;
  const latestTrade = now - 2 * 24 * 60 * 60 * 1000;
  const bars = ChartCore.buildIndexBars(
    [{ s: "AB", p: 999, o: 10 }],
    { AB: { "86400000": [[latestTrade, 20, 23, 19, 22, 4]], "3600000": [] } },
    "1日",
    now,
    { AB: [[latestTrade, 22, 4]] }
  );
  assert.ok(bars.length > 0);
  assert.equal(bars[0].c, 22, "use the last executed quote instead of an unrelated current reference");
  assert.equal(bars.at(-1).c, 22, "the unchanged component remains in every index interval");
});

test("market index OHLC uses the average component prices and retains inactive companies", () => {
  const now = 200000000;
  const last = ChartCore.bucketStart(now, "1日");
  const bars = ChartCore.buildIndexBars([
    { s: "AB", o: 10 }, { s: "CD", o: 20 }
  ], {
    AB: { "3600000": [[last, 10, 12, 9, 11, 5]] },
    CD: { "3600000": [] }
  }, "1日", now, {
    AB: [[now - 60000, 10, 0]],
    CD: [[now - 60000, 20, 0]]
  });
  const final = bars.at(-1);
  assert.equal(final.o, 15);
  assert.equal(final.h, 16);
  assert.equal(final.l, 14.5);
  assert.equal(final.c, 15.5);
  assert.equal(final.v, 5);
});

test("chart pointer handlers always target the latest chart state after a range reset", () => {
  const source = functionSource(marketHtml, "chart", "zoom");
  const listeners = {};
  const canvasContext = { setTransform() {}, clearRect() {}, fillText() {} };
  const canvas = {
    clientWidth: 480, style: {}, addEventListener(name, callback) { listeners[name] = callback; },
    getContext() { return canvasContext; }, setPointerCapture() {},
    getBoundingClientRect() { return { left: 0 }; }
  };
  const sandbox = {
    $: () => canvas, CS: {}, devicePixelRatio: 1,
    document: { documentElement: {} },
    getComputedStyle: () => ({ getPropertyValue: () => "#888" }),
    paintChart(_canvas, state) { state.step = 10; }
  };
  vm.runInNewContext(`${source}; this.chart = chart; this.CS = CS;`, sandbox);
  const options = { h: 260, vis: 60, type: "line", r: "1日" };
  sandbox.chart("ch", [], options);
  const oldState = sandbox.CS.ch;
  delete sandbox.CS.ch;
  sandbox.chart("ch", [{ t: 1, o: 1, h: 1, l: 1, c: 1, v: 0 }], options);
  const activeState = sandbox.CS.ch;
  assert.notEqual(activeState, oldState);
  listeners.pointermove({ clientX: 120 });
  assert.equal(activeState.hov, 120);
  assert.equal(oldState.hov, null);
  const previousVisibleCount = activeState.vis;
  listeners.wheel({ preventDefault() {}, deltaX: 0, deltaY: 20 });
  assert.notEqual(activeState.vis, previousVisibleCount);
});


test("company Worker accepts a new product queued for AI metrics and rejects client-supplied verdicts", () => {
  const source = workerFunction("validateCompanyState", "handleKuroMarketCompanyRequest");
  const sandbox = {
    equalValue: (left, right) => JSON.stringify(left ?? null) === JSON.stringify(right ?? null)
  };
  vm.runInNewContext(`${source}; this.validateCompanyState = validateCompanyState;`, sandbox);
  const current = {
    cos: [{ s: "AB", n: "Company", sec: "Technology", sh: 1000 }],
    corp: { AB: {
      cash: 0, treasury: 0, auth: 1000,
      info: { emp: 0 }, policy: { payout: 0 }, fin: [], ir: [], log: [],
      business: { offers: [] }
    } },
    fx: [], news: [], newsArticles: [], newsSettings: {}, notice: null,
    halt: false, peg: { c: "USD", n: 1 }, fxUpdatedAt: 0
  };
  const next = structuredClone(current);
  next.corp.AB.business.offers.push({
    id: "new-product", name: "テストソフト", model: "goods", segment: "it",
    price: 100, unitCost: 0, fixedCost: 0, capacity: 100, capacityPerHour: 400,
    quality: 3, churnPct: 0, unlimitedRequested: false, active: true,
    aiMetricsReview: { version: 1, status: "pending", source: "queue", reason: "AI審査待ち" },
    customers: 0, lifetimeSales: 0, lastSales: 0, lastRevenue: 0,
    lastExpenses: 0, lastProfit: 0, lastProcessedAt: ""
  });
  assert.doesNotThrow(() => sandbox.validateCompanyState(next, current, "AB"));

  const forged = structuredClone(next);
  forged.corp.AB.business.offers[0].unitCost = 35;
  forged.corp.AB.business.offers[0].quality = 5;
  forged.corp.AB.business.offers[0].aiMetricsReview = {
    version: 1, status: "completed", source: "workers_ai",
    reviewKey: "forged", unitCost: 35, quality: 5
  };
  assert.throws(() => sandbox.validateCompanyState(forged, current, "AB"), /新商品はAI原価・品質判定キュー/);
});


test("market detail combines all market participants into one holding total", () => {
  assert.match(marketHtml, /市場売り板残数/);
  assert.match(marketHtml, /新規発行残数/);
  assert.match(marketHtml, /participantHeldShares/);
  assert.match(marketHtml, /市場参加者保有（全体）/);
  assert.doesNotMatch(marketHtml, /userHeldShares|botHeldShares|BOT保有/);
  assert.match(marketHtml, /S\.shareInventory/);
  assert.match(marketHtml, /S\.orderBook/);
  assert.match(marketHtml, /売り板合計/);
  assert.match(marketHtml, /買い板合計/);
  assert.match(marketHtml, /市場売り板残数/);
  assert.match(marketHtml, /book\.askTotal/);
  assert.doesNotMatch(marketHtml, /inventory\.secondaryAvailableShares/);
  assert.match(marketHtml, /新株発行・募集の残数/);
});

test("company console exposes a dedicated self-stock buyback tab and form", () => {
  assert.ok(html.includes("[" + "'buyback'" + "," + "'自社株買い'" + "]"));
  const start = html.indexOf("buyback(){const c=cur(),k=K(),st=stats(c,k)");
  const end = html.indexOf("fin(){const c=cur(),k=K(),st=stats(c,k)", start);
  assert.ok(start >= 0 && end > start, "dedicated buyback view exists");
  const source = html.slice(start, end);
  assert.match(source, /b_q/);
  assert.match(source, /b_p/);
  assert.match(source, /onclick="buyback\(\)"/);
  assert.match(source, /売り注文がない場合は取得されません/);
});

test("company buyback shortcut uses the formal self-treasury acquisition label", () => {
  assert.ok(html.includes("companyBuybackShortcut"));
  assert.ok(html.includes(">自己株式の取得</button>"));
  assert.ok(html.includes("setTab('buyback')"));
  assert.ok(html.includes("companyBuybackShortcut').hidden=!ok"));
  assert.ok(html.includes("aria-current"));
  assert.ok(html.includes("['buyback','自社株買い']"));
});
test("company buybacks are executed against real market sell orders through the server", () => {
  const source = functionSource(html, "buyback", "retire");
  assert.match(source, /action:'buyback'/);
  assert.match(source, /executedQuantity/);
  assert.match(worker, /body\.action === "buyback"/);
  assert.match(worker, /tradeType === "buyback"/);
});


test("treasury share retirement is verified and committed by the server", () => {
  const source = functionSource(html, "retire", "splitCo");
  assert.match(source, /action:'retire'/);
  assert.doesNotMatch(source, /mut\(/);
  assert.match(worker, /body\.action === "retire"/);
  assert.match(worker, /company\.sh\) - quantity < heldShares/);
  assert.match(worker, /company_treasury_shares_retired/);
});

test("publicly issued shares appear as separately labelled issuer offers in the stock order book", () => {
  const start = marketHtml.indexOf("function mBoard(c){");
  const end = marketHtml.indexOf("\nfunction mTradeHistory(", start);
  assert.ok(start >= 0 && end > start);
  const source = marketHtml.slice(start, end);
  assert.ok(source.includes("issuerOffers=primaryOffers(c)"));
  assert.ok(source.includes("issuer-offer-row"));
  assert.ok(source.includes("企業新株・板外"));
  assert.ok(source.includes("openPrimaryOffer"));
  assert.ok(source.includes("!asks.length&&!bids.length&&!issuerOffers.length"));
  assert.ok(source.includes("通常の指値注文・スプレッド・板合計とは別管理"));
  const openSource = functionSource(marketHtml, "openPrimaryOffer", "primaryOfferOptions");
  assert.ok(openSource.includes("setBuyType('primary')"));
  assert.ok(openSource.includes("selector.value=String(id||'')"));
  assert.ok(openSource.includes("primaryEstimate()"));
});

test("stock order book is placed immediately below the selected stock chart", () => {
  const chart = marketHtml.indexOf('<canvas id="ch">');
  const book = marketHtml.indexOf('class="chart-orderbook card"');
  const orderForm = marketHtml.indexOf('class="card order"');
  assert.ok(chart >= 0 && book > chart && orderForm > book);
  assert.equal((marketHtml.match(/id="bd"/g) || []).length, 1);
});

test("market company names and sectors are escaped in every dynamic stock display", () => {
  const rawCompanyText = marketHtml.match(/\$\{(?:c|company)\.(?:n|sec)\}/g) || [];
  assert.deepEqual(rawCompanyText, [], "company-controlled labels must never be inserted into HTML without escaping");
  assert.ok(marketHtml.includes("esc(c.n)"));
  assert.ok(marketHtml.includes("esc(c.sec)"));
  assert.ok(marketHtml.includes("esc(c?c.n:o.sym)"));
  assert.ok(marketHtml.includes("esc(company.n||'名称未設定')"), "company picker rows retain safe rendering");
});

test("selected stock order book refreshes through the shared public snapshot cache while visible", () => {
  const start = marketHtml.indexOf("let marketOrderBookRefreshBusy=false,marketOrderBookRefreshTimer=null");
  const end = marketHtml.indexOf("function pickFirst()", start);
  assert.ok(start >= 0 && end > start, "live order book refresh helper exists");
  const source = marketHtml.slice(start, end);
  assert.match(source, /document\.visibilityState!=='visible'/);
  assert.match(source, /tab!=='market'\|\|marketScreen!=='detail'/);
  assert.match(source, /KuroMarketPublicData\?\.load\(force\)/);
  assert.match(source, /function scheduleMarketOrderBookRefresh\(version,delayOverride\)/);
  assert.match(source, /marketOrderBookPendingVersion/);
  assert.match(source, /snapshotVersion<minimumVersion/);
  assert.doesNotMatch(source, /load\(\{force:true\}\)/);
  assert.match(source, /S\.orderBook=snapshot\.orderBook/);
  assert.match(source, /target\.innerHTML=mBoard\(company\)/);
  assert.match(source, /marketOrderBookRefreshBusy/);
  assert.match(marketHtml, /setInterval\(refreshMarketOrderBook,30000\)/);
  assert.match(marketHtml, /scheduleMarketOrderBookRefresh\(marketVersion\)/);
  assert.match(marketHtml, /void refreshMarketOrderBook\(\)/);
  assert.match(marketHtml, /marketServerLastSyncAt>60000/);
  assert.match(marketHtml, /marketServerLastSyncAt=Date\.now\(\)/);
});

test("public market snapshots use a short browser cache and stale fallback instead of forced frequent reads", () => {
  assert.match(marketDataSource, /CACHE_MS = 5000/);
  assert.match(marketDataSource, /STALE_CACHE_MS = 5 \* 60 \* 1000/);
  assert.match(marketDataSource, /cache: "no-store"/);
  assert.match(marketDataSource, /cachedSnapshot && cacheAge <= STALE_CACHE_MS/);
  assert.match(marketTursoSource, /PUBLIC_SNAPSHOT_CACHE_MS = 5000/);
  assert.match(marketTursoSource, /PUBLIC_SNAPSHOT_STALE_MAX_MS = 5 \* 60 \* 1000/);
  assert.match(marketTursoSource, /cacheAge < PUBLIC_SNAPSHOT_CACHE_MS/);
  assert.match(marketTursoSource, /cachedPublicSnapshotJson && cacheAge <= PUBLIC_SNAPSHOT_STALE_MAX_MS/);
  assert.match(workerEntrySource, /Cache-Control": forceSnapshot \? "no-store" : "public, max-age=5, s-maxage=15, stale-while-revalidate=0"/);
});


test("market public cosmetics use the same-origin Worker route instead of the cross-origin game API", () => {
  assert.match(publicStoreSource, /fetch\("\/api\/kurogame-public\/public-cosmetics\?userId="/);
  assert.doesNotMatch(publicStoreSource, /https:\/\/api\.kurogame\.cc\.cd\/api\/kuro-economy\/public-cosmetics/);
});

test("market normalizes legacy KURO SNS avatar proxy URLs through the public Storage Relay", () => {
  assert.match(marketHtml, /legacyStoragePrefix="\/kurosns-api\/api\/supabase-proxy\/storage\/v1\/object\/public\//);
  assert.match(marketHtml, /url\.pathname\.slice\(legacyStorageIndex\+legacyStoragePrefix\.length\)/);
  assert.match(marketHtml, /\/api\/kurogame-public\/storage-relay\?resource=/);
});


test("company console sends only its own company data instead of the full market state", () => {
  assert.ok(html.includes("function marketStatePayload(s,symbol)"));
  assert.ok(html.includes("return{cos:[company],corp:{[symbol]:corp}}"));
  assert.ok(html.includes("state:marketStatePayload(s,SYM)"));
  assert.ok(worker.includes("new TextEncoder().encode(raw).byteLength > 524288"));
  assert.ok(worker.includes("rawOffers.length > 250"));
  assert.ok(html.includes("portfolio.offers.length>=250"));
});


test("company admin avatar and frame previews use the active public Storage relay", () => {
  assert.ok(html.includes('"/api/kurogame-public/storage-relay?resource="'));
  assert.equal(html.includes('"/api/kuro-storage-relay?resource="'), false,
    "the retired /api/kuro-storage-relay route must not be used by the company admin page");
});

test("company earnings API only stores server-generated unverified declarations", () => {
  const action = worker.slice(worker.indexOf('if (body.action === "earnings_register")'), worker.indexOf('if (body.action === "buyback")'));
  assert.ok(action.includes("calculateCompanyEarningsFromLedger("));
  assert.ok(action.includes("createCompanyEarningsStatement(corp, {"));
  assert.ok(action.includes("revenue: preview.revenue"));
  assert.ok(action.includes("operatingProfit: preview.operatingProfit"));
  assert.ok(action.includes("netProfit: preview.netProfit"));
  assert.ok(action.includes('"company_earnings_registered"'));
  assert.ok(action.includes('verificationStatus: "unverified"'));
  assert.ok(action.includes('WHERE id=1 AND version=? AND config_version=?'));
});

test("public company performance rankings and charts exclude unverified company declarations", () => {
  const snapshotStart = earningsHtml.indexOf("function getSnapshot(company)");
  const snapshotEnd = earningsHtml.indexOf("function companyStatus(snapshot)", snapshotStart);
  assert.ok(snapshotStart >= 0 && snapshotEnd > snapshotStart);
  const snapshot = earningsHtml.slice(snapshotStart, snapshotEnd);
  assert.match(snapshot, /verifiedRecords=records\.filter\(record=>record\?\.verified===true&&record\?\.source==="verified-ledger"\)/);
  assert.match(snapshot, /const last=verifiedRecords\[0\]/);
  assert.match(snapshot, /savedRevenue=verifiedRecords\.reduce/);
  assert.match(earningsHtml, /historyChart\(verifiedHistory\)/);
  assert.match(earningsHtml, /企業申告（未検証）/);
});

test("earnings page clearly separates company declarations from verified revenue totals", () => {
  assert.match(earningsHtml, /検証済み決算売上合計/);
  assert.match(earningsHtml, /未検証申告のみ/);
  assert.match(earningsHtml, /ランキング・合計・EPS・PERには反映しません/);
});


test("company API republishes the Turso public snapshot only for successful public-state writes", () => {
  const helperStart = workerEntrySource.indexOf("const KURO_MARKET_COMPANY_PUBLIC_WRITE_ACTIONS");
  const helperEnd = workerEntrySource.indexOf("function queueKuroMarketPublicSnapshot", helperStart);
  assert.ok(helperStart >= 0 && helperEnd > helperStart);
  const sandbox = {};
  vm.runInNewContext(workerEntrySource.slice(helperStart, helperEnd), sandbox);

  for (const action of [
    "found", "rename_symbol", "payroll_extra", "payroll_run", "earnings_register",
    "buyback", "treasury_sale", "retire", "issue", "cancel_primary_issue", "save", "split", "dividend"
  ]) {
    assert.equal(sandbox.isKuroMarketCompanyPublicWriteAction(action), true, action);
  }
  for (const action of [
    "employees_list", "employee_self_register", "employee_search", "employee_invite",
    "employee_update", "employee_terminate", "employee_cancel_invite", "earnings_preview"
  ]) {
    assert.equal(sandbox.isKuroMarketCompanyPublicWriteAction(action), false, action);
  }

  const routeStart = workerEntrySource.indexOf('if (url.pathname === "/api/kuro-market/company")');
  const routeEnd = workerEntrySource.indexOf('if (url.pathname === "/api/kuro-market/bots")', routeStart);
  assert.ok(routeStart >= 0 && routeEnd > routeStart);
  const route = workerEntrySource.slice(routeStart, routeEnd);
  assert.match(route, /request\.clone\(\)\.json\(\)/);
  assert.match(route, /response\.ok && publicStateChanged/);
  assert.match(route, /isKuroMarketCompanyPublicWriteAction\(companyBody\?\.action\)/);
});
