(function () {
  "use strict";
  const CONFIG_PATH = "/api/kuro-market/public-config";
  const QUERY = "SELECT payload FROM market_public_snapshot WHERE id = 1 LIMIT 1";
  let cachedSnapshot = null, cachedAt = 0, inflight = null;
  let cachedConfig = null, cachedConfigAt = 0, configInflight = null;
  const CACHE_MS = 10000;
  const CONFIG_CACHE_MS = 300000;

  function endpointFor(raw) {
    const url = new URL(String(raw || "").replace(/^libsql:/i, "https:"));
    if (url.protocol !== "https:") throw new Error("Turso requires HTTPS");
    url.pathname = "/v3/pipeline";
    url.search = "";
    url.hash = "";
    return url.toString();
  }

  function textValue(value) {
    if (typeof value === "string") return value;
    if (value && value.type === "text") return String(value.value || "");
    return "";
  }

  async function getConfig() {
    if (cachedConfigAt && Date.now() - cachedConfigAt < CONFIG_CACHE_MS) return cachedConfig;
    if (configInflight) return configInflight;
    configInflight = (async function () {
      const configResponse = await fetch(CONFIG_PATH, {
        method: "GET",
        headers: { Accept: "application/json" },
        credentials: "same-origin",
        cache: "default"
      });
      const config = await configResponse.json().catch(() => null);
      if (!configResponse.ok || !config || config.enabled !== true || !config.url || !config.token) {
        cachedConfig = null;
        cachedConfigAt = Date.now();
        return null;
      }
      cachedConfig = { url: config.url, token: config.token };
      cachedConfigAt = Date.now();
      return cachedConfig;
    })();
    try {
      return await configInflight;
    } finally {
      configInflight = null;
    }
  }

  async function load(force) {
    if (!force && cachedSnapshot && Date.now() - cachedAt < CACHE_MS) return cachedSnapshot;
    if (!force && inflight) return inflight;
    inflight = (async function () {
      const config = await getConfig();
      if (!config) return null;

      const response = await fetch(endpointFor(config.url), {
        method: "POST",
        mode: "cors",
        credentials: "omit",
        cache: "no-store",
        headers: {
          Authorization: "Bearer " + config.token,
          "Content-Type": "application/json",
          Accept: "application/json"
        },
        body: JSON.stringify({
          baton: null,
          requests: [
            { type: "execute", stmt: { sql: QUERY, want_rows: true } },
            { type: "close" }
          ]
        })
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || !Array.isArray(result?.results)) {
        throw new Error("Turso public market read failed (" + response.status + ")");
      }
      const executed = result.results.find(item => item?.type === "ok" && item.response?.type === "execute");
      const serialized = textValue(executed?.response?.result?.rows?.[0]?.[0]);
      if (!serialized) return null;
      const snapshot = JSON.parse(serialized);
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
    clear: function () { cachedSnapshot = null; cachedAt = 0; inflight = null; cachedConfig = null; cachedConfigAt = 0; configInflight = null; }
  };
})();
