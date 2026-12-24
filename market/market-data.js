(function () {
  "use strict";
  const SNAPSHOT_PATH = "/api/kuro-market/public-snapshot";
  let cachedSnapshot = null, cachedAt = 0, inflight = null;
  const CACHE_MS = 5000;
  const STALE_CACHE_MS = 5 * 60 * 1000;

  async function load(force) {
    const cacheAge = cachedSnapshot ? Math.max(0, Date.now() - cachedAt) : Infinity;
    if (cachedSnapshot && cacheAge < CACHE_MS) return cachedSnapshot;
    if (!force && inflight) return inflight;
    inflight = (async function () {
      try {
        const response = await fetch(SNAPSHOT_PATH, {
          method: "GET",
          headers: { Accept: "application/json" },
          credentials: "same-origin",
          cache: "no-store"
        });
        const result = await response.json().catch(() => null);
        if (!response.ok || result?.ok !== true) {
          throw new Error("KURO MARKET public snapshot is unavailable (" + response.status + ")");
        }
        const snapshot = result.snapshot;
        if (!snapshot || !snapshot.state || !Array.isArray(snapshot.state.cos)) {
          throw new Error("KURO MARKET public snapshot payload is invalid");
        }
        cachedSnapshot = snapshot;
        cachedAt = Date.now();
        return snapshot;
      } catch (error) {
        // The order book is display-only data. Keep the last validated copy on
        // screen during a short outage; never use it to authorize or execute trades.
        if (cachedSnapshot && cacheAge <= STALE_CACHE_MS) {
          console.warn("KURO MARKET using cached order book after snapshot refresh failure",
            String(error?.message || error).slice(0, 160));
          return cachedSnapshot;
        }
        throw error;
      }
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
