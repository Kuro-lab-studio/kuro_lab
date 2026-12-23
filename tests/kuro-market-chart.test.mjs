import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ChartCore from "../market/chart-core.js";

const readMarketPage = path => readFileSync(new URL("../market/" + path, import.meta.url), "utf8");

test("long chart ranges build usable daily and weekly bars", () => {
  assert.equal(ChartCore.getChartSpan("1日"), 24 * 60 * 60 * 1000);
  assert.equal(ChartCore.getCandleInterval("1日"), 60 * 60 * 1000);
  assert.equal(ChartCore.getCandleInterval("1週間"), 24 * 60 * 60 * 1000);
  assert.equal(ChartCore.getCandleInterval("1か月"), 24 * 60 * 60 * 1000);
  assert.equal(ChartCore.getCandleInterval("1年"), 7 * 24 * 60 * 60 * 1000);
});

test("OHLC aggregation preserves open, high, low, close and volume", () => {
  const interval = 60 * 60 * 1000;
  const rows = [
    { t: interval + 1000, price: 100, volume: 2 },
    { t: interval + 2000, price: 112, volume: 3 },
    { t: interval + 3000, price: 96, volume: 4 },
    { t: interval + 4000, price: 105, volume: 1 }
  ];
  assert.deepEqual(ChartCore.toOHLC(rows, "1時間"), [
    { t: interval, o: 100, h: 112, l: 96, c: 105, v: 10 }
  ]);
});

test("live one-second candles are aggregated into selected chart intervals", () => {
  const rows = [
    { t: 10_000, o: 100, h: 104, l: 99, c: 103, v: 5 },
    { t: 11_000, o: 103, h: 109, l: 102, c: 108, v: 7 },
    { t: 15_000, o: 108, h: 110, l: 105, c: 106, v: 2 }
  ];
  const bars = ChartCore.aggregateBars(rows, "1分");
  assert.equal(bars.length, 1);
  assert.deepEqual(bars[0], { t: 0, o: 100, h: 110, l: 99, c: 106, v: 14 });
});

test("history and realtime bars do not double-count an identical candle's volume", () => {
  const historical = [{ t: 60_000, o: 100, h: 110, l: 95, c: 105, v: 12 }];
  const live = [{ t: 60_000, o: 100, h: 112, l: 94, c: 108, v: 12 }];
  assert.deepEqual(ChartCore.mergeLiveBars(historical, live), [
    { t: 60_000, o: 100, h: 112, l: 94, c: 108, v: 12 }
  ]);
});

test("short data sets use the actual available width and never create a negative start", () => {
  assert.deepEqual(ChartCore.visibleWindow(4, 90, 0), {
    start: 0, end: 4, visible: 4, offset: 0
  });
  assert.deepEqual(ChartCore.visibleWindow(100, 20, 500), {
    start: 0, end: 20, visible: 20, offset: 80
  });
  assert.deepEqual(ChartCore.visibleWindow(0, 90, 10), {
    start: 0, end: 0, visible: 0, offset: 0
  });
});

test("index chart includes a period-start baseline before the first execution", () => {
  const now = 100 * 24 * 60 * 60 * 1000;
  const companies = [
    { s: "AAA", o: 100, p: 110 },
    { s: "BBB", o: 200, p: 220 }
  ];
  const history = {
    AAA: [[now - 20 * 24 * 60 * 60 * 1000, 90, 1], [now - 2 * 60 * 60 * 1000, 110, 5]],
    BBB: [[now - 20 * 24 * 60 * 60 * 1000, 180, 1], [now - 1 * 60 * 60 * 1000, 220, 3]]
  };
  const samples = ChartCore.buildIndexSamples(companies, history, "1日", now);
  assert.equal(samples[0].t, now - 24 * 60 * 60 * 1000);
  assert.equal(samples[0].price, 135);
  assert.deepEqual(samples.slice(1).map(x => x.price), [145, 165]);
});

test("index chart starts a new listing from its opening quote when no earlier history exists", () => {
  const now = 100 * 60 * 60 * 1000;
  const samples = ChartCore.buildIndexSamples(
    [{ s: "NEW", o: 50, p: 60 }],
    { NEW: [[now - 30 * 60 * 1000, 60, 2]] },
    "1時間",
    now
  );
  assert.equal(samples[0].price, 50);
  assert.equal(samples[1].price, 60);
});

test("persisted and realtime execution points are merged without duplicate volume", () => {
  const history = [
    [1000, 10, 3],
    [2000, 11, 2]
  ];
  const live = [
    { t: 2000, p: 11, v: 2 },
    { t: 3000, p: 12, v: 4 }
  ];
  const merged = ChartCore.mergeTradeHistory(history, live);
  assert.deepEqual(merged, [
    [1000, 10, 3],
    [2000, 11, 2],
    [3000, 12, 4]
  ]);
  assert.deepEqual(ChartCore.mergeTradeHistory(merged, live), merged,
    "replaying a previously received realtime packet must not increase volume");
});

test("chart history preserves separate executions with identical timestamp, price and size", () => {
  const existing = [[1000, 10, 3]];
  const repeatedExecutions = [
    { t: 1000, p: 10, v: 3 },
    { t: 1000, p: 10, v: 3 }
  ];
  assert.deepEqual(ChartCore.mergeTradeHistory(existing, repeatedExecutions), [
    [1000, 10, 3],
    [1000, 10, 3]
  ]);
});


test("index candles merge new executed trades into an existing persisted candle", () => {
  const now = 100 * 24 * 60 * 60 * 1000 + 30 * 60 * 1000;
  const interval = ChartCore.getCandleInterval("1時間");
  const bucket = ChartCore.bucketStart(now - 2 * 60 * 1000, "1時間");
  const bars = ChartCore.buildIndexBars(
    [{ s: "AAA", o: 100, p: 120 }],
    { AAA: { [String(interval)]: [[bucket, 100, 105, 95, 102, 10]] } },
    "1時間",
    now,
    { AAA: [[now - 3 * 60 * 1000, 102, 2], [now - 2 * 60 * 1000, 120, 3]] }
  );
  const current = bars.at(-1);
  assert.ok(current);
  assert.equal(current.c, 120);
  assert.equal(current.h, 120);
  assert.equal(current.l, 95);
  assert.equal(current.o, 100);
  assert.equal(current.v, 10, "the live history must not double-count archived volume");
});

test("an index baseline must come from before the visible window, not a later archived quote", () => {
  const now = 100 * 24 * 60 * 60 * 1000;
  const interval = ChartCore.getCandleInterval("1時間");
  const currentBucket = ChartCore.bucketStart(now - 1000, "1時間");
  const previousBucket = ChartCore.bucketStart(now - 31 * 24 * 60 * 60 * 1000, "1時間");
  const bars = ChartCore.buildIndexBars(
    [{ s: "AAA", o: 50, p: 120 }],
    { AAA: { [String(interval)]: [[previousBucket, 80, 80, 80, 80, 1], [currentBucket, 110, 120, 110, 120, 1]] } },
    "1時間",
    now,
    {}
  );
  assert.equal(bars.at(-1).c, 120);
  assert.equal(bars[0].o, 80);
});

test("market price movement colors use green, red and neutral grey consistently", () => {
  const index = readMarketPage("index.html");
  const company = readMarketPage("company.html");
  const admin = readMarketPage("admin.html");
  const news = readMarketPage("news.html");
  const companySite = readMarketPage("company-site.html");

  for (const [name, html] of [["index", index], ["company", company], ["admin", admin]]) {
    assert.match(html, /Number\(v\)>0\?'up':Number\(v\)<0\?'down':'flat'/, name + " must classify zero movement as flat");
    assert.match(html, /\.flat\{color:var\(--(?:flat|market-flat)\)\}/, name + " must render flat movement in neutral grey");
  }

  assert.match(index, /delta>0\?UP:delta<0\?DN:FLAT/, "main market charts must render unchanged prices as flat");
  assert.match(index, /KURO平均株価<\/small><div class="big num \$\{cls\(ac\)\}">/, "home average price KPI must use the daily movement color");
  assert.match(index, /strong class="\$\{cls\(averageChange\)\}"/, "market overview average price KPI must use the daily movement color");
  assert.match(company, /delta>0\?UP:delta<0\?DN:FLAT/, "KURO average price chart must render unchanged prices as flat");
  assert.match(company, /KURO平均株価',[^;]*cls\(ac\)/, "KURO average price KPI must reflect daily movement");
  assert.match(news, /moveClass=value=>Number\(value\)>0\?"up":Number\(value\)<0\?"down":"flat"/, "news and FX quotes must preserve flat movement");
  assert.match(news, /tone==="up"\?"var\(--market-up\)":tone==="down"\?"var\(--market-down\)":"var\(--market-flat\)"/, "news mini charts must render flat movement as grey");
  assert.match(news, /move==="up"\?"var\(--market-up\)":move==="down"\?"var\(--market-down\)":"var\(--market-flat\)"/, "top mover bars must render flat movement as grey");
  assert.match(companySite, /change>0\?"positive":change<0\?"negative":"flat"/, "public company pages must render flat movement as grey");
  assert.match(companySite, /\.flat\{color:var\(--market-flat\)!important\}/, "public company page must define the flat color");
});
