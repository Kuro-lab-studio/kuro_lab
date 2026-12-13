import { readOwnAccountSuspension } from "./kuro-account-authority.js";
import { handleKuroD1SecurityGate } from "./kuro-security-d1.js";

const SUPABASE_URL = "https://cprvpphlfpmiegjiutjn.supabase.co";
const SUPABASE_KEY = "sb_publishable_BYPUfB0lrh26jV8_6ZQnpQ_wfAKOVyn";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{2,47}$/;
const SOURCE_LIMIT = 1_200_000;
const GAME_COLUMNS = [
  "id","owner_id","slug","title","description","category","icon","html_content","status",
  "created_at","updated_at","published_at","tag_text","categories","tag_style","tag_color",
  "tag_text_color","search_aliases","search_only","shared_js_content","extra_js_content"
];
const UPSERT_SQL =
  "INSERT INTO game_studio_games (" + GAME_COLUMNS.join(",") + ") VALUES (" +
  GAME_COLUMNS.map(() => "?").join(",") + ") ON CONFLICT(id) DO UPDATE SET " +
  GAME_COLUMNS.filter((column) => !["id","created_at"].includes(column))
    .map((column) => column + "=excluded." + column).join(",");

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
  });
}

function parseArray(value) {
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(String(value || "[]"));
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

function cleanText(value, max, fallback = "") {
  return typeof value === "string" ? value.trim().slice(0, max) : fallback;
}

function safeColor(value, fallback) {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
}

function serializeGameRow(row) {
  return GAME_COLUMNS.map((column) => row[column]);
}

export async function writeKuroGameCodeToD1(database, row, source = "studio-save") {
  if (!database || typeof database.prepare !== "function") {
    throw new Error("KURO_GAME_CODE_DB is unavailable.");
  }
  const gameId = String(row?.id || "");
  const html = typeof row?.html_content === "string" ? row.html_content : "";
  const sharedJs = typeof row?.shared_js_content === "string" ? row.shared_js_content : "";
  const extraJs = typeof row?.extra_js_content === "string" ? row.extra_js_content : "";
  if (!UUID_RE.test(gameId) || !html.trim()) {
    throw new Error("Invalid game source record.");
  }

  const sourceBytes = new TextEncoder().encode(
    html + String.fromCharCode(0) + sharedJs + String.fromCharCode(0) + extraJs
  );
  const digest = await crypto.subtle.digest("SHA-256", sourceBytes);
  const contentHash = Array.from(new Uint8Array(digest), value =>
    value.toString(16).padStart(2, "0")
  ).join("");
  const updatedAt = String(row.updated_at || new Date().toISOString());
  const saved = await database.prepare(`
    INSERT INTO game_code (
      game_id, html_content, shared_js_content, extra_js_content,
      version, content_hash, updated_at
    ) VALUES (?, ?, ?, ?, 1, ?, ?)
    ON CONFLICT(game_id) DO UPDATE SET
      html_content = excluded.html_content,
      shared_js_content = excluded.shared_js_content,
      extra_js_content = excluded.extra_js_content,
      version = CASE
        WHEN game_code.content_hash <> excluded.content_hash THEN game_code.version + 1
        ELSE game_code.version
      END,
      content_hash = excluded.content_hash,
      updated_at = excluded.updated_at
    RETURNING version
  `).bind(gameId, html, sharedJs, extraJs, contentHash, updatedAt).first();

  const version = Math.max(1, Math.floor(Number(saved?.version) || 1));
  await database.prepare(
    "INSERT OR IGNORE INTO game_code_versions (game_id,version,content_hash,recorded_at,source) VALUES (?,?,?,?,?)"
  ).bind(gameId, version, contentHash, updatedAt, String(source || "studio-save").slice(0, 40)).run();
  return { gameId, version, contentHash, updatedAt };
}

function studioView(row) {
  if (!row) return null;
  return {
    ...row,
    categories: parseArray(row.categories),
    search_aliases: parseArray(row.search_aliases),
    search_only: Number(row.search_only || 0) === 1
  };
}

async function authorizeStudio(request, env) {
  const authorization = request.headers.get("Authorization") || "";
  const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() || "";
  if (!token || token.length > 8192 || token.split(".").length !== 3) {
    return { response: json({ error: "KUROアカウントでログインしてください。" }, 401) };
  }

  // Enforce the same risk/automation check used by the Studio entry page.
  const gateHeaders = new Headers(request.headers);
  gateHeaders.delete("content-length");
  gateHeaders.delete("content-encoding");
  gateHeaders.set("content-type", "application/json");
  const gateRequest = new Request(request.url, {
    method: "POST",
    headers: gateHeaders,
    body: JSON.stringify({ action: "check", tool: "game-studio" })
  });
  const gateResponse = await handleKuroD1SecurityGate(gateRequest, env);
  const gate = await gateResponse.json().catch(() => null);
  if (!gateResponse.ok || gate?.allowed !== true) {
    return { response: json({ error: gate?.message || "KURO Security Gateでアクセスが拒否されました。" }, gateResponse.status || 403) };
  }

  let user;
  try {
    const response = await fetch(SUPABASE_URL + "/auth/v1/user", {
      method: "GET",
      headers: { authorization: "Bearer " + token, apikey: SUPABASE_KEY, accept: "application/json" },
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) return { response: json({ error: "ログイン状態を確認できません。再ログインしてください。" }, 401) };
    user = await response.json();
  } catch (_) {
    return { response: json({ error: "認証サーバーに接続できません。" }, 503) };
  }

  const userId = typeof user?.id === "string" ? user.id : "";
  if (!UUID_RE.test(userId) || user?.is_anonymous === true) {
    return { response: json({ error: "KUROアカウントでログインしてください。" }, 401) };
  }

  const adminDb = env?.KURO_ADMIN_DB;
  if (!adminDb) return { response: json({ error: "管理データベースに接続できません。" }, 503) };
  const admin = await adminDb.prepare(
    "SELECT user_id FROM admin_users WHERE user_id=? LIMIT 1"
  ).bind(userId).first();
  if (!admin) return { response: json({ error: "GAME STUDIOを利用する権限がありません。" }, 403) };

  const suspension = await readOwnAccountSuspension(token, userId);
  if (suspension) return { response: json({ error: "アカウントの利用が一時停止されています。" }, 403) };

  return { userId, token };
}

async function writeGameToD1(gameDb, codeDb, storeDb, row, source) {
  await writeKuroGameCodeToD1(codeDb, row, source);
  const metadataRow = {
    ...row,
    html_content: "",
    shared_js_content: "",
    extra_js_content: ""
  };
  await gameDb.prepare(UPSERT_SQL).bind(...serializeGameRow(metadataRow)).run();
  await storeDb.prepare(UPSERT_SQL).bind(...serializeGameRow(metadataRow)).run();
}

async function handlePublish(body, auth, env) {
  const gameDb = env?.KURO_GAME_DATA_DB;
  const codeDb = env?.KURO_GAME_CODE_DB;
  const storeDb = env?.KURO_STORE_DB;
  if (!gameDb || !codeDb || !storeDb) return json({ error: "Cloudflare D1に接続できません。" }, 503);

  const id = body.id ? String(body.id) : crypto.randomUUID();
  if (!UUID_RE.test(id)) return json({ error: "ゲームIDが正しくありません。" }, 400);
  const existing = await gameDb.prepare(
    "SELECT * FROM game_studio_games WHERE id=? AND owner_id=? LIMIT 1"
  ).bind(id, auth.userId).first();
  if (body.id && !existing) return json({ error: "作品が見つからないか、編集権限がありません。" }, 404);

  const slug = cleanText(body.slug, 48).toLowerCase();
  const title = cleanText(body.title, 100);
  const description = cleanText(body.description, 500);
  const category = cleanText(body.category, 40, "other") || "other";
  const categories = parseArray(body.categories).filter((v) => typeof v === "string").slice(0, 12).map((v) => v.trim().slice(0, 40)).filter(Boolean);
  const html = typeof body.html_content === "string" ? body.html_content : "";
  const sharedJs = typeof body.shared_js_content === "string" ? body.shared_js_content : "";
  const extraJs = typeof body.extra_js_content === "string" ? body.extra_js_content : "";
  const icon = cleanText(body.icon, 450000, "🎮") || "🎮";

  if (!SLUG_RE.test(slug) || !title || !categories.length) {
    return json({ error: "タイトル・URL用ID・ジャンルを確認してください。" }, 400);
  }
  if (!html.trim()) return json({ error: "HTMLソースが空です。" }, 400);
  if (html.length > 1_000_000 || sharedJs.length > SOURCE_LIMIT || extraJs.length > SOURCE_LIMIT || icon.length > 450000) {
    return json({ error: "ゲーム素材が上限を超えています。" }, 413);
  }

  const duplicate = await gameDb.prepare(
    "SELECT id FROM game_studio_games WHERE slug=? AND id<>? LIMIT 1"
  ).bind(slug, id).first();
  if (duplicate) return json({ error: "このURL用IDは既に使われています。" }, 409);

  const now = new Date().toISOString();
  const aliases = parseArray(body.search_aliases).slice(0, 6).map((value) => typeof value === "string" ? value.slice(0, 300) : null);
  const row = {
    id,
    owner_id: auth.userId,
    slug,
    title,
    description,
    category,
    icon,
    html_content: html,
    status: "published",
    created_at: existing?.created_at || now,
    updated_at: now,
    published_at: existing?.published_at || now,
    tag_text: cleanText(body.tag_text, 18),
    categories: JSON.stringify(categories),
    tag_style: cleanText(body.tag_style, 32, "classic") || "classic",
    tag_color: safeColor(body.tag_color, "#ffffff"),
    tag_text_color: safeColor(body.tag_text_color, "#df6547"),
    search_aliases: JSON.stringify(aliases),
    search_only: Number(existing?.search_only || 0),
    shared_js_content: sharedJs,
    extra_js_content: extraJs
  };

  await writeGameToD1(gameDb, codeDb, storeDb, row, "studio-publish");
  return json({ data: { id, slug, updated_at: now }, source: "cloudflare-d1" });
}

async function handleSave(body, auth, env) {
  const gameDb = env?.KURO_GAME_DATA_DB;
  const codeDb = env?.KURO_GAME_CODE_DB;
  const storeDb = env?.KURO_STORE_DB;
  if (!gameDb || !codeDb || !storeDb) return json({ error: "Cloudflare D1に接続できません。" }, 503);
  const id = String(body.id || "");
  if (!UUID_RE.test(id)) return json({ error: "ゲームIDが正しくありません。" }, 400);
  const existing = await gameDb.prepare(
    "SELECT * FROM game_studio_games WHERE id=? AND owner_id=? LIMIT 1"
  ).bind(id, auth.userId).first();
  if (!existing) return json({ error: "作品が見つからないか、編集権限がありません。" }, 404);

  const html = typeof body.html_content === "string" ? body.html_content : "";
  const sharedJs = typeof body.shared_js_content === "string" ? body.shared_js_content : "";
  const extraJs = typeof body.extra_js_content === "string" ? body.extra_js_content : "";
  if (!html.trim()) return json({ error: "HTMLソースが空です。" }, 400);
  if (html.length > 1_000_000 || sharedJs.length > SOURCE_LIMIT || extraJs.length > SOURCE_LIMIT) {
    return json({ error: "ゲームソースが上限を超えています。" }, 413);
  }

  const now = new Date().toISOString();
  const row = { ...existing, html_content: html, shared_js_content: sharedJs, extra_js_content: extraJs, updated_at: now };
  await writeGameToD1(gameDb, codeDb, storeDb, row, "studio-save");
  return json({ data: { id, updated_at: now }, source: "cloudflare-d1" });
}

async function handleDelete(body, auth, env) {
  const gameDb = env?.KURO_GAME_DATA_DB;
  const codeDb = env?.KURO_GAME_CODE_DB;
  const storeDb = env?.KURO_STORE_DB;
  if (!gameDb || !codeDb || !storeDb) return json({ error: "Cloudflare D1に接続できません。" }, 503);
  const id = String(body.id || "");
  if (!UUID_RE.test(id)) return json({ error: "ゲームIDが正しくありません。" }, 400);
  const existing = await gameDb.prepare(
    "SELECT id FROM game_studio_games WHERE id=? AND owner_id=? LIMIT 1"
  ).bind(id, auth.userId).first();
  if (!existing) return json({ error: "作品が見つからないか、編集権限がありません。" }, 404);

  await codeDb.prepare("DELETE FROM game_code WHERE game_id=?").bind(id).run();
  await gameDb.prepare("DELETE FROM game_studio_games WHERE id=? AND owner_id=?").bind(id, auth.userId).run();
  await storeDb.prepare("DELETE FROM game_studio_games WHERE id=? AND owner_id=?").bind(id, auth.userId).run();
  return json({ data: { id }, source: "cloudflare-d1" });
}


function encodeStudioBase64(value) {
  const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + 0x8000, bytes.length)));
  }
  return btoa(binary);
}

function decodeStudioBase64(value) {
  const binary = atob(String(value || ""));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

async function encryptStudioProject(value, env) {
  const key = env?.KURO_STUDIO_PROJECT_KEY;
  if (!key) throw new Error("KURO Studio project encryption key is unavailable.");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode(JSON.stringify(value));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plaintext);
  return JSON.stringify({
    schemaVersion: 1,
    algorithm: "AES-GCM",
    iv: encodeStudioBase64(iv),
    ciphertext: encodeStudioBase64(ciphertext)
  });
}

async function decryptStudioProject(value, env) {
  const key = env?.KURO_STUDIO_PROJECT_KEY;
  if (!key) throw new Error("KURO Studio project encryption key is unavailable.");
  let record;
  try { record = JSON.parse(String(value || "")); } catch (_) { throw new Error("Invalid encrypted project backup."); }
  if (!record || record.schemaVersion !== 1 || record.algorithm !== "AES-GCM" ||
      typeof record.iv !== "string" || typeof record.ciphertext !== "string") {
    throw new Error("Unsupported encrypted project backup.");
  }
  const plaintext = await crypto.subtle.decrypt({
    name: "AES-GCM",
    iv: decodeStudioBase64(record.iv)
  }, key, decodeStudioBase64(record.ciphertext));
  return JSON.parse(new TextDecoder().decode(plaintext));
}

async function studioProjectOwnerHash(ownerId) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(ownerId)));
  return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

async function readStudioProjectGitHubBackup(ownerId, projectId, env) {
  const ownerHash = await studioProjectOwnerHash(ownerId);
  const url = "https://raw.githubusercontent.com/kurogamesmaker/kuro_lab/main/game-source/studio-projects/" +
    ownerHash + "/" + encodeURIComponent(projectId) + ".json";
  const response = await fetch(url, {
    headers: { accept: "application/json", "cache-control": "no-cache" },
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) return null;
  const encrypted = await response.text();
  if (new TextEncoder().encode(encrypted).byteLength > 5_000_000) return null;
  const payload = await decryptStudioProject(encrypted, env);
  if (!payload || payload.schemaVersion !== 1 || payload.ownerId !== ownerId ||
      !payload.project || payload.project.id !== projectId) {
    throw new Error("GitHub project backup ownership validation failed.");
  }
  return payload.project;
}

export function buildStudioProjectListPayload(rows) {
  const active = [];
  const deletedIds = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const id = String(row?.id || "");
    if (!id) continue;
    if (row.deleted_at) {
      deletedIds.push(id);
      continue;
    }
    active.push({
      id,
      name: String(row.name || "無題のプロジェクト"),
      type: String(row.project_type || "blank"),
      createdAt: Date.parse(String(row.created_at || "")) || 0,
      updatedAt: Date.parse(String(row.updated_at || "")) || 0,
      source: "cloudflare-d1"
    });
  }
  return { data: active, deletedIds, source: "cloudflare-d1" };
}

async function handleStudioProjectList(body, auth, env) {
  const database = env?.KURO_GAME_CODE_DB;
  if (!database) return json({ error: "Cloudflare D1に接続できません。" }, 503);
  const [activeResult, deletedResult] = await Promise.all([
    database.prepare(
      "SELECT id,name,project_type,created_at,updated_at,NULL AS deleted_at " +
      "FROM game_studio_projects WHERE owner_id=? AND deleted_at IS NULL " +
      "ORDER BY updated_at DESC LIMIT 200"
    ).bind(auth.userId).all(),
    database.prepare(
      "SELECT id,deleted_at FROM game_studio_projects WHERE owner_id=? AND deleted_at IS NOT NULL " +
      "ORDER BY updated_at DESC LIMIT 500"
    ).bind(auth.userId).all()
  ]);
  return json(buildStudioProjectListPayload([
    ...(Array.isArray(activeResult?.results) ? activeResult.results : []),
    ...(Array.isArray(deletedResult?.results) ? deletedResult.results : [])
  ]));
}

async function handleStudioProjectGet(body, auth, env) {
  const database = env?.KURO_GAME_CODE_DB;
  if (!database) return json({ error: "Cloudflare D1に接続できません。" }, 503);
  const id = String(body.id || "");
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/.test(id)) return json({ error: "プロジェクトIDが正しくありません。" }, 400);

  const row = await database.prepare(
    "SELECT encrypted_payload,deleted_at FROM game_studio_projects WHERE owner_id=? AND id=? LIMIT 1"
  ).bind(auth.userId, id).first();

  if (row?.deleted_at) return json({ error: "project_deleted" }, 410);

  let payload;
  if (row) {
    payload = await decryptStudioProject(row.encrypted_payload, env);
    if (payload?.schemaVersion !== 1 || payload.ownerId !== auth.userId ||
        !payload.project || payload.project.id !== id) {
      return json({ error: "保存データの所有者または形式を確認できません。" }, 409);
    }
  } else {
    const restored = await readStudioProjectGitHubBackup(auth.userId, id, env);
    if (!restored) return json({ error: "project_not_found" }, 404);
    payload = { schemaVersion: 1, ownerId: auth.userId, project: restored };
    const now = new Date().toISOString();
    const encrypted = await encryptStudioProject(payload, env);
    await database.prepare(
      "INSERT INTO game_studio_projects " +
      "(id,owner_id,name,project_type,encrypted_payload,created_at,updated_at,deleted_at) " +
      "VALUES (?,?,?,?,?,?,?,NULL) " +
      "ON CONFLICT(owner_id,id) DO UPDATE SET name=excluded.name,project_type=excluded.project_type," +
      "encrypted_payload=excluded.encrypted_payload,updated_at=excluded.updated_at,deleted_at=NULL"
    ).bind(
      id, auth.userId, cleanText(restored.name, 100, "無題のプロジェクト"),
      cleanText(restored.type, 40, "blank"), encrypted,
      new Date(Number(restored.createdAt) || Date.now()).toISOString(),
      new Date(Number(restored.updatedAt) || Date.now()).toISOString()
    ).run();
  }
  return json({ data: payload.project, source: row ? "cloudflare-d1" : "github-backup-restored" });
}

async function handleStudioProjectSave(body, auth, env) {
  const database = env?.KURO_GAME_CODE_DB;
  if (!database) return json({ error: "Cloudflare D1に接続できません。" }, 503);
  const project = body.project;
  if (!project || typeof project !== "object" || Array.isArray(project)) {
    return json({ error: "プロジェクトデータが正しくありません。" }, 400);
  }
  const id = String(project.id || "");
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/.test(id)) return json({ error: "プロジェクトIDが正しくありません。" }, 400);

  const projectText = JSON.stringify(project);
  const projectBytes = new TextEncoder().encode(projectText).byteLength;
  if (projectBytes > 2_700_000) return json({ error: "プロジェクトが大きすぎます（上限2.7MB）。" }, 413);

  const now = new Date().toISOString();
  const existing = await database.prepare(
    "SELECT created_at,deleted_at FROM game_studio_projects WHERE owner_id=? AND id=? LIMIT 1"
  ).bind(auth.userId, id).first();
  if (existing?.deleted_at) return json({ error: "project_deleted" }, 410);
  const encrypted = await encryptStudioProject({
    schemaVersion: 1,
    ownerId: auth.userId,
    project
  }, env);
  await database.prepare(
    "INSERT INTO game_studio_projects " +
    "(id,owner_id,name,project_type,encrypted_payload,created_at,updated_at,deleted_at) " +
    "VALUES (?,?,?,?,?,?,?,NULL) " +
    "ON CONFLICT(owner_id,id) DO UPDATE SET name=excluded.name,project_type=excluded.project_type," +
    "encrypted_payload=excluded.encrypted_payload,updated_at=excluded.updated_at,deleted_at=NULL"
  ).bind(
    id,
    auth.userId,
    cleanText(project.name, 100, "無題のプロジェクト"),
    cleanText(project.type, 40, "blank"),
    encrypted,
    existing?.created_at || now,
    now
  ).run();

  return json({
    data: {
      id,
      name: cleanText(project.name, 100, "無題のプロジェクト"),
      type: cleanText(project.type, 40, "blank"),
      updated_at: now
    },
    source: "cloudflare-d1",
    githubSync: "pending"
  });
}

async function handleStudioProjectDelete(body, auth, env) {
  const database = env?.KURO_GAME_CODE_DB;
  if (!database) return json({ error: "Cloudflare D1に接続できません。" }, 503);
  const id = String(body.id || "");
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/.test(id)) return json({ error: "プロジェクトIDが正しくありません。" }, 400);
  const now = new Date().toISOString();
  const result = await database.prepare(
    "UPDATE game_studio_projects SET encrypted_payload='',deleted_at=?,updated_at=? " +
    "WHERE owner_id=? AND id=? AND deleted_at IS NULL"
  ).bind(now, now, auth.userId, id).run();
  if (Number(result?.meta?.changes || 0) < 1) {
    return json({ error: "プロジェクトが見つかりません。" }, 404);
  }
  return json({ data: { id }, source: "cloudflare-d1", githubSync: "pending" });
}

export async function handleKuroD1Studio(request, env) {
  if (request.method === "OPTIONS") return new Response(null, { status: 204 });
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const declaredLength = Number(request.headers.get("content-length") || 0);
  if (Number.isFinite(declaredLength) && declaredLength > 3_600_000) {
    return json({ error: "ゲームソースが大きすぎます。" }, 413);
  }

  let body;
  try {
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > 3_600_000) return json({ error: "ゲームソースが大きすぎます。" }, 413);
    body = raw ? JSON.parse(raw) : null;
  } catch (_) {
    return json({ error: "リクエスト形式が正しくありません。" }, 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "リクエスト形式が正しくありません。" }, 400);

  try {
    const auth = await authorizeStudio(request, env);
    if (auth.response) return auth.response;
    const gameDb = env?.KURO_GAME_DATA_DB;
    const codeDb = env?.KURO_GAME_CODE_DB;
    if (!gameDb || !codeDb) return json({ error: "Cloudflare D1に接続できません。" }, 503);
    const action = String(body.action || "");

    if (action === "list") {
      const result = await gameDb.prepare(
        "SELECT id,slug,title,description,category,icon,status,updated_at FROM game_studio_games WHERE owner_id=? ORDER BY updated_at DESC LIMIT 100"
      ).bind(auth.userId).all();
      return json({ data: result?.results || [], source: "cloudflare-d1" });
    }

    if (action === "get") {
      const id = String(body.id || "");
      if (!UUID_RE.test(id)) return json({ error: "ゲームIDが正しくありません。" }, 400);
      const row = await gameDb.prepare(
        "SELECT * FROM game_studio_games WHERE id=? AND owner_id=? LIMIT 1"
      ).bind(id, auth.userId).first();
      if (!row) return json({ error: "作品が見つからないか、編集権限がありません。" }, 404);
      const code = await codeDb.prepare(
        "SELECT html_content,shared_js_content,extra_js_content FROM game_code WHERE game_id=? LIMIT 1"
      ).bind(id).first();
      return json({ data: studioView({ ...row, ...(code || {}) }), source: "cloudflare-d1" });
    }

    if (action === "project_list") return await handleStudioProjectList(body, auth, env);
    if (action === "project_get") return await handleStudioProjectGet(body, auth, env);
    if (action === "project_save") return await handleStudioProjectSave(body, auth, env);
    if (action === "project_delete") return await handleStudioProjectDelete(body, auth, env);

    if (action === "publish") return await handlePublish(body, auth, env);
    if (action === "save") return await handleSave(body, auth, env);
    if (action === "delete") return await handleDelete(body, auth, env);
    return json({ error: "Studio操作が正しくありません。" }, 400);
  } catch (error) {
    console.error("KURO D1 Studio endpoint failed", error?.message || error);
    return json({ error: "Studioデータを処理できませんでした。" }, 503);
  }
}


const KURO_GAME_SETTINGS_DEFAULTS = Object.freeze({
  ranking: false,
  cloudSave: false,
  multiplayer: false,
  rankingShowcase: false
});

const KURO_KNOWN_RANKING_MODES = Object.freeze({
  "faa155cb-2143-4361-9a96-dc759d334e46": ["wins-online", "wins-solo"],
  "2dbd6773-2684-4f00-973e-c46acbc348e7": ["normal", "vanish", "gobble", "reverse"],
  "2eb37847-1b7e-43e4-ad98-901d5b830ac4": ["wins-bot", "wins-online"],
  "903a4c45-37bb-4a4b-a259-a5a8245de998": ["werewolf_villager_wins", "werewolf_wolf_wins"],
  "79c9921a-d57a-45b1-8271-1ee7042801dc": ["easy", "normal", "hard"],
  "bb466662-5423-48e6-bbcc-d19da50ba818": ["number-time-easy", "number-time-normal", "number-time-hard", "number-time-expert", "number-time-master", "number-time-legend"],
  "5c1e658b-f6d3-412a-8b97-61d2c0457e95": [
    "normal_beginner","normal_intermediate","normal_advanced",
    "sudden_beginner","sudden_intermediate","sudden_advanced",
    "endless_beginner","endless_intermediate","endless_advanced"
  ]
});
const KURO_D1_WIN_COUNT_RANKING_GAMES = new Set([
  "2eb37847-1b7e-43e4-ad98-901d5b830ac4",
  "903a4c45-37bb-4a4b-a259-a5a8245de998"
]);

export function normalizeKuroGameSettingsFeatures(value) {
  let source = value;
  if (typeof source === "string") {
    try { source = JSON.parse(source); } catch (_) { source = {}; }
  }
  if (!source || typeof source !== "object" || Array.isArray(source)) source = {};
  return { ...KURO_GAME_SETTINGS_DEFAULTS, ...source };
}

export function sanitizeKuroRankingShowcaseConfig(value) {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const rawModes = source.modes && typeof source.modes === "object" && !Array.isArray(source.modes)
    ? source.modes : {};
  const modes = {};
  for (const [mode, rawSetting] of Object.entries(rawModes).slice(0, 80)) {
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(mode) || !rawSetting || typeof rawSetting !== "object" || Array.isArray(rawSetting)) continue;
    const label = typeof rawSetting.label === "string" ? rawSetting.label.trim().slice(0, 64) : "";
    const scoreSuffix = typeof rawSetting.scoreSuffix === "string" ? rawSetting.scoreSuffix.trim().slice(0, 10) : null;
    const rawOrder = Number(rawSetting.order);
    const order = Number.isFinite(rawOrder) ? Math.max(0, Math.min(79, Math.floor(rawOrder))) : 79;
    modes[mode] = { enabled: rawSetting.enabled !== false, label, scoreSuffix, order };
  }
  return { modes };
}

export async function readKuroD1LeaderboardModes(database, gameId, features) {
  const knownModes = KURO_KNOWN_RANKING_MODES[gameId];
  if (KURO_D1_WIN_COUNT_RANKING_GAMES.has(gameId)) {
    const modes = knownModes ? [...knownModes] : ["default"];
    return {
      modes,
      modeMetrics: Object.fromEntries(modes.map((mode) => [mode, "wins"])),
      showcaseConfig: sanitizeKuroRankingShowcaseConfig(features?.rankingShowcaseConfig),
      source: "cloudflare-d1"
    };
  }

  const [aggregateResult, scoreResult] = await Promise.all([
    database.prepare(
      "SELECT mode,metric,metadata FROM kuro_game_user_stats WHERE game_id=? LIMIT 5000"
    ).bind(gameId).all(),
    database.prepare(
      "SELECT mode FROM game_scores WHERE game_id=? LIMIT 5000"
    ).bind(gameId).all()
  ]);
  const aggregateRows = Array.isArray(aggregateResult?.results) ? aggregateResult.results : [];
  const scoreRows = Array.isArray(scoreResult?.results) ? scoreResult.results : [];
  const isVisibleAggregate = (row) => {
    let metadata = row?.metadata;
    if (typeof metadata === "string") {
      try { metadata = JSON.parse(metadata); } catch (_) { metadata = {}; }
    }
    return metadata?.internalRankingMode !== true;
  };
  const modes = knownModes ? [...knownModes] : Array.from(new Set([
    ...scoreRows.map((row) => row.mode),
    ...aggregateRows.filter(isVisibleAggregate).map((row) => row.mode)
  ].filter((mode) => typeof mode === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(mode)))).sort();
  const modeMetrics = {};
  for (const mode of modes) {
    const metrics = Array.from(new Set(aggregateRows
      .filter((row) => row.mode === mode && isVisibleAggregate(row))
      .map((row) => String(row.metric || "score"))));
    if (metrics.length === 1) modeMetrics[mode] = metrics[0];
  }
  return {
    modes: modes.length ? modes : ["default"],
    modeMetrics,
    showcaseConfig: sanitizeKuroRankingShowcaseConfig(features?.rankingShowcaseConfig),
    source: "cloudflare-d1"
  };
}

async function readKuroD1GameSettings(env, gameId) {
  const gameDb = env?.KURO_GAME_DATA_DB;
  const onlineDb = env?.KURO_GAME_ONLINE_DB;
  if (!gameDb || !onlineDb) throw new Error("Cloudflare D1 settings databases are unavailable.");
  const game = await gameDb.prepare(
    "SELECT id,owner_id,title,slug,status FROM game_studio_games WHERE id=? LIMIT 1"
  ).bind(gameId).first();
  if (!game) return { game: null, features: { ...KURO_GAME_SETTINGS_DEFAULTS }, updatedAt: null };
  const setting = await onlineDb.prepare(
    "SELECT features,created_at,updated_at FROM game_online_settings WHERE game_id=? LIMIT 1"
  ).bind(gameId).first();
  return {
    game,
    features: normalizeKuroGameSettingsFeatures(setting?.features),
    updatedAt: setting?.updated_at || null,
    createdAt: setting?.created_at || new Date().toISOString()
  };
}

async function writeKuroD1GameSettings(env, gameId, features, updatedAt, createdAt) {
  const onlineDb = env?.KURO_GAME_ONLINE_DB;
  const gameDb = env?.KURO_GAME_DATA_DB;
  const storeDb = env?.KURO_STORE_DB;
  if (!onlineDb || !gameDb || !storeDb) throw new Error("Cloudflare D1 settings databases are unavailable.");
  const sql = `INSERT INTO game_online_settings (game_id,features,created_at,updated_at)
    VALUES (?,?,?,?)
    ON CONFLICT(game_id) DO UPDATE SET features=excluded.features,updated_at=excluded.updated_at`;
  const values = [gameId, JSON.stringify(features), createdAt, updatedAt];

  // GAME ONLINE is authoritative. The two other databases are kept as mirrors
  // because legacy readers and store/catalog integrations still consume them.
  await onlineDb.prepare(sql).bind(...values).run();
  const mirrors = await Promise.allSettled([
    gameDb.prepare(sql).bind(...values).run(),
    storeDb.prepare(sql).bind(...values).run()
  ]);
  return {
    replicaSyncPending: mirrors.some((result) => result.status === "rejected"),
    replicaErrors: mirrors.filter((result) => result.status === "rejected")
      .map((result) => String(result.reason?.message || "D1 replica write failed").slice(0, 180))
  };
}

export async function handleKuroD1GameSettings(request, env) {
  const url = new URL(request.url);
  if (request.method === "OPTIONS") return new Response(null, { status: 204 });
  if (request.method === "GET") {
    const gameId = url.searchParams.get("gameId") || "";
    if (!UUID_RE.test(gameId)) return json({ error: "ゲームIDが正しくありません。" }, 400);
    try {
      const state = await readKuroD1GameSettings(env, gameId);
      if (!state.game || state.game.status !== "published") return json({ error: "game_not_published" }, 404);
      const ranking = state.features.ranking === true
        ? await readKuroD1LeaderboardModes(env.KURO_GAME_DATA_DB, gameId, state.features)
        : { modes: [], modeMetrics: {}, showcaseConfig: sanitizeKuroRankingShowcaseConfig(state.features.rankingShowcaseConfig), source: "cloudflare-d1" };
      return json({
        features: state.features,
        modes: ranking.modes,
        modeMetrics: ranking.modeMetrics,
        showcaseConfig: ranking.showcaseConfig,
        levels: [],
        cpuDifficulties: [],
        updatedAt: state.updatedAt,
        source: "cloudflare-d1"
      });
    } catch (error) {
      console.error("KURO D1 public game settings read failed", error?.message || error);
      return json({ error: "game_settings_unavailable" }, 503);
    }
  }
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);

  let body;
  try {
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > 16000) return json({ error: "設定データが大きすぎます。" }, 413);
    body = raw ? JSON.parse(raw) : null;
  } catch (_) {
    return json({ error: "リクエスト形式が正しくありません。" }, 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "リクエスト形式が正しくありません。" }, 400);

  try {
    const auth = await authorizeStudio(request, env);
    if (auth.response) return auth.response;
    const gameId = String(body.gameId || "");
    if (!UUID_RE.test(gameId)) return json({ error: "ゲームIDが正しくありません。" }, 400);
    const state = await readKuroD1GameSettings(env, gameId);
    if (!state.game) return json({ error: "ゲームが見つかりません。" }, 404);
    if (state.game.owner_id !== auth.userId) return json({ error: "この作品を変更する権限がありません。" }, 403);

    const action = String(body.action || "");
    if (action === "settings_get") {
      return json({
        game: { id: state.game.id, title: state.game.title, slug: state.game.slug, status: state.game.status },
        features: state.features,
        updatedAt: state.updatedAt,
        source: "cloudflare-d1"
      });
    }

    if (action === "leaderboard_modes") {
      if (state.game.status !== "published") return json({ error: "このゲームは現在公開されていません。" }, 404);
      if (state.features.ranking !== true) return json({ error: "ランキング機能が有効になっていません。" }, 403);
      const result = await readKuroD1LeaderboardModes(env.KURO_GAME_DATA_DB, gameId, state.features);
      return json(result);
    }

    let nextFeatures = { ...state.features };
    let updatedAt = new Date().toISOString();
    let changed = false;

    if (action === "settings_update") {
      const incoming = body.features && typeof body.features === "object" && !Array.isArray(body.features)
        ? body.features : {};
      for (const key of ["ranking", "cloudSave", "multiplayer", "rankingShowcase"]) {
        if (typeof incoming[key] !== "boolean") continue;
        if (key === "rankingShowcase" && incoming[key] === true) {
          if (state.game.status !== "published") {
            return json({ error: "ゲームを公開してからランキング欄への掲載を選択してください。" }, 400);
          }
          if (nextFeatures.ranking !== true) {
            return json({ error: "先にランキング機能を有効にしてください。" }, 400);
          }
        }
        nextFeatures[key] = incoming[key];
        changed = true;
      }
      if (incoming.ranking === false && nextFeatures.rankingShowcase === true) {
        nextFeatures.rankingShowcase = false;
        changed = true;
      }
      if (!changed) return json({ error: "変更する機能を指定してください。" }, 400);
    } else if (action === "ranking_showcase_config_update") {
      if (state.game.status !== "published") return json({ error: "ゲームを公開してから設定してください。" }, 404);
      if (state.features.ranking !== true) return json({ error: "ランキング機能が有効になっていません。" }, 403);
      nextFeatures.rankingShowcaseConfig = sanitizeKuroRankingShowcaseConfig(body.config);
      changed = true;
    } else {
      return json({ error: "オンライン設定の操作が正しくありません。" }, 400);
    }

    const sync = await writeKuroD1GameSettings(
      env, gameId, nextFeatures, updatedAt, state.createdAt || updatedAt
    );
    return json({
      ok: true,
      features: nextFeatures,
      showcaseConfig: action === "ranking_showcase_config_update" ? nextFeatures.rankingShowcaseConfig : undefined,
      updatedAt,
      source: "cloudflare-d1",
      replicaSyncPending: sync.replicaSyncPending,
      replicaErrors: sync.replicaErrors
    });
  } catch (error) {
    console.error("KURO D1 game settings endpoint failed", error?.message || error);
    return json({ error: "オンライン設定を保存できませんでした。" }, 503);
  }
}
