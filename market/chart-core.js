(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.KuroMarketChartCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const SECOND = 1000;
  const MINUTE = 60 * SECOND;
  const HOUR = 60 * MINUTE;
  const DAY = 24 * HOUR;
  const WEEK = 7 * DAY;
  const TIMEFRAMES = Object.freeze({
    "1秒": { interval: SECOND, span: HOUR },
    "5秒": { interval: 5 * SECOND, span: 6 * HOUR },
    "15秒": { interval: 15 * SECOND, span: DAY },
    "1分": { interval: MINUTE, span: DAY },
    "5分": { interval: 5 * MINUTE, span: 5 * DAY },
    "15分": { interval: 15 * MINUTE, span: WEEK },
    "1時間": { interval: HOUR, span: 30 * DAY },
    "4時間": { interval: 4 * HOUR, span: 90 * DAY },
    // Long-period views must contain multiple bars rather than one bar for the entire range.
    "1日": { interval: HOUR, span: DAY },
    "1週間": { interval: DAY, span: WEEK },
    "1か月": { interval: DAY, span: 30 * DAY },
    "1年": { interval: WEEK, span: 365 * DAY }
  });

  function getChartSpan(range) {
    return TIMEFRAMES[range]?.span || 365 * DAY;
  }

  function getCandleInterval(range) {
    return TIMEFRAMES[range]?.interval || WEEK;
  }

  function bucketStart(timestamp, range) {
    const time = Number(timestamp);
    if (!(time > 0) || !Number.isFinite(time)) return NaN;
    if (range === "1年") {
      const date = new Date(time);
      const mondayOffset = (date.getUTCDay() + 6) % 7;
      date.setUTCHours(0, 0, 0, 0);
      date.setUTCDate(date.getUTCDate() - mondayOffset);
      return date.getTime();
    }
    return Math.floor(time / getCandleInterval(range)) * getCandleInterval(range);
  }

  function toOHLC(points, range) {
    const buckets = new Map();
    for (const point of Array.isArray(points) ? points : []) {
      const timestamp = Number(point?.t);
      const price = Number(point?.price);
      if (!(timestamp > 0 && Number.isFinite(timestamp) && price > 0 && Number.isFinite(price))) continue;
      const key = bucketStart(timestamp, range);
      if (!Number.isFinite(key)) continue;
      const volume = Math.max(0, Number(point?.volume) || 0);
      let bar = buckets.get(key);
      if (!bar) {
        bar = { t: key, o: price, h: price, l: price, c: price, v: volume };
        buckets.set(key, bar);
      } else {
        bar.h = Math.max(bar.h, price);
        bar.l = Math.min(bar.l, price);
        bar.c = price;
        bar.v += volume;
      }
    }
    return [...buckets.values()].sort((a, b) => a.t - b.t);
  }

  function mergeLiveBars(history, live) {
    const map = new Map((Array.isArray(history) ? history : []).map(bar => [bar.t, { ...bar }]));
    for (const bar of Array.isArray(live) ? live : []) {
      if (!bar || !(Number(bar.t) > 0)) continue;
      const old = map.get(bar.t);
      if (!old) {
        map.set(bar.t, { ...bar });
        continue;
      }
      old.h = Math.max(Number(old.h) || Number(old.c) || 0, Number(bar.h) || Number(bar.c) || 0);
      old.l = Math.min(Number(old.l) || Number(old.c) || Infinity, Number(bar.l) || Number(bar.c) || Infinity);
      old.c = Number(bar.c) > 0 ? Number(bar.c) : old.c;
      // The live feed can repeat executions already present in the persisted snapshot.
      // Max avoids counting the same second's volume twice.
      old.v = Math.max(0, Number(old.v) || 0, Number(bar.v) || 0);
    }
    return [...map.values()].sort((a, b) => a.t - b.t);
  }

  function mergeTradeHistory(history, executions, maxPoints = 500) {
    const rows = [];
    const existingCounts = new Map();
    const keyOf = (timestamp, price, volume) => timestamp + "|" + price + "|" + volume;
    for (const point of Array.isArray(history) ? history : []) {
      if (!Array.isArray(point)) continue;
      const timestamp = Number(point[0]), price = Number(point[1]), volume = Math.max(0, Number(point[2]) || 0);
      if (!(timestamp > 0 && Number.isFinite(timestamp) && price > 0 && Number.isFinite(price))) continue;
      rows.push([timestamp, price, volume]);
      const key = keyOf(timestamp, price, volume);
      existingCounts.set(key, (existingCounts.get(key) || 0) + 1);
    }
    // Match only the corresponding number of existing points. If two genuinely
    // distinct trades share the same millisecond, price and size, both remain.
    for (const item of Array.isArray(executions) ? executions : []) {
      const timestamp = Number(item?.t), price = Number(item?.p), volume = Math.max(0, Number(item?.v) || 0);
      if (!(timestamp > 0 && Number.isFinite(timestamp) && price > 0 && Number.isFinite(price))) continue;
      const key = keyOf(timestamp, price, volume);
      const count = existingCounts.get(key) || 0;
      if (count > 0) {
        existingCounts.set(key, count - 1);
        continue;
      }
      rows.push([timestamp, price, volume]);
    }
    const limit = Math.max(1, Math.min(5000, Math.floor(Number(maxPoints) || 500)));
    return rows.sort((a, b) => a[0] - b[0]).slice(-limit);
  }

  function aggregateBars(bars, range) {
    const buckets = new Map();
    for (const source of Array.isArray(bars) ? bars : []) {
      const timestamp = Number(source?.t);
      const open = Number(source?.o);
      const high = Number(source?.h);
      const low = Number(source?.l);
      const close = Number(source?.c);
      if (!(timestamp > 0 && open > 0 && high > 0 && low > 0 && close > 0) ||
          ![timestamp, open, high, low, close].every(Number.isFinite)) continue;
      const key = bucketStart(timestamp, range);
      if (!Number.isFinite(key)) continue;
      const volume = Math.max(0, Number(source?.v) || 0);
      const bar = buckets.get(key);
      if (!bar) {
        buckets.set(key, { t: key, o: open, h: high, l: low, c: close, v: volume, _last: timestamp });
      } else {
        bar.h = Math.max(bar.h, high);
        bar.l = Math.min(bar.l, low);
        if (timestamp >= bar._last) {
          bar.c = close;
          bar._last = timestamp;
        }
        bar.v += volume;
      }
    }
    return [...buckets.values()].sort((a, b) => a.t - b.t).map(({ _last, ...bar }) => bar);
  }

  function visibleWindow(dataLength, requestedVisible, requestedOffset) {
    const length = Math.max(0, Math.floor(Number(dataLength) || 0));
    if (!length) return { start: 0, end: 0, visible: 0, offset: 0 };
    const visible = Math.max(1, Math.min(length, Math.floor(Number(requestedVisible) || length)));
    const offset = Math.max(0, Math.min(length - visible, Math.floor(Number(requestedOffset) || 0)));
    const end = length - offset;
    return { start: end - visible, end, visible, offset };
  }

  function buildIndexSamples(companies, priceHistory, range, now = Date.now()) {
    const cutoff = Number(now) - getChartSpan(range);
    const latest = new Map();
    const events = [];
    const history = priceHistory && typeof priceHistory === "object" ? priceHistory : {};

    for (const company of Array.isArray(companies) ? companies : []) {
      const symbol = String(company?.s || "").trim().toUpperCase();
      if (!symbol) continue;
      const rows = Array.isArray(history[symbol]) ? history[symbol] : [];
      let baseline = null;
      let hasValidHistory = false;
      for (const point of rows) {
        const timestamp = Number(point?.[0]);
        const price = Number(point?.[1]);
        const volume = Math.max(0, Number(point?.[2]) || 0);
        if (!(timestamp > 0 && Number.isFinite(timestamp) && price > 0 && Number.isFinite(price))) continue;
        hasValidHistory = true;
        if (timestamp < cutoff) {
          if (!baseline || timestamp > baseline.t) baseline = { t: timestamp, price };
        } else {
          events.push({ t: timestamp, sym: symbol, price, volume });
        }
      }
      if (baseline) latest.set(symbol, baseline.price);
      else if (hasValidHistory && Number(company?.o) > 0 && Number.isFinite(Number(company.o))) {
        // If the retained history starts inside the visible range, use the company's
        // reference/opening quote so the index does not jump in when its first trade appears.
        latest.set(symbol, Number(company.o));
      }
    }

    events.sort((a, b) => a.t - b.t || a.sym.localeCompare(b.sym));
    const samples = [];
    const average = () => {
      const values = [...latest.values()];
      return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
    };
    const initialAverage = average();
    if (initialAverage !== null) samples.push({ t: cutoff, price: initialAverage, volume: 0 });

    for (let i = 0; i < events.length;) {
      const timestamp = events[i].t;
      let volume = 0;
      while (i < events.length && events[i].t === timestamp) {
        latest.set(events[i].sym, events[i].price);
        volume += events[i].volume;
        i++;
      }
      const price = average();
      if (price !== null) samples.push({ t: timestamp, price, volume });
    }
    return samples;
  }

  return Object.freeze({
    getChartSpan,
    getCandleInterval,
    bucketStart,
    toOHLC,
    mergeLiveBars,
    mergeTradeHistory,
    aggregateBars,
    visibleWindow,
    buildIndexSamples
  });
});
