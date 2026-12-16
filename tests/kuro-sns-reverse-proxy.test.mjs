import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { handleKuroSnsApiProxy } from "../kuro-sns-proxy.js";

test("same-origin KURO SNS API calls are forwarded to the account B Worker", async t => {
  const originalFetch = globalThis.fetch;
  let forwarded;
  globalThis.fetch = async request => {
    forwarded = request;
    return new Response(JSON.stringify({ saved: true }), {
      status: 201,
      headers: { "content-type": "application/json", "cache-control": "no-store" }
    });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const body = JSON.stringify({ text: "proxy test" });
  const request = new Request("https://kurolab.cc.cd/kurosns-api/api/posts?limit=10", {
    method: "POST",
    headers: {
      authorization: "Bearer test-token",
      origin: "https://kurolab.cc.cd",
      "content-type": "application/json"
    },
    body
  });
  const response = await handleKuroSnsApiProxy(request);

  assert.equal(response.status, 201);
  assert.equal(new URL(forwarded.url).href, "https://api.kurosns.cc.cd/api/posts?limit=10");
  assert.equal(forwarded.method, "POST");
  assert.equal(forwarded.headers.get("authorization"), "Bearer test-token");
  assert.equal(forwarded.headers.get("origin"), "https://kurolab.cc.cd");
  assert.equal(await forwarded.text(), body);
  assert.deepEqual(await response.json(), { saved: true });
});

test("direct Supabase Auth navigation is relayed to Supabase from the KUROLAB Worker", async t => {
  const originalFetch = globalThis.fetch;
  let forwarded;
  globalThis.fetch = async request => {
    forwarded = request;
    return new Response(null, {
      status: 302,
      headers: { location: "https://accounts.google.com/o/oauth2/auth?client_id=test" }
    });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const response = await handleKuroSnsApiProxy(new Request(
    "https://kurolab.cc.cd/kurosns-api/auth/v1/authorize?provider=google",
    { headers: { referer: "https://kurolab.cc.cd/kurosns/" } }
  ));

  assert.equal(
    new URL(forwarded.url).href,
    "https://cprvpphlfpmiegjiutjn.supabase.co/auth/v1/authorize?provider=google"
  );
  assert.equal(response.status, 302);
  assert.equal(
    response.headers.get("location"),
    "https://accounts.google.com/o/oauth2/auth?client_id=test"
  );
  assert.equal(forwarded.redirect, "manual");
});

test("top-level OAuth navigation derives Origin only from a same-origin KURO SNS Referer", async t => {
  const originalFetch = globalThis.fetch;
  let forwarded;
  globalThis.fetch = async request => {
    forwarded = request;
    return new Response(null, {
      status: 302,
      headers: { location: "https://accounts.google.com/o/oauth2/auth?client_id=test" }
    });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  await handleKuroSnsApiProxy(new Request(
    "https://kurolab.cc.cd/kurosns-api/auth/v1/authorize?provider=google",
    { headers: { referer: "https://kurolab.cc.cd/kurosns/" } }
  ));

  assert.equal(forwarded.headers.get("origin"), "https://kurolab.cc.cd");
});

test("same-origin Supabase GET user requests synthesize Origin from the KURO SNS page Referer", async t => {
  const originalFetch = globalThis.fetch;
  let forwarded;
  globalThis.fetch = async request => {
    forwarded = request;
    return new Response(JSON.stringify({ id: "user-123" }), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const response = await handleKuroSnsApiProxy(new Request(
    "https://kurolab.cc.cd/kurosns-api/api/supabase-proxy/auth/v1/user",
    { headers: { referer: "https://kurolab.cc.cd/kurosns/?utm_source=test" } }
  ));

  assert.equal(response.status, 200);
  assert.equal(new URL(forwarded.url).origin, "https://cprvpphlfpmiegjiutjn.supabase.co");
  assert.equal(new URL(forwarded.url).pathname, "/auth/v1/user");
  assert.equal(forwarded.headers.get("apikey"), "sb_publishable_BYPUfB0lrh26jV8_6ZQnpQ_wfAKOVyn");
});

test("same-origin Supabase fetch synthesizes Origin from Fetch Metadata when Referer is absent", async t => {
  const originalFetch = globalThis.fetch;
  let forwarded;
  globalThis.fetch = async request => {
    forwarded = request;
    return new Response(JSON.stringify({ id: "user-123" }), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const response = await handleKuroSnsApiProxy(new Request(
    "https://kurolab.cc.cd/kurosns-api/api/supabase-proxy/auth/v1/user",
    {
      headers: {
        "sec-fetch-site": "same-origin",
        "sec-fetch-mode": "cors",
        "sec-fetch-dest": "empty"
      }
    }
  ));

  assert.equal(response.status, 200);
  assert.equal(forwarded.headers.get("origin"), "https://kurolab.cc.cd");
});

test("cross-site Fetch Metadata does not synthesize an allowed Origin", async t => {
  const originalFetch = globalThis.fetch;
  let forwarded;
  globalThis.fetch = async request => {
    forwarded = request;
    return new Response("ok", { status: 200 });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const response = await handleKuroSnsApiProxy(new Request(
    "https://kurolab.cc.cd/kurosns-api/api/supabase-proxy/auth/v1/user",
    {
      headers: {
        "sec-fetch-site": "cross-site",
        "sec-fetch-mode": "cors",
        "sec-fetch-dest": "empty"
      }
    }
  ));

  assert.equal(response.status, 403);
  assert.equal(forwarded, undefined);
});

test("same-origin KURO SNS requests synthesize Origin for both /kurosns/ and /kuro-sns/ pages", async t => {
  const originalFetch = globalThis.fetch;
  const origins = [];
  globalThis.fetch = async request => {
    origins.push(request.headers.get("origin"));
    return new Response(JSON.stringify({ id: "user-123" }), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  for (const pagePath of ["/kurosns/", "/kuro-sns/", "/test/kuro-sns.html"]) {
    await handleKuroSnsApiProxy(new Request(
      "https://kurolab.cc.cd/kurosns-api/auth/v1/user",
      { headers: { referer: "https://kurolab.cc.cd" + pagePath } }
    ));
  }

  assert.deepEqual(origins, [
    "https://kurolab.cc.cd",
    "https://kurolab.cc.cd",
    "https://kurolab.cc.cd"
  ]);
});

test("OAuth navigation rejects an external Referer instead of trusting it", async t => {
  const originalFetch = globalThis.fetch;
  let called = false;
  globalThis.fetch = async () => { called = true; return new Response("unexpected"); };
  t.after(() => { globalThis.fetch = originalFetch; });

  const response = await handleKuroSnsApiProxy(new Request(
    "https://kurolab.cc.cd/kurosns-api/auth/v1/authorize?provider=google",
    { headers: { referer: "https://attacker.example/" } }
  ));

  assert.equal(response.status, 403);
  assert.equal(called, false);
});

test("external OAuth provider redirects are left unchanged", async t => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(null, {
    status: 302,
    headers: { location: "https://accounts.google.com/o/oauth2/auth?client_id=test" }
  });
  t.after(() => { globalThis.fetch = originalFetch; });

  const response = await handleKuroSnsApiProxy(new Request(
    "https://kurolab.cc.cd/kurosns-api/auth/v1/authorize?provider=google",
    { headers: { referer: "https://kurolab.cc.cd/kurosns/" } }
  ));
  assert.equal(
    response.headers.get("location"),
    "https://accounts.google.com/o/oauth2/auth?client_id=test"
  );
});

test("SNS follows Supabase REST requests bypass the unavailable SNS API route", async t => {
  const originalFetch = globalThis.fetch;
  let forwarded;
  globalThis.fetch = async request => {
    forwarded = request;
    return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const response = await handleKuroSnsApiProxy(new Request(
    "https://kurolab.cc.cd/kurosns-api/api/supabase-proxy/rest/v1/follows?select=follower_id&following_id=eq.user-123",
    {
      headers: {
        authorization: "Bearer user-access-token",
        "sec-fetch-site": "same-origin",
        "sec-fetch-mode": "cors",
        "sec-fetch-dest": "empty"
      }
    }
  ));

  assert.equal(response.status, 200);
  assert.equal(new URL(forwarded.url).origin, "https://cprvpphlfpmiegjiutjn.supabase.co");
  assert.equal(new URL(forwarded.url).pathname, "/rest/v1/follows");
  assert.equal(new URL(forwarded.url).search, "?select=follower_id&following_id=eq.user-123");
  assert.equal(forwarded.headers.get("authorization"), "Bearer user-access-token");
  assert.equal(forwarded.headers.get("apikey"), "sb_publishable_BYPUfB0lrh26jV8_6ZQnpQ_wfAKOVyn");
});

test("public avatar storage requests work on KUROSNS custom domains and remain cacheable", async t => {
  const originalFetch = globalThis.fetch;
  const forwarded = [];
  globalThis.fetch = async request => {
    forwarded.push(request);
    return new Response(new Uint8Array([1, 2, 3]), {
      status: 200,
      headers: { "content-type": "image/webp", "cache-control": "public, max-age=3600" }
    });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  for (const origin of ["https://kurosns.cc.cd", "https://www.kurosns.cc.cd"]) {
    const response = await handleKuroSnsApiProxy(new Request(
      origin + "/kurosns-api/storage/v1/object/public/avatars/user/avatar.webp",
      { headers: { origin, referer: origin + "/kurosns/" } }
    ));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Access-Control-Allow-Origin"), origin);
    assert.match(response.headers.get("Cache-Control") || "", /public/);
  }

  assert.equal(forwarded.length, 2);
  for (const request of forwarded) {
    assert.equal(new URL(request.url).origin, "https://cprvpphlfpmiegjiutjn.supabase.co");
    assert.equal(new URL(request.url).pathname, "/storage/v1/object/public/avatars/user/avatar.webp");
  }
});

test("non-avatar Supabase data remains no-store while public avatar cache fallback is safe", async t => {
  const originalFetch = globalThis.fetch;
  const paths = [];
  globalThis.fetch = async request => {
    paths.push(new URL(request.url).pathname);
    return new Response("ok", { status: 200 });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const origin = "https://kurosns.cc.cd";
  const dataResponse = await handleKuroSnsApiProxy(new Request(
    origin + "/kurosns-api/rest/v1/profiles",
    { headers: { origin } }
  ));
  const avatarResponse = await handleKuroSnsApiProxy(new Request(
    origin + "/kurosns-api/storage/v1/object/public/avatars/user/avatar.webp",
    { headers: { origin } }
  ));

  assert.equal(dataResponse.headers.get("Cache-Control"), "no-store");
  assert.match(avatarResponse.headers.get("Cache-Control") || "", /public, max-age=60/);
  assert.equal(paths.length, 2);
});

test("KUROSNS avatar requests synthesize Origin from a same-origin Referer without Origin header", async t => {
  const originalFetch = globalThis.fetch;
  let forwarded;
  globalThis.fetch = async request => {
    forwarded = request;
    return new Response(new Uint8Array([1, 2, 3]), {
      status: 200,
      headers: { "content-type": "image/png" }
    });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const origin = "https://kurosns.cc.cd";
  const response = await handleKuroSnsApiProxy(new Request(
    origin + "/kurosns-api/storage/v1/object/public/avatars/user/avatar.png",
    { headers: { referer: origin + "/kurosns/" } }
  ));

  assert.equal(response.status, 200);
  assert.equal(forwarded.headers.get("origin"), origin);
  assert.match(response.headers.get("Cache-Control") || "", /public, max-age=60/);
});

test("KUROSNS avatar renderer retries transient image failures before falling back to initials", () => {
  const html = fs.readFileSync(new URL("../kurosns/index.html", import.meta.url), "utf8");
  assert.match(html, /function avatarRetrySource\(/);
  assert.match(html, /_kuro_avatar_retry/);
  assert.match(html, /if\(attempt<2\)/);
  assert.match(html, /window\.setTimeout\(\(\)=>loadAttempt\(attempt\+1\)/);
  assert.match(html, /e\.dataset\.avatarState='retrying'/);
  assert.match(html, /avatar image failed after retries/);
});

test("realtime message rendering accepts sender profile metadata from the API", () => {
  const html = fs.readFileSync(new URL("../kurosns/index.html", import.meta.url), "utf8");
  assert.match(html, /message\.senderName/);
  assert.match(html, /message\.senderHandle/);
  assert.match(html, /message\.senderAvatar/);
  assert.match(html, /message\.sender_avatar/);
});

test("unsupported paths are not exposed as an open proxy", async t => {
  const originalFetch = globalThis.fetch;
  let called = false;
  globalThis.fetch = async () => { called = true; return new Response("unexpected"); };
  t.after(() => { globalThis.fetch = originalFetch; });

  const response = await handleKuroSnsApiProxy(new Request(
    "https://kurolab.cc.cd/kurosns-api/internal/secrets"
  ));
  assert.equal(response.status, 404);
  assert.equal(called, false);
});

test("upstream failures return a safe 502 response", async t => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("upstream private detail"); };
  t.after(() => { globalThis.fetch = originalFetch; });

  const response = await handleKuroSnsApiProxy(new Request(
    "https://kurolab.cc.cd/kurosns-api/api/health"
  ));
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), {
    error: "sns_api_unavailable",
    message: "KURO SNS API is temporarily unavailable"
  });
});

test("production page configuration sends SNS API and Supabase traffic through Kurogamesmaker gateway", () => {
  const config = fs.readFileSync(new URL("../kurosns/kuro-sns-config.js", import.meta.url), "utf8");
  const html = fs.readFileSync(new URL("../kurosns/index.html", import.meta.url), "utf8");

  assert.ok(config.includes('apiBase: "https://kurolab.cc.cd/kurosns-api/api"'));
  assert.ok(config.includes('supabaseUrl: "https://kurolab.cc.cd/kurosns-api/api/supabase-proxy"'));
  assert.equal(config.includes("sns-api.kurolab.cc.cd"), false);
  assert.ok(html.includes("kuro-sns-config.js?v=20261207-sameorigin1"));
});


test("auth-gate proxy signs the Cloudflare-observed visitor IP with ECDSA and replaces spoofed attestations", async t => {
  const originalFetch = globalThis.fetch;
  let forwarded;
  globalThis.fetch = async request => {
    forwarded = request;
    return new Response(JSON.stringify({ success: true }), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"]
  );
  const privateJwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const publicJwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const clientIp = "203.0.113.44";
  const request = new Request("https://kurolab.cc.cd/kurosns-api/api/auth-gate", {
    method: "POST",
    headers: {
      origin: "https://kurolab.cc.cd",
      "content-type": "application/json",
      "cf-connecting-ip": clientIp,
      "x-kuro-client-ip": "198.51.100.77",
      "x-kuro-client-ip-timestamp": "1",
      "x-kuro-client-ip-signature": "0".repeat(64)
    },
    body: JSON.stringify({ operation: "issue", authAction: "login", identity: "test_user" })
  });

  const response = await handleKuroSnsApiProxy(request, {
    KURO_GATEWAY_IP_PRIVATE_JWK: JSON.stringify(privateJwk)
  });

  assert.equal(response.status, 200);
  assert.equal(new URL(forwarded.url).pathname, "/api/auth-gate");
  assert.equal(forwarded.headers.get("x-kuro-client-ip"), clientIp);

  const timestamp = forwarded.headers.get("x-kuro-client-ip-timestamp");
  assert.match(timestamp, /^[0-9]{13}$/);
  const signature = forwarded.headers.get("x-kuro-client-ip-signature");
  assert.match(signature, /^[a-f0-9]{128}$/);

  const key = await crypto.subtle.importKey(
    "jwk",
    publicJwk,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"]
  );
  const signatureBytes = Uint8Array.from(signature.match(/../g), value => parseInt(value, 16));
  const payload = [timestamp, clientIp, "POST", "/api/auth-gate"].join("|");
  assert.equal(
    await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      signatureBytes,
      new TextEncoder().encode(payload)
    ),
    true
  );
});

test("auth-gate proxy fails closed when the private signing key or edge visitor IP is missing", async t => {
  const originalFetch = globalThis.fetch;
  let upstreamCalled = false;
  globalThis.fetch = async () => {
    upstreamCalled = true;
    return new Response("unexpected");
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const url = "https://kurolab.cc.cd/kurosns-api/api/auth-gate";
  const withIp = new Request(url, {
    method: "POST",
    headers: { "cf-connecting-ip": "203.0.113.45" },
    body: JSON.stringify({ operation: "issue", authAction: "login", identity: "test_user" })
  });
  const noKey = await handleKuroSnsApiProxy(withIp, {});
  assert.equal(noKey.status, 503);

  const noIp = await handleKuroSnsApiProxy(new Request(url, {
    method: "POST",
    body: JSON.stringify({ operation: "issue", authAction: "login", identity: "test_user" })
  }), { KURO_GATEWAY_IP_PRIVATE_JWK: "{}" });
  assert.equal(noIp.status, 503);
  assert.equal(upstreamCalled, false);
});


test("KURO SNS opens its composer from a floating action button on desktop and mobile", () => {
  for (const page of ["../kurosns/index.html", "../kurosns/mobile/index.html"]) {
    const html = fs.readFileSync(new URL(page, import.meta.url), "utf8");
    assert.match(html, /id="compose-fab"/, "each app shell must expose the floating compose button");
    assert.match(html, /id="compose-modal"/, "each app shell must contain the compose modal");
    assert.match(html, /#view-home \.feedscroll \.composer\{display:none!important\}/,
      "the legacy composer must stay hidden in the feed");
    assert.match(html, /composeModalBody\.appendChild\(composerElement\)/,
      "the existing composer must be moved into the modal when opened");
    assert.match(html, /toast\('投稿しました'\);closeComposerModal\(\);/,
      "a successful post must close the modal");
  }
});

test("production KURO SNS story tray scrolls with the feed and accepts the API items envelope", () => {
  const html = fs.readFileSync(new URL("../kurosns/index.html", import.meta.url), "utf8");
  const feedHead = html.indexOf('<div class="feedhead">');
  const storyTray = html.indexOf('<div class="stories" id="stories"');
  const feedScroll = html.indexOf('<div class="feedscroll" id="feed">');
  const composer = html.indexOf('<div class="composer">', storyTray);
  assert.ok(feedHead >= 0 && feedScroll > feedHead && storyTray > feedScroll,
    "story tray must be inside the scrolling feed, below the home header");
  assert.ok(composer > storyTray, "composer must remain below the story tray inside the scrolling feed");
  assert.match(html, /Array\.isArray\(result\?\.items\)\s*\?\s*result\.items/,
    "story loader must accept the API's { items: [...] } response");
  assert.match(html, /catch\(error\)\{[\s\S]*?renderStories\(\);/,
    "story tray must still render its own-story entry when the remote API fails");
});

test("non-auth SNS API routes do not forward browser-supplied gateway attestations", async t => {
  const originalFetch = globalThis.fetch;
  let forwarded;
  globalThis.fetch = async request => {
    forwarded = request;
    return new Response("ok", { status: 200 });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  await handleKuroSnsApiProxy(new Request("https://kurolab.cc.cd/kurosns-api/api/posts", {
    headers: {
      "x-kuro-client-ip": "198.51.100.99",
      "x-kuro-client-ip-timestamp": "1",
      "x-kuro-client-ip-signature": "0".repeat(64)
    }
  }));

  assert.equal(forwarded.headers.get("x-kuro-client-ip"), null);
  assert.equal(forwarded.headers.get("x-kuro-client-ip-timestamp"), null);
  assert.equal(forwarded.headers.get("x-kuro-client-ip-signature"), null);
});


test("KURO SNS gateway preserves sticker assets already migrated to Cloudinary", async t => {
  const originalFetch = globalThis.fetch;
  const assetUrl = "https://res.cloudinary.com/obh7ipic/image/upload/v1797234363/kurosns/stickers/pack/sticker.webp";
  let forwarded;
  globalThis.fetch = async request => {
    forwarded = request;
    return new Response(JSON.stringify({
      packs: [{ id: "pack", stickers: [{ id: "sticker", imageUrl: assetUrl }] }],
      unrelatedImage: "https://images.example.test/other.webp"
    }), {
      status: 200,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
    });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const response = await handleKuroSnsApiProxy(new Request(
    "https://kurolab.cc.cd/kurosns-api/api/stickers"
  ));
  const result = await response.json();
  assert.equal(new URL(forwarded.url).href, "https://api.kurosns.cc.cd/api/stickers");
  assert.equal(result.packs[0].stickers[0].imageUrl, assetUrl);
  assert.equal(result.unrelatedImage, "https://images.example.test/other.webp");
});

test("PC and mobile KURO SNS sticker renderers load Cloudinary assets without the KuroLab Storage Relay", () => {
  for (const path of ["../kurosns/index.html", "../kurosns/mobile/index.html"]) {
    const html = fs.readFileSync(new URL(path, import.meta.url), "utf8");
    assert.ok(html.includes("function kuroStickerImageSource(value)"));
    assert.ok(html.includes('imageUrl.origin==="https://res.cloudinary.com"'));
    assert.ok(html.includes("/kurosns/stickers/"));
    assert.equal(html.includes("/api/kuro-storage-relay"), false);
    assert.match(html, /kuro-message-sticker/);
  }
});

test("LINE Studio sticker uploads use the Kurogamesmaker Storage Relay", () => {
  const html = fs.readFileSync(new URL("../shop-studio/index.html", import.meta.url), "utf8");
  assert.ok(html.includes('const STORAGE_RELAY_URL="https://api.kurogame.cc.cd/api/kuro-storage-relay"'));
  assert.match(html, /url\.pathname\.startsWith\("\/storage\/v1\/"\)\?STORAGE_RELAY_URL:RELAY_URL/);
  assert.match(html, /db\.storage\.from\("kuro-store-assets"\)\.upload/);
});
