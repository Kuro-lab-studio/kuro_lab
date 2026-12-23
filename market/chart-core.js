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
    const interval = getCandleInterval(range);
    // Daily and weekly candles are aligned to Japan Standard Time (UTC+9).
    if (interval === DAY) return Math.floor((time + 9 * HOUR) / DAY) * DAY - 9 * HOUR;
    if (interval === WEEK) {
      const date = new Date(time + 9 * HOUR);
      const mondayOffset = (date.getUTCDay() + 6) % 7;
      date.setUTCHours(0, 0, 0, 0);
      date.setUTCDate(date.getUTCDate() - mondayOffset);
      return date.getTime() - 9 * HOUR;
    }
    return Math.floor(time / interval) * interval;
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

  function fillGaps(bars, range, now = Date.now()) {
    const interval = getCandleInterval(range);
    const cutoff = Number(now) - getChartSpan(range);
    const firstBucket = bucketStart(cutoff, range);
    const lastBucket = bucketStart(now, range);
    const sorted = (Array.isArray(bars) ? bars : [])
      .filter(bar => bar && Number.isFinite(Number(bar.t)) &&
        [bar.o, bar.h, bar.l, bar.c].every(value => Number.isFinite(Number(value)) && Number(value) > 0))
      .map(bar => ({ t: Number(bar.t), o: Number(bar.o), h: Number(bar.h), l: Number(bar.l),
        c: Number(bar.c), v: Math.max(0, Number(bar.v) || 0) }))
      .sort((a, b) => a.t - b.t);
    if (!sorted.length) return [];
    const previous = sorted.filter(bar => bar.t < firstBucket).at(-1);
    const visible = new Map(sorted.filter(bar => bar.t >= firstBucket && bar.t <= lastBucket)
      .map(bar => [bar.t, bar]));
    let lastClose = previous?.c || null;
    let start = firstBucket;
    if (!(lastClose > 0)) {
      const firstVisible = sorted.find(bar => bar.t >= firstBucket && bar.t <= lastBucket);
      if (!firstVisible) return [];
      start = firstVisible.t;
    }
    const result = [];
    for (let t = start; t <= lastBucket; t += interval) {
      const actual = visible.get(t);
      if (actual) {
        result.push(actual);
        lastClose = actual.c;
      } else if (lastClose > 0) {
        result.push({ t, o: lastClose, h: lastClose, l: lastClose, c: lastClose, v: 0 });
      }
    }
    return result;
  }

  function buildIndexBars(companies, priceBars, range, now = Date.now(), priceHistory = {}) {
    const interval = getCandleInterval(range);
    const cutoff = Number(now) - getChartSpan(range);
    const firstBucket = bucketStart(cutoff, range);
    const lastBucket = bucketStart(now, range);
    const source = priceBars && typeof priceBars === "object" ? priceBars : {};
    const active = [];
    for (const company of Array.isArray(companies) ? companies : []) {
      const symbol = String(company?.s || "").trim().toUpperCase();
      const symbolArchive = source[symbol] && typeof source[symbol] === "object" ? source[symbol] : {};
      const storedRows = Array.isArray(symbolArchive[String(interval)]) ? symbolArchive[String(interval)] : [];
      const historyPoints = Array.isArray(priceHistory?.[symbol]) ? priceHistory[symbol] : [];
      const storedBars = storedRows.map(row => {
        if (!Array.isArray(row) || row.length < 6) return null;
        const [t, o, h, l, c, v] = row.map(Number);
        if (!(t > 0 && o > 0 && h > 0 && l > 0 && c > 0) ||
            ![t, o, h, l, c].every(Number.isFinite)) return null;
        return { t, o, h, l, c, v: Math.max(0, Number.isFinite(v) ? v : 0) };
      }).filter(Boolean);
      const liveBars = toOHLC(historyPoints
        .filter(point => Number(point?.[2]) > 0)
        .slice()
        .sort((a, b) => Number(a?.[0]) - Number(b?.[0]))
        .map(point => ({
          t: Number(point?.[0]), price: Number(point?.[1]), volume: Math.max(0, Number(point?.[2]) || 0)
        })), range);
      const rows = mergeLiveBars(storedBars, liveBars).map(bar =>
        [bar.t, bar.o, bar.h, bar.l, bar.c, Math.max(0, Number(bar.v) || 0)]
      );
      const hasAnyHistory = Object.values(symbolArchive).some(items => Array.isArray(items) && items.length) ||
        historyPoints.length > 0;
      if (!symbol || !hasAnyHistory) continue;
      if (!Array.isArray(rows) || !rows.length) {
        let latestTimestamp = 0, latestPrice = null;
        for (const items of Object.values(symbolArchive)) {
          for (const row of Array.isArray(items) ? items : []) {
            const timestamp = Number(row?.[0]), close = Number(row?.[4]);
            if (timestamp > 0 && timestamp < firstBucket && timestamp > latestTimestamp &&
                close > 0 && Number.isFinite(close)) {
              latestTimestamp = timestamp;
              latestPrice = close;
            }
          }
        }
        for (const point of historyPoints) {
          const timestamp = Number(point?.[0]), price = Number(point?.[1]);
          if (timestamp > 0 && timestamp < firstBucket && timestamp > latestTimestamp &&
              price > 0 && Number.isFinite(price)) {
            latestTimestamp = timestamp;
            latestPrice = price;
          }
        }
        const baseline = latestPrice || Number(company?.o);
        if (baseline > 0 && Number.isFinite(baseline)) {
          active.push({ symbol, map: new Map(), baseline });
        }
        continue;
      }
      const map = new Map();
      let previous = null;
      for (const row of Array.isArray(rows) ? rows : []) {
        if (!Array.isArray(row) || row.length < 6) continue;
        const t = Number(row[0]), o = Number(row[1]), h = Number(row[2]);
        const l = Number(row[3]), c = Number(row[4]), v = Math.max(0, Number(row[5]) || 0);
        if (!(t > 0 && o > 0 && h > 0 && l > 0 && c > 0) ||
            ![t, o, h, l, c].every(Number.isFinite)) continue;
        const bar = { t, o, h, l, c, v };
        if (t < firstBucket) previous = bar;
        else if (t <= lastBucket) map.set(t, bar);
      }
      const baseline = previous?.c || Number(company?.o) || null;
      if (baseline > 0 || map.size) active.push({ symbol, map, baseline });
    }
    if (!active.length) return [];
    const result = [];
    const latest = new Map(active.map(item => [item.symbol, item.baseline]));
    for (let t = firstBucket; t <= lastBucket; t += interval) {
      let open = 0, high = 0, low = 0, close = 0, volume = 0, count = 0;
      for (const item of active) {
        const bar = item.map.get(t);
        const prior = latest.get(item.symbol);
        const o = bar?.o || prior;
        const h = bar?.h || prior;
        const l = bar?.l || prior;
        const c = bar?.c || prior;
        if (!(o > 0 && h > 0 && l > 0 && c > 0)) continue;
        open += o; high += h; low += l; close += c; count++;
        if (bar) {
          volume += bar.v;
          latest.set(item.symbol, bar.c);
        }
      }
      if (count) result.push({ t, o: open / count, h: high / count, l: low / count,
        c: close / count, v: volume });
    }
    return result;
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
    fillGaps,
    buildIndexBars,
    buildIndexSamples
  });
});
