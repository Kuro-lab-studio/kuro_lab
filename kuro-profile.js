(function () {
  "use strict";

  var UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  var modal = null;
  var content = null;
  var requestId = 0;
  var snsMoreAction = null;
  var currentProfile = null;
  var viewerUser = null;
  var viewerFollowsProfile = false;
  var viewerFollowStateAvailable = true;
  var chatConversationId = null;
  var chatRefreshTimer = null;
  var chatSending = false;

  function getDb() {
    var client = window.kuroSNSDB || window.kuroGamesDB || window.kuroPortalDB || null;
    return client;
  }

  var KURO_PUSH_ENDPOINT = "https://kurolab.cc.cd/api/kuro-d1/push";

  async function sendKuroProfilePush(client, event) {
    if (!client || !client.auth || typeof client.auth.getSession !== "function") {
      throw new Error("ログイン状態を確認できません。");
    }
    var sessionResult = await client.auth.getSession();
    if (sessionResult && sessionResult.error) throw sessionResult.error;
    var token = sessionResult && sessionResult.data && sessionResult.data.session && sessionResult.data.session.access_token;
    if (!token) throw new Error("ログイン状態を確認できません。再ログインしてください。");
    var response = await fetch(KURO_PUSH_ENDPOINT, {
      method: "POST",
      credentials: "omit",
      cache: "no-store",
      headers: {
        "Authorization": "Bearer " + token,
        "Content-Type": "application/json",
        "Accept": "application/json"
      },
      body: JSON.stringify({ action: "send", event: event || {} })
    });
    var payload = await response.json().catch(function () { return null; });
    if (!response.ok || !payload || payload.error) {
      throw new Error(payload && payload.error && payload.error.message || "Cloudflareプッシュ通知を送信できませんでした。");
    }
    return payload;
  }

  function ensureD1ChatAdapter(client) {
    // The deployed Worker has no /api/kuro-d1/chat route or KURO_SNS_DB binding yet.
    // Keep chat on the existing Supabase client until the D1 service is restored.
    return Promise.resolve(client || null);
  }

  function escapeHtml(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (char) {
      return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char];
    });
  }

  function safeImageUrl(value) {
    if (!value) return "";
    try {
      var url = new URL(String(value), window.location.origin);
      if (url.origin === "https://cprvpphlfpmiegjiutjn.supabase.co" && url.pathname.indexOf("/storage/v1/object/public/") === 0) {
        return window.location.origin + "/api/kuro-storage-relay?resource=" + encodeURIComponent(url.pathname + url.search);
      }
      if (url.protocol === "https:" || (url.protocol === "http:" && url.origin === window.location.origin)) return url.href;
    } catch (_) {}
    return "";
  }

  function modeLabel(mode) {
    var labels = {
      "default": "通常", "normal": "通常", "solo": "ソロ", "online": "オンライン",
      "bot": "CPU戦", "wins-bot": "CPU戦", "wins-online": "オンライン",
      "wins-solo": "ソロ", "time": "タイムアタック",
      "number-time-easy": "タイムアタック（かんたん）",
      "number-time-normal": "タイムアタック（ふつう）",
      "number-time-hard": "タイムアタック（むずかしい）",
      "number-attack-easy": "通常（かんたん）",
      "number-attack-normal": "通常（ふつう）",
      "number-attack-hard": "通常（むずかしい）",
      "vanish": "消えるルール", "gobble": "食べるルール", "reverse": "リバース",
      "beginner": "初級", "intermediate": "中級", "advanced": "上級"
    };
    if (labels[mode]) return labels[mode];
    return String(mode || "通常").replace(/[_-]+/g, " ");
  }

  function formatTime(ms) {
    var value = Math.max(0, Number(ms) || 0);
    var minutes = Math.floor(value / 60000);
    var seconds = Math.floor((value % 60000) / 1000);
    var millis = Math.floor(value % 1000);
    return minutes + ":" + String(seconds).padStart(2, "0") + "." + String(millis).padStart(3, "0");
  }

  function formatTimeUs(us) {
    var value = Math.max(0, Number(us) || 0);
    var minutes = Math.floor(value / 60000000);
    var seconds = ((value % 60000000) / 1000000).toFixed(6);
    return minutes + ":" + seconds.padStart(9, "0");
  }

  function formatMessageTime(value) {
    var date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    return date.toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" });
  }

  function stopChatRefresh() {
    if (chatRefreshTimer) window.clearInterval(chatRefreshTimer);
    chatRefreshTimer = null;
    chatConversationId = null;
  }

  function getModal() {
    if (modal) return modal;
    modal = document.createElement("div");
    modal.id = "kuroCommonProfileModal";
    modal.className = "kuro-profile-overlay";
    modal.hidden = true;
    modal.innerHTML =
      '<section class="kuro-profile-dialog" role="dialog" aria-modal="true" aria-labelledby="kuroProfileTitle" tabindex="-1">' +
        '<header class="kuro-profile-topbar"><div><span class="kuro-profile-eyebrow">KURO COMMON PROFILE</span><h2 id="kuroProfileTitle">プロフィール</h2></div>' +
        '<button type="button" class="kuro-profile-close" aria-label="プロフィールを閉じる">×</button></header>' +
        '<main class="kuro-profile-content" id="kuroProfileContent"><div class="kuro-profile-loading">プロフィールを読み込み中…</div></main>' +
        '<footer class="kuro-profile-footer"><button type="button" class="kuro-profile-sns-more" hidden>SNSの投稿を見る</button><span>KURO IDで共通のプロフィール</span></footer>' +
      '</section>';
    document.body.appendChild(modal);
    content = modal.querySelector("#kuroProfileContent");
    modal.addEventListener("click", function (event) {
      if (event.target === modal || event.target.closest(".kuro-profile-close")) {
        close();
        return;
      }
      var more = event.target.closest(".kuro-profile-sns-more");
      if (more && !more.hidden) {
        var action = snsMoreAction;
        close();
        if (typeof action === "function") {
          Promise.resolve().then(action).catch(function (error) {
            console.warn("KURO SNS profile detail open failed:", error);
          });
        }
        return;
      }
      if (event.target.closest(".kuro-profile-follow-toggle")) {
        toggleFollow().catch(showSocialError);
        return;
      }
      var listButton = event.target.closest("[data-kuro-profile-list]");
      if (listButton) {
        showFollowList(listButton.getAttribute("data-kuro-profile-list")).catch(showSocialError);
        return;
      }
      var listUser = event.target.closest("[data-kuro-profile-list-user]");
      if (listUser) {
        event.preventDefault();
        event.stopPropagation();
        var nextId = listUser.getAttribute("data-kuro-profile-list-user");
        open(nextId).catch(showSocialError);
        return;
      }
      if (event.target.closest(".kuro-profile-chat-open")) {
        var targetId = currentProfile && String(currentProfile.id || "");
        if (!UUID_RE.test(targetId)) {
          setSocialStatus("チャットを開けませんでした。プロフィールを再読み込みしてください。");
          return;
        }
        stopChatRefresh();
        var chatUrl = new URL("https://kurosns.cc.cd/", window.location.origin);
        chatUrl.searchParams.set("chat", targetId);
        window.location.assign(chatUrl.href);
        return;
      }
      if (event.target.closest(".kuro-profile-chat-close")) {
        stopChatRefresh();
        var chatPanel = content.querySelector(".kuro-profile-chat-panel");
        if (chatPanel) chatPanel.remove();
        return;
      }
      if (event.target.closest(".kuro-profile-chat-refresh")) {
        loadChatMessages().catch(showSocialError);
      }
    });
    modal.addEventListener("submit", function (event) {
      if (event.target && event.target.id === "kuroProfileChatForm") {
        event.preventDefault();
        sendChatMessage().catch(showSocialError);
      }
    });
    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && modal && !modal.hidden) close();
    });
    return modal;
  }

  function showSocialError(error) {
    console.error("KURO profile social action failed:", error);
    var status = content && content.querySelector("#kuroProfileSocialStatus");
    if (status) status.textContent = error && error.message ? error.message : "操作に失敗しました。時間をおいて再度お試しください。";
  }

  function close() {
    if (!modal) return;
    modal.hidden = true;
    snsMoreAction = null;
    stopChatRefresh();
  }

  function renderStats(rows) {
    if (!Array.isArray(rows)) rows = [];
    var totalPlays = 0, totalWins = 0, gameMap = new Map();
    rows.forEach(function (row) {
      totalPlays += Number(row.plays) || 0;
      totalWins += Number(row.wins) || 0;
      var key = String(row.game_id || row.game_title || "");
      if (!gameMap.has(key)) {
        gameMap.set(key, { title: row.game_title || "KUROゲーム", icon: row.game_icon || "", rows: [] });
      }
      gameMap.get(key).rows.push(row);
    });
    var groups = Array.from(gameMap.values());
    var summary =
      '<div class="kuro-profile-summary kuro-profile-summary-compact">' +
        '<div><strong>' + totalPlays.toLocaleString("ja-JP") + '</strong><span>総プレイ数</span></div>' +
        '<div><strong>' + totalWins.toLocaleString("ja-JP") + '</strong><span>総勝利数</span></div>' +
        '<div><strong>' + groups.length.toLocaleString("ja-JP") + '</strong><span>プレイしたゲーム</span></div>' +
      '</div>';
    if (!groups.length) {
      return summary + '<div class="kuro-profile-empty">まだ表示できるゲーム記録はありません。</div>';
    }
    var tableRows = groups.map(function (game) {
      var imageUrl = safeImageUrl(game.icon);
      var iconText = String(game.icon || "").trim();
      var icon = imageUrl
        ? '<img src="' + escapeHtml(imageUrl) + '" alt="" class="kuro-profile-table-icon-image">'
        : '<span class="kuro-profile-table-icon-fallback">' + escapeHtml(iconText || "🎮") + '</span>';
      return game.rows.map(function (row) {
        var plays = Number(row.plays) || 0;
        var wins = Number(row.wins) || 0;
        var losses = Number(row.losses) || 0;
        var draws = Number(row.draws) || 0;
        var best = row.best_time_us != null
          ? formatTimeUs(row.best_time_us)
          : row.best_time_ms != null
            ? formatTime(row.best_time_ms)
          : row.best_score != null
            ? Number(row.best_score).toLocaleString("ja-JP")
            : "—";
        return '<tr>' +
          '<td><div class="kuro-profile-table-game">' + icon + '<strong>' + escapeHtml(game.title) + '</strong></div></td>' +
          '<td class="kuro-profile-table-mode">' + escapeHtml(modeLabel(row.mode)) + '</td>' +
          '<td class="kuro-profile-table-number">' + plays.toLocaleString("ja-JP") + '</td>' +
          '<td class="kuro-profile-table-number">' + wins.toLocaleString("ja-JP") + '</td>' +
          '<td class="kuro-profile-table-number">' + losses.toLocaleString("ja-JP") + '</td>' +
          '<td class="kuro-profile-table-number">' + draws.toLocaleString("ja-JP") + '</td>' +
          '<td class="kuro-profile-table-best">' + escapeHtml(best) + '</td>' +
        '</tr>';
      }).join("");
    }).join("");
    return summary +
      '<div class="kuro-profile-table-wrap">' +
        '<table class="kuro-profile-record-table">' +
          '<thead><tr><th>ゲーム</th><th>モード</th><th>プレイ</th><th>勝利</th><th>敗北</th><th>引分</th><th>最高記録</th></tr></thead>' +
          '<tbody>' + tableRows + '</tbody>' +
        '</table>' +
      '</div>';
  }

  async function loadD1PublicStoreCosmetics(userId) {
    if (window.kuroLoadPublicStoreCosmetics) return await window.kuroLoadPublicStoreCosmetics(userId);
    const response = await fetch("https://api.kurogame.cc.cd/api/kuro-economy/public-cosmetics?userId=" + encodeURIComponent(userId), {
      method: "GET", credentials: "same-origin", cache: "no-store", headers: { "Accept": "application/json" }
    });
    const payload = await response.json().catch(function () { return {}; });
    if (!response.ok || !payload || !payload.cosmetics) throw new Error(payload && payload.error || "装備情報を取得できませんでした。");
    return payload.cosmetics;
  }

  async function loadPublicProfileGameStats(userId) {
    try {
      var response = await fetch("/api/kuro-d1/public-profile-game-stats?userId=" + encodeURIComponent(String(userId || "")), {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
        headers: { accept: "application/json" }
      });
      var payload = await response.json().catch(function () { return null; });
      if (!response.ok || !payload || !Array.isArray(payload.stats)) {
        throw new Error(payload && payload.error || "Cloudflare D1からゲーム記録を取得できませんでした。");
      }
      return { data: payload.stats, error: null, source: "cloudflare-d1" };
    } catch (error) {
      console.error("KURO public profile game stats load failed:", error);
      return { data: null, error: error };
    }
  }

  async function loadD1PublicPlayerSummary(db, userId) {
    var url = "/api/kuro-d1/public-player-summary?userId=" + encodeURIComponent(String(userId || ""));
    try {
      var response = await fetch(url, {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
        headers: { accept: "application/json" }
      });
      var payload = await response.json().catch(function () { return null; });
      if (!response.ok || !payload || !payload.data ||
          !payload.data.level || !Array.isArray(payload.data.thresholds)) {
        throw new Error(payload && payload.error || "Cloudflareからプレイヤー情報を取得できませんでした。");
      }
      return { data: payload.data, error: null, source: "cloudflare-d1" };
    } catch (d1Error) {
      // Preserve the previous read path as an automatic rollback/fallback.
      console.warn("KURO D1 public player summary fallback:", d1Error);
      if (!db || !db.functions || typeof db.functions.invoke !== "function") throw d1Error;
      var fallback = await db.functions.invoke("kuro-public-coin-balance", { body: { userId: userId } });
      if (fallback.error) throw fallback.error;
      return {
        data: {
          currency: "P",
          balance: fallback.data && fallback.data.balance,
          level: fallback.data && fallback.data.level || { total_xp: 0, current_level: 1 },
          thresholds: Array.isArray(fallback.data && fallback.data.thresholds) ? fallback.data.thresholds : []
        },
        error: null,
        source: "cloudflare-d1-proxy"
      };
    }
  }

  function safeRpc(db, name, args, fallback) {
    try {
      return Promise.resolve(db.rpc(name, args)).catch(function (error) {
        return { data: fallback, error: error };
      });
    } catch (error) {
      return Promise.resolve({ data: fallback, error: error });
    }
  }


  async function getSignedInUser(db) {
    if (!db || !db.auth || typeof db.auth.getUser !== "function") return null;
    try {
      var result = await db.auth.getUser();
      var user = result && result.data && result.data.user;
      return user && !user.is_anonymous ? user : null;
    } catch (_) {
      return null;
    }
  }



  async function kuroSnsPublicApi(path) {
    var response = await fetch("/api/kuro-d1/public-profiles" + path, {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "Accept": "application/json" }
    });
    var payload = await response.json().catch(function () { return null; });
    if (!response.ok || payload == null || (payload && payload.error)) {
      throw new Error(payload && (payload.message || payload.error) || "KURO SNSとの通信に失敗しました。");
    }
    return payload;
  }

  async function kuroSnsApi(path, options) {
    var db = getDb();
    if (!db || !db.auth || typeof db.auth.getSession !== "function") {
      throw new Error("KURO SNSへ接続するにはログインが必要です。");
    }
    var sessionResult = await db.auth.getSession();
    if (sessionResult && sessionResult.error) throw sessionResult.error;
    var token = sessionResult && sessionResult.data && sessionResult.data.session && sessionResult.data.session.access_token;
    if (!token) throw new Error("KURO SNSへ接続するにはログインが必要です。");
    var requestOptions = options || {};
    var headers = new Headers(requestOptions.headers || {});
    headers.set("Accept", "application/json");
    headers.set("Authorization", "Bearer " + token);
    if (requestOptions.body !== undefined && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
    var response = await fetch("/kurosns-api/api" + path, {
      method: requestOptions.method || "GET",
      credentials: "same-origin",
      cache: "no-store",
      headers: headers,
      body: requestOptions.body === undefined ? undefined :
        (typeof requestOptions.body === "string" ? requestOptions.body : JSON.stringify(requestOptions.body))
    });
    var payload = await response.json().catch(function () { return null; });
    if (!response.ok || payload == null || (payload && payload.error)) {
      throw new Error(payload && (payload.message || payload.error) || "KURO SNSとの通信に失敗しました。");
    }
    return payload;
  }

  async function loadD1PublicProfile(userId, viewerId) {
    var params = new URLSearchParams({ id: String(userId || "") });
    if (viewerId) params.set("viewerId", String(viewerId));
    var response = await fetch("/api/kuro-d1/public-profiles?" + params.toString(), {
      method: "GET", credentials: "same-origin", cache: "no-store",
      headers: { accept: "application/json" }
    });
    var payload = await response.json().catch(function () { return null; });
    if (!response.ok || !payload || !payload.profile) {
      throw new Error(payload && payload.error || "Cloudflare D1 profile read failed");
    }
    return payload;
  }

  async function loadPublicProfile(db, userId, viewerId) {
    if (db && typeof db.from === "function") {
      function readOptional(label, factory) {
        try {
          return Promise.resolve(factory()).then(function (result) {
            if (result && result.error) {
              console.warn("KURO public profile optional read failed (" + label + "):", result.error);
            }
            return result || { data: null, count: null, error: new Error("No response") };
          }).catch(function (error) {
            console.warn("KURO public profile optional read failed (" + label + "):", error);
            return { data: null, count: null, error: error };
          });
        } catch (error) {
          console.warn("KURO public profile optional read failed (" + label + "):", error);
          return Promise.resolve({ data: null, count: null, error: error });
        }
      }

      var results = await Promise.all([
        db.from("profiles")
          .select("id,username,display_name,kuro_id,avatar_url,bio,created_at")
          .eq("id", userId).maybeSingle(),
        readOptional("followers count", function () {
          return db.from("follows").select("follower_id", { count: "exact", head: true }).eq("following_id", userId);
        }),
        readOptional("following count", function () {
          return db.from("follows").select("following_id", { count: "exact", head: true }).eq("follower_id", userId);
        }),
        viewerId && String(viewerId) !== String(userId)
          ? readOptional("viewer follow state", function () {
              return db.from("follows").select("follower_id")
                .eq("follower_id", viewerId).eq("following_id", userId).maybeSingle();
            })
          : Promise.resolve({ data: null, error: null }),
        readOptional("public external accounts", function () {
          return db.from("account_external_accounts")
            .select("id,category,service_name,account_name,profile_url")
            .eq("user_id", userId)
            .eq("is_public", true)
            .order("updated_at", { ascending: false })
            .limit(30);
        })
      ]);
      var profileResult = results[0], followersResult = results[1], followingResult = results[2],
          viewerFollowResult = results[3], externalAccountsResult = results[4];
      if (profileResult.error) throw profileResult.error;

      var externalVerificationRows = [];
      if (!externalAccountsResult.error && Array.isArray(externalAccountsResult.data) && externalAccountsResult.data.length) {
        var verificationResult = await readOptional("external account verification", function () {
          return db.from("account_external_account_verifications")
            .select("account_id,provider,provider_username,verified_at")
            .in("account_id", externalAccountsResult.data.map(function (item) { return item.id; }));
        });
        if (!verificationResult.error && Array.isArray(verificationResult.data)) {
          externalVerificationRows = verificationResult.data;
        }
      }
      var verifiedExternalAccountIds = new Set(externalVerificationRows.map(function (item) { return String(item.account_id); }));
      return {
        data: profileResult.data ? {
          ...profileResult.data,
          external_accounts: !externalAccountsResult.error && Array.isArray(externalAccountsResult.data)
            ? externalAccountsResult.data.map(function (item) {
                return Object.assign({}, item, { verified: verifiedExternalAccountIds.has(String(item.id)) });
              })
            : []
        } : null,
        counts: {
          followers: followersResult.error ? null : Number(followersResult.count) || 0,
          following: followingResult.error ? null : Number(followingResult.count) || 0
        },
        isFollowing: viewerId && String(viewerId) !== String(userId)
          ? (viewerFollowResult.error ? null : Boolean(viewerFollowResult.data))
          : false,
        error: null,
        source: "supabase-follows"
      };
    }
    var payload = await loadD1PublicProfile(userId, viewerId);
    return {
      data: payload.profile ? { ...payload.profile, external_accounts: [] } : null,
      counts: payload.counts || { followers: null, following: null },
      isFollowing: Boolean(payload.isFollowing),
      error: null,
      source: "cloudflare-sns-d1"
    };
  }

  function renderSocial(profile, counts, isSelf, signedIn) {
    var followers = counts.followers == null ? "—" : counts.followers.toLocaleString("ja-JP");
    var following = counts.following == null ? "—" : counts.following.toLocaleString("ja-JP");
    var followDisabled = !!signedIn && !viewerFollowStateAvailable;
    var followLabel = !signedIn
      ? "ログインしてフォロー"
      : followDisabled
        ? "状態を取得できません"
        : viewerFollowsProfile ? "フォロー中 · 解除" : "＋ フォロー";
    var followStatus = followDisabled
      ? "フォロー状態を確認できません。再読み込み後、もう一度お試しください。"
      : "";
    var actions = isSelf
      ? '<div class="kuro-profile-own-label">あなたのプロフィール</div>'
      : '<div class="kuro-profile-social-actions">' +
          '<button type="button" class="kuro-profile-follow-toggle"' + (followDisabled ? ' disabled aria-disabled="true"' : '') + '>' + followLabel + '</button>' +
          '<button type="button" class="kuro-profile-chat-open">チャット</button>' +
        '</div>';
    return '<aside class="kuro-profile-social-side">' +
      '<div class="kuro-profile-follow-stats">' +
        '<button type="button" data-kuro-profile-list="following"><strong>' + following + '</strong><span>フォロー中</span></button>' +
        '<button type="button" data-kuro-profile-list="followers"><strong>' + followers + '</strong><span>フォロワー</span></button>' +
      '</div>' +
      actions +
      '<p class="kuro-profile-social-status" id="kuroProfileSocialStatus" role="status" aria-live="polite">' + followStatus + '</p>' +
    '</aside>';
  }



  async function open(userId, options) {
    var id = String(userId || "");
    if (!UUID_RE.test(id)) throw new Error("プロフィールIDが正しくありません。");
    stopChatRefresh();
    var db = getDb();
    var host = getModal();
    var thisRequest = ++requestId;
    var moreButton = host.querySelector(".kuro-profile-sns-more");
    snsMoreAction = options && typeof options.onSnsMore === "function" ? options.onSnsMore : null;
    moreButton.hidden = !snsMoreAction;
    content.innerHTML = '<div class="kuro-profile-loading">プロフィールを読み込み中…</div>';
    host.hidden = false;
    host.querySelector(".kuro-profile-dialog").focus();
    currentProfile = null;
    viewerUser = null;
    viewerFollowsProfile = false;
    viewerFollowStateAvailable = true;
    if (!db) {
      content.innerHTML = '<div class="kuro-profile-error">プロフィール通信を開始できません。ページを再読み込みしてください。</div>';
      return;
    }
    try {
      var signedInUser = await getSignedInUser(db);
      var results = await Promise.all([
        loadPublicProfile(db, id, signedInUser && signedInUser.id),
        loadPublicProfileGameStats(id),
        loadD1PublicPlayerSummary(db, id).catch(function (error) { return { data: null, error: error }; }),
        loadD1PublicStoreCosmetics(id).then(function (data) { return { data: data, error: null }; }).catch(function (error) { return { data: {}, error: error }; })
      ]);
      if (thisRequest !== requestId) return;
      var profileResult = results[0], statsResult = results[1], playerSummaryResult = results[2];
      var followCounts = profileResult.counts || { followers: null, following: null };
      var coinBalanceResult = playerSummaryResult;
      var cosmeticsResult = results[3];
      var playerSummary = playerSummaryResult && !playerSummaryResult.error ? playerSummaryResult.data : {};
      var levelData = playerSummary.level || {};
      var currentLevel = Math.max(1, Math.floor(Number(levelData.current_level) || 1));
      var totalXp = Math.max(0, Math.floor(Number(levelData.total_xp) || 0));
      var levelThresholds = Array.isArray(playerSummary.thresholds) ? playerSummary.thresholds : [];
      function requiredXpForLevel(level) {
        var match = levelThresholds.find(function (item) { return Number(item.level) === level; });
        if (match) return Number(match.required_xp) || 0;
        var baseItem = levelThresholds.reduce(function (best, item) {
          return Number(item.level) > Number(best && best.level || 0) ? item : best;
        }, null);
        var baseLevel = Number(baseItem && baseItem.level || 10);
        var baseXp = Number(baseItem && baseItem.required_xp || 10000);
        var nextCount = Math.max(0, level - baseLevel);
        return baseXp + 2000 * nextCount + 100 * nextCount * (nextCount + 1);
      }
      var nextLevelXp = requiredXpForLevel(currentLevel + 1);
      var currentLevelXp = requiredXpForLevel(currentLevel);
      var levelProgress = Math.max(0, Math.min(100, nextLevelXp > currentLevelXp ? (totalXp - currentLevelXp) / (nextLevelXp - currentLevelXp) * 100 : 0));
      var cosmetics = cosmeticsResult && !cosmeticsResult.error && cosmeticsResult.data && typeof cosmeticsResult.data === "object" ? cosmeticsResult.data : {};
      if (profileResult.error) throw profileResult.error;
      if (!profileResult.data) {
        content.innerHTML = '<div class="kuro-profile-error">プロフィールが見つかりませんでした。</div>';
        return;
      }
      var profile = profileResult.data;
      currentProfile = profile;
      viewerUser = signedInUser;
      viewerFollowsProfile = Boolean(viewerUser && viewerUser.id !== id && profileResult.isFollowing);
      viewerFollowStateAvailable = !(viewerUser && viewerUser.id !== id) || profileResult.isFollowing !== null;
      if (thisRequest !== requestId) return;
      var isSelf = !!viewerUser && viewerUser.id === id;
      var name = profile.display_name || profile.username || "KUROユーザー";
      var handle = profile.username ? "@" + profile.username : "KUROユーザー";
      var equippedAvatar = cosmetics.avatar && typeof cosmetics.avatar === "object" ? cosmetics.avatar : null;
      var equippedFrame = cosmetics.frame && typeof cosmetics.frame === "object" ? cosmetics.frame : null;
      var equippedBackground = cosmetics.background && typeof cosmetics.background === "object" ? cosmetics.background : null;
      var equippedTheme = cosmetics.theme && typeof cosmetics.theme === "object" ? cosmetics.theme : null;
      var equippedBanner = cosmetics.banner && typeof cosmetics.banner === "object" ? cosmetics.banner : null;
      var equippedNameplate = cosmetics.nameplate && typeof cosmetics.nameplate === "object" ? cosmetics.nameplate : null;
      var profileAvatarUrl = safeImageUrl(profile.avatar_url);
      var cosmeticAvatarUrl = safeImageUrl(equippedAvatar && equippedAvatar.imageUrl);
      var avatarUrl = cosmeticAvatarUrl || (equippedAvatar && equippedAvatar.icon ? "" : profileAvatarUrl);
      var avatarFallbackLabel = String(equippedAvatar && equippedAvatar.icon || "♙");
      var avatar = avatarUrl
        ? '<img src="' + escapeHtml(avatarUrl) + '" alt="" class="kuro-profile-avatar-image">'
        : equippedAvatar && equippedAvatar.icon
          ? '<span class="kuro-profile-avatar-item">' + escapeHtml(equippedAvatar.icon) + '</span>'
          : '<svg viewBox="0 0 24 24" width="100%" height="100%" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="3.2"></circle><path d="M5.2 20c.6-3.2 3-5.2 6.8-5.2s6.2 2 6.8 5.2"></path></svg>';
      var frameRarity = equippedFrame && ["common","rare","epic","legendary"].includes(String(equippedFrame.rarity)) ? String(equippedFrame.rarity) : "";
      var frameClass = frameRarity ? " kuro-profile-frame-" + frameRarity : "";
      var frameImage = safeImageUrl(equippedFrame && equippedFrame.imageUrl);
      var frameImageClass = frameImage ? " kuro-profile-frame-image" : "";
      var frameLayerClass = frameImage && String(equippedFrame.frameLayerMode || "over") === "under" ? " kuro-profile-frame-under" : "";
      var frameImageStyle = frameImage ? ' style="--kuro-profile-frame-image:url(&quot;' + escapeHtml(frameImage) + '&quot;)"' : "";
      var backgroundImage = safeImageUrl(equippedBackground && equippedBackground.imageUrl);
      var backgroundIcon = equippedBackground && !backgroundImage ? String(equippedBackground.icon || "✦") : "";
      var backgroundStyle = backgroundImage
        ? ' style="background-image:linear-gradient(90deg,rgba(10,15,29,.9),rgba(10,15,29,.52)),url(\'' + escapeHtml(backgroundImage) + '\')"'
        : "";
      var profileWallpaperClass = backgroundImage ? " kuro-profile-has-wallpaper" : "";
      var profileWallpaperStyle = backgroundImage
        ? ' style="background-image:linear-gradient(125deg,rgba(8,14,28,.82),rgba(8,14,28,.88)),url(&quot;' + escapeHtml(backgroundImage) + '&quot;);background-size:cover;background-position:center"'
        : "";
      var themeClass = equippedTheme && equippedTheme.itemKey === "neon-theme"
        ? " kuro-profile-theme-neon"
        : equippedTheme && equippedTheme.itemKey === "kuro-classic-theme"
          ? " kuro-profile-theme-classic"
          : equippedTheme && ["rare","epic","legendary"].includes(String(equippedTheme.rarity))
            ? " kuro-profile-theme-" + String(equippedTheme.rarity)
            : "";
      var backgroundClass = equippedBackground && equippedBackground.itemKey === "midnight-background"
        ? " kuro-profile-background-midnight"
        : equippedBackground && equippedBackground.itemKey === "cyber-background"
          ? " kuro-profile-background-cyber"
          : equippedBackground && ["rare","epic","legendary"].includes(String(equippedBackground.rarity))
            ? " kuro-profile-background-" + String(equippedBackground.rarity)
            : "";
      var cosmeticChips = ["avatar","frame","background","theme","banner","nameplate"].map(function (slot) {
        var item = cosmetics[slot];
        return item && item.name
          ? '<span class="kuro-profile-cosmetic-chip"><span>' + escapeHtml(item.icon || "✦") + '</span>' + escapeHtml(item.name) + '</span>'
          : "";
      }).join("");
      var cosmeticBanner = equippedBackground
        ? '<div class="kuro-profile-cosmetic-banner' + backgroundClass + '"' + backgroundStyle + '><span class="kuro-profile-cosmetic-banner-icon">' + escapeHtml(backgroundIcon || (backgroundImage ? "" : "✦")) + '</span><span><small>PROFILE BACKGROUND</small><strong>' + escapeHtml(equippedBackground.name || "背景") + '</strong></span></div>'
        : "";
      var bannerImage = safeImageUrl(equippedBanner && equippedBanner.imageUrl);
      var bannerStyle = bannerImage
        ? ' style="background-image:linear-gradient(90deg,rgba(10,15,29,.78),rgba(10,15,29,.28)),url(&quot;' + escapeHtml(bannerImage) + '&quot;)"'
        : "";
      var extraBanner = equippedBanner
        ? '<div class="kuro-profile-extra-banner"' + bannerStyle + '><small>PROFILE BANNER</small><strong>' + escapeHtml(equippedBanner.name || "バナー") + '</strong></div>'
        : "";
      var nameplateHtml = equippedNameplate
        ? '<span class="kuro-profile-nameplate" title="' + escapeHtml(equippedNameplate.name || "ネーム装飾") + '">' + escapeHtml(name) + '</span>'
        : '<span>' + escapeHtml(name) + '</span>';
      var bio = String(profile.bio || "").trim();
      var bioHtml = bio
        ? escapeHtml(bio).replace(/\r\n|\r|\n/g, "<br>")
        : '<span class="kuro-profile-muted">自己紹介はまだ設定されていません。</span>';
      var socialLinks = profile.social_links && typeof profile.social_links === "object" ? profile.social_links : {};
      var socialLinkItems = [
        ["x_url","X","𝕏"],["instagram_url","Instagram","◎"],
        ["discord_url","Discord","◉"],["line_url","LINE","▣"]
      ].filter(function(item){return typeof socialLinks[item[0]]==="string"&&/^https:\/\//i.test(socialLinks[item[0]]);});
      var linkedAccountItems = Array.isArray(profile.external_accounts) ? profile.external_accounts : [];
      var linkedAccountsHtml = linkedAccountItems.map(function(item) {
        if (!item || typeof item !== "object") return "";
        var service = String(item.service_name || "外部サービス").slice(0, 40);
        var accountName = String(item.account_name || "").slice(0, 80);
        var category = String(item.category || "other");
        var icon = category === "game" ? "🎮" : category === "streaming" ? "📺" : category === "social" ? "💬" : "🔗";
        var safeUrl = "";
        try {
          var candidate = new URL(String(item.profile_url || ""));
          if (candidate.protocol === "https:" && !candidate.username && !candidate.password) safeUrl = candidate.href;
        } catch (_) {}
        var label = escapeHtml(service) + (accountName ? " · " + escapeHtml(accountName) : "");
        var verifiedBadge = item.verified === true
          ? '<small class="kuro-profile-external-verified" style="display:inline-block;margin-left:6px;color:#15803d;font-size:11px;font-weight:800">✓ 本人確認済み</small>'
          : "";
        return safeUrl
          ? '<a href="' + escapeHtml(safeUrl) + '" target="_blank" rel="noopener noreferrer"><span aria-hidden="true">' + icon + '</span>' + label + verifiedBadge + '</a>'
          : '<span class="kuro-profile-external-label"><span aria-hidden="true">' + icon + '</span>' + label + verifiedBadge + '</span>';
      }).filter(Boolean);
      var socialLinksHtml = socialLinkItems.length || linkedAccountsHtml.length
        ? '<section class="kuro-profile-external-links"><h3>外部アカウント</h3><div>' +
            socialLinkItems.map(function(item){
              return '<a href="' + escapeHtml(socialLinks[item[0]]) + '" target="_blank" rel="noopener noreferrer"><span aria-hidden="true">' + item[2] + '</span>' + item[1] + '</a>';
            }).join("") +
            linkedAccountsHtml.join("") +
          '</div></section>'
        : "";
      var coinBalance = coinBalanceResult && !coinBalanceResult.error ? Number(coinBalanceResult.data && coinBalanceResult.data.balance) : NaN;
      var coinBalanceLabel = Number.isFinite(coinBalance)
        ? Math.max(0, Math.floor(coinBalance)).toLocaleString("ja-JP") + "P"
        : "—P";
      var joined = profile.created_at ? new Date(profile.created_at) : null;
      var joinedLabel = joined && !Number.isNaN(joined.getTime())
        ? '<span class="kuro-profile-joined">KUROメンバー · ' + joined.toLocaleDateString("ja-JP") + ' 登録</span>'
        : "";
      content.innerHTML =
        '<div class="kuro-profile-custom-theme' + themeClass + profileWallpaperClass + '"' + profileWallpaperStyle + '>' +
        cosmeticBanner +
        extraBanner +
        (cosmeticChips ? '<section class="kuro-profile-cosmetic-strip" aria-label="装備中アイテム">' + cosmeticChips + '</section>' : '') +
        '<section class="kuro-profile-identity">' +
          '<div class="kuro-profile-identity-main"><div class="kuro-profile-avatar' + frameClass + frameImageClass + frameLayerClass + '"' + frameImageStyle + '>' + avatar + '</div>' +
          '<div class="kuro-profile-names"><h3 class="kuro-profile-name-line">' + nameplateHtml + '<span class="kuro-profile-level-badge">Lv.' + currentLevel.toLocaleString("ja-JP") + '</span></h3><p>' + escapeHtml(handle) + '</p>' +
          '<div class="kuro-profile-level-progress" aria-label="レベル経験値"><div><span>' + totalXp.toLocaleString("ja-JP") + ' / ' + nextLevelXp.toLocaleString("ja-JP") + ' XP</span><small>次のレベルまで ' + Math.max(0,nextLevelXp-totalXp).toLocaleString("ja-JP") + ' XP</small></div><i><b style="width:' + levelProgress.toFixed(1) + '%"></b></i></div>' +
          '<small>KURO ID：' + escapeHtml(profile.kuro_id || "未設定") + '</small>' + joinedLabel + '</div></div>' +
          renderSocial(profile, followCounts, isSelf, !!viewerUser) +
        '</section>' +
        '<section class="kuro-profile-bio"><h3>自己紹介</h3><p>' + bioHtml + '</p></section>' +
        socialLinksHtml +
        '<section class="kuro-profile-coin-balance" aria-label="公開KURO COIN残高">' +
          '<div class="kuro-profile-coin-copy"><span class="kuro-profile-coin-icon" aria-hidden="true">🪙</span><div><strong>KURO COIN</strong><small>公開残高</small></div></div>' +
          '<strong class="kuro-profile-coin-value">' + escapeHtml(coinBalanceLabel) + '</strong>' +
        '</section>' +
        '<div class="kuro-profile-social-panel kuro-profile-social-panel-wide" id="kuroProfileSocialPanel" hidden></div>' +
        '<section class="kuro-profile-records"><div class="kuro-profile-section-head"><h3>ゲーム記録</h3><span>ゲーム別・モード別</span></div>' +
          (statsResult.error
            ? '<div class="kuro-profile-error">ゲーム記録を読み込めませんでした。少し時間をおいて再度お試しください。</div>'
            : renderStats(statsResult.data || [])) +
        '</section>' +
        '</div>';
      var profileAvatarImage = content.querySelector(".kuro-profile-avatar-image");
      if (profileAvatarImage) {
        profileAvatarImage.addEventListener("error", function () {
          if (cosmeticAvatarUrl && profileAvatarImage.src !== cosmeticAvatarUrl) {
            profileAvatarImage.src = cosmeticAvatarUrl;
            return;
          }
          var fallbackAvatar = document.createElement("span");
          fallbackAvatar.className = "kuro-profile-avatar-item";
          fallbackAvatar.textContent = avatarFallbackLabel;
          profileAvatarImage.replaceWith(fallbackAvatar);
        });
      }
    } catch (error) {
      if (thisRequest !== requestId) return;
      console.error("KURO common profile load failed:", error);
      content.innerHTML = '<div class="kuro-profile-error">プロフィールを読み込めませんでした。通信状態を確認して、もう一度お試しください。</div>';
    }
  }

  async function refreshProfile() {
    if (!currentProfile) return;
    var id = currentProfile.id;
    var options = snsMoreAction ? { onSnsMore: snsMoreAction } : null;
    await open(id, options);
  }

  async function toggleFollow() {
    var db = getDb();
    if (!db || !currentProfile) return;
    var user = await getSignedInUser(db);
    if (!user) {
      setSocialStatus("フォローするにはKUROアカウントでログインしてください。");
      openSignIn();
      return;
    }
    if (user.id === currentProfile.id) {
      setSocialStatus("自分自身はフォローできません。");
      return;
    }
    if (!viewerFollowStateAvailable) {
      setSocialStatus("フォロー状態を確認できません。ページを再読み込みしてからもう一度お試しください。");
      return;
    }
    var targetId = currentProfile.id;
    var button = content.querySelector(".kuro-profile-follow-toggle");
    if (button) button.disabled = true;
    try {
      var existing = await db.from("follows")
        .select("follower_id")
        .eq("follower_id", user.id)
        .eq("following_id", targetId)
        .maybeSingle();
      if (existing.error) throw existing.error;
      var isFollowing = Boolean(existing.data);
      if (isFollowing) {
        var removed = await db.from("follows")
          .delete()
          .eq("follower_id", user.id)
          .eq("following_id", targetId);
        if (removed.error) throw removed.error;
      } else {
        var inserted = await db.from("follows")
          .insert({ follower_id: user.id, following_id: targetId });
        if (inserted.error && inserted.error.code !== "23505") throw inserted.error;
        sendKuroProfilePush(db, { type: "follow", targetUserId: targetId })
          .then(function (result) {
            if (result && result.sent === 0) console.warn("KURO follow push not delivered:", result);
          })
          .catch(function (pushError) { console.warn("KURO follow push skipped:", pushError); });
      }
      await refreshProfile();
    } catch (error) {
      if (button) button.disabled = false;
      setSocialStatus("フォローを更新できませんでした。通信状態を確認してください。");
      throw error;
    }
  }

  function setSocialStatus(message) {
    var status = content && content.querySelector("#kuroProfileSocialStatus");
    if (status) status.textContent = message || "";
  }

  function openSignIn() {
    if (typeof window.openAuthModal === "function") {
      window.openAuthModal("signin");
      return;
    }
    var button = document.getElementById("kuroAccountOpen") || document.getElementById("portal-account-button");
    if (button && typeof button.click === "function") button.click();
  }

  async function showFollowList(kind) {
    if (kind !== "followers" && kind !== "following") return;
    if (!currentProfile) return;
    var targetId = currentProfile.id;
    var panel = content.querySelector("#kuroProfileSocialPanel");
    if (!panel) return;
    panel.hidden = false;
    panel.innerHTML = '<div class="kuro-profile-loading">一覧を読み込み中…</div>';
    var isFollowers = kind === "followers";
    var rows = [];
    try {
      var db = getDb();
      if (!db || typeof db.from !== "function") throw new Error("Supabaseに接続できません。");
      var relationResult = isFollowers
        ? await db.from("follows").select("follower_id,created_at").eq("following_id", targetId).order("created_at", { ascending: false }).limit(500)
        : await db.from("follows").select("following_id,created_at").eq("follower_id", targetId).order("created_at", { ascending: false }).limit(500);
      if (relationResult.error) throw relationResult.error;
      var ids = (relationResult.data || []).map(function (row) {
        return String(isFollowers ? row.follower_id : row.following_id);
      });
      if (ids.length) {
        var profilesResult = await db.from("profiles")
          .select("id,username,display_name,avatar_url")
          .in("id", ids);
        if (profilesResult.error) throw profilesResult.error;
        var profileMap = new Map((profilesResult.data || []).map(function (profile) {
          return [String(profile.id), profile];
        }));
        rows = ids.map(function (id) { return profileMap.get(id); }).filter(Boolean);
      }
    } catch (followListError) {
      console.warn("KURO SNS Supabase follow-list read failed:", followListError);
      panel.innerHTML = '<p class="kuro-profile-empty">フォロー情報を読み込めませんでした。ログイン状態と通信を確認してください。</p>';
      return;
    }
    if (!rows.length) {
      panel.innerHTML = '<div class="kuro-profile-list-head"><strong>' + (isFollowers ? "フォロワー" : "フォロー中") + '</strong><button type="button" class="kuro-profile-list-close" aria-label="閉じる">×</button></div><p class="kuro-profile-empty">' + (isFollowers ? "まだフォロワーはいません。" : "まだフォローしているユーザーはいません。") + '</p>';
      panel.querySelector(".kuro-profile-list-close").addEventListener("click", function () { panel.hidden = true; });
      return;
    }
    panel.innerHTML =
      '<div class="kuro-profile-list-head"><strong>' + (isFollowers ? "フォロワー" : "フォロー中") + '</strong><button type="button" class="kuro-profile-list-close" aria-label="閉じる">×</button></div>' +
      '<div class="kuro-profile-list-items">' + rows.map(function (profile) {
        var avatarUrl = safeImageUrl(profile.avatar_url);
        var avatar = avatarUrl
          ? '<img src="' + escapeHtml(avatarUrl) + '" alt="" class="kuro-profile-list-avatar">'
          : '<span class="kuro-profile-list-avatar kuro-profile-list-fallback"><svg viewBox="0 0 24 24" width="100%" height="100%" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="3.2"></circle><path d="M5.2 20c.6-3.2 3-5.2 6.8-5.2s6.2 2 6.8 5.2"></path></svg></span>';
        return '<button type="button" class="kuro-profile-list-user" data-kuro-profile-list-user="' + escapeHtml(profile.id) + '">' + avatar +
          '<span><strong>' + escapeHtml(profile.display_name || profile.username || "KUROユーザー") + '</strong><small>@' + escapeHtml(profile.username || "user") + '</small></span><span class="kuro-profile-list-arrow">›</span></button>';
      }).join("") + '</div>';
    panel.querySelector(".kuro-profile-list-close").addEventListener("click", function () { panel.hidden = true; });
  }

  async function openDirectChat() {
    var db = getDb();
    if (!db || !currentProfile) return;
    await ensureD1ChatAdapter(db);
    var user = await getSignedInUser(db);
    if (!user) {
      setSocialStatus("チャットを使うにはKUROアカウントでログインしてください。");
      openSignIn();
      return;
    }
    if (user.id === currentProfile.id) {
      setSocialStatus("自分自身とのチャットは開始できません。");
      return;
    }
    stopChatRefresh();
    var targetId = currentProfile.id;
    var panel = content.querySelector("#kuroProfileSocialPanel");
    if (!panel) return;
    panel.hidden = false;
    panel.innerHTML =
      '<section class="kuro-profile-chat-panel">' +
        '<div class="kuro-profile-chat-head"><div><strong>チャット</strong><small>' + escapeHtml(currentProfile.display_name || currentProfile.username || "KUROユーザー") + '</small></div><div class="kuro-profile-chat-head-actions"><button type="button" class="kuro-profile-chat-refresh" aria-label="更新">↻</button><button type="button" class="kuro-profile-chat-close" aria-label="閉じる">×</button></div></div>' +
        '<div class="kuro-profile-chat-messages" id="kuroProfileChatMessages"><p class="kuro-profile-loading">会話を準備しています…</p></div>' +
        '<form id="kuroProfileChatForm" class="kuro-profile-chat-form"><input id="kuroProfileChatInput" type="text" maxlength="1000" autocomplete="off" placeholder="メッセージを入力…" required><button type="submit">送信</button></form>' +
        '<p class="kuro-profile-chat-note" id="kuroProfileChatStatus" role="status" aria-live="polite">1対1のKURO SNSチャットを共通で使用します。</p>' +
      '</section>';
    try {
      var pair = [user.id, targetId].sort();
      var lookup = await db.from("chat_conversations").select("id,user_a,user_b").eq("user_a", pair[0]).eq("user_b", pair[1]).maybeSingle();
      if (lookup.error) throw lookup.error;
      var conversation = lookup.data;
      if (!conversation) {
        var created = await db.from("chat_conversations").insert({ user_a: pair[0], user_b: pair[1], created_by: user.id }).select("id,user_a,user_b").single();
        if (created.error) {
          var retry = await db.from("chat_conversations").select("id,user_a,user_b").eq("user_a", pair[0]).eq("user_b", pair[1]).maybeSingle();
          if (retry.error || !retry.data) throw created.error;
          conversation = retry.data;
        } else {
          conversation = created.data;
        }
      }
      if (!conversation || !conversation.id) throw new Error("チャットの会話を作成できませんでした。");
      chatConversationId = conversation.id;
      await loadChatMessages();
      chatRefreshTimer = window.setInterval(function () {
        if (!modal || modal.hidden || !chatConversationId) return;
        loadChatMessages().catch(function (error) { console.warn("KURO profile chat refresh failed:", error); });
      }, 5000);
      var input = content.querySelector("#kuroProfileChatInput");
      if (input) input.focus();
    } catch (error) {
      var messages = content.querySelector("#kuroProfileChatMessages");
      if (messages) messages.innerHTML = '<p class="kuro-profile-error">チャットを開始できませんでした。ログイン状態とチャット権限を確認してください。</p>';
      throw error;
    }
  }

  async function loadChatMessages() {
    var db = getDb();
    var conversationId = chatConversationId;
    var box = content && content.querySelector("#kuroProfileChatMessages");
    if (!db || !conversationId || !box) return;
    var result = await db.from("chat_messages").select("id,sender_id,content,created_at").eq("conversation_id", conversationId).order("created_at", { ascending: false }).limit(60);
    if (result.error) throw result.error;
    var rows = (result.data || []).slice().reverse();
    if (!rows.length) {
      box.innerHTML = '<p class="kuro-profile-chat-empty">まだメッセージはありません。最初のメッセージを送ってみましょう。</p>';
      return;
    }
    var wasNearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    box.innerHTML = rows.map(function (row) {
      var mine = !!viewerUser && row.sender_id === viewerUser.id;
      return '<div class="kuro-profile-chat-line ' + (mine ? "is-mine" : "is-peer") + '"><div class="kuro-profile-chat-bubble">' +
        '<p>' + escapeHtml(row.content).replace(/\r\n|\r|\n/g, "<br>") + '</p><time>' + escapeHtml(formatMessageTime(row.created_at)) + '</time></div></div>';
    }).join("");
    if (wasNearBottom || rows.length) box.scrollTop = box.scrollHeight;
  }

  async function sendChatMessage() {
    if (chatSending) return;
    var db = getDb();
    var input = content && content.querySelector("#kuroProfileChatInput");
    var status = content && content.querySelector("#kuroProfileChatStatus");
    var message = String(input && input.value || "").trim();
    if (!db || !chatConversationId || !viewerUser || !message) return;
    if (Array.from(message).length > 1000) {
      if (status) status.textContent = "メッセージは1000文字以内で入力してください。";
      return;
    }
    chatSending = true;
    var button = content.querySelector("#kuroProfileChatForm button");
    if (button) button.disabled = true;
    try {
      var result = await db.from("chat_messages").insert({
        conversation_id: chatConversationId,
        sender_id: viewerUser.id,
        content: message
      }).select("id").single();
      if (result.error) throw result.error;
      var conversationId = chatConversationId;
      await db.from("chat_conversations").update({ updated_at: new Date().toISOString() }).eq("id", conversationId);
      input.value = "";
      if (status) status.textContent = "送信しました。";
      await loadChatMessages();
      if (currentProfile) {
        sendKuroProfilePush(db, { messageId: result.data.id })
          .then(function (pushResult) {
            if (pushResult && pushResult.sent === 0) console.warn("KURO chat push not delivered:", pushResult);
          })
          .catch(function (pushError) { console.warn("KURO Cloudflare chat push skipped:", pushError); });
      }
    } catch (error) {
      if (status) status.textContent = "送信できませんでした。内容を確認して再度お試しください。";
      throw error;
    } finally {
      chatSending = false;
      if (button) button.disabled = false;
    }
  }

  function openSelf() {
    var db = getDb();
    if (!db) return;
    db.auth.getUser().then(function (result) {
      var user = result && result.data && result.data.user;
      if (result && !result.error && user && !user.is_anonymous) return open(user.id);
      return null;
    }).catch(function (error) {
      console.warn("KURO own profile lookup failed:", error);
    });
  }

  document.addEventListener("click", function (event) {
    var target = event.target && event.target.closest
      ? event.target.closest("[data-kuro-profile-user], [data-kuro-profile-self]")
      : null;
    if (!target) return;
    if (target.hasAttribute("data-kuro-profile-self")) {
      event.preventDefault();
      openSelf();
      return;
    }
    var userId = target.getAttribute("data-kuro-profile-user");
    if (!userId) return;
    event.preventDefault();
    event.stopPropagation();
    open(userId).catch(showSocialError);
  }, true);

  document.addEventListener("keydown", function (event) {
    if (event.key !== "Enter" && event.key !== " ") return;
    var target = event.target && event.target.closest
      ? event.target.closest("[data-kuro-profile-self]")
      : null;
    if (!target) return;
    event.preventDefault();
    openSelf();
  });


  var levelXpPollTimer = null;
  var levelXpPollInFlight = false;
  var levelXpPollUserId = null;
  var levelXpSeenLedgerIds = Object.create(null);
  var levelXpSeenReady = false;
  var levelXpPollErrorLogged = false;
  var levelXpVisibilityHandler = null;
  var levelXpKnownLevel = 1;

  function stopLevelXpNotifications() {
    if (levelXpPollTimer) window.clearInterval(levelXpPollTimer);
    levelXpPollTimer = null;
    if (levelXpVisibilityHandler) {
      document.removeEventListener("visibilitychange", levelXpVisibilityHandler);
    }
    levelXpVisibilityHandler = null;
    levelXpPollUserId = null;
    levelXpPollInFlight = false;
    levelXpSeenLedgerIds = Object.create(null);
    levelXpSeenReady = false;
    levelXpPollErrorLogged = false;
    levelXpKnownLevel = 1;
  }

  async function loadD1LevelActivity(db) {
    var sessionResult = await db.auth.getSession();
    if (sessionResult && sessionResult.error) throw sessionResult.error;
    var token = sessionResult && sessionResult.data && sessionResult.data.session && sessionResult.data.session.access_token;
    if (!token) throw new Error("ログイン状態を確認できません。");
    var response = await fetch("/api/kuro-economy/level-activity", {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "Authorization": "Bearer " + token, "Accept": "application/json" }
    });
    var payload = await response.json().catch(function () { return {}; });
    if (!response.ok) throw new Error(payload && payload.error || "XP履歴を取得できませんでした。");
    return payload;
  }

  async function pollLevelXpNotifications(db, userId) {
    if (!userId || levelXpPollUserId !== userId || levelXpPollInFlight ||
        document.visibilityState === "hidden") return;
    levelXpPollInFlight = true;
    try {
      var activity = await loadD1LevelActivity(db);
      var rows = Array.isArray(activity.ledger) ? activity.ledger : [];
      var nextSeen = Object.create(null);
      var newRows = [];
      rows.forEach(function (row) {
        var rowId = String(row && row.id || "");
        if (!rowId) return;
        if (levelXpSeenReady && !levelXpSeenLedgerIds[rowId]) newRows.push(row);
        nextSeen[rowId] = true;
      });
      levelXpSeenLedgerIds = nextSeen;
      if (!levelXpSeenReady) {
        // On the first successful read, establish a baseline instead of replaying old XP.
        levelXpSeenReady = true;
        newRows = [];
      }

      var earnedXp = newRows.reduce(function (total, row) {
        return total + Math.max(0, Math.floor(Number(row.xp_amount) || 0));
      }, 0);
      if (earnedXp > 0) {
        var current = activity.level;
        if (current) {
          var nextLevel = Math.max(1, Number(current.current_level) || 1);
          if (nextLevel > levelXpKnownLevel) {
            showLevelUpEffect(levelXpKnownLevel, nextLevel);
          }
          levelXpKnownLevel = Math.max(levelXpKnownLevel, nextLevel);
        }
      }
      levelXpPollErrorLogged = false;
    } catch (error) {
      if (!levelXpPollErrorLogged) {
        console.warn("KURO level XP notification polling failed:", error);
        levelXpPollErrorLogged = true;
      }
    } finally {
      levelXpPollInFlight = false;
    }
  }

  function initLevelXpNotifications() {
    // Use authenticated HTTPS polling for XP notifications. This avoids making
    // the profile/level UI depend on a browser WebSocket connection.
    if (window.location.pathname !== "/games/" && window.location.pathname !== "/games" &&
        window.location.pathname !== "/games/index.html") return;
    var db = getDb();
    if (!db || !db.auth || typeof db.auth.getUser !== "function") return;

    db.auth.getUser().then(async function (result) {
      if (result && result.error) throw result.error;
      var user = result && result.data && result.data.user;
      if (!user || user.is_anonymous || !UUID_RE.test(String(user.id || ""))) return;

      stopLevelXpNotifications();
      var baseline = await loadD1LevelActivity(db);
      levelXpKnownLevel = Math.max(1, Number(baseline.level && baseline.level.current_level) || 1);

      // Seed recent D1 ledger IDs so existing history never appears as a new alert.
      var initialSeen = Object.create(null);
      (Array.isArray(baseline.ledger) ? baseline.ledger : []).forEach(function (row) {
        if (row && row.id) initialSeen[String(row.id)] = true;
      });
      levelXpSeenLedgerIds = initialSeen;
      levelXpSeenReady = true;

      levelXpPollUserId = user.id;
      levelXpVisibilityHandler = function () {
        if (document.visibilityState === "visible") {
          pollLevelXpNotifications(db, user.id);
        }
      };
      document.addEventListener("visibilitychange", levelXpVisibilityHandler);
      levelXpPollTimer = window.setInterval(function () {
        pollLevelXpNotifications(db, user.id);
      }, 8000);
      // Run once immediately; when baseline loading failed, the first successful
      // poll only seeds IDs and intentionally does not replay historical alerts.
      pollLevelXpNotifications(db, user.id);
    }).catch(function (error) {
      console.warn("KURO level XP notification setup failed:", error);
    });
  }

  initLevelXpNotifications();
  window.addEventListener("beforeunload", stopLevelXpNotifications);

  window.KuroProfile = { open: open, close: close };
})();
