import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildKuroMarketPublicSnapshotFromRow } from "../kuro-market-d1.js";
import {
  getKuroMarketPublicConfig,
  isKuroMarketSnapshotAtLeastAsFresh,
  readKuroMarketPublicSnapshot,
  readKuroMarketPublicSnapshotSerialized
} from "../kuro-market-turso.js";

const source = readFileSync(new URL("../kuro-market-turso.js", import.meta.url), "utf8");
const worker = readFileSync(new URL("../worker.js", import.meta.url), "utf8");
const reader = readFileSync(new URL("../market/market-data.js", import.meta.url), "utf8");

test("public market snapshot contains only published news and no user accounts", () => {
  const row = {
    state_json: JSON.stringify({
      cos: [{ s: "KRTC", n: "KURO TECH", p: 12, o: 10, sh: 1000 }],
      fx: [{ k: "KCO/USD", v: 1, o: 1 }],
      news: [],
      notice: null,
      halt: false,
      peg: { c: "USD", n: 1 },
      corp: {},
      newsArticles: [
        { id: "published-1", status: "published", title: "Public", body: "Public body", category: "市場速報" },
        { id: "draft-1", status: "draft", title: "Private draft", body: "Draft body", category: "市場速報" }
      ],
      priceHistory: {}
    }),
    version: 7,
    config_version: 3,
    updated_at: "2026-12-13T00:00:00.000Z"
  };
  const orderBook = { KRTC: { asks: [{ price: 12.5, quantity: 10, orderCount: 2 }], bids: [] } };
  const snapshot = buildKuroMarketPublicSnapshotFromRow(
    row,
    { KRTC: { issuedShares: 1000 } },
    orderBook
  );
  assert.equal(snapshot.version, 7);
  assert.equal(snapshot.configVersion, 3);
  assert.deepEqual(snapshot.articles.map(article => article.id), ["published-1"]);
  assert.deepEqual(snapshot.state.newsArticles.map(article => article.id), ["published-1"]);
  assert.deepEqual(snapshot.shareInventory.KRTC, { issuedShares: 1000 });
  assert.deepEqual(snapshot.orderBook, orderBook);
  assert.equal(Object.hasOwn(snapshot, "account"), false);
  assert.equal(Object.hasOwn(snapshot, "accounts"), false);
  assert.equal(Object.hasOwn(snapshot.state, "newsSettings"), false);
});

test("public snapshot publishes retained OHLCV history and upgrades legacy trades", () => {
  const now = Date.now();
  const row = {
    state_json: JSON.stringify({
      cos: [{ s: "KRTC", n: "KURO TECH", p: 12, o: 10, sh: 1000 }],
      priceHistory: { KRTC: [[now - 60000, 10, 4], [now, 12, 7]] },
      priceBars: {}
    }),
    version: 9,
    config_version: 4,
    updated_at: new Date(now).toISOString()
  };
  const snapshot = buildKuroMarketPublicSnapshotFromRow(row);
  const oneSecond = snapshot.state.priceBars.KRTC["1000"];
  assert.ok(Array.isArray(oneSecond) && oneSecond.length >= 2);
  assert.equal(oneSecond.at(-1)[4], 12, "latest archived close matches the last execution");
  assert.equal(oneSecond.at(-1)[5], 7, "archived volume preserves executed shares");
});

test("browser reader calls only the same-origin cached Worker endpoint", () => {
  assert.match(reader, /\/api\/kuro-market\/public-snapshot/);
  assert.match(reader, /credentials:\s*"same-origin"/);
  assert.doesNotMatch(reader, /Authorization|market_public_snapshot|TURSO_PUBLIC_READONLY_TOKEN/);
  assert.match(source, /TURSO_AUTH_TOKEN/);
  assert.doesNotMatch(source, /TURSO_PUBLIC_READONLY_TOKEN/);
  assert.match(source, /market_public_snapshot/);
});

test("snapshot ordering accepts a fresh post-reset revision and rejects delayed stale publishes", () => {
  const beforeReset = {
    version: 184,
    updatedAt: "2026-12-18T23:59:58.000Z",
    state: { halt: true, cos: [] }
  };
  const afterReset = {
    version: 1,
    updatedAt: "2026-12-19T00:01:00.000Z",
    state: { halt: false, cos: [] }
  };
  assert.equal(isKuroMarketSnapshotAtLeastAsFresh(afterReset, beforeReset), true,
    "a newer canonical update time wins even when the market version restarted");
  assert.equal(isKuroMarketSnapshotAtLeastAsFresh(beforeReset, afterReset), false,
    "a delayed pre-reset publication cannot replace the newer snapshot");
  assert.equal(isKuroMarketSnapshotAtLeastAsFresh(
    { version: 9, updatedAt: "2026-12-19T00:02:00.000Z" },
    { version: 8, updatedAt: "2026-12-19T00:02:00.000Z" }
  ), true, "the version resolves equal update timestamps");

  assert.ok(source.includes("WHERE excluded.updated_at > market_public_snapshot.updated_at"),
    "the persistent snapshot compares canonical update times before versions");
  assert.ok(source.includes("isKuroMarketSnapshotAtLeastAsFresh(snapshot, cachedPublicSnapshot)"),
    "the isolate cache uses the same reset-aware freshness rule");
  assert.ok(source.includes("cachedPublicSnapshot = snapshot"),
    "the publisher refreshes the current Worker isolate cache after the database commit");
  assert.match(source, /PUBLIC_SNAPSHOT_FORCE_MIN_INTERVAL_MS = 5000/);
  assert.match(source, /readKuroMarketPublicSnapshotSerialized/);
  assert.match(source, /cachedPublicSnapshotJson/);
  assert.match(source, /PUBLIC_SNAPSHOT_STALE_MAX_MS = 5 \* 60 \* 1000/);
  assert.ok(worker.includes('const forceSnapshot = url.searchParams.get("force") === "1"'));
  assert.ok(worker.includes('readKuroMarketPublicSnapshotSerialized(scopedEnv, { force: forceSnapshot })'));
  assert.ok(worker.includes("'{\"ok\":true,\"snapshot\":' + snapshotJson"));
  assert.doesNotMatch(worker, /JSON\.stringify\(\{ ok: true, snapshot \}\)/);
  assert.ok(worker.includes('forceSnapshot ? "no-store"'));
  assert.ok(reader.includes('const SNAPSHOT_PATH = "/api/kuro-market/public-snapshot"'));
  assert.doesNotMatch(reader, /\?force=1/);
  assert.match(reader, /cachedSnapshot && cacheAge <= STALE_CACHE_MS/);
});

test("serialized market snapshot reader returns the stored JSON without parsing the large snapshot", async () => {
  const { readKuroMarketPublicSnapshotSerialized: readSerialized } =
    await import("../kuro-market-turso.js?serialized-market-snapshot-test");
  const previousFetch = globalThis.fetch;
  const snapshotText = JSON.stringify({
    version: 12,
    updatedAt: "2026-12-24T00:00:00.000Z",
    state: { cos: [{ s: "KRTC", p: 10 }], priceBars: { KRTC: { "1000": [[1, 10, 10, 10, 10, 1]] } } }
  });
  let authorization = "";
  globalThis.fetch = async (_url, options) => {
    authorization = options.headers.Authorization;
    return new Response(JSON.stringify({
      results: [
        { type: "ok", response: { type: "execute", result: { rows: [[{ type: "text", value: snapshotText }]] } } },
        { type: "ok", response: { type: "close" } }
      ]
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const serialized = await readSerialized({
      TURSO_DATABASE_URL: "libsql://serialized.example",
      TURSO_AUTH_TOKEN: "serialized-private-token"
    }, { force: true });
    assert.equal(serialized, snapshotText);
    assert.equal(authorization, "Bearer serialized-private-token");
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test("public Worker config never reveals database URL or access tokens", () => {
  const config = getKuroMarketPublicConfig({
    TURSO_DATABASE_URL: "libsql://private.example",
    TURSO_AUTH_TOKEN: "private-db-token",
    TURSO_PUBLIC_READONLY_TOKEN: "legacy-public-token"
  });
  assert.deepEqual(config, { ok: true, enabled: true, transport: "worker-cache" });
  assert.doesNotMatch(JSON.stringify(config), /private-db-token|legacy-public-token|private.example/);
});

test("public snapshot fetch uses the private token only inside the Worker", async () => {
  const previousFetch = globalThis.fetch;
  let authorization = "";
  const snapshot = {
    version: 8,
    state: { cos: [{ s: "KRTC", p: 10 }] }
  };
  globalThis.fetch = async (_url, options) => {
    authorization = options.headers.Authorization;
    return new Response(JSON.stringify({
      baton: null,
      base_url: null,
      results: [
        { type: "ok", response: { type: "execute", result: { rows: [[{ type: "text", value: JSON.stringify(snapshot) }]] } } },
        { type: "ok", response: { type: "close" } }
      ]
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const result = await readKuroMarketPublicSnapshot({
      TURSO_DATABASE_URL: "libsql://private.example",
      TURSO_AUTH_TOKEN: "worker-private-token"
    }, { force: true });
    assert.deepEqual(result, snapshot);
    assert.equal(authorization, "Bearer worker-private-token");
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test("Worker exposes a cached same-origin snapshot route and a credential-free config", () => {
  assert.match(worker, /\/api\/kuro-market\/public-snapshot/);
  assert.match(worker, /readKuroMarketPublicSnapshot/);
  assert.match(worker, /\/api\/kuro-market\/public-config/);
  assert.match(source, /publishKuroMarketPublicSnapshot/);
  assert.doesNotMatch(source, /TURSO_PUBLIC_READONLY_TOKEN/);
});

test("parallel Worker requests do not share an in-flight Turso snapshot promise", async () => {
  const { readKuroMarketPublicSnapshot: readFresh } = await import("../kuro-market-turso.js?parallel-request-test");
  const previousFetch = globalThis.fetch;
  let calls = 0;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const snapshot = { version: 11, state: { cos: [{ s: "ANPN", p: 10 }] } };
  globalThis.fetch = async () => {
    calls++;
    await gate;
    return new Response(JSON.stringify({
      results: [
        { type: "ok", response: { type: "execute", result: {
          rows: [[{ type: "text", value: JSON.stringify(snapshot) }]]
        } } },
        { type: "ok", response: { type: "close" } }
      ]
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const env = {
      TURSO_DATABASE_URL: "libsql://parallel.example",
      TURSO_AUTH_TOKEN: "worker-private-token"
    };
    const first = readFresh(env);
    const second = readFresh(env);
    assert.equal(calls, 2, "each request must start its own request-scoped Turso fetch");
    release();
    const [left, right] = await Promise.all([first, second]);
    assert.deepEqual(left, snapshot);
    assert.deepEqual(right, snapshot);
  } finally {
    release?.();
    globalThis.fetch = previousFetch;
  }
});
