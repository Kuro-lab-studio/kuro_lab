import { verifyKuroMarketAdmin } from "./kuro-market-admin-auth.js";

function json(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
  });
}

export async function handleKuroMarketTursoUsageAdmin(request, env) {
  if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
  const auth = await verifyKuroMarketAdmin(request);
  if (!auth.ok) return json({ error: auth.error || "forbidden" }, auth.status || 403);
  const namespace = env?.KURO_MARKET_REALTIME;
  if (!namespace || typeof namespace.idFromName !== "function") {
    return json({ error: "market_usage_storage_unavailable" }, 503);
  }
  const requestedDays = Number(new URL(request.url).searchParams.get("days")) || 7;
  const days = Math.max(1, Math.min(30, Math.trunc(requestedDays)));
  const id = namespace.idFromName("global-market-feed");
  try {
    const response = await namespace.get(id).fetch("https://kuro-market-realtime.internal/turso-usage/read", {
      method: "POST",
      headers: {
        "X-Kuro-Market-Event": "worker-internal",
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ days })
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok || !payload?.ok) return json({ error: "market_usage_read_failed" }, 503);
    return json(payload);
  } catch (_) {
    return json({ error: "market_usage_read_failed" }, 503);
  }
}
