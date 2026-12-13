import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildKuroMarketPublicSnapshotFromRow } from "../kuro-market-d1.js";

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
  const snapshot = buildKuroMarketPublicSnapshotFromRow(row, { KRTC: { issuedShares: 1000 } });
  assert.equal(snapshot.version, 7);
  assert.equal(snapshot.configVersion, 3);
  assert.deepEqual(snapshot.articles.map(article => article.id), ["published-1"]);
  assert.deepEqual(snapshot.state.newsArticles.map(article => article.id), ["published-1"]);
  assert.deepEqual(snapshot.shareInventory.KRTC, { issuedShares: 1000 });
  assert.equal(Object.hasOwn(snapshot, "account"), false);
  assert.equal(Object.hasOwn(snapshot, "accounts"), false);
  assert.equal(Object.hasOwn(snapshot.state, "newsSettings"), false);
});

test("browser reader only selects the dedicated public snapshot table", () => {
  assert.match(reader, /SELECT payload FROM market_public_snapshot WHERE id = 1 LIMIT 1/);
  assert.match(reader, /credentials:\s*"omit"/);
  assert.doesNotMatch(reader, /TURSO_AUTH_TOKEN/);
  assert.match(source, /TURSO_PUBLIC_READONLY_TOKEN/);
  assert.match(source, /TURSO_AUTH_TOKEN/);
  assert.match(source, /market_public_snapshot/);
});

test("Worker exposes a separate public read-only config without exposing the writer token", () => {
  assert.match(worker, /\/api\/kuro-market\/public-config/);
  assert.match(source, /TURSO_PUBLIC_READONLY_TOKEN/);
  assert.match(worker, /publishKuroMarketPublicSnapshot/);
});
