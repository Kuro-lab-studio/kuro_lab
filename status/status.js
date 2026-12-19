(() => {
  "use strict";
  const statusText = {
    operational: "正常稼働",
    degraded: "一部不安定",
    outage: "障害発生",
    unknown: "未確認",
    unconfigured: "監視未接続"
  };
  const severityText = {
    critical: "重大",
    warning: "警告",
    maintenance: "メンテナンス",
    info: "お知らせ"
  };
  const progressText = {
    investigating: "調査中",
    monitoring: "監視中",
    resolved: "復旧済み"
  };
  const $ = (selector, root = document) => root.querySelector(selector);
  let range = "24h";
  let refreshBusy = false;

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, char => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[char]);
  }
  function formatTime(value) {
    if (!value) return "データなし";
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return "データなし";
    return new Intl.DateTimeFormat("ja-JP", {
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit"
    }).format(date);
  }
  function badge(status) {
    const key = statusText[status] ? status : "unknown";
    return '<span class="status-pill status-' + key + '"><i class="status-dot"></i>' + statusText[key] + "</span>";
  }
  function componentGroups(components) {
    const groups = new Map();
    for (const component of components || []) {
      const group = component.group || "その他";
      if (!groups.has(group)) groups.set(group, []);
      groups.get(group).push(component);
    }
    return [...groups.entries()];
  }
  function renderComponents(components) {
    const target = $("#components");
    const groups = componentGroups(components);
    if (!groups.length) {
      target.innerHTML = '<div class="empty-state">監視対象の情報を取得できませんでした。</div>';
      return;
    }
    target.innerHTML = groups.map(([group, items]) =>
      '<section class="component-group"><h3>' + escapeHtml(group) + "</h3><div class=\"component-list\">" +
      items.map(item => {
        const status = item.status || "unknown";
        const referenceOnly = item.metrics_mode === "reference";
        const metricLabel = referenceOnly
          ? "関連機能の参考情報"
          : (item.last_latency_ms == null ? "応答時間 —" : "応答 " + Number(item.last_latency_ms) + " ms") +
            " · " + (item.uptime_24h == null ? "稼働率 —" : "24時間 " + Number(item.uptime_24h).toFixed(2) + "%");
        const last = item.last_checked_at
          ? (referenceOnly ? "情報確認 " : "確認 ") + formatTime(item.last_checked_at)
          : "チェック待ち";
        return '<article class="component-card"><div class="component-main"><div class="component-name">' +
          escapeHtml(item.name) + '</div><div class="component-description">' + escapeHtml(item.description || "") +
          '</div></div><div class="component-meta">' + badge(status) +
          '<span class="component-stat">' + escapeHtml(metricLabel) + '</span>' +
          '<span class="component-stat">' + escapeHtml(last) + "</span></div></article>";
      }).join("") + "</div></section>"
    ).join("");
    const monitored = (components || []).filter(item => item.status !== "unconfigured").length;
    $("#component-count").textContent = monitored + " / " + (components || []).length + " 項目を監視";
  }
  function incidentCard(item) {
    const severity = severityText[item.severity] ? item.severity : "info";
    const progress = progressText[item.status] || "状態不明";
    return '<article class="incident-card"><div class="incident-top"><div class="incident-title">' +
      escapeHtml(item.title) + '</div><span class="severity severity-' + severity + '">' +
      severityText[severity] + " ・ " + progress + '</span></div><p class="incident-details">' +
      escapeHtml(item.message) + '</p><div class="incident-meta"><span>' +
      escapeHtml(item.service_name || "KUROLAB 全体") + "</span><span>発生 " +
      escapeHtml(formatTime(item.started_at)) + "</span>" +
      (item.resolved_at ? "<span>復旧 " + escapeHtml(formatTime(item.resolved_at)) + "</span>" : "") +
      "</div></article>";
  }
  function renderIncidents(incidents) {
    const list = incidents || [];
    const active = list.filter(item => item.status !== "resolved");
    $("#active-incident-count").textContent = active.length + "件";
    $("#active-incidents-section").hidden = active.length === 0;
    $("#active-incidents").innerHTML = active.length
      ? active.map(incidentCard).join("")
      : "";
    $("#incident-history").innerHTML = list.length
      ? list.map(incidentCard).join("")
      : '<div class="empty-state">現在、掲載されている障害・メンテナンス情報はありません。</div>';
  }
  function renderHistory(items, components) {
    const target = $("#history");
    const componentMap = new Map((components || []).map(item => [item.id, item]));
    const byComponent = new Map();
    for (const row of items || []) {
      if (!byComponent.has(row.component_id)) byComponent.set(row.component_id, new Map());
      byComponent.get(row.component_id).set(row.bucket, row);
    }
    const slots = range === "7d" ? 168 : 24;
    const now = Date.now();
    const hour = 60 * 60 * 1000;
    // 外部公開情報を参照する項目は、実サービスの稼働率ではないため履歴グラフから除外する。
    const rows = (components || []).filter(item =>
      item.status !== "unconfigured" && item.metrics_mode !== "reference"
    );
    if (!rows.length) {
      target.innerHTML = '<div class="empty-state">稼働履歴はまだありません。</div>';
      return;
    }
    target.innerHTML = rows.map(component => {
      const buckets = byComponent.get(component.id) || new Map();
      const bars = [];
      let available = 0;
      let checked = 0;
      for (let index = slots - 1; index >= 0; index--) {
        const date = new Date(Math.floor(now / hour) * hour - index * hour);
        const key = date.toISOString().slice(0, 13) + ":00:00Z";
        const record = buckets.get(key);
        let state = "unknown";
        if (record) {
          checked += Number(record.total_checks) || 0;
          available += (Number(record.operational_checks) || 0) + (Number(record.degraded_checks) || 0);
          if (Number(record.outage_checks) > 0) state = "outage";
          else if (Number(record.degraded_checks) > 0) state = "degraded";
          else if (Number(record.operational_checks) > 0) state = "operational";
        }
        const label = date.toLocaleString("ja-JP", { month: "2-digit", day: "2-digit", hour: "2-digit" });
        bars.push('<span class="history-bar ' + state + '" title="' + escapeHtml(label + " / " + statusText[state]) + '"></span>');
      }
      const percent = checked ? ((available / checked) * 100).toFixed(2) + "%" : "—";
      return '<div class="history-row"><div class="history-name">' + escapeHtml(component.name) +
        '</div><div class="history-bars" aria-label="' + escapeHtml(component.name) + 'の時間別稼働履歴">' +
        bars.join("") + '</div><div class="history-uptime">' + percent + "</div></div>";
    }).join("");
  }
  function renderOverall(overall, monitoring) {
    const pill = $("#overall-status");
    const status = overall?.status || "unknown";
    const label = {
      operational: "全システム正常",
      degraded: "一部サービスに影響",
      outage: "障害が発生しています",
      unknown: "監視状況を確認できません"
    }[status] || "監視状況を確認できません";
    pill.className = "overall-pill status-" + (["operational", "degraded", "outage"].includes(status) ? status : "unknown");
    pill.innerHTML = '<span class="status-dot"></span><span>' + label + "</span>";
    if (monitoring?.last_completed_at && overall?.fresh) {
      $("#last-updated").textContent = "最終監視完了 " + formatTime(monitoring.last_completed_at);
    } else {
      $("#last-updated").textContent = "監視データが古いか、まだ監視が実行されていません。最新状態を確認できません。";
    }
  }
  async function getJson(url) {
    const response = await fetch(url, {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "Accept": "application/json" }
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) throw new Error(data?.error || "ステータス情報を取得できませんでした。");
    return data;
  }
  async function refresh() {
    if (refreshBusy || document.visibilityState === "hidden") return;
    refreshBusy = true;
    try {
      const [summary, incidentData, historyData] = await Promise.all([
        getJson("/api/status/summary"),
        getJson("/api/status/incidents"),
        getJson("/api/status/history?range=" + range)
      ]);
      renderOverall(summary.overall, summary.monitoring);
      renderComponents(summary.components);
      renderIncidents(incidentData.incidents);
      renderHistory(historyData.items, summary.components);
    } catch (error) {
      $("#last-updated").textContent = error.message || "ステータス情報を取得できませんでした。";
      $("#overall-status").className = "overall-pill status-unknown";
      $("#overall-status").innerHTML = '<span class="status-dot"></span><span>状態を確認できません</span>';
      $("#components").innerHTML = '<div class="empty-state">監視情報の取得に失敗しました。時間をおいて再読み込みしてください。</div>';
    } finally {
      refreshBusy = false;
    }
  }
  document.querySelectorAll("[data-range]").forEach(button => {
    button.addEventListener("click", () => {
      range = button.dataset.range === "7d" ? "7d" : "24h";
      document.querySelectorAll("[data-range]").forEach(item => {
        const active = item === button;
        item.classList.toggle("active", active);
        item.setAttribute("aria-pressed", active ? "true" : "false");
      });
      refresh();
    });
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") refresh();
  });
  refresh();
  window.setInterval(refresh, 60000);
})();
