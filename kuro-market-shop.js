import { getKuroMarketDb } from "./kuro-market-turso-db.js";
import { readOwnAccountSuspension } from "./kuro-account-authority.js";

const SUPABASE_URL = "https://cprvpphlfpmiegjiutjn.supabase.co";
const SUPABASE_KEY = "sb_publishable_BYPUfB0lrh26jV8_6ZQnpQ_wfAKOVyn";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CATEGORIES = new Set(["all","goods","digital","food","apparel","service","other"]);

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  }});
}
function text(value, max) { return String(value ?? "").trim().slice(0, max); }
function parse(value, fallback) { try { return JSON.parse(value); } catch (_) { return fallback; } }

async function authenticate(request) {
  const token = (request.headers.get("Authorization") || "").match(/^Bearer\s+(.+)$/i)?.[1]?.trim() || "";
  if (!token || token.length > 8192 || token.split(".").length !== 3) {
    throw Object.assign(new Error("出品・購入にはKURO共通アカウントへのログインが必要です。"), { status: 401 });
  }
  let response;
  try {
    response = await fetch(SUPABASE_URL + "/auth/v1/user", {
      headers: { apikey: SUPABASE_KEY, Authorization: "Bearer " + token, Accept: "application/json" },
      signal: AbortSignal.timeout(8000)
    });
  } catch (_) { throw Object.assign(new Error("認証サービスに接続できません。"), { status: 503 }); }
  if (!response.ok) throw Object.assign(new Error("ログイン状態を確認できません。再ログインしてください。"), { status: 401 });
  const user = await response.json();
  if (!user || !UUID_RE.test(String(user.id || "")) || user.is_anonymous === true) {
    throw Object.assign(new Error("KURO共通アカウントでログインしてください。"), { status: 401 });
  }
  const suspended = await readOwnAccountSuspension(token, user.id);
  if (suspended) throw Object.assign(new Error("このアカウントは一時停止中のため、ショップを利用できません。"), { status: 403 });
  return { user, token };
}
async function ensureSchema(db) {
  await db.prepare(`CREATE TABLE IF NOT EXISTS market_shop_products (
    id TEXT PRIMARY KEY, seller_user_id TEXT NOT NULL, seller_name TEXT NOT NULL,
    name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', category TEXT NOT NULL DEFAULT 'other',
    price REAL NOT NULL CHECK(price > 0), stock INTEGER NOT NULL CHECK(stock >= 0),
    image_url TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'active',
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  )`).run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_market_shop_products_public ON market_shop_products(status,created_at DESC)").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_market_shop_products_seller ON market_shop_products(seller_user_id,status,updated_at DESC)").run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS market_shop_sales (
    id TEXT PRIMARY KEY, product_id TEXT NOT NULL, buyer_user_id TEXT NOT NULL,
    seller_user_id TEXT NOT NULL, quantity INTEGER NOT NULL, unit_price REAL NOT NULL,
    total REAL NOT NULL, created_at TEXT NOT NULL
  )`).run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_market_shop_sales_buyer ON market_shop_sales(buyer_user_id,created_at DESC)").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_market_shop_sales_seller ON market_shop_sales(seller_user_id,created_at DESC)").run();
  await db.prepare("CREATE TABLE IF NOT EXISTS market_shop_tx_guard (ok INTEGER NOT NULL CHECK(ok=1))").run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS market_shop_company_sales (
    id TEXT PRIMARY KEY, company_symbol TEXT NOT NULL, company_name TEXT NOT NULL,
    product_id TEXT NOT NULL, product_name TEXT NOT NULL, buyer_user_id TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK(quantity > 0), unit_price REAL NOT NULL,
    total REAL NOT NULL, created_at TEXT NOT NULL
  )`).run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_market_shop_company_sales_buyer ON market_shop_company_sales(buyer_user_id,created_at DESC)").run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS market_shop_company_supply (
    company_symbol TEXT NOT NULL, product_id TEXT NOT NULL, cycle_start TEXT NOT NULL,
    sold_quantity INTEGER NOT NULL DEFAULT 0 CHECK(sold_quantity >= 0),
    PRIMARY KEY(company_symbol,product_id,cycle_start)
  )`).run();
}
function accountModel(row) {
  return {
    cash: Number(row?.cash) || 0,
    hold: parse(row?.holdings_json, {}),
    wal: parse(row?.wallets_json, {}),
    ord: parse(row?.orders_json, []),
    hist: parse(row?.history_json, []),
    fxh: parse(row?.fx_history_json, []),
    version: Number(row?.version) || 1
  };
}
async function accountGet(db,userId) {
  if (db?.marketAccounts?.get) return db.marketAccounts.get(userId);
  return db.prepare("SELECT * FROM market_user_accounts WHERE user_id=? LIMIT 1").bind(userId).first();
}
async function accountInsert(db,row) {
  if (db?.marketAccounts?.prepareInsert) return db.marketAccounts.prepareInsert(row);
  return db.prepare("INSERT OR IGNORE INTO market_user_accounts(user_id,cash,holdings_json,wallets_json,orders_json,history_json,fx_history_json,version,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)").bind(row.user_id,row.cash,row.holdings_json,row.wallets_json,row.orders_json,row.history_json,row.fx_history_json,row.version,row.created_at,row.updated_at);
}
async function accountUpdate(db,row,version) {
  if (db?.marketAccounts?.prepareUpdate) return db.marketAccounts.prepareUpdate(row,version);
  return db.prepare("UPDATE market_user_accounts SET cash=?,history_json=?,version=version+1,updated_at=? WHERE user_id=? AND version=?").bind(row.cash,row.history_json,row.updated_at,row.user_id,version);
}
async function ensureAccount(db, userId) {
  let row = await accountGet(db,userId);
  if (!row) {
    const now = new Date().toISOString();
    await db.batch([await accountInsert(db,{
      user_id:userId,cash:10000,holdings_json:"{}",wallets_json:"{}",orders_json:"[]",
      history_json:"[]",fx_history_json:"[]",version:1,created_at:now,updated_at:now
    })]);
    row = await accountGet(db,userId);
  }
  if (!row) throw Object.assign(new Error("購入者のKCO口座を準備できませんでした。"), { status: 503 });
  return row;
}
function sellerName(user) {
  const meta = user?.user_metadata || {};
  return text(meta.username || meta.user_name || meta.display_name || user?.email?.split("@")[0] || "KUROユーザー", 40);
}
async function listProducts(db) {
  const result = await db.prepare(
    "SELECT id,seller_user_id,seller_name,name,description,category,price,stock,image_url,created_at,updated_at FROM market_shop_products WHERE status='active' ORDER BY created_at DESC LIMIT 200"
  ).all();
  return { products: result.results || [] };
}

const SHOP_CYCLE_MS = 15 * 60 * 1000;
function companyOfferSupply(offer, nowMs, shopSold = 0) {
  const approvedUnlimited = offer?.supplyReview?.approved === true;
  const reviewPending = offer?.aiMetricsReview?.status === "pending" ||
    offer?.aiMetricsReview?.source === "queue";
  const cycleMs = Math.floor(nowMs / SHOP_CYCLE_MS) * SHOP_CYCLE_MS;
  const capacityPerHour = Math.max(0, Math.floor(Number(
    offer?.capacityPerHour ?? (offer?.capacity !== undefined ? Number(offer.capacity) * 4 : 4000)
  ) || 0));
  const remainder = Math.min(0.999999, Math.max(0, Number(offer?.supplyRemainder) || 0));
  const cycleCapacity = approvedUnlimited
    ? Number.MAX_SAFE_INTEGER
    : Math.floor(capacityPerHour / 4 + remainder);
  const lastProcessed = Date.parse(String(offer?.lastProcessedAt || ""));
  const npcSales = Number.isFinite(lastProcessed) && lastProcessed >= cycleMs
    ? Math.max(0, Math.floor(Number(offer?.lastSales) || 0)) : 0;
  const usedByShop = Math.max(0, Math.floor(Number(shopSold) || 0));
  const remaining = Math.max(0, cycleCapacity - npcSales - usedByShop);
  return {
    cycleMs, cycleCapacity, npcSales, usedByShop, remaining,
    reviewPending, approvedUnlimited
  };
}

export function applyCompanyShopSale(state, symbol, offerId, quantity, timestamp = new Date().toISOString()) {
  const company = (Array.isArray(state?.cos) ? state.cos : [])
    .find(item => String(item?.s || "").toUpperCase() === String(symbol || "").toUpperCase());
  const corp = state?.corp?.[symbol];
  const offer = (Array.isArray(corp?.business?.offers) ? corp.business.offers : [])
    .find(item => String(item?.id || "") === String(offerId || ""));
  const count = Math.floor(Number(quantity));
  if (!company || !corp || !offer) {
    throw Object.assign(new Error("企業商品が見つかりません。"), { status: 404 });
  }
  if (offer.active === false) {
    throw Object.assign(new Error("この商品は現在販売停止中です。"), { status: 409 });
  }
  if (offer.aiMetricsReview?.status === "pending" || offer.aiMetricsReview?.source === "queue") {
    throw Object.assign(new Error("この商品はAI審査中です。審査完了後に購入できます。"), { status: 409 });
  }
  const unitPrice = Number(offer.price);
  if (!Number.isSafeInteger(count) || count < 1 || count > 10000 ||
      !Number.isFinite(unitPrice) || unitPrice <= 0 || unitPrice > 1e9) {
    throw Object.assign(new Error("購入数量または商品価格が正しくありません。"), { status: 400 });
  }
  const total = Math.round(unitPrice * count * 1e8) / 1e8;
  if (!Number.isFinite(total) || total <= 0 || total > 1e12) {
    throw Object.assign(new Error("購入金額が正しくありません。"), { status: 400 });
  }
  corp.cash = Math.round(((Number(corp.cash) || 0) + total) * 1e8) / 1e8;
  offer.lifetimeSales = Math.max(0, Math.floor(Number(offer.lifetimeSales) || 0)) + count;
  const business = corp.business && typeof corp.business === "object"
    ? corp.business : (corp.business = { offers: [] });
  business.totalRevenue = Math.round(((Number(business.totalRevenue) || 0) + total) * 1e8) / 1e8;
  business.shopSales = Math.max(0, Math.floor(Number(business.shopSales) || 0)) + count;
  business.shopRevenue = Math.round(((Number(business.shopRevenue) || 0) + total) * 1e8) / 1e8;
  const log = Array.isArray(corp.log) ? corp.log : (corp.log = []);
  log.unshift({
    t: timestamp,
    a: "ショップ販売：" + String(offer.name || "企業商品") + " × " +
      count.toLocaleString("ja-JP") + " ／ 売上 " + total.toLocaleString("ja-JP") + " KCO"
  });
  corp.log = log.slice(0, 200);
  return {
    symbol: String(company.s), companyName: String(company.n || company.s),
    productId: String(offer.id), productName: String(offer.name || "企業商品"),
    unitPrice, quantity: count, total
  };
}
export async function handleKuroMarketShopRequest(request, env) {
  if (!["GET","POST"].includes(request.method)) return json({ error:"method_not_allowed" },405);
  try {
    const db = await getKuroMarketDb(env);
    if (!db) throw Object.assign(new Error("ショップデータベースに接続できません。"),{status:503});
    await ensureSchema(db);
    if (request.method === "GET") {
      let auth = null;
      if (request.headers.get("Authorization")) auth = await authenticate(request);
      const data = await listProducts(db);
      const shared = await db.prepare("SELECT state_json FROM market_shared_state WHERE id=1 LIMIT 1").first();
      const state = parse(shared?.state_json, {}), companies = Array.isArray(state.cos) ? state.cos : [];
      const nowMs = Date.now(), cycleStart = new Date(Math.floor(nowMs / SHOP_CYCLE_MS) * SHOP_CYCLE_MS).toISOString();
      const supplyRows = await db.prepare(
        "SELECT company_symbol,product_id,sold_quantity FROM market_shop_company_supply WHERE cycle_start=?"
      ).bind(cycleStart).all();
      const supplyUsed = new Map((supplyRows.results || []).map(row => [
        String(row.company_symbol) + "|" + String(row.product_id), Number(row.sold_quantity) || 0
      ]));
      const companyProducts = companies.flatMap(company => {
        const offers = state.corp?.[company.s]?.business?.offers;
        return (Array.isArray(offers) ? offers : []).filter(offer => offer && offer.active !== false).slice(0,100).map(offer => {
          const id = String(offer.id || company.s + "-" + (offer.name || ""));
          const availability = companyOfferSupply(offer, nowMs, supplyUsed.get(String(company.s) + "|" + id) || 0);
          return {
            id, companySymbol:String(company.s), companyName:String(company.n || company.s),
            name:text(offer.name || "企業商品",100),
            description:text(offer.description || offer.summary || "",500), details:text(offer.details || "",5000),
            price:Number(offer.price)||0, category:String(offer.segment || offer.model || "other"),
            model:String(offer.model || "goods"),
            images:(Array.isArray(offer.images)?offer.images:[]).filter(url=>/^https:\/\/res\.cloudinary\.com\/[A-Za-z0-9_-]+\/image\/upload\//.test(String(url||""))).slice(0,8),
            videos:(Array.isArray(offer.videos)?offer.videos:[]).filter(url=>/^https:\/\/res\.cloudinary\.com\/[A-Za-z0-9_-]+\/video\/upload\//.test(String(url||""))).slice(0,3),
            image_url:text(offer.imageUrl || offer.image_url || (Array.isArray(offer.images)?offer.images[0]:"") || "",2000),
            canPurchase:!availability.reviewPending && availability.remaining > 0,
            purchaseStatus:availability.reviewPending ? "AI審査中" :
              availability.remaining > 0 ? "販売中" : "今期の供給上限に達しています",
            availableQuantity:availability.approvedUnlimited ? null : availability.remaining
          };
        }).filter(item => item.price > 0);
      });
      const userSales = auth ? await db.prepare(
        "SELECT id,product_id,(SELECT name FROM market_shop_products WHERE id=market_shop_sales.product_id) AS product_name,buyer_user_id,seller_user_id,quantity,unit_price,total,created_at,'user' AS sale_type FROM market_shop_sales WHERE buyer_user_id=? OR seller_user_id=? ORDER BY created_at DESC LIMIT 100"
      ).bind(auth.user.id,auth.user.id).all() : { results: [] };
      const companySales = auth ? await db.prepare(
        "SELECT id,product_id,product_name,company_name,buyer_user_id,NULL AS seller_user_id,quantity,unit_price,total,created_at,'company' AS sale_type FROM market_shop_company_sales WHERE buyer_user_id=? ORDER BY created_at DESC LIMIT 100"
      ).bind(auth.user.id).all() : { results: [] };
      const sales = [...(userSales.results || []), ...(companySales.results || [])]
        .sort((a,b) => Date.parse(String(b.created_at || "")) - Date.parse(String(a.created_at || "")))
        .slice(0,100);
      return json({ok:true,...data,companyProducts,sales,userId:auth?.user?.id||null});
    }
    const auth = await authenticate(request);
    const body = await request.json().catch(()=>({}));
    const action = String(body.action||"");
    if (action === "create" || action === "update") {
      const name = text(body.name,80), description = text(body.description,2000);
      const category = CATEGORIES.has(String(body.category)) && body.category !== "all" ? body.category : "other";
      const price = Number(body.price), stock = Math.floor(Number(body.stock));
      const imageUrl = text(body.imageUrl,2000);
      if (!name || !(price > 0 && price <= 1000000000 && Number.isFinite(price)) ||
          !Number.isSafeInteger(stock) || stock < 0 || stock > 1000000) {
        throw Object.assign(new Error("商品名・価格・在庫数を確認してください。"),{status:400});
      }
      if (imageUrl && (!/^https:\/\//i.test(imageUrl) || imageUrl.length > 2000)) {
        throw Object.assign(new Error("商品画像はHTTPSの画像URLを指定してください。"),{status:400});
      }
      const id = action === "create" ? crypto.randomUUID() : text(body.id,80);
      const existing = action === "update" ? await db.prepare("SELECT seller_user_id FROM market_shop_products WHERE id=? LIMIT 1").bind(id).first() : null;
      if (action === "update" && !existing) throw Object.assign(new Error("商品が見つかりません。"),{status:404});
      if (existing && existing.seller_user_id !== auth.user.id) throw Object.assign(new Error("他の利用者の商品は編集できません。"),{status:403});
      const now = new Date().toISOString();
      const seller = sellerName(auth.user);
      if (action === "create") {
        const count = await db.prepare("SELECT COUNT(*) AS count FROM market_shop_products WHERE seller_user_id=? AND status='active'").bind(auth.user.id).first();
        if (Number(count?.count||0) >= 100) throw Object.assign(new Error("出品できる商品は100件までです。"),{status:409});
        await db.prepare("INSERT INTO market_shop_products(id,seller_user_id,seller_name,name,description,category,price,stock,image_url,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,'active',?,?)")
          .bind(id,auth.user.id,seller,name,description,category,price,stock,imageUrl,now,now).run();
      } else {
        await db.prepare("UPDATE market_shop_products SET name=?,description=?,category=?,price=?,stock=?,image_url=?,seller_name=?,updated_at=? WHERE id=? AND seller_user_id=?")
          .bind(name,description,category,price,stock,imageUrl,seller,now,id,auth.user.id).run();
      }
      return json({ok:true,id});
    }
    if (action === "delete") {
      const id = text(body.id,80);
      const result = await db.prepare("UPDATE market_shop_products SET status='removed',updated_at=? WHERE id=? AND seller_user_id=? AND status='active'")
        .bind(new Date().toISOString(),id,auth.user.id).run();
      if (!Number(result.meta?.changes||0)) throw Object.assign(new Error("商品が見つからないか、削除する権限がありません。"),{status:404});
      return json({ok:true});
    }
    if (action === "buy_company") {
      const symbol = text(body.companySymbol, 12).toUpperCase();
      const id = text(body.id, 80);
      const quantity = Math.floor(Number(body.quantity));
      if (!/^[A-Z0-9_-]{1,12}$/.test(symbol) || !id ||
          !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10000) {
        throw Object.assign(new Error("購入数量または企業商品を確認してください。"), { status: 400 });
      }
      const sharedRow = await db.prepare(
        "SELECT state_json,version,config_version FROM market_shared_state WHERE id=1 LIMIT 1"
      ).first();
      if (!sharedRow) throw Object.assign(new Error("企業商品データを読み込めません。"), { status: 503 });
      const state = parse(sharedRow.state_json, {});
      const company = (Array.isArray(state.cos) ? state.cos : []).find(item => String(item?.s || "").toUpperCase() === symbol);
      const offer = (Array.isArray(state.corp?.[symbol]?.business?.offers)
        ? state.corp[symbol].business.offers : []).find(item => String(item?.id || "") === id);
      if (!company || !offer) throw Object.assign(new Error("企業商品が見つかりません。"), { status: 404 });
      if (offer.active === false) throw Object.assign(new Error("この商品は現在販売停止中です。"), { status: 409 });
      if (offer.aiMetricsReview?.status === "pending" || offer.aiMetricsReview?.source === "queue") {
        throw Object.assign(new Error("この商品はAI審査中です。審査完了後に購入できます。"), { status: 409 });
      }
      const nowMs = Date.now(), cycleMs = Math.floor(nowMs / SHOP_CYCLE_MS) * SHOP_CYCLE_MS;
      const cycleStart = new Date(cycleMs).toISOString();
      const supplyRow = await db.prepare(
        "SELECT sold_quantity FROM market_shop_company_supply WHERE company_symbol=? AND product_id=? AND cycle_start=? LIMIT 1"
      ).bind(symbol,id,cycleStart).first();
      const availability = companyOfferSupply(offer,nowMs,Number(supplyRow?.sold_quantity)||0);
      if (quantity > availability.remaining) {
        const message = availability.remaining > 0
          ? "この商品は今期あと " + availability.remaining.toLocaleString("ja-JP") + " 件まで購入できます。"
          : availability.reviewPending ? "この商品はAI審査中です。" : "この商品の今期の供給上限に達しました。";
        throw Object.assign(new Error(message), { status: 409 });
      }
      const sale = applyCompanyShopSale(state,symbol,id,quantity,new Date(nowMs).toISOString());
      const buyerRow = await ensureAccount(db,auth.user.id);
      const buyer = accountModel(buyerRow);
      if (buyer.cash + 1e-8 < sale.total) {
        throw Object.assign(new Error("KCO残高が不足しています。"), { status: 400 });
      }
      buyer.cash = Math.round((buyer.cash-sale.total)*1e8)/1e8;
      buyer.hist.push({
        t:new Date(nowMs).toISOString(), side:"buy", tradeType:"company_shop",
        n:sale.productName, q:quantity, p:sale.unitPrice, fee:0,
        companySymbol:symbol, companyName:sale.companyName
      });
      buyer.hist = buyer.hist.slice(-500);
      const buyerNext = {
        ...buyerRow, cash:buyer.cash, history_json:JSON.stringify(buyer.hist),
        version:Number(buyerRow.version)||1, updated_at:new Date(nowMs).toISOString()
      };
      const saleId = crypto.randomUUID();
      const shopCapacity = Math.max(0,availability.cycleCapacity-availability.npcSales);
      const statements = [
        db.prepare(
          "INSERT INTO market_shop_company_supply(company_symbol,product_id,cycle_start,sold_quantity) VALUES(?,?,?,?) " +
          "ON CONFLICT(company_symbol,product_id,cycle_start) DO UPDATE SET " +
          "sold_quantity=market_shop_company_supply.sold_quantity+excluded.sold_quantity " +
          "WHERE market_shop_company_supply.sold_quantity+excluded.sold_quantity<=?"
        ).bind(symbol,id,cycleStart,quantity,shopCapacity),
        db.prepare("INSERT INTO market_shop_tx_guard(ok) VALUES(changes())"),
        db.prepare("DELETE FROM market_shop_tx_guard"),
        await accountUpdate(db,buyerNext,Number(buyerRow.version)||1),
        db.prepare("INSERT INTO market_shop_tx_guard(ok) VALUES(changes())"),
        db.prepare("DELETE FROM market_shop_tx_guard"),
        db.prepare(
          "UPDATE market_shared_state SET state_json=?,version=version+1,config_version=config_version+1,updated_at=?,updated_by=NULL " +
          "WHERE id=1 AND version=? AND config_version=?"
        ).bind(JSON.stringify(state),new Date(nowMs).toISOString(),Number(sharedRow.version)||1,Number(sharedRow.config_version)||1),
        db.prepare("INSERT INTO market_shop_tx_guard(ok) VALUES(changes())"),
        db.prepare("DELETE FROM market_shop_tx_guard"),
        db.prepare(
          "INSERT INTO market_shop_company_sales(id,company_symbol,company_name,product_id,product_name,buyer_user_id,quantity,unit_price,total,created_at) " +
          "VALUES(?,?,?,?,?,?,?,?,?,?)"
        ).bind(saleId,symbol,sale.companyName,id,sale.productName,auth.user.id,quantity,sale.unitPrice,sale.total,new Date(nowMs).toISOString()),
        db.prepare("INSERT INTO market_shop_tx_guard(ok) VALUES(changes())"),
        db.prepare("DELETE FROM market_shop_tx_guard")
      ];
      try {
        await db.batch(statements);
      } catch (error) {
        const message = String(error?.message || error);
        if (/constraint failed|market_shop_tx_guard|SQLITE_CONSTRAINT/i.test(message)) {
          throw Object.assign(new Error("購入処理中に在庫・残高・企業情報が更新されました。商品情報を再読み込みしてお試しください。"), { status: 409 });
        }
        throw error;
      }
      return json({
        ok:true, companySale:true, companySymbol:symbol,
        saleId, total:sale.total, quantity,
        productName:sale.productName, companyName:sale.companyName,
        account:{cash:buyer.cash}
      });
    }
    if (action === "buy") {
      const id = text(body.id,80), quantity = Math.floor(Number(body.quantity));
      if (!id || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10000) {
        throw Object.assign(new Error("購入数量を確認してください。"),{status:400});
      }
      const product = await db.prepare("SELECT * FROM market_shop_products WHERE id=? AND status='active' LIMIT 1").bind(id).first();
      if (!product) throw Object.assign(new Error("商品が見つかりません。"),{status:404});
      if (product.seller_user_id === auth.user.id) throw Object.assign(new Error("自分の商品は購入できません。"),{status:400});
      if (Number(product.stock) < quantity) throw Object.assign(new Error("在庫が不足しています。"),{status:409});
      const total = Number(product.price) * quantity;
      if (!Number.isFinite(total) || total <= 0 || total > 1e12) throw Object.assign(new Error("購入金額が不正です。"),{status:400});
      const buyerRow = await ensureAccount(db,auth.user.id);
      const sellerRow = await ensureAccount(db,product.seller_user_id);
      const buyer = accountModel(buyerRow), seller = accountModel(sellerRow);
      const fee = 0;
      if (buyer.cash + 1e-8 < total + fee) throw Object.assign(new Error("KCO残高が不足しています。"),{status:400});
      buyer.cash = Math.round((buyer.cash-total-fee)*100000000)/100000000;
      seller.cash = Math.round((seller.cash+total)*100000000)/100000000;
      const now = new Date().toISOString(), saleId = crypto.randomUUID();
      buyer.hist.push({t:now,side:"buy",tradeType:"shop",n:product.name,q:quantity,p:Number(product.price),fee});
      seller.hist.push({t:now,side:"sell",tradeType:"shop",n:product.name,q:quantity,p:Number(product.price),fee:0});
      buyer.hist = buyer.hist.slice(-500); seller.hist = seller.hist.slice(-500);
      const buyerNext = {...buyerRow,cash:buyer.cash,history_json:JSON.stringify(buyer.hist),version:Number(buyerRow.version)||1,updated_at:now};
      const sellerNext = {...sellerRow,cash:seller.cash,history_json:JSON.stringify(seller.hist),version:Number(sellerRow.version)||1,updated_at:now};
      const statements = [
        db.prepare("UPDATE market_shop_products SET stock=stock-?,updated_at=? WHERE id=? AND status='active' AND stock>=?").bind(quantity,now,id,quantity),
        db.prepare("INSERT INTO market_shop_tx_guard(ok) VALUES(changes())"),
        db.prepare("DELETE FROM market_shop_tx_guard"),
        await accountUpdate(db,buyerNext,Number(buyerRow.version)||1),
        db.prepare("INSERT INTO market_shop_tx_guard(ok) VALUES(changes())"),
        db.prepare("DELETE FROM market_shop_tx_guard"),
        await accountUpdate(db,sellerNext,Number(sellerRow.version)||1),
        db.prepare("INSERT INTO market_shop_tx_guard(ok) VALUES(changes())"),
        db.prepare("DELETE FROM market_shop_tx_guard"),
        db.prepare("INSERT INTO market_shop_sales(id,product_id,buyer_user_id,seller_user_id,quantity,unit_price,total,created_at) VALUES(?,?,?,?,?,?,?,?)").bind(saleId,id,auth.user.id,product.seller_user_id,quantity,Number(product.price),total,now)
      ];
      await db.batch(statements);
      return json({ok:true,saleId,total,fee,account:{cash:buyer.cash}});
    }
    throw Object.assign(new Error("操作が指定されていません。"),{status:400});
  } catch (error) {
    const status = Number(error?.status)||500;
    if (status >= 500) console.error("KURO MARKET shop API failed",String(error?.message||error).slice(0,180));
    return json({ok:false,error:error?.message||"ショップ処理に失敗しました。"},status);
  }
}
