export const MARKET_PERFORMANCE_HISTORY_LIMIT = 40;

const METRIC_FIELDS = Object.freeze([
  "revenue", "expenses", "profit", "sales", "newCustomers", "activeCustomers"
]);

function finiteMetric(value) {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function appendMarketPerformanceHistory(history, entry, limit = MARKET_PERFORMANCE_HISTORY_LIMIT) {
  const maxRecords = Math.max(1, Math.min(MARKET_PERFORMANCE_HISTORY_LIMIT, Math.floor(Number(limit) || MARKET_PERFORMANCE_HISTORY_LIMIT)));
  const rows = Array.isArray(history) ? history.filter(row => row && typeof row === "object" && !Array.isArray(row)).slice(-maxRecords) : [];
  const at = String(entry?.at || "").trim().slice(0, 40);
  if (!at) return rows;

  const next = { at };
  for (const field of METRIC_FIELDS) {
    const value = finiteMetric(entry?.[field]);
    if (value !== null) next[field] = value;
  }

  const last = rows[rows.length - 1];
  if (last?.at === at) rows[rows.length - 1] = next;
  else rows.push(next);
  return rows.slice(-maxRecords);
}
