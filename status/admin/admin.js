(() => {
  "use strict";
  const $ = selector => document.querySelector(selector);
  const statusLabels = { investigating: "調査中", monitoring: "監視中", resolved: "復旧済み" };
  const severityLabels = { critical: "重大", warning: "警告", maintenance: "メンテナンス", info: "お知らせ" };
  const tokenKey = "kurolab-status-admin-token";
  const tokenInput = $("#admin-token");
  tokenInput.value = sessionStorage.getItem(tokenKey) || "";

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, char => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[char]);
  }
  function notify(selector, message, kind = "") {
    const node = $(selector);
    node.textContent = message;
    node.className = "admin-result " + kind;
  }
  function authHeaders() {
    const token = tokenInput.value.trim();
    if (token) sessionStorage.setItem(tokenKey, token);
    return { "Content-Type": "application/json", "Authorization": "Bearer " + token };
  }
  async function api(url, options = {}) {
    const response = await fetch(url, {
      credentials: "same-origin",
      cache: "no-store",
      ...options,
      headers: { ...authHeaders(), ...(options.headers || {}) }
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) throw new Error(data?.error || "処理に失敗しました。");
    return data;
  }
  async function loadIncidents() {
    const target = $("#admin-incidents");
    try {
      const response = await fetch("/api/status/incidents", { cache: "no-store", headers: { "Accept": "application/json" } });
      const data = await response.json();
      if (!response.ok) throw new Error(data?.error || "障害情報を取得できませんでした。");
      const incidents = data.incidents || [];
      if (!incidents.length) {
        target.innerHTML = '<div class="empty-state">登録済みの障害情報はありません。</div>';
        return;
      }
      target.innerHTML = incidents.map(item => {
        const severity = severityLabels[item.severity] || "情報";
        const status = statusLabels[item.status] || "状態不明";
        return '<article class="incident-card" data-incident-id="' + escapeHtml(item.id) + '">' +
          '<div class="incident-top"><div class="incident-title">' + escapeHtml(item.title) +
          '</div><span class="severity">' + escapeHtml(severity) + " ・ " + escapeHtml(status) +
          '</span></div><p class="incident-details">' + escapeHtml(item.message) +
          '</p><div class="incident-meta"><span>' + escapeHtml(item.service_name) +
          '</span><span>' + escapeHtml(new Date(item.started_at).toLocaleString("ja-JP")) +
          '</span><span>' + escapeHtml(item.source === "auto" ? "自動監視" : "手動登録") +
          '</span></div><div class="incident-admin"><label>進捗 <select class="incident-status">' +
          '<option value="investigating"' + (item.status === "investigating" ? " selected" : "") + '>調査中</option>' +
          '<option value="monitoring"' + (item.status === "monitoring" ? " selected" : "") + '>監視中</option>' +
          '<option value="resolved"' + (item.status === "resolved" ? " selected" : "") + '>復旧済み</option>' +
          '</select></label><button type="button" class="save-incident-status">状態を更新</button></div></article>';
      }).join("");
    } catch (error) {
      target.innerHTML = '<div class="empty-state">' + escapeHtml(error.message) + "</div>";
    }
  }

  tokenInput.addEventListener("input", () => sessionStorage.setItem(tokenKey, tokenInput.value));
  $("#incident-form").addEventListener("submit", async event => {
    event.preventDefault();
    const button = $("#incident-submit");
    button.disabled = true;
    notify("#form-result", "登録しています…");
    try {
      const data = await api("/api/status/admin/incidents", {
        method: "POST",
        body: JSON.stringify({
          component_id: $("#incident-component").value || null,
          severity: $("#incident-severity").value,
          status: $("#incident-status").value,
          title: $("#incident-title").value,
          message: $("#incident-message").value
        })
      });
      notify("#form-result", "公開しました。", "ok");
      $("#incident-form").reset();
      await loadIncidents();
      notify("#auth-message", "管理者認証に成功しました。", "ok");
    } catch (error) {
      notify("#form-result", error.message, "error");
      if (error.message.includes("認証")) notify("#auth-message", error.message, "error");
    } finally {
      button.disabled = false;
    }
  });

  $("#admin-incidents").addEventListener("click", async event => {
    const button = event.target.closest(".save-incident-status");
    if (!button) return;
    const card = button.closest("[data-incident-id]");
    const id = card?.dataset.incidentId;
    const status = card?.querySelector(".incident-status")?.value;
    if (!id || !status) return;
    button.disabled = true;
    try {
      await api("/api/status/admin/incidents/" + encodeURIComponent(id), {
        method: "PATCH",
        body: JSON.stringify({ status })
      });
      notify("#auth-message", "障害情報を更新しました。", "ok");
      await loadIncidents();
    } catch (error) {
      notify("#auth-message", error.message, "error");
    } finally {
      button.disabled = false;
    }
  });
  $("#reload-incidents").addEventListener("click", loadIncidents);
  loadIncidents();
})();
