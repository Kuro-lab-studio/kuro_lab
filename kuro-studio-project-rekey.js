// One-time encrypted KURO Studio backup handoff from the legacy account to KuroGame.
// The legacy AES key never leaves the legacy Worker. Project payloads cross HTTPS and
// are encrypted with the new account's AES-GCM key before they are persisted.
const TARGET_URL = "https://api.kurogame.cc.cd/api/kuro-d1/studio-migration-import";
const MAX_ROWS = 500;
const MAX_TRANSFER_BYTES = 10 * 1024 * 1024;

function decodeBase64(value) {
  const binary = atob(String(value || ""));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function decryptProjectBackup(value, key) {
  if (!key) throw new Error("Legacy Studio project key is unavailable.");
  let record;
  try { record = JSON.parse(String(value || "")); }
  catch (_) { throw new Error("Legacy Studio backup contains invalid encrypted JSON."); }
  if (record?.schemaVersion !== 1 || record?.algorithm !== "AES-GCM" ||
      typeof record.iv !== "string" || typeof record.ciphertext !== "string") {
    throw new Error("Legacy Studio backup has an unsupported encryption format.");
  }
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: decodeBase64(record.iv) },
    key,
    decodeBase64(record.ciphertext)
  );
  return JSON.parse(new TextDecoder().decode(plaintext));
}

export async function runKuroStudioProjectRekey(env) {
  const token = String(env?.KURO_STUDIO_MIGRATION_TOKEN || "");
  const database = env?.KURO_GAME_CODE_DB;
  const oldKey = env?.KURO_STUDIO_PROJECT_KEY;
  if (!token || !database || !oldKey) return { skipped: true, reason: "migration_secrets_or_db_missing" };

  await database.prepare(`
    CREATE TABLE IF NOT EXISTS __kuro_studio_rekey_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      status TEXT NOT NULL DEFAULT 'pending',
      row_count INTEGER NOT NULL DEFAULT 0,
      started_at TEXT,
      completed_at TEXT,
      updated_at TEXT NOT NULL,
      last_error TEXT
    )
  `).run();

  const now = new Date().toISOString();
  await database.prepare(
    "INSERT OR IGNORE INTO __kuro_studio_rekey_state (id,status,row_count,updated_at) VALUES (1,'pending',0,?)"
  ).bind(now).run();
  const state = await database.prepare(
    "SELECT status,updated_at,row_count FROM __kuro_studio_rekey_state WHERE id=1"
  ).first();
  if (state?.status === "completed") {
    return { skipped: true, reason: "already_completed", count: Number(state.row_count) || 0 };
  }

  const staleBefore = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  const lock = await database.prepare(
    "UPDATE __kuro_studio_rekey_state SET status='running',started_at=?,updated_at=?,last_error=NULL " +
    "WHERE id=1 AND (status='pending' OR (status='running' AND updated_at<?))"
  ).bind(now, now, staleBefore).run();
  if (Number(lock?.meta?.changes || 0) !== 1) {
    return { skipped: true, reason: "another_migration_run_is_active" };
  }

  try {
    const result = await database.prepare(
      "SELECT id,owner_id,name,project_type,encrypted_payload,created_at,updated_at,deleted_at " +
      "FROM game_studio_projects ORDER BY owner_id,id LIMIT " + MAX_ROWS
    ).all();
    const records = Array.isArray(result?.results) ? result.results : [];
    if (records.length >= MAX_ROWS) throw new Error("Studio backup row count reached the migration safety limit.");

    const rows = [];
    for (const row of records) {
      const id = String(row.id || "");
      const ownerId = String(row.owner_id || "");
      if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/.test(id) ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(ownerId)) {
        throw new Error("Studio backup row has an invalid owner or project ID.");
      }
      const encryptedPayload = String(row.encrypted_payload || "");
      // Deleted projects intentionally have no encrypted payload; keep their
      // existing tombstone metadata in the destination and skip decryption.
      if (!encryptedPayload.trim()) {
        if (row.deleted_at != null) continue;
        throw new Error("Active Studio backup row is missing its encrypted project payload: " + id + ".");
      }
      const payload = await decryptProjectBackup(encryptedPayload, oldKey);
      if (payload?.schemaVersion !== 1 || payload.ownerId !== ownerId ||
          !payload.project || payload.project.id !== id) {
        throw new Error("Studio backup owner/project validation failed for " + id + ".");
      }
      rows.push({
        id,
        ownerId,
        name: String(row.name || "無題のプロジェクト"),
        projectType: String(row.project_type || "blank"),
        project: payload.project,
        createdAt: String(row.created_at || now),
        updatedAt: String(row.updated_at || now),
        deletedAt: row.deleted_at == null ? null : String(row.deleted_at)
      });
    }

    const requestBody = JSON.stringify({ rows });
    if (new TextEncoder().encode(requestBody).byteLength > MAX_TRANSFER_BYTES) {
      throw new Error("Studio backup transfer exceeds the safe payload limit.");
    }
    const response = await fetch(TARGET_URL, {
      method: "POST",
      headers: {
        "Authorization": "Bearer " + token,
        "Content-Type": "application/json",
        "Accept": "application/json"
      },
      body: requestBody,
      signal: AbortSignal.timeout(25000)
    });
    const responseText = await response.text();
    let reply;
    try { reply = JSON.parse(responseText); } catch (_) { reply = null; }
    if (!response.ok || !reply?.ok || Number(reply.imported) !== rows.length) {
      throw new Error("KuroGame import failed (HTTP " + response.status + "): " +
        String(reply?.error || responseText || "invalid response").slice(0, 240));
    }

    const completedAt = new Date().toISOString();
    await database.prepare(
      "UPDATE __kuro_studio_rekey_state SET status='completed',row_count=?,completed_at=?,updated_at=?,last_error=NULL WHERE id=1"
    ).bind(rows.length, completedAt, completedAt).run();
    return { status: "completed", count: rows.length };
  } catch (error) {
    const message = String(error?.message || error).slice(0, 500);
    await database.prepare(
      "UPDATE __kuro_studio_rekey_state SET status='pending',updated_at=?,last_error=? WHERE id=1"
    ).bind(new Date().toISOString(), message).run();
    throw error;
  }
}
