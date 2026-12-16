(function () {
  "use strict";

  const SUPABASE_URL = "https://cprvpphlfpmiegjiutjn.supabase.co";
  const PUBLISHABLE_KEY = "sb_publishable_BYPUfB0lrh26jV8_6ZQnpQ_wfAKOVyn";
  const PROJECT_REF = "cprvpphlfpmiegjiutjn";
  const $ = (id) => document.getElementById(id);
  // This page is now the authentication destination itself; discard any stale
  // homepage-to-account redirect left by an earlier login attempt.
  try { localStorage.removeItem("kuro_auth_return_path"); } catch (_) {}

  function sessionClientId() {
    try {
      let value = sessionStorage.getItem("kuro_account_client_id");
      if (!value) {
        value = "account-" + (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
        sessionStorage.setItem("kuro_account_client_id", value);
      }
      return value;
    } catch (_) {
      return "account-settings";
    }
  }

  async function kuroRelayFetch(input, init) {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.origin !== SUPABASE_URL) return fetch(request);

    const bytes = new Uint8Array(await request.arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(i + 0x8000, bytes.length)));
    }
    const headers = {};
    request.headers.forEach((value, key) => { headers[key] = value; });
    const proxy = await fetch("/api/cloudflare-relay", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: url.pathname + url.search,
        method: request.method,
        headers,
        bodyBase64: bytes.length ? btoa(binary) : "",
        clientId: sessionClientId()
      })
    });
    let result;
    try { result = await proxy.json(); }
    catch (_) { throw new Error("Cloudflare中継サーバーの応答を読み取れませんでした。"); }
    if (!proxy.ok || !result || typeof result.status !== "number") {
      throw new Error(result && result.error || "Cloudflare中継通信に失敗しました。");
    }
    let body = null;
    if (result.isBinary && result.bodyBase64) {
      const raw = atob(result.bodyBase64);
      const output = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) output[i] = raw.charCodeAt(i);
      body = output;
    } else if (result.bodyText !== undefined && ![204, 205, 304].includes(result.status)) {
      body = result.bodyText;
    }
    return new Response(body, {
      status: result.status,
      headers: result.headers || { "Content-Type": "application/json" }
    });
  }

  if (!window.supabase || typeof window.supabase.createClient !== "function") {
    $("accountLoggedOut").hidden = false;
    $("accountLoggedOut").querySelector("p").textContent = "認証システムを読み込めませんでした。ページを再読み込みしてください。";
    return;
  }

  const client = window.supabase.createClient(SUPABASE_URL, PUBLISHABLE_KEY, {
    global: { fetch: kuroRelayFetch },
    auth: { autoRefreshToken: true, persistSession: true, detectSessionInUrl: true }
  });

  let currentUser = null;
  let accountHasPassword = false;
  let busy = false;
  let externalAccountRows = [];
  let editingExternalAccountId = null;

  function setStatus(id, message, kind) {
    const node = $(id);
    node.textContent = message || "";
    node.classList.toggle("error", kind === "error");
    node.classList.toggle("success", kind === "success");
  }

  function setBusy(button, state, text) {
    button.disabled = state;
    if (text) button.textContent = text;
  }

  function getProviders(user) {
    const providers = user && user.app_metadata && user.app_metadata.providers;
    return Array.isArray(providers) ? providers.map((value) => String(value)) : [];
  }

  function getReadableName(profile, user) {
    return (profile && (profile.display_name || profile.username))
      || (user && user.user_metadata && (user.user_metadata.display_name || user.user_metadata.username || user.user_metadata.full_name))
      || "KUROアカウント";
  }

  async function loadAccount(authenticatedUser) {
    let user = authenticatedUser || null;
    if (!user) {
      const { data: sessionData, error: sessionError } = await client.auth.getSession();
      if (sessionError) throw sessionError;
      if (!sessionData.session) {
        currentUser = null;
        $("accountLoggedOut").hidden = false;
        $("accountUser").hidden = true;
        $("accountPasswordCard").hidden = true;
        $("accountEmailCard").hidden = true;
        $("accountProfileCard").hidden = true;
        $("accountExternalAccountsCard").hidden = true;
        $("accountDeleteCard").hidden = true;
        return;
      }
      const { data, error } = await client.auth.getUser();
      user = !error && data.user ? data.user : null;
    }
    if (!user || user.is_anonymous) {
      currentUser = null;
      $("accountLoggedOut").hidden = false;
      $("accountUser").hidden = true;
      $("accountPasswordCard").hidden = true;
      $("accountEmailCard").hidden = true;
      $("accountExternalAccountsCard").hidden = true;
      $("accountDeleteCard").hidden = true;
      return;
    }

    currentUser = user;
    const providers = getProviders(currentUser);
    accountHasPassword = currentUser.app_metadata?.kuro_password_configured === true || (providers.includes("email") && currentUser.user_metadata?.kuro_password_configured !== false);
    const needsSetup = !accountHasPassword;

    let profile = null;
    const { data: profileData, error: profileError } = await client
      .from("profiles")
      .select("username,display_name,bio")
      .eq("id", currentUser.id)
      .maybeSingle();
    if (!profileError) profile = profileData;

    $("accountDisplayName").textContent = getReadableName(profile, currentUser);
    $("accountBioInput").value = profile && typeof profile.bio === "string" ? profile.bio : "";
    $("accountProfileCard").hidden = false;
    $("accountExternalAccountsCard").hidden = false;
    try {
      await loadExternalAccounts();
      setStatus("accountExternalStatus", "", "");
    } catch (externalError) {
      console.error("KURO external accounts load failed", externalError);
      setStatus("accountExternalStatus", externalError && externalError.message || "外部アカウントを読み込めませんでした。", "error");
    }
    $("accountUser").hidden = false;
    $("accountLoggedOut").hidden = true;
    $("accountPasswordCard").hidden = false;
    $("accountEmailCard").hidden = false;
    $("accountCurrentEmail").value = currentUser.email || "";
    $("accountDeleteCard").hidden = false;

    $("accountPasswordIntro").textContent = needsSetup
      ? "このアカウントにはまだパスワードが設定されていません。ここで設定すると、KUROLAB・SNS・GAMES共通で使えます。"
      : "KUROLAB・KURO SNS・KURO GAMES共通のパスワードを変更します。";
    $("accountCurrentWrap").hidden = needsSetup;
    $("accountCurrentPassword").required = !needsSetup;
    $("accountPasswordSubmit").textContent = needsSetup ? "パスワードを設定" : "パスワードを変更";
    $("accountDeletePasswordWrap").hidden = !accountHasPassword;
    $("accountDeletePassword").required = accountHasPassword;
    $("accountDeleteReauthHint").hidden = accountHasPassword;
    $("accountDeleteSubmit").disabled = true;

    if (new URLSearchParams(location.search).get("setup") === "1" && needsSetup) {
      setStatus("accountPasswordStatus", "初回パスワードを設定すると、共通アカウントの準備が完了します。", "success");
    }
  }


  const EXTERNAL_ACCOUNT_TABLE = "account_external_accounts";
  const EXTERNAL_ACCOUNT_LIMIT = 30;
  const EXTERNAL_CATEGORY_LABELS = Object.freeze({
    game: "ゲーム",
    social: "SNS・ソーシャル",
    streaming: "配信",
    other: "その他"
  });

  function safeExternalProfileUrl(value) {
    const raw = String(value || "").trim();
    if (!raw) return "";
    try {
      const url = new URL(raw);
      if (url.protocol !== "https:" || url.username || url.password || url.href.length > 500) return "";
      return url.href;
    } catch (_) {
      return "";
    }
  }

  async function loadExternalAccounts() {
    if (!currentUser) return;
    const { data, error } = await client.from(EXTERNAL_ACCOUNT_TABLE)
      .select("id,category,service_name,account_name,profile_url,is_public,created_at,updated_at")
      .eq("user_id", currentUser.id)
      .order("updated_at", { ascending: false })
      .limit(EXTERNAL_ACCOUNT_LIMIT);
    if (error) throw error;
    externalAccountRows = Array.isArray(data) ? data : [];
    renderExternalAccounts();
  }

  function renderExternalAccounts() {
    const list = $("accountExternalList");
    if (!list) return;
    list.replaceChildren();

    if (!externalAccountRows.length) {
      const empty = document.createElement("p");
      empty.className = "account-external-empty";
      empty.textContent = "まだ外部アカウントは登録されていません。上のフォームから追加できます。";
      list.appendChild(empty);
      return;
    }

    externalAccountRows.forEach((row) => {
      const item = document.createElement("article");
      item.className = "account-external-item";

      const main = document.createElement("div");
      main.className = "account-external-main";

      const title = document.createElement("strong");
      title.className = "account-external-title";
      const href = safeExternalProfileUrl(row.profile_url);
      if (href) {
        const anchor = document.createElement("a");
        anchor.href = href;
        anchor.target = "_blank";
        anchor.rel = "noopener noreferrer";
        anchor.textContent = String(row.service_name || "外部サービス");
        title.appendChild(anchor);
      } else {
        title.textContent = String(row.service_name || "外部サービス");
      }

      const meta = document.createElement("span");
      meta.className = "account-external-meta";
      meta.textContent = (EXTERNAL_CATEGORY_LABELS[row.category] || "その他") + " · " + String(row.account_name || "");

      const visibility = document.createElement("span");
      visibility.className = "account-external-visibility " + (row.is_public ? "public" : "private");
      visibility.textContent = row.is_public ? "公開プロフィールに表示中" : "非公開";

      main.append(title, meta, visibility);

      const actions = document.createElement("div");
      actions.className = "account-external-actions";
      [
        ["edit", "編集", ""],
        ["toggle", row.is_public ? "非公開にする" : "公開にする", ""],
        ["delete", "削除", "danger"]
      ].forEach(([action, label, extraClass]) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "account-button" + (extraClass ? " " + extraClass : "");
        button.dataset.externalAction = action;
        button.dataset.externalId = String(row.id || "");
        button.textContent = label;
        actions.appendChild(button);
      });

      item.append(main, actions);
      list.appendChild(item);
    });
  }

  function resetExternalAccountForm() {
    editingExternalAccountId = null;
    $("accountExternalForm").reset();
    $("accountExternalSubmit").textContent = "アカウントを追加";
    $("accountExternalCancel").hidden = true;
  }

  function startExternalAccountEdit(row) {
    editingExternalAccountId = row.id;
    $("accountExternalCategory").value = row.category || "other";
    $("accountExternalService").value = row.service_name || "";
    $("accountExternalName").value = row.account_name || "";
    $("accountExternalUrl").value = row.profile_url || "";
    $("accountExternalPublic").checked = row.is_public === true;
    $("accountExternalSubmit").textContent = "変更を保存";
    $("accountExternalCancel").hidden = false;
    $("accountExternalForm").scrollIntoView({ behavior: "smooth", block: "center" });
    $("accountExternalService").focus();
  }

  $("accountExternalCancel").addEventListener("click", resetExternalAccountForm);

  $("accountExternalForm").addEventListener("submit", async function (event) {
    event.preventDefault();
    if (busy || !currentUser) return;

    const category = $("accountExternalCategory").value;
    const serviceName = String($("accountExternalService").value || "").trim();
    const accountName = String($("accountExternalName").value || "").trim();
    const rawUrl = String($("accountExternalUrl").value || "").trim();
    const profileUrl = safeExternalProfileUrl(rawUrl);

    if (!Object.prototype.hasOwnProperty.call(EXTERNAL_CATEGORY_LABELS, category)) {
      setStatus("accountExternalStatus", "カテゴリーを選択してください。", "error");
      return;
    }
    if (!serviceName || serviceName.length > 40 || !accountName || accountName.length > 80) {
      setStatus("accountExternalStatus", "サービス名は40文字以内、アカウント名は80文字以内で入力してください。", "error");
      return;
    }
    if (rawUrl && !profileUrl) {
      setStatus("accountExternalStatus", "プロフィールURLは認証情報を含まないHTTPSのURLを入力してください。", "error");
      return;
    }
    if (!editingExternalAccountId && externalAccountRows.length >= EXTERNAL_ACCOUNT_LIMIT) {
      setStatus("accountExternalStatus", "登録できる外部アカウントは最大30件です。", "error");
      return;
    }

    busy = true;
    const button = $("accountExternalSubmit");
    const originalLabel = editingExternalAccountId ? "変更を保存" : "アカウントを追加";
    setBusy(button, true, "保存中…");
    setStatus("accountExternalStatus", "", "");
    try {
      const auth = await client.auth.getUser();
      if (auth.error || !auth.data || !auth.data.user || auth.data.user.id !== currentUser.id) {
        throw new Error("ログイン状態を確認できません。再ログインしてください。");
      }
      const values = {
        category,
        service_name: serviceName,
        account_name: accountName,
        profile_url: profileUrl,
        is_public: $("accountExternalPublic").checked,
        updated_at: new Date().toISOString()
      };

      if (editingExternalAccountId) {
        const { data, error } = await client.from(EXTERNAL_ACCOUNT_TABLE)
          .update(values)
          .eq("id", editingExternalAccountId)
          .eq("user_id", currentUser.id)
          .select("id")
          .maybeSingle();
        if (error) throw error;
        if (!data) throw new Error("更新できるアカウントが見つかりません。再読み込みしてください。");
      } else {
        const { data, error } = await client.from(EXTERNAL_ACCOUNT_TABLE)
          .insert({ ...values, user_id: currentUser.id })
          .select("id")
          .single();
        if (error) throw error;
        if (!data) throw new Error("アカウントを保存できませんでした。");
      }

      resetExternalAccountForm();
      await loadExternalAccounts();
      setStatus("accountExternalStatus", "外部アカウントを保存しました。", "success");
    } catch (error) {
      console.error("KURO external account save failed", error);
      setStatus("accountExternalStatus", error && error.message || "保存できませんでした。", "error");
    } finally {
      busy = false;
      setBusy(button, false, originalLabel);
      button.textContent = editingExternalAccountId ? "変更を保存" : "アカウントを追加";
    }
  });

  $("accountExternalList").addEventListener("click", async function (event) {
    const button = event.target.closest("[data-external-action]");
    if (!button || busy || !currentUser) return;
    const row = externalAccountRows.find((item) => String(item.id) === String(button.dataset.externalId || ""));
    if (!row) return;

    const action = button.dataset.externalAction;
    if (action === "edit") {
      startExternalAccountEdit(row);
      return;
    }
    if (action === "delete" && !window.confirm("この外部アカウントを削除しますか？")) return;

    busy = true;
    button.disabled = true;
    try {
      const auth = await client.auth.getUser();
      if (auth.error || !auth.data || !auth.data.user || auth.data.user.id !== currentUser.id) {
        throw new Error("ログイン状態を確認できません。再ログインしてください。");
      }

      if (action === "toggle") {
        const { data, error } = await client.from(EXTERNAL_ACCOUNT_TABLE)
          .update({ is_public: !row.is_public, updated_at: new Date().toISOString() })
          .eq("id", row.id)
          .eq("user_id", currentUser.id)
          .select("id")
          .maybeSingle();
        if (error) throw error;
        if (!data) throw new Error("公開設定を変更できませんでした。再読み込みしてください。");
        setStatus("accountExternalStatus", row.is_public ? "非公開に変更しました。" : "公開プロフィールに表示する設定にしました。", "success");
      } else if (action === "delete") {
        const { data, error } = await client.from(EXTERNAL_ACCOUNT_TABLE)
          .delete()
          .eq("id", row.id)
          .eq("user_id", currentUser.id)
          .select("id")
          .maybeSingle();
        if (error) throw error;
        if (!data) throw new Error("削除できるアカウントが見つかりません。再読み込みしてください。");
        if (String(editingExternalAccountId || "") === String(row.id)) resetExternalAccountForm();
        setStatus("accountExternalStatus", "外部アカウントを削除しました。", "success");
      }
      await loadExternalAccounts();
    } catch (error) {
      console.error("KURO external account action failed", error);
      setStatus("accountExternalStatus", error && error.message || "操作に失敗しました。", "error");
    } finally {
      busy = false;
      button.disabled = false;
    }
  });

  $("accountEmailForm").addEventListener("submit", async function (event) {
    event.preventDefault();
    if (busy || !currentUser) return;
    const newEmail = String($("accountNewEmail").value || "").trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(newEmail) || newEmail.length > 254) {
      setStatus("accountEmailStatus", "有効なメールアドレスを入力してください。", "error");
      return;
    }
    if (newEmail === String(currentUser.email || "").toLowerCase()) {
      setStatus("accountEmailStatus", "現在と同じメールアドレスです。", "error");
      return;
    }
    if (!window.confirm("確認メールなしでメールアドレスを変更します。よろしいですか？")) return;
    busy = true;
    const button = $("accountEmailSubmit");
    setBusy(button, true, "変更中…");
    setStatus("accountEmailStatus", "", "");
    try {
      const auth = await client.auth.getUser();
      if (auth.error || !auth.data?.user || auth.data.user.id !== currentUser.id) {
        throw new Error("ログイン状態を確認できません。再ログインしてください。");
      }
      const { data, error } = await client.functions.invoke("change-email", { body: { email: newEmail } });
      if (error) throw error;
      if (!data?.success) throw new Error(data?.error || "メールアドレスを変更できませんでした。");
      currentUser = { ...currentUser, email: data.email || newEmail };
      $("accountCurrentEmail").value = currentUser.email;
      $("accountNewEmail").value = "";
      setStatus("accountEmailStatus", "メールアドレスを変更しました。次回から新しいアドレスでログインできます。", "success");
    } catch (error) {
      console.error("KURO account email update failed", error);
      setStatus("accountEmailStatus", error?.message || "メールアドレスを変更できませんでした。", "error");
    } finally {
      busy = false;
      setBusy(button, false, "メールアドレスを変更");
    }
  });

  $("accountBioForm").addEventListener("submit", async function (event) {
    event.preventDefault();
    if (busy || !currentUser) return;
    const bio = String($("accountBioInput").value || "").trim();
    if (bio.length > 160) {
      setStatus("accountBioStatus", "自己紹介は160文字以内にしてください。", "error");
      return;
    }
    busy = true;
    const button = $("accountBioSubmit");
    setBusy(button, true, "保存中…");
    setStatus("accountBioStatus", "", "");
    try {
      const auth = await client.auth.getUser();
      if (auth.error || !auth.data || !auth.data.user || auth.data.user.id !== currentUser.id) {
        throw new Error("ログイン状態を確認できません。再ログインしてください。");
      }
      const { data, error } = await client.from("profiles")
        .update({ bio, updated_at: new Date().toISOString() })
        .eq("id", auth.data.user.id)
        .select("bio")
        .single();
      if (error) throw error;
      $("accountBioInput").value = data.bio || "";
      setStatus("accountBioStatus", "保存しました。KURO Lab・KURO SNS・KURO GAMESに共通で反映されます。", "success");
    } catch (error) {
      console.error("KURO common profile bio save failed", error);
      setStatus("accountBioStatus", error && error.message || "自己紹介を保存できませんでした。", "error");
    } finally {
      busy = false;
      setBusy(button, false, "自己紹介を保存");
    }
  });

  async function signInWithUsername(username, password) {
    const gateResponse = await fetch("https://api.kurogame.cc.cd/api/kuro-auth/gate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ operation: "issue", authAction: "login", identity: username })
    });
    const gatePayload = await gateResponse.json().catch(() => ({}));
    if (!gateResponse.ok || !gatePayload.success || !gatePayload.token) {
      throw new Error(gatePayload.message || "認証保護サービスで確認できませんでした。再度お試しください。");
    }
    const response = await kuroRelayFetch(SUPABASE_URL + "/functions/v1/username-auth", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "apikey": PUBLISHABLE_KEY
      },
      body: JSON.stringify({ action: "login", identity: username, username, password, gateToken: gatePayload.token })
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || !payload.session) {
      throw new Error(payload.error || "ユーザーネームまたはパスワードが正しくありません。");
    }
    const applied = await client.auth.setSession({
      access_token: payload.session.access_token,
      refresh_token: payload.session.refresh_token
    });
    if (applied.error) throw applied.error;
    return applied.data && applied.data.user ? applied.data.user : payload.user || null;
  }

  $("accountLoginForm").addEventListener("submit", async function (event) {
    event.preventDefault();
    if (busy) return;
    const identity = $("accountLoginIdentity").value.trim();
    const password = $("accountLoginPassword").value;
    if (!identity || !password) return;
    busy = true;
    const button = $("accountLoginSubmit");
    setBusy(button, true, "ログイン中…");
    setStatus("accountLoginStatus", "", "");
    try {
      const authenticatedUser = await signInWithUsername(identity, password);
      $("accountLoginPassword").value = "";
      await loadAccount(authenticatedUser);
      if (!currentUser) throw new Error("ログインは完了しましたが、アカウント情報を確認できませんでした。ページを再読み込みしてください。");
      setStatus("accountLoginStatus", "ログインしました。アカウント管理を続けられます。", "success");
    } catch (error) {
      console.error("KURO account login failed", error);
      setStatus("accountLoginStatus", error && error.message || "ログインできませんでした。", "error");
    } finally {
      busy = false;
      setBusy(button, false, "ログイン");
    }
  });

  async function beginOAuthLogin(provider, buttonId, label) {
    if (busy) return;
    busy = true;
    const button = $(buttonId);
    setBusy(button, true, label + "へ移動中…");
    setStatus("accountLoginStatus", "", "");
    try {
      const result = await client.auth.signInWithOAuth({
        provider,
        options: { redirectTo: location.origin + "/account/" }
      });
      if (result.error) throw result.error;
    } catch (error) {
      console.error("KURO account OAuth login failed", provider, error);
      setStatus("accountLoginStatus", error && error.message || label + "ログインを開始できませんでした。", "error");
      busy = false;
      setBusy(button, false, label + "でログイン");
    }
  }

  $("accountGoogleLogin").addEventListener("click", function () {
    beginOAuthLogin("google", "accountGoogleLogin", "Google");
  });
  $("accountAppleLogin").addEventListener("click", function () {
    beginOAuthLogin("apple", "accountAppleLogin", "Apple");
  });
  $("accountDiscordLogin").addEventListener("click", function () {
    beginOAuthLogin("discord", "accountDiscordLogin", "Discord");
  });

  $("accountPasswordForm").addEventListener("submit", async function (event) {
    event.preventDefault();
    if (busy || !currentUser) return;
    const currentPassword = $("accountCurrentPassword").value;
    const newPassword = $("accountNewPassword").value;
    const confirmPassword = $("accountConfirmPassword").value;
    if (newPassword.length < 8 || newPassword.length > 72) {
      setStatus("accountPasswordStatus", "新しいパスワードは8〜72文字で入力してください。", "error");
      return;
    }
    if (newPassword !== confirmPassword) {
      setStatus("accountPasswordStatus", "確認用パスワードが一致しません。", "error");
      return;
    }

    busy = true;
    const button = $("accountPasswordSubmit");
    const original = button.textContent;
    setBusy(button, true, "確認中…");
    setStatus("accountPasswordStatus", "", "");
    try {
      if (accountHasPassword && !currentPassword) throw new Error("現在のパスワードを入力してください。");
      setBusy(button, true, "Supabaseで本人確認中…");
      const { data: changed, error: changeError } = await client.functions.invoke("change-password", {
        body: {
          currentPassword: accountHasPassword ? currentPassword : undefined,
          newPassword,
          confirmPassword
        }
      });
      if (changeError) throw new Error(await readFunctionError(changeError));
      if (!changed || changed.success !== true) {
        throw new Error(changed?.error || "パスワードを変更できませんでした。");
      }

      const refreshed = await client.auth.getUser();
      if (refreshed.error || !refreshed.data.user) throw new Error("パスワードは変更されました。再ログインして状態を更新してください。");
      currentUser = refreshed.data.user;
      accountHasPassword = currentUser.app_metadata?.kuro_password_configured === true || (getProviders(currentUser).includes("email") && currentUser.user_metadata?.kuro_password_configured !== false);
      $("accountCurrentPassword").value = "";
      $("accountNewPassword").value = "";
      $("accountConfirmPassword").value = "";
      $("accountCurrentWrap").hidden = !accountHasPassword;
      $("accountCurrentPassword").required = accountHasPassword;
      $("accountPasswordIntro").textContent = accountHasPassword
        ? "KUROLAB・KURO SNS・KURO GAMES共通のパスワードを変更します。"
        : "パスワードを設定しました。次回から共通アカウントでログインできます。";
      $("accountPasswordSubmit").textContent = accountHasPassword ? "パスワードを変更" : "パスワードを設定";
      $("accountDeletePasswordWrap").hidden = !accountHasPassword;
      $("accountDeletePassword").required = accountHasPassword;
      $("accountDeleteReauthHint").hidden = accountHasPassword;
      setStatus("accountPasswordStatus",
        "パスワードを設定・変更しました。KUROLAB・SNS・GAMESで共通して使えます。",
        "success");
    } catch (error) {
      console.error("KURO account password update failed", error);
      setStatus("accountPasswordStatus", error && error.message || "パスワードを変更できませんでした。", "error");
    } finally {
      busy = false;
      setBusy(button, false, original);
      if (accountHasPassword) button.textContent = "パスワードを変更";
    }
  });

  function updateDeleteButton() {
    const ready = $("accountDeleteAgree").checked
      && $("accountDeletePhrase").value.trim() === "削除する";
    $("accountDeleteSubmit").disabled = !ready || busy;
  }
  $("accountDeleteAgree").addEventListener("change", updateDeleteButton);
  $("accountDeletePhrase").addEventListener("input", updateDeleteButton);

  async function readFunctionError(error) {
    if (error && error.context && typeof error.context.json === "function") {
      try {
        const payload = await error.context.json();
        if (payload && payload.error) return payload.error;
      } catch (_) {}
    }
    return error && error.message || "アカウントを削除できませんでした。";
  }

  $("accountDeleteForm").addEventListener("submit", async function (event) {
    event.preventDefault();
    if (busy || !currentUser) return;
    updateDeleteButton();
    if ($("accountDeleteSubmit").disabled) return;

    const password = $("accountDeletePassword").value;
    if (accountHasPassword && !password) {
      setStatus("accountDeleteStatus", "本人確認のため、現在のパスワードを入力してください。", "error");
      return;
    }

    const accepted = window.confirm("KUROLAB・SNS・GAMES共通アカウントと関連データを削除します。この操作は取り消せません。続けますか？");
    if (!accepted) return;

    busy = true;
    const button = $("accountDeleteSubmit");
    setBusy(button, true, "削除しています…");
    setStatus("accountDeleteStatus", "本人確認と削除処理を実行しています。画面を閉じないでください。", "");
    try {
      const { data, error } = await client.functions.invoke("delete-account", {
        body: {
          confirmation: "削除する",
          password: accountHasPassword ? password : undefined
        }
      });
      if (error) throw new Error(await readFunctionError(error));
      if (!data || data.success !== true) throw new Error(data && data.error || "削除を完了できませんでした。");
      try { await client.auth.signOut({ scope: "local" }); } catch (_) {}
      try { localStorage.removeItem("sb-" + PROJECT_REF + "-auth-token"); } catch (_) {}
      $("accountPasswordCard").hidden = true;
      $("accountDeleteCard").hidden = true;
      $("accountUser").hidden = true;
      $("accountLoggedOut").hidden = false;
      $("accountLoggedOut").querySelector("strong").textContent = "アカウントを削除しました";
      $("accountLoggedOut").querySelector("p").textContent = "KUROLAB共通アカウントと関連データの削除が完了しました。トップページへ移動できます。";
      $("accountLoggedOut").querySelector("a").textContent = "KUROLABトップへ";
      $("accountLoggedOut").querySelector("a").href = "/";
      setStatus("accountDeleteStatus", "アカウントを削除しました。", "success");
    } catch (error) {
      console.error("KURO account deletion failed", error);
      setStatus("accountDeleteStatus", error && error.message || "アカウントを削除できませんでした。", "error");
    } finally {
      busy = false;
      if (!currentUser) button.disabled = true;
      else {
        button.textContent = "アカウントを削除する";
        updateDeleteButton();
      }
    }
  });

  client.auth.onAuthStateChange(function (event, session) {
    if (event === "SIGNED_IN" && session && !currentUser) {
      window.setTimeout(function () {
        loadAccount().catch(function (error) {
          console.error("KURO account OAuth session restore failed", error);
          setStatus("accountLoginStatus", "ログイン後のアカウント情報を読み込めませんでした。再読み込みしてください。", "error");
        });
      }, 0);
    }
    if (event === "SIGNED_OUT" && currentUser) {
      currentUser = null;
      $("accountUser").hidden = true;
      $("accountProfileCard").hidden = true;
      $("accountPasswordCard").hidden = true;
      $("accountEmailCard").hidden = true;
      $("accountDeleteCard").hidden = true;
      $("accountLoggedOut").hidden = false;
    }
  });

  loadAccount().catch(function (error) {
    console.error("KURO account page load failed", error);
    $("accountLoggedOut").hidden = false;
    $("accountLoggedOut").querySelector("p").textContent = "アカウント情報を読み込めませんでした。ページを再読み込みしてください。";
  });
})();