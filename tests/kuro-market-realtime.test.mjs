import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { KuroMarketRealtime } from "../kuro-market-realtime.js";

const workerSource = readFileSync(new URL("../worker.js", import.meta.url), "utf8");
const runnerSource = readFileSync(new URL("../market-bot-runner.js", import.meta.url), "utf8");
const realtimeSource = readFileSync(new URL("../kuro-market-realtime.js", import.meta.url), "utf8");

function makeRealtimeState(sockets = []) {
  const values = new Map();
  const calls = { alarms: [], storageWrites: [], deletes: 0 };
  const state = {
    getWebSockets: () => sockets,
    acceptWebSocket(socket) { sockets.push(socket); },
    storage: {
      async get(key) { return values.get(key) ?? null; },
      async put(key, value) { values.set(key, value); calls.storageWrites.push([key, value]); },
      async getAlarm() { return values.get("alarm") ?? null; },
      async setAlarm(value) { values.set("alarm", value); calls.alarms.push(value); },
      async deleteAlarm() { values.delete("alarm"); calls.deletes++; },
      async delete(key) { values.delete(key); calls.deletes++; }
    }
  };
  return { state, values, calls, sockets };
}

function makeMarketEnv(marketState, calls = { reads: 0 }) {
  return {
    KURO_BACKEND_DB: {
      prepare(sql) {
        assert.match(sql, /FROM market_shared_state/);
        return {
          async first() {
            calls.reads++;
            return { state_json: JSON.stringify(marketState), version: 9 };
          }
        };
      }
    }
  };
}

test("market realtime event coalesces notifications and broadcasts one current snapshot", async () => {
  const sent = [];
  const socket = { send(value) { sent.push(JSON.parse(value)); }, close() {} };
  const { state, values, calls } = makeRealtimeState([socket]);
  const marketState = {
    cos: [
      { s: "AAA", p: 12, o: 10 },
      { s: "BBB", p: 20, o: 20 }
    ],
    fx: [{ k: "KCO/USD", v: 1.2, o: 1.1 }],
    priceHistory: {
      AAA: [[1500, 11, 2], [1750, 12, 3]],
      BBB: []
    }
  };
  const dbCalls = { reads: 0 };
  const realtime = new KuroMarketRealtime(state, makeMarketEnv(marketState, dbCalls));
  const event = () => new Request("https://kuro-market-realtime.internal/publish", {
    method: "POST",
    headers: { "X-Kuro-Market-Event": "worker-internal" }
  });

  const first = await realtime.fetch(event());
  const second = await realtime.fetch(event());
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(dbCalls.reads, 0, "event requests only schedule a coalesced alarm");
  assert.equal(calls.alarms.length, 1, "bursts share one pending publish alarm");
  assert.equal(values.get("market-public-snapshot-refresh").sequence, 2,
    "market ticks also coalesce the public order-book snapshot refresh");

  // Durable Object alarms are one-shot; Cloudflare clears the fired alarm before invoking alarm().
  await state.storage.deleteAlarm();
  await realtime.alarm();
  assert.equal(dbCalls.reads, 1, "one event batch makes exactly one Turso state read");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, "market_tick");
  assert.equal(sent[0].version, 9);
  assert.equal(sent[0].quotes.find(item => item.s === "AAA").p, 12);
  assert.equal(sent[0].average, 12);
  assert.equal(sent[0].fx[0].v, 1.2);
  assert.deepEqual(sent[0].trades.AAA.map(item => item.v), [2, 3]);
  assert.ok(Math.abs(values.get("lastPublishedAt") - sent[0].timestamp) < 1000, "the event cursor stays within the published second");
  assert.equal(values.get("alarm"), values.get("market-public-snapshot-refresh").requestedAt + 8000, "the realtime DO schedules one coalesced snapshot refresh, not a polling loop");
});

test("market realtime event does not query Turso when no browser sockets are connected", async () => {
  const { state, calls } = makeRealtimeState([]);
  const dbCalls = { reads: 0 };
  const realtime = new KuroMarketRealtime(state, makeMarketEnv({}, dbCalls));
  const response = await realtime.fetch(new Request("https://kuro-market-realtime.internal/publish", {
    method: "POST",
    headers: { "X-Kuro-Market-Event": "worker-internal" }
  }));
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.skipped, "no_connected_clients");
  assert.equal(dbCalls.reads, 0);
  assert.equal(calls.alarms.length, 0);
});

test("public snapshot refresh requests are coalesced even with no connected clients", async () => {
  const { state, values, calls } = makeRealtimeState([]);
  const dbCalls = { reads: 0 };
  const realtime = new KuroMarketRealtime(state, makeMarketEnv({}, dbCalls));
  const refresh = () => new Request("https://kuro-market-realtime.internal/snapshot-refresh", {
    method: "POST",
    headers: { "X-Kuro-Market-Event": "worker-internal" }
  });

  const first = await realtime.fetch(refresh());
  const second = await realtime.fetch(refresh());
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal((await first.json()).sequence, 1);
  assert.equal((await second.json()).sequence, 2);
  assert.equal(values.get("market-public-snapshot-refresh").sequence, 2);
  assert.ok(calls.alarms.length >= 1);
  assert.equal(dbCalls.reads, 0, "queue requests never read the market database");

  // The first short alarm only arms the five-second coalescing deadline.
  await state.storage.deleteAlarm();
  await realtime.alarm();
  assert.equal(values.get("alarm"), values.get("market-public-snapshot-refresh").requestedAt + 8000);
  assert.equal(values.get("market-public-snapshot-refresh").sequence, 2);
  assert.equal(dbCalls.reads, 0, "no-socket snapshot refresh waits without an extra database query");
});

test("market realtime event endpoint rejects public and malformed requests", async () => {
  const { state } = makeRealtimeState([{ send() {}, close() {} }]);
  const realtime = new KuroMarketRealtime(state, makeMarketEnv({}));
  const response = await realtime.fetch(new Request("https://kuro-market-realtime.internal/publish", {
    method: "POST"
  }));
  assert.equal(response.status, 404);
});

test("internal Turso usage routes aggregate measured reports without exposing them publicly", async () => {
  const { state } = makeRealtimeState([]);
  const realtime = new KuroMarketRealtime(state, makeMarketEnv({}));
  const endpoint = "https://kuro-market-realtime.internal/turso-usage/";
  const unauthorized = await realtime.fetch(new Request(endpoint + "read", {
    method: "POST",
    body: JSON.stringify({ days: 7 })
  }));
  assert.equal(unauthorized.status, 404);

  const report = {
    timestamp: new Date().toISOString(),
    source: "GET /api/kuro-market/state",
    requests: 1, pipelines: 1, statements: 2,
    rowsRead: 13, rowsWritten: 0, durationMs: 2,
    tables: [{ name: "market_shared_state", statements: 2, rowsRead: 13, rowsWritten: 0, durationMs: 2 }]
  };
  const record = await realtime.fetch(new Request(endpoint + "record", {
    method: "POST",
    headers: { "X-Kuro-Market-Event": "worker-internal", "Content-Type": "application/json" },
    body: JSON.stringify(report)
  }));
  assert.equal(record.status, 200);
  const read = await realtime.fetch(new Request(endpoint + "read", {
    method: "POST",
    headers: { "X-Kuro-Market-Event": "worker-internal", "Content-Type": "application/json" },
    body: JSON.stringify({ days: 7 })
  }));
  const data = await read.json();
  assert.equal(read.status, 200);
  assert.equal(data.totals.rowsRead, 13);
  assert.equal(data.sources[0].source, "GET /api/kuro-market/state");
  assert.equal(data.tables[0].name, "market_shared_state");
});


test("a slow snapshot rebuild does not block live quote delivery and is retried with backoff", async () => {
  const sent = [];
  const socket = { send(value) { sent.push(JSON.parse(value)); }, close() {} };
  const { state, values, calls } = makeRealtimeState([socket]);
  const marketState = {
    cos: [{ s: "AAA", p: 12, o: 10 }],
    fx: [],
    priceHistory: { AAA: [[1500, 12, 1]] }
  };
  values.set("market-public-snapshot-refresh", {
    sequence: 4,
    requestedAt: Date.now() - 20000
  });
  const env = {
    KURO_BACKEND_DB: {
      prepare(sql) {
        if (/FROM market_shared_state/.test(sql)) {
          return { async first() { return { state_json: JSON.stringify(marketState), version: 11 }; } };
        }
        return { async all() { throw new Error("snapshot account scan temporarily unavailable"); } };
      }
    }
  };
  const realtime = new KuroMarketRealtime(state, env);

  await realtime.alarm();

  assert.equal(sent.length, 1, "the current market tick is sent before snapshot rebuilding");
  assert.equal(sent[0].version, 11);
  assert.equal(values.get("market-public-snapshot-refresh").sequence, 4,
    "a failed rebuild keeps its invalidation queued");
  assert.ok(calls.alarms.at(-1) >= Date.now() + 14900,
    "failed snapshot work backs off instead of immediately hammering Turso");
});

test("market realtime responds to ping messages", () => {
  let message = "";
  new KuroMarketRealtime({}, {}).webSocketMessage({ send(value) { message = value; } }, "ping");
  assert.equal(message, "pong");
});


test("market realtime is event-driven and has no periodic self-rescheduling poll", () => {
  assert.match(realtimeSource, /EVENT_DEBOUNCE_MS = 120/);
  assert.match(realtimeSource, /SNAPSHOT_DEBOUNCE_MS = 8000/);
  assert.ok(realtimeSource.indexOf("realtime tick delivery failed") < realtimeSource.indexOf("public snapshot refresh deferred"));
  assert.match(realtimeSource, /setAlarm\(Date\.now\(\) \+ EVENT_DEBOUNCE_MS\)/);
  assert.doesNotMatch(realtimeSource, /setAlarm\(Date\.now\(\) \+ 1000\)/);
  assert.match(workerSource, /async function publishKuroMarketRealtime\(env\)/);
  assert.match(workerSource, /await publishKuroMarketRealtime\(env\)/);
  const runnerAlarm = runnerSource.slice(runnerSource.indexOf("async alarm()"));
  assert.match(runnerAlarm, /await this\.publishRealtimeEvent\(\)/);
  assert.match(runnerSource, /async publishRealtimeEvent\(\)/);
  assert.match(runnerSource, /const namespace = this\.env\?\.KURO_MARKET_REALTIME/);
  assert.match(runnerSource, /namespace\.get\(id\)\.fetch\("https:\/\/kuro-market-realtime\.internal\/publish"/);
  assert.match(runnerSource, /X-Kuro-Market-Event.*worker-internal/);
  assert.match(runnerSource, /const namespace = this\.env\?\.KURO_MARKET_REALTIME/);
  assert.match(runnerSource, /namespace\.get\(id\)\.fetch\("https:\/\/kuro-market-realtime\.internal\/publish"/);
  assert.match(runnerSource, /X-Kuro-Market-Event.*worker-internal/);
});
