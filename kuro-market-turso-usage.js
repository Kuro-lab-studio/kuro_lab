const USAGE_KEY = "market-turso-usage-v1";
const USAGE_RETENTION_DAYS = 35;
const USAGE_HOURLY_RETENTION_HOURS = 72;
const MAX_TABLES_PER_REPORT = 24;

function safeNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

function cleanSource(value) {
  const source = String(value || "INTERNAL").replace(/[^a-zA-Z0-9_./ :@-]/g, "").trim();
  return source.slice(0, 120) || "INTERNAL";
}

function singleTableForSql(sql) {
  const value = String(sql || "");
  const names = new Set();
  const patterns = [
    /\bFROM\s+["'`[]?([a-zA-Z_][a-zA-Z0-9_]*)/gi,
    /\bJOIN\s+["'`[]?([a-zA-Z_][a-zA-Z0-9_]*)/gi,
    /\bUPDATE\s+["'`[]?([a-zA-Z_][a-zA-Z0-9_]*)/gi,
    /\bINTO\s+["'`[]?([a-zA-Z_][a-zA-Z0-9_]*)/gi,
    /\bCREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?\s+["'`[]?([a-zA-Z_][a-zA-Z0-9_]*)/gi
  ];
  for (const pattern of patterns) {
    let match;
    while ((match = pattern.exec(value))) names.add(match[1].toLowerCase());
  }
  if (names.size === 1) return [...names][0];
  if (names.size > 1) return "multi-table";
  return "other";
}

export function createKuroMarketTursoUsageScope(source) {
  return {
    source: cleanSource(source),
    pipelineCount: 0,
    statementCount: 0,
    rowsRead: 0,
    rowsWritten: 0,
    durationMs: 0,
    tables: Object.create(null)
  };
}

export function createKuroMarketTursoUsageEnv(env, scope) {
  const scoped = Object.create(env || null);
  Object.defineProperty(scoped, "__KURO_MARKET_TURSO_USAGE_SCOPE", {
    value: scope,
    enumerable: false,
    configurable: false,
    writable: false
  });
  return scoped;
}

function addStatementUsage(scope, sql, result) {
  if (!result || typeof result !== "object") return;
  const stats = result.response?.result || result.result || result;
  if (!("rows_read" in stats) && !("rows_written" in stats) && !("query_duration_ms" in stats)) return;
  const rowsRead = safeNumber(stats.rows_read);
  const rowsWritten = safeNumber(stats.rows_written);
  const durationMs = safeNumber(stats.query_duration_ms);
  scope.statementCount += 1;
  scope.rowsRead += rowsRead;
  scope.rowsWritten += rowsWritten;
  scope.durationMs += durationMs;
  const table = singleTableForSql(sql);
  const item = scope.tables[table] || (scope.tables[table] = {
    statements: 0, rowsRead: 0, rowsWritten: 0, durationMs: 0
  });
  item.statements += 1;
  item.rowsRead += rowsRead;
  item.rowsWritten += rowsWritten;
  item.durationMs += durationMs;
}

export function recordKuroMarketTursoUsage(env, requests, results) {
  const scope = env?.__KURO_MARKET_TURSO_USAGE_SCOPE;
  if (!scope || !Array.isArray(requests) || !Array.isArray(results)) return;
  scope.pipelineCount += 1;
  requests.forEach((request, index) => {
    const result = results[index];
    if (!request || result?.type !== "ok") return;
    if (request.type === "execute") {
      addStatementUsage(scope, request.stmt?.sql, result.response?.result);
      return;
    }
    if (request.type === "batch") {
      const steps = Array.isArray(request.batch?.steps) ? request.batch.steps : [];
      const completed = result.response?.result?.step_results;
      if (!Array.isArray(completed)) return;
      steps.forEach((step, stepIndex) => {
        const statementResult = completed[stepIndex];
        if (statementResult) addStatementUsage(scope, step?.stmt?.sql, statementResult);
      });
    }
  });
}

export function snapshotKuroMarketTursoUsageScope(scope) {
  if (!scope || !Number(scope.statementCount)) return null;
  const tables = Object.entries(scope.tables || {}).slice(0, MAX_TABLES_PER_REPORT).map(([name, value]) => ({
    name,
    statements: safeNumber(value?.statements),
    rowsRead: safeNumber(value?.rowsRead),
    rowsWritten: safeNumber(value?.rowsWritten),
    durationMs: safeNumber(value?.durationMs)
  }));
  return {
    timestamp: new Date().toISOString(),
    source: cleanSource(scope.source),
    requests: 1,
    pipelines: safeNumber(scope.pipelineCount),
    statements: safeNumber(scope.statementCount),
    rowsRead: safeNumber(scope.rowsRead),
    rowsWritten: safeNumber(scope.rowsWritten),
    durationMs: safeNumber(scope.durationMs),
    tables
  };
}

function emptyTotals() {
  return { requests: 0, pipelines: 0, statements: 0, rowsRead: 0, rowsWritten: 0, durationMs: 0 };
}

function addTotals(target, value) {
  for (const key of ["requests", "pipelines", "statements", "rowsRead", "rowsWritten", "durationMs"]) {
    target[key] = safeNumber(target[key]) + safeNumber(value?.[key]);
  }
}

export async function storeKuroMarketTursoUsage(state, report) {
  if (!state?.storage || !report || !Number(report.statements)) return false;
  const now = Date.now();
  const timestamp = Date.parse(String(report.timestamp || ""));
  const recordedAt = Number.isFinite(timestamp) ? timestamp : now;
  const day = new Date(recordedAt).toISOString().slice(0, 10);
  const source = cleanSource(report.source);
  const data = await state.storage.get(USAGE_KEY) || { version: 1, days: {} };
  if (!data.days || typeof data.days !== "object") data.days = {};
  const daily = data.days[day] || { sources: {} };
  if (!daily.sources || typeof daily.sources !== "object") daily.sources = {};
  const current = daily.sources[source] || { ...emptyTotals(), tables: {} };
  addTotals(current, report);
  if (!current.tables || typeof current.tables !== "object") current.tables = {};
  for (const table of (Array.isArray(report.tables) ? report.tables : []).slice(0, MAX_TABLES_PER_REPORT)) {
    const name = String(table?.name || "other").slice(0, 64);
    const item = current.tables[name] || { statements: 0, rowsRead: 0, rowsWritten: 0, durationMs: 0 };
    for (const key of ["statements", "rowsRead", "rowsWritten", "durationMs"]) {
      item[key] = safeNumber(item[key]) + safeNumber(table?.[key]);
    }
    current.tables[name] = item;
  }
  daily.sources[source] = current;
  daily.updatedAt = new Date(now).toISOString();
  data.days[day] = daily;

  if (!data.hours || typeof data.hours !== "object") data.hours = {};
  const hour = new Date(recordedAt);
  hour.setUTCMinutes(0, 0, 0);
  const hourKey = hour.toISOString().slice(0, 13);
  const hourly = data.hours[hourKey] || { sources: {} };
  if (!hourly.sources || typeof hourly.sources !== "object") hourly.sources = {};
  const hourCurrent = hourly.sources[source] || emptyTotals();
  addTotals(hourCurrent, report);
  hourly.sources[source] = hourCurrent;
  data.hours[hourKey] = hourly;

  const minimum = new Date(now - USAGE_RETENTION_DAYS * 86400000).toISOString().slice(0, 10);
  for (const oldDay of Object.keys(data.days)) {
    if (oldDay < minimum) delete data.days[oldDay];
  }
  const minimumHour = new Date(now - USAGE_HOURLY_RETENTION_HOURS * 3600000).toISOString().slice(0, 13);
  for (const oldHour of Object.keys(data.hours)) {
    if (oldHour < minimumHour) delete data.hours[oldHour];
  }
  data.version = 1;
  await state.storage.put(USAGE_KEY, data);
  return true;
}

export async function readKuroMarketTursoUsage(state, days = 7) {
  const count = Math.max(1, Math.min(30, Math.trunc(Number(days) || 7)));
  const data = await state?.storage?.get(USAGE_KEY) || { days: {} };
  const minimum = new Date(Date.now() - (count - 1) * 86400000).toISOString().slice(0, 10);
  const sourceTotals = new Map();
  const tableTotals = new Map();
  const totals = emptyTotals();
  const includedDays = Object.keys(data.days || {}).filter(day => day >= minimum).sort();
  for (const day of includedDays) {
    for (const [source, value] of Object.entries(data.days[day]?.sources || {})) {
      let current = sourceTotals.get(source);
      if (!current) { current = { source, ...emptyTotals() }; sourceTotals.set(source, current); }
      addTotals(current, value);
      addTotals(totals, value);
      for (const [name, table] of Object.entries(value.tables || {})) {
        let row = tableTotals.get(name);
        if (!row) { row = { name, statements: 0, rowsRead: 0, rowsWritten: 0, durationMs: 0 }; tableTotals.set(name, row); }
        for (const key of ["statements", "rowsRead", "rowsWritten", "durationMs"]) {
          row[key] = safeNumber(row[key]) + safeNumber(table?.[key]);
        }
      }
    }
  }
  const minimumHour = new Date(Date.now() - 48 * 3600000).toISOString().slice(0, 13);
  const hourly = Object.entries(data.hours || {}).filter(([hour]) => hour >= minimumHour).sort(([a], [b]) => a.localeCompare(b)).map(([hour, value]) => {
    const hourTotals = emptyTotals();
    for (const sourceValue of Object.values(value?.sources || {})) addTotals(hourTotals, sourceValue);
    return { hour: hour + ":00:00.000Z", ...hourTotals };
  });
  return {
    ok: true,
    days: count,
    generatedAt: new Date().toISOString(),
    trackingStartedAt: includedDays.length ? includedDays[0] + "T00:00:00.000Z" : null,
    totals,
    sources: [...sourceTotals.values()].sort((a, b) => b.rowsRead - a.rowsRead).slice(0, 30),
    tables: [...tableTotals.values()].sort((a, b) => b.rowsRead - a.rowsRead).slice(0, 30),
    hourly
  };
}
