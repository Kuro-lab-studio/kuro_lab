import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.49.1";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
if (!SUPABASE_URL || !SERVICE_ROLE_KEY) {
  throw new Error("Supabase server environment is not configured.");
}

const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false }
});
const ALLOWED_ORIGINS = new Set([
  "https://kurolab.cc.cd",
  "https://www.kurolab.cc.cd",
  "https://admin.kurolab.cc.cd"
]);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function reply(body: Record<string, unknown>, status = 200, origin: string | null = null) {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Vary": "Origin"
  });
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Access-Control-Allow-Headers", "authorization, apikey, content-type, accept, x-kuro-worker-timestamp, x-kuro-worker-signature");
    headers.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  }
  return new Response(JSON.stringify(body), { status, headers });
}


async function verifyKuroWorkerRequest(req: Request, rawBody: string): Promise<boolean> {
  const timestamp = req.headers.get("x-kuro-worker-timestamp") || "";
  const signature = (req.headers.get("x-kuro-worker-signature") || "").toLowerCase();
  if (!/^\d{10}$/.test(timestamp) || !/^[0-9a-f]{64}$/.test(signature)) return false;
  const now = Math.floor(Date.now() / 1000);
  if (Math.abs(now - Number(timestamp)) > 300) return false;
  const secretResult = await admin.from("kuro_internal_worker_secrets")
    .select("secret").eq("name", "game-worker").maybeSingle();
  if (secretResult.error || !secretResult.data?.secret) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(String(secretResult.data.secret)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"]
  );
  const signatureBytes = new Uint8Array(signature.match(/.{2}/g)!.map(part => parseInt(part, 16)));
  return await crypto.subtle.verify(
    "HMAC",
    key,
    signatureBytes,
    new TextEncoder().encode(timestamp + ":" + rawBody)
  );
}

async function handleKuroWorkerPointAction(body: Record<string, unknown>, origin: string | null) {
  if (body.action === "worker_global_summary") {
    const [summaryResult, ledgerResult] = await Promise.all([
      admin.rpc("kuro_points_economy_summary"),
      admin.from("kurolab_point_ledger")
        .select("exchange_id,user_id,amount,balance_after,transaction_type,description,created_at,metadata")
        .order("created_at", { ascending: false })
        .limit(60)
    ]);
    if (summaryResult.error || ledgerResult.error) {
      console.error("KURO worker global point summary failed", summaryResult.error?.message || ledgerResult.error?.message);
      return reply({ ok: false, error: "point_summary_unavailable" }, 503, origin);
    }
    const totals = Array.isArray(summaryResult.data) ? summaryResult.data[0] : summaryResult.data;
    return reply({
      ok: true,
      summary: {
        total_balance: Number(totals?.total_balance ?? 0),
        total_issued: Number(totals?.total_issued ?? 0),
        total_spent: Number(totals?.total_spent ?? 0),
        funded_users: Number(totals?.funded_users ?? 0),
        transaction_count: Number(totals?.transaction_count ?? 0)
      },
      ledger: (ledgerResult.data ?? []).map((row: Record<string, unknown>) => {
        const metadata = row.metadata && typeof row.metadata === "object" ? row.metadata as Record<string, unknown> : {};
        return {
          id: row.exchange_id,
          user_id: row.user_id,
          amount: row.amount,
          balance_after: row.balance_after,
          transaction_type: row.transaction_type,
          description: row.description,
          created_at: row.created_at,
          source_game_id: metadata.sourceGameId ?? metadata.gameId ?? null,
          source_mode: metadata.sourceMode ?? metadata.mode ?? null
        };
      }),
      source: "supabase"
    }, 200, origin);
  }

  if (body.action === "worker_summary") {
    const userId = String(body.userId || "");
    if (!UUID_RE.test(userId)) return reply({ ok: false, error: "invalid_user" }, 400, origin);
    const result = await admin.from("kurolab_point_balances")
      .select("balance,updated_at").eq("user_id", userId).maybeSingle();
    if (result.error) return reply({ ok: false, error: "point_summary_unavailable" }, 503, origin);
    return reply({
      ok: true,
      userId,
      currency: "KC",
      balance: Number(result.data?.balance ?? 0),
      updatedAt: result.data?.updated_at ?? null,
      source: "supabase"
    }, 200, origin);
  }

  const userId = String(body.userId || "");
  const transactionId = String(body.transactionId || "");
  const delta = Number(body.delta);
  const transactionType = String(body.transactionType || "");
  const description = String(body.description || "").trim();
  const metadata = body.metadata === undefined ? {} : body.metadata;
  const allowedTypes = new Set([
    "game_reward", "level_reward", "game_spend", "store_purchase",
    "admin_adjustment", "game_reward_reversal"
  ]);
  if (!UUID_RE.test(userId) || !UUID_RE.test(transactionId) ||
      !Number.isSafeInteger(delta) || delta === 0 || Math.abs(delta) > 1000000 ||
      !allowedTypes.has(transactionType) || !description || description.length > 240 ||
      !metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return reply({ ok: false, error: "invalid_point_transaction" }, 400, origin);
  }

  const result = await admin.rpc("kuro_apply_point_transaction", {
    p_user_id: userId,
    p_transaction_id: transactionId,
    p_delta: delta,
    p_transaction_type: transactionType,
    p_description: description,
    p_metadata: metadata
  });
  if (result.error) {
    const message = String(result.error.message || "");
    if (message.includes("insufficient_points")) {
      return reply({ ok: false, error: "insufficient_points", code: "insufficient_points" }, 400, origin);
    }
    if (message.includes("point_transaction_conflict") || result.error.code === "23505") {
      return reply({ ok: false, error: "point_transaction_conflict", code: "point_transaction_conflict" }, 409, origin);
    }
    console.error("KURO worker point transaction RPC failed", result.error.message);
    return reply({ ok: false, error: "point_transaction_unavailable" }, 503, origin);
  }
  const row = Array.isArray(result.data) ? result.data[0] : result.data;
  if (!row || !Number.isSafeInteger(Number(row.balance))) {
    return reply({ ok: false, error: "invalid_point_result" }, 503, origin);
  }
  return reply({
    ok: true,
    userId,
    transactionId,
    balance: Number(row.balance),
    applied: row.applied === true,
    source: "supabase"
  }, 200, origin);
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("Origin");
  if (req.method === "OPTIONS") return reply({ ok: true }, 200, origin);
  if (req.method !== "POST") return reply({ ok: false, error: "method_not_allowed" }, 405, origin);
  if (origin && !ALLOWED_ORIGINS.has(origin)) return reply({ ok: false, error: "origin_not_allowed" }, 403, origin);

  let workerBody: Record<string, unknown> | null = null;
  let workerRawBody = "";
  try {
    workerRawBody = await req.clone().text();
    if (workerRawBody.length > 32768) return reply({ ok: false, error: "request_too_large" }, 413, origin);
    const parsedWorkerBody = JSON.parse(workerRawBody);
    if (parsedWorkerBody && typeof parsedWorkerBody === "object" && !Array.isArray(parsedWorkerBody)) {
      workerBody = parsedWorkerBody as Record<string, unknown>;
    }
  } catch (_) {
    return reply({ ok: false, error: "invalid_json" }, 400, origin);
  }

  if (workerBody && ["worker_transaction", "worker_summary"].includes(String(workerBody.action || ""))) {
    let verified = false;
    try { verified = await verifyKuroWorkerRequest(req, workerRawBody); }
    catch (error) {
      console.error("KURO worker request signature check failed", error);
      return reply({ ok: false, error: "worker_auth_unavailable" }, 503, origin);
    }
    if (!verified) return reply({ ok: false, error: "worker_unauthorized" }, 401, origin);
    try {
      return await handleKuroWorkerPointAction(workerBody, origin);
    } catch (error) {
      console.error("KURO worker point action failed", error);
      return reply({ ok: false, error: "worker_point_action_failed" }, 503, origin);
    }
  }

  const authorization = req.headers.get("Authorization") || "";
  const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() || "";
  if (!token || token.length > 8192) return reply({ ok: false, error: "unauthorized" }, 401, origin);

  let user;
  try {
    const result = await admin.auth.getUser(token);
    if (result.error || !result.data?.user || result.data.user.is_anonymous) {
      return reply({ ok: false, error: "unauthorized" }, 401, origin);
    }
    user = result.data.user;
  } catch (_) {
    return reply({ ok: false, error: "auth_unavailable" }, 503, origin);
  }

  let body: Record<string, unknown>;
  try {
    const parsed = await req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return reply({ ok: false, error: "invalid_body" }, 400, origin);
    }
    body = parsed as Record<string, unknown>;
  } catch (_) {
    return reply({ ok: false, error: "invalid_json" }, 400, origin);
  }

  if (body.action === "summary") {
    try {
      const [balanceResult, ledgerResult] = await Promise.all([
        admin.from("kurolab_point_balances")
          .select("balance,updated_at")
          .eq("user_id", user.id)
          .maybeSingle(),
        admin.from("kurolab_point_ledger")
          .select("id,exchange_id,amount,balance_after,transaction_type,description,created_at")
          .eq("user_id", user.id)
          .order("created_at", { ascending: false })
          .limit(30)
      ]);
      if (balanceResult.error || ledgerResult.error) {
        console.error("KURO market point summary query failed", balanceResult.error?.message, ledgerResult.error?.message);
        return reply({ ok: false, error: "point_summary_unavailable" }, 503, origin);
      }
      return reply({
        ok: true,
        currency: "KC",
        balance: Number(balanceResult.data?.balance ?? 0),
        updatedAt: balanceResult.data?.updated_at ?? null,
        transactions: ledgerResult.data ?? [],
        source: "supabase"
      }, 200, origin);
    } catch (error) {
      console.error("KURO market point summary failed", error);
      return reply({ ok: false, error: "point_summary_unavailable" }, 503, origin);
    }
  }

  if (body.action === "apply_exchange") {
    const exchangeId = String(body.exchangeId || "");
    const direction = String(body.direction || "");
    const pointsAmount = Number(body.pointsAmount);
    if (!UUID_RE.test(exchangeId) ||
        !["kc_to_kco", "kco_to_kc"].includes(direction) ||
        !Number.isSafeInteger(pointsAmount) ||
        pointsAmount < 1 || pointsAmount > 100000) {
      return reply({ ok: false, error: "invalid_exchange" }, 400, origin);
    }

    const delta = direction === "kc_to_kco" ? -pointsAmount : pointsAmount;
    try {
      const result = await admin.rpc("kuro_market_apply_point_exchange", {
        p_user_id: user.id,
        p_exchange_id: exchangeId,
        p_delta: delta
      });
      if (result.error) {
        const message = String(result.error.message || "");
        if (message.includes("insufficient_points")) {
          return reply({ ok: false, error: "ポイント残高が不足しています。", code: "insufficient_points" }, 400, origin);
        }
        if (message.includes("exchange_conflict") || result.error.code === "23505") {
          return reply({ ok: false, error: "この交換IDは別の取引で使用されています。", code: "exchange_conflict" }, 409, origin);
        }
        console.error("KURO market point exchange RPC failed", result.error.message);
        return reply({ ok: false, error: "ポイント交換を処理できませんでした。", code: "point_exchange_unavailable" }, 503, origin);
      }
      const row = Array.isArray(result.data) ? result.data[0] : result.data;
      if (!row || !Number.isSafeInteger(Number(row.balance))) {
        return reply({ ok: false, error: "ポイント残高の応答が不正です。", code: "invalid_point_result" }, 503, origin);
      }
      return reply({
        ok: true,
        exchangeId,
        balance: Number(row.balance),
        applied: row.applied === true,
        source: "supabase"
      }, 200, origin);
    } catch (error) {
      console.error("KURO market point exchange failed", error);
      return reply({ ok: false, error: "ポイント交換を処理できませんでした。", code: "point_exchange_unavailable" }, 503, origin);
    }
  }

  return reply({ ok: false, error: "unsupported_action" }, 400, origin);
});
