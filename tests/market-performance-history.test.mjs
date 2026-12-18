import test from "node:test";
import assert from "node:assert/strict";
import { appendMarketPerformanceHistory, MARKET_PERFORMANCE_HISTORY_LIMIT } from "../market-performance-history.js";

test("performance history stores numeric snapshots without mutating the prior history", () => {
  const original = [{ at: "2026-12-18T10:00:00.000Z", revenue: 100, profit: 20 }];
  const next = appendMarketPerformanceHistory(original, {
    at: "2026-12-18T10:15:00.000Z",
    revenue: "125.5",
    expenses: 90,
    profit: 35.5,
    sales: 4,
    newCustomers: 2,
    activeCustomers: 8
  });
  assert.equal(original.length, 1);
  assert.equal(next.length, 2);
  assert.deepEqual(next[1], {
    at: "2026-12-18T10:15:00.000Z",
    revenue: 125.5,
    expenses: 90,
    profit: 35.5,
    sales: 4,
    newCustomers: 2,
    activeCustomers: 8
  });
});

test("performance history replaces a duplicate cycle timestamp and keeps only the newest 40 snapshots", () => {
  const original = Array.from({ length: 45 }, (_, index) => ({
    at: "2026-12-18T" + String(index).padStart(2, "0") + ":00:00.000Z",
    revenue: index
  }));
  const bounded = appendMarketPerformanceHistory(original, {
    at: "2026-12-18T45:00:00.000Z",
    revenue: 45
  });
  assert.equal(bounded.length, MARKET_PERFORMANCE_HISTORY_LIMIT);
  assert.equal(bounded[0].revenue, 6);
  const replaced = appendMarketPerformanceHistory(bounded, {
    at: "2026-12-18T45:00:00.000Z",
    revenue: 99
  });
  assert.equal(replaced.length, MARKET_PERFORMANCE_HISTORY_LIMIT);
  assert.equal(replaced.at(-1).revenue, 99);
});

test("invalid or missing metric values are omitted and an empty timestamp is rejected", () => {
  assert.deepEqual(appendMarketPerformanceHistory([], { revenue: 10 }), []);
  assert.deepEqual(appendMarketPerformanceHistory([], {
    at: "2026-12-18T11:00:00.000Z",
    revenue: "not-a-number",
    profit: null
  }), [{ at: "2026-12-18T11:00:00.000Z" }]);
});
