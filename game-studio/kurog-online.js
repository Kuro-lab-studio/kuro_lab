(function () {
"use strict";

const DEFAULT_URL = "https://cprvpphlfpmiegjiutjn.supabase.co";
const DEFAULT_KEY = "sb_publishable_BYPUfB0lrh26jV8_6ZQnpQ_wfAKOVyn";
const FUNCTION_NAME = "kurogames-online";
const DEFAULT_DURABLE_ENDPOINT = "https://kuro-online-room.kurogamesmaker.workers.dev";

let gameId = null;
let gameConfig = null;
let requestCounter = 0;

function ensureReady() {
  if (!gameId) throw new Error("先に KuroGames.init({ gameId }) を実行してください。");
}

function createActionId() {
  if (window.crypto && typeof window.crypto.randomUUID === "function") {
    return window.crypto.randomUUID();
  }
  if (!window.crypto || typeof window.crypto.getRandomValues !== "function") {
    throw new Error("安全な操作IDを生成できません。ブラウザーを更新してください。");
  }
  const bytes = new Uint8Array(16);
  window.crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, value => value.toString(16).padStart(2, "0")).join("");
  return hex.slice(0, 8) + "-" + hex.slice(8, 12) + "-" + hex.slice(12, 16) +
    "-" + hex.slice(16, 20) + "-" + hex.slice(20);
}

function requestParentSession() {
  if (window.parent === window) {
    return Promise.reject(new Error("KUROGAMESのゲームプレイヤーまたはスタジオプレビュー内で実行してください。"));
  }
  const requestId = "kuro-online-" + Date.now().toString(36) + "-" + (++requestCounter);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      window.removeEventListener("message", onMessage);
      reject(new Error("KUROGAMES認証ブリッジが応答しません。ゲームプレイヤーから起動してください。"));
    }, 12000);
    function onMessage(event) {
      if (event.source !== window.parent || !event.data || event.data.requestId !== requestId) return;
      if (event.data.type === "kuro-online-auth-error") {
        clearTimeout(timer);
        window.removeEventListener("message", onMessage);
        reject(new Error(event.data.message || "KUROGAMES認証に失敗しました。"));
        return;
      }
      if (event.data.type !== "kuro-online-auth") return;
      clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      resolve({ accessToken: event.data.access_token || null, user: event.data.user || null, isGuest: event.data.isGuest === true, guestMode: event.data.guestMode === true, useCloudflareProxy: event.data.useCloudflareProxy === true });
    }
    window.addEventListener("message", onMessage);
    // The parent supplies a Supabase Auth access token only for a signed-in KURO account.
    window.parent.postMessage({ type: "kuro-online-auth-request", requestId, gameId: gameId }, "*");
  });
}

const D1_ROOM_ACTIONS = new Set([
  "room_list", "room_create", "room_join", "room_disband", "room_leave",
  "room_heartbeat", "room_send", "room_poll", "room_state_get", "room_state_update",
  "ai_join", "ai_status", "unon_room_set_started", "daifugo_matchmaking_cancel",
  "world_list", "world_create", "world_delete", "world_join", "world_blocks_get", "world_blocks_save"
]);

async function tryInvokeD1RoomAction(action, params, gameId, accessToken, fetchImpl = fetch, useCloudflareProxy = false) {
  const preserveUnonReservation = action === "unon_matchmaking_cancel" && params && params.preserveMatched === true;
  if (!D1_ROOM_ACTIONS.has(action) && !preserveUnonReservation) return { handled: false };

  const body = JSON.stringify(Object.assign({ action: action, gameId: gameId }, params || {}));
  let ok = false, responseText = "";
  try {
    if (useCloudflareProxy) {
      const relayed = await parentCloudflareRequest("/api/kuro-d1/online-room", "POST", {
        "Content-Type": "application/json",
        "Accept": "application/json",
        "Authorization": "Bearer " + accessToken
      }, body);
      ok = relayed.ok; responseText = relayed.text;
    } else {
      const response = await fetchImpl("/api/kuro-d1/online-room", {
        method: "POST", credentials: "same-origin", cache: "no-store",
        headers: {
          "Content-Type": "application/json",
          "Accept": "application/json",
          "Authorization": "Bearer " + accessToken
        },
        body
      });
      ok = response.ok; responseText = await response.text();
    }
  } catch (_) {
    throw new Error("Cloudflare D1のルームサービスに接続できません。");
  }

  let data;
  try { data = JSON.parse(responseText); }
  catch (_) { throw new Error("Cloudflare D1から正しい応答を受け取れませんでした。"); }

  if (!ok || data?.error) {
    throw new Error(data?.error || "Cloudflare D1のルーム操作に失敗しました。");
  }

  // Specialized native games and old rooms can still use the existing Edge
  // Function path. The Worker is the authority that decides when to fall back.
  if (data?.useLegacy === true) return { handled: false };
  return { handled: true, data };
}

const D1_GAME_SAVE_ACTIONS = new Map([
  ["save_get", "get"],
  ["save_set", "set"],
  ["save_delete", "delete"],
  ["save_list", "list"]
]);

async function tryInvokeD1GameSaveAction(action, params, gameId, accessToken, fetchImpl = fetch, useCloudflareProxy = false) {
  const saveAction = D1_GAME_SAVE_ACTIONS.get(action);
  if (!saveAction) return { handled: false };

  const body = JSON.stringify(Object.assign({ action: saveAction, gameId: gameId }, params || {}));
  let ok = false, responseText = "";
  try {
    if (useCloudflareProxy) {
      const relayed = await parentCloudflareRequest("/api/kuro-d1/game-save", "POST", {
        "Content-Type": "application/json",
        "Accept": "application/json",
        "Authorization": "Bearer " + accessToken
      }, body);
      ok = relayed.ok; responseText = relayed.text;
    } else {
      const response = await fetchImpl("/api/kuro-d1/game-save", {
        method: "POST", credentials: "same-origin", cache: "no-store",
        headers: {
          "Content-Type": "application/json",
          "Accept": "application/json",
          "Authorization": "Bearer " + accessToken
        },
        body
      });
      ok = response.ok; responseText = await response.text();
    }
  } catch (_) {
    throw new Error("Cloudflare D1のクラウドセーブに接続できません。");
  }

  let data;
  try { data = JSON.parse(responseText); }
  catch (_) { throw new Error("Cloudflare D1から正しいセーブ応答を受け取れませんでした。"); }
  if (!ok || data?.error) {
    const messages = {
      cloud_save_disabled: "このゲームではクラウドセーブがOFFになっています。",
      game_not_published: "公開中のゲームではないため保存できません。",
      account_suspended: "アカウントの利用が一時停止されています。"
    };
    throw new Error(messages[data?.error] || data?.error || "クラウドセーブに失敗しました。");
  }
  return { handled: true, data };
}

async function invoke(action, params) {
  ensureReady();
  const session = await requestParentSession();
  if (!session.accessToken) {
    try { window.parent.postMessage({ type: "kuro-online-login-required", gameId: gameId, action: action }, "*"); } catch (_) {}
    throw new Error("オンライン機能を利用するにはKUROアカウントへのログインが必要です。");
  }
  const d1Result = await tryInvokeD1RoomAction(action, params, gameId, session.accessToken, fetch, session.useCloudflareProxy === true);
  if (d1Result.handled) return d1Result.data;
  const saveResult = await tryInvokeD1GameSaveAction(action, params, gameId, session.accessToken, fetch, session.useCloudflareProxy === true);
  if (saveResult.handled) return saveResult.data;
  const path = "/functions/v1/" + FUNCTION_NAME;
  const headers = { "Content-Type": "application/json", "apikey": DEFAULT_KEY, "Authorization": "Bearer " + session.accessToken };
  const body = JSON.stringify(Object.assign({ action: action, gameId: gameId }, params || {}));
  let status, text;
  if (session.useCloudflareProxy) {
    const result = await parentCloudflareRequest(path, "POST", headers, body);
    status = result.status; text = result.text;
  } else {
    const response = await fetch(DEFAULT_URL + path, { method: "POST", headers, body });
    status = response.status; text = await response.text();
  }
  let data;
  try { data = JSON.parse(text); }
  catch (_) { throw new Error("KUROGAMES ONLINEから正しい応答を受け取れませんでした。"); }
  if (status < 200 || status >= 300 || data.error) throw new Error(data.error || "KUROGAMES ONLINEとの通信に失敗しました。");
  return data;
}



function encodeBase64(text) { return btoa(unescape(encodeURIComponent(text))); }
function decodeBase64(text) { return decodeURIComponent(escape(atob(text))); }
function parentCloudflareRequest(path, method, headers, bodyText) {
  const requestId = "kuro-online-proxy-" + Date.now().toString(36) + "-" + (++requestCounter);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { window.removeEventListener("message", onMessage); reject(new Error("Cloudflare中継がタイムアウトしました。")); }, 30000);
    function onMessage(event) {
      if (event.source !== window.parent || !event.data || event.data.requestId !== requestId || event.data.type !== "kuro-online-proxy-response") return;
      clearTimeout(timer); window.removeEventListener("message", onMessage);
      if (event.data.error) { reject(new Error(event.data.error)); return; }
      const result = event.data.response || {};
      let text = ""; try { text = result.bodyBase64 ? decodeBase64(result.bodyBase64) : ""; } catch (_) { reject(new Error("Cloudflare応答を読み取れませんでした。")); return; }
      resolve({ status: Number(result.status) || 502, ok: Number(result.status) >= 200 && Number(result.status) < 300, text });
    }
    window.addEventListener("message", onMessage);
    window.parent.postMessage({ type: "kuro-online-proxy-request", requestId, path, method, headers, bodyBase64: bodyText ? encodeBase64(bodyText) : "" }, "*");
  });
}

async function connectRoomPolling(roomData, members, session) {
  const messageCallbacks = new Set(); const playerCallbacks = new Set(); const leftCallbacks = new Set(); const closeCallbacks = new Set();
  let active = true; let afterId = null; let timer = null; let busy = false; let cachedPlayers = [];
  function emitPlayers(next) {
    const previous = cachedPlayers.slice(); cachedPlayers = (next || []).map((m) => ({ userId: m.userId, kuroId: m.user && m.user.kuroId || null, displayName: m.user && (m.user.username || m.user.display_name) || "プレイヤー", joinedAt: m.joinedAt }));
    const currentIds = new Set(cachedPlayers.map(p => p.userId)); previous.filter(p => !currentIds.has(p.userId)).forEach(p => leftCallbacks.forEach(cb => { try { cb(p); } catch (e) { console.error(e); } }));
    playerCallbacks.forEach((cb) => { try { cb(cachedPlayers.slice()); } catch (e) { console.error(e); } });
  }
  async function poll() {
    if (!active || busy) return; busy = true;
    try {
      const result = await invoke("room_poll", { roomId: roomData.id, afterId });
      emitPlayers(result.members || []);
      if (result.cursor !== undefined && afterId === null) afterId = Number(result.cursor) || 0;
      (result.messages || []).forEach((message) => {
        const id = Number(message.id); if (Number.isSafeInteger(id)) afterId = Math.max(afterId, id);
        if (message.from === session.user.id) return;
        messageCallbacks.forEach((cb) => { try { cb({ type: message.type, data: message.data, from: message.from, sentAt: new Date(message.sentAt).getTime() }); } catch (e) { console.error(e); } });
      });
      if (result.roomStatus === "closed") { active = false; if (timer) clearInterval(timer); }
    } catch (error) { console.warn("KUROGAMES Cloudflare multiplayer poll:", error); }
    finally { busy = false; }
  }
  emitPlayers(members || []); await poll(); timer = setInterval(poll, 3200);
  return {
    room: roomData, members: members || [], getPlayers() { return cachedPlayers.slice(); },
    async getState() {
      return invoke("room_state_get", { roomId: roomData.id });
    },
    async updateState(state, expectedUpdatedAt, options) {
      const result = await invoke("room_state_update", {
        roomId: roomData.id,
        state: state,
        expectedUpdatedAt: expectedUpdatedAt || null,
        hostOnly: !!(options && options.hostOnly),
      });
      if (!result.conflict) {
        const noticeData = { state: state, updatedAt: result.updatedAt || null };
        const notification = {
          type: "room-state-updated",
          data: noticeData,
          from: session.user.id,
          sentAt: Date.now(),
        };
        messageCallbacks.forEach((callback) => {
          try { callback(notification); } catch (error) { console.error(error); }
        });
        const wireData = new TextEncoder().encode(JSON.stringify(noticeData)).byteLength <= 28000
          ? noticeData
          : { updatedAt: result.updatedAt || null };
        try { await this.send("room-state-updated", wireData); }
        catch (error) { console.warn("KUROGAMES state notification failed; polling will resync:", error); }
      }
      return result;
    },
    async getDurableState() {
      return invoke("room_state_get", { roomId: roomData.id });
    },
    async updateHostState(state, expectedUpdatedAt) {
      const result = await invoke("room_state_update", {
        roomId: roomData.id,
        state: state,
        expectedUpdatedAt: expectedUpdatedAt || null,
        hostOnly: true, // Durable Objects state transitions are always host-authorized.
      });
      if (!result.conflict) {
        const noticeData = { state: state, updatedAt: result.updatedAt || null };
        const notification = { type: "room-state-updated", data: noticeData, from: session.user.id, sentAt: Date.now() };
        messageCallbacks.forEach((callback) => { try { callback(notification); } catch (error) { console.error(error); } });
        try { await this.send("room-state-updated", noticeData); }
        catch (error) { console.warn("KUROGAMES host-state notification failed; polling will resync:", error); }
      }
      return result;
    },
    onPlayersChange(callback) { if (typeof callback !== "function") return () => {}; playerCallbacks.add(callback); callback(cachedPlayers.slice()); return () => playerCallbacks.delete(callback); },
    onPlayerLeft(callback) { if (typeof callback !== "function") return () => {}; leftCallbacks.add(callback); return () => leftCallbacks.delete(callback); },
    onRoomClosed(callback) { if (typeof callback !== "function") return () => {}; closeCallbacks.add(callback); return () => closeCallbacks.delete(callback); },
    async disband() { const result = await invoke("room_disband", { roomId: roomData.id }); active = false; if (timer) clearInterval(timer); closeCallbacks.forEach(cb => { try { cb({ reason: "host_disband" }); } catch (e) { console.error(e); } }); return result; },
    onMessage(callback) { if (typeof callback !== "function") return () => {}; messageCallbacks.add(callback); return () => messageCallbacks.delete(callback); },
    async addAiOpponent(options) {
      options = options || {};
      const difficulty = ["easy", "normal", "hard", "expert"].includes(options.difficulty) ? options.difficulty : "normal";
      const result = await invoke("ai_join", { roomId: roomData.id, difficulty });
      if (!result || result.ok !== true) throw new Error(result && result.error || "AIをルームに追加できませんでした。");
      return result.aiOpponent || result;
    },
    async send(type, data) {
      if (!active) throw new Error("このルームから退出済みです。");
      if (typeof type !== "string" || !/^[A-Za-z0-9_-]{1,40}$/.test(type)) throw new TypeError("イベント名は英数字・_・-の40文字以内で指定してください。");
      if (new TextEncoder().encode(JSON.stringify(data)).length > 32768) throw new TypeError("1回の通信データは32KB以内にしてください。");
      await invoke("room_send", { roomId: roomData.id, eventType: type, payload: data });
      return true;
    },
    async leave() { if (!active) return; active = false; if (timer) clearInterval(timer); try { await invoke("room_leave", { roomId: roomData.id }); } catch (e) { console.warn(e); } }
  };
}

let parentDurableTicketSequence = 0;
function requestParentDurableTicket(roomData) {
  if (window.parent === window) {
    return Promise.reject(new Error("親ページの接続中継を利用できません。"));
  }
  const requestId = "kuro-ticket-" + Date.now().toString(36) + "-" + (++parentDurableTicketSequence);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      window.removeEventListener("message", onMessage);
      reject(new Error("親ページから接続チケットを取得できませんでした。"));
    }, 15000);
    function onMessage(event) {
      if (event.source !== window.parent || !event.data ||
          event.data.type !== "kuro-online-ticket-response" ||
          event.data.requestId !== requestId) return;
      clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      if (event.data.error) {
        reject(new Error(String(event.data.error)));
        return;
      }
      resolve({
        ok: event.data.ok === true,
        status: Number(event.data.status) || 0,
        data: event.data.data && typeof event.data.data === "object" ? event.data.data : {},
        endpoint: typeof event.data.endpoint === "string" ? event.data.endpoint : "",
      });
    }
    window.addEventListener("message", onMessage);
    window.parent.postMessage({
      type: "kuro-online-ticket-request",
      requestId,
      gameId: gameId,
      roomId: String(roomData && roomData.id || ""),
    }, "*");
  });
}

async function connectRoomDurable(roomData, members, session, endpoint) {
  const base = String(endpoint).replace(/\/$/, "");
  let ticketOk = false, ticketStatus = 0, ticketData = {};
  let ticketViaParent = false, parentEndpoint = "";
  if (window.location.origin === "null" && window.parent !== window) {
    // Sandboxed game frames have an opaque origin. Use the authenticated parent
    // relay first instead of triggering a predictable /ticket CORS preflight failure.
    const bridged = await requestParentDurableTicket(roomData);
    ticketOk = bridged.ok;
    ticketStatus = bridged.status;
    ticketData = bridged.data;
    ticketViaParent = true;
    parentEndpoint = bridged.endpoint;
  } else {
    try {
      const ticketResponse = await fetch(base + "/ticket", {
        method: "POST",
        headers: { "content-type": "application/json", "authorization": "Bearer " + session.accessToken },
        body: JSON.stringify({ roomId: roomData.id, gameId: gameId }),
      });
      ticketStatus = ticketResponse.status;
      try { ticketData = await ticketResponse.json(); } catch (_) {}
      ticketOk = ticketResponse.ok;
    } catch (directError) {
      console.warn("KURO Durable ticket direct fetch failed; retrying through parent:", directError);
      const bridged = await requestParentDurableTicket(roomData);
      ticketOk = bridged.ok;
      ticketStatus = bridged.status;
      ticketData = bridged.data;
      ticketViaParent = true;
      parentEndpoint = bridged.endpoint;
    }
  }
  if (!ticketOk || !ticketData.ticket) {
    const reasons = {
      unauthorized: "KUROアカウントの認証に失敗しました。",
      room_membership_required: "このルームへの参加権限がありません。",
      invalid_or_expired_ticket: "接続チケットが無効です。再接続してください。",
      room_full: "このルームは満員です。",
    };
    const ticketError = new Error(reasons[ticketData.error] || ticketData.error || "Durable Objects接続チケットを取得できませんでした。");
    ticketError.code = ticketData.error || "ticket_error";
    throw ticketError;
  }
  const wsBase = base.replace(/^https:/i, "wss:").replace(/^http:/i, "ws:");
  const wsUrl = wsBase + "/room/" + encodeURIComponent(String(roomData.id)) + "?ticket=" + encodeURIComponent(ticketData.ticket);
  const callbacks = new Set(), playerCallbacks = new Set(), leftCallbacks = new Set(), closeCallbacks = new Set(), pending = new Map();
  let active = true, cachedPlayers = [], socket = null, heartbeat = null, statusWatch = null, requestSeq = 0;
  let currentHostId = String(roomData && roomData.host_user_id || "");

  function emitPlayers(list) {
    const previous = cachedPlayers.slice(); cachedPlayers = (list || []).map(p => ({ userId: p.id, kuroId: null, displayName: p.name || "プレイヤー", joinedAt: p.joinedAt }));
    const currentIds = new Set(cachedPlayers.map(p => p.userId)); previous.filter(p => !currentIds.has(p.userId)).forEach(p => leftCallbacks.forEach(cb => { try { cb(p); } catch (e) { console.error(e); } }));
    playerCallbacks.forEach(cb => { try { cb(cachedPlayers.slice()); } catch (e) { console.error(e); } });
  }
  function emitMessage(payload) {
    callbacks.forEach(cb => { try { cb(payload); } catch (e) { console.error(e); } });
  }
  function rejectPending(error) {
    pending.forEach(item => { clearTimeout(item.timer); item.reject(error); });
    pending.clear();
  }
  function sendRequest(type, fields) {
    if (!active || !socket || socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error("Durable Objects接続が切断されています。"));
    }
    const requestId = "r" + (++requestSeq) + "-" + Date.now().toString(36);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(requestId);
        reject(new Error("Durable Objectsからの応答がタイムアウトしました。"));
      }, 8000);
      pending.set(requestId, { resolve, reject, timer });
      try { socket.send(JSON.stringify(Object.assign({ type, requestId }, fields || {}))); }
      catch (error) { clearTimeout(timer); pending.delete(requestId); reject(error); }
    });
  }

  const roomPath = "/room/" + encodeURIComponent(String(roomData.id)) + "?ticket=" + encodeURIComponent(ticketData.ticket);
  const parentWsBase = parentEndpoint
    ? parentEndpoint.replace(/^https:/i, "wss:").replace(/^http:/i, "ws:").replace(/\/$/, "")
    : "";
  const parentWsUrl = parentWsBase ? parentWsBase + roomPath : "";
  const wsCandidates = [];
  if (ticketViaParent && parentWsUrl) wsCandidates.push(parentWsUrl);
  wsCandidates.push(wsUrl);
  if (parentWsUrl && !wsCandidates.includes(parentWsUrl)) wsCandidates.push(parentWsUrl);
  let connected = false;

  async function openDurableSocket(candidateUrl) {
    await new Promise((resolve, reject) => {
      let settled = false;
      let attemptActive = true;
      let attemptSocket = null;

      function failInitial(message) {
        if (settled) return;
        settled = true;
        attemptActive = false;
        clearTimeout(timeout);
        try { if (attemptSocket) attemptSocket.close(); } catch (_) {}
        reject(new Error(message));
      }

      const timeout = setTimeout(() => {
        failInitial("Durable Objects接続がタイムアウトしました。");
      }, 15000);

      try {
        attemptSocket = new WebSocket(candidateUrl);
        socket = attemptSocket;
      } catch (error) {
        attemptActive = false;
        clearTimeout(timeout);
        reject(error);
        return;
      }

      attemptSocket.onerror = () => {
        if (attemptActive && !connected) {
          failInitial("Durable Objectsへの接続に失敗しました。");
        }
      };
      attemptSocket.onclose = () => {
        if (!attemptActive) return;
        if (!connected) {
          failInitial("Durable Objects接続が閉じられました。");
          return;
        }
        attemptActive = false;
        if (socket === attemptSocket) {
          active = false;
          if (heartbeat) clearInterval(heartbeat); if (statusWatch) clearInterval(statusWatch);
          rejectPending(new Error("Durable Objects接続が閉じられました。"));
        }
      };
      attemptSocket.onmessage = event => {
        if (!attemptActive) return;
        let message;
        try { message = JSON.parse(event.data); } catch (_) { return; }
        if (message.type === "welcome") {
          emitPlayers(message.players || []);
          if (!connected) {
            connected = true;
            if (!settled) {
              settled = true;
              clearTimeout(timeout);
              resolve();
            }
          }
        } else if (message.type === "players") {
          emitPlayers(message.players || []);
        } else if (message.type === "state-result" || message.type === "game-patch-result" || message.type === "unon-result") {
          const item = pending.get(message.requestId);
          if (item) {
            pending.delete(message.requestId);
            clearTimeout(item.timer);
            item.resolve(message.result || {});
          }
        } else if (message.type === "state") {
          if (Array.isArray(message.state?.players)) emitPlayers(message.state.players);
          if (message.from !== session.user.id) {
            emitMessage({
              type: "room-state-updated",
              data: { state: message.state, updatedAt: message.updatedAt },
              from: message.from || "",
              sentAt: Date.now(),
            });
          }
        } else if (message.type === "message" && message.message) {
          const item = message.message;
          if (item.type === "kuro-ai-opponent-added" && item.data &&
              item.data.userId === "00000000-0000-4000-8000-0000000000a1") {
            const exists = cachedPlayers.some(player => player.userId === item.data.userId);
            if (!exists) {
              emitPlayers(cachedPlayers.map(player => ({
                id: player.userId, name: player.displayName, joinedAt: player.joinedAt,
              })).concat([{ id: item.data.userId, name: "KURO AI", joinedAt: item.at }]));
            }
          }
          if (item.from !== session.user.id) {
            emitMessage({ type: item.type, data: item.data, from: item.from, sentAt: item.at });
          }
        } else if (message.type === "error") {
          console.warn("KURO Durable Objects:", message.error);
        }
      };
    });
  }

  let connectionError = null;
  for (const candidateUrl of wsCandidates) {
    try {
      await openDurableSocket(candidateUrl);
      connectionError = null;
      break;
    } catch (error) {
      connectionError = error;
      console.warn("KURO Durable WebSocket route failed; trying the alternate route:", candidateUrl, error);
    }
  }
  if (!connected) {
    throw connectionError || new Error("Durable Objectsへの接続に失敗しました。");
  }

  heartbeat = setInterval(() => {
    if (active && socket && socket.readyState === WebSocket.OPEN) {
      try { socket.send(JSON.stringify({ type: "ping" })); } catch (_) {}
    }
  }, 25000);
  const roomStatusPollInterval = gameId === "faa155cb-2143-4361-9a96-dc759d334e46" ? 15000 : 30000;
  statusWatch = setInterval(async () => {
    if (!active) return;
    try {
      const status = await invoke("room_poll", { roomId: roomData.id, afterId: null });
      if (status.roomStatus === "closed") {
        active = false;
        clearInterval(heartbeat);
        clearInterval(statusWatch);
        closeCallbacks.forEach(cb => { try { cb({ reason: "disbanded" }); } catch (e) { console.error(e); } });
        try { if (socket) socket.close(1000, "room closed"); } catch (_) {}
        return;
      }
      if (status.hostUserId && status.hostUserId !== currentHostId) {
        // The room's host may have left while this WebSocket stayed connected.
        // Refresh the signed-in member's role against the current database record.
        const role = await sendRequest("refresh-role", { accessToken: session.accessToken });
        if (role && role.ok === true) currentHostId = String(status.hostUserId);
      }
    } catch (e) {
      console.warn("room status/host check failed", e);
    }
  }, roomStatusPollInterval);

  return {
    room: roomData,
    members: members || [],
    getPlayers() { return cachedPlayers.slice(); },
    async getState() {
      return invoke("room_state_get", { roomId: roomData.id });
    },
    async updateState(state, expectedUpdatedAt, options) {
      const result = await invoke("room_state_update", {
        roomId: roomData.id,
        state: state,
        expectedUpdatedAt: expectedUpdatedAt || null,
        hostOnly: !!(options && options.hostOnly),
      });
      if (!result.conflict) {
        const noticeData = { state: state, updatedAt: result.updatedAt || null };
        const notification = {
          type: "room-state-updated",
          data: noticeData,
          from: session.user.id,
          sentAt: Date.now(),
        };
        emitMessage(notification);
        const wireData = new TextEncoder().encode(JSON.stringify(noticeData)).byteLength <= 28000
          ? noticeData
          : { updatedAt: result.updatedAt || null };
        try { await this.send("room-state-updated", wireData); }
        catch (error) { console.warn("KUROGAMES state notification failed; polling will resync:", error); }
      }
      return result;
    },
    async getDurableState() {
      const result = await sendRequest("get-state", {});
      if (result && result.state !== null && result.state !== undefined) return Object.assign({ roomStatus: "waiting" }, result);
      // One-time bridge for rooms that were already active before this fast state transport was enabled.
      const legacy = await invoke("room_state_get", { roomId: roomData.id });
      return legacy && legacy.state !== null && legacy.state !== undefined
        ? legacy
        : Object.assign({ roomStatus: "waiting" }, result || {});
    },
    async updateHostState(state, expectedUpdatedAt) {
      const result = await sendRequest("host-state-update", {
        state: state,
        expectedUpdatedAt: expectedUpdatedAt || null,
        hostOnly: true,
      });
      if (result.forbidden) throw new Error("ゲーム状態を更新できるのはルームホストだけです。");
      if (result.invalid) throw new Error("ゲーム状態の形式が正しくありません。");
      if (!result.conflict) {
        emitMessage({
          type: "room-state-updated",
          data: { state: state, updatedAt: result.updatedAt || null },
          from: session.user.id,
          sentAt: Date.now(),
        });
      }
      return result;
    },
    async sendHostGamePatch(patch) {
      const result = await sendRequest("host-game-patch", { patch: patch });
      if (result.forbidden) throw new Error("ゲーム状態を更新できるのはルームホストだけです。");
      if (result.invalid) throw new Error("ゲーム差分の形式が正しくありません。");
      if (result.conflict) throw new Error("古いゲーム操作は反映されませんでした。最新状態を同期してください。");
      const privateEnvelope = patch && patch.privateUpdates &&
        Object.prototype.hasOwnProperty.call(patch.privateUpdates, session.user.id)
        ? patch.privateUpdates[session.user.id]
        : null;
      emitMessage({
        type: "unon-patch",
        data: {
          phase: patch.phase,
          matchId: patch.matchId,
          version: patch.version,
          public: patch.public,
          events: patch.events || [],
          removeId: patch.removeId || null,
          privateEnvelope: privateEnvelope,
          updatedAt: result.updatedAt || null,
        },
        from: session.user.id,
        sentAt: Date.now(),
      });
      return result;
    },
    async startUnoGame(ruleMode) {
      // Close the database lobby immediately before starting in the realtime room.
      // This prevents new matchmaking joins from entering an already-started UNON game.
      const roomId = roomData && roomData.id;
      const lock = await invoke("unon_room_set_started", { roomId: roomId, started: true });
      if (!lock || lock.ok !== true) throw new Error("対戦ルームを開始状態にできませんでした。");
      const result = await sendRequest("unon-start", { ruleMode: ruleMode === "local" ? "local" : "official" });
      if (!result.ok) {
        // Only these replies prove that the worker kept the lobby in its lobby phase.
        // ALREADY_STARTED and unexpected failures must stay locked to avoid admitting
        // a late player into a game that may already be running.
        if (["NOT_READY", "KEY_MISSING"].includes(result.code)) {
          try { await invoke("unon_room_set_started", { roomId: roomId, started: false }); }
          catch (unlockError) { console.warn("UNON lobby unlock after rejected start failed:", unlockError); }
        }
        throw new Error(result.error || "ゲームを開始できませんでした。");
      }
      if (result.roomState) emitMessage({
        type: "room-state-updated",
        data: { state: result.roomState, updatedAt: result.updatedAt || null },
        from: session.user.id, sentAt: Date.now(),
      });
      if (result.patch) emitMessage({ type: "unon-patch", data: result.patch, from: session.user.id, sentAt: Date.now() });
      return result;
    },
    async submitUnoAction(actionId, action) {
      const result = await sendRequest("unon-action", { actionId, action });
      if (result.ok && result.patch) {
        emitMessage({ type: "unon-patch", data: result.patch, from: session.user.id, sentAt: Date.now() });
      }
      return result;
    },
    async getUnoSnapshot() {
      const result = await sendRequest("unon-get", {});
      if (result.ok && result.active && result.patch) {
        emitMessage({ type: "unon-patch", data: result.patch, from: session.user.id, sentAt: Date.now() });
      }
      return result;
    },
    async removeUnoPlayer(userId) {
      const result = await sendRequest("unon-remove-player", { userId: userId });
      if (!result.ok) throw new Error(result.error || "プレイヤーの退出処理に失敗しました。");
      if (result.roomState) emitMessage({
        type: "room-state-updated",
        data: { state: result.roomState, updatedAt: result.updatedAt || null },
        from: session.user.id, sentAt: Date.now(),
      });
      if (result.patch) emitMessage({ type: "unon-patch", data: result.patch, from: session.user.id, sentAt: Date.now() });
      return result;
    },
    async addAiOpponent(options) {
      options = options || {};
      const difficulty = ["easy", "normal", "hard", "expert"].includes(options.difficulty) ? options.difficulty : "normal";
      if (gameId === "faa155cb-2143-4361-9a96-dc759d334e46") {
        const result = await sendRequest("unon-ai-join", { difficulty });
        if (!result || result.ok !== true) throw new Error(result && result.error || "AIをルームに追加できませんでした。");
        const roster = Array.isArray(result.roomState?.players) ? result.roomState.players : [];
        if (roster.length) {
          emitPlayers(roster);
          emitMessage({
            type: "room-state-updated",
            data: { state: result.roomState, updatedAt: result.updatedAt || null },
            from: session.user.id,
            sentAt: Date.now(),
          });
        }
        return result.aiOpponent || result;
      }
      const result = await invoke("ai_join", { roomId: roomData.id, difficulty });
      if (!result || result.ok !== true) throw new Error(result && result.error || "AIをルームに追加できませんでした。");
      const opponent = result.aiOpponent || result;
      const exists = cachedPlayers.some(player => player.userId === opponent.userId);
      if (!exists && opponent.userId) {
        emitPlayers(cachedPlayers.map(player => ({
          id: player.userId, name: player.displayName, joinedAt: player.joinedAt,
        })).concat([{ id: opponent.userId, name: opponent.displayName || "KURO AI", joinedAt: Date.now() }]));
        try {
          await this.send("kuro-ai-opponent-added", {
            userId: opponent.userId, displayName: opponent.displayName || "KURO AI", difficulty,
          });
        } catch (error) {
          console.warn("KURO AI presence announcement could not be sent:", error);
        }
      }
      return opponent;
    },
    onPlayersChange(callback) {
      if (typeof callback !== "function") return function () {};
      playerCallbacks.add(callback);
      callback(cachedPlayers.slice());
      return function () { playerCallbacks.delete(callback); };
    },
    onPlayerLeft(callback) { if (typeof callback !== "function") return function () {}; leftCallbacks.add(callback); return function () { leftCallbacks.delete(callback); }; },
    onRoomClosed(callback) { if (typeof callback !== "function") return function () {}; closeCallbacks.add(callback); return function () { closeCallbacks.delete(callback); }; },
    async disband() { const result = await invoke("room_disband", { roomId: roomData.id }); active = false; if (heartbeat) clearInterval(heartbeat); if (statusWatch) clearInterval(statusWatch); closeCallbacks.forEach(cb => { try { cb({ reason: "host_disband" }); } catch (e) { console.error(e); } }); try { if (socket) socket.close(1000, "disband"); } catch (_) {} return result; },
    onMessage(callback) {
      if (typeof callback !== "function") return function () {};
      callbacks.add(callback);
      return function () { callbacks.delete(callback); };
    },
    async send(type, data) {
      if (!active || !socket || socket.readyState !== WebSocket.OPEN) throw new Error("Durable Objects接続が切断されています。");
      if (typeof type !== "string" || !/^[A-Za-z0-9_-]{1,40}$/.test(type)) throw new TypeError("イベント名が不正です。");
      const payload = { type: "message", messageType: type, data: data };
      if (new TextEncoder().encode(JSON.stringify(payload)).length > 32768) throw new TypeError("1回の通信データは32KB以内にしてください。");
      socket.send(JSON.stringify(payload));
      return true;
    },
    async leave() {
      if (!active) return;
      // Remove the Supabase membership immediately as well as closing the
      // Durable Object socket. The DB path transfers host and clears match tickets.
      const dbLeave = invoke("room_leave", { roomId: roomData.id })
        .catch(error => { console.warn("KUROGAMES room DB leave failed; stale-member cleanup will recover:", error); });
      active = false;
      if (heartbeat) clearInterval(heartbeat);
      if (statusWatch) clearInterval(statusWatch);
      rejectPending(new Error("ルームから退出しました。"));
      try { if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "leave" })); } catch (_) {}
      try { if (socket) socket.close(1000, "left"); } catch (_) {}
      await dbLeave;
    },
  };
}

function attachUnonAiLobbyControl(room, session) {
  const unonGameId = "faa155cb-2143-4361-9a96-dc759d334e46";
  if (gameId !== unonGameId || !room || !room.room || !session?.user?.id ||
      String(room.room.host_user_id || "") !== String(session.user.id) ||
      typeof document === "undefined" || !document.body) return;

  const existing = document.getElementById("kuro-unon-ai-controls");
  if (existing) existing.remove();
  const panel = document.createElement("section");
  panel.id = "kuro-unon-ai-controls";
  panel.setAttribute("aria-label", "KURO AI対戦設定");
  panel.style.cssText = "position:fixed;z-index:2147483600;right:12px;bottom:12px;width:min(280px,calc(100vw - 24px));padding:11px;border:2px solid #2347c8;border-radius:12px;background:#fff6e0;color:#131325;box-shadow:0 8px 24px #0005;font:700 13px system-ui,sans-serif;";
  const header = document.createElement("div");
  header.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:7px;";
  const title = document.createElement("strong");
  title.textContent = "KURO AI";
  const close = document.createElement("button");
  close.type = "button";
  close.textContent = "×";
  close.setAttribute("aria-label", "閉じる");
  close.style.cssText = "border:0;background:transparent;color:#53677e;font-size:20px;cursor:pointer;padding:0 4px;";
  header.append(title, close);
  const row = document.createElement("div");
  row.style.cssText = "display:flex;gap:6px;align-items:center;";
  const select = document.createElement("select");
  select.setAttribute("aria-label", "AIの難易度");
  select.style.cssText = "min-width:0;flex:1;padding:8px;border:1px solid #9eb3ca;border-radius:8px;background:white;color:#10233f;font:inherit;";
  [["easy", "かんたん"], ["normal", "ふつう"], ["hard", "つよい"], ["expert", "最強"]].forEach(([value, label]) => {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    select.appendChild(option);
  });
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "AIを追加";
  button.style.cssText = "border:0;border-radius:8px;padding:9px 11px;background:#245bc0;color:white;font:800 12px system-ui,sans-serif;cursor:pointer;";
  row.append(select, button);
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  status.style.cssText = "margin:7px 0 0;color:#53677e;font-size:11px;line-height:1.45;";
  status.textContent = "ホスト専用：このルームにAIを1人追加できます。";
  panel.append(header, row, status);
  document.body.appendChild(panel);

  let disposed = false;
  let unsubscribePlayers = null;
  let unsubscribeMessages = null;
  let unsubscribeClosed = null;
  let observer = null;
  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    if (unsubscribePlayers) unsubscribePlayers();
    if (unsubscribeMessages) unsubscribeMessages();
    if (unsubscribeClosed) unsubscribeClosed();
    if (observer) observer.disconnect();
    if (panel.parentNode) panel.parentNode.removeChild(panel);
  };
  const updatePlayers = players => {
    const roster = Array.isArray(players) ? players : room.getPlayers();
    const humans = roster.filter(player => player && player.userId);
    panel.hidden = disposed || humans.length !== 1 || humans[0].userId !== session.user.id;
  };
  close.addEventListener("click", cleanup);
  button.addEventListener("click", async () => {
    if (button.disabled || disposed) return;
    button.disabled = true;
    button.textContent = "追加中…";
    status.textContent = "サーバーにAI参加を依頼しています…";
    try {
      await room.addAiOpponent({ difficulty: select.value });
      status.textContent = "KURO AIを追加しました。準備OKとして参加しています。";
      button.textContent = "追加済み";
      setTimeout(cleanup, 1800);
    } catch (error) {
      const detail = String(error?.code || error?.message || "ai_join_failed");
      status.textContent = /ai_disabled|ai-disabled|ai disabled|AI_DISABLED|現在無効/.test(detail)
        ? "AI対戦機能は現在停止中です。サーバー側の有効化後に利用できます。"
        : "AIを追加できませんでした：" + detail;
      button.disabled = false;
      button.textContent = "もう一度試す";
    }
  });
  if (typeof room.onPlayersChange === "function") unsubscribePlayers = room.onPlayersChange(updatePlayers);
  if (typeof room.onMessage === "function") unsubscribeMessages = room.onMessage(message => {
    const state = message?.data?.state;
    const phase = message?.data?.phase || state?.phase;
    if (phase === "playing" || phase === "finished" || state?.status === "playing") cleanup();
  });
  if (typeof room.onRoomClosed === "function") unsubscribeClosed = room.onRoomClosed(cleanup);
  const hub = document.getElementById("hub");
  if (hub && typeof MutationObserver === "function") {
    observer = new MutationObserver(() => {
      if (hub.hidden || window.getComputedStyle(hub).display === "none") cleanup();
    });
    observer.observe(hub, { attributes: true, attributeFilter: ["style", "class", "hidden"] });
  }
  updatePlayers(room.getPlayers());
  const originalLeave = room.leave;
  if (typeof originalLeave === "function") {
    room.leave = async function (...args) {
      cleanup();
      return originalLeave.apply(this, args);
    };
  }
  const originalDisband = room.disband;
  if (typeof originalDisband === "function") {
    room.disband = async function (...args) {
      cleanup();
      return originalDisband.apply(this, args);
    };
  }
}

async function connectRoom(roomData, members, options) {
  options = options || {};
  const disableUnonAiControls = options.disableUnonAiControls === true;
  const session = await requestParentSession();
  if (!session.accessToken || !session.user || !session.user.id) {
    throw new Error("KUROアカウントの認証情報を取得できませんでした。");
  }
  // Durable Objects is the primary real-time transport. Legacy polling remains available to older games.
  const requiresUnonDurable = gameId === "faa155cb-2143-4361-9a96-dc759d334e46";
  const configuredEndpoint = typeof window.KuroGamesDurableEndpoint === "string"
    ? window.KuroGamesDurableEndpoint.trim()
    : DEFAULT_DURABLE_ENDPOINT;
  if (!configuredEndpoint && requiresUnonDurable) {
    throw new Error("UNONリアルタイムサーバーの接続先が設定されていません。");
  }
  if (configuredEndpoint) {
    try {
      const connection = await connectRoomDurable(roomData, members, session, configuredEndpoint);
      if (!disableUnonAiControls) attachUnonAiLobbyControl(connection, session);
      return connection;
    } catch (error) {
      if (["unauthorized", "room_membership_required", "room_full"].includes(error && error.code)) throw error;
      console.warn("KUROGAMES Durable Objects connection failed:", error);
      if (requiresUnonDurable) {
        const detail = error && (error.code || error.message) || "unknown_error";
        const visible = new Error("UNONリアルタイムサーバーへの接続に失敗しました: " + detail);
        visible.code = error && error.code || "durable_connection_failed";
        visible.cause = error;
        throw visible;
      }
    }
  }
  const connection = await connectRoomPolling(roomData, members, session);
  if (!disableUnonAiControls) attachUnonAiLobbyControl(connection, session);
  return connection;
}

const KURO_AI_AUTO_MATCH_WAIT_MS = 30000;
const KURO_AI_AUTO_MATCH_DIFFICULTY = "normal";
const KURO_AI_MATCH_SEARCH = {
  daifugo: { startedAt: 0, pending: false, blocked: false, waitMs: KURO_AI_AUTO_MATCH_WAIT_MS, difficulty: KURO_AI_AUTO_MATCH_DIFFICULTY, enabled: null },
  unon: { startedAt: 0, pending: false, blocked: false, waitMs: KURO_AI_AUTO_MATCH_WAIT_MS, difficulty: KURO_AI_AUTO_MATCH_DIFFICULTY, enabled: null }
};

async function loadKuroAiAutoMatchSettings(kind, startedAt) {
  const state = KURO_AI_MATCH_SEARCH[kind];
  if (!state || !gameId) return;
  try {
    const response = await fetch("/api/kuro-d1/ai-matchmaking-config?gameId=" + encodeURIComponent(gameId), {
      method: "GET", credentials: "same-origin", cache: "no-store",
      headers: { Accept: "application/json" }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data?.ok !== true || state.startedAt !== startedAt) return;
    state.enabled = data.enabled === true;
    state.waitMs = Math.max(0, Math.min(180, Number(data.humanWaitSeconds) || 0)) * 1000;
    state.difficulty = ["easy", "normal", "hard", "expert"].includes(data.difficulty)
      ? data.difficulty : KURO_AI_AUTO_MATCH_DIFFICULTY;
  } catch (error) {
    console.warn("KURO AI matchmaking config unavailable; using default:", error && error.message || error);
  }
}

function beginKuroAiMatchSearch(kind) {
  const state = KURO_AI_MATCH_SEARCH[kind];
  if (!state) return;
  state.startedAt = Date.now();
  state.pending = false;
  state.blocked = false;
  state.waitMs = KURO_AI_AUTO_MATCH_WAIT_MS;
  state.difficulty = KURO_AI_AUTO_MATCH_DIFFICULTY;
  state.enabled = null;
  void loadKuroAiAutoMatchSettings(kind, state.startedAt);
}

function resetKuroAiMatchSearch(kind) {
  const state = KURO_AI_MATCH_SEARCH[kind];
  if (!state) return;
  state.startedAt = 0;
  state.pending = false;
  state.blocked = false;
}

function isKuroAiDisabledError(error) {
  const message = String(error && (error.code || error.message) || error || "");
  return /ai[_ -]?disabled|AI_DISABLED|AI対戦は現在無効/i.test(message);
}

async function disposeKuroAiFallbackRoom(room) {
  if (!room) return;
  try {
    if (typeof room.disband === "function") await room.disband();
    else if (typeof room.leave === "function") await room.leave();
  } catch (error) {
    console.warn("KURO AI automatic-match cleanup failed:", error && error.message || error);
  }
}

async function connectKuroAiFallbackQueueResult(kind, rawResult, ruleMode) {
  if (!rawResult || rawResult.status !== "matched") return { status: rawResult && rawResult.status === "cancelled" ? "cancelled" : "waiting" };
  resetKuroAiMatchSearch(kind);
  return kind === "daifugo"
    ? connectMatchedMatchmakingResult(rawResult)
    : connectMatchedUnonMatchmakingResult(rawResult, ruleMode);
}

async function resumeKuroHumanMatchmaking(kind, ruleMode) {
  const state = KURO_AI_MATCH_SEARCH[kind];
  if (state) state.blocked = true;
  try {
    const result = kind === "daifugo"
      ? await invoke("matchmaking_join")
      : await invoke("unon_matchmaking_join", { ruleMode: ruleMode });
    if (result && result.status === "matched") {
      return await connectKuroAiFallbackQueueResult(kind, result, ruleMode);
    }
  } catch (error) {
    console.warn("KURO AI fallback could not resume human matchmaking:", error && error.message || error);
  }
  return { status: "waiting", autoAiUnavailable: true };
}

async function tryKuroAiAutomaticMatch(kind, ruleMode) {
  const state = KURO_AI_MATCH_SEARCH[kind];
  if (!state || state.pending || state.blocked || state.enabled === false) return { status: "waiting" };
  if (!state.startedAt) state.startedAt = Date.now();
  if (Date.now() - state.startedAt < state.waitMs) return { status: "waiting" };

  state.pending = true;
  let room = null;
  try {
    // A final reservation check prevents replacing a human match that won the race.
    const cancelResult = kind === "daifugo"
      ? await invoke("daifugo_matchmaking_cancel", { preserveMatched: true })
      : await invoke("unon_matchmaking_cancel", { ruleMode: ruleMode, preserveMatched: true });
    if (cancelResult && cancelResult.status === "matched") {
      const humanResult = kind === "daifugo"
        ? await invoke("matchmaking_status")
        : await invoke("unon_matchmaking_status", { ruleMode: ruleMode });
      if (humanResult && humanResult.status === "matched") {
        return await connectKuroAiFallbackQueueResult(kind, humanResult, ruleMode);
      }
    }

    room = await KuroGames.multiplayer.createRoom({ maxPlayers: kind === "daifugo" ? 2 : 4, automaticMatch: kind === "unon" });
    if (!room || typeof room.addAiOpponent !== "function") {
      throw new Error("AI対戦ルームを初期化できませんでした。");
    }
    if (kind === "unon") {
      // UNON's game client must first register its P-256 public key and seed the
      // Durable Object lobby. The AI join is completed by the game after setRoom().
      resetKuroAiMatchSearch(kind);
      return { status: "matched", room: room, autoAi: true, autoAiPending: true, opponentType: "ai", difficulty: state.difficulty };
    }

    try {
      await room.addAiOpponent({ difficulty: state.difficulty || KURO_AI_AUTO_MATCH_DIFFICULTY });
    } catch (error) {
      await disposeKuroAiFallbackRoom(room);
      room = null;
      // Production can keep the AI gate disabled while human matchmaking remains usable.
      if (!isKuroAiDisabledError(error)) throw error;
      return await resumeKuroHumanMatchmaking(kind, ruleMode);
    }

    resetKuroAiMatchSearch(kind);
    return { status: "matched", room: room, autoAi: true, opponentType: "ai" };
  } catch (error) {
    await disposeKuroAiFallbackRoom(room);
    console.warn("KURO AI automatic-match fallback failed:", error && error.message || error);
    return await resumeKuroHumanMatchmaking(kind, ruleMode);
  } finally {
    state.pending = false;
  }
}

async function maybeUseKuroAiAutomaticMatch(kind, rawResult, ruleMode) {
  if (rawResult && rawResult.status === "matched") {
    return await connectKuroAiFallbackQueueResult(kind, rawResult, ruleMode);
  }
  if (!rawResult || rawResult.status === "cancelled") {
    resetKuroAiMatchSearch(kind);
    return { status: "cancelled" };
  }
  if (rawResult.status !== "waiting") return { status: "waiting" };
  const state = KURO_AI_MATCH_SEARCH[kind];
  if (!state) return { status: "waiting" };
  // AI fallback matchmaking is intentionally disabled; keep the human queue active.
  state.enabled = false;
  state.blocked = true;
  return { status: "waiting", autoAiUnavailable: true };
}

async function connectMatchedMatchmakingResult(result) {
  if (!result || result.status !== "matched" || !result.room || !result.room.id) {
    return { status: result && result.status === "cancelled" ? "cancelled" : "waiting" };
  }
  const room = await connectRoom(result.room, result.members || []);
  try {
    await invoke("matchmaking_ack", { roomId: result.room.id });
  } catch (error) {
    console.warn("KUROGAMES matchmaking acknowledgement:", error);
  }
  return { status: "matched", room: room };
}

async function connectMatchedUnonMatchmakingResult(result, ruleMode) {
  if (!result || result.status !== "matched" || !result.room || !result.room.id) {
    return { status: result && result.status === "cancelled" ? "cancelled" : "waiting" };
  }
  const room = await connectRoom(result.room, result.members || [], { disableUnonAiControls: true });
  try {
    await invoke("unon_matchmaking_ack", { roomId: result.room.id, ruleMode: ruleMode === "local" ? "local" : "official" });
  } catch (error) {
    console.warn("UNON matchmaking acknowledgement:", error);
  }
  return { status: "matched", room: room };
}

const KuroGames = {
  async init(options) {
    options = options || {};
    const nextGameId = options.gameId;
    if (typeof nextGameId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(nextGameId)) {
      throw new Error("gameIdが正しくありません。Studioのオンライン設定画面からコピーしてください。");
    }
    gameId = nextGameId;
    const auth = await requestParentSession();
    if (!auth.accessToken) {
      // 未ログインでもSDK初期化は成功させ、オフライン部分のゲーム進行を妨げない
      const offlineFeatures = { ranking: false, cloudSave: false, multiplayer: false };
      gameConfig = { game: null, features: offlineFeatures };
      return { gameId: gameId, game: null, features: offlineFeatures };
    }
    gameConfig = await invoke("get_config");
    return { gameId: gameId, game: gameConfig.game, features: gameConfig.features };
  },

  get config() { return gameConfig; },

  profile: {
    async get() { return KuroGames.auth.getProfile(); },
    async getCosmetics() { return KuroGames.auth.getCosmetics(); },
    renderAvatar(target, profile, options) {
      options = options || {};
      const element = typeof target === "string" ? document.querySelector(target) : target;
      if (!element || typeof element.replaceChildren !== "function") return false;
      const cosmetics = profile && profile.cosmetics && typeof profile.cosmetics === "object" ? profile.cosmetics : {};
      const avatar = cosmetics.avatar && typeof cosmetics.avatar === "object" ? cosmetics.avatar : null;
      const frame = cosmetics.frame && typeof cosmetics.frame === "object" ? cosmetics.frame : null;
      const profileImage = profile && (profile.avatarUrl || profile.avatar_url) || "";
      const image = String(profileImage || "");
      element.replaceChildren();
      if (image && (/^https:\/\//i.test(image) || (image.startsWith("/") && !image.startsWith("//")))) {
        const img = document.createElement("img");
        img.src = (() => { try { const url = new URL(image, window.location.origin); return url.origin === DEFAULT_URL && url.pathname.startsWith("/storage/v1/object/public/") ? "https://api.kurogame.cc.cd/api/kuro-storage-relay?resource=" + encodeURIComponent(url.pathname + url.search) : url.href; } catch (_) { return image; } })();
        img.alt = "";
        img.loading = "lazy";
        img.style.width = "100%";
        img.style.height = "100%";
        img.style.objectFit = "cover";
        element.appendChild(img);
      } else {
        element.innerHTML = '<svg viewBox="0 0 24 24" width="100%" height="100%" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="3.2"></circle><path d="M5.2 20c.6-3.2 3-5.2 6.8-5.2s6.2 2 6.8 5.2"></path></svg>';
      }
      const frameRarity = frame && ["common","rare","epic","legendary"].includes(frame.rarity) ? frame.rarity : "";
      const frameColors = { common: "#cbd5e1", rare: "#58a3ff", epic: "#b67aff", legendary: "#f2bc57" };
      element.dataset.kuroStoreFrame = frameRarity;
      element.style.borderRadius = "50%";
      element.style.overflow = "hidden";
      element.style.boxSizing = "border-box";
      element.style.border = frameRarity ? "3px solid " + frameColors[frameRarity] : "";
      element.style.boxShadow = frameRarity ? "0 0 0 3px " + frameColors[frameRarity] + "33" : "";
      element.classList.add("kuro-store-avatar");
      return true;
    },
  },

  auth: {
    async getUser() {
      ensureReady();
      const session = await requestParentSession();
      return session.user;
    },
    async getProfile() {
      const result = await invoke("profile_me");
      return result.profile || null;
    },
    async getKuroId() {
      const result = await invoke("profile_me");
      return result.profile && result.profile.kuroId || null;
    },
    async getCosmetics() {
      const result = await invoke("profile_me");
      return result.profile && result.profile.cosmetics || {};
    },
    onChange(callback) {
      if (typeof callback !== "function") return function () {};
      let active = true;
      let previous = null;
      const poll = async function () {
        if (!active) return;
        try {
          const session = await requestParentSession();
          const current = session.user && session.user.id || null;
          if (current !== previous) {
            previous = current;
            callback({ event: "USER_CHANGED", user: session.user });
          }
        } catch (_) {}
      };
      void poll();
      const timer = setInterval(poll, 30000);
      return function () { active = false; clearInterval(timer); };
    },
  },

  ranking: {
    async submit(score, options) {
      options = options || {};
      if (!Number.isSafeInteger(Number(score))) throw new TypeError("scoreは整数で指定してください。");
      const mode = options.mode || "default";
      const metadata = options.metadata && typeof options.metadata === "object" && !Array.isArray(options.metadata)
        ? Object.assign({}, options.metadata)
        : {};
      const requestedMetric = String(options.metric || metadata.metric || "").toLowerCase();
      const timeMode = /(^|[_-])(time|duration|elapsed|seconds?|milliseconds?|ms|fastest|clear_time)([_-]|$)/i.test(mode);
      const metric = timeMode || /^(time|time_ms|clear_time_ms|duration_ms)$/.test(requestedMetric)
        ? "time"
        : /^(wins|win|win_count)$/.test(requestedMetric) ||
          /(^|[_-])(wins?|victories)([_-]|$)/i.test(mode)
          ? "wins"
          : "score";
      if (metric === "time" && !timeMode) {
        throw new TypeError("タイムランキングでは mode 名に time を含めてください（例: time-attack）。");
      }
      metadata.metric = metric;
      return invoke("score_submit", {
        score: Number(score),
        mode: mode,
        metric: metric,
        metadata: metadata,
        submissionId: typeof options.submissionId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(options.submissionId) ? options.submissionId : crypto.randomUUID(),
      });
    },
    async get(options) {
      options = options || {};
      const result = await invoke("leaderboard", {
        mode: options.mode || "default",
        limit: options.limit || 20,
      });
      if (result && typeof result.unavailableReason === "string" && result.unavailableReason.trim()) {
        const error = new Error(result.unavailableReason);
        error.code = "RANKING_UNAVAILABLE";
        throw error;
      }
      return Array.isArray(result && result.scores) ? result.scores : [];
    },
  },

  // One aggregate row per user/game/mode. There is no per-play event write; outcome writes use restricted, authenticated result actions or trusted server code.
  stats: {
    async get(options) {
      options = options || {};
      const result = await invoke("stats_get", {
        allGames: options.allGames === true,
        targetGameId: typeof options.gameId === "string" ? options.gameId : null,
        mode: typeof options.mode === "string" ? options.mode : null,
        limit: options.limit || 100,
      });
      return result.stats || [];
    },
    async getAll(options) {
      return KuroGames.stats.get(Object.assign({}, options || {}, { allGames: true }));
    },
    async recordResult(options) {
      options = options || {};
      const mode = typeof options.mode === "string" ? options.mode : "";
      const submissionId = typeof options.submissionId === "string" &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(options.submissionId)
        ? options.submissionId
        : (crypto.randomUUID ? crypto.randomUUID() : null);
      if (options.result !== "loss" || !/^[A-Za-z0-9_-]{1,40}$/.test(mode) || !submissionId) {
        throw new TypeError("recordResultはmode・submissionId・result=lossを指定してください。");
      }
      return invoke("record_result", {
        mode: mode,
        result: "loss",
        submissionId: submissionId,
        metadata: options.metadata && typeof options.metadata === "object" ? options.metadata : {},
      });
    },
    // Backwards-compatible alias. This now returns aggregate rows, not play-by-play events.
    async history(options) {
      console.warn("KuroGames.stats.history() is deprecated; use stats.get() or stats.getAll().");
      return KuroGames.stats.get(options || {});
    },
  },

  save: {
    async get(key) {
      const result = await invoke("save_get", { key: key || "default" });
      return result.value;
    },
    async set(key, value) {
      return invoke("save_set", { key: key || "default", value: value });
    },
    async delete(key) {
      return invoke("save_delete", { key: key || "default" });
    },
    async list(options) {
      options = options || {};
      const result = await invoke("save_list", { limit: options.limit || 100 });
      return result.saves || [];
    },
  },

  storage: {
    async get(key) { return KuroGames.save.get(key); },
    async set(key, value) { return KuroGames.save.set(key, value); },
    async remove(key) { return KuroGames.save.delete(key); },
    async list(options) { return KuroGames.save.list(options); },
  },

  world: {
    async list(options) {
      options = options || {};
      const result = await invoke("world_list", { limit: Math.min(100, Math.max(1, Math.floor(Number(options.limit) || 100))) });
      return Array.isArray(result.worlds) ? result.worlds : [];
    },
    async create(options) {
      options = options || {};
      const worldId = String(options.id || crypto.randomUUID());
      const result = await invoke("world_create", {
        worldId: worldId,
        name: String(options.name || "").trim(),
        passwordHash: String(options.passwordHash || ""),
        seed: Math.max(0, Math.min(9972, Math.floor(Number(options.seed) || 0)))
      });
      if (!result.room || !result.room.id) throw new Error("ワールドを作成できませんでした。");
      const room = await connectRoom(result.room, result.members || []);
      return { world: result.world, room };
    },
    async join(worldId, options) {
      options = options || {};
      const result = await invoke("world_join", {
        worldId: String(worldId || ""),
        passwordHash: String(options.passwordHash || "")
      });
      if (!result.room || !result.room.id) throw new Error("ワールドに参加できませんでした。");
      const room = await connectRoom(result.room, result.members || []);
      return { world: result.world, room };
    },
    async delete(worldId) {
      return invoke("world_delete", { worldId: String(worldId || "") });
    },
    async getBlocks(options) {
      options = options || {};
      const worldId = String(options.worldId || "");
      if (!worldId) throw new TypeError("worldIdを指定してください。");
      const limit = Math.max(500, Math.min(5000, Math.floor(Number(options.limit) || 5000)));
      const blocks = [];
      let offset = 0;
      let pages = 0;
      while (pages++ < 200) {
        const result = await invoke("world_blocks_get", { worldId: worldId, limit: limit, offset: offset });
        if (Array.isArray(result.blocks)) blocks.push(...result.blocks);
        if (result.nextOffset === null || result.nextOffset === undefined) return blocks;
        offset = Number(result.nextOffset);
        if (!Number.isSafeInteger(offset) || offset < 0) throw new Error("ワールドの保存データを読み取れませんでした。");
      }
      throw new Error("ワールドの保存データが多いため、一度に読み込めませんでした。");
    },
    async saveBlocks(changes, options) {
      options = options || {};
      const worldId = String(options.worldId || "");
      if (!worldId) throw new TypeError("worldIdを指定してください。");
      if (!Array.isArray(changes) || changes.length < 1 || changes.length > 200) {
        throw new TypeError("地形変更は1回につき200件以内で指定してください。");
      }
      return invoke("world_blocks_save", { worldId: worldId, changes: changes });
    },
  },

  multiplayer: {
    async addAiOpponent(room, options) {
      if (!room || typeof room.addAiOpponent !== "function") {
        throw new TypeError("接続済みのルームを指定してください。");
      }
      return room.addAiOpponent(options || {});
    },
    async setDaifugoReady(roomId, ready) {
      return invoke("daifugo_ready_set", { roomId: roomId, ready: !!ready });
    },
    async getDaifugoReadyState(roomId) {
      return invoke("daifugo_ready_state", { roomId: roomId });
    },
    async startDaifugoGame(roomId, rules) {
      return invoke("daifugo_start", { roomId: roomId, rules: rules || {} });
    },
    async getDaifugoGameState(roomId) {
      return invoke("daifugo_state", { roomId: roomId });
    },
    async submitDaifugoGameAction(roomId, action, cardIds) {
      return invoke("daifugo_action", {
        roomId: roomId,
        gameAction: action,
        cardIds: Array.isArray(cardIds) ? cardIds : [],
        actionId: createActionId(),
      });
    },
    async findRandomMatch() {
      beginKuroAiMatchSearch("daifugo");
      return await maybeUseKuroAiAutomaticMatch("daifugo", await invoke("matchmaking_join"), "official");
    },
    async getRandomMatchStatus() {
      return await maybeUseKuroAiAutomaticMatch("daifugo", await invoke("matchmaking_status"), "official");
    },
    async cancelRandomMatch() {
      resetKuroAiMatchSearch("daifugo");
      return invoke("daifugo_matchmaking_cancel");
    },
    async findUnoRandomMatch(ruleMode) {
      const mode = ruleMode === "local" ? "local" : "official";
      beginKuroAiMatchSearch("unon");
      return await maybeUseKuroAiAutomaticMatch("unon", await invoke("unon_matchmaking_join", { ruleMode: mode }), mode);
    },
    async getUnoRandomMatchStatus(ruleMode) {
      const mode = ruleMode === "local" ? "local" : "official";
      return await maybeUseKuroAiAutomaticMatch("unon", await invoke("unon_matchmaking_status", { ruleMode: mode }), mode);
    },
    async cancelUnoRandomMatch(ruleMode) {
      const mode = ruleMode === "local" ? "local" : "official";
      resetKuroAiMatchSearch("unon");
      return invoke("unon_matchmaking_cancel", { ruleMode: mode });
    },
    async joinSharedWorld() {
      const result = await invoke("world_join");
      return connectRoom(result.room, result.members || []);
    },
    async listRooms() {
      const result = await invoke("room_list");
      return result.rooms || [];
    },
    async createRoom(options) {
      options = options || {};
      const maxAllowed = gameId === "2eb37847-1b7e-43e4-ad98-901d5b830ac4" ? 2 : (gameId === "faa155cb-2143-4361-9a96-dc759d334e46" ? 4 : 35);
      const result = await invoke("room_create", { maxPlayers: Math.max(2, Math.min(maxAllowed, Math.floor(Number(options.maxPlayers) || 4))) });
      return connectRoom(result.room, result.members, { disableUnonAiControls: options.automaticMatch === true });
    },
    async joinRoom(roomCode) {
      const result = await invoke("room_join", { roomCode: roomCode });
      return connectRoom(result.room, result.members);
    },
  },

  async refreshConfig() {
    gameConfig = await invoke("get_config");
    return gameConfig;
  },
};

window.KuroGames = KuroGames;
})();