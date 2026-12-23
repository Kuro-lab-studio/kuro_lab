(function () {
  "use strict";
  const SNAPSHOT_PATH = "/api/kuro-market/public-snapshot";
  let cachedSnapshot = null, cachedAt = 0, inflight = null;
  const CACHE_MS = 60000;

  async function load(force) {
    if (!force && cachedSnapshot && Date.now() - cachedAt < CACHE_MS) return cachedSnapshot;
    if (!force && inflight) return inflight;
    inflight = (async function () {
      const snapshotUrl = SNAPSHOT_PATH + (force ? "?force=1" : "");
      const response = await fetch(snapshotUrl, {
        method: "GET",
        headers: { Accept: "application/json" },
        credentials: "same-origin",
        cache: force ? "no-store" : "default"
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || result?.ok !== true) {
        throw new Error("KURO MARKET public snapshot is unavailable (" + response.status + ")");
      }
      const snapshot = result.snapshot;
      if (!snapshot || !snapshot.state || !Array.isArray(snapshot.state.cos)) return null;
      cachedSnapshot = snapshot;
      cachedAt = Date.now();
      return snapshot;
    })();
    try {
      return await inflight;
    } finally {
      inflight = null;
    }
  }

  window.KuroMarketPublicData = {
    load: function (options) { return load(options === true || options?.force === true); },
    clear: function () { cachedSnapshot = null; cachedAt = 0; inflight = null; }
  };
})();
