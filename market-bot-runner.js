import {
  createKuroMarketTursoUsageScope,
  createKuroMarketTursoUsageEnv,
  snapshotKuroMarketTursoUsageScope
} from "./kuro-market-turso-usage.js";
import { handleKuroMarketScheduledBots } from "./market-bots-d1.js";

const ROUND_INTERVAL_MS = 3000;
const MAX_ROUNDS_PER_MINUTE = 20;
const RUN_STORAGE_KEY = "market-bot-activity-run";

function minuteStart(timestamp) {
  return Math.floor(Number(timestamp) / 60000) * 60000;
}

function boundedRoundCount(value) {
  return Math.max(1, Math.min(MAX_ROUNDS_PER_MINUTE, Math.floor(Number(value) || 1)));
}

export class KuroMarketBotRunner {
  constructor(state, env) {
    this.state = state;
    this.env = env;
  }

  async persistTursoUsage(scope) {
    const report = snapshotKuroMarketTursoUsageScope(scope);
    if (!report) return;
    const namespace = this.env?.KURO_MARKET_REALTIME;
    if (!namespace || typeof namespace.idFromName !== "function") return;
    try {
      const id = namespace.idFromName("global-market-feed");
      const response = await namespace.get(id).fetch("https://kuro-market-realtime.internal/turso-usage/record", {
        method: "POST",
        headers: {
          "X-Kuro-Market-Event": "worker-internal",
          "Content-Type": "application/json"
        },
        body: JSON.stringify(report)
      });
      if (!response.ok) throw new Error("HTTP " + response.status);
    } catch (error) {
      console.error("[KURO MARKET BOT RUNNER] Turso usage save failed", String(error?.message || error).slice(0, 160));
    }
  }

  async publishRealtimeEvent() {
    const namespace = this.env?.KURO_MARKET_REALTIME;
    if (!namespace || typeof namespace.idFromName !== "function") return;
    try {
      const id = namespace.idFromName("global-market-feed");
      const response = await namespace.get(id).fetch("https://kuro-market-realtime.internal/publish", {
        method: "POST",
        headers: { "X-Kuro-Market-Event": "worker-internal" }
      });
      if (!response.ok) throw new Error("HTTP " + response.status);
    } catch (error) {
      console.error("[KURO MARKET BOT RUNNER] realtime event dispatch failed", String(error?.message || error).slice(0, 160));
    }
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (request.method !== "POST" || url.pathname !== "/start") {
      return new Response("Not found", { status: 404 });
    }
    let body;
    try {
      body = await request.json();
    } catch (_) {
      return Response.json({ error: "invalid_json" }, { status: 400 });
    }
    const scheduledTime = Number(body?.scheduledTime);
    if (!Number.isFinite(scheduledTime) || scheduledTime <= 0) {
      return Response.json({ error: "scheduled_time_required" }, { status: 400 });
    }
    return Response.json(await this.start(scheduledTime));
  }

  async start(scheduledTime = Date.now()) {
    const exactScheduledAt = Number(scheduledTime) > 0 ? Number(scheduledTime) : Date.now();
    const startAt = minuteStart(exactScheduledAt);
    const minuteKey = String(startAt);
    const current = await this.state.storage.get(RUN_STORAGE_KEY);
    if (current && current.minuteKey === minuteKey) {
      return {
        started: false,
        reason: "minute_already_scheduled",
        batchId: "market-bots-" + Math.floor(startAt / 60000),
        nextRoundIndex: Number(current.nextRoundIndex) || 0
      };
    }

    const run = {
      minuteKey,
      // Preserve Cloudflare's exact per-minute Cron timestamp. Rounding this
      // value to the minute boundary shortens the next interval by the cron's
      // seconds offset and can trigger the BOT minimum-interval guard.
      scheduledAt: exactScheduledAt,
      nextRoundIndex: 0,
      totalRounds: 1,
      inFlightRound: null
    };
    await this.state.storage.put(RUN_STORAGE_KEY, run);
    await this.state.storage.setAlarm(Date.now() + 50);
    return {
      started: true,
      reason: "activity_rounds_scheduled",
      batchId: "market-bots-" + Math.floor(startAt / 60000),
      intervalMs: ROUND_INTERVAL_MS,
      maximumRounds: MAX_ROUNDS_PER_MINUTE
    };
  }

  async alarm() {
    let run = await this.state.storage.get(RUN_STORAGE_KEY);
    if (!run || !run.minuteKey) return;

    const now = Date.now();
    if (now >= Number(run.scheduledAt) + 60000) {
      await this.state.storage.delete(RUN_STORAGE_KEY);
      return;
    }

    // If a previous alarm was interrupted after claiming a round, skip that
    // uncertain round rather than risk submitting the same strategy twice.
    if (run.inFlightRound !== null && run.inFlightRound !== undefined) {
      console.warn("[KURO MARKET BOT RUNNER] skipped an interrupted round", {
        batchId: "market-bots-" + Math.floor(Number(run.scheduledAt) / 60000),
        roundIndex: run.inFlightRound
      });
      run = { ...run, inFlightRound: null };
      await this.state.storage.put(RUN_STORAGE_KEY, run);
    }

    const roundIndex = Math.max(0, Math.floor(Number(run.nextRoundIndex) || 0));
    const totalRounds = boundedRoundCount(run.totalRounds);
    if (roundIndex >= totalRounds || roundIndex >= MAX_ROUNDS_PER_MINUTE) {
      await this.state.storage.delete(RUN_STORAGE_KEY);
      return;
    }

    const claimed = {
      ...run,
      nextRoundIndex: roundIndex + 1,
      inFlightRound: roundIndex
    };
    await this.state.storage.put(RUN_STORAGE_KEY, claimed);

    let result;
    const usageScope = createKuroMarketTursoUsageScope("SCHEDULED market BOT round " + (roundIndex + 1));
    const usageEnv = createKuroMarketTursoUsageEnv(this.env, usageScope);
    try {
      result = await handleKuroMarketScheduledBots(usageEnv, {
        scheduledTime: Number(run.scheduledAt) + roundIndex * ROUND_INTERVAL_MS,
        batchScheduledTime: Number(run.scheduledAt),
        roundIndex
      });
    } catch (error) {
      result = {
        skipped: true,
        reason: "runner_error",
        error: String(error?.message || error).slice(0, 180)
      };
      console.error("[KURO MARKET BOT RUNNER] round failed", {
        roundIndex,
        error: result.error
      });
    } finally {
      await this.persistTursoUsage(usageScope);
    }

    // A BOT round may commit order/portfolio changes before returning an error.
    // Refresh the open market feed after every completed round attempt.
    await this.publishRealtimeEvent();

    const current = await this.state.storage.get(RUN_STORAGE_KEY);
    if (!current || current.minuteKey !== run.minuteKey) return;

    if (roundIndex === 0) {
      if (result?.skipped) {
        console.info("[KURO MARKET BOT RUNNER] minute stopped before first round", {
          reason: result.reason || "skipped"
        });
        await this.state.storage.delete(RUN_STORAGE_KEY);
        return;
      }
      current.totalRounds = boundedRoundCount(result?.microRoundsTarget);
    } else if (result?.skipped && [
      "market_bots_disabled",
      "market_halted",
      "outside_trading_window",
      "market_database_unavailable",
      "market_bot_schema_not_ready",
      "market_bot_runtime_not_ready",
      "market_bot_portfolios_not_ready",
      "market_state_unavailable",
      "no_tradeable_companies",
      "market_bot_tick_failed",
      "micro_round_batch_mismatch",
      "micro_round_limit"
    ].includes(String(result.reason || ""))) {
      await this.state.storage.delete(RUN_STORAGE_KEY);
      return;
    }

    current.inFlightRound = null;
    await this.state.storage.put(RUN_STORAGE_KEY, current);

    const nextRoundIndex = roundIndex + 1;
    if (nextRoundIndex >= boundedRoundCount(current.totalRounds) ||
        Date.now() >= Number(run.scheduledAt) + 60000) {
      await this.state.storage.delete(RUN_STORAGE_KEY);
      return;
    }

    const targetTime = Number(run.scheduledAt) + nextRoundIndex * ROUND_INTERVAL_MS;
    await this.state.storage.setAlarm(Math.max(Date.now() + 1000, targetTime));
  }
}
