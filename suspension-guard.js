(() => {
  "use strict";

  // The dedicated support page is intentionally exempt.
  const SUPPORT_PATH = location.pathname === "/account/suspension" || location.pathname.indexOf("/account/suspension/") === 0;
  if (SUPPORT_PATH) return;

  // The SNS same-origin Supabase proxy derives its default storage key from
  // the proxy hostname ("kurolab"), while legacy pages use the project ref.
  // Both keys belong to the same Supabase project and may hold the active session.
  const IS_SNS_PATH = /^\/(?:kurosns|test\/kuro-sns)(?:\/|$)/i.test(location.pathname);
  const STORAGE_KEYS = IS_SNS_PATH
    ? ["sb-kurolab-auth-token", "sb-cprvpphlfpmiegjiutjn-auth-token"]
    : ["sb-cprvpphlfpmiegjiutjn-auth-token", "sb-kurolab-auth-token"];
  const EXPECTED_ISSUER = "https://cprvpphlfpmiegjiutjn.supabase.co/auth/v1";
  const TOKEN_EXPIRY_SKEW_SECONDS = 45;
  const D1_URL = "https://api.kurogame.cc.cd/api/kuro-d1/admin-activity";
  let checking = false;
  let initialCheckPending = true;
  let redirected = false;
  let lastCheckAt = 0;

  function decodeAccessToken(token) {
    try {
      const part = String(token || "").split(".")[1];
      if (!part) return null;
      const base64 = part.replace(/-/g, "+").replace(/_/g, "/");
      return JSON.parse(atob(base64 + "=".repeat((4 - base64.length % 4) % 4)));
    } catch (_) {
      return null;
    }
  }

  function getSession() {
    const nowSeconds = Math.floor(Date.now() / 1000);
    const candidates = [];
    for (const storageKey of STORAGE_KEYS) {
      try {
        const raw = localStorage.getItem(storageKey);
        if (!raw) continue;
        const stored = JSON.parse(raw);
        const session = stored && (stored.currentSession || stored);
        const user = session && session.user;
        const accessToken = session && session.access_token;
        if (!user || !user.id || user.is_anonymous || !accessToken) continue;

        const claims = decodeAccessToken(accessToken);
        const expiresAt = Number(claims && claims.exp);
        if (!claims ||
            claims.sub !== user.id ||
            claims.iss !== EXPECTED_ISSUER ||
            !Number.isFinite(expiresAt) ||
            expiresAt <= nowSeconds + TOKEN_EXPIRY_SKEW_SECONDS) {
          continue;
        }
        candidates.push({ user, accessToken, expiresAt, storageKey });
      } catch (_) {
        // Ignore malformed or inaccessible storage entries and try the next key.
      }
    }
    // Prefer the session key used by the current app; never let an unrelated
    // app's newer session silently replace the active page's identity.
    return candidates[0] || null;
  }

  function hideInitialPage() {
    if (initialCheckPending) document.documentElement.style.visibility = "hidden";
  }

  function showPage() {
    if (initialCheckPending) {
      document.documentElement.style.visibility = "";
      initialCheckPending = false;
    }
  }

  async function check() {
    if (checking || redirected || SUPPORT_PATH) return;
    const session = getSession();
    const userId = session && session.user && session.user.id;
    const accessToken = session && session.accessToken;
    if (!userId || !accessToken) {
      showPage();
      return;
    }

    const nowMs = Date.now();
    if (nowMs - lastCheckAt < 1200) return;
    lastCheckAt = nowMs;
    checking = true;
    hideInitialPage();
    let requestTimeout = null;

    try {
      // Never leave the whole page invisible if the request stalls.
      const controller = typeof AbortController === "function" ? new AbortController() : null;
      requestTimeout = controller
        ? window.setTimeout(() => controller.abort(), 6000)
        : null;
      const response = await fetch(D1_URL, {
        method: "POST",
        headers: { "Authorization": "Bearer " + accessToken, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "suspension-check" }),
        cache: "no-store",
        credentials: "same-origin",
        signal: controller ? controller.signal : undefined
      });
      if (response.status === 401) return;
      if (!response.ok) throw new Error("D1 suspension status returned " + response.status);
      const result = await response.json();
      if (result?.suspended === true && result.suspension) {
        redirected = true;
        location.replace("/account/suspension/");
        return;
      }
    } catch (error) {
      // Fetch may be aborted by the six-second timeout or page navigation.
      // This check is non-blocking; only report unexpected failures.
      if (!error || error.name !== "AbortError") {
        console.warn("KURO global suspension guard check failed:", error);
      }
    } finally {
      if (requestTimeout) window.clearTimeout(requestTimeout);
      checking = false;
      if (!redirected) showPage();
    }
  }

  check();
  window.setInterval(() => {
    if (document.visibilityState !== "hidden") check();
  }, 10000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") check();
  });
  window.addEventListener("focus", check);
  window.addEventListener("pageshow", check);
  window.addEventListener("storage", event => {
    if (!event.key || STORAGE_KEYS.includes(event.key)) check();
  });
})();