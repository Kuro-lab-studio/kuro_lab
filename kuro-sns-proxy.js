const UPSTREAM_ORIGIN = "https://api.kurosns.cc.cd";
export const KURO_SNS_API_PROXY_PREFIX = "/kurosns-api";

const DIRECT_API_PREFIX = "/api";
const SUPABASE_PATH_PREFIXES = [
  "/auth/v1/",
  "/rest/v1/",
  "/storage/v1/",
  "/functions/v1/"
];

const STICKER_ASSET_ORIGIN = "https://cprvpphlfpmiegjiutjn.supabase.co";
const STICKER_ASSET_PATH = "/storage/v1/object/public/kuro-store-assets/stickers/";
const STICKER_STORAGE_RELAY_URL = "https://api.kurogame.cc.cd/api/kuro-storage-relay";

function routeStickerAssetUrl(value) {
  if (typeof value !== "string") return value;
  let asset;
  try { asset = new URL(value); } catch (_) { return value; }
  if (asset.origin !== STICKER_ASSET_ORIGIN || !asset.pathname.startsWith(STICKER_ASSET_PATH)) {
    return value;
  }
  return STICKER_STORAGE_RELAY_URL + "?resource=" +
    encodeURIComponent(asset.pathname + asset.search);
}

function routeStickerAssets(value) {
  if (Array.isArray(value)) return value.map(routeStickerAssets);
  if (!value || typeof value !== "object") return routeStickerAssetUrl(value);
  const result = {};
  for (const [key, child] of Object.entries(value)) {
    result[key] = routeStickerAssets(child);
  }
  return result;
}

async function rewriteStickerAssetsThroughGateway(response) {
  const contentType = String(response.headers.get("content-type") || "").toLowerCase();
  if (!contentType.includes("json") || response.status === 204 || response.status === 304) {
    return response;
  }
  const source = await response.clone().text();
  if (!source.includes(STICKER_ASSET_ORIGIN + STICKER_ASSET_PATH)) return response;
  let data;
  try { data = JSON.parse(source); } catch (_) { return response; }
  const rewritten = JSON.stringify(routeStickerAssets(data));
  if (rewritten === source) return response;
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  headers.delete("content-encoding");
  headers.delete("etag");
  headers.delete("content-md5");
  return new Response(rewritten, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

function mapUpstreamPath(pathname) {
  if (pathname === DIRECT_API_PREFIX || pathname.startsWith(DIRECT_API_PREFIX + "/")) {
    return pathname;
  }
  if (SUPABASE_PATH_PREFIXES.some(prefix => pathname.startsWith(prefix))) {
    return "/api/supabase-proxy" + pathname;
  }
  return null;
}

function errorResponse(code, status, message) {
  return new Response(JSON.stringify({ error: code, message }), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });
}

async function signGatewayClientIp(privateJwkText, ip, timestamp, method, pathname) {
  const privateJwk = JSON.parse(privateJwkText);
  const key = await crypto.subtle.importKey(
    "jwk",
    privateJwk,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"]
  );
  const payload = [timestamp, ip, method, pathname].join("|");
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    new TextEncoder().encode(payload)
  );
  return Array.from(new Uint8Array(signature), value => value.toString(16).padStart(2, "0")).join("");
}

/**
 * Relays KURO SNS API, Supabase paths, and authenticated WebSocket upgrades
 * to the fixed backend origin. WebSocket handshakes are explicitly upgraded
 * with fetch() and returned using the upstream webSocket handle.
 */
export async function handleKuroSnsApiProxy(request, env = {}) {
  const pageUrl = new URL(request.url);
  const prefix = KURO_SNS_API_PROXY_PREFIX;
  const path = pageUrl.pathname.slice(prefix.length) || "/";

  let decodedPath;
  try {
    decodedPath = decodeURIComponent(path);
  } catch (_) {
    return errorResponse("invalid_path", 400, "Invalid API path");
  }
  if (!decodedPath.startsWith("/") ||
      decodedPath.includes("\\") ||
      decodedPath.includes("\0") ||
      decodedPath.split("/").some(segment => segment === "." || segment === "..")) {
    return errorResponse("invalid_path", 400, "Invalid API path");
  }

  const upstreamPath = mapUpstreamPath(path);
  if (!upstreamPath) {
    return errorResponse("route_not_allowed", 404, "KURO SNS route not found");
  }

  const upstreamUrl = new URL(upstreamPath, UPSTREAM_ORIGIN);
  upstreamUrl.search = pageUrl.search;

  try {
    const isWebSocket = (request.headers.get("Upgrade") || "").toLowerCase() === "websocket";

    // OAuth top-level navigation GETs do not include Origin. Only synthesize it
    // for a same-origin KURO SNS Referer; never trust an arbitrary Referer.
    const forwardedHeaders = new Headers(request.headers);

    // Never relay browser-supplied gateway attestations. The trusted visitor IP
    // is read at this Worker edge and signed here for the separate SNS account.
    for (const name of [
      "x-kuro-client-ip",
      "x-kuro-client-ip-timestamp",
      "x-kuro-client-ip-signature"
    ]) {
      forwardedHeaders.delete(name);
    }

    if (!isWebSocket && request.method === "POST" && upstreamPath === "/api/auth-gate") {
      const privateJwkText = String(env.KURO_GATEWAY_IP_PRIVATE_JWK || "");
      const clientIp = String(request.headers.get("CF-Connecting-IP") || "").trim();
      if (!privateJwkText || !clientIp || clientIp.length > 64 || clientIp.includes(",") || /\s/.test(clientIp)) {
        return errorResponse(
          "ip_attestation_unavailable",
          503,
          "ログイン保護用の接続情報を確認できません。"
        );
      }

      const timestamp = String(Date.now());
      const signature = await signGatewayClientIp(
        privateJwkText,
        clientIp,
        timestamp,
        request.method,
        upstreamPath
      );
      forwardedHeaders.set("x-kuro-client-ip", clientIp);
      forwardedHeaders.set("x-kuro-client-ip-timestamp", timestamp);
      forwardedHeaders.set("x-kuro-client-ip-signature", signature);
    }

    if (upstreamPath.startsWith("/api/supabase-proxy/")) {
      // Supabase REST/Auth/Storage/Functions are served by the KUROLAB Worker
      // directly. The separate SNS API host does not own this route.
      const allowedOrigins = new Set(["https://kurolab.cc.cd", "https://www.kurolab.cc.cd", "https://kurosns.cc.cd", "https://www.kurosns.cc.cd"]);
      let origin = forwardedHeaders.get("Origin") || "";
      if (!origin) {
        const fetchSite = String(request.headers.get("Sec-Fetch-Site") || "").toLowerCase();
        const fetchMode = String(request.headers.get("Sec-Fetch-Mode") || "").toLowerCase();
        const fetchDest = String(request.headers.get("Sec-Fetch-Dest") || "").toLowerCase();
        const sameOriginFetch = fetchSite === "same-origin" &&
          (fetchMode === "cors" || fetchMode === "same-origin") && fetchDest === "empty";
        let sameOriginReferer = false;
        try {
          const refererUrl = new URL(request.headers.get("Referer") || "");
          sameOriginReferer = refererUrl.origin === pageUrl.origin &&
            (refererUrl.pathname.startsWith("/kurosns/") ||
             refererUrl.pathname.startsWith("/kuro-sns/") ||
             refererUrl.pathname === "/test/kuro-sns.html");
        } catch (_) {}
        if (sameOriginFetch || sameOriginReferer) origin = pageUrl.origin;
      }
      if (!allowedOrigins.has(origin)) {
        return errorResponse("origin_not_allowed", 403, "Supabase proxy origin is not allowed");
      }
      const proxyPrefix = "/api/supabase-proxy";
      const supabasePath = path.startsWith(proxyPrefix + "/") ? path.slice(proxyPrefix.length) : path;
      if (!SUPABASE_PATH_PREFIXES.some(prefix => supabasePath.startsWith(prefix))) {
        return errorResponse("route_not_allowed", 404, "Supabase route not found");
      }
      const supabaseUrl = new URL(supabasePath, "https://cprvpphlfpmiegjiutjn.supabase.co");
      supabaseUrl.search = pageUrl.search;
      const supabaseHeaders = new Headers();
      const allowedHeaders = [
        "authorization", "origin", "content-type", "accept", "prefer", "range",
        "if-match", "if-none-match", "cache-control", "accept-profile",
        "content-profile", "x-client-info", "x-client-version", "x-upsert",
        "x-storage-api-version", "x-supabase-api-version",
        "x-supabase-client-platform", "x-supabase-client-platform-version",
        "x-supabase-client-runtime", "x-supabase-client-runtime-version",
        "x-supabase-client-env", "x-requested-with"
      ];
      for (const name of allowedHeaders) {
        const value = forwardedHeaders.get(name);
        if (value) supabaseHeaders.set(name, value);
      }
      // Use the validated same-origin value, including values synthesized from
      // trusted KURO SNS Referer or Fetch Metadata when the browser omits Origin.
      supabaseHeaders.set("origin", origin);
      supabaseHeaders.set("apikey", "sb_publishable_BYPUfB0lrh26jV8_6ZQnpQ_wfAKOVyn");
      if (!supabaseHeaders.has("authorization")) {
        supabaseHeaders.set("authorization", "Bearer sb_publishable_BYPUfB0lrh26jV8_6ZQnpQ_wfAKOVyn");
      }
      if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: {
          "Access-Control-Allow-Origin": origin,
          "Access-Control-Allow-Methods": "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS",
          "Access-Control-Allow-Headers": "authorization, apikey, content-type, prefer, accept-profile, content-profile, x-client-info, x-client-version, x-upsert, x-storage-api-version, x-supabase-api-version, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version, x-supabase-client-env, x-requested-with",
          "Access-Control-Max-Age": "600",
          "Vary": "Origin"
        }});
      }
      const routedSupabaseRequest = new Request(supabaseUrl.toString(), request);
      const supabaseRequest = new Request(routedSupabaseRequest, {
        redirect: "manual",
        headers: supabaseHeaders
      });
      try {
        const response = await fetch(supabaseRequest);
        const responseHeaders = new Headers(response.headers);
        const isPublicAvatar = request.method === "GET" &&
          /^\/storage\/v1\/object\/public\/avatars\//i.test(supabasePath);
        if (!isPublicAvatar) {
          responseHeaders.set("Cache-Control", "no-store");
        } else if (!responseHeaders.has("Cache-Control") ||
                   /no-store/i.test(responseHeaders.get("Cache-Control") || "")) {
          // Avatar upload paths are UUID-versioned and the bucket is public.
          // Keep public images cacheable to avoid refetching every avatar on each render.
          responseHeaders.set("Cache-Control", "public, max-age=60, stale-while-revalidate=300");
        }
        responseHeaders.set("Access-Control-Allow-Origin", origin);
        responseHeaders.set("Vary", "Origin");
        return new Response(response.body, {
          status: response.status,
          statusText: response.statusText,
          headers: responseHeaders
        });
      } catch (error) {
        console.error("KURO SNS Supabase direct proxy failed", {
          name: error?.name || "Error",
          path: supabasePath
        });
        return errorResponse("supabase_unavailable", 502, "Supabase is temporarily unavailable");
      }
    }

    if (!forwardedHeaders.has("Origin") &&
        upstreamPath.startsWith("/api/supabase-proxy/")) {
      // Browser Fetch Metadata is not controllable by page JavaScript. It lets
      // same-origin fetch/XHR requests keep working when privacy settings omit
      // Referer; require the normal fetch mode and destination as well.
      const fetchSite = String(request.headers.get("Sec-Fetch-Site") || "").toLowerCase();
      const fetchMode = String(request.headers.get("Sec-Fetch-Mode") || "").toLowerCase();
      const fetchDest = String(request.headers.get("Sec-Fetch-Dest") || "").toLowerCase();
      const trustedSameOriginFetch =
        fetchSite === "same-origin" &&
        (fetchMode === "cors" || fetchMode === "same-origin") &&
        fetchDest === "empty";

      let trustedKuroSnsReferer = false;
      const referer = request.headers.get("Referer");
      try {
        const refererUrl = new URL(referer || "");
        const isKuroSnsPage =
          /^\/(?:kuro-?sns)(?:\/|$)/i.test(refererUrl.pathname) ||
          /^\/test\/kuro-sns\.html$/i.test(refererUrl.pathname);
        trustedKuroSnsReferer =
          refererUrl.origin === pageUrl.origin && isKuroSnsPage;
      } catch (_) {
        // Missing or external Referer is not trusted by itself.
      }

      if (trustedSameOriginFetch || trustedKuroSnsReferer) {
        forwardedHeaders.set("Origin", pageUrl.origin);
      }
    }

    if (isWebSocket) {
      // Cloudflare's fetch WebSocket API performs the upstream handshake itself.
      // Forward auth and subprotocol headers, but let the runtime generate the
      // hop-by-hop handshake headers (key/version/extensions).
      const websocketHeaders = new Headers({ Upgrade: "websocket" });
      for (const name of ["authorization", "origin", "sec-websocket-protocol"]) {
        const value = forwardedHeaders.get(name);
        if (value) websocketHeaders.set(name, value);
      }
      const upstream = await fetch(upstreamUrl.toString(), {
        method: "GET",
        headers: websocketHeaders,
        redirect: "manual"
      });
      // Pass the successful upgrade response through unchanged. This preserves the
      // runtime-managed WebSocket handshake and its negotiated response headers.
      if (upstream.webSocket) return upstream;
      const responseHeaders = new Headers(upstream.headers);
      responseHeaders.set("Cache-Control", "no-store");
      return new Response(upstream.body, {
        status: upstream.status,
        statusText: upstream.statusText,
        headers: responseHeaders
      });
    }

    // Preserve normal HTTP method, headers, body and manual OAuth redirects.
    const routedRequest = new Request(upstreamUrl.toString(), request);
    const upstreamRequest = new Request(routedRequest, {
      redirect: "manual",
      headers: forwardedHeaders
    });
    const upstream = await fetch(upstreamRequest);
    const stickerSafeUpstream = await rewriteStickerAssetsThroughGateway(upstream);

    const headers = new Headers(stickerSafeUpstream.headers);
    const location = headers.get("Location");
    if (location) {
      try {
        const redirectUrl = new URL(location, UPSTREAM_ORIGIN);
        if (redirectUrl.origin === UPSTREAM_ORIGIN) {
          redirectUrl.protocol = pageUrl.protocol;
          redirectUrl.host = pageUrl.host;
          redirectUrl.pathname = prefix + redirectUrl.pathname;
          headers.set("Location", redirectUrl.toString());
        }
      } catch (_) {
        // Keep an unparseable upstream Location unchanged.
      }
    }

    return new Response(stickerSafeUpstream.body, {
      status: stickerSafeUpstream.status,
      statusText: stickerSafeUpstream.statusText,
      headers
    });
  } catch (error) {
    console.error("KURO SNS API upstream request failed", {
      name: error?.name || "Error",
      path: upstreamPath,
      websocket: (request.headers.get("Upgrade") || "").toLowerCase() === "websocket"
    });
    return errorResponse("sns_api_unavailable", 502, "KURO SNS API is temporarily unavailable");
  }
}
