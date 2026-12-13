const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const KURO_D1_STORE_STUDIO_ACTIONS = new Set([
  "studio_dashboard", "studio_list_drafts", "studio_save_draft", "studio_delete_draft",
  "studio_save_item", "studio_delete_item", "studio_restore_item", "studio_set_status",
  "studio_set_member", "line_sticker_list", "line_sticker_save", "line_sticker_delete"
]);

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

function uuid() {
  return crypto.randomUUID();
}

function nowIso() {
  return new Date().toISOString();
}

function isUuid(value) {
  return UUID_RE.test(String(value || ""));
}

function mapItem(row) {
  if (!row) return row;
  return { ...row, is_free: !!row.is_free, is_active: !!row.is_active };
}

function parseDraft(row) {
  if (!row) return row;
  let designData = {};
  try {
    designData = typeof row.design_data === "string" ? JSON.parse(row.design_data) : (row.design_data || {});
  } catch (_) {
    designData = {};
  }
  return { ...row, design_data: designData };
}

async function requireStudioMember(db, userId, ownerOnly = false) {
  const member = await db.prepare(
    "SELECT user_id,role,is_active,created_at,updated_at FROM kuro_store_studio_members WHERE user_id=? AND is_active=1 LIMIT 1"
  ).bind(userId).first();
  if (!member) fail(403, "このアカウントにはShop Studioの利用権限がありません。");
  if (ownerOnly && member.role !== "owner") fail(403, "この操作はShop Studioのownerのみ実行できます。");
  return member;
}

async function listItems(db) {
  const result = await db.prepare(
    "SELECT id,item_key,name,description,category,icon,image_url,rarity,price_kc,is_free,is_active,sort_order,created_at,updated_at,deleted_at,frame_layer_mode " +
    "FROM kuro_store_items ORDER BY sort_order ASC,created_at DESC"
  ).all();
  return (result?.results || []).map(mapItem);
}

async function dashboard(action, db, user) {
  const member = await requireStudioMember(db, user.id);
  const canViewSales = member.role === "owner";
  const [items, summary, recentSales, members] = await Promise.all([
    listItems(db),
    canViewSales
      ? db.prepare("SELECT COUNT(*) AS purchaseCount,COALESCE(SUM(amount_kc),0) AS totalKC FROM kuro_store_transactions WHERE transaction_type='shop_purchase' AND status='completed'").first()
      : Promise.resolve(null),
    canViewSales
      ? db.prepare("SELECT t.id,t.amount_kc,t.created_at,i.name,i.item_key FROM kuro_store_transactions t LEFT JOIN kuro_store_items i ON i.id=t.item_id WHERE t.transaction_type='shop_purchase' AND t.status='completed' ORDER BY t.created_at DESC LIMIT 20").all()
      : Promise.resolve({ results: [] }),
    canViewSales
      ? db.prepare("SELECT m.user_id,m.role,m.is_active,m.created_at,m.updated_at,p.username,p.display_name,p.kuro_id FROM kuro_store_studio_members m LEFT JOIN profiles p ON p.id=m.user_id ORDER BY m.created_at ASC").all()
      : Promise.resolve({ results: [] })
  ]);
  return {
    items,
    recentSales: (recentSales?.results || []).map(row => ({
      id: row.id,
      amount_kc: Number(row.amount_kc || 0),
      created_at: row.created_at,
      item: { name: row.name || "", item_key: row.item_key || "" }
    })),
    members: (members?.results || []).map(row => ({
      user_id: row.user_id,
      role: row.role,
      is_active: !!row.is_active,
      created_at: row.created_at,
      updated_at: row.updated_at,
      profile: row.username || row.display_name || row.kuro_id
        ? { username: row.username || "", display_name: row.display_name || "", kuro_id: row.kuro_id || "" }
        : null
    })),
    canViewSales,
    member: { role: member.role },
    stats: {
      totalItems: items.filter(item => !item.deleted_at).length,
      activeItems: items.filter(item => !item.deleted_at && item.is_active).length,
      salesCount: canViewSales ? Number(summary?.purchaseCount || 0) : null,
      salesTotalKC: canViewSales ? Number(summary?.totalKC || 0) : null
    }
  };
}

async function listDrafts(db, user) {
  await requireStudioMember(db, user.id);
  const result = await db.prepare(
    "SELECT id,draft_name,category,design_data,created_at,updated_at FROM kuro_store_design_drafts WHERE created_by=? ORDER BY updated_at DESC LIMIT 50"
  ).bind(user.id).all();
  return { drafts: (result?.results || []).map(parseDraft), source: "cloudflare-d1" };
}

async function saveDraft(body, db, user) {
  await requireStudioMember(db, user.id);
  const draftId = typeof body.draftId === "string" ? body.draftId.trim() : "";
  const category = typeof body.category === "string" ? body.category : "";
  const draftName = typeof body.draftName === "string" ? body.draftName.trim() : "";
  const designData = body.designData;
  if (draftId && !isUuid(draftId)) fail(400, "下書きIDが正しくありません。");
  if (!["background", "frame"].includes(category)) fail(400, "デザインの種類が正しくありません。");
  if (draftName.length < 1 || draftName.length > 60) fail(400, "デザイン名は1〜60文字にしてください。");
  if (!designData || typeof designData !== "object" || Array.isArray(designData)) fail(400, "デザインデータが正しくありません。");
  let serialized;
  try {
    serialized = JSON.stringify(designData);
  } catch (_) {
    fail(400, "デザインデータを読み取れません。");
  }
  if (new TextEncoder().encode(serialized).byteLength > 100000) fail(413, "デザインデータが大きすぎます。画像はファイルとしてアップロードしてください。");
  const now = nowIso();
  let id = draftId;
  if (draftId) {
    const result = await db.prepare(
      "UPDATE kuro_store_design_drafts SET draft_name=?,category=?,design_data=?,updated_at=? WHERE id=? AND created_by=?"
    ).bind(draftName, category, serialized, now, draftId, user.id).run();
    if (Number(result?.meta?.changes || 0) < 1) fail(404, "下書きが見つかりません。再読み込みしてください。");
  } else {
    id = uuid();
    await db.prepare(
      "INSERT INTO kuro_store_design_drafts (id,created_by,draft_name,category,design_data,created_at,updated_at) VALUES (?,?,?,?,?,?,?)"
    ).bind(id, user.id, draftName, category, serialized, now, now).run();
  }
  const draft = await db.prepare(
    "SELECT id,draft_name,category,design_data,created_at,updated_at FROM kuro_store_design_drafts WHERE id=? AND created_by=? LIMIT 1"
  ).bind(id, user.id).first();
  if (!draft) fail(503, "下書きの保存結果を確認できませんでした。");
  return { draft: parseDraft(draft), source: "cloudflare-d1" };
}

async function deleteDraft(body, db, user) {
  await requireStudioMember(db, user.id);
  const draftId = typeof body.draftId === "string" ? body.draftId.trim() : "";
  if (!isUuid(draftId)) fail(400, "下書きIDが正しくありません。");
  const result = await db.prepare(
    "DELETE FROM kuro_store_design_drafts WHERE id=? AND created_by=?"
  ).bind(draftId, user.id).run();
  if (Number(result?.meta?.changes || 0) < 1) fail(404, "下書きが見つかりません。");
  return { deleted: true, source: "cloudflare-d1" };
}

function validateImageUrl(value) {
  const imageUrl = value == null || value === "" ? null : String(value).trim();
  if (imageUrl && !((imageUrl.startsWith("/") && !imageUrl.startsWith("//")) || /^https:\/\//i.test(imageUrl))) {
    fail(400, "商品画像URLはHTTPSまたはサイト内パスを指定してください。");
  }
  if (imageUrl && imageUrl.length > 500) fail(400, "商品画像URLが長すぎます。");
  return imageUrl;
}

async function saveItem(body, db, user) {
  await requireStudioMember(db, user.id);
  const itemId = typeof body.itemId === "string" ? body.itemId.trim() : "";
  if (itemId && !isUuid(itemId)) fail(400, "商品IDが正しくありません。");
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const description = typeof body.description === "string" ? body.description.trim() : "";
  const category = typeof body.category === "string" ? body.category : "";
  const rarity = typeof body.rarity === "string" ? body.rarity : "common";
  const icon = typeof body.icon === "string" ? body.icon.trim() : "🎁";
  const imageUrl = validateImageUrl(body.imageUrl);
  const priceKC = Number(body.priceKC);
  const sortOrder = Number(body.sortOrder ?? 100);
  const frameLayerMode = body.frameLayerMode === "under" ? "under" : "over";
  if (name.length < 1 || name.length > 60) fail(400, "商品名は1〜60文字で入力してください。");
  if (description.length > 500) fail(400, "説明は500文字以内にしてください。");
  if (!["avatar", "icon_image", "frame", "background", "theme", "nameplate", "banner", "other"].includes(category)) fail(400, "カテゴリーが正しくありません。");
  if (!["common", "rare", "epic", "legendary"].includes(rarity)) fail(400, "レアリティが正しくありません。");
  if (icon.length < 1 || Array.from(icon).length > 12) fail(400, "アイコンは1〜12文字で入力してください。");
  if (!Number.isSafeInteger(priceKC) || priceKC < 0 || priceKC > 1000000) fail(400, "価格は0〜1,000,000 KCの整数にしてください。");
  if (!Number.isSafeInteger(sortOrder) || sortOrder < 0 || sortOrder > 9999) fail(400, "表示順は0〜9999の整数にしてください。");
  let itemKey = typeof body.itemKey === "string" ? body.itemKey.trim().toLowerCase() : "";
  let current = null;
  if (itemId) {
    current = await db.prepare("SELECT id,item_key,metadata,frame_layer_mode,created_at,created_by FROM kuro_store_items WHERE id=? LIMIT 1").bind(itemId).first();
    if (!current) fail(404, "商品が見つかりません。");
    if (!itemKey) itemKey = String(current.item_key || "");
  }
  if (!itemKey) itemKey = "item-" + uuid().slice(0, 8);
  if (!/^[a-z0-9][a-z0-9_-]{1,47}$/.test(itemKey)) fail(400, "商品キーは半角英数字・ハイフン・アンダーバーで2〜48文字にしてください。");
  const duplicate = await db.prepare("SELECT id FROM kuro_store_items WHERE item_key=? AND id<>? LIMIT 1").bind(itemKey, itemId || "").first();
  if (duplicate) fail(409, "この商品キーはすでに使われています。");
  const now = nowIso();
  if (current) {
    const result = await db.prepare(
      "UPDATE kuro_store_items SET item_key=?,name=?,description=?,category=?,icon=?,image_url=?,rarity=?,price_kc=?,is_free=?,sort_order=?,frame_layer_mode=?,updated_at=? WHERE id=?"
    ).bind(itemKey, name, description, category, icon, imageUrl, rarity, priceKC, priceKC === 0 ? 1 : 0, sortOrder, frameLayerMode, now, itemId).run();
    if (Number(result?.meta?.changes || 0) < 1) fail(404, "商品が見つかりません。");
  } else {
    await db.prepare(
      "INSERT INTO kuro_store_items (id,item_key,name,description,category,icon,image_url,rarity,price_kc,is_free,is_active,sort_order,metadata,created_by,created_at,updated_at,deleted_at,frame_layer_mode) VALUES (?,?,?,?,?,?,?,?,?,?,1,?,'{}',?,?,?,NULL,?)"
    ).bind(uuid(), itemKey, name, description, category, icon, imageUrl, rarity, priceKC, priceKC === 0 ? 1 : 0, sortOrder, user.id, now, now, frameLayerMode).run();
  }
  const saved = await db.prepare(
    "SELECT id,item_key,name,description,category,icon,image_url,rarity,price_kc,is_free,is_active,sort_order,created_at,updated_at,deleted_at,frame_layer_mode FROM kuro_store_items WHERE item_key=? LIMIT 1"
  ).bind(itemKey).first();
  if (!saved) fail(503, "商品を保存できませんでした。");
  return { item: mapItem(saved), source: "cloudflare-d1" };
}

async function setMember(body, db, user) {
  await requireStudioMember(db, user.id, true);
  const kuroId = typeof body.kuroId === "string" ? body.kuroId.trim().toUpperCase() : "";
  const role = typeof body.role === "string" ? body.role : "editor";
  const isActive = body.isActive !== false;
  if (!/^KURO-[A-Z0-9]{6,32}$/.test(kuroId)) fail(400, "KURO IDを正しく入力してください。");
  if (!["owner", "editor"].includes(role)) fail(400, "権限の種類が正しくありません。");
  const target = await db.prepare(
    "SELECT id,username,display_name,kuro_id FROM profiles WHERE upper(kuro_id)=? LIMIT 1"
  ).bind(kuroId).first();
  if (!target) fail(404, "指定したKURO IDのアカウントが見つかりません。");
  // A normal administrator session can only read its own Supabase suspension row
  // under RLS. Do not consult the D1 mirror for another user's account status.
  // A suspended user is still blocked by the canonical Supabase access gate.
  const now = nowIso();
  const result = await db.prepare(
    "INSERT INTO kuro_store_studio_members (user_id,role,is_active,created_at,updated_at) " +
    "SELECT ?,?,?,?,? " +
    "WHERE EXISTS (SELECT 1 FROM kuro_store_studio_members WHERE user_id=? AND role='owner' AND is_active=1) " +
    "AND NOT EXISTS (SELECT 1 FROM kuro_store_studio_members target WHERE target.user_id=? AND target.role='owner' AND target.is_active=1 " +
    "AND (? <> 'owner' OR ?=0) AND (SELECT COUNT(*) FROM kuro_store_studio_members WHERE role='owner' AND is_active=1)<=1) " +
    "ON CONFLICT(user_id) DO UPDATE SET role=excluded.role,is_active=excluded.is_active,updated_at=excluded.updated_at"
  ).bind(target.id, role, isActive ? 1 : 0, now, now, user.id, target.id, role, isActive ? 1 : 0).run();
  if (Number(result?.meta?.changes || 0) < 1) {
    const actor = await db.prepare("SELECT role,is_active FROM kuro_store_studio_members WHERE user_id=? LIMIT 1").bind(user.id).first();
    if (!actor || actor.role !== "owner" || !actor.is_active) fail(403, "Shop Studioのowner権限が必要です。");
    const currentTarget = await db.prepare("SELECT role,is_active FROM kuro_store_studio_members WHERE user_id=? LIMIT 1").bind(target.id).first();
    const ownerCount = Number((await db.prepare("SELECT COUNT(*) AS count FROM kuro_store_studio_members WHERE role='owner' AND is_active=1").first())?.count || 0);
    if (currentTarget?.role === "owner" && currentTarget.is_active && (role !== "owner" || !isActive) && ownerCount <= 1) {
      fail(409, "最後のownerは停止・降格できません。先に別のownerを追加してください。");
    }
    fail(403, "Shop Studioのowner権限を確認できませんでした。");
  }
  const member = await db.prepare(
    "SELECT user_id,role,is_active,created_at,updated_at FROM kuro_store_studio_members WHERE user_id=? LIMIT 1"
  ).bind(target.id).first();
  return {
    result: { ok: true, userId: target.id, role, isActive },
    profile: { id: target.id, username: target.username || "", display_name: target.display_name || "", kuro_id: target.kuro_id || "" },
    member: { ...member, is_active: !!member?.is_active },
    source: "cloudflare-d1"
  };
}

async function deleteItem(body, db) {
  const itemId = typeof body.itemId === "string" ? body.itemId.trim() : "";
  if (!isUuid(itemId)) fail(400, "商品IDが正しくありません。");
  const now = nowIso();
  const result = await db.prepare(
    "UPDATE kuro_store_items SET is_active=0,deleted_at=?,updated_at=? WHERE id=? AND deleted_at IS NULL"
  ).bind(now, now, itemId).run();
  if (Number(result?.meta?.changes || 0) < 1) fail(404, "商品が見つからないか、すでに削除されています。");
  const item = await db.prepare("SELECT id,name,deleted_at,is_active FROM kuro_store_items WHERE id=? LIMIT 1").bind(itemId).first();
  return { item: mapItem(item), source: "cloudflare-d1" };
}

async function restoreItem(body, db) {
  const itemId = typeof body.itemId === "string" ? body.itemId.trim() : "";
  if (!isUuid(itemId)) fail(400, "商品IDが正しくありません。");
  const now = nowIso();
  const result = await db.prepare(
    "UPDATE kuro_store_items SET is_active=0,deleted_at=NULL,updated_at=? WHERE id=? AND deleted_at IS NOT NULL"
  ).bind(now, itemId).run();
  if (Number(result?.meta?.changes || 0) < 1) fail(404, "削除済み商品が見つかりません。");
  const item = await db.prepare("SELECT id,name,deleted_at,is_active FROM kuro_store_items WHERE id=? LIMIT 1").bind(itemId).first();
  return { item: mapItem(item), source: "cloudflare-d1" };
}

async function setItemStatus(body, db) {
  const itemId = typeof body.itemId === "string" ? body.itemId.trim() : "";
  if (!isUuid(itemId)) fail(400, "商品IDが正しくありません。");
  const isActive = body.isActive === true;
  const result = await db.prepare(
    "UPDATE kuro_store_items SET is_active=?,updated_at=? WHERE id=? AND deleted_at IS NULL"
  ).bind(isActive ? 1 : 0, nowIso(), itemId).run();
  if (Number(result?.meta?.changes || 0) < 1) fail(404, "商品が見つからないか、削除済みです。先に復元してください。");
  const item = await db.prepare("SELECT id,is_active FROM kuro_store_items WHERE id=? LIMIT 1").bind(itemId).first();
  return { item: mapItem(item), source: "cloudflare-d1" };
}


function parseLineStickerPack(row) {
  if (!row) return null;
  let stickers = [];
  try { stickers = typeof row.stickers_json === "string" ? JSON.parse(row.stickers_json) : (row.stickers_json || []); } catch (_) {}
  return {
    id: row.id, name: row.name, description: row.description || "",
    stickers: Array.isArray(stickers) ? stickers : [],
    isPublished: !!row.is_published, sortOrder: Number(row.sort_order || 0),
    createdAt: row.created_at, updatedAt: row.updated_at, publishedAt: row.published_at || null
  };
}

const STICKER_ASSET_PREFIX = "https://cprvpphlfpmiegjiutjn.supabase.co/storage/v1/object/public/kuro-store-assets/stickers/";

function validateStickerAssetUrl(value) {
  const imageUrl = typeof value === "string" ? value.trim() : "";
  if (!imageUrl || imageUrl.length > 700 || !imageUrl.startsWith(STICKER_ASSET_PREFIX)) {
    fail(400, "スタンプ画像はLINEスタジオ専用の保存先にアップロードしてください。");
  }
  let parsed;
  try { parsed = new URL(imageUrl); } catch (_) { fail(400, "スタンプ画像URLが正しくありません。"); }
  if (parsed.protocol !== "https:" || parsed.hostname !== "cprvpphlfpmiegjiutjn.supabase.co" || !parsed.pathname.startsWith("/storage/v1/object/public/kuro-store-assets/stickers/")) {
    fail(400, "スタンプ画像URLが許可されていません。");
  }
  return imageUrl;
}

async function listLineStickerPacks(db, user) {
  await requireStudioMember(db, user.id, true);
  const result = await db.prepare(
    "SELECT id,name,description,stickers_json,is_published,sort_order,created_at,updated_at,published_at FROM kuro_sns_sticker_packs ORDER BY sort_order ASC,updated_at DESC"
  ).all();
  return { packs: (result?.results || []).map(parseLineStickerPack), source: "cloudflare-d1" };
}

async function saveLineStickerPack(body, db, user) {
  await requireStudioMember(db, user.id, true);
  const packId = typeof body.packId === "string" ? body.packId.trim() : "";
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const description = typeof body.description === "string" ? body.description.trim() : "";
  const sortOrder = Number(body.sortOrder ?? 100);
  const isPublished = body.isPublished === true;
  const input = Array.isArray(body.stickers) ? body.stickers : [];
  if (packId && !isUuid(packId)) fail(400, "スタンプパックIDが正しくありません。");
  if (name.length < 1 || name.length > 40) fail(400, "パック名は1〜40文字で入力してください。");
  if (description.length > 200) fail(400, "説明は200文字以内で入力してください。");
  if (!Number.isSafeInteger(sortOrder) || sortOrder < 0 || sortOrder > 9999) fail(400, "表示順は0〜9999の整数にしてください。");
  if (input.length < 1 || input.length > 60) fail(400, "1パックにつき1〜60個のスタンプを登録してください。");
  const seen = new Set();
  const stickers = input.map((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) fail(400, "スタンプ情報が正しくありません。");
    const stickerId = typeof item.id === "string" && isUuid(item.id) ? item.id : uuid();
    const stickerName = typeof item.name === "string" ? item.name.trim() : "";
    if (stickerName.length < 1 || stickerName.length > 30) fail(400, "スタンプ名は1〜30文字で入力してください。");
    if (seen.has(stickerId)) fail(400, "同じスタンプIDが重複しています。");
    seen.add(stickerId);
    return { id: stickerId, name: stickerName, imageUrl: validateStickerAssetUrl(item.imageUrl), sortOrder: index };
  });
  const serialized = JSON.stringify(stickers);
  if (new TextEncoder().encode(serialized).byteLength > 30000) fail(413, "スタンプパックのデータが大きすぎます。");
  const now = nowIso();
  const id = packId || uuid();
  const existing = packId
    ? await db.prepare("SELECT id FROM kuro_sns_sticker_packs WHERE id=? LIMIT 1").bind(packId).first()
    : null;
  if (existing) {
    const result = await db.prepare(
      "UPDATE kuro_sns_sticker_packs SET name=?,description=?,stickers_json=?,is_published=?,sort_order=?,updated_at=?,published_at=? WHERE id=?"
    ).bind(name, description, serialized, isPublished ? 1 : 0, sortOrder, now, isPublished ? now : null, id).run();
    if (Number(result?.meta?.changes || 0) < 1) fail(404, "スタンプパックが見つかりません。");
  } else {
    await db.prepare(
      "INSERT INTO kuro_sns_sticker_packs (id,name,description,stickers_json,is_published,sort_order,created_by,created_at,updated_at,published_at) VALUES (?,?,?,?,?,?,?,?,?,?)"
    ).bind(id, name, description, serialized, isPublished ? 1 : 0, sortOrder, user.id, now, now, isPublished ? now : null).run();
  }
  const row = await db.prepare(
    "SELECT id,name,description,stickers_json,is_published,sort_order,created_at,updated_at,published_at FROM kuro_sns_sticker_packs WHERE id=? LIMIT 1"
  ).bind(id).first();
  if (!row) fail(503, "スタンプパックの保存結果を確認できませんでした。");
  return { pack: parseLineStickerPack(row), source: "cloudflare-d1" };
}

async function deleteLineStickerPack(body, db, user) {
  await requireStudioMember(db, user.id, true);
  const packId = typeof body.packId === "string" ? body.packId.trim() : "";
  if (!isUuid(packId)) fail(400, "スタンプパックIDが正しくありません。");
  const result = await db.prepare("DELETE FROM kuro_sns_sticker_packs WHERE id=?").bind(packId).run();
  if (Number(result?.meta?.changes || 0) < 1) fail(404, "スタンプパックが見つかりません。");
  return { deleted: true, source: "cloudflare-d1" };
}

export async function handleKuroD1StoreStudioAction(action, body, db, user) {
  if (!KURO_D1_STORE_STUDIO_ACTIONS.has(action)) fail(400, "Shop Studio操作が正しくありません。");
  if (action === "studio_dashboard") return await dashboard(action, db, user);
  if (action === "studio_list_drafts") return await listDrafts(db, user);
  if (action === "studio_save_draft") return await saveDraft(body, db, user);
  if (action === "studio_delete_draft") return await deleteDraft(body, db, user);
  if (action === "studio_save_item") return await saveItem(body, db, user);
  if (action === "studio_delete_item") {
    await requireStudioMember(db, user.id);
    return await deleteItem(body, db);
  }
  if (action === "studio_restore_item") {
    await requireStudioMember(db, user.id);
    return await restoreItem(body, db);
  }
  if (action === "studio_set_status") {
    await requireStudioMember(db, user.id);
    return await setItemStatus(body, db);
  }
  if (action === "studio_set_member") return await setMember(body, db, user);
  if (action === "line_sticker_list") return await listLineStickerPacks(db, user);
  if (action === "line_sticker_save") return await saveLineStickerPack(body, db, user);
  if (action === "line_sticker_delete") return await deleteLineStickerPack(body, db, user);
  fail(400, "Shop Studio操作が正しくありません。");
}
