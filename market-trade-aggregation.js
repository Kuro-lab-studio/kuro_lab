import { getKuroMarketDb } from "./kuro-market-turso-db.js";

const USER_LEDGER = "market_user_trade_ledger";
const REQUESTS = "market_trade_requests";
const USER_PARTS = "market_user_trade_daily_parts";
const BOT_PARTS = "market_bot_trade_daily_stats";
const ARCHIVE = "market_trade_archive";
const STATE = "market_trade_archive_state";
const RETENTION_DAYS = 30;
const BATCH_SIZE = 50;
const schemaReady = new WeakMap();
// Turso database wrappers are created per request. Cache successful DDL setup by
// the private database URL as well, so a warm Worker isolate does not repeat the
// full CREATE TABLE/INDEX/TRIGGER batch for every trade request.
const schemaReadyByTursoUrl = new Map();
const encoder = new TextEncoder();

function resultRows(value) {
  if (Array.isArray(value?.results)) return value.results;
  return Array.isArray(value) ? value : [];
}

async function all(db, sql, args = []) {
  return resultRows(await db.prepare(sql).bind(...args).all());
}

export function marketTradeDateJst(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(date);
  const part = type => parts.find(item => item.type === type)?.value || "";
  return part("year") + "-" + part("month") + "-" + part("day");
}

async function digestId(prefix, ids) {
  const stable = [...ids].map(String).sort().join("\n");
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(prefix + "\n" + stable));
  const hex = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  return prefix + ":" + hex;
}

async function compressJson(value) {
  const raw = JSON.stringify(value);
  if (typeof CompressionStream !== "function") {
    return { compression: "identity", payload: encoder.encode(raw) };
  }
  const stream = new Blob([raw]).stream().pipeThrough(new CompressionStream("gzip"));
  return { compression: "gzip", payload: new Uint8Array(await new Response(stream).arrayBuffer()) };
}

export async function ensureMarketTradeAggregationSchema(db) {
  if (!db || typeof db.prepare !== "function") throw new Error("KURO MARKET database is unavailable");
  const tursoDatabaseUrl = db?.__kuroMarketDatabaseSource === "turso"
    ? String(db?.env?.TURSO_DATABASE_URL || "").trim()
    : "";
  const existing = schemaReady.get(db) ||
    (tursoDatabaseUrl ? schemaReadyByTursoUrl.get(tursoDatabaseUrl) : null);
  if (existing) {
    schemaReady.set(db, existing);
    return existing;
  }

  const setup = (async () => {
    const statements = [
      `CREATE TABLE IF NOT EXISTS ${REQUESTS} (
        user_id TEXT NOT NULL,
        request_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY(user_id,request_id)
      )`,
      `CREATE TABLE IF NOT EXISTS ${USER_LEDGER} (
        event_id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        trade_date TEXT NOT NULL,
        symbol TEXT NOT NULL,
        company_name TEXT NOT NULL DEFAULT '',
        side TEXT NOT NULL CHECK(side IN ('buy','sell')),
        quantity REAL NOT NULL,
        price REAL NOT NULL,
        notional REAL NOT NULL,
        fee REAL NOT NULL DEFAULT 0,
        trade_type TEXT NOT NULL DEFAULT 'secondary',
        traded_at TEXT NOT NULL,
        metadata_json TEXT NOT NULL DEFAULT '{}'
      )`,
      `CREATE INDEX IF NOT EXISTS idx_market_user_trade_ledger_user_time
        ON ${USER_LEDGER}(user_id,traded_at DESC,event_id)`,
      `CREATE INDEX IF NOT EXISTS idx_market_user_trade_ledger_archive
        ON ${USER_LEDGER}(traded_at,trade_date,symbol,event_id)`,
      `CREATE TABLE IF NOT EXISTS ${ARCHIVE} (
        archive_id TEXT PRIMARY KEY,
        source TEXT NOT NULL CHECK(source IN ('user','bot')),
        trade_date TEXT NOT NULL,
        symbol TEXT NOT NULL,
        row_count INTEGER NOT NULL,
        compression TEXT NOT NULL,
        payload BLOB NOT NULL,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_market_trade_archive_date
        ON ${ARCHIVE}(source,trade_date DESC,symbol)`,
      `CREATE TABLE IF NOT EXISTS ${USER_PARTS} (
        archive_id TEXT NOT NULL,
        trade_date TEXT NOT NULL,
        user_id TEXT NOT NULL,
        symbol TEXT NOT NULL,
        side TEXT NOT NULL,
        trade_type TEXT NOT NULL,
        trade_count INTEGER NOT NULL,
        quantity REAL NOT NULL,
        notional REAL NOT NULL,
        fees REAL NOT NULL,
        first_at TEXT NOT NULL,
        last_at TEXT NOT NULL,
        PRIMARY KEY(archive_id,user_id,symbol,side,trade_type)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_market_user_trade_daily_user_date
        ON ${USER_PARTS}(user_id,trade_date DESC,symbol)`,
      `CREATE TABLE IF NOT EXISTS ${BOT_PARTS} (
        archive_id TEXT PRIMARY KEY,
        trade_date TEXT NOT NULL,
        symbol TEXT NOT NULL,
        trade_count INTEGER NOT NULL,
        volume REAL NOT NULL,
        notional REAL NOT NULL,
        bot_to_bot_count INTEGER NOT NULL,
        bot_user_count INTEGER NOT NULL,
        inventory_seed_count INTEGER NOT NULL,
        fees REAL NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_market_bot_trade_daily_date
        ON ${BOT_PARTS}(trade_date DESC,symbol)`,
      `CREATE TABLE IF NOT EXISTS ${STATE} (
        id INTEGER PRIMARY KEY CHECK(id=1),
        user_backfill_cursor TEXT NOT NULL DEFAULT '',
        user_backfill_complete INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      )`,
      `INSERT OR IGNORE INTO ${STATE}(id,user_backfill_cursor,user_backfill_complete,updated_at)
        VALUES(1,'',0,CURRENT_TIMESTAMP)`,
      `CREATE TRIGGER IF NOT EXISTS market_capture_user_stock_trade_insert
        AFTER INSERT ON market_user_accounts
        WHEN json_valid(NEW.history_json)
          AND json_type(NEW.history_json,'$[0]')='object'
          AND json_extract(NEW.history_json,'$[0].eventId') IS NOT NULL
        BEGIN
          INSERT OR IGNORE INTO ${USER_LEDGER}(
            event_id,user_id,trade_date,symbol,company_name,side,quantity,price,notional,fee,
            trade_type,traded_at,metadata_json
          )
          SELECT
            CAST(json_extract(NEW.history_json,'$[0].eventId') AS TEXT),NEW.user_id,
            CAST(json_extract(NEW.history_json,'$[0].tradeDate') AS TEXT),
            UPPER(CAST(json_extract(NEW.history_json,'$[0].sym') AS TEXT)),
            COALESCE(CAST(json_extract(NEW.history_json,'$[0].n') AS TEXT),''),
            CAST(json_extract(NEW.history_json,'$[0].side') AS TEXT),
            CAST(json_extract(NEW.history_json,'$[0].q') AS REAL),
            CAST(json_extract(NEW.history_json,'$[0].p') AS REAL),
            CAST(json_extract(NEW.history_json,'$[0].q') AS REAL) *
              CAST(json_extract(NEW.history_json,'$[0].p') AS REAL),
            COALESCE(CAST(json_extract(NEW.history_json,'$[0].fee') AS REAL),0),
            COALESCE(CAST(json_extract(NEW.history_json,'$[0].tradeType') AS TEXT),'secondary'),
            CAST(json_extract(NEW.history_json,'$[0].at') AS TEXT),
            COALESCE(json_extract(NEW.history_json,'$[0]'),'{}')
          WHERE json_extract(NEW.history_json,'$[0].tradeDate') IS NOT NULL
            AND json_extract(NEW.history_json,'$[0].sym') IS NOT NULL
            AND json_extract(NEW.history_json,'$[0].side') IN ('buy','sell')
            AND CAST(json_extract(NEW.history_json,'$[0].q') AS REAL)>0
            AND CAST(json_extract(NEW.history_json,'$[0].p') AS REAL)>0;
        END`,
      `CREATE TRIGGER IF NOT EXISTS market_capture_user_stock_trade
        AFTER UPDATE OF history_json ON market_user_accounts
        WHEN json_valid(NEW.history_json)
          AND json_type(NEW.history_json,'$[0]')='object'
          AND json_extract(NEW.history_json,'$[0].eventId') IS NOT NULL
          AND COALESCE(json_extract(OLD.history_json,'$[0].eventId'),'') <>
              COALESCE(json_extract(NEW.history_json,'$[0].eventId'),'')
        BEGIN
          INSERT OR IGNORE INTO ${USER_LEDGER}(
            event_id,user_id,trade_date,symbol,company_name,side,quantity,price,notional,fee,
            trade_type,traded_at,metadata_json
          )
          SELECT
            CAST(json_extract(NEW.history_json,'$[0].eventId') AS TEXT),
            NEW.user_id,
            CAST(json_extract(NEW.history_json,'$[0].tradeDate') AS TEXT),
            UPPER(CAST(json_extract(NEW.history_json,'$[0].sym') AS TEXT)),
            COALESCE(CAST(json_extract(NEW.history_json,'$[0].n') AS TEXT),''),
            CAST(json_extract(NEW.history_json,'$[0].side') AS TEXT),
            CAST(json_extract(NEW.history_json,'$[0].q') AS REAL),
            CAST(json_extract(NEW.history_json,'$[0].p') AS REAL),
            CAST(json_extract(NEW.history_json,'$[0].q') AS REAL) *
              CAST(json_extract(NEW.history_json,'$[0].p') AS REAL),
            COALESCE(CAST(json_extract(NEW.history_json,'$[0].fee') AS REAL),0),
            COALESCE(CAST(json_extract(NEW.history_json,'$[0].tradeType') AS TEXT),'secondary'),
            CAST(json_extract(NEW.history_json,'$[0].at') AS TEXT),
            COALESCE(json_extract(NEW.history_json,'$[0]'),'{}')
          WHERE json_extract(NEW.history_json,'$[0].tradeDate') IS NOT NULL
            AND json_extract(NEW.history_json,'$[0].sym') IS NOT NULL
            AND json_extract(NEW.history_json,'$[0].side') IN ('buy','sell')
            AND CAST(json_extract(NEW.history_json,'$[0].q') AS REAL)>0
            AND CAST(json_extract(NEW.history_json,'$[0].p') AS REAL)>0;
        END`
    ];
    if (typeof db.batch === "function") {
      // Run DDL in a single database request instead of a dozen cold-start
      // subrequests for every fresh Worker isolate.
      await db.batch(statements.map(sql => db.prepare(sql)));
    } else {
      for (const sql of statements) await db.prepare(sql).run();
    }
  })();

  schemaReady.set(db, setup);
  if (tursoDatabaseUrl) schemaReadyByTursoUrl.set(tursoDatabaseUrl, setup);
  try {
    await setup;
    return true;
  } catch (error) {
    schemaReady.delete(db);
    if (tursoDatabaseUrl && schemaReadyByTursoUrl.get(tursoDatabaseUrl) === setup) {
      schemaReadyByTursoUrl.delete(tursoDatabaseUrl);
    }
    throw error;
  }
}

function parseLegacyTradeDate(entry) {
  const fromIso = String(entry?.at || "").trim();
  if (fromIso && marketTradeDateJst(fromIso)) {
    return { at: fromIso, date: marketTradeDateJst(fromIso) };
  }

  // Legacy account history stored ja-JP local display strings without an
  // explicit timezone. Preserve the date the user saw instead of guessing
  // whether the original runtime formatted it in UTC or JST.
  const legacyLabel = String(entry?.t || "").trim();
  const dateMatch = legacyLabel.match(/(\\d{4})[\\/-](\\d{1,2})[\\/-](\\d{1,2})/);
  if (dateMatch) {
    const date = dateMatch[1] + "-" + dateMatch[2].padStart(2, "0") + "-" + dateMatch[3].padStart(2, "0");
    const parsed = Date.parse(legacyLabel);
    const at = Number.isFinite(parsed)
      ? new Date(parsed).toISOString()
      : new Date(date + "T00:00:00+09:00").toISOString();
    return { at, date };
  }

  const parsed = Date.parse(legacyLabel);
  if (!Number.isFinite(parsed)) return null;
  const date = new Date(parsed);
  return { at: date.toISOString(), date: marketTradeDateJst(date) };
}

/**
 * One-time, cursor-based copy of the bounded legacy account history (up to 100
 * entries per user) into the full ledger. It never updates balances or holdings.
 */
async function backfillLegacyUserHistory(db, maxUsers = 5) {
  const state = await db.prepare(
    `SELECT user_backfill_cursor,user_backfill_complete FROM ${STATE} WHERE id=1`
  ).first();
  if (Number(state?.user_backfill_complete) === 1) return { users: 0, trades: 0, complete: true };

  const cursor = String(state?.user_backfill_cursor || "");
  const accounts = await all(db,
    "SELECT user_id,history_json FROM market_user_accounts WHERE user_id>? ORDER BY user_id LIMIT ?",
    [cursor, Math.max(1, Math.min(20, Math.floor(Number(maxUsers) || 5)))]
  );
  if (!accounts.length) {
    await db.prepare(`UPDATE ${STATE} SET user_backfill_complete=1,updated_at=CURRENT_TIMESTAMP WHERE id=1`).run();
    return { users: 0, trades: 0, complete: true };
  }

  let inserted = 0;
  let lastUserId = cursor;
  for (const account of accounts) {
    const userId = String(account.user_id || "");
    lastUserId = userId;
    let history = [];
    try { history = JSON.parse(String(account.history_json || "[]")); } catch (_) {}
    const statements = [];
    for (let index = 0; index < (Array.isArray(history) ? history.length : 0); index++) {
      const item = history[index];
      if (!item || typeof item !== "object" || !/^[A-Z0-9]{2,8}$/i.test(String(item.sym || "")) ||
          !["buy", "sell"].includes(String(item.side || ""))) continue;
      const quantity = Number(item.q), price = Number(item.p);
      if (!(quantity > 0 && price > 0 && Number.isFinite(quantity) && Number.isFinite(price))) continue;
      const dateParts = parseLegacyTradeDate(item);
      if (!dateParts?.date) continue;
      const id = String(item.eventId || await digestId("legacy-user", [
        userId, String(index), JSON.stringify(item)
      ]));
      const metadata = JSON.stringify(item);
      statements.push(db.prepare(
        `INSERT OR IGNORE INTO ${USER_LEDGER}(
          event_id,user_id,trade_date,symbol,company_name,side,quantity,price,notional,fee,
          trade_type,traded_at,metadata_json
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`
      ).bind(
        id,userId,String(item.tradeDate || dateParts.date),String(item.sym).toUpperCase(),
        String(item.n || ""),String(item.side),quantity,price,quantity*price,
        Math.max(0,Number(item.fee)||0),String(item.tradeType||"secondary"),
        dateParts.at,metadata
      ));
      inserted++;
    }
    statements.push(db.prepare(
      `UPDATE ${STATE} SET user_backfill_cursor=?,updated_at=CURRENT_TIMESTAMP WHERE id=1`
    ).bind(userId));
    for (let offset = 0; offset < statements.length; offset += BATCH_SIZE) {
      await db.batch(statements.slice(offset, offset + BATCH_SIZE));
    }
  }
  const hasMore = accounts.length === Math.max(1, Math.min(20, Math.floor(Number(maxUsers) || 5)));
  if (!hasMore) {
    await db.prepare(`UPDATE ${STATE} SET user_backfill_complete=1,updated_at=CURRENT_TIMESTAMP WHERE id=1`).run();
  }
  return { users: accounts.length, trades: inserted, complete: !hasMore };
}

async function archiveUserTrades(db, cutoff) {
  const rows = await all(db,
    `SELECT event_id,user_id,trade_date,symbol,company_name,side,quantity,price,notional,fee,
      trade_type,traded_at,metadata_json
     FROM ${USER_LEDGER} WHERE traded_at<? ORDER BY traded_at ASC,event_id ASC LIMIT ?`,
    [cutoff, BATCH_SIZE]
  );
  if (!rows.length) return 0;

  const groups = new Map();
  for (const row of rows) {
    const key = String(row.trade_date) + "|" + String(row.symbol);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }

  const statements = [];
  const dailyParts = [];
  const archivedIds = [];
  let archived = 0;
  for (const [key, group] of groups) {
    const [tradeDate, symbol] = key.split("|");
    const ids = group.map(row => String(row.event_id));
    const archiveId = await digestId("user", ids);
    const packed = await compressJson(group);
    statements.push(db.prepare(
      `INSERT OR IGNORE INTO ${ARCHIVE}(
        archive_id,source,trade_date,symbol,row_count,compression,payload,created_at
      ) VALUES(?,?,?,?,?,?,?,?)`
    ).bind(archiveId,"user",tradeDate,symbol,group.length,packed.compression,packed.payload,new Date().toISOString()));
    archivedIds.push(...ids);

    const aggregate = new Map();
    for (const row of group) {
      const aggregateKey = [row.user_id,row.side,row.trade_type].join("|");
      const current = aggregate.get(aggregateKey) || {
        userId:String(row.user_id),side:String(row.side),tradeType:String(row.trade_type),
        count:0,quantity:0,notional:0,fees:0,firstAt:String(row.traded_at),lastAt:String(row.traded_at)
      };
      current.count++;
      current.quantity += Number(row.quantity)||0;
      current.notional += Number(row.notional)||0;
      current.fees += Number(row.fee)||0;
      if (String(row.traded_at) < current.firstAt) current.firstAt=String(row.traded_at);
      if (String(row.traded_at) > current.lastAt) current.lastAt=String(row.traded_at);
      aggregate.set(aggregateKey,current);
    }
    for (const item of aggregate.values()) {
      dailyParts.push([
        archiveId,tradeDate,item.userId,symbol,item.side,item.tradeType,item.count,
        item.quantity,item.notional,item.fees,item.firstAt,item.lastAt
      ]);
    }
    archived += group.length;
  }

  if (dailyParts.length) {
    const marks = dailyParts.map(() => "(?,?,?,?,?,?,?,?,?,?,?,?)").join(",");
    statements.push(db.prepare(
      `INSERT OR IGNORE INTO ${USER_PARTS}(
        archive_id,trade_date,user_id,symbol,side,trade_type,trade_count,quantity,
        notional,fees,first_at,last_at
      ) VALUES ${marks}`
    ).bind(...dailyParts.flat()));
  }
  if (archivedIds.length) {
    statements.push(db.prepare(
      `DELETE FROM ${USER_LEDGER} WHERE event_id IN (${archivedIds.map(()=>"?").join(",")})`
    ).bind(...archivedIds));
  }
  await db.batch(statements);
  return archived;
}

async function archiveBotTrades(db, cutoff) {
  let rows;
  try {
    rows = await all(db,
      `SELECT id,bot_id,symbol,side,quantity,price,notional,fee,created_at,match_id,
        counterparty_bot_id,trade_type
       FROM market_bot_trades
       WHERE created_at<?
       ORDER BY created_at ASC,
         CASE WHEN match_id<>'' THEN match_id ELSE id END ASC,id ASC
       LIMIT ?`,
      [cutoff,BATCH_SIZE]
    );
  } catch (error) {
    if (/no such table.*market_bot_trades/i.test(String(error?.message || error))) return 0;
    throw error;
  }
  if (!rows.length) return 0;

  // Keep both legs of a BOT-to-BOT match in the same archive batch, even when
  // the batch boundary falls between the mirrored rows.
  const last = rows[rows.length - 1];
  if (String(last?.trade_type || "") === "bot_to_bot" && String(last?.match_id || "")) {
    const pair = await all(db,
      `SELECT id,bot_id,symbol,side,quantity,price,notional,fee,created_at,match_id,
        counterparty_bot_id,trade_type
       FROM market_bot_trades WHERE match_id=? AND trade_type='bot_to_bot'`,
      [String(last.match_id)]
    );
    const seen = new Set(rows.map(row => String(row.id)));
    for (const row of pair) if (!seen.has(String(row.id))) rows.push(row);
  }

  const groups = new Map();
  for (const row of rows) {
    const date = marketTradeDateJst(row.created_at);
    if (!date) continue;
    const symbol = String(row.symbol || "").toUpperCase();
    const key = date + "|" + symbol;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const statements = [];
  const dailyParts = [];
  const archivedIds = [];
  let archived = 0;
  for (const [key, group] of groups) {
    const [tradeDate,symbol] = key.split("|");
    const ids = group.map(row => String(row.id));
    const archiveId = await digestId("bot", ids);
    const packed = await compressJson(group);
    const matchIds = new Set(group
      .filter(row => row.trade_type==="bot_to_bot" && row.match_id)
      .map(row => String(row.match_id)));
    const botUserCount = group.filter(row => row.trade_type==="bot_user").length;
    const seedCount = group.filter(row => row.trade_type==="inventory_seed").length;
    const volume = group.reduce((sum,row) => sum +
      (row.trade_type==="bot_user" ? Number(row.quantity)||0 :
       row.trade_type==="bot_to_bot" ? (Number(row.quantity)||0)*0.5 : 0),0);
    const notional = group.reduce((sum,row) => sum +
      (row.trade_type==="bot_user" ? Number(row.notional)||0 :
       row.trade_type==="bot_to_bot" ? (Number(row.notional)||0)*0.5 : 0),0);
    const fees = group.reduce((sum,row) => sum + (Number(row.fee)||0),0);
    statements.push(db.prepare(
      `INSERT OR IGNORE INTO ${ARCHIVE}(
        archive_id,source,trade_date,symbol,row_count,compression,payload,created_at
      ) VALUES(?,?,?,?,?,?,?,?)`
    ).bind(archiveId,"bot",tradeDate,symbol,group.length,packed.compression,packed.payload,new Date().toISOString()));
    dailyParts.push([
      archiveId,tradeDate,symbol,matchIds.size+botUserCount,volume,notional,
      matchIds.size,botUserCount,seedCount,fees
    ]);
    archivedIds.push(...ids);
    archived += group.length;
  }
  if (dailyParts.length) {
    const marks=dailyParts.map(() => "(?,?,?,?,?,?,?,?,?,?)").join(",");
    statements.push(db.prepare(
      `INSERT OR IGNORE INTO ${BOT_PARTS}(
        archive_id,trade_date,symbol,trade_count,volume,notional,bot_to_bot_count,
        bot_user_count,inventory_seed_count,fees
      ) VALUES ${marks}`
    ).bind(...dailyParts.flat()));
  }
  if (archivedIds.length) {
    statements.push(db.prepare(
      `DELETE FROM market_bot_trades WHERE id IN (${archivedIds.map(()=>"?").join(",")})`
    ).bind(...archivedIds));
  }
  if (statements.length) await db.batch(statements);
  return archived;
}

/**
 * Return recent individual stock executions from the append-only ledger.
 * Account JSON keeps only a small recent cache; this query is the full 30-day
 * source for the personal history screen.
 */
export async function readKuroMarketRecentTradeHistory(db, userId, limit = 2000) {
  await ensureMarketTradeAggregationSchema(db);
  const safeLimit = Math.max(1,Math.min(5000,Math.floor(Number(limit)||2000)));
  const cutoff = new Date(Date.now() - RETENTION_DAYS*24*60*60*1000).toISOString();
  const rows = await all(db,
    `SELECT event_id,user_id,trade_date,symbol,company_name,side,quantity,price,notional,fee,
      trade_type,traded_at,metadata_json
     FROM ${USER_LEDGER}
     WHERE user_id=? AND traded_at>=?
     ORDER BY traded_at DESC,event_id DESC
     LIMIT ?`,
    [String(userId),cutoff,safeLimit]
  );
  return rows.map(row => {
    let metadata = {};
    try { metadata = JSON.parse(String(row.metadata_json || "{}")); } catch (_) {}
    return {
      ...metadata,
      eventId:String(row.event_id),
      at:String(row.traded_at),
      tradeDate:String(row.trade_date),
      t:new Date(row.traded_at).toLocaleString("ja-JP",{timeZone:"Asia/Tokyo"}),
      sym:String(row.symbol),
      n:String(row.company_name || ""),
      side:String(row.side),
      q:Number(row.quantity)||0,
      p:Number(row.price)||0,
      fee:Number(row.fee)||0,
      tradeType:String(row.trade_type || "secondary")
    };
  });
}

/**
 * Return archived, per-user stock activity grouped by Japan date and symbol.
 * The UI reads this only when the user opens their history page.
 */
export async function readKuroMarketArchivedTradeSummary(db, userId, limit = 365) {
  await ensureMarketTradeAggregationSchema(db);
  const safeLimit = Math.max(1,Math.min(730,Math.floor(Number(limit)||365)));
  return all(db,
    `SELECT trade_date AS tradeDate,symbol,
      SUM(trade_count) AS tradeCount,
      SUM(CASE WHEN side='buy' THEN quantity ELSE 0 END) AS buyQuantity,
      SUM(CASE WHEN side='sell' THEN quantity ELSE 0 END) AS sellQuantity,
      SUM(CASE WHEN side='buy' THEN trade_count ELSE 0 END) AS buyCount,
      SUM(CASE WHEN side='sell' THEN trade_count ELSE 0 END) AS sellCount,
      SUM(notional) AS notional,SUM(fees) AS fees
     FROM ${USER_PARTS}
     WHERE user_id=?
     GROUP BY trade_date,symbol
     ORDER BY trade_date DESC,symbol ASC
     LIMIT ?`,
    [String(userId),safeLimit]
  );
}

export async function runKuroMarketTradeArchiveMaintenance(env, options = {}) {
  const db = await getKuroMarketDb(env);
  if (!db) return { skipped:true,reason:"market_database_unavailable" };
  await ensureMarketTradeAggregationSchema(db);
  const nowMs = Number(options?.now) > 0 ? Number(options.now) : Date.now();
  const cutoff = new Date(nowMs - RETENTION_DAYS*24*60*60*1000).toISOString();
  const backfill = await backfillLegacyUserHistory(db,options?.backfillUsers || 5);
  const userArchived = await archiveUserTrades(db,cutoff);
  const botArchived = await archiveBotTrades(db,cutoff);
  return {
    ok:true,retentionDays:RETENTION_DAYS,cutoff,
    legacyBackfill:backfill,userArchived,botArchived,
    databaseSource:db?.__kuroMarketDatabaseSource==="turso"?"turso":"d1"
  };
}
