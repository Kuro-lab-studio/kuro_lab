
(function () {
"use strict";

const DEFAULT_URL = "https://cprvpphlfpmiegjiutjn.supabase.co";
const DEFAULT_KEY = "sb_publishable_BYPUfB0lrh26jV8_6ZQnpQ_wfAKOVyn";
const FUNCTION_NAME = "kurogames-online";

let gameId = null;
let gameConfig = null;
let requestCounter = 0;
let realtimeClientPromise = null;

function ensureReady() {
  if (!gameId) throw new Error("先に KuroGames.init({ gameId }) を実行してください。");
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
      resolve({ accessToken: event.data.access_token, user: event.data.user || null, useCloudflareProxy: event.data.useCloudflareProxy === true });
    }
    window.addEventListener("message", onMessage);
    window.parent.postMessage({ type: "kuro-online-auth-request", requestId }, "*");
  });
}

async function invoke(action, params) {
  ensureReady();
  const session = await requestParentSession();
  if (!session.accessToken) throw new Error("KUROアカウントの認証情報を取得できませんでした。");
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

function loadRealtimeClient() {
  if (window.supabase && window.supabase.createClient) return Promise.resolve(window.supabase);
  if (realtimeClientPromise) return realtimeClientPromise;
  realtimeClientPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2";
    script.async = true;
    script.onload = () => {
      if (window.supabase && window.supabase.createClient) resolve(window.supabase);
      else reject(new Error("Realtimeライブラリを読み込めませんでした。"));
    };
    script.onerror = () => reject(new Error("Realtimeライブラリの読み込みに失敗しました。"));
    document.head.appendChild(script);
  });
  return realtimeClientPromise;
}


async function connectRoomPolling(roomData, members, session) {
  const messageCallbacks = new Set(); const playerCallbacks = new Set();
  let active = true; let afterId = null; let timer = null; let busy = false; let cachedPlayers = [];
  function emitPlayers(next) {
    cachedPlayers = (next || []).map((m) => ({ userId: m.userId, kuroId: m.user && m.user.kuroId || null, displayName: m.user && m.user.display_name || "プレイヤー", joinedAt: m.joinedAt }));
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
    } catch (error) { console.warn("KUROGAMES GAS multiplayer poll:", error); }
    finally { busy = false; }
  }
  emitPlayers(members || []); await poll(); timer = setInterval(poll, 1400);
  return {
    room: roomData, members: members || [], getPlayers() { return cachedPlayers.slice(); },
    async getState() {
      return invoke("room_state_get", { roomId: roomData.id });
    },
    async updateState(state, expectedUpdatedAt) {
      const result = await invoke("room_state_update", {
        roomId: roomData.id,
        state: state,
        expectedUpdatedAt: expectedUpdatedAt || null,
      });
      if (!result.conflict) {
        const notification = {
          type: "room-state-updated",
          data: { updatedAt: result.updatedAt || null },
          from: session.user.id,
          sentAt: Date.now(),
        };
        messageCallbacks.forEach((callback) => {
          try { callback(notification); } catch (error) { console.error(error); }
        });
        await this.send("room-state-updated", { updatedAt: result.updatedAt || null });
      }
      return result;
    },
    onPlayersChange(callback) { if (typeof callback !== "function") return () => {}; playerCallbacks.add(callback); callback(cachedPlayers.slice()); return () => playerCallbacks.delete(callback); },
    onMessage(callback) { if (typeof callback !== "function") return () => {}; messageCallbacks.add(callback); return () => messageCallbacks.delete(callback); },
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

async function connectRoom(roomData, members) {
  const session = await requestParentSession();
  if (!session.accessToken || !session.user || !session.user.id) {
    throw new Error("KUROアカウントの認証情報を取得できませんでした。");
  }
  if (session.useCloudflareProxy) return connectRoomPolling(roomData, members, session);
  const library = await loadRealtimeClient();
  const client = library.createClient(DEFAULT_URL, DEFAULT_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    realtime: { params: { eventsPerSecond: 20 } },
  });
  client.realtime.setAuth(session.accessToken);
  const topic = "kurogame:" + gameId + ":" + roomData.id;
  const channel = client.channel(topic, {
    config: {
      private: true,
      broadcast: { ack: false, self: false },
      presence: { key: session.user.id },
    },
  });
  const messageCallbacks = new Set();
  const playerCallbacks = new Set();
  let active = true;
  let refreshTimer = null;
  let cachedPlayers = [];

  function readPlayers() {
    const state = channel.presenceState();
    const all = [];
    Object.keys(state || {}).forEach((key) => (state[key] || []).forEach((entry) => all.push(entry)));
    const unique = new Map();
    all.forEach((entry) => { if (entry && entry.userId) unique.set(entry.userId, entry); });
    cachedPlayers = Array.from(unique.values());
    playerCallbacks.forEach((callback) => {
      try { callback(cachedPlayers.slice()); } catch (error) { console.error(error); }
    });
  }

  channel
    .on("broadcast", { event: "game-event" }, (message) => {
      const payload = message && message.payload;
      messageCallbacks.forEach((callback) => {
        try { callback(payload); } catch (error) { console.error(error); }
      });
    })
    .on("presence", { event: "sync" }, readPlayers);

  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("ルームへの接続がタイムアウトしました。")), 15000);
    channel.subscribe((status, error) => {
      if (status === "SUBSCRIBED") {
        clearTimeout(timeout);
        resolve();
      } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
        clearTimeout(timeout);
        reject(error || new Error("ルームに接続できませんでした: " + status));
      }
    });
  });

  const metadata = session.user.user_metadata || {};
  const ownMember = (members || []).find((member) => member.userId === session.user.id);
  const displayName = parentAuth.profile?.username || metadata.username ||
    (ownMember && ownMember.user && ownMember.user.display_name) || metadata.display_name || "プレイヤー";
  await channel.track({
    userId: session.user.id,
    kuroId: ownMember && ownMember.user && ownMember.user.kuroId || null,
    displayName: String(displayName).slice(0, 40),
    joinedAt: new Date().toISOString(),
  });
  readPlayers();

  refreshTimer = setInterval(async () => {
    if (!active) return;
    try {
      const latest = await requestParentSession();
      if (latest.accessToken) client.realtime.setAuth(latest.accessToken);
      await invoke("room_heartbeat", { roomId: roomData.id });
    } catch (error) { console.warn("KUROGAMES room heartbeat:", error); }
  }, 30000);

  return {
    room: roomData,
    members: members || [],
    getPlayers() { return cachedPlayers.slice(); },
    async getState() {
      return invoke("room_state_get", { roomId: roomData.id });
    },
    async updateState(state, expectedUpdatedAt) {
      const result = await invoke("room_state_update", {
        roomId: roomData.id,
        state: state,
        expectedUpdatedAt: expectedUpdatedAt || null,
      });
      if (!result.conflict) {
        const notification = {
          type: "room-state-updated",
          data: { updatedAt: result.updatedAt || null },
          from: session.user.id,
          sentAt: Date.now(),
        };
        messageCallbacks.forEach((callback) => {
          try { callback(notification); } catch (error) { console.error(error); }
        });
        await this.send("room-state-updated", { updatedAt: result.updatedAt || null });
      }
      return result;
    },
    onPlayersChange(callback) {
      if (typeof callback !== "function") return function () {};
      playerCallbacks.add(callback);
      callback(cachedPlayers.slice());
      return function () { playerCallbacks.delete(callback); };
    },
    onMessage(callback) {
      if (typeof callback !== "function") return function () {};
      messageCallbacks.add(callback);
      return function () { messageCallbacks.delete(callback); };
    },
    async send(type, data) {
      if (!active) throw new Error("このルームから退出済みです。");
      if (typeof type !== "string" || !/^[A-Za-z0-9_-]{1,40}$/.test(type)) {
        throw new TypeError("イベント名は英数字・_・-の40文字以内で指定してください。");
      }
      const payload = { type: type, data: data, from: session.user.id, sentAt: Date.now() };
      if (new TextEncoder().encode(JSON.stringify(payload)).length > 32768) {
        throw new TypeError("1回の通信データは32KB以内にしてください。");
      }
      const result = await channel.send({ type: "broadcast", event: "game-event", payload: payload });
      if (result !== "ok") throw new Error("ゲームデータを送信できませんでした。");
      return true;
    },
    async leave() {
      if (!active) return;
      active = false;
      if (refreshTimer) clearInterval(refreshTimer);
      try { await channel.untrack(); } catch (_) {}
      try { await client.removeChannel(channel); } catch (_) {}
      try { await invoke("room_leave", { roomId: roomData.id }); } catch (error) { console.warn(error); }
    },
  };
}

const KuroGames = {
  async init(options) {
    options = options || {};
    const nextGameId = options.gameId;
    if (typeof nextGameId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(nextGameId)) {
      throw new Error("gameIdが正しくありません。Studioのオンライン設定画面からコピーしてください。");
    }
    gameId = nextGameId;
    gameConfig = await invoke("get_config");
    return { gameId: gameId, game: gameConfig.game, features: gameConfig.features };
  },

  get config() { return gameConfig; },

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
      return invoke("score_submit", {
        score: Number(score),
        mode: options.mode || "default",
        metadata: options.metadata || {},
        submissionId: options.submissionId || crypto.randomUUID(),
      });
    },
    async get(options) {
      options = options || {};
      const result = await invoke("leaderboard", {
        mode: options.mode || "default",
        limit: options.limit || 20,
      });
      return result.scores || [];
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
  },

  multiplayer: {
    async listRooms() {
      const result = await invoke("room_list");
      return result.rooms || [];
    },
    async createRoom(options) {
      options = options || {};
      const result = await invoke("room_create", { maxPlayers: Math.max(2, Math.min(35, Math.floor(Number(options.maxPlayers) || 4))) });
      return connectRoom(result.room, result.members);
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


import { createClient } from "https://esm.sh/@supabase/supabase-js@2.119.0";

        // KURO GAMES Supabase multiplayer transport
        const SUPABASE_URL = "https://cprvpphlfpmiegjiutjn.supabase.co";
        const SUPABASE_KEY = "sb_publishable_BYPUfB0lrh26jV8_6ZQnpQ_wfAKOVyn";
        const roomStorage = {};
        const sessionStorage = {
            getItem(key) { return Object.prototype.hasOwnProperty.call(roomStorage, key) ? roomStorage[key] : null; },
            setItem(key, value) {
                roomStorage[key] = String(value);
                window.parent.postMessage({ type: "kuro-werewolf-storage-set", key, value: String(value) }, "*");
            },
            removeItem(key) {
                delete roomStorage[key];
                window.parent.postMessage({ type: "kuro-werewolf-storage-remove", key }, "*");
            }
        };

        function requestParentAuth() {
            return new Promise((resolve, reject) => {
                const timeout = setTimeout(() => {
                    window.removeEventListener("message", receive);
                    reject(new Error("親ページからSupabase認証情報を受け取れませんでした。ページを再読み込みしてください。"));
                }, 15000);
                function receive(event) {
                    if (event.source !== window.parent || !event.data) return;
                    if (event.data.type === "kuro-werewolf-auth-error") {
                        clearTimeout(timeout);
                        window.removeEventListener("message", receive);
                        reject(new Error(event.data.message || "Supabase認証に失敗しました"));
                    }
                    if (event.data.type === "kuro-werewolf-auth") {
                        clearTimeout(timeout);
                        window.removeEventListener("message", receive);
                        resolve(event.data);
                    }
                }
                window.addEventListener("message", receive);
                window.parent.postMessage({ type: "kuro-werewolf-auth-request" }, "*");
            });
        }

        let parentAuth;
        try {
            parentAuth = await requestParentAuth();
            if (parentAuth.useCloudflareProxy !== true) {
                throw new Error("安全なCloudflare経由の通信を確認できません。ゲームを再起動してください。");
            }
            Object.assign(roomStorage, parentAuth.storage || {});
        } catch (authBootstrapError) {
            const banner = document.getElementById("auth-loading-banner");
            if (banner) banner.textContent = "Supabase認証に失敗しました: " + authBootstrapError.message;
            throw authBootstrapError;
        }

        async function kuroParentProxyFetch(input, init) {
            const request = new Request(input, init);
            const bytes = new Uint8Array(await request.arrayBuffer());
            let binary = "";
            for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(i + 0x8000, bytes.length)));
            const headers = {};
            request.headers.forEach((value, key) => { headers[key] = value; });
            const requestId = "kwp-" + Date.now() + "-" + Math.random().toString(36).slice(2);
            const result = await new Promise((resolve, reject) => {
                const timeout = setTimeout(() => {
                    window.removeEventListener("message", receive);
                    reject(new Error("Cloudflare経由のSupabase通信がタイムアウトしました"));
                }, 30000);
                function receive(event) {
                    if (event.source !== window.parent || !event.data || event.data.type !== "kuro-werewolf-proxy-response" || event.data.requestId !== requestId) return;
                    clearTimeout(timeout);
                    window.removeEventListener("message", receive);
                    if (event.data.error) reject(new Error(event.data.error));
                    else resolve(event.data.response);
                }
                window.addEventListener("message", receive);
                window.parent.postMessage({
                    type: "kuro-werewolf-proxy-request",
                    requestId,
                    path: new URL(request.url).pathname + new URL(request.url).search,
                    method: request.method,
                    headers,
                    bodyBase64: bytes.length ? btoa(binary) : ""
                }, "*");
            });
            let body = null;
            if (result.bodyBase64) {
                const raw = atob(result.bodyBase64), out = new Uint8Array(raw.length);
                for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
                body = out;
            } else if (result.bodyText !== undefined && ![204, 205, 304].includes(result.status)) body = result.bodyText;
            return new Response(body, { status: result.status, headers: result.headers || {} });
        }
        const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
            auth: { persistSession: false, autoRefreshToken: true, detectSessionInUrl: false },
            global: { fetch: kuroParentProxyFetch },
        });
        const { data: authSessionData, error: authSessionError } = await supabase.auth.setSession({
            access_token: parentAuth.access_token,
            refresh_token: parentAuth.refresh_token
        });
        if (authSessionError) throw authSessionError;
        await KuroGames.init({ gameId: "903a4c45-37bb-4a4b-a259-a5a8245de998" });
        let onlineRoom = null;
        const { data: kuroProfileData, error: kuroProfileError } = await supabase.from("profiles").select("kuro_id,username").eq("id", authSessionData.session.user.id).maybeSingle();
        parentAuth.profile = { ...(parentAuth.profile || {}), kuroId: kuroProfileError ? null : (kuroProfileData?.kuro_id || null), username: kuroProfileError ? null : (kuroProfileData?.username || authSessionData.session.user.user_metadata?.username || null) };

        const auth = {};
        const db = supabase;
        const mapUser = user => user ? { ...user, uid: user.id, kuroId: parentAuth.profile?.kuroId || null, username: parentAuth.profile?.username || user.user_metadata?.username || null } : null;

        async function signInAnonymously() {
            const { data, error } = await supabase.auth.getSession();
            if (error) throw error;
            if (!data.session) throw new Error("Supabaseセッションがありません");
            return { user: mapUser(data.session.user) };
        }
        async function signInWithCustomToken() {
            throw new Error("このゲームではKURO GAMESのSupabaseセッションを使用します");
        }
        function onAuthStateChanged(_auth, callback) {
            const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
                callback(mapUser(session?.user || null));
            });
            return () => subscription.unsubscribe();
        }

        function doc(_db, ...segments) {
            return { id: String(segments[segments.length - 1] || "") };
        }
        function makeSnapshot(row) {
            return {
                exists: () => Boolean(row),
                data: () => row ? row.room_data : undefined,
                updated_at: row?.updated_at || null
            };
        }
        async function getDoc(ref) {
            if (onlineRoom && onlineRoom.room && onlineRoom.room.room_code === ref.id) {
                const result = await onlineRoom.getState();
                return makeSnapshot(result.state ? { room_data: result.state, updated_at: result.updatedAt } : null);
            }
            const { data, error } = await supabase.from("werewolf_rooms")
                .select("room_data,updated_at")
                .eq("room_code", ref.id)
                .maybeSingle();
            if (error) throw error;
            return makeSnapshot(data);
        }
        async function setDoc(ref, roomData) {
            if (onlineRoom && onlineRoom.room && onlineRoom.room.room_code === ref.id) return;
            throw new Error("旧形式の人狼ルームは終了しました。6文字コードで新しいルームを作成してください。");
        }

        function onSnapshot(ref, callback, onError) {
            if (onlineRoom && onlineRoom.room && onlineRoom.room.room_code === ref.id) {
                let active = true;
                let loading = false;
                const deliver = async () => {
                    if (!active || loading) return;
                    loading = true;
                    try {
                        const snap = await getDoc(ref);
                        if (active) callback(snap);
                    } catch (error) {
                        if (active && onError) onError(error);
                    } finally {
                        loading = false;
                    }
                };
                const stopMessages = onlineRoom.onMessage(message => {
                    if (message && message.type === "room-state-updated") {
                        void deliver();
                    } else if (message && message.type === "room-closed") {
                        const closedRoom = onlineRoom;
                        if (roomUnsubscribe) { roomUnsubscribe(); roomUnsubscribe = null; }
                        if (timerInterval) { clearInterval(timerInterval); timerInterval = null; }
                        onlineRoom = null;
                        sessionStorage.removeItem(SESSION_KEY_ROOM);
                        resetToHomeUI();
                        showNotification("ホストがルームを解散しました。","🛑");
                        if (closedRoom) {
                            void (async () => {
                                const needsEdgeLeave = typeof closedRoom.getDurableState === "function";
                                try { await closedRoom.leave(); } catch (_) {}
                                if (needsEdgeLeave) {
                                    try { await invoke("room_leave", { roomId: closedRoom.room.id }); }
                                    catch (e) { console.warn("解散後の退出同期:", e); }
                                }
                            })();
                        }
                    }
                });
                const stopPlayers = typeof onlineRoom.onPlayersChange === "function"
                    ? onlineRoom.onPlayersChange(() => { void deliver(); })
                    : function () {};
                // Realtime/Cloudflareイベントを主経路にし、低頻度の再取得で取りこぼしを補完
                const timer = window.setInterval(() => {
                    if (document.visibilityState !== "hidden") void deliver();
                }, 30000);
                void deliver();
                return () => {
                    active = false;
                    stopMessages();
                    stopPlayers();
                    window.clearInterval(timer);
                };
            }
            let active = true;
            let loading = false;
            let realtimeConnected = false;
            let fallbackTimer = null;
            let initialFallbackTimer = null;
            let lastDeliveryError = "";
            const requestId = "ww-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
            const stopFallback = () => {
                if (fallbackTimer !== null) {
                    window.clearInterval(fallbackTimer);
                    fallbackTimer = null;
                }
            };
            const startFallback = () => {
                if (!active) return;
                if (initialFallbackTimer !== null) {
                    window.clearTimeout(initialFallbackTimer);
                    initialFallbackTimer = null;
                }
                if (fallbackTimer !== null) return;
                fallbackTimer = window.setInterval(() => {
                    if (!realtimeConnected && document.visibilityState !== "hidden") void deliver();
                }, 2500);
            };
            const deliver = async () => {
                if (!active || loading) return;
                loading = true;
                try {
                    const snap = await getDoc(ref);
                    if (active) {
                        lastDeliveryError = "";
                        callback(snap);
                    }
                } catch (error) {
                    const message = String(error && error.message || error);
                    if (active && onError && message !== lastDeliveryError) {
                        lastDeliveryError = message;
                        onError(error);
                    }
                } finally {
                    loading = false;
                }
            };
            const receiveRealtimeMessage = event => {
                if (event.source !== window.parent || !event.data || event.data.requestId !== requestId) return;
                const message = event.data;
                if (message.type === "kuro-werewolf-realtime-status") {
                    if (message.status === "POLLING_ONLY") {
                        realtimeConnected = false;
                        startFallback();
                    } else if (message.status === "SUBSCRIBED") {
                        realtimeConnected = true;
                        stopFallback();
                        if (initialFallbackTimer !== null) {
                            window.clearTimeout(initialFallbackTimer);
                            initialFallbackTimer = null;
                        }
                        void deliver();
                    } else if (message.status === "CHANNEL_ERROR" || message.status === "TIMED_OUT" || message.status === "CLOSED") {
                        realtimeConnected = false;
                        startFallback();
                        if (active && onError) {
                            const detail = message.detail ? " (" + message.detail + ")" : "";
                            onError(new Error("Supabase Realtimeへの接続に失敗しました: " + message.status + detail + "。GAS経由の自動同期に切り替えました。"));
                        }
                    }
                } else if (message.type === "kuro-werewolf-realtime-event") {
                    if (message.eventType === "DELETE") {
                        if (active) callback(makeSnapshot(null));
                    } else {
                        void deliver();
                    }
                }
            };
            window.addEventListener("message", receiveRealtimeMessage);
            window.parent.postMessage({
                type: "kuro-werewolf-realtime-subscribe",
                requestId,
                roomCode: ref.id
            }, "*");
            // WebSocketの接続結果を待つ間も、最初の部屋データはHTTPで取得する
            void deliver();
            initialFallbackTimer = window.setTimeout(() => {
                if (active && !realtimeConnected) startFallback();
            }, 4500);
            return () => {
                active = false;
                stopFallback();
                if (initialFallbackTimer !== null) {
                    window.clearTimeout(initialFallbackTimer);
                    initialFallbackTimer = null;
                }
                window.removeEventListener("message", receiveRealtimeMessage);
                window.parent.postMessage({
                    type: "kuro-werewolf-realtime-unsubscribe",
                    requestId
                }, "*");
            };
        }
        function buildPatch(updates) {
            const patch = {};
            for (const [path, value] of Object.entries(updates || {})) {
                const keys = path.split(".");
                let cursor = patch;
                for (let i = 0; i < keys.length - 1; i++) {
                    if (!cursor[keys[i]] || typeof cursor[keys[i]] !== "object" || Array.isArray(cursor[keys[i]])) cursor[keys[i]] = {};
                    cursor = cursor[keys[i]];
                }
                cursor[keys[keys.length - 1]] = value;
            }
            return patch;
        }
        function mergePatch(target, source) {
            for (const [key, value] of Object.entries(source || {})) {
                if (value && typeof value === "object" && !Array.isArray(value) &&
                    target[key] && typeof target[key] === "object" && !Array.isArray(target[key])) {
                    mergePatch(target[key], value);
                } else {
                    target[key] = value;
                }
            }
            return target;
        }
        async function runTransaction(_db, callback) {
            if (onlineRoom && currentRoomId && onlineRoom.room && onlineRoom.room.room_code === currentRoomId) {
                throw new Error("人狼の状態更新はサーバー操作APIを使用してください。");
            }
            for (let attempt = 0; attempt < 6; attempt++) {
                let snapshot = null;
                let roomRef = null;
                const patch = {};
                let shouldDelete = false;
                const transaction = {
                    get: async ref => {
                        roomRef = ref;
                        snapshot = await getDoc(ref);
                        return snapshot;
                    },
                    update: (ref, updates) => {
                        roomRef = ref;
                        mergePatch(patch, buildPatch(updates));
                    },
                    delete: ref => {
                        roomRef = ref;
                        shouldDelete = true;
                    }
                };
                const result = await callback(transaction);
                if (!roomRef || !snapshot || (!shouldDelete && Object.keys(patch).length === 0)) return result;
                if (onlineRoom && onlineRoom.room && onlineRoom.room.room_code === roomRef.id) {
                    const nextState = JSON.parse(JSON.stringify(snapshot.data() || {}));
                    if (shouldDelete) {
                        nextState.status = "gameover";
                        nextState.players = [];
                    } else {
                        mergePatch(nextState, patch);
                    }
                    const saved = await onlineRoom.updateState(nextState, snapshot.updated_at);
                    if (saved && saved.conflict) continue;
                    return result;
                }
                const { data, error } = await supabase.rpc("werewolf_update_room", {
                    p_room_code: roomRef.id,
                    p_patch: patch,
                    p_expected_updated_at: snapshot.updated_at,
                    p_delete: shouldDelete
                });
                if (error) throw error;
                if (data?.conflict) continue;
                if (data?.missing) return result;
                return result;
            }
            throw new Error("ルームの更新が競合しました。もう一度操作してください。");
        }
        async function werewolfServerAction(action, payload = {}) {
            if (!onlineRoom || !onlineRoom.room || onlineRoom.room.room_code !== currentRoomId) {
                throw new Error("オンラインルームに接続されていません。");
            }
            const result = await invoke("werewolf_action", {
                roomId: onlineRoom.room.id,
                gameAction: action,
                payload: payload || {},
                actionId: crypto.randomUUID()
            });
            if (result && result.state) {
                latestRoomData = result.state;
                const me = (result.state.players || []).find(p => p.uid === currentUser?.uid);
                if (me) renderRoomState(result.state, me);
            }
            try {
                await onlineRoom.send(action === "disband" ? "room-closed" : "room-state-updated", { updatedAt: Date.now() });
            } catch (error) {
                console.warn("人狼状態の通知に失敗しました。再同期で復旧します:", error);
            }
            return result;
        }
        async function updateDoc(ref, updates) {
            if (!onlineRoom || !onlineRoom.room || onlineRoom.room.room_code !== ref.id) {
                throw new Error("旧形式の人狼ルームは終了しました。6文字コードで新しいルームを作成してください。");
            }
            if (updates && updates.rolesConfig) return werewolfServerAction("set_config", { config: updates.rolesConfig });
            if (updates && updates.latestReaction) return werewolfServerAction("reaction", {
                emoji: updates.latestReaction.emoji, label: updates.latestReaction.label
            });
            throw new Error("この更新はサーバー判定APIでのみ実行できます。");
        }

        // ================= 楽しいWeb Audio効果音エンジン =================
        let soundEnabled = true;
        let audioCtx = null;

        window.toggleSound = function() {
            soundEnabled = !soundEnabled;
            const btn = document.getElementById('sound-toggle-btn');
            btn.textContent = soundEnabled ? '🔊' : '🔇';
            if (soundEnabled) playSound('pop');
        };

        window.playSound = function(type) {
            if (!soundEnabled) return;
            try {
                if (!audioCtx) {
                    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
                }
                if (audioCtx.state === 'suspended') {
                    audioCtx.resume();
                }

                const now = audioCtx.currentTime;
                const osc = audioCtx.createOscillator();
                const gain = audioCtx.createGain();
                osc.connect(gain);
                gain.connect(audioCtx.destination);

                if (type === 'pop') {
                    osc.type = 'sine';
                    osc.frequency.setValueAtTime(520, now);
                    osc.frequency.exponentialRampToValueAtTime(880, now + 0.08);
                    gain.gain.setValueAtTime(0.15, now);
                    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.09);
                    osc.start(now);
                    osc.stop(now + 0.09);
                } else if (type === 'stamp') {
                    osc.type = 'triangle';
                    osc.frequency.setValueAtTime(600, now);
                    osc.frequency.exponentialRampToValueAtTime(1100, now + 0.12);
                    gain.gain.setValueAtTime(0.12, now);
                    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.13);
                    osc.start(now);
                    osc.stop(now + 0.13);
                } else if (type === 'morning') {
                    // 明るい朝のチャイム
                    [523.25, 659.25, 783.99, 1046.5].forEach((freq, i) => {
                        const o = audioCtx.createOscillator();
                        const g = audioCtx.createGain();
                        o.type = 'triangle';
                        o.frequency.setValueAtTime(freq, now + i * 0.1);
                        g.gain.setValueAtTime(0.12, now + i * 0.1);
                        g.gain.exponentialRampToValueAtTime(0.001, now + i * 0.1 + 0.35);
                        o.connect(g);
                        g.connect(audioCtx.destination);
                        o.start(now + i * 0.1);
                        o.stop(now + i * 0.1 + 0.35);
                    });
                } else if (type === 'night') {
                    // 夜の神秘的な音
                    osc.type = 'sine';
                    osc.frequency.setValueAtTime(380, now);
                    osc.frequency.exponentialRampToValueAtTime(220, now + 0.4);
                    gain.gain.setValueAtTime(0.15, now);
                    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.42);
                    osc.start(now);
                    osc.stop(now + 0.42);
                } else if (type === 'fanfare') {
                    // 勝利ファンファーレ
                    [523.25, 659.25, 783.99, 1046.5, 783.99, 1046.5].forEach((freq, i) => {
                        const o = audioCtx.createOscillator();
                        const g = audioCtx.createGain();
                        o.type = 'triangle';
                        const start = now + i * 0.11;
                        o.frequency.setValueAtTime(freq, start);
                        g.gain.setValueAtTime(0.15, start);
                        g.gain.exponentialRampToValueAtTime(0.001, start + 0.3);
                        o.connect(g);
                        g.connect(audioCtx.destination);
                        o.start(start);
                        o.stop(start + 0.3);
                    });
                }
            } catch (e) {
                // オーディオ再生制限時は無視
            }
        };

        // 紙吹雪エフェクト発射
        function triggerConfetti() {
            const container = document.getElementById('confetti-container');
            container.innerHTML = '';
            const colors = ['#6366f1', '#ec4899', '#f59e0b', '#10b981', '#3b82f6', '#a855f7'];
            for (let i = 0; i < 65; i++) {
                const piece = document.createElement('div');
                piece.className = 'confetti-piece';
                piece.style.left = `${Math.random() * 100}vw`;
                piece.style.backgroundColor = colors[Math.floor(Math.random() * colors.length)];
                piece.style.animationDuration = `${2 + Math.random() * 2.2}s`;
                piece.style.animationDelay = `${Math.random() * 0.8}s`;
                container.appendChild(piece);
            }
            setTimeout(() => { container.innerHTML = ''; }, 5000);
        }

        // グローバル状態管理
        let currentUser = null;
        const kuroIdCache = new Map();
        const accountNameCache = new Map();
        let currentRoomId = null;
        let playerName = "";
        let roomUnsubscribe = null;
        let latestRoomData = null;
        let pendingVoteTarget = null;
        let pendingNightChoice = null;
        let timerInterval = null;
        let confirmCallback = null;
        let lastRenderedPhaseKey = "";
        let lastReactionId = "";

        // Supabase移行後もセッションキーを安定させるためのゲームID
        const appId = "kuro-werewolf";
        const SESSION_KEY_ROOM = `werewolf_room_${appId}`;
        const SESSION_KEY_NAME = `werewolf_name_${appId}`;

        // 楽しいアバター絵文字リスト
        const avatarEmojis = ['🐶', '🐱', '🐰', '🦊', '🐻', '🐼', '🐨', '🐯', '🦁', '🐸', '🐧', '🦄', '🐙', '🦖', '🐥', '🐹'];
        function getPlayerAvatar(index) {
            return avatarEmojis[index % avatarEmojis.length];
        }

        const roleDetails = {
            werewolf: {
                name: "人狼", icon: "🐺", camp: "人狼陣営", campColor: "bg-rose-100 text-rose-700",
                cardBg: "bg-gradient-to-br from-rose-50 to-orange-50 border-rose-200",
                desc: "夜のターンに村人を1人襲撃します。他の人狼と協力し、人間と人狼の数を同数以下にすれば勝利です！"
            },
            seer: {
                name: "占い師", icon: "🔮", camp: "村人陣営", campColor: "bg-sky-100 text-sky-700",
                cardBg: "bg-gradient-to-br from-sky-50 to-indigo-50 border-sky-200",
                desc: "毎夜、生きているプレイヤーを1人選んで占い、「人狼」か「人狼ではない（人間）」かを知ることができます！"
            },
            guard: {
                name: "狩人", icon: "🛡️", camp: "村人陣営", campColor: "bg-emerald-100 text-emerald-700",
                cardBg: "bg-gradient-to-br from-emerald-50 to-teal-50 border-emerald-200",
                desc: "毎夜、自分以外のプレイヤーを1人選んで人狼の襲撃から護衛することができます！"
            },
            medium: {
                name: "霊媒師", icon: "👻", camp: "村人陣営", campColor: "bg-purple-100 text-purple-700",
                cardBg: "bg-gradient-to-br from-purple-50 to-fuchsia-50 border-purple-200",
                desc: "昼の投票で処刑されたプレイヤーが「人狼」だったか「人間」だったかを翌朝に知ることができます！"
            },
            madman: {
                name: "狂人", icon: "😈", camp: "人狼陣営", campColor: "bg-amber-100 text-amber-700",
                cardBg: "bg-gradient-to-br from-amber-50 to-yellow-50 border-amber-200",
                desc: "人間ですが人狼陣営の味方です。占い師や霊媒師には「人間」と判定されます。嘘をついて村を盛り上げましょう！"
            },
            villager: {
                name: "村人", icon: "👨‍🌾", camp: "村人陣営", campColor: "bg-slate-200 text-slate-700",
                cardBg: "bg-gradient-to-br from-slate-50 to-indigo-50/40 border-slate-200",
                desc: "特別な能力はありませんが、鋭い観察眼とトーク力で人狼を見つけ出し、投票で処刑しましょう！"
            }
        };

        // ================= 認証の初期化とセッション復元 =================
        async function initAuth() {
            const banner = document.getElementById('auth-loading-banner');
            try {
                if (typeof __initial_auth_token !== 'undefined' && __initial_auth_token) {
                    await signInWithCustomToken(auth, __initial_auth_token);
                } else {
                    await signInAnonymously(auth);
                }
            } catch (err) {
                console.error("Auth error:", err);
                banner.innerHTML = `<span class="text-rose-600 font-black">⚠️ サーバー接続に失敗しました。ページを再読み込みしてください。</span>`;
                return;
            }

            onAuthStateChanged(auth, async (user) => {
                if (user) {
                    currentUser = user;
                    playerName = String(user.username || "").trim();
                    const accountNameElement = document.getElementById('player-account-name');
                    if (accountNameElement) accountNameElement.textContent = playerName || "アカウント名を取得できません";
                    if (!playerName) {
                        banner.innerHTML = `<span class="text-rose-600 font-black">KUROアカウント名を取得できません。再ログインしてからお試しください。</span>`;
                        return;
                    }
                    banner.classList.add('hidden');
                    document.getElementById('btn-create-room').disabled = false;
                    document.getElementById('btn-join-room').disabled = false;

                    const savedRoomId = sessionStorage.getItem(SESSION_KEY_ROOM);
                    if (savedRoomId && !currentRoomId) {
                        await attemptReconnectRoom(savedRoomId, playerName);
                    }
                }
            });
        }

        async function attemptReconnectRoom(roomId, fallbackName) {
            const normalized = String(roomId || "").toUpperCase();
            if (!/^[A-Z0-9]{6}$/.test(normalized)) {
                sessionStorage.removeItem(SESSION_KEY_ROOM);
                sessionStorage.removeItem(SESSION_KEY_NAME);
                return;
            }
            try {
                onlineRoom = await KuroGames.multiplayer.joinRoom(normalized);
                const snapshot = await onlineRoom.getState();
                const data = snapshot && snapshot.state;
                const me = (data?.players || []).find(p => p.uid === currentUser?.uid);
                if (!data || !me) throw new Error("再接続できる参加状態がありません。");
                currentRoomId = normalized;
                playerName = String(currentUser?.username || fallbackName || "").trim();
                subscribeToRoom(normalized);
                showNotification("前回のルームに再接続しました！","🔄");
            } catch (error) {
                if (onlineRoom) { try { await onlineRoom.leave(); } catch (_) {} onlineRoom = null; }
                sessionStorage.removeItem(SESSION_KEY_ROOM);
                console.warn("Reconnect skipped:",error);
            }
        }

        function getRoomDocRef(roomId) {
            return doc(db, 'artifacts', appId, 'public', 'data', 'rooms', roomId);
        }

        // ================= リアルタイム・スタンプ送信 =================
        let reactionCooldown = false;
        window.sendReaction = async function(emoji, label) {
            if (!currentRoomId || !currentUser || reactionCooldown) return;
            reactionCooldown = true;
            setTimeout(() => { reactionCooldown = false; }, 800);

            playSound('stamp');
            try {
                await updateDoc(getRoomDocRef(currentRoomId), {
                    latestReaction: {
                        id: `${currentUser.uid}_${Date.now()}`,
                        senderName: playerName,
                        emoji,
                        label,
                        ts: Date.now()
                    }
                });
            } catch (e) {
                // 無視
            }
        };

        function renderIncomingReaction(reaction) {
            if (!reaction || !reaction.id || reaction.id === lastReactionId) return;
            // 5秒以上前の古いスタンプは無視
            if (Date.now() - (reaction.ts || 0) > 5000) return;
            lastReactionId = reaction.id;

            if (reaction.senderName !== playerName) {
                playSound('stamp');
            }

            const overlay = document.getElementById('reaction-overlay');
            const bubble = document.createElement('div');
            bubble.className = 'stamp-bubble bg-white/95 border-2 border-indigo-200 px-4 py-2 rounded-full shadow-xl flex items-center gap-2 mx-2';
            bubble.innerHTML = `
                <span class="text-2xl">${reaction.emoji}</span>
                <span class="text-xs font-black text-slate-700">${escapeHtml(reaction.senderName)}: ${escapeHtml(reaction.label)}</span>
            `;
            overlay.appendChild(bubble);
            setTimeout(() => {
                bubble.remove();
            }, 2200);
        }

        // ================= ルーム作成・参加・退出 =================
        window.createRoom = async function() {
            playSound('pop');
            const nameInput = String(currentUser?.username || "").trim();
            if (!nameInput) {
                showNotification("KUROアカウント名を取得できません。再ログインしてください。", "⚠️");
                return;
            }
            if (!currentUser) return;

            playerName = nameInput;
            const btn = document.getElementById('btn-create-room');
            btn.disabled = true;

            try {
                onlineRoom = await KuroGames.multiplayer.createRoom({ maxPlayers: 35 });
                const roomId = String(onlineRoom.room.room_code || "").toUpperCase();
                if (!/^[A-Z0-9]{6}$/.test(roomId)) throw new Error("6文字のルームコードを取得できませんでした");

                const initialRoomData = {
                    roomId,
                    hostUid: currentUser.uid,
                    status: 'lobby',
                    createdAt: Date.now(),
                    players: [{
                        uid: currentUser.uid,
                        kuroId: currentUser.kuroId || null,
                        name: playerName,
                        role: null,
                        isAlive: true
                    }],
                    rolesConfig: {
                        werewolf: 1,
                        seer: 1,
                        guard: 0,
                        medium: 0,
                        madman: 0
                    },
                    gameState: null,
                    latestReaction: null
                };

                // room_create APIがサーバー側で公開ロビー状態を初期化済み。
                currentRoomId = roomId;
                sessionStorage.setItem(SESSION_KEY_ROOM, roomId);
                sessionStorage.setItem(SESSION_KEY_NAME, playerName);

                subscribeToRoom(roomId);
                showNotification(`ルーム ${roomId} がオープンしました！`, "🎪");
            } catch (err) {
                if (onlineRoom) { try { await onlineRoom.leave(); } catch (_) {} onlineRoom = null; }
                console.error(err);
                showNotification(err?.message || "ルーム作成に失敗しました", "❌");
            } finally {
                btn.disabled = false;
            }
        };

        window.joinRoom = async function() {
            playSound('pop');
            const normalizedCode = document.getElementById('room-code-input').value.trim().toUpperCase();
            if (!/^[A-Z0-9]{6}$/.test(normalizedCode)) {
                showNotification("6文字のルームコードを入力してください。","⚠️");
                return;
            }
            if (!currentUser) return;
            playerName = String(currentUser.username || "").trim();
            if (!playerName) {
                showNotification("KUROアカウント名を取得できません。再ログインしてください。","⚠️");
                return;
            }
            const btn = document.getElementById('btn-join-room');
            btn.disabled = true;
            try {
                onlineRoom = await KuroGames.multiplayer.joinRoom(normalizedCode);
                const result = await onlineRoom.getState();
                if (!result.state || !Array.isArray(result.state.players) ||
                    !result.state.players.some(p => p.uid === currentUser.uid)) throw new Error("ROOM_NOT_FOUND");
                if (!["lobby","playing","gameover"].includes(result.state.status)) throw new Error("GAME_ALREADY_STARTED");
                currentRoomId = normalizedCode;
                sessionStorage.setItem(SESSION_KEY_ROOM,normalizedCode);
                sessionStorage.setItem(SESSION_KEY_NAME,playerName);
                subscribeToRoom(normalizedCode);
                showNotification("ルーム "+normalizedCode+" に合流しました！","🎉");
            } catch (err) {
                if (onlineRoom) { try { await onlineRoom.leave(); } catch (_) {} onlineRoom = null; }
                const message=String(err?.message||err);
                if (message.includes("ROOM_NOT_FOUND")) showNotification("そのコードのルームが見つかりません。","❌");
                else if (message.includes("GAME_ALREADY_STARTED")) showNotification("このルームは既にゲームが始まっています。","⏳");
                else if (message.includes("ROOM_FULL")) showNotification("ルームが満員です（最大35人）。","⚠️");
                else { console.error(err); showNotification(message || "入室処理中にエラーが発生しました。","❌"); }
            } finally { btn.disabled=false; }
        };

        window.executeLeaveRoom = async function() {
            closeConfirmModal();
            if (!currentRoomId || !onlineRoom) {
                sessionStorage.removeItem(SESSION_KEY_ROOM);
                resetToHomeUI();
                return;
            }
            const leavingRoomId=currentRoomId;
            if (roomUnsubscribe) { roomUnsubscribe(); roomUnsubscribe=null; }
            if (timerInterval) { clearInterval(timerInterval); timerInterval=null; }
            try {
                const leavingRoom = onlineRoom;
                const needsEdgeLeave = typeof leavingRoom.getDurableState === "function";
                await leavingRoom.leave();
                // Durable ObjectsはWebSocket退出のみなのでDBの参加行を明示的に整理する。
                // Polling fallbackはSDK leave()がroom_leaveを実行するため二重送信しない。
                if (needsEdgeLeave) {
                    try { await invoke("room_leave", { roomId: leavingRoom.room.id }); }
                    catch (leaveSyncError) { console.warn("人狼退出DB同期:", leaveSyncError); }
                }
                onlineRoom=null;
                sessionStorage.removeItem(SESSION_KEY_ROOM);
                resetToHomeUI();
                showNotification("ルームから退出しました。","👋");
            } catch (error) {
                console.error("Leave room failed:",error);
                showNotification("退出を同期できませんでした。通信を確認して再試行してください。","⚠️");
                subscribeToRoom(leavingRoomId);
            }
        };

        window.executeDisbandRoom = async function() {
            closeConfirmModal();
            if (!currentRoomId || !onlineRoom || !latestRoomData || latestRoomData.hostUid !== currentUser.uid) {
                showNotification("ホストのみ解散できます。","⚠️"); return;
            }
            const disbandId=currentRoomId;
            if (roomUnsubscribe) { roomUnsubscribe(); roomUnsubscribe=null; }
            if (timerInterval) { clearInterval(timerInterval); timerInterval=null; }
            try {
                await werewolfServerAction("disband");
                const disbandRoom = onlineRoom;
                const needsEdgeLeave = typeof disbandRoom.getDurableState === "function";
                try { await disbandRoom.leave(); } catch (_) {}
                if (needsEdgeLeave) {
                    try { await invoke("room_leave", { roomId: disbandRoom.room.id }); }
                    catch (leaveSyncError) { console.warn("人狼解散後の参加状態同期:", leaveSyncError); }
                }
                onlineRoom=null;
                sessionStorage.removeItem(SESSION_KEY_ROOM);
                resetToHomeUI();
                showNotification("ルームを解散しました。参加者全員が退出します。","🛑");
            } catch (error) {
                console.error("Room disband failed:",error);
                showNotification(error?.message || "ルームの解散に失敗しました。","❌");
                subscribeToRoom(disbandId);
            }
        };

function resetToHomeUI() {
            currentRoomId = null;
            latestRoomData = null;
            lastRenderedPhaseKey = "";
            document.getElementById('header-room-info').classList.add('hidden');
            document.getElementById('leave-room-btn').classList.add('hidden');
            document.getElementById('reaction-bar').classList.add('hidden');
            switchScreen('screen-home');
        }

        // ================= リアルタイム同期リスナー =================
        function subscribeToRoom(roomId) {
            if (roomUnsubscribe) roomUnsubscribe();
            const roomRef = getRoomDocRef(roomId);

            roomUnsubscribe = onSnapshot(roomRef, async (snap) => {
                if (!snap.exists()) {
                    sessionStorage.removeItem(SESSION_KEY_ROOM);
                    resetToHomeUI();
                    showNotification("ルームが解散されました", "ℹ️");
                    return;
                }

                const data = snap.data();
                const roomPlayers = Array.isArray(data.players) ? data.players : [];
                const missingProfileIds = [...new Set(roomPlayers.filter(p => p && p.uid && (!p.kuroId || !accountNameCache.has(p.uid))).map(p => p.uid))];
                if (missingProfileIds.length) {
                    const { data: identityProfiles, error: identityProfileError } = await supabase.from("profiles").select("id,kuro_id,username").in("id", missingProfileIds);
                    if (!identityProfileError) (identityProfiles || []).forEach(profile => {
                        if (profile.kuro_id) kuroIdCache.set(profile.id, profile.kuro_id);
                        if (profile.username) accountNameCache.set(profile.id, profile.username);
                    });
                }
                data.players = roomPlayers.map(p => p && p.uid ? {
                    ...p,
                    kuroId: p.kuroId || kuroIdCache.get(p.uid) || null,
                    name: accountNameCache.get(p.uid) || p.name
                } : p);
                latestRoomData = data;

                const me = (data.players || []).find(p => p.uid === currentUser.uid);
                                if (!me) {
                    sessionStorage.removeItem(SESSION_KEY_ROOM);
                    if (roomUnsubscribe) { roomUnsubscribe(); roomUnsubscribe = null; }
                    if (timerInterval) { clearInterval(timerInterval); timerInterval = null; }
                    if (onlineRoom) { try { await onlineRoom.leave(); } catch (_) {} onlineRoom = null; }
                    resetToHomeUI();
                    showNotification("ルームから退出しました。", "ℹ️");
                    return;
                }

                // ヘッダー＆リアクションバー表示
                document.getElementById('header-room-info').classList.remove('hidden');
                document.getElementById('leave-room-btn').classList.remove('hidden');
                const disbandBtn = document.getElementById('disband-room-btn');
                if (disbandBtn) { if (data.hostUid === currentUser.uid) disbandBtn.classList.remove('hidden'); else disbandBtn.classList.add('hidden'); }
                document.getElementById('reaction-bar').classList.remove('hidden');
                document.getElementById('display-room-id').textContent = data.roomId;
                document.getElementById('display-player-name').textContent = me.name;

                // スタンプ処理
                if (data.latestReaction) {
                    renderIncomingReaction(data.latestReaction);
                }

                renderRoomState(data, me);
            }, (err) => {
                console.error("Snapshot listener error:", err);
                showNotification("通信が不安定になっています", "⚠️");
            });
        }

        function renderRoomState(data, me) {
            const isHost = data.hostUid === currentUser.uid;
            const phaseKey = `${data.status}_${data.gameState?.day || 0}_${data.gameState?.phase || ''}`;

            // フェーズ切り替わり時の効果音
            if (phaseKey !== lastRenderedPhaseKey) {
                lastRenderedPhaseKey = phaseKey;
                if (data.status === 'playing') {
                    if (data.gameState?.phase === 'discuss') playSound('morning');
                    else if (data.gameState?.phase === 'night') playSound('night');
                    else playSound('pop');
                } else if (data.status === 'gameover') {
                    playSound('fanfare');
                    triggerConfetti();
                }
            }

            if (data.status === 'lobby') {
                switchScreen('screen-room');
                renderLobbyScreen(data, isHost);
            } else if (data.status === 'playing') {
                switchScreen('screen-game');

                const aliveBadge = document.getElementById('my-alive-badge');
                if (me && me.isAlive) {
                    aliveBadge.textContent = "💖 生存中";
                    aliveBadge.className = "text-xs px-2.5 py-0.5 rounded-full font-black bg-emerald-100 text-emerald-700";
                } else {
                    aliveBadge.textContent = "👻 霊魂モード";
                    aliveBadge.className = "text-xs px-2.5 py-0.5 rounded-full font-black bg-rose-100 text-rose-700";
                }

                renderGamePhase(data, isHost, me);
            } else if (data.status === 'gameover') {
                switchScreen('screen-gameover');
                renderGameOverScreen(data, isHost);
            }
        }

        // ================= 待機所画面レンダリング・設定 =================
        function renderLobbyScreen(data, isHost) {
            document.getElementById('room-id-title').textContent = data.roomId;

            if (isHost) {
                document.getElementById('host-badge').classList.remove('hidden');
                document.getElementById('btn-auto-roles').classList.remove('hidden');
                document.getElementById('host-start-container').classList.remove('hidden');
                document.getElementById('waiting-host-msg').classList.add('hidden');
                document.querySelectorAll('.host-ctrl').forEach(el => el.classList.remove('hidden'));
            } else {
                document.getElementById('host-badge').classList.add('hidden');
                document.getElementById('btn-auto-roles').classList.add('hidden');
                document.getElementById('host-start-container').classList.add('hidden');
                document.getElementById('waiting-host-msg').classList.remove('hidden');
                document.querySelectorAll('.host-ctrl').forEach(el => el.classList.add('hidden'));
            }

            // メンバーリスト更新（楽しい動物アバター付き）
            const membersList = document.getElementById('room-members-list');
            document.getElementById('member-count').textContent = `${data.players.length}人参加中`;
            membersList.innerHTML = data.players.map((p, idx) => {
                const isMe = p.uid === currentUser.uid;
                const isRoomHost = p.uid === data.hostUid;
                const avatar = getPlayerAvatar(idx);
                return `
                    <div class="bg-white border-2 ${isMe ? 'border-indigo-400 bg-indigo-50/50 shadow-sm' : 'border-slate-200/80'} p-2.5 rounded-2xl text-xs sm:text-sm flex items-center justify-between gap-1.5 transition hover:scale-[1.02]">
                        <div class="flex items-center gap-1.5 truncate">
                            <span class="text-lg shrink-0">${avatar}</span>
                            <div class="min-w-0"><span class="font-black truncate block ${isMe ? 'text-indigo-700' : 'text-slate-800'}">${escapeHtml(p.name)}</span>${p.kuroId ? `<span class="block text-[9px] font-mono text-slate-400 truncate">${escapeHtml(p.kuroId)}</span>` : `<span class="block text-[9px] text-slate-300">KURO ID未登録</span>`}</div>
                        </div>
                        <span class="text-xs shrink-0">${isRoomHost ? '👑' : (isMe ? '<span class="text-[10px] bg-indigo-100 text-indigo-700 px-1.5 py-0.5 rounded-md font-bold">自分</span>' : '')}</span>
                    </div>
                `;
            }).join('');

            const cfg = data.rolesConfig || { werewolf: 1, seer: 1, guard: 0, medium: 0, madman: 0 };
            document.getElementById('cfg-werewolf').textContent = cfg.werewolf;
            document.getElementById('cfg-seer').textContent = cfg.seer;
            document.getElementById('cfg-guard').textContent = cfg.guard;
            document.getElementById('cfg-medium').textContent = cfg.medium;
            document.getElementById('cfg-madman').textContent = cfg.madman;

            const specialSum = cfg.werewolf + cfg.seer + cfg.guard + cfg.medium + cfg.madman;
            const villagerCount = Math.max(0, data.players.length - specialSum);
            document.getElementById('cfg-villager').textContent = villagerCount;

            const errEl = document.getElementById('config-error-msg');
            const startBtn = document.getElementById('start-game-btn');
            if (data.players.length < 3) {
                errEl.textContent = "※ゲーム開始には最低3人のプレイヤーが必要です！";
                errEl.classList.remove('hidden');
                startBtn.disabled = true;
            } else if (specialSum > data.players.length) {
                errEl.textContent = "※特殊役職の合計人数が参加人数を超えています！";
                errEl.classList.remove('hidden');
                startBtn.disabled = true;
            } else if (cfg.werewolf < 1) {
                errEl.textContent = "※人狼は最低1人必要です！";
                errEl.classList.remove('hidden');
                startBtn.disabled = true;
            } else {
                errEl.classList.add('hidden');
                startBtn.disabled = false;
            }
        }

        window.adjustRole = async function(roleKey, delta) {
            if (!latestRoomData || latestRoomData.hostUid !== currentUser.uid) return;
            playSound('pop');
            const cfg = { ...latestRoomData.rolesConfig };
            const totalPlayers = latestRoomData.players.length;
            const minVal = roleKey === 'werewolf' ? 1 : 0;
            const nextVal = Math.max(minVal, (cfg[roleKey] || 0) + delta);

            const otherSum = Object.entries(cfg)
                .filter(([k]) => k !== roleKey)
                .reduce((acc, [, v]) => acc + v, 0);

            if (delta > 0 && otherSum + nextVal > Math.max(totalPlayers, 3)) {
                showNotification("参加人数を超える役職数は設定できません", "⚠️");
                return;
            }

            cfg[roleKey] = nextVal;
            await updateDoc(getRoomDocRef(currentRoomId), { rolesConfig: cfg });
        };

        window.autoAssignRolesConfig = async function() {
            if (!latestRoomData || latestRoomData.hostUid !== currentUser.uid) return;
            playSound('pop');
            const n = latestRoomData.players.length;
            // 35人規模でも陣営比率が崩れないよう、人狼数を参加人数に応じて増やす
            const cfg = {
                werewolf: n <= 6 ? 1 : Math.max(2, Math.ceil(n / 5)),
                seer: 1,
                guard: n >= 5 ? 1 : 0,
                medium: n >= 7 ? 1 : 0,
                madman: n >= 5 ? 1 : 0
            };

            await updateDoc(getRoomDocRef(currentRoomId), { rolesConfig: cfg });
            showNotification(`${n}人用のベストバランスに設定しました！`, "✨");
        };

        window.startOnlineGame = async function() {
            if (!latestRoomData || latestRoomData.hostUid !== currentUser.uid) return;
            playSound('pop');
            try { await werewolfServerAction("start"); }
            catch (error) { showNotification(error?.message || "ゲームを開始できませんでした。","⚠️"); }
        };

        // ================= ゲームフェーズ描画 & 進行ロジック =================
        function renderGamePhase(data, isHost, me) {
            const gs = data.gameState;
            const phase = gs.phase;
            const container = document.getElementById('game-phase-container');
            const dayLabel = document.getElementById('game-day-label');
            const phaseTitleEl = document.getElementById('game-phase-title');

            dayLabel.textContent = `第${gs.day}日目`;

            if (timerInterval && phase !== 'discuss') {
                clearInterval(timerInterval);
                timerInterval = null;
            }

            // 1. 役職確認フェーズ
            if (phase === 'role_check') {
                phaseTitleEl.textContent = "🃏 運命の役職発表！";
                const myInfo = roleDetails[me.role] || roleDetails.villager;
                const confirmedList = gs.confirmedPlayers || [];
                const amIConfirmed = confirmedList.includes(me.uid);

                let fellowWolvesHtml = "";
                if (me.role === 'werewolf') {
                    const allies = data.players.filter(p => p.role === 'werewolf' && p.uid !== me.uid);
                    if (allies.length > 0) {
                        fellowWolvesHtml = `
                            <div class="bg-rose-100/80 border-2 border-rose-300 p-3 rounded-2xl text-xs text-rose-900 font-bold">
                                🐺 仲間の人狼: <strong>${allies.map(a => escapeHtml(a.name)).join('、')}</strong>
                            </div>
                        `;
                    }
                }

                container.innerHTML = `
                    <div class="space-y-5 animate-pop-in">
                        <div class="text-xs font-bold text-indigo-600">✨ 今回のあなたの役職はこちら！ ✨</div>
                        <div class="${myInfo.cardBg} border-2 p-6 rounded-3xl space-y-3 shadow-md">
                            <div class="text-6xl animate-float">${myInfo.icon}</div>
                            <div>
                                <span class="text-xs px-3 py-1 rounded-full font-black ${myInfo.campColor}">${myInfo.camp}</span>
                                <h3 class="text-3xl font-black text-slate-900 mt-2">${myInfo.name}</h3>
                            </div>
                            <p class="text-xs sm:text-sm text-slate-700 font-medium leading-relaxed text-left pt-1 bg-white/70 p-3.5 rounded-2xl">${myInfo.desc}</p>
                            ${fellowWolvesHtml}
                        </div>

                        <div class="text-xs font-bold text-slate-500">
                            確認完了メンバー: <strong class="text-indigo-600 text-sm">${confirmedList.length} / ${data.players.length}</strong> 人
                        </div>

                        ${!amIConfirmed
                            ? `<button onclick="confirmMyRole()" class="btn-pop w-full bg-gradient-to-r from-indigo-500 to-purple-500 hover:from-indigo-600 hover:to-purple-600 text-white font-black py-4 rounded-2xl text-base">OK！役職を確認した ✅</button>`
                            : `<div class="bg-emerald-50 border-2 border-emerald-200 text-emerald-700 text-xs sm:text-sm py-3.5 px-4 rounded-2xl font-black">✅ 確認完了！みんなの準備ができるまで待ってね！</div>`
                        }

                        ${isHost && confirmedList.length < data.players.length
                            ? `<button onclick="forceStartDay1()" class="text-xs text-slate-400 hover:text-slate-700 font-bold underline pt-1">全員を待たずに1日目をスタートする（ホスト）</button>`
                            : ''
                        }
                    </div>
                `;
            }

            // 2. 昼の討論フェーズ
            else if (phase === 'discuss') {
                phaseTitleEl.textContent = "☀️ 昼の議論タイム";

                let morningReportHtml = "";
                if (gs.day === 1) {
                    morningReportHtml = `<p class="text-sm font-bold text-slate-700">さわやかな朝がやってきました！まずはみんなで自己紹介や作戦会議を始めましょう！</p>`;
                } else {
                    if (gs.lastVictim) {
                        morningReportHtml = `<p class="text-sm font-bold text-slate-800">なんと昨夜、<span class="text-rose-600 font-black text-base underline decoration-rose-300 decoration-2">${escapeHtml(gs.lastVictim.name)}</span> さんが人狼の犠牲になってしまいました…！</p>`;
                    } else {
                        morningReportHtml = `<p class="text-sm text-emerald-700 font-black">🎉 昨夜は誰も犠牲になりませんでした！（狩人のナイス護衛、または襲撃なし！）</p>`;
                    }
                }

                let privateLogHtml = "";
                if (me.role === 'seer') {
                    const mySeerLogs = (gs.seerLogs || []).filter(l => l.seerUid === me.uid);
                    if (mySeerLogs.length > 0) {
                        const latest = mySeerLogs[mySeerLogs.length - 1];
                        privateLogHtml = `
                            <div class="bg-sky-50 border-2 border-sky-200 p-3.5 rounded-2xl text-left space-y-1">
                                <div class="text-xs font-black text-sky-700">🔮 あなたの占い結果（第${latest.day}夜）</div>
                                <div class="text-xs sm:text-sm text-slate-800 font-bold">
                                    <strong>${escapeHtml(latest.targetName)}</strong> さんは
                                    <span class="font-black ${latest.isWerewolf ? 'text-rose-600' : 'text-emerald-600'}">
                                        ${latest.isWerewolf ? '【人狼】でした！🐺' : '【人間（人狼ではない）】でした！✨'}
                                    </span>
                                </div>
                            </div>
                        `;
                    }
                } else if (me.role === 'medium') {
                    const myMedLogs = gs.mediumLogs || [];
                    if (myMedLogs.length > 0) {
                        const latest = myMedLogs[myMedLogs.length - 1];
                        privateLogHtml = `
                            <div class="bg-purple-50 border-2 border-purple-200 p-3.5 rounded-2xl text-left space-y-1">
                                <div class="text-xs font-black text-purple-700">👻 あなたの霊媒結果（第${latest.day}日処刑者）</div>
                                <div class="text-xs sm:text-sm text-slate-800 font-bold">
                                    処刑された <strong>${escapeHtml(latest.targetName)}</strong> さんは
                                    <span class="font-black ${latest.isWerewolf ? 'text-rose-600' : 'text-emerald-600'}">
                                        ${latest.isWerewolf ? '【人狼】でした！🐺' : '【人間（人狼ではない）】でした！✨'}
                                    </span>
                                </div>
                            </div>
                        `;
                    }
                }

                container.innerHTML = `
                    <div class="space-y-5">
                        <div class="flex items-center justify-between bg-amber-50/90 border-2 border-amber-200 px-4 py-3 rounded-2xl">
                            <div class="flex items-center gap-2">
                                <span class="text-2xl animate-spin" style="animation-duration: 12s;">☀️</span>
                                <span class="font-black text-sm text-amber-800">トーク残り時間</span>
                            </div>
                            <div class="flex items-center gap-1.5">
                                ${isHost ? `<button onclick="adjustDiscussTime(-60)" class="text-xs bg-white hover:bg-amber-100 border border-amber-200 text-amber-800 px-2 py-1 rounded-xl font-black">-1分</button>` : ''}
                                <div id="discuss-timer-display" class="font-mono text-xl font-black text-indigo-600 px-1">03:00</div>
                                ${isHost ? `<button onclick="adjustDiscussTime(60)" class="text-xs bg-white hover:bg-amber-100 border border-amber-200 text-amber-800 px-2 py-1 rounded-xl font-black">+1分</button>` : ''}
                            </div>
                        </div>

                        <div class="bg-slate-50 border-2 border-slate-200/80 p-4 rounded-2xl text-left space-y-1.5">
                            <div class="text-xs text-indigo-600 font-black uppercase">📢 朝のおしらせ</div>
                            ${morningReportHtml}
                        </div>

                        ${privateLogHtml}

                        <p class="text-xs text-slate-500 font-medium leading-relaxed">
                            💬 みんなで話し合って、人狼が誰なのか推理しよう！
                        </p>

                        ${isHost
                            ? `<button onclick="advanceToVotePhase()" class="btn-pop w-full bg-gradient-to-r from-indigo-500 to-purple-500 hover:from-indigo-600 hover:to-purple-600 text-white font-black py-4 rounded-2xl text-base">議論を終わって投票へ進む 🗳️</button>`
                            : `<div class="text-xs text-indigo-700 font-bold bg-indigo-50 py-3.5 rounded-2xl border border-indigo-100">ホストが投票タイムに進めるのを待っています...</div>`
                        }
                    </div>
                `;

                startDiscussTimer(gs.phaseStartedAt, gs.discussDuration || 180);
            }

            // 3. 投票フェーズ
            else if (phase === 'vote') {
                phaseTitleEl.textContent = "🗳️ ドキドキ投票タイム";
                const alivePlayers = data.players.filter(p => p.isAlive);
                const votes = gs.votes || {};
                const myVote = votes[me.uid] || (pendingVoteTarget?.userId === me.uid ? pendingVoteTarget.targetUid : null);
                const myVotePending = pendingVoteTarget?.userId === me.uid && !votes[me.uid];
                const votedCount = typeof gs.votedCount === "number" ? gs.votedCount : alivePlayers.filter(p => Boolean(votes[p.uid])).length;

                let tieNoticeHtml = gs.isTieVote
                    ? `<div class="bg-amber-100 border-2 border-amber-300 text-amber-900 text-xs p-3 rounded-2xl font-black animate-bounce">⚠️ 票が同数だったため、運命の決選（再）投票を行います！</div>`
                    : '';

                let voteControlHtml = "";
                if (!me.isAlive) {
                    voteControlHtml = `<div class="bg-slate-50 border-2 border-slate-200 p-4 rounded-2xl text-xs font-bold text-slate-500">👻 あなたは霊魂モードのため、みんなの投票を見守っています。</div>`;
                } else {
                    const candidates = alivePlayers.filter(t => t.uid !== me.uid);
                    voteControlHtml = `
                        <div class="bg-rose-50/50 border-2 border-rose-100 p-4 rounded-2xl space-y-3 text-left">
                            <label class="text-xs text-rose-700 font-black uppercase flex justify-between items-center">
                                <span>👉 追放したい人をタップ！</span>
                                ${myVotePending ? '<span class="bg-sky-100 text-sky-700 px-2 py-0.5 rounded-full">⏳ 送信中…</span>' : myVote ? '<span class="bg-emerald-100 text-emerald-700 px-2 py-0.5 rounded-full">✅ 投票済み（変更OK）</span>' : '<span class="bg-amber-100 text-amber-700 px-2 py-0.5 rounded-full">未投票</span>'}
                            </label>
                            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                                ${candidates.map(t => {
                                    const selected = myVote === t.uid;
                                    const pIdx = data.players.findIndex(p => p.uid === t.uid);
                                    return `
                                        <button onclick="submitMyVote('${t.uid}')"
                                                class="btn-pop p-3.5 rounded-2xl border-2 text-left font-black text-sm flex items-center justify-between ${selected ? 'bg-rose-500 border-rose-600 text-white' : 'bg-white border-slate-200 text-slate-800 hover:border-rose-300'}">
                                            <div class="flex items-center gap-2 truncate">
                                                <span class="text-lg">${getPlayerAvatar(pIdx)}</span>
                                                <span class="truncate">${escapeHtml(t.name)}</span>
                                            </div>
                                            <span class="text-lg">${selected ? '🎯' : '🗳️'}</span>
                                        </button>
                                    `;
                                }).join('')}
                            </div>
                        </div>
                    `;
                }

                container.innerHTML = `
                    <div class="space-y-5">
                        <div class="inline-flex p-4 bg-rose-100 border-2 border-rose-200 rounded-3xl text-3xl animate-float">🗳️</div>
                        <div class="space-y-1">
                            <h3 class="text-xl font-black text-slate-900">処刑する人を決めよう</h3>
                            <p class="text-xs text-slate-500 font-medium">一番多く票を集めた人が追放されます。全員投票すると自動で次へ進みます！</p>
                        </div>

                        ${tieNoticeHtml}
                        ${voteControlHtml}

                        <div class="text-xs font-bold text-slate-500">
                            投票完了: <strong class="text-indigo-600 text-sm">${votedCount} / ${alivePlayers.length}</strong> 人
                        </div>

                        ${isHost
                            ? `<button onclick="forceTallyVotes()" class="btn-pop w-full bg-rose-500 hover:bg-rose-600 text-white font-black py-3.5 rounded-2xl text-sm">今すぐ投票を締め切って集計する（ホスト） ⚖️</button>`
                            : ''
                        }
                    </div>
                `;
            }

            // 4. 夜のターン
            else if (phase === 'night') {
                phaseTitleEl.textContent = "🌙 静かな夜のターン";
                const alivePlayers = data.players.filter(p => p.isAlive);
                const nightActions = gs.nightActions || { werewolf: {}, seer: {}, guard: {} };
                const pendingNightTarget = pendingNightChoice?.userId === me.uid && pendingNightChoice.role === me.role
                    ? pendingNightChoice.targetUid : null;

                let execBannerHtml = gs.lastExecution
                    ? `<div class="bg-slate-100 border-2 border-slate-200 p-3 rounded-2xl text-xs font-bold text-slate-700">⚖️ 昼の投票により、<strong class="text-rose-600">${escapeHtml(gs.lastExecution.name)}</strong> さんが追放されました。</div>`
                    : '';

                if (!me.isAlive) {
                    container.innerHTML = `
                        <div class="space-y-4 py-4">
                            ${execBannerHtml}
                            <div class="text-6xl animate-float">👻</div>
                            <h3 class="text-xl font-black text-slate-800">あなたは霊魂モードです</h3>
                            <p class="text-xs text-slate-500 font-medium">生存者たちが夜の秘密行動を終えるのを応援しながら待ちましょう！</p>
                        </div>
                    `;
                    return;
                }

                let actionHtml = "";
                const hasActed = checkPlayerNightActed(me, nightActions);

                if (me.role === 'werewolf') {
                    const myTarget = (nightActions.werewolf || {})[me.uid] || pendingNightTarget;
                    const targets = alivePlayers.filter(t => t.role !== 'werewolf');
                    const otherWolvesChoices = Object.entries(nightActions.werewolf || {})
                        .filter(([uid]) => uid !== me.uid)
                        .map(([uid, tUid]) => {
                            const wolf = data.players.find(p => p.uid === uid);
                            const target = data.players.find(p => p.uid === tUid);
                            return wolf && target ? `${escapeHtml(wolf.name)} → ${escapeHtml(target.name)}` : '';
                        }).filter(Boolean);

                    actionHtml = `
                        <div class="space-y-3 text-left">
                            <div class="text-center space-y-1">
                                <span class="text-4xl">🐺</span>
                                <h4 class="font-black text-rose-600 text-lg">人狼の襲撃タイム</h4>
                                <p class="text-xs text-slate-500 font-medium">今夜襲撃する人間を1人選んでください！</p>
                            </div>
                            ${otherWolvesChoices.length > 0 ? `<div class="text-xs bg-rose-100 border border-rose-300 p-2.5 rounded-2xl text-rose-900 font-bold">仲間の選択: ${otherWolvesChoices.join(' / ')}</div>` : ''}
                            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                                ${targets.map(t => {
                                    const pIdx = data.players.findIndex(p => p.uid === t.uid);
                                    return `
                                    <button onclick="submitNightAction('werewolf', '${t.uid}')"
                                            class="btn-pop p-3.5 rounded-2xl border-2 text-left font-black text-sm flex items-center justify-between ${myTarget === t.uid ? 'bg-rose-500 border-rose-600 text-white' : 'bg-white border-slate-200 text-slate-800 hover:border-rose-300'}">
                                        <div class="flex items-center gap-2 truncate">
                                            <span class="text-lg">${getPlayerAvatar(pIdx)}</span>
                                            <span class="truncate">${escapeHtml(t.name)}</span>
                                        </div>
                                        <span class="text-lg">${myTarget === t.uid ? '🩸' : '🐺'}</span>
                                    </button>
                                    `;
                                }).join('')}
                            </div>
                        </div>
                    `;
                } else if (me.role === 'seer') {
                    const mySeerRecord = (nightActions.seer || {})[me.uid];
                    const targets = alivePlayers.filter(t => t.uid !== me.uid);

                    if (mySeerRecord) {
                        const targetPlayer = data.players.find(p => p.uid === mySeerRecord.targetUid);
                        actionHtml = `
                            <div class="bg-sky-50 border-2 border-sky-200 p-5 rounded-3xl space-y-2 animate-pop-in">
                                <div class="text-4xl">🔮</div>
                                <div class="text-xs text-sky-700 font-black">✨ 占い完了！ ✨</div>
                                <p class="text-sm font-bold text-slate-800">
                                    <strong>${escapeHtml(targetPlayer ? targetPlayer.name : '対象')}</strong> さんは
                                    <span class="font-black text-base ${mySeerRecord.isWerewolf ? 'text-rose-600' : 'text-emerald-600'}">
                                        ${mySeerRecord.isWerewolf ? '【人狼】🐺' : '【人間（人狼ではない）】✨'}
                                    </span>
                                    でした！
                                </p>
                                <p class="text-xs text-slate-500 pt-1">他の人の夜行動が終わるのを待っています...</p>
                            </div>
                        `;
                    } else {
                        actionHtml = `
                            <div class="space-y-3 text-left">
                                <div class="text-center space-y-1">
                                    <span class="text-4xl">🔮</span>
                                    <h4 class="font-black text-sky-600 text-lg">占い師の透視</h4>
                                    <p class="text-xs text-slate-500 font-medium">正体を知りたい人を1人選んでね（1夜に1回だけ！）</p>
                                </div>
                                <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                                    ${targets.map(t => {
                                        const pIdx = data.players.findIndex(p => p.uid === t.uid);
                                        const selectedPending = pendingNightTarget === t.uid;
                                    return `
                                        <button onclick="submitNightAction('seer', '${t.uid}')"
                                                class="btn-pop p-3.5 rounded-2xl border-2 ${selectedPending ? 'bg-sky-100 border-sky-400 text-sky-900' : 'bg-white border-slate-200 hover:border-sky-400 hover:bg-sky-50/40 text-slate-800'} text-left font-black text-sm flex items-center justify-between">
                                            <div class="flex items-center gap-2 truncate">
                                                <span class="text-lg">${getPlayerAvatar(pIdx)}</span>
                                                <span class="truncate">${escapeHtml(t.name)}</span>
                                            </div>
                                            <span class="text-lg">${selectedPending ? '⏳' : '🔮'}</span>
                                        </button>
                                        `;
                                    }).join('')}
                                </div>
                            </div>
                        `;
                    }
                } else if (me.role === 'guard') {
                    const myTarget = (nightActions.guard || {})[me.uid] || pendingNightTarget;
                    const targets = alivePlayers.filter(t => t.uid !== me.uid);
                    actionHtml = `
                        <div class="space-y-3 text-left">
                            <div class="text-center space-y-1">
                                <span class="text-4xl">🛡️</span>
                                <h4 class="font-black text-emerald-600 text-lg">狩人のボディガード</h4>
                                <p class="text-xs text-slate-500 font-medium">人狼の襲撃から守りたい人を1人選んでね！</p>
                            </div>
                            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                                ${targets.map(t => {
                                    const pIdx = data.players.findIndex(p => p.uid === t.uid);
                                    return `
                                    <button onclick="submitNightAction('guard', '${t.uid}')"
                                            class="btn-pop p-3.5 rounded-2xl border-2 text-left font-black text-sm flex items-center justify-between ${myTarget === t.uid ? 'bg-emerald-500 border-emerald-600 text-white' : 'bg-white border-slate-200 text-slate-800 hover:border-emerald-300'}">
                                        <div class="flex items-center gap-2 truncate">
                                            <span class="text-lg">${getPlayerAvatar(pIdx)}</span>
                                            <span class="truncate">${escapeHtml(t.name)}</span>
                                        </div>
                                        <span class="text-lg">${myTarget === t.uid ? '🛡️' : '👉'}</span>
                                    </button>
                                    `;
                                }).join('')}
                            </div>
                        </div>
                    `;
                } else {
                    actionHtml = `
                        <div class="space-y-3 py-4">
                            <div class="text-5xl animate-float">😴</div>
                            <h4 class="font-black text-slate-800 text-lg">ぐっすりおやすみタイム</h4>
                            <p class="text-xs text-slate-500 font-medium leading-relaxed">
                                あなたには夜の特殊行動がありません。<br>能力者たちが行動を終えるまでリラックスして待ってね！
                            </p>
                        </div>
                    `;
                }

                const activeNightActors = alivePlayers.filter(p => ['werewolf', 'seer', 'guard'].includes(p.role));
                const completedActorsCount = activeNightActors.filter(p => checkPlayerNightActed(p, nightActions)).length;

                container.innerHTML = `
                    <div class="space-y-5">
                        ${execBannerHtml}
                        ${actionHtml}
                        <div class="text-xs font-bold text-slate-500 pt-2 border-t-2 border-slate-100">
                            夜の行動完了: <strong class="text-indigo-600 text-sm">${completedActorsCount} / ${activeNightActors.length}</strong> 人
                            ${hasActed && ['werewolf', 'guard'].includes(me.role) ? '<span class="text-emerald-600 font-black ml-2">（セット完了・変更OK）</span>' : ''}
                        </div>
                        ${isHost
                            ? `<button onclick="forceFinishNightPhase()" class="btn-pop w-full bg-gradient-to-r from-indigo-500 to-purple-500 text-white font-black py-3.5 rounded-2xl text-sm">夜を明かして朝にする（ホスト） 🌅</button>`
                            : ''
                        }
                    </div>
                `;
            }
        }

        function checkPlayerNightActed(player, nightActions) {
            if (!nightActions) return false;
            if (player.role === 'werewolf') return Boolean((nightActions.werewolf || {})[player.uid]);
            if (player.role === 'seer') return Boolean((nightActions.seer || {})[player.uid]);
            if (player.role === 'guard') return Boolean((nightActions.guard || {})[player.uid]);
            return true;
        }

        // ================= トランザクション付きゲームアクション =================

        window.confirmMyRole = async function() {
            if (!currentRoomId || !currentUser) return;
            playSound('pop');
            try { await werewolfServerAction("confirm_role"); }
            catch (error) { showNotification(error?.message || "役職確認を送信できませんでした。","⚠️"); }
        };

        window.forceStartDay1 = async function() {
            if (!latestRoomData || latestRoomData.hostUid !== currentUser.uid) return;
            playSound('pop');
            try { await werewolfServerAction("force_start_day1"); }
            catch (error) { showNotification(error?.message || "昼フェーズへ進めませんでした。","⚠️"); }
        };

        function startDiscussTimer(startedAt, durationSec) {
            if (timerInterval) clearInterval(timerInterval);
            const update = () => {
                const el = document.getElementById('discuss-timer-display');
                if (!el) return;
                const elapsed = Math.floor((Date.now() - startedAt) / 1000);
                const remaining = Math.max(0, durationSec - elapsed);
                const mins = String(Math.floor(remaining / 60)).padStart(2, '0');
                const secs = String(remaining % 60).padStart(2, '0');
                el.textContent = remaining === 0 ? "時間終了！" : `${mins}:${secs}`;
                if (remaining <= 30) {
                    el.classList.remove('text-indigo-600');
                    el.classList.add('text-rose-600', 'animate-pulse');
                } else {
                    el.classList.add('text-indigo-600');
                    el.classList.remove('text-rose-600', 'animate-pulse');
                }
            };
            update();
            timerInterval = setInterval(update, 1000);
        }

        window.adjustDiscussTime = async function(deltaSec) {
            if (!latestRoomData || latestRoomData.hostUid !== currentUser.uid) return;
            playSound('pop');
            const currentDuration=latestRoomData.gameState?.discussDuration || 180;
            const duration=Math.max(60,Math.min(600,currentDuration+Number(deltaSec||0)));
            try { await werewolfServerAction("adjust_discuss_time",{duration}); }
            catch (error) { showNotification(error?.message || "議論時間を変更できませんでした。","⚠️"); }
        };

        window.advanceToVotePhase = async function() {
            if (!latestRoomData || latestRoomData.hostUid !== currentUser.uid) return;
            playSound('pop');
            try { await werewolfServerAction("advance_vote"); }
            catch (error) { showNotification(error?.message || "投票フェーズへ進めませんでした。","⚠️"); }
        };

        

        let isSubmittingVote = false;
        window.submitMyVote = async function(targetUid) {
            if (!currentRoomId || !currentUser || isSubmittingVote) return;
            playSound('pop');
            isSubmittingVote=true;
            pendingVoteTarget={userId:currentUser.uid,targetUid};
            if(latestRoomData) {
                const me=(latestRoomData.players||[]).find(p=>p.uid===currentUser.uid);
                if(me) renderRoomState(latestRoomData,me);
            }
            try { await werewolfServerAction("submit_vote",{targetUid}); }
            catch (error) { showNotification(error?.message || "投票の送信に失敗しました。","⚠️"); }
            finally {
                isSubmittingVote=false;
                pendingVoteTarget=null;
                if(latestRoomData) {
                    const me=(latestRoomData.players||[]).find(p=>p.uid===currentUser.uid);
                    if(me) renderRoomState(latestRoomData,me);
                }
            }
        };

        

        window.forceTallyVotes = async function() {
            if (!latestRoomData || latestRoomData.hostUid !== currentUser.uid) return;
            playSound('pop');
            try { await werewolfServerAction("force_tally"); }
            catch (error) { showNotification(error?.message || "投票集計に失敗しました。","⚠️"); }
        };

        

        function applyVoteResolutionInTx(tx, roomRef, data, votes) {
            const alivePlayers = data.players.filter(p => p.isAlive);
            const counts = {};
            Object.entries(votes).forEach(([voterUid, targetUid]) => {
                if (alivePlayers.some(p => p.uid === voterUid) && alivePlayers.some(p => p.uid === targetUid)) {
                    counts[targetUid] = (counts[targetUid] || 0) + 1;
                }
            });

            const entries = Object.entries(counts);
            if (entries.length === 0) {
                tx.update(roomRef, {
                    'gameState.votes': {},
                    'gameState.isTieVote': true
                });
                return;
            }

            const maxVotes = Math.max(...entries.map(([, c]) => c));
            const topCandidates = entries.filter(([, c]) => c === maxVotes).map(([uid]) => uid);

            if (topCandidates.length > 1 && !data.gameState.isTieVote) {
                tx.update(roomRef, {
                    'gameState.votes': {},
                    'gameState.isTieVote': true
                });
                return;
            }

            const executedUid = topCandidates[Math.floor(Math.random() * topCandidates.length)];
            const executedPlayer = data.players.find(p => p.uid === executedUid);
            const updatedPlayers = data.players.map(p =>
                p.uid === executedUid ? { ...p, isAlive: false } : p
            );

            const mediumLogs = [...(data.gameState.mediumLogs || [])];
            if (executedPlayer) {
                mediumLogs.push({
                    day: data.gameState.day,
                    targetName: executedPlayer.name,
                    isWerewolf: executedPlayer.role === 'werewolf'
                });
            }

            const winCheck = checkWinCondition(updatedPlayers);
            if (winCheck) {
                tx.update(roomRef, {
                    status: 'gameover',
                    players: updatedPlayers,
                    'gameState.winner': winCheck.winner,
                    'gameState.winReason': winCheck.reason,
                    'gameState.lastExecution': executedPlayer ? { uid: executedPlayer.uid, name: executedPlayer.name } : null
                });
                return;
            }

            tx.update(roomRef, {
                players: updatedPlayers,
                'gameState.phase': 'night',
                'gameState.votes': {},
                'gameState.isTieVote': false,
                'gameState.nightActions': { werewolf: {}, seer: {}, guard: {} },
                'gameState.mediumLogs': mediumLogs,
                'gameState.lastExecution': executedPlayer ? { uid: executedPlayer.uid, name: executedPlayer.name } : null,
                'gameState.phaseStartedAt': Date.now()
            });
        }

        let isSubmittingNight = false;
        window.submitNightAction = async function(actionType, targetUid) {
            if (!currentRoomId || !currentUser || isSubmittingNight) return;
            playSound('pop');
            isSubmittingNight=true;
            pendingNightChoice={userId:currentUser.uid,role:actionType,targetUid};
            if(latestRoomData) {
                const me=(latestRoomData.players||[]).find(p=>p.uid===currentUser.uid);
                if(me) renderRoomState(latestRoomData,me);
            }
            try { await werewolfServerAction("night_action",{targetUid,roleAction:actionType}); }
            catch (error) { showNotification(error?.message || "夜の行動を送信できませんでした。","⚠️"); }
            finally {
                isSubmittingNight=false;
                pendingNightChoice=null;
                if(latestRoomData) {
                    const me=(latestRoomData.players||[]).find(p=>p.uid===currentUser.uid);
                    if(me) renderRoomState(latestRoomData,me);
                }
            }
        };

        

        window.forceFinishNightPhase = async function() {
            if (!latestRoomData || latestRoomData.hostUid !== currentUser.uid) return;
            playSound('pop');
            try { await werewolfServerAction("force_finish_night"); }
            catch (error) { showNotification(error?.message || "夜明け処理に失敗しました。","⚠️"); }
        };

        

        function applyNightResolutionInTx(tx, roomRef, data, nightActions, seerLogs) {
            const alivePlayers = data.players.filter(p => p.isAlive);

            const wolfVotes = Object.values(nightActions.werewolf || {}).filter(uid =>
                alivePlayers.some(p => p.uid === uid && p.role !== 'werewolf')
            );
            let attackTargetUid = null;
            if (wolfVotes.length > 0) {
                const freq = {};
                wolfVotes.forEach(uid => { freq[uid] = (freq[uid] || 0) + 1; });
                const max = Math.max(...Object.values(freq));
                const candidates = Object.entries(freq).filter(([, c]) => c === max).map(([u]) => u);
                attackTargetUid = candidates[Math.floor(Math.random() * candidates.length)];
            }

            const guardedUids = new Set(Object.values(nightActions.guard || {}));

            let victimPlayer = null;
            if (attackTargetUid && !guardedUids.has(attackTargetUid)) {
                victimPlayer = data.players.find(p => p.uid === attackTargetUid) || null;
            }

            const updatedPlayers = data.players.map(p =>
                victimPlayer && p.uid === victimPlayer.uid ? { ...p, isAlive: false } : p
            );

            const winCheck = checkWinCondition(updatedPlayers);
            if (winCheck) {
                tx.update(roomRef, {
                    status: 'gameover',
                    players: updatedPlayers,
                    'gameState.seerLogs': seerLogs,
                    'gameState.winner': winCheck.winner,
                    'gameState.winReason': winCheck.reason,
                    'gameState.lastVictim': victimPlayer ? { uid: victimPlayer.uid, name: victimPlayer.name } : null
                });
                return;
            }

            tx.update(roomRef, {
                players: updatedPlayers,
                'gameState.day': (data.gameState.day || 1) + 1,
                'gameState.phase': 'discuss',
                'gameState.seerLogs': seerLogs,
                'gameState.lastVictim': victimPlayer ? { uid: victimPlayer.uid, name: victimPlayer.name } : null,
                'gameState.phaseStartedAt': Date.now()
            });
        }

        function checkWinCondition(players) {
            const alive = players.filter(p => p.isAlive);
            const wolves = alive.filter(p => p.role === 'werewolf').length;
            const humans = alive.length - wolves;

            if (wolves === 0) {
                return { winner: 'villagers', reason: 'すべての人狼を処刑し、村に平和が戻りました！' };
            }
            if (wolves >= humans) {
                return { winner: 'werewolves', reason: '生存している人狼の数が人間と同数以上になり、村は制圧されました！' };
            }
            return null;
        }

        // ================= ゲーム終了画面 & ロビー復帰 =================
        async function recordWerewolfWin() {
            // 勝敗判定とランキング加算はサーバー側で同一トランザクションとして完了します。
            return;
        }

        

        async function renderWerewolfLeaderboards() {
            const anchor = document.getElementById('gameover-desc');
            if (!anchor || !window.KuroGames || !KuroGames.ranking) return;
            let board = document.getElementById('werewolf-ranking-board');
            if (!board) {
                board = document.createElement('section');
                board.id = 'werewolf-ranking-board';
                board.className = 'mt-5 grid grid-cols-1 sm:grid-cols-2 gap-3 text-left';
                anchor.insertAdjacentElement('afterend', board);
            }
            board.innerHTML = '<div class="sm:col-span-2 text-center text-sm font-black text-slate-500">🏅 勝利回数ランキングを読み込み中...</div>';
            try {
                const results = await Promise.all([
                    KuroGames.ranking.get({ mode: 'werewolf_villager_wins', limit: 5 }),
                    KuroGames.ranking.get({ mode: 'werewolf_wolf_wins', limit: 5 })
                ]);
                const renderRows = rows => rows.length ? rows.map((row, i) =>
                    '<div class="flex items-center justify-between gap-2 rounded-xl bg-white/80 px-3 py-2 text-xs"><span class="font-black text-slate-700">' +
                    (i + 1) + '. ' + escapeHtml(row.user && (row.user.username || row.user.display_name) || 'プレイヤー') +
                    '</span><span class="shrink-0 font-black text-indigo-600">' + (Number(row.score) || 0) + '勝</span></div>'
                ).join('') : '<p class="text-xs text-slate-400">まだ記録がありません</p>';
                board.innerHTML =
                    '<div class="rounded-2xl border border-indigo-100 bg-indigo-50/70 p-3 space-y-2"><h3 class="font-black text-indigo-700 text-sm">🛡️ 村人陣営</h3>' + renderRows(results[0]) + '</div>' +
                    '<div class="rounded-2xl border border-rose-100 bg-rose-50/70 p-3 space-y-2"><h3 class="font-black text-rose-700 text-sm">🐺 人狼陣営</h3>' + renderRows(results[1]) + '</div>';
            } catch (error) {
                board.innerHTML = '<div class="sm:col-span-2 text-xs text-slate-400">ランキングを読み込めませんでした。</div>';
                console.warn('人狼ランキング取得エラー:', error);
            }
        }

        function renderGameOverScreen(data, isHost) {
            const gs = data.gameState || {};
            const isVillagerWin = gs.winner === 'villagers';
            void recordWerewolfWin(data, isVillagerWin).finally(() => { void renderWerewolfLeaderboards(); });

            document.getElementById('gameover-icon').textContent = isVillagerWin ? '🏆' : '🐺';
            document.getElementById('gameover-title').textContent = isVillagerWin ? '村人陣営の大勝利！' : '人狼陣営の大勝利！';
            document.getElementById('gameover-title').className = `text-2xl sm:text-4xl font-black pt-1 ${isVillagerWin ? 'text-indigo-600' : 'text-rose-600'}`;
            document.getElementById('gameover-desc').textContent = gs.winReason || '';

            const list = document.getElementById('final-roles-list');
            list.innerHTML = data.players.map((p, idx) => {
                const rInfo = roleDetails[p.role] || roleDetails.villager;
                return `
                    <div class="bg-slate-50 border-2 border-slate-200/80 p-3 rounded-2xl flex items-center justify-between text-xs sm:text-sm">
                        <div class="flex items-center space-x-2">
                            <span class="text-lg">${getPlayerAvatar(idx)}</span>
                            <span class="font-black text-slate-800">${escapeHtml(p.name)}</span>
                        </div>
                        <div class="flex items-center space-x-2">
                            <span class="text-xs px-2.5 py-0.5 rounded-full font-black ${rInfo.campColor}">${rInfo.icon} ${rInfo.name}</span>
                            <span class="text-[11px] px-2 py-0.5 rounded-full font-black ${p.isAlive ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-200 text-slate-600'}">
                                ${p.isAlive ? '生存' : '死亡'}
                            </span>
                        </div>
                    </div>
                `;
            }).join('');

            if (isHost) {
                document.getElementById('gameover-host-actions').classList.remove('hidden');
                document.getElementById('gameover-guest-msg').classList.add('hidden');
            } else {
                document.getElementById('gameover-host-actions').classList.add('hidden');
                document.getElementById('gameover-guest-msg').classList.remove('hidden');
            }
        }

        window.returnToLobby = async function() {
            if (!latestRoomData || latestRoomData.hostUid !== currentUser.uid) return;
            playSound('pop');
            try { await werewolfServerAction("return_to_lobby"); }
            catch (error) { showNotification(error?.message || "ロビーに戻れませんでした。","⚠️"); }
        };

        

        // ================= モーダル・ユーティリティ関数 =================
                window.openWerewolfRankingPage = async function() {
            switchScreen('screen-ranking');
            const villagerEl = document.getElementById('lobby-villager-ranking');
            const wolfEl = document.getElementById('lobby-wolf-ranking');
            const updatedEl = document.getElementById('lobby-ranking-updated');
            villagerEl.innerHTML = '<p class="text-sm text-slate-400 text-center py-5">読み込み中...</p>';
            wolfEl.innerHTML = '<p class="text-sm text-slate-400 text-center py-5">読み込み中...</p>';
            if (!window.KuroGames || !KuroGames.ranking) {
                villagerEl.innerHTML = wolfEl.innerHTML = '<p class="text-sm text-rose-500 text-center py-5">ランキング機能に接続できません。</p>';
                return;
            }
            try {
                const results = await Promise.all([
                    KuroGames.ranking.get({ mode: 'werewolf_villager_wins', limit: 100 }),
                    KuroGames.ranking.get({ mode: 'werewolf_wolf_wins', limit: 100 })
                ]);
                const renderRows = rows => rows && rows.length ? rows.map((row, i) =>
                    '<div class="flex items-center justify-between gap-2 rounded-xl bg-white/80 px-3 py-2 text-sm"><span class="font-black text-slate-700">' +
                    (i + 1) + '. ' + escapeHtml(row.user && (row.user.username || row.user.display_name) || 'プレイヤー') +
                    '</span><span class="font-black text-indigo-600">' + (Number(row.score) || 0) + '勝</span></div>'
                ).join('') : '<p class="text-sm text-slate-400 text-center py-5">まだ記録がありません。</p>';
                villagerEl.innerHTML = renderRows(results[0]);
                wolfEl.innerHTML = renderRows(results[1]);
                if (updatedEl) updatedEl.textContent = '更新: ' + new Date().toLocaleString('ja-JP');
            } catch (e) {
                console.warn('ランキング取得エラー', e);
                villagerEl.innerHTML = wolfEl.innerHTML = '<p class="text-sm text-rose-500 text-center py-5">ランキングを読み込めませんでした。</p>';
            }
        };
        window.closeWerewolfRankingPage = function() {
            switchScreen('screen-home');
        };
        function switchScreen(screenId) {
            ['screen-home', 'screen-lobby', 'screen-ranking', 'screen-room', 'screen-game', 'screen-gameover'].forEach(id => {
                const el = document.getElementById(id);
                if (id === screenId) el.classList.remove('hidden');
                else el.classList.add('hidden');
            });
            const homeRankingButton = document.getElementById('home-ranking-btn');
            if (homeRankingButton) homeRankingButton.classList.toggle('hidden', screenId !== 'screen-home');
        }
        window.openOnlineBattleLobby = function() {
            switchScreen('screen-lobby');
        };

        window.openMyRoleModal = function() {
            if (!latestRoomData || !currentUser) return;
            const me = latestRoomData.players.find(p => p.uid === currentUser.uid);
            if (!me || !me.role) return;

            const info = roleDetails[me.role] || roleDetails.villager;
            document.getElementById('modal-role-icon').textContent = info.icon;
            const campEl = document.getElementById('modal-role-camp');
            campEl.textContent = info.camp;
            campEl.className = `text-xs px-3 py-1 rounded-full font-black ${info.campColor}`;
            document.getElementById('modal-role-name').textContent = info.name;
            document.getElementById('modal-role-desc').textContent = info.desc;

            const extraEl = document.getElementById('modal-role-extra');
            const gs = latestRoomData.gameState || {};
            let extraLines = [];

            if (me.role === 'werewolf') {
                const allies = latestRoomData.players.filter(p => p.role === 'werewolf' && p.uid !== me.uid);
                if (allies.length > 0) {
                    extraLines.push(`🐺 仲間の人狼: ${allies.map(a => escapeHtml(a.name)).join('、')}`);
                }
            } else if (me.role === 'seer') {
                const logs = (gs.seerLogs || []).filter(l => l.seerUid === me.uid);
                if (logs.length > 0) {
                    extraLines.push('🔮 これまでの占い履歴:');
                    logs.forEach(l => {
                        extraLines.push(`・第${l.day}夜: ${escapeHtml(l.targetName)} → ${l.isWerewolf ? '人狼' : '人間'}`);
                    });
                }
            } else if (me.role === 'medium') {
                const logs = gs.mediumLogs || [];
                if (logs.length > 0) {
                    extraLines.push('👻 これまでの霊媒履歴:');
                    logs.forEach(l => {
                        extraLines.push(`・第${l.day}日: ${escapeHtml(l.targetName)} → ${l.isWerewolf ? '人狼' : '人間'}`);
                    });
                }
            }

            if (extraLines.length > 0) {
                extraEl.innerHTML = extraLines.join('<br>');
                extraEl.classList.remove('hidden');
            } else {
                extraEl.classList.add('hidden');
            }

            document.getElementById('my-role-modal').classList.remove('hidden');
        };

        window.closeMyRoleModal = function() {
            document.getElementById('my-role-modal').classList.add('hidden');
        };

        window.openPlayersStatusModal = function() {
            if (!latestRoomData) return;
            const listEl = document.getElementById('players-status-list');
            listEl.innerHTML = latestRoomData.players.map((p, idx) => `
                <div class="bg-slate-50 border-2 border-slate-200/80 p-3 rounded-2xl flex items-center justify-between text-xs sm:text-sm">
                    <div class="flex items-center gap-2">
                        <span class="text-lg">${getPlayerAvatar(idx)}</span>
                        <span class="font-black text-slate-800">${escapeHtml(p.name)} ${p.uid === currentUser.uid ? '(あなた)' : ''}</span>
                    </div>
                    <span class="text-xs px-2.5 py-0.5 rounded-full font-black ${p.isAlive ? 'bg-emerald-100 text-emerald-700' : 'bg-rose-100 text-rose-700'}">
                        ${p.isAlive ? '💖 生存' : '👻 死亡'}
                    </span>
                </div>
            `).join('');
            document.getElementById('players-status-modal').classList.remove('hidden');
        };

        window.closePlayersStatusModal = function() {
            document.getElementById('players-status-modal').classList.add('hidden');
        };

        window.openConfirmModal = function(message, callback) {
            if (!currentRoomId) return;
            document.getElementById('confirm-modal-msg').textContent = message;
            confirmCallback = callback;
            document.getElementById('confirm-modal-ok-btn').onclick = () => {
                playSound('pop');
                if (confirmCallback) confirmCallback();
            };
            document.getElementById('custom-confirm-modal').classList.remove('hidden');
        };

        window.closeConfirmModal = function() {
            document.getElementById('custom-confirm-modal').classList.add('hidden');
            confirmCallback = null;
        };

        window.copyRoomCode = function() {
            if (!currentRoomId) return;
            playSound('pop');
            const tempInput = document.createElement('input');
            tempInput.value = currentRoomId;
            document.body.appendChild(tempInput);
            tempInput.select();
            document.execCommand('copy');
            document.body.removeChild(tempInput);
            showNotification(`ルームコード「${currentRoomId}」をコピーしました！`, "📋");
        };

        let alertTimeout = null;
        function showNotification(msg, icon = "✨") {
            const box = document.getElementById('custom-alert');
            document.getElementById('alert-msg').textContent = msg;
            document.getElementById('alert-icon').textContent = icon;
            box.classList.remove('-translate-y-28', 'opacity-0');
            if (alertTimeout) clearTimeout(alertTimeout);
            alertTimeout = setTimeout(() => {
                box.classList.add('-translate-y-28', 'opacity-0');
            }, 3200);
        }

        function escapeHtml(str) {
            return String(str || '')
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
                .replace(/'/g, '&#039;');
        }

        // アプリ起動
        initAuth();
(function(){function fit(){try{var meta=document.querySelector('meta[name=\"kuro-game-frame\"]'),m=meta&&meta.content.match(/(\d+)x(\d+)/),tw=m?+m[1]:960,th=m?+m[2]:540,b=document.body,d=document.documentElement;if(!b)return;b.style.transform='none';b.style.width='auto';b.style.height='auto';var cw=Math.max(tw,b.scrollWidth,d.scrollWidth),ch=Math.max(th,b.scrollHeight,d.scrollHeight),scale=Math.min(1,tw/Math.max(1,cw),th/Math.max(1,ch));if(scale<.999){b.style.width=cw+'px';b.style.height=ch+'px';b.style.transformOrigin='top left';b.style.transform='scale('+scale+')';d.style.overflow='hidden';b.dataset.kuroAutoFit='1';}else{b.style.transform='';b.style.width='';b.style.height='';d.style.overflow='';delete b.dataset.kuroAutoFit;}}catch(e){console.warn('KURO auto-fit:',e);}}if(document.readyState==='complete')setTimeout(fit,60);else window.addEventListener('load',function(){setTimeout(fit,60)});window.addEventListener('resize',function(){setTimeout(fit,80)});})();