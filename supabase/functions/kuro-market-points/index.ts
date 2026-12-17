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
    headers.set("Access-Control-Allow-Headers", "authorization, apikey, content-type, accept");
    headers.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  }
  return new Response(JSON.stringify(body), { status, headers });
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("Origin");
  if (req.method === "OPTIONS") return reply({ ok: true }, 200, origin);
  if (req.method !== "POST") return reply({ ok: false, error: "method_not_allowed" }, 405, origin);
  if (origin && !ALLOWED_ORIGINS.has(origin)) return reply({ ok: false, error: "origin_not_allowed" }, 403, origin);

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
