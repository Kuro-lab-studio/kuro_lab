import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const sdkSource = fs.readFileSync(new URL("../game-studio/kurog-online.js", import.meta.url), "utf8");
const start = sdkSource.indexOf("const D1_ROOM_ACTIONS = new Set([");
const end = sdkSource.indexOf("async function invoke(action, params)", start);
assert.ok(start >= 0 && end > start, "SDK D1 room routing helper must exist");

const sandbox = { fetch: async () => { throw new Error("Unexpected default fetch"); } };
vm.createContext(sandbox);
vm.runInContext(
  sdkSource.slice(start, end) + "\nthis.__routing = { D1_ROOM_ACTIONS, tryInvokeD1RoomAction };",
  sandbox
);
const { D1_ROOM_ACTIONS, tryInvokeD1RoomAction } = sandbox.__routing;

const GAME_ID = "11111111-1111-4111-8111-111111111111";
const ACCESS_TOKEN = "header.payload.signature";

function response(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() { return JSON.stringify(data); }
  };
}

test("generic room and shared-world actions are marked for direct D1 routing", () => {
  for (const action of [
    "room_list", "room_create", "room_join", "room_disband", "room_leave",
    "room_heartbeat", "room_send", "room_poll", "room_state_get", "room_state_update",
    "ai_join", "ai_status", "unon_room_set_started",
    "world_list", "world_create", "world_delete", "world_join", "world_blocks_get", "world_blocks_save"
  ]) {
    assert.equal(D1_ROOM_ACTIONS.has(action), true, action);
  }
  assert.equal(D1_ROOM_ACTIONS.has("get_config"), false);
  assert.equal(D1_ROOM_ACTIONS.has("ranking_submit"), false);
  assert.equal(D1_ROOM_ACTIONS.has("daifugo_action"), false);
  assert.equal(D1_ROOM_ACTIONS.has("unon_matchmaking_join"), false);
  assert.equal(D1_ROOM_ACTIONS.has("sevens_matchmaking_join"), false);
  assert.equal(D1_ROOM_ACTIONS.has("unon_room_set_started"), true);
});


test("Daifugo AI join and status actions are permitted through the authenticated parent D1 relay", () => {
  assert.match(sdkSource, /"ai_join", "ai_status"/);
  assert.match(launcherSource, /const d1RoomActions=new Set\(\[[^\]]*"ai_join","ai_status"[^\]]*\]\)/);
  assert.match(sdkSource, /invoke\("ai_join", \{ roomId: roomData\.id, difficulty \}\)/);
  assert.match(launcherSource, /getKuroGameAuthSession\(\)/);
});

test("UNON start lock is routed through the D1 gateway rather than the retired Supabase room tables", async () => {
  const result = await tryInvokeD1RoomAction(
    "unon_room_set_started",
    { roomId: "room-1", started: true },
    "faa155cb-2143-4361-9a96-dc759d334e46",
    ACCESS_TOKEN,
    async (url, options) => {
      assert.equal(url, "/api/kuro-d1/online-room");
      assert.deepEqual(JSON.parse(options.body), {
        action: "unon_room_set_started",
        gameId: "faa155cb-2143-4361-9a96-dc759d334e46",
        roomId: "room-1",
        started: true
      });
      return response({ ok: true, started: true, source: "cloudflare-d1" });
    }
  );
  assert.equal(result.handled, true);
  assert.equal(result.data.started, true);
});

test("D1 room request carries the verified access token and exact action payload", async () => {
  let called = null;
  const result = await tryInvokeD1RoomAction(
    "room_create",
    { maxPlayers: 6 },
    GAME_ID,
    ACCESS_TOKEN,
    async (url, options) => {
      called = { url, options };
      return response({ room: { id: "room-1" }, members: [], source: "cloudflare-d1" });
    }
  );

  assert.equal(result.handled, true);
  assert.equal(result.data.source, "cloudflare-d1");
  assert.equal(called.url, "/api/kuro-d1/online-room");
  assert.equal(called.options.method, "POST");
  assert.equal(called.options.credentials, "same-origin");
  assert.equal(called.options.cache, "no-store");
  assert.equal(called.options.headers.Authorization, "Bearer " + ACCESS_TOKEN);
  assert.equal(called.options.headers["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(called.options.body), {
    action: "room_create",
    gameId: GAME_ID,
    maxPlayers: 6
  });
});

test("Worker useLegacy response falls back to the existing Edge Function path", async () => {
  const result = await tryInvokeD1RoomAction(
    "room_poll",
    { roomId: "legacy-room", afterId: null },
    GAME_ID,
    ACCESS_TOKEN,
    async () => response({ useLegacy: true, source: "supabase-fallback" })
  );
  assert.equal(result.handled, false);
});

test("D1 errors are not silently sent to the legacy backend", async () => {
  await assert.rejects(
    () => tryInvokeD1RoomAction("room_join", { roomCode: "ABC234" }, GAME_ID, ACCESS_TOKEN,
      async () => response({ error: "room_full" }, 409)),
    /room_full/
  );
});

test("D1 network failures are surfaced without duplicate legacy writes", async () => {
  let calls = 0;
  await assert.rejects(
    () => tryInvokeD1RoomAction("room_create", {}, GAME_ID, ACCESS_TOKEN, async () => {
      calls++;
      throw new Error("network unavailable");
    }),
    /Cloudflare D1/
  );
  assert.equal(calls, 1);
});

test("non-room actions keep using their existing API path without a D1 request", async () => {
  let calls = 0;
  const result = await tryInvokeD1RoomAction("ranking_get", {}, GAME_ID, ACCESS_TOKEN, async () => {
    calls++;
    return response({});
  });
  assert.equal(result.handled, false);
  assert.equal(calls, 0);
});

const launcherSource = fs.readFileSync(new URL("../games/play/launcher.js", import.meta.url), "utf8");

test("UNON preserve-matched cancellation is narrowly allowed through the authenticated parent D1 relay", () => {
  assert.match(sdkSource, /action === "unon_matchmaking_cancel" && params && params\.preserveMatched === true/);
  assert.match(launcherSource, /preserveUnonReservation = action === "unon_matchmaking_cancel" && requestBody\.preserveMatched === true/);
  assert.match(launcherSource, /!d1RoomActions\.has\(action\)&&!preserveUnonReservation&&!preserveDaifugoReservation/);
  assert.match(launcherSource, /getKuroGameAuthSession\(\)/);
});

test("Daifugo AI timeout reservation check is narrowly allowed through the authenticated parent D1 relay", () => {
  assert.match(sdkSource, /"daifugo_matchmaking_cancel"/);
  assert.match(launcherSource, /preserveDaifugoReservation = action === "daifugo_matchmaking_cancel"\s*&&\s*requestBody\.preserveMatched === true\s*&&\s*requestGameId === "2eb37847-1b7e-43e4-ad98-901d5b830ac4"/);
  assert.match(launcherSource, /!d1RoomActions\.has\(action\)&&!preserveUnonReservation&&!preserveDaifugoReservation/);
});


test("Durable ticket relay uses the active game ID and a game-neutral diagnostic label", () => {
  assert.match(sdkSource, /gameId: gameId,/);
  assert.match(launcherSource, /if \(msg\.gameId !== kuroGameFrameGameId\)/);
  assert.match(launcherSource, /body: JSON\.stringify\(\{ roomId: roomId, gameId: msg\.gameId \}\)/);
  assert.match(launcherSource, /\[KURO ticket relay\] response/);
  assert.doesNotMatch(launcherSource, /\[UNON ticket relay\]/);
});


test("Durable Objects host-state updates explicitly use host-only authorization", () => {
  const start = sdkSource.indexOf(
    'async updateHostState(state, expectedUpdatedAt) {\\n      const result = await sendRequest("host-state-update", {'
  );
  assert.ok(start >= 0, "Durable Objects host-state update method must exist");
  const end = sdkSource.indexOf("\\n      });", start);
  assert.ok(end > start, "host-state update request must be complete");
  const request = sdkSource.slice(start, end);
  assert.match(request, /hostOnly:\\s*true/);
  assert.doesNotMatch(request, /\\boptions\\b/, "must not reference an out-of-scope options variable");
});
