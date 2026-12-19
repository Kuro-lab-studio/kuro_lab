(() => {
  "use strict";
  const SUPABASE_URL = "https://cprvpphlfpmiegjiutjn.supabase.co";
  const PUBLISHABLE_KEY = "sb_publishable_BYPUfB0lrh26jV8_6ZQnpQ_wfAKOVyn";
  const $ = selector => document.querySelector(selector);
  async function cloudflareFetch(input, init) {
    const request = new Request(input, init || {});
    const target = new URL(request.url);
    if (target.origin !== SUPABASE_URL) return fetch(request);
    const bodyBuffer = ["GET", "HEAD"].includes(request.method) ? new ArrayBuffer(0) : await request.clone().arrayBuffer();
    const bytes = new Uint8Array(bodyBuffer);
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    const bodyBase64 = bytes.length ? btoa(binary) : "";
    const headers = Object.fromEntries(request.headers.entries());
    const proxyResponse = await fetch("/api/cloudflare-relay", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: target.pathname + target.search, method: request.method, headers, bodyBase64, clientId: "admin-console" })
    });
    let result;
    try { result = await proxyResponse.json(); }
    catch (_) { throw new Error("CloudflareプロキシからJSON以外の応答が返されました。"); }
    if (!proxyResponse.ok || !result || typeof result.status !== "number") throw new Error(result?.error || "Cloudflare経由の通信に失敗しました。");
    let responseBody = result.bodyText ?? "";
    if (result.isBinary && result.bodyBase64) {
      const raw = atob(result.bodyBase64), out = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
      responseBody = out;
    }
    return new Response([204, 205, 304].includes(result.status) ? null : responseBody, { status: result.status, headers: result.headers || {} });
  }
  const db = window.supabase.createClient(SUPABASE_URL, PUBLISHABLE_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    global: { fetch: cloudflareFetch }
  });
  const roles = { support: "サポート", moderator: "モデレーター", admin: "管理者", owner: "オーナー" };
  const statusLabels = { operational: "稼働中", degraded: "一部不調", outage: "障害", unknown: "未確認", unconfigured: "未設定" };
  const severityLabels = { critical: "重大", warning: "警告", maintenance: "メンテナンス", info: "お知らせ" };
  const incidentLabels = { investigating: "調査中", monitoring: "監視中", resolved: "復旧済み" };
  const componentOptions = [
    ["", "KUROLAB 全体"], ["portal", "KUROLAB 公式サイト"], ["sns", "KURO SNS"],
    ["games", "KURO GAMES"], ["market", "KURO MARKET"], ["chat", "KURO Chat"],
    ["app-db", "共通アプリデータベース"], ["admin-db", "管理データベース"],
    ["store-db", "ストアデータベース"], ["market-db", "マーケット稼働データベース"],
    ["cloudflare-provider", "Cloudflare"], ["supabase-provider", "Supabase"],
    ["cloudinary-provider", "Cloudinary"]
  ];
  let session = null;

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"]/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]);
  }
  function dateLabel(value) {
    if (!value) return "—";
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString("ja-JP");
  }
  function setResult(selector, message, kind) {
    const node = $(selector);
    node.textContent = message || "";
    node.className = "result" + (kind ? " " + kind : "");
  }
  async function getToken() {
    const current = await db.auth.getSession();
    if (current.error) throw current.error;
    session = current.data.session;
    const token = session?.access_token;
    if (!token) throw new Error("ログイン状態が切れました。KUROADMINに戻ってログインしてください。");
    return token;
  }
  async function adminApi(url, options) {
    const token = await getToken();
    const response = await fetch(url, {
      credentials: "same-origin",
      cache: "no-store",
      ...options,
      headers: {
        "Accept": "application/json",
        "Authorization": "Bearer " + token,
        ...(options?.body ? { "Content-Type": "application/json" } : {}),
        ...(options?.headers || {})
      }
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) throw new Error(data?.error || "管理APIの処理に失敗しました。");
    return data;
  }
  async function publicApi(url) {
    const response = await fetch(url, { credentials: "same-origin", cache: "no-store", headers: { "Accept": "application/json" } });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) throw new Error(data?.error || "稼働状況を取得できませんでした。");
    return data;
  }
  function renderSummary(data) {
    const components = data.components || [];
    const active = components.filter(item => !["unconfigured"].includes(item.status));
    const healthy = active.filter(item => item.status === "operational").length;
    const attention = active.filter(item => ["degraded", "outage", "unknown"].includes(item.status)).length;
    const overall = data.overall || {};
    $("#overall-status").textContent = statusLabels[overall.status] || "未確認";
    $("#component-count").textContent = active.length + " / " + components.length;
    $("#healthy-count").textContent = healthy;
    $("#attention-count").textContent = attention;
    $("#monitor-updated").textContent = "最終監視完了：" + dateLabel(data.monitoring?.last_completed_at) +
      (data.monitoring?.fresh ? " · 監視データは最新です" : " · 監視データが古いか、まだありません");
    $("#component-grid").innerHTML = components.map(item => {
      const status = item.status || "unknown";
      return '<article class="component"><div class="component-head"><strong>' + escapeHtml(item.name) +
        '</strong><span class="status-pill ' + escapeHtml(status) + '">' + escapeHtml(statusLabels[status] || status) +
        '</span></div><p>' + escapeHtml(item.group) + " · " + escapeHtml(item.description || "") +
        '</p><p>応答時間：' + (item.last_latency_ms == null ? "—" : escapeHtml(item.last_latency_ms + " ms")) +
        " · 24時間稼働率：" + (item.uptime_24h == null ? "—" : escapeHtml(item.uptime_24h + "%")) +
        '</p><p>最終確認：' + escapeHtml(dateLabel(item.last_checked_at)) +
        (item.last_error ? " · " + escapeHtml(item.last_error) : "") + '</p></article>';
    }).join("") || '<div class="empty">監視対象がありません。</div>';
  }
  function componentSelect(selected) {
    return componentOptions.map(option =>
      '<option value="' + escapeHtml(option[0]) + '"' + (String(selected ?? "") === option[0] ? " selected" : "") + '>' +
      escapeHtml(option[1]) + '</option>'
    ).join("");
  }
  function selectOptions(source, selected, labels) {
    return Object.keys(source).map(value =>
      '<option value="' + value + '"' + (value === selected ? " selected" : "") + '>' +
      escapeHtml(labels[value] || value) + '</option>'
    ).join("");
  }
  function renderIncidents(items) {
    if (!items.length) {
      $("#incident-list").innerHTML = '<div class="empty">登録済みの障害情報はありません。</div>';
      return;
    }
    $("#incident-list").innerHTML = items.map(item => {
      return '<article class="incident" data-id="' + escapeHtml(item.id) + '">' +
        '<div class="incident-top"><strong>' + escapeHtml(item.title) + '</strong>' +
        '<span class="status-pill ' + (item.status === "resolved" ? "operational" : "degraded") + '">' +
        escapeHtml(incidentLabels[item.status] || item.status) + '</span></div>' +
        '<div class="incident-meta">' + escapeHtml(item.service_name) + " · " +
        escapeHtml(severityLabels[item.severity] || item.severity) + " · " +
        escapeHtml(item.source === "auto" ? "自動監視" : "手動登録") + " · " +
        escapeHtml(dateLabel(item.started_at)) + '</div>' +
        '<form class="edit-form incident-edit">' +
        '<div class="field"><label>対象サービス</label><select name="component_id">' + componentSelect(item.component_id) + '</select></div>' +
        '<div class="field"><label>重要度</label><select name="severity">' + selectOptions(severityLabels, item.severity, severityLabels) + '</select></div>' +
        '<div class="field wide"><label>タイトル</label><input name="title" maxlength="120" required value="' + escapeHtml(item.title) + '"></div>' +
        '<div class="field wide"><label>詳細・利用者への案内</label><textarea name="message" maxlength="2000" required>' + escapeHtml(item.message) + '</textarea></div>' +
        '<div class="field"><label>進捗状況</label><select name="status">' + selectOptions(incidentLabels, item.status, incidentLabels) + '</select></div>' +
        '<div class="edit-actions"><button class="btn primary" type="submit">変更を保存</button></div>' +
        '</form></article>';
    }).join("");
  }
  function renderAudit(items) {
    if (!items.length) {
      $("#audit-list").innerHTML = '<div class="empty">管理操作履歴はまだありません。</div>';
      return;
    }
    $("#audit-list").innerHTML = items.map(item => {
      let detail = {};
      try { detail = JSON.parse(item.details || "{}"); } catch (_) {}
      const title = detail.title || detail.after?.title || "インシデント情報";
      const action = item.action === "created" ? "新規登録" : "内容を更新";
      return '<article class="audit-row"><strong>' + escapeHtml(action + " · " + title) +
        '</strong><p>' + escapeHtml(roles[item.actor_role] || item.actor_role) + " · 管理者ID " +
        escapeHtml(String(item.actor_user_id || "").slice(0, 8) + "…") + " · " +
        escapeHtml(dateLabel(item.created_at)) + '</p></article>';
    }).join("");
  }
  async function reloadAll() {
    $("#reload").disabled = true;
    try {
      const values = await Promise.all([
        publicApi("/api/status/summary"),
        publicApi("/api/status/incidents"),
        adminApi("/api/status/admin/audit", { method: "GET" })
      ]);
      renderSummary(values[0]);
      renderIncidents(values[1].incidents || []);
      renderAudit(values[2].items || []);
    } catch (error) {
      $("#component-grid").innerHTML = '<div class="empty">' + escapeHtml(error.message) + '</div>';
      setResult("#form-result", error.message, "error");
    } finally {
      $("#reload").disabled = false;
    }
  }
  async function verifyAdmin() {
    const current = await db.auth.getSession();
    if (current.error) throw current.error;
    session = current.data.session;
    if (!session?.user) {
      location.replace("/admin-center/?returnTo=" + encodeURIComponent("/admin-center/status.html"));
      return;
    }
    if (window.KuroSecurityGate?.verify) await window.KuroSecurityGate.verify(db, "center");
    const token = session.access_token;
    const response = await fetch("/api/kurogame-admin/admin-check", {
      method: "GET",
      headers: { "Authorization": "Bearer " + token, "Accept": "application/json" },
      credentials: "same-origin",
      cache: "no-store"
    });
    const result = await response.json().catch(() => null);
    const role = String(result?.role || "").trim().toLowerCase();
    if (!response.ok || result?.isAdmin !== true || result.userId !== session.user.id || !Object.prototype.hasOwnProperty.call(roles, role)) {
      throw new Error(result?.error || "KUROADMINのサポート・モデレーター・管理者・オーナー権限が必要です。");
    }
    $("#signed-role").textContent = roles[role] + " · " + (session.user.email || "管理者");
    $("#dashboard").hidden = false;
    await reloadAll();
  }

  $("#incident-form").addEventListener("submit", async event => {
    event.preventDefault();
    const button = $("#incident-submit");
    button.disabled = true;
    setResult("#form-result", "登録しています…");
    try {
      await adminApi("/api/status/admin/incidents", {
        method: "POST",
        body: JSON.stringify({
          component_id: $("#incident-component").value || null,
          severity: $("#incident-severity").value,
          status: $("#incident-status").value,
          title: $("#incident-title").value,
          message: $("#incident-message").value
        })
      });
      $("#incident-form").reset();
      setResult("#form-result", "公開ステータスへ反映しました。", "ok");
      await reloadAll();
    } catch (error) {
      setResult("#form-result", error.message, "error");
    } finally {
      button.disabled = false;
    }
  });
  $("#incident-list").addEventListener("submit", async event => {
    const form = event.target.closest(".incident-edit");
    if (!form) return;
    event.preventDefault();
    const card = form.closest("[data-id]");
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      const values = new FormData(form);
      await adminApi("/api/status/admin/incidents/" + encodeURIComponent(card.dataset.id), {
        method: "PATCH",
        body: JSON.stringify({
          component_id: values.get("component_id") || null,
          severity: values.get("severity"),
          title: values.get("title"),
          message: values.get("message"),
          status: values.get("status")
        })
      });
      await reloadAll();
    } catch (error) {
      alert(error.message);
    } finally {
      button.disabled = false;
    }
  });
  $("#reload").addEventListener("click", reloadAll);
  db.auth.onAuthStateChange((event) => {
    if (event === "SIGNED_OUT") location.replace("/admin-center/");
  });
  verifyAdmin().catch(error => {
    $("#auth-error").hidden = false;
    $("#auth-error").textContent = error?.message || "管理者認証に失敗しました。KUROADMINへ戻って再ログインしてください。";
  });
})();