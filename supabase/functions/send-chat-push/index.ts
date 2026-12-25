import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workerCount = Math.min(Math.max(1, concurrency), items.length);
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await mapper(items[index], index);
    }
  }));
  return results;
}

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-supabase-api-version, x-requested-with, accept, accept-profile, content-profile, range",
  "Access-Control-Max-Age": "86400",
  "Vary": "Origin"
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" }
  });

const PUSH_D1_ENDPOINT = "https://kurolab.cc.cd/api/kuro-d1/push";

async function d1PushRequest(
  auth: string,
  body: Record<string, unknown>
): Promise<{ response: Response; payload: Record<string, unknown> | null }> {
  const response = await fetch(PUSH_D1_ENDPOINT, {
    method: "POST",
    headers: {
      "Authorization": auth,
      "Content-Type": "application/json",
      "Accept": "application/json"
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000)
  });
  const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
  return { response, payload };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const url = Deno.env.get("SUPABASE_URL");
  const anon = Deno.env.get("SUPABASE_ANON_KEY");
  const pub = Deno.env.get("VAPID_PUBLIC_KEY");
  const priv = Deno.env.get("VAPID_PRIVATE_KEY");
  const subject = Deno.env.get("VAPID_SUBJECT");

  const missing = [
    !url && "SUPABASE_URL",
    !anon && "SUPABASE_ANON_KEY",
    !pub && "VAPID_PUBLIC_KEY",
    !priv && "VAPID_PRIVATE_KEY",
    !subject && "VAPID_SUBJECT"
  ].filter(Boolean);
  if (missing.length) return json({ error: "Push configuration missing", missing }, 503);

  try {
    const auth = req.headers.get("Authorization");
    if (!auth || !/^Bearer\s+\S+/i.test(auth)) return json({ error: "Missing authorization" }, 401);

    // Confirm the caller's Supabase Auth session before forwarding the same user token to D1.
    const client = createClient(url!, anon!, { global: { headers: { Authorization: auth } } });
    const { data: { user }, error: authErr } = await client.auth.getUser();
    if (authErr || !user || user.is_anonymous) return json({ error: "Unauthorized" }, 401);

    let body: Record<string, unknown>;
    try {
      const parsed = await req.json();
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return json({ error: "Invalid JSON body" }, 400);
      }
      body = parsed as Record<string, unknown>;
    } catch {
      return json({ error: "Invalid JSON body" }, 400);
    }

    if (body.type === "test" && (typeof body.publicKey !== "string" || body.publicKey !== pub)) {
      return json({ error: "VAPID public key mismatch", publicKeyMatches: false }, 409);
    }

    let cursor: string | null = null;
    let registered = 0;
    let sent = 0;
    let failed = 0;
    let pruned = 0;
    let title = "KURO";
    let message = "新しい通知が届きました";
    let tag = "kuro-notification";
    let targetUrl = "/kurosns/";
    const failures: Array<{ statusCode?: number; message?: string }> = [];
    let firstPage = true;

    do {
      const { response: targetResponse, payload: targetPayload } = await d1PushRequest(auth, {
        action: "targets",
        event: body,
        ...(cursor ? { cursor } : {})
      });
      if (!targetResponse.ok || !targetPayload || targetPayload.success !== true) {
        const error = targetPayload?.error as Record<string, unknown> | undefined;
        const status = targetResponse.status >= 400 && targetResponse.status < 500 ? targetResponse.status : 502;
        return json({
          error: String(error?.message || "Cloudflare D1 could not resolve push targets"),
          code: String(error?.code || "D1_PUSH_TARGETS_FAILED"),
          upstreamStatus: targetResponse.status,
          partial: registered > 0,
          sent,
          registered,
          failed,
          pruned,
          failures,
          failuresTruncated: failed > failures.length
        }, status);
      }

      if (firstPage) {
        title = String(targetPayload.title || "KURO").slice(0, 80);
        message = String(targetPayload.message || "新しい通知が届きました").slice(0, 160);
        tag = String(targetPayload.tag || "kuro-notification").slice(0, 120);
        targetUrl = String(targetPayload.url || "/kurosns/");
        firstPage = false;
      }

      const subscriptions = Array.isArray(targetPayload.subscriptions)
        ? targetPayload.subscriptions.filter((row): row is Record<string, unknown> =>
            !!row && typeof row === "object" && typeof row.id === "string" &&
            typeof row.user_id === "string" && !!row.subscription && typeof row.subscription === "object")
        : [];

      if (subscriptions.length) {
        const results = await mapWithConcurrency(subscriptions, 20, async (row) => {
          try {
            await webpush.sendNotification(
              row.subscription as webpush.PushSubscription,
              JSON.stringify({ title, body: message, url: targetUrl, tag })
            );
            return { id: String(row.id), user_id: String(row.user_id), ok: true, statusCode: undefined, message: undefined, stale: false };
          } catch (error) {
            const code = (error as { statusCode?: number })?.statusCode;
            const failureMessage = String((error as Error)?.message || "push failed").slice(0, 180);
            console.warn("Web Push delivery failed", { statusCode: code, message: failureMessage });
            return {
              id: String(row.id),
              user_id: String(row.user_id),
              ok: false,
              statusCode: code,
              message: failureMessage,
              stale: code === 404 || code === 410
            };
          }
        });

        registered += results.length;
        sent += results.filter(row => row.ok).length;
        const failedRows = results.filter(row => !row.ok);
        failed += failedRows.length;
        for (const row of failedRows) if (failures.length < 100) failures.push({
          statusCode: row.statusCode,
          message: row.message
        });

        const stalePairs = results.filter(row => !row.ok && row.stale)
          .map(row => ({ id: row.id, user_id: row.user_id }));
        if (stalePairs.length) {
          const { response: pruneResponse, payload: prunePayload } = await d1PushRequest(auth, {
            action: "prune",
            event: body,
            subscriptionPairs: stalePairs
          });
          if (pruneResponse.ok && prunePayload?.success === true) {
            pruned += Number(prunePayload.deleted) || 0;
          } else {
            console.warn("Stale D1 push subscriptions could not be removed", {
              status: pruneResponse.status,
              code: (prunePayload?.error as Record<string, unknown> | undefined)?.code || "UNKNOWN"
            });
          }
        }
      }

      const nextCursor = typeof targetPayload.nextCursor === "string" && targetPayload.nextCursor
        ? targetPayload.nextCursor
        : null;
      if (targetPayload.hasMore === true && !nextCursor) {
        return json({
          error: "Cloudflare D1 indicated more push targets but did not return a continuation cursor",
          code: "D1_PUSH_CURSOR_MISSING",
          partial: registered > 0,
          sent,
          registered,
          failed,
          pruned,
          failures,
          failuresTruncated: failed > failures.length
        }, 502);
      }
      cursor = nextCursor;
    } while (cursor);

    if (registered === 0) {
      return json({
        sent: 0,
        registered: 0,
        skipped: "No push subscription for recipient",
        source: "cloudflare-d1",
        hint: "通知を利用する端末で「スマホ通知をオンにする」を実行してください。"
      }, 200);
    }

    return json({
      sent,
      registered,
      failed,
      failures,
      failuresTruncated: failed > failures.length,
      pruned,
      source: "cloudflare-d1",
      ok: sent > 0
    }, sent === 0 && registered > 0 ? 502 : 200);
  } catch (error) {
    console.error("send-chat-push error", error);
    return json({
      error: "Internal push notification error",
      detail: String((error as Error)?.message || error).slice(0, 200)
    }, 500);
  }
});
