import { getKuroMarketDb } from "./kuro-market-turso-db.js";

const MARKET_ORIGINS = new Set(["https://kurolab.cc.cd", "https://kurolab.games"]);

function marketPayload(row, now, lastPublishedAt) {
  let state = {};
  try { state = JSON.parse(row?.state_json || "{}"); } catch (_) {}
  const companies = Array.isArray(state.cos) ? state.cos : [];
  const history = state.priceHistory && typeof state.priceHistory === "object" ? state.priceHistory : {};
  const quotes = companies.map(company => ({
    s: String(company?.s || "").toUpperCase(),
    p: Number(company?.p) || 0,
    o: Number(company?.o) || 0
  })).filter(item => item.s && item.p > 0);
  const trades = {};
  for (const company of companies) {
    const symbol = String(company?.s || "").toUpperCase();
    if (!symbol) continue;
    const rows = Array.isArray(history[symbol]) ? history[symbol] : [];
    const fresh = rows.filter(point => Array.isArray(point) && Number(point[0]) > lastPublishedAt && Number(point[1]) > 0);
    if (fresh.length) trades[symbol] = fresh.map(point => ({ t: Number(point[0]), p: Number(point[1]), v: Math.max(0, Number(point[2]) || 0) }));
  }
  const fx = (Array.isArray(state.fx) ? state.fx : []).map(item => ({ k: String(item?.k || ""), v: Number(item?.v) || 0, o: Number(item?.o) || 0 })).filter(item => item.k && item.v > 0);
  const traded = companies.filter(company => Number(company?.p) > 0 && Array.isArray(history[company.s]) && history[company.s].length);
  const average = traded.length ? traded.reduce((sum, company) => sum + Number(company.p), 0) / traded.length : null;
  return { type: "market_tick", timestamp: Math.floor(now / 1000) * 1000, version: Number(row?.version) || 0, quotes, fx, average, trades, halted: Boolean(state.halt) };
}

export class KuroMarketRealtime {
  constructor(state, env) { this.state = state; this.env = env; }

  async fetch(request) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") || "";
    if (!MARKET_ORIGINS.has(origin)) return new Response("Origin not allowed", { status: 403 });
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return Response.json({ ok: true, service: "kuro-market-realtime" });
    const db = await getKuroMarketDb(this.env);
    if (!db) return Response.json({ error: "market_database_unavailable" }, { status: 503 });
    const existingSockets = this.state.getWebSockets().length;
    const pair = new WebSocketPair();
    const client = pair[0], server = pair[1];
    this.state.acceptWebSocket(server);
    try {
      const connectedAt = Date.now();
      const row = await db.prepare("SELECT state_json,version FROM market_shared_state WHERE id=1 LIMIT 1").first();
      server.send(JSON.stringify(marketPayload(row, connectedAt, connectedAt)));
      const lastPublishedAt = await this.state.storage.get("lastPublishedAt");
      if (existingSockets === 0 || lastPublishedAt == null) await this.state.storage.put("lastPublishedAt", connectedAt);
    } catch (error) {
      server.close(1011, "market snapshot unavailable");
      return Response.json({ error: "market_snapshot_unavailable" }, { status: 503 });
    }
    const alarm = await this.state.storage.getAlarm();
    if (alarm === null) await this.state.storage.setAlarm(Date.now() + 1000);
    return new Response(null, { status: 101, webSocket: client });
  }

  async alarm() {
    const sockets = this.state.getWebSockets();
    if (!sockets.length) return;
    try {
      const now = Date.now();
      const db = await getKuroMarketDb(this.env);
      if (!db) throw new Error("market database unavailable");
      const row = await db.prepare("SELECT state_json,version FROM market_shared_state WHERE id=1 LIMIT 1").first();
      const lastPublishedAt = Number(await this.state.storage.get("lastPublishedAt")) || 0;
      const payload = marketPayload(row, now, lastPublishedAt);
      const encoded = JSON.stringify(payload);
      for (const socket of sockets) { try { socket.send(encoded); } catch (_) { try { socket.close(1011, "send failed"); } catch (_) {} } }
      await this.state.storage.put("lastPublishedAt", now);
    } catch (error) {
      console.error("KURO MARKET realtime snapshot failed", error?.message || error);
    }
    if (this.state.getWebSockets().length) await this.state.storage.setAlarm(Date.now() + 1000);
  }

  webSocketMessage(socket, message) {
    if (message === "ping") { try { socket.send("pong"); } catch (_) {} }
  }
  webSocketClose(socket) { try { socket.close(1000, "closed"); } catch (_) {} }
  webSocketError(socket) { try { socket.close(1011, "socket error"); } catch (_) {} }
}
