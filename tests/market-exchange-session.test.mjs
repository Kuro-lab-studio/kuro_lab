import test from "node:test";
import assert from "node:assert/strict";
import {
  getMarketExchangeSession,
  getScheduledMarketAuctionEvent,
  isTokyoExchangeBusinessDay
} from "../market-exchange-session.js";

function tokyoTime(value) {
  return new Date(value + "+09:00").getTime();
}

test("Tokyo exchange session exposes the correct pre-open, auction, continuous and close phases", () => {
  const cases = [
    ["2026-12-17T07:59:00", "closed", false, false, null],
    ["2026-12-17T08:00:00", "pre_open_am", true, false, null],
    ["2026-12-17T08:59:00", "pre_open_am", true, false, null],
    ["2026-12-17T09:00:00", "opening_auction_am", false, false, "morning_open"],
    ["2026-12-17T09:01:00", "continuous_am", true, true, null],
    ["2026-12-17T11:29:00", "continuous_am", true, true, null],
    ["2026-12-17T11:30:00", "lunch_break", false, false, null],
    ["2026-12-17T12:04:00", "lunch_break", false, false, null],
    ["2026-12-17T12:05:00", "pre_open_pm", true, false, null],
    ["2026-12-17T12:29:00", "pre_open_pm", true, false, null],
    ["2026-12-17T12:30:00", "opening_auction_pm", false, false, "afternoon_open"],
    ["2026-12-17T12:31:00", "continuous_pm", true, true, null],
    ["2026-12-17T15:24:00", "continuous_pm", true, true, null],
    ["2026-12-17T15:25:00", "pre_close", true, false, null],
    ["2026-12-17T15:29:00", "pre_close", true, false, null],
    ["2026-12-17T15:30:00", "closing_auction", false, false, "afternoon_close"],
    ["2026-12-17T15:31:00", "closed", false, false, null]
  ];
  for (const [time, phase, acceptsOrders, continuousTrading, auctionType] of cases) {
    const session = getMarketExchangeSession(tokyoTime(time));
    assert.equal(session.phase, phase, time);
    assert.equal(session.acceptsOrders, acceptsOrders, time);
    assert.equal(session.continuousTrading, continuousTrading, time);
    assert.equal(session.auctionType, auctionType, time);
    assert.equal(session.businessDate, "2026-12-17");
  }
});

test("Japanese exchange calendar closes weekends, national holidays and exchange-only year-end dates", () => {
  assert.equal(isTokyoExchangeBusinessDay(2020, 10, 12), true, "Sports Day moved to July 24 in 2020");
  assert.equal(isTokyoExchangeBusinessDay(2021, 10, 11), true, "Sports Day moved to July 23 in 2021");
  assert.equal(isTokyoExchangeBusinessDay(2026, 12, 17), true);
  assert.equal(isTokyoExchangeBusinessDay(2026, 12, 19), false);
  assert.equal(isTokyoExchangeBusinessDay(2026, 9, 21), false);
  assert.equal(isTokyoExchangeBusinessDay(2026, 9, 22), false, "citizens' holiday");
  assert.equal(isTokyoExchangeBusinessDay(2026, 9, 23), false);
  assert.equal(isTokyoExchangeBusinessDay(2026, 12, 31), false);
  assert.equal(isTokyoExchangeBusinessDay(2027, 1, 2), false);
  assert.equal(isTokyoExchangeBusinessDay(2027, 3, 22), false, "substitute holiday");
  assert.equal(getMarketExchangeSession(tokyoTime("2026-09-22T10:00:00")).phase, "closed");
});

test("scheduled auction event key is stable across the one-minute retry window", () => {
  const reset = getScheduledMarketAuctionEvent(tokyoTime("2026-12-17T08:00:00"));
  const resetRetry = getScheduledMarketAuctionEvent(tokyoTime("2026-12-17T08:01:00"));
  assert.equal(reset.auctionType, "daily_reset");
  assert.equal(reset.eventKey, "TSE:2026-12-17:daily_reset");
  assert.equal(resetRetry.eventKey, reset.eventKey);

  const opening = getScheduledMarketAuctionEvent(tokyoTime("2026-12-17T09:00:00"));
  const openingRetry = getScheduledMarketAuctionEvent(tokyoTime("2026-12-17T09:01:00"));
  assert.equal(opening.eventKey, "TSE:2026-12-17:morning_open");
  assert.equal(openingRetry.eventKey, opening.eventKey);
  assert.equal(openingRetry.delayMinutes, 1);
  assert.equal(getScheduledMarketAuctionEvent(tokyoTime("2026-12-17T09:02:00")), null);

  const closing = getScheduledMarketAuctionEvent(tokyoTime("2026-12-17T15:30:00"));
  const closingRetry = getScheduledMarketAuctionEvent(tokyoTime("2026-12-17T15:31:00"));
  assert.equal(closing.eventKey, "TSE:2026-12-17:afternoon_close");
  assert.equal(closingRetry.eventKey, closing.eventKey);
  assert.equal(getScheduledMarketAuctionEvent(tokyoTime("2026-12-17T15:32:00")), null);
});
