/**
 * KURO MARKET Tokyo equity session clock.
 * Session boundaries mirror the current JPX domestic-stock schedule:
 * order acceptance 08:00-11:30 and 12:05-15:30;
 * regular trading 09:00-11:30 and 12:30-15:30;
 * opening auctions at 09:00/12:30 and afternoon closing auction at 15:30.
 *
 * Japanese public holidays are calculated from the National Holidays Act
 * formulas (including substitute and citizens' holidays). Exchange-only
 * closures on Jan 2-3 and Dec 31 are applied separately.
 */
const TOKYO_TIME_ZONE = "Asia/Tokyo";
const TOKYO_DATE_FORMATTER = new Intl.DateTimeFormat("en-US", {
  timeZone: TOKYO_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23"
});

function partsAt(timestampMs) {
  const parts = Object.fromEntries(
    TOKYO_DATE_FORMATTER.formatToParts(new Date(Number(timestampMs)))
      .filter(part => part.type !== "literal")
      .map(part => [part.type, Number(part.value)])
  );
  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    hour: parts.hour,
    minute: parts.minute
  };
}

function dateKey(year, month, day) {
  return String(year).padStart(4, "0") + "-" +
    String(month).padStart(2, "0") + "-" +
    String(day).padStart(2, "0");
}

function shiftDate(key, delta) {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + delta)).toISOString().slice(0, 10);
}

function weekdayOf(key) {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

function nthWeekday(year, month, weekday, occurrence) {
  const firstWeekday = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const firstDay = 1 + ((weekday - firstWeekday + 7) % 7);
  return dateKey(year, month, firstDay + (occurrence - 1) * 7);
}

function equinoxDay(year, spring) {
  // Approximation formula used for the Japanese calendar from 1980 through 2099.
  const offset = year - 1980;
  const base = spring ? 20.8431 : 23.2488;
  return Math.floor(base + 0.242194 * offset - Math.floor(offset / 4));
}

function nationalHolidaysForYear(year) {
  const base = new Set([
    dateKey(year, 1, 1),
    nthWeekday(year, 1, 1, 2), // Coming of Age Day
    dateKey(year, 2, 11),
    dateKey(year, 4, 29),
    dateKey(year, 5, 3),
    dateKey(year, 5, 4),
    dateKey(year, 5, 5),
    nthWeekday(year, 7, 1, 3), // Marine Day
    dateKey(year, 8, 11),
    nthWeekday(year, 9, 1, 3), // Respect for the Aged Day
    nthWeekday(year, 10, 1, 2), // Sports Day
    dateKey(year, 11, 3),
    dateKey(year, 11, 23)
  ]);
  if (year >= 2020) base.add(dateKey(year, 2, 23)); // Emperor's Birthday
  if (year >= 1980 && year <= 2099) {
    base.add(dateKey(year, 3, equinoxDay(year, true)));
    base.add(dateKey(year, 9, equinoxDay(year, false)));
  }

  // Special one-off Olympic holiday moves in 2020 and 2021.
  if (year === 2020) {
    base.delete(dateKey(year, 7, 20));
    base.delete(dateKey(year, 10, 12));
    base.add(dateKey(year, 7, 23));
    base.add(dateKey(year, 7, 24));
    base.add(dateKey(year, 8, 10));
    base.delete(dateKey(year, 8, 11));
  } else if (year === 2021) {
    base.delete(dateKey(year, 7, 19));
    base.delete(dateKey(year, 10, 11));
    base.add(dateKey(year, 7, 22));
    base.add(dateKey(year, 7, 23));
    base.delete(dateKey(year, 8, 11));
    base.add(dateKey(year, 8, 8));
  }

  const observed = new Set();
  for (const holiday of base) {
    if (weekdayOf(holiday) !== 0) continue;
    let substitute = shiftDate(holiday, 1);
    while (base.has(substitute) || observed.has(substitute)) {
      substitute = shiftDate(substitute, 1);
    }
    observed.add(substitute);
  }

  const all = new Set([...base, ...observed]);
  const start = dateKey(year, 1, 1);
  const end = dateKey(year, 12, 31);
  for (let cursor = start; cursor <= end; cursor = shiftDate(cursor, 1)) {
    const weekday = weekdayOf(cursor);
    if (weekday === 0 || weekday === 6 || all.has(cursor)) continue;
    if (all.has(shiftDate(cursor, -1)) && all.has(shiftDate(cursor, 1))) {
      all.add(cursor); // Citizen's holiday between two national holidays.
    }
  }
  return all;
}

export function isTokyoExchangeBusinessDay(year, month, day) {
  const key = dateKey(year, month, day);
  const weekday = weekdayOf(key);
  if (weekday === 0 || weekday === 6) return false;
  if ((month === 1 && day <= 3) || (month === 12 && day === 31)) return false;
  return !nationalHolidaysForYear(year).has(key);
}

export function getMarketExchangeSession(timestampMs = Date.now()) {
  const timestamp = Number(timestampMs);
  if (!Number.isFinite(timestamp)) throw new TypeError("A finite timestamp is required");
  const date = partsAt(timestamp);
  const businessDate = dateKey(date.year, date.month, date.day);
  const minuteOfDay = date.hour * 60 + date.minute;
  const isBusinessDay = isTokyoExchangeBusinessDay(date.year, date.month, date.day);

  let phase = "closed";
  let label = isBusinessDay ? "取引時間外" : "休場日";
  let acceptsOrders = false;
  let continuousTrading = false;
  let auctionType = null;

  if (isBusinessDay) {
    if (minuteOfDay >= 480 && minuteOfDay < 540) {
      phase = "pre_open_am";
      label = "前場・注文受付";
      acceptsOrders = true;
    } else if (minuteOfDay === 540) {
      phase = "opening_auction_am";
      label = "前場・寄り付き板寄せ";
      auctionType = "morning_open";
    } else if (minuteOfDay > 540 && minuteOfDay < 690) {
      phase = "continuous_am";
      label = "前場・ザラバ";
      acceptsOrders = true;
      continuousTrading = true;
    } else if (minuteOfDay >= 690 && minuteOfDay < 725) {
      phase = "lunch_break";
      label = "昼休み";
    } else if (minuteOfDay >= 725 && minuteOfDay < 750) {
      phase = "pre_open_pm";
      label = "後場・注文受付";
      acceptsOrders = true;
    } else if (minuteOfDay === 750) {
      phase = "opening_auction_pm";
      label = "後場・寄り付き板寄せ";
      auctionType = "afternoon_open";
    } else if (minuteOfDay > 750 && minuteOfDay < 925) {
      phase = "continuous_pm";
      label = "後場・ザラバ";
      acceptsOrders = true;
      continuousTrading = true;
    } else if (minuteOfDay >= 925 && minuteOfDay < 930) {
      phase = "pre_close";
      label = "大引け前・注文受付";
      acceptsOrders = true;
    } else if (minuteOfDay === 930) {
      phase = "closing_auction";
      label = "大引け・板寄せ";
      auctionType = "afternoon_close";
    }
  }

  return {
    timezone: TOKYO_TIME_ZONE,
    businessDate,
    minuteOfDay,
    isBusinessDay,
    phase,
    label,
    acceptsOrders,
    continuousTrading,
    auctionType
  };
}

export function getScheduledMarketAuctionEvent(timestampMs = Date.now()) {
  const session = getMarketExchangeSession(timestampMs);
  if (!session.isBusinessDay) return null;
  const targets = [
    { minute: 480, auctionType: "daily_reset" },
    { minute: 540, auctionType: "morning_open" },
    { minute: 750, auctionType: "afternoon_open" },
    { minute: 930, auctionType: "afternoon_close" }
  ];
  const target = targets.find(item =>
    session.minuteOfDay >= item.minute && session.minuteOfDay <= item.minute + 1
  );
  if (!target) return null;
  return {
    businessDate: session.businessDate,
    auctionType: target.auctionType,
    scheduledMinute: target.minute,
    delayMinutes: session.minuteOfDay - target.minute,
    eventKey: "TSE:" + session.businessDate + ":" + target.auctionType
  };
}
