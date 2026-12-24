import { getKuroMarketDb } from "./kuro-market-turso-db.js";
import { publishKuroMarketPublicSnapshot } from "./kuro-market-turso.js";
import {
  createKuroMarketTursoUsageScope,
  createKuroMarketTursoUsageEnv,
  snapshotKuroMarketTursoUsageScope,
  storeKuroMarketTursoUsage,
  readKuroMarketTursoUsage
} from "./kuro-market-turso-usage.js";

const MARKET_ORIGINS = new Set(["https://kurolab.cc.cd", "https://kurolab.games"]);
const PUBLISH_PATH = "/publish";
const EVENT_DEBOUNCE_MS = 120;
const SNAPSHOT_DEBOUNCE_MS = 5000;
const SNAPSHOT_REFRESH_KEY = "market-public-snapshot-refresh";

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

    if (url.pathname === "/turso-usage/record" || url.pathname === "/turso-usage/read") {
      if (request.method !== "POST" || request.headers.get("X-Kuro-Market-Event") !== "worker-internal") {
        return Response.json({ error: "not_found" }, { status: 404 });
      }
      if (url.pathname === "/turso-usage/record") {
        const report = await request.json().catch(() => null);
        if (!report || typeof report !== "object" || !Number(report.statements)) {
          return Response.json({ error: "invalid_usage_report" }, { status: 400 });
        }
        await storeKuroMarketTursoUsage(this.state, report);
        return Response.json({ ok: true });
      }
      const body = await request.json().catch(() => ({}));
      return Response.json(await readKuroMarketTursoUsage(this.state, body?.days));
    }

    // Market writes request a snapshot refresh through the same DO. Requests are
    // coalesced for five seconds, including when no browser WebSocket is connected.
    if (url.pathname === "/snapshot-refresh") {
      if (request.method !== "POST" || request.headers.get("X-Kuro-Market-Event") !== "worker-internal") {
        return Response.json({ error: "not_found" }, { status: 404 });
      }
      const current = await this.state.storage.get(SNAPSHOT_REFRESH_KEY);
      const next = current && typeof current === "object"
        ? { sequence: (Number(current.sequence) || 0) + 1, requestedAt: Number(current.requestedAt) || Date.now() }
        : { sequence: 1, requestedAt: Date.now() };
      await this.state.storage.put(SNAPSHOT_REFRESH_KEY, next);
      const alarm = await this.state.storage.getAlarm();
      if (alarm === null || alarm > Date.now() + EVENT_DEBOUNCE_MS) {
        await this.state.storage.setAlarm(Date.now() + EVENT_DEBOUNCE_MS);
      }
      return Response.json({ ok: true, queued: true, sequence: next.sequence });
    }

    // This route is invoked only through the Worker-owned Durable Object binding.
    // It accepts a lightweight event signal and never reads Turso in the request.
    if (url.pathname === PUBLISH_PATH) {
      if (request.method !== "POST" || request.headers.get("X-Kuro-Market-Event") !== "worker-internal") {
        return Response.json({ error: "not_found" }, { status: 404 });
      }
      const sockets = this.state.getWebSockets();
      if (!sockets.length) return Response.json({ ok: true, skipped: "no_connected_clients" });
      const alarm = await this.state.storage.getAlarm();
      if (alarm === null || await this.state.storage.get(SNAPSHOT_REFRESH_KEY)) {
        await this.state.storage.setAlarm(Date.now() + EVENT_DEBOUNCE_MS);
      }
      return Response.json({ ok: true, queued: true });
    }

    const origin = request.headers.get("Origin") || "";
    if (!MARKET_ORIGINS.has(origin)) return new Response("Origin not allowed", { status: 403 });
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return Response.json({ ok: true, service: "kuro-market-realtime", mode: "event-driven" });
    }

    const usageScope = createKuroMarketTursoUsageScope("WEBSOCKET /api/kuro-market/realtime");
    const usageEnv = createKuroMarketTursoUsageEnv(this.env, usageScope);
    const db = await getKuroMarketDb(usageEnv);
    if (!db) return Response.json({ error: "market_database_unavailable" }, { status: 503 });
    const pair = new WebSocketPair();
    const client = pair[0], server = pair[1];
    this.state.acceptWebSocket(server);
    try {
      const connectedAt = Date.now();
      let lastPublishedAt = Number(await this.state.storage.get("lastPublishedAt")) || 0;
      if (!lastPublishedAt && this.state.getWebSockets().length === 1) {
        lastPublishedAt = connectedAt;
        await this.state.storage.put("lastPublishedAt", lastPublishedAt);
      }
      const row = await db.prepare("SELECT state_json,version FROM market_shared_state WHERE id=1 LIMIT 1").first();
      server.send(JSON.stringify(marketPayload(row, connectedAt, Math.max(0, connectedAt - 15000))));
    } catch (error) {
      server.close(1011, "market snapshot unavailable");
      return Response.json({ error: "market_snapshot_unavailable" }, { status: 503 });
    } finally {
      const report = snapshotKuroMarketTursoUsageScope(usageScope);
      if (report) {
        try { await storeKuroMarketTursoUsage(this.state, report); }
        catch (usageError) {
          console.error("[KURO MARKET TURSO USAGE] realtime record failed", String(usageError?.message || usageError).slice(0, 160));
        }
      }
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  async alarm() {
    // A market write schedules a one-shot snapshot refresh. The first write in
    // a burst anchors a five-second window; later writes increment its sequence
    // without creating more database work.
    const sockets = this.state.getWebSockets();
    const now = Date.now();
    let snapshotRequest = await this.state.storage.get(SNAPSHOT_REFRESH_KEY);
    const hasSnapshotRequest = Boolean(snapshotRequest && typeof snapshotRequest === "object");
    const requestedAt = hasSnapshotRequest ? Number(snapshotRequest.requestedAt) || now : 0;
    const snapshotDue = hasSnapshotRequest && now >= requestedAt + SNAPSHOT_DEBOUNCE_MS;

    if (!sockets.length && !hasSnapshotRequest) return;
    if (hasSnapshotRequest && !snapshotDue) {
      // Realtime clients still receive the current tick now; only the expensive
      // all-account snapshot rebuild is delayed until the coalescing window ends.
      await this.state.storage.setAlarm(requestedAt + SNAPSHOT_DEBOUNCE_MS);
      if (!sockets.length) return;
    }

    const usageScope = createKuroMarketTursoUsageScope("INTERNAL realtime alarm");
    const usageEnv = createKuroMarketTursoUsageEnv(this.env, usageScope);
    try {
      if (snapshotDue) {
        const sequence = Number(snapshotRequest.sequence) || 0;
        await publishKuroMarketPublicSnapshot(usageEnv);
        const latestRequest = await this.state.storage.get(SNAPSHOT_REFRESH_KEY);
        if (Number(latestRequest?.sequence) === sequence) {
          await this.state.storage.delete(SNAPSHOT_REFRESH_KEY);
        } else if (latestRequest && typeof latestRequest === "object") {
          // A write landed during the snapshot build. Keep it queued for one
          // follow-up publication instead of losing the invalidation.
          await this.state.storage.put(SNAPSHOT_REFRESH_KEY, {
            sequence: Number(latestRequest.sequence) || sequence + 1,
            requestedAt: Date.now()
          });
          await this.state.storage.setAlarm(Date.now() + SNAPSHOT_DEBOUNCE_MS);
        }
      }

      if (!sockets.length) return;
      const db = await getKuroMarketDb(usageEnv);
      if (!db) throw new Error("market database unavailable");
      const row = await db.prepare("SELECT state_json,version FROM market_shared_state WHERE id=1 LIMIT 1").first();
      const lastPublishedAt = Number(await this.state.storage.get("lastPublishedAt")) || 0;
      const payload = marketPayload(row, now, lastPublishedAt);
      const encoded = JSON.stringify(payload);
      let delivered = 0;
      for (const socket of sockets) {
        try { socket.send(encoded); delivered++; }
        catch (_) { try { socket.close(1011, "send failed"); } catch (_) {} }
      }
      if (delivered) await this.state.storage.put("lastPublishedAt", Math.max(0, now - 1));
    } catch (error) {
      console.error("KURO MARKET realtime event publish failed", error?.message || error);
      // The pending snapshot key remains set so Cloudflare's alarm retry can
      // finish the publication; no periodic polling loop is created.
      throw error;
    } finally {
      const report = snapshotKuroMarketTursoUsageScope(usageScope);
      if (report) {
        try { await storeKuroMarketTursoUsage(this.state, report); }
        catch (usageError) {
          console.error("[KURO MARKET TURSO USAGE] alarm record failed", String(usageError?.message || usageError).slice(0, 160));
        }
      }
    }
  }

  webSocketMessage(socket, message) {
    if (message === "ping") { try { socket.send("pong"); } catch (_) {} }
  }
  webSocketClose(socket) { try { socket.close(1000, "closed"); } catch (_) {} }
  webSocketError(socket) { try { socket.close(1011, "socket error"); } catch (_) {} }
}
