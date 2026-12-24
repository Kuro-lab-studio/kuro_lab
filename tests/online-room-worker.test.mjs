import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { webcrypto } from "node:crypto";
if (!globalThis.crypto) globalThis.crypto = webcrypto;
import { Room, UNON_RULES, buildFpsMapSolids } from "../online-room-worker.js";
import { KURO_AI_PLAYER_ID } from "../kuro-ai/d1-runner.mjs";

const ROOM_IDLE_TTL_MS = 15 * 60 * 1000;

function createAiSettingsDatabase(difficulty = "normal") {
  const settings = {
    enabled: true,
    maxConcurrentRooms: 30,
    games: [
      { gameId: "faa155cb-2143-4361-9a96-dc759d334e46", name: "UNON", enabled: true, difficulty, maxConcurrentRooms: 15, maxAiPerRoom: 1 },
      { gameId: "4ccccb72-d5db-4098-a7d4-1c28a0755e7b", name: "七ならべ", enabled: true, difficulty: "normal", maxConcurrentRooms: 15, maxAiPerRoom: 1 },
      { gameId: "2eb37847-1b7e-43e4-ad98-901d5b830ac4", name: "大富豪", enabled: true, difficulty: "normal", maxConcurrentRooms: 15, maxAiPerRoom: 1 },
    ],
  };
  return {
    prepare(query) {
      return {
        first: async () => query.includes("kuro_ai_runtime_settings")
          ? { settings_json: JSON.stringify(settings) }
          : null,
        bind() {
          return {
            first: async () => null,
            run: async () => ({ meta: { changes: query.startsWith("INSERT") ? 1 : 0 } }),
          };
        },
      };
    },
  };
}

function createRoom() {
  const values = new Map();
  const pending = [];
  let alarmAt = null;
  let deleteAllCalls = 0;

  const storage = {
    async get(key) { return values.get(key); },
    async put(key, value) { values.set(key, value); },
    async setAlarm(timestamp) { alarmAt = timestamp; },
    async deleteAlarm() { alarmAt = null; },
    async deleteAll() {
      deleteAllCalls += 1;
      values.clear();
      alarmAt = null;
    },
  };

  const state = {
    id: { toString: () => "test-room" },
    storage,
    waitUntil(promise) { pending.push(promise); },
  };

  const room = new Room(state, {});
  return {
    room,
    values,
    pending,
    get alarmAt() { return alarmAt; },
    get deleteAllCalls() { return deleteAllCalls; },
  };
}

test("last socket disconnect schedules a fifteen-minute cleanup alarm", async () => {
  const fixture = createRoom();
  const socket = { send() {} };
  const now = Date.now();

  fixture.room.sockets.set(socket, { id: "user-1" });
  fixture.room.removeSocket(socket, "user-1");
  await fixture.room.lifecycleTail;

  assert.equal(fixture.room.sockets.size, 0);
  assert.ok(Math.abs(fixture.alarmAt - (now + ROOM_IDLE_TTL_MS)) <= 10);
  assert.equal(fixture.deleteAllCalls, 0);
});

test("one remaining player keeps the room storage and does not schedule cleanup", async () => {
  const fixture = createRoom();
  const socketA = { send() {} };
  const socketB = { send() {} };

  fixture.room.sockets.set(socketA, { id: "user-a" });
  fixture.room.sockets.set(socketB, { id: "user-b" });
  fixture.room.removeSocket(socketA, "user-a");
  await fixture.room.lifecycleTail;

  assert.equal(fixture.room.sockets.size, 1);
  assert.equal(fixture.alarmAt, null);
  assert.equal(fixture.deleteAllCalls, 0);
});

test("another device for the same user prevents idle cleanup", async () => {
  const fixture = createRoom();
  const first = { send() {} };
  const second = { send() {} };

  fixture.room.sockets.set(first, { id: "same-user" });
  fixture.room.sockets.set(second, { id: "same-user" });
  fixture.room.removeSocket(first, "same-user");
  await fixture.room.lifecycleTail;

  assert.equal(fixture.room.sockets.size, 1);
  assert.equal(fixture.alarmAt, null);
  assert.equal(fixture.deleteAllCalls, 0);
});

test("idle alarm clears only the room's own storage and resets its cache", async () => {
  const fixture = createRoom();
  fixture.values.set("room-state", { state: { phase: "playing" }, updatedAt: 123 });
  fixture.room.loaded = true;
  fixture.room.data = { state: { phase: "playing" }, updatedAt: 123, idleDeadline: Date.now() - 1 };

  await fixture.room.alarm();

  assert.equal(fixture.deleteAllCalls, 1);
  assert.equal(fixture.values.size, 0);
  assert.equal(fixture.room.loaded, false);
  assert.deepEqual(fixture.room.data, { state: null, updatedAt: null, unonGame: null, unonCrypto: null, unonActionIds: [], unoDeadline: null, idleDeadline: null, disconnectDeadlines: [], fpsGame: null, fpsDeadline: null });
});

test("an alarm never clears storage while any socket is connected", async () => {
  const fixture = createRoom();
  const socket = { send() {} };
  fixture.room.sockets.set(socket, { id: "active-user" });
  fixture.room.loaded = true;
  fixture.room.data = { state: { phase: "playing" }, updatedAt: 456 };

  await fixture.room.alarm();

  assert.equal(fixture.deleteAllCalls, 0);
  assert.equal(fixture.room.sockets.size, 1);
  assert.deepEqual(fixture.room.data, { state: { phase: "playing" }, updatedAt: 456 });
});

test("failed socket sends use the same disconnect cleanup path", async () => {
  const fixture = createRoom();
  const socket = {
    send() { throw new Error("socket closed"); },
  };
  const now = Date.now();
  fixture.room.sockets.set(socket, { id: "user-1" });

  assert.equal(fixture.room.send(socket, { type: "ping" }), false);
  await fixture.room.lifecycleTail;

  assert.equal(fixture.room.sockets.size, 0);
  assert.ok(Math.abs(fixture.alarmAt - (now + ROOM_IDLE_TTL_MS)) <= 25, "cleanup alarm should be scheduled about 15 minutes after the failed send");
});


test("non-host members cannot mutate the authoritative game state", async () => {
  const fixture = createRoom();
  fixture.room.loaded = true;
  const sent = [];
  const socket = { send(payload) { sent.push(JSON.parse(payload)); } };
  const player = { id: "player-2", isHost: false };
  fixture.room.sockets.set(socket, player);

  await fixture.room.onMessage(socket, player, JSON.stringify({
    type: "host-state-update",
    requestId: "blocked-1",
    expectedUpdatedAt: null,
    state: { phase: "finished", winner: "player-2" },
  }));

  assert.equal(fixture.room.data.state, null);
  assert.equal(fixture.values.has("room-state"), false);
  assert.equal(sent[0].type, "state-result");
  assert.equal(sent[0].result.forbidden, true);
});

test("host state updates persist in the room DO before broadcasting to peers", async () => {
  const fixture = createRoom();
  fixture.room.loaded = true;
  const hostMessages = [];
  const peerMessages = [];
  const hostSocket = { send(payload) { hostMessages.push(JSON.parse(payload)); } };
  const peerSocket = { send(payload) { peerMessages.push(JSON.parse(payload)); } };
  const host = { id: "host-user", isHost: true };
  const peer = { id: "peer-user", isHost: false };
  fixture.room.sockets.set(hostSocket, host);
  fixture.room.sockets.set(peerSocket, peer);
  const nextState = { phase: "playing", turn: "peer-user", version: 2 };

  await fixture.room.onMessage(hostSocket, host, JSON.stringify({
    type: "host-state-update",
    requestId: "host-write-1",
    expectedUpdatedAt: null,
    state: nextState,
  }));

  const saved = await fixture.room.state.storage.get("room-state");
  assert.deepEqual(saved.state, nextState);
  assert.equal(typeof saved.updatedAt, "number");
  assert.equal(hostMessages[0].type, "state-result");
  assert.equal(hostMessages[0].result.conflict, false);
  assert.equal(peerMessages[0].type, "state");
  assert.deepEqual(peerMessages[0].state, nextState);
});

test("Durable Object rejects stale state updates instead of overwriting newer turns", async () => {
  const fixture = createRoom();
  fixture.room.loaded = true;
  fixture.room.data = { state: { version: 4 }, updatedAt: 400 };
  const sent = [];
  const socket = { send(payload) { sent.push(JSON.parse(payload)); } };
  const host = { id: "host-user", isHost: true };
  fixture.room.sockets.set(socket, host);

  await fixture.room.onMessage(socket, host, JSON.stringify({
    type: "host-state-update",
    requestId: "stale-write",
    expectedUpdatedAt: 300,
    state: { version: 5 },
  }));

  assert.deepEqual(fixture.room.data.state, { version: 4 });
  assert.equal(sent[0].result.conflict, true);
});


test("host can migrate an older room snapshot into an empty Durable Object", async () => {
  const fixture = createRoom();
  fixture.room.loaded = true;
  const sent = [];
  const socket = { send(payload) { sent.push(JSON.parse(payload)); } };
  const host = { id: "host-user", isHost: true };
  fixture.room.sockets.set(socket, host);
  const oldSnapshot = { phase: "playing", version: 8 };

  await fixture.room.onMessage(socket, host, JSON.stringify({
    type: "host-state-update",
    requestId: "legacy-seed",
    expectedUpdatedAt: "2026-11-22T04:00:00.000Z",
    state: oldSnapshot,
  }));

  const saved = await fixture.room.state.storage.get("room-state");
  assert.deepEqual(saved.state, oldSnapshot);
  assert.equal(sent[0].result.conflict, false);
});


function envelope(value) {
  return {
    epk: { kty: "EC", crv: "P-256", x: "x", y: "y" },
    iv: "a".repeat(16),
    ct: value,
  };
}

function gamePatch(version, privateUpdates, matchId = "match-1") {
  return {
    phase: "playing",
    matchId,
    version,
    public: {
      version,
      phase: "playing",
      ruleMode: "official",
      players: [
        { userId: "host-user", name: "Host", handCount: 6 },
        { userId: "peer-a", name: "A", handCount: 7 },
        { userId: "peer-b", name: "B", handCount: 7 },
      ],
      top: { id: "c0", color: "red", value: "3" },
    },
    privateUpdates,
    events: [],
  };
}

test("non-host members cannot submit compact UNON game patches", async () => {
  const fixture = createRoom();
  fixture.room.loaded = true;
  const sent = [];
  const socket = { send(payload) { sent.push(JSON.parse(payload)); } };
  const guest = { id: "peer-a", isHost: false };
  fixture.room.sockets.set(socket, guest);

  await fixture.room.onMessage(socket, guest, JSON.stringify({
    type: "host-game-patch",
    requestId: "guest-patch",
    patch: gamePatch(0, { "peer-a": envelope("private-a") }),
  }));

  assert.equal(fixture.room.data.state, null);
  assert.equal(fixture.values.has("room-state"), false);
  assert.equal(sent[0].type, "game-patch-result");
  assert.equal(sent[0].result.forbidden, true);
});

test("host compact patch persists full reconnect state and sends recipient-only private data", async () => {
  const fixture = createRoom();
  fixture.room.loaded = true;
  fixture.room.data = {
    state: {
      phase: "lobby",
      players: [
        { id: "host-user", name: "Host" },
        { id: "peer-a", name: "A" },
        { id: "peer-b", name: "B" },
      ],
      game: null,
    },
    updatedAt: 100,
  };
  const hostMessages = [], aMessages = [], bMessages = [];
  const hostSocket = { send(payload) { hostMessages.push(JSON.parse(payload)); } };
  const aSocket = { send(payload) { aMessages.push(JSON.parse(payload)); } };
  const bSocket = { send(payload) { bMessages.push(JSON.parse(payload)); } };
  const host = { id: "host-user", isHost: true };
  fixture.room.sockets.set(hostSocket, host);
  fixture.room.sockets.set(aSocket, { id: "peer-a", isHost: false });
  fixture.room.sockets.set(bSocket, { id: "peer-b", isHost: false });

  await fixture.room.onMessage(hostSocket, host, JSON.stringify({
    type: "host-game-patch",
    requestId: "patch-0",
    patch: gamePatch(0, {
      "host-user": envelope("private-host"),
      "peer-a": envelope("private-a"),
      "peer-b": envelope("private-b"),
    }),
  }));

  const saved = await fixture.room.state.storage.get("room-state");
  assert.equal(saved.state.phase, "playing");
  assert.equal(saved.state.game.version, 0);
  assert.equal(saved.state.game.priv["peer-a"].ct, "private-a");
  assert.equal(saved.state.game.priv["peer-b"].ct, "private-b");
  assert.equal(hostMessages[0].type, "game-patch-result");
  assert.equal(hostMessages[0].result.ok, true);

  const updateA = aMessages.find(item => item.type === "message" && item.message.type === "unon-patch");
  const updateB = bMessages.find(item => item.type === "message" && item.message.type === "unon-patch");
  assert.equal(updateA.message.data.privateEnvelope.ct, "private-a");
  assert.equal(updateB.message.data.privateEnvelope.ct, "private-b");
  assert.equal(JSON.stringify(updateA).includes("private-b"), false);
  assert.equal(JSON.stringify(updateB).includes("private-a"), false);
});

test("compact UNON patch merges unchanged private envelopes and rejects stale versions", async () => {
  const fixture = createRoom();
  fixture.room.loaded = true;
  fixture.room.data = {
    state: {
      phase: "playing",
      matchId: "match-1",
      players: [{ id: "host-user" }, { id: "peer-a" }, { id: "peer-b" }],
      game: {
        version: 1,
        public: { version: 1, players: [] },
        priv: {
          "host-user": envelope("old-host"),
          "peer-a": envelope("old-a"),
          "peer-b": envelope("keep-b"),
        },
      },
    },
    updatedAt: 200,
  };
  const hostMessages = [], peerMessages = [];
  const hostSocket = { send(payload) { hostMessages.push(JSON.parse(payload)); } };
  const peerSocket = { send(payload) { peerMessages.push(JSON.parse(payload)); } };
  const host = { id: "host-user", isHost: true };
  fixture.room.sockets.set(hostSocket, host);
  fixture.room.sockets.set(peerSocket, { id: "peer-b", isHost: false });

  const patch = gamePatch(2, { "peer-a": envelope("new-a") });
  await fixture.room.onMessage(hostSocket, host, JSON.stringify({
    type: "host-game-patch", requestId: "patch-2", patch,
  }));
  let saved = await fixture.room.state.storage.get("room-state");
  assert.equal(saved.state.game.priv["peer-a"].ct, "new-a");
  assert.equal(saved.state.game.priv["peer-b"].ct, "keep-b");
  const update = peerMessages.find(item => item.type === "message");
  assert.equal(update.message.data.privateEnvelope, null);
  assert.equal(JSON.stringify(update).includes("new-a"), false);

  await fixture.room.onMessage(hostSocket, host, JSON.stringify({
    type: "host-game-patch", requestId: "stale-patch", patch,
  }));
  assert.equal(hostMessages.at(-1).type, "game-patch-result");
  assert.equal(hostMessages.at(-1).result.conflict, true);
  saved = await fixture.room.state.storage.get("room-state");
  assert.equal(saved.state.game.version, 2);
});


async function makePlayerKeys() {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveKey"]);
  return {
    pub: await crypto.subtle.exportKey("jwk", pair.publicKey),
    privateKey: pair.privateKey,
  };
}

async function openServerEnvelope(envelope, privateKey) {
  const remote = await crypto.subtle.importKey("jwk", envelope.epk, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const key = await crypto.subtle.deriveKey({ name: "ECDH", public: remote }, privateKey,
    { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
  const iv = Uint8Array.from(atob(envelope.iv), c => c.charCodeAt(0));
  const ciphertext = Uint8Array.from(atob(envelope.ct), c => c.charCodeAt(0));
  const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
  return JSON.parse(new TextDecoder().decode(plaintext));
}

test("UNON server starts the match and encrypts each hand only for its owner", async () => {
  const fixture = createRoom();
  fixture.room.loaded = true;
  const hostKeys = await makePlayerKeys();
  const guestKeys = await makePlayerKeys();
  fixture.room.data.state = {
    phase: "lobby",
    players: [
      { id: "host-user", name: "Host", pub: hostKeys.pub, ready: true, start: true },
      { id: "guest-user", name: "Guest", pub: guestKeys.pub, ready: true, start: true },
    ],
  };
  const hostMessages = [], guestMessages = [];
  const hostSocket = { send(payload) { hostMessages.push(JSON.parse(payload)); } };
  const guestSocket = { send(payload) { guestMessages.push(JSON.parse(payload)); } };
  const host = { id: "host-user", isHost: true };
  const guest = { id: "guest-user", isHost: false };
  fixture.room.sockets.set(hostSocket, host);
  fixture.room.sockets.set(guestSocket, guest);

  await fixture.room.onMessage(hostSocket, host, JSON.stringify({
    type: "unon-start", requestId: "start-1", ruleMode: "official",
  }));

  const started = hostMessages.find(item => item.type === "unon-result").result;
  assert.equal(started.ok, true);
  assert.equal(started.patch.public.phase, "playing");
  assert.equal(fixture.room.data.unonGame.players.length, 2);
  assert.equal(fixture.room.data.unonGame.players[0].hand.length, 7);
  assert.equal(fixture.room.data.state.game, null);
  assert.equal(started.patch.publicDelta, undefined);
  assert.equal((await openServerEnvelope(started.patch.privateEnvelope, hostKeys.privateKey)).hand.length, 7);

  const guestPatch = guestMessages.find(item => item.type === "message" && item.message.type === "unon-patch").message.data;
  assert.equal(guestPatch.public.version, 0);
  assert.equal(guestPatch.privateEnvelope !== null, true);
  assert.equal((await openServerEnvelope(guestPatch.privateEnvelope, guestKeys.privateKey)).hand.length, 7);
  assert.equal(guestPatch.privateUpdates, undefined);
});

test("UNON actions go directly to the server, reject wrong turns and send only changed public/private data", async () => {
  const fixture = createRoom();
  fixture.room.loaded = true;
  const hostKeys = await makePlayerKeys();
  const guestKeys = await makePlayerKeys();
  fixture.room.data.state = {
    phase: "playing",
    players: [
      { id: "host-user", name: "Host", pub: hostKeys.pub, ready: true },
      { id: "guest-user", name: "Guest", pub: guestKeys.pub, ready: true },
    ],
  };
  fixture.room.data.unonGame = UNON_RULES.createGame({ players: [
    { userId: "host-user", name: "Host" }, { userId: "guest-user", name: "Guest" },
  ], ruleMode: "official" });
  fixture.room.data.unonGame.matchId = "match-server";
  const hostMessages = [], guestMessages = [];
  const hostSocket = { send(payload) { hostMessages.push(JSON.parse(payload)); } };
  const guestSocket = { send(payload) { guestMessages.push(JSON.parse(payload)); } };
  const host = { id: "host-user", isHost: true };
  const guest = { id: "guest-user", isHost: false };
  fixture.room.sockets.set(hostSocket, host);
  fixture.room.sockets.set(guestSocket, guest);

  await fixture.room.onMessage(guestSocket, guest, JSON.stringify({
    type: "unon-action", requestId: "wrong-turn", actionId: "guest-action-1", action: { type: "draw" },
  }));
  const denied = guestMessages.find(item => item.type === "unon-result").result;
  assert.equal(denied.ok, false);
  assert.equal(denied.code, "NOT_YOUR_TURN");
  assert.equal(fixture.room.data.unonGame.version, 0);

  await fixture.room.onMessage(hostSocket, host, JSON.stringify({
    type: "unon-action", requestId: "draw-1", actionId: "host-action-1", action: { type: "draw" },
  }));
  const accepted = hostMessages.filter(item => item.type === "unon-result").at(-1).result;
  assert.equal(accepted.ok, true);
  assert.equal(accepted.patch.public, undefined);
  assert.ok(accepted.patch.publicDelta);
  assert.ok(accepted.patch.privateEnvelope);
  assert.equal(fixture.room.data.unonGame.version, 1);
  assert.equal(fixture.room.data.state.phase, "playing");
  assert.equal(fixture.room.data.state.matchId, "match-server");
  assert.equal(fixture.room.data.state.game, null);
  const hostHand = await openServerEnvelope(accepted.patch.privateEnvelope, hostKeys.privateKey);
  assert.equal(hostHand.hand.length, 8);

  const peerPatch = guestMessages.filter(item => item.type === "message" && item.message.type === "unon-patch").at(-1).message.data;
  assert.equal(peerPatch.public, undefined);
  assert.ok(peerPatch.publicDelta);
  assert.equal(peerPatch.privateEnvelope, null);
  assert.equal(peerPatch.privateUpdates, undefined);
  assert.equal(fixture.room.data.unonGame.players[1].hand.length, 7);
});

test("UNON three-player online actions rotate through every Durable Object socket", async () => {
  const fixture = createRoom();
  fixture.room.loaded = true;
  const ids = ["p1", "p2", "p3"];
  const names = ["Player 1", "Player 2", "Player 3"];
  const keys = await Promise.all(ids.map(() => makePlayerKeys()));
  const sent = ids.map(() => []);
  const sockets = ids.map((id, index) => {
    const socket = { send(payload) { sent[index].push(JSON.parse(payload)); } };
    fixture.room.sockets.set(socket, { id, isHost: index === 0 });
    return socket;
  });

  fixture.room.data.state = {
    phase: "playing",
    matchId: "three-player-online-match",
    game: null,
    players: ids.map((id, index) => ({
      id,
      name: names[index],
      pub: keys[index].pub,
      ready: true,
      start: true,
    })),
  };
  fixture.room.data.unonGame = localUnonState({
    ruleMode: "official",
    players: [
      { userId: "p1", name: names[0], hand: [
        unonCard("p1-red-3", "red", "3"),
        unonCard("p1-red-7", "red", "7"),
        unonCard("p1-blue-2", "blue", "2"),
      ] },
      { userId: "p2", name: names[1], hand: [
        unonCard("p2-red-4", "red", "4"),
        unonCard("p2-green-2", "green", "2"),
        unonCard("p2-blue-8", "blue", "8"),
      ] },
      { userId: "p3", name: names[2], hand: [
        unonCard("p3-red-6", "red", "6"),
        unonCard("p3-yellow-2", "yellow", "2"),
        unonCard("p3-green-8", "green", "8"),
      ] },
    ],
    top: unonCard("top", "red", "5"),
  });
  fixture.room.data.unonGame.matchId = "three-player-online-match";

  const turns = [
    { player: 0, cardId: "p1-red-3", next: "p2" },
    { player: 1, cardId: "p2-red-4", next: "p3" },
    { player: 2, cardId: "p3-red-6", next: "p1" },
    { player: 0, cardId: "p1-red-7", next: "p2" },
  ];

  for (let index = 0; index < turns.length; index++) {
    const turn = turns[index];
    const socket = sockets[turn.player];
    const player = fixture.room.sockets.get(socket);
    await fixture.room.onMessage(socket, player, JSON.stringify({
      type: "unon-action",
      requestId: "three-player-action-" + index,
      actionId: "three-player-action-" + index,
      action: { type: "play", cardIds: [turn.cardId] },
    }));

    const response = sent[turn.player].filter(item => item.type === "unon-result").at(-1);
    assert.ok(response, "player " + (turn.player + 1) + " receives an action result");
    assert.equal(response.result.ok, true);
    assert.equal(response.result.patch.publicDelta.turn, turn.next);
    assert.equal(fixture.room.data.unonGame.players[fixture.room.data.unonGame.turn].userId, turn.next);
  }

  assert.equal(fixture.room.data.unonGame.version, 4);
  assert.equal(UNON_RULES.split(fixture.room.data.unonGame).public.turn, "p2");
});

test("UNON action IDs are idempotent when a client retries after a delayed acknowledgement", async () => {
  const fixture = createRoom();
  fixture.room.loaded = true;
  const hostKeys = await makePlayerKeys();
  const guestKeys = await makePlayerKeys();
  fixture.room.data.state = {
    phase: "playing",
    players: [
      { id: "host-user", name: "Host", pub: hostKeys.pub, ready: true },
      { id: "guest-user", name: "Guest", pub: guestKeys.pub, ready: true },
    ],
  };
  fixture.room.data.unonGame = UNON_RULES.createGame({ players: [
    { userId: "host-user", name: "Host" }, { userId: "guest-user", name: "Guest" },
  ], ruleMode: "official" });
  fixture.room.data.unonGame.matchId = "match-idempotent";
  const sent = [];
  const socket = { send(payload) { sent.push(JSON.parse(payload)); } };
  const host = { id: "host-user", isHost: true };
  fixture.room.sockets.set(socket, host);
  const message = JSON.stringify({
    type: "unon-action", requestId: "draw-first", actionId: "same-action-id", action: { type: "draw" },
  });
  await fixture.room.onMessage(socket, host, message);
  const version = fixture.room.data.unonGame.version;
  await fixture.room.onMessage(socket, host, JSON.stringify({
    type: "unon-action", requestId: "draw-retry", actionId: "same-action-id", action: { type: "draw" },
  }));
  assert.equal(fixture.room.data.unonGame.version, version);
  const retry = sent.filter(item => item.type === "unon-result").at(-1).result;
  assert.equal(retry.ok, true);
  assert.equal(retry.duplicate, true);
  assert.equal(retry.patch.public.version, version);
});


test("generic room snapshots never expose the server-only UNON deck, hands or ECDH private key", async () => {
  const fixture = createRoom();
  fixture.room.loaded = true;
  fixture.room.data = {
    state: { phase: "playing", matchId: "private-match", game: null },
    updatedAt: 900,
    unonGame: { deck: [{ id: "hidden-card" }], players: [{ userId: "secret", hand: [{ id: "private-card" }] }] },
    unonCrypto: { privateKey: { d: "server-private-key" }, publicKey: { kty: "EC" } },
    unonActionIds: ["user:action"],
    unoDeadline: null,
    idleDeadline: null,
  };
  const sent = [];
  const socket = { send(payload) { sent.push(JSON.parse(payload)); } };
  const player = { id: "host-user", isHost: true };
  fixture.room.sockets.set(socket, player);

  await fixture.room.onMessage(socket, player, JSON.stringify({ type: "get-state", requestId: "safe-state" }));
  const result = sent[0].result;
  assert.deepEqual(result.state, fixture.room.data.state);
  assert.equal(result.unonGame, undefined);
  assert.equal(result.unonCrypto, undefined);
  assert.equal(result.unonActionIds, undefined);
  assert.equal(JSON.stringify(sent[0]).includes("server-private-key"), false);
  assert.equal(JSON.stringify(sent[0]).includes("private-card"), false);
});


function localUnonState({ players, deck = [], top = { id: "top", color: "red", value: "5" }, turn = 0, pendingDraw = 0, drawn = null, ruleMode = "local" }) {
  return {
    ver: 1,
    version: 0,
    phase: "playing",
    scoreMultiplier: 2,
    ruleMode,
    players,
    deck,
    pile: [top],
    turn,
    direction: 1,
    activeColor: top.color,
    pendingDraw,
    drawn,
    unoPending: null,
    matchId: "local-test-match",
  };
}

const unonCard = (id, color, value) => ({ id, color, value });

test("UNON local mode plays all selected same-value cards in one action", () => {
  const cards = [
    unonCard("red-7-a", "red", "7"),
    unonCard("blue-7-a", "blue", "7"),
    unonCard("green-7-a", "green", "7"),
    unonCard("yellow-7-a", "yellow", "7"),
    unonCard("red-7-b", "red", "7"),
  ];
  const state = localUnonState({
    players: [
      { userId: "p1", name: "P1", hand: [...cards, unonCard("spare", "blue", "1")] },
      { userId: "p2", name: "P2", hand: [unonCard("other", "green", "2")] },
    ],
    top: unonCard("top", "red", "7"),
  });

  const result = UNON_RULES.applyAction(state, "p1", {
    type: "play",
    cardIds: cards.map(card => card.id),
  });

  assert.equal(result.ok, true);
  assert.equal(result.state.players[0].hand.length, 1);
  assert.deepEqual(result.state.pile.slice(-5).map(card => card.id), cards.map(card => card.id));
  assert.equal(result.state.turn, 1);
  assert.equal(result.state.unoPending, "p1");
});

test("UNON local mode stacks mixed plus-two and plus-four cards and accumulates the penalty", () => {
  const cards = [
    unonCard("d2-red", "red", "D2"),
    unonCard("d2-blue", "blue", "D2"),
    unonCard("w4-a", "wild", "W4"),
    unonCard("w4-b", "wild", "W4"),
    unonCard("d2-green", "green", "D2"),
  ];
  const state = localUnonState({
    turn: 1,
    pendingDraw: 2,
    players: [
      { userId: "p1", name: "P1", hand: [unonCard("p1-card", "red", "3")] },
      { userId: "p2", name: "P2", hand: [...cards, unonCard("spare-a", "blue", "4"), unonCard("spare-b", "green", "8")] },
    ],
    top: unonCard("top", "red", "5"),
  });

  const result = UNON_RULES.applyAction(state, "p2", {
    type: "play",
    cardIds: cards.map(card => card.id),
    color: "yellow",
  });

  assert.equal(result.ok, true);
  assert.equal(result.state.pendingDraw, 16);
  assert.equal(result.state.turn, 0);
  assert.equal(result.state.players[1].hand.length, 2);
  assert.equal(result.state.activeColor, "green");
});

test("UNON local mode lets the player who takes a stacked penalty continue their turn", () => {
  const drawnCards = Array.from({ length: 6 }, (_, i) => unonCard("draw-" + i, "blue", String(i + 1)));
  const state = localUnonState({
    turn: 1,
    pendingDraw: 6,
    players: [
      { userId: "p1", name: "P1", hand: [unonCard("p1-card", "red", "1")] },
      { userId: "p2", name: "P2", hand: [unonCard("p2-card", "green", "2")] },
    ],
    deck: drawnCards,
  });

  const result = UNON_RULES.applyAction(state, "p2", { type: "draw" });

  assert.equal(result.ok, true);
  assert.equal(result.state.pendingDraw, 0);
  assert.equal(result.state.players[1].hand.length, 7);
  assert.equal(result.state.turn, 1);
});

test("UNON official mode still rejects multi-card plays", () => {
  const cards = [
    unonCard("official-red-7", "red", "7"),
    unonCard("official-blue-7", "blue", "7"),
  ];
  const state = localUnonState({
    ruleMode: "official",
    players: [
      { userId: "p1", name: "P1", hand: cards },
      { userId: "p2", name: "P2", hand: [unonCard("other", "red", "1")] },
    ],
    top: unonCard("top", "red", "7"),
  });

  const result = UNON_RULES.applyAction(state, "p1", {
    type: "play",
    cardIds: cards.map(card => card.id),
  });

  assert.equal(result.ok, false);
  assert.equal(result.code, "ONE_CARD_ONLY");
});

test("UNON online action endpoint accepts a five-card local-rule play", async () => {
  const fixture = createRoom();
  fixture.room.loaded = true;
  const hostKeys = await makePlayerKeys();
  const guestKeys = await makePlayerKeys();
  const cards = Array.from({ length: 5 }, (_, i) => unonCard("local-d2-" + i, ["red", "blue", "green", "yellow", "red"][i], "D2"));
  fixture.room.data.state = {
    phase: "playing",
    players: [
      { id: "host-user", name: "Host", pub: hostKeys.pub, ready: true },
      { id: "guest-user", name: "Guest", pub: guestKeys.pub, ready: true },
    ],
  };
  fixture.room.data.unonGame = localUnonState({
    players: [
      { userId: "host-user", name: "Host", hand: [...cards, unonCard("host-spare-a", "red", "3"), unonCard("host-spare-b", "blue", "4")] },
      { userId: "guest-user", name: "Guest", hand: [unonCard("guest-card", "green", "6")] },
    ],
    top: unonCard("top", "red", "D2"),
  });
  const sent = [];
  const socket = { send(payload) { sent.push(JSON.parse(payload)); } };
  const host = { id: "host-user", isHost: true };
  fixture.room.sockets.set(socket, host);

  await fixture.room.onMessage(socket, host, JSON.stringify({
    type: "unon-action",
    requestId: "five-card-local-play",
    actionId: "five-card-local-play",
    action: { type: "play", cardIds: cards.map(card => card.id) },
  }));

  const result = sent.filter(item => item.type === "unon-result").at(-1).result;
  assert.equal(result.ok, true);
  assert.equal(fixture.room.data.unonGame.pendingDraw, 10);
  assert.equal(fixture.room.data.unonGame.players[0].hand.length, 2);
});


test("UNON three-player lobby waits for the host start lock after every vote", async () => {
  const fixture = createRoom();
  fixture.room.loaded = true;
  const players = [];
  const sockets = [];
  const messages = [];
  for (const [index, id] of ["host-3p", "guest-3p-a", "guest-3p-b"].entries()) {
    const keys = await makePlayerKeys();
    players.push({
      id,
      name: "Player " + (index + 1),
      pub: keys.pub,
      ready: false,
      start: false,
    });
    const sent = [];
    const socket = { send(payload) { sent.push(JSON.parse(payload)); } };
    sockets.push(socket);
    messages.push(sent);
    fixture.room.sockets.set(socket, { id, isHost: index === 0 });
  }
  fixture.room.data.state = {
    phase: "lobby",
    ruleMode: "official",
    players,
  };

  for (let i = 0; i < players.length; i++) {
    await fixture.room.onMessage(sockets[i], fixture.room.sockets.get(sockets[i]), JSON.stringify({
      type: "message",
      messageType: "unon-vote",
      data: { vote: "ready" },
    }));
    await fixture.room.onMessage(sockets[i], fixture.room.sockets.get(sockets[i]), JSON.stringify({
      type: "message",
      messageType: "unon-vote",
      data: { vote: "start" },
    }));
  }

  assert.equal(fixture.room.data.state.phase, "lobby");
  assert.equal(fixture.room.data.state.players.length, 3);
  assert.ok(fixture.room.data.state.players.every(player => player.ready && player.start));
  assert.equal(fixture.room.data.unonGame, null);

  await fixture.room.onMessage(sockets[0], fixture.room.sockets.get(sockets[0]), JSON.stringify({
    type: "unon-start",
    requestId: "start-three-player",
    ruleMode: "official",
  }));

  const result = messages[0].filter(item => item.type === "unon-result").at(-1).result;
  assert.equal(result.ok, true);
  assert.equal(fixture.room.data.state.phase, "playing");
  assert.equal(fixture.room.data.unonGame.players.length, 3);
  assert.deepEqual(fixture.room.data.unonGame.players.map(player => player.hand.length), [7, 7, 7]);
});


test("UNON three-player turns advance to all three seats and return to the starter", () => {
  const state = localUnonState({
    ruleMode: "official",
    players: [
      { userId: "p1", name: "P1", hand: [
        unonCard("p1-red-3", "red", "3"),
        unonCard("p1-red-7", "red", "7"),
        unonCard("p1-blue-2", "blue", "2"),
      ] },
      { userId: "p2", name: "P2", hand: [
        unonCard("p2-red-4", "red", "4"),
        unonCard("p2-green-2", "green", "2"),
        unonCard("p2-blue-8", "blue", "8"),
      ] },
      { userId: "p3", name: "P3", hand: [
        unonCard("p3-red-6", "red", "6"),
        unonCard("p3-yellow-2", "yellow", "2"),
        unonCard("p3-green-8", "green", "8"),
      ] },
    ],
    top: unonCard("top", "red", "5"),
  });

  const p1 = UNON_RULES.applyAction(state, "p1", { type: "play", cardIds: ["p1-red-3"] });
  assert.equal(p1.ok, true);
  assert.equal(p1.state.turn, 1);

  const p2 = UNON_RULES.applyAction(p1.state, "p2", { type: "play", cardIds: ["p2-red-4"] });
  assert.equal(p2.ok, true);
  assert.equal(p2.state.turn, 2);

  const p3 = UNON_RULES.applyAction(p2.state, "p3", { type: "play", cardIds: ["p3-red-6"] });
  assert.equal(p3.ok, true);
  assert.equal(p3.state.turn, 0);
  assert.equal(p3.state.unoPending, null);

  const p1Again = UNON_RULES.applyAction(p3.state, "p1", { type: "play", cardIds: ["p1-red-7"] });
  assert.equal(p1Again.ok, true);
  assert.equal(p1Again.state.turn, 1);
  assert.equal(p1Again.state.unoPending, "p1");
});

test("UNON reverse sends a three-player game to the previous seat", () => {
  const state = localUnonState({
    ruleMode: "official",
    players: [
      { userId: "p1", name: "P1", hand: [
        unonCard("p1-rev", "red", "REV"),
        unonCard("p1-extra-a", "blue", "2"),
        unonCard("p1-extra-b", "green", "4"),
      ] },
      { userId: "p2", name: "P2", hand: [
        unonCard("p2-a", "red", "3"),
        unonCard("p2-b", "blue", "4"),
        unonCard("p2-extra", "green", "8"),
      ] },
      { userId: "p3", name: "P3", hand: [
        unonCard("p3-a", "red", "6"),
        unonCard("p3-b", "yellow", "4"),
        unonCard("p3-extra", "green", "9"),
      ] },
    ],
    top: unonCard("top", "red", "5"),
  });

  const result = UNON_RULES.applyAction(state, "p1", { type: "play", cardIds: ["p1-rev"] });
  assert.equal(result.ok, true);
  assert.equal(result.state.direction, -1);
  assert.equal(result.state.turn, 2);

  const p3 = UNON_RULES.applyAction(result.state, "p3", {
    type: "play",
    cardIds: ["p3-a"],
  });
  assert.equal(p3.ok, true);
  assert.equal(p3.state.turn, 1);

  const p2 = UNON_RULES.applyAction(p3.state, "p2", {
    type: "play",
    cardIds: ["p2-a"],
  });
  assert.equal(p2.ok, true);
  assert.equal(p2.state.turn, 0);
});


test("UNON three-player skip advances over exactly one seat", () => {
  const state = localUnonState({
    ruleMode: "official",
    players: [
      { userId: "p1", name: "P1", hand: [
        unonCard("p1-skip", "red", "SKIP"),
        unonCard("p1-extra-a", "blue", "2"),
        unonCard("p1-extra-b", "green", "4"),
      ] },
      { userId: "p2", name: "P2", hand: [unonCard("p2-card", "red", "3"), unonCard("p2-extra", "blue", "4")] },
      { userId: "p3", name: "P3", hand: [unonCard("p3-card", "red", "6"), unonCard("p3-extra", "yellow", "4")] },
    ],
    top: unonCard("top", "red", "5"),
  });

  const skipped = UNON_RULES.applyAction(state, "p1", {
    type: "play",
    cardIds: ["p1-skip"],
  });
  assert.equal(skipped.ok, true);
  assert.equal(skipped.state.turn, 2);
  assert.equal(skipped.state.players[skipped.state.turn].userId, "p3");

  const p3 = UNON_RULES.applyAction(skipped.state, "p3", {
    type: "play",
    cardIds: ["p3-card"],
  });
  assert.equal(p3.ok, true);
  assert.equal(p3.state.turn, 0);
});


test("UNON UNO declaration window blocks opponents until the declaration is resolved", () => {
  const state = localUnonState({
    ruleMode: "official",
    players: [
      { userId: "p1", name: "P1", hand: [
        unonCard("p1-last-two", "red", "3"),
        unonCard("p1-spare", "blue", "2"),
      ] },
      { userId: "p2", name: "P2", hand: [
        unonCard("p2-red-4", "red", "4"),
        unonCard("p2-spare", "green", "2"),
      ] },
      { userId: "p3", name: "P3", hand: [
        unonCard("p3-red-6", "red", "6"),
        unonCard("p3-spare", "yellow", "2"),
      ] },
    ],
    top: unonCard("top", "red", "5"),
  });

  const p1 = UNON_RULES.applyAction(state, "p1", {
    type: "play",
    cardIds: ["p1-last-two"],
  });
  assert.equal(p1.ok, true);
  assert.equal(p1.state.turn, 1);
  assert.equal(p1.state.unoPending, "p1");

  const blocked = UNON_RULES.applyAction(p1.state, "p2", { type: "play", cardIds: ["p2-red-4"] });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, "UNO_WINDOW");

  const declared = UNON_RULES.applyAction(p1.state, "p1", { type: "uno" });
  assert.equal(declared.ok, true);
  assert.equal(declared.state.unoPending, null);
  assert.equal(declared.state.turn, 1);

  const p2 = UNON_RULES.applyAction(declared.state, "p2", {
    type: "play",
    cardIds: ["p2-red-4"],
  });
  assert.equal(p2.ok, true);
  assert.equal(p2.state.turn, 2);
});


test("UNON leaving current player preserves the next seat in forward and reverse three-player games", () => {
  const players = [
    { userId: "p1", name: "P1", hand: [unonCard("leave-p1", "red", "3")] },
    { userId: "p2", name: "P2", hand: [unonCard("leave-p2", "blue", "4")] },
    { userId: "p3", name: "P3", hand: [unonCard("leave-p3", "green", "5")] },
  ];

  const forward = localUnonState({ players, turn: 1 });
  const forwardLeave = UNON_RULES.onLeave(forward, "p2");
  assert.equal(forwardLeave.ok, true);
  assert.equal(forwardLeave.state.players[forwardLeave.state.turn].userId, "p3");

  const reverse = localUnonState({ players, turn: 1 });
  reverse.direction = -1;
  const reverseLeave = UNON_RULES.onLeave(reverse, "p2");
  assert.equal(reverseLeave.ok, true);
  assert.equal(reverseLeave.state.players[reverseLeave.state.turn].userId, "p1");
});


test("UNON Durable Objects reject a fifth distinct socket even though shared rooms support more players", async () => {
  const fixture = createRoom();
  const { room } = fixture;
  for (let i = 1; i <= 4; i++) {
    room.sockets.set({ send() {} }, { id: "player-" + i, isHost: i === 1 });
  }

  const response = await room.fetch(new Request("https://example.test/room/test-room", {
    headers: {
      Upgrade: "websocket",
      "x-kuro-user-id": "player-5",
      "x-kuro-game-id": "faa155cb-2143-4361-9a96-dc759d334e46",
      "x-kuro-room-id": "test-room",
    },
  }));

  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, "room_full");
});

test("room host role refresh is verified against Supabase before granting host privileges", async () => {
  const fixture = createRoom();
  fixture.room.loaded = true;
  fixture.room.env = {
    SUPABASE_URL: "https://supabase.example",
    SUPABASE_ANON_KEY: "anon-key",
  };
  const messages = [];
  const socket = { send(payload) { messages.push(JSON.parse(payload)); } };
  const player = { id: "new-host", gameId: "game-id", roomId: "test-room", isHost: false };
  fixture.room.sockets.set(socket, player);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).endsWith("/auth/v1/user")) {
      return new Response(JSON.stringify({ id: "new-host", is_anonymous: false }), { status: 200 });
    }
    if (String(url).endsWith("/functions/v1/kurogames-online")) {
      return new Response(JSON.stringify({
        roomStatus: "waiting",
        hostUserId: "new-host",
        members: [{ userId: "new-host" }],
      }), { status: 200 });
    }
    throw new Error("Unexpected URL: " + url);
  };

  try {
    await fixture.room.onMessage(socket, player, JSON.stringify({
      type: "refresh-role",
      requestId: "refresh-host",
      accessToken: "valid-test-token",
    }));
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(player.isHost, true);
  assert.equal(messages[0].type, "state-result");
  assert.deepEqual(messages[0].result, { ok: true, isHost: true, hostUserId: "new-host" });
});

test("room host role refresh cannot promote a member who is not the database host", async () => {
  const fixture = createRoom();
  fixture.room.loaded = true;
  fixture.room.env = {
    SUPABASE_URL: "https://supabase.example",
    SUPABASE_ANON_KEY: "anon-key",
  };
  const messages = [];
  const socket = { send(payload) { messages.push(JSON.parse(payload)); } };
  const player = { id: "guest", gameId: "game-id", roomId: "test-room", isHost: false };
  fixture.room.sockets.set(socket, player);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).endsWith("/auth/v1/user")) {
      return new Response(JSON.stringify({ id: "guest", is_anonymous: false }), { status: 200 });
    }
    if (String(url).endsWith("/functions/v1/kurogames-online")) {
      return new Response(JSON.stringify({
        roomStatus: "waiting",
        hostUserId: "real-host",
        members: [{ userId: "guest" }, { userId: "real-host" }],
      }), { status: 200 });
    }
    throw new Error("Unexpected URL: " + url);
  };

  try {
    await fixture.room.onMessage(socket, player, JSON.stringify({
      type: "refresh-role",
      requestId: "refresh-guest",
      accessToken: "valid-test-token",
    }));
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(player.isHost, false);
  assert.equal(messages[0].result.ok, true);
  assert.equal(messages[0].result.isHost, false);
  assert.equal(messages[0].result.hostUserId, "real-host");
});


test("only the authenticated room host can add the server-owned UNON AI participant", async () => {
  const fixture = createRoom();
  fixture.room.loaded = true;
  fixture.room.gameId = "faa155cb-2143-4361-9a96-dc759d334e46";
  fixture.room.roomId = "test-room";
  fixture.room.env = { KURO_AI_ENABLED: "true", KURO_GAME_ONLINE_DB: createAiSettingsDatabase("hard") };
  const sent = [];
  const socket = { send(payload) { sent.push(JSON.parse(payload)); } };
  const host = { id: "host-user", isHost: true };
  const peer = { id: "peer-user", isHost: false };
  fixture.room.sockets.set(socket, peer);
  fixture.room.data.state = {
    phase: "lobby",
    players: [{ id: "peer-user", name: "Peer", ready: false, start: false, pub: { kty: "EC", crv: "P-256", x: "x", y: "y" } }],
  };

  await fixture.room.onMessage(socket, peer, JSON.stringify({
    type: "unon-ai-join", requestId: "ai-denied", difficulty: "hard",
  }));
  assert.equal(sent.at(-1).type, "unon-result");
  assert.equal(sent.at(-1).result.code, "FORBIDDEN");
  assert.equal(fixture.room.data.state.players.some(player => player.id === KURO_AI_PLAYER_ID), false);

  fixture.room.sockets.set(socket, host);
  fixture.room.data.state = {
    phase: "lobby",
    players: [{ id: "host-user", name: "Host", ready: false, start: false, pub: { kty: "EC", crv: "P-256", x: "x", y: "y" } }],
  };
  await fixture.room.onMessage(socket, host, JSON.stringify({
    type: "unon-ai-join", requestId: "ai-added", difficulty: "hard",
  }));

  const ai = fixture.room.data.state.players.find(player => player.id === KURO_AI_PLAYER_ID);
  assert.ok(ai);
  assert.equal(ai.name, "KURO AI");
  assert.equal(ai.ready, true);
  assert.equal(ai.start, true);
  assert.equal(ai.pub.kty, "EC");
  assert.equal(fixture.room.data.state.aiOpponent.difficulty, "hard");
  assert.equal(sent.at(-1).result.ok, true);
});
test("UNON AI plays inside the Durable Object using its authoritative private hand", async () => {
  const fixture = createRoom();
  fixture.room.loaded = true;
  fixture.room.gameId = "faa155cb-2143-4361-9a96-dc759d334e46";
  fixture.room.roomId = "test-room";
  fixture.room.env = {
    KURO_AI_ENABLED: "true",
    KURO_GAME_ONLINE_DB: {
      prepare() {
        return {
          bind() { return this; },
          first: async () => null,
          run: async () => ({ meta: { changes: 1 } }),
        };
      },
    },
  };
  const humanKeys = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" }, true, ["deriveKey"]
  );
  const humanPublicKey = await crypto.subtle.exportKey("jwk", humanKeys.publicKey);
  const messages = [];
  const socket = { send(payload) { messages.push(JSON.parse(payload)); } };
  fixture.room.sockets.set(socket, { id: "human-player", isHost: true, gameId: "faa155cb-2143-4361-9a96-dc759d334e46", roomId: "test-room" });

  const aiPublicKey = await fixture.room.ensureUnonCrypto();
  const game = UNON_RULES.createGame({
    players: [
      { userId: KURO_AI_PLAYER_ID, name: "KURO AI" },
      { userId: "human-player", name: "Human" },
    ],
    rng: () => 0.42,
    ruleMode: "official",
  });
  game.matchId = "00000000-0000-4000-8000-000000000099";
  game.turn = 0;
  fixture.room.data = {
    ...fixture.room.data,
    state: {
      phase: "playing",
      matchId: game.matchId,
      players: [
        { id: KURO_AI_PLAYER_ID, name: "KURO AI", ready: true, start: true, pub: aiPublicKey },
        { id: "human-player", name: "Human", ready: true, start: true, pub: humanPublicKey },
      ],
      aiOpponent: { aiId: "kuro-ai-main", difficulty: "normal" },
    },
    unonGame: game,
    unonActionIds: [],
  };
  const beforeVersion = game.version;

  await fixture.room.runUnonAiTurns();

  assert.ok(fixture.room.data.unonGame.version > beforeVersion);
  assert.equal(fixture.room.data.unonGame.players[fixture.room.data.unonGame.turn].userId, "human-player");
  assert.ok(messages.some(message =>
    message.type === "message" && message.message?.type === "unon-patch"
  ));
  const saved = await fixture.values.get("room-state");
  assert.equal(saved.unonGame.version, fixture.room.data.unonGame.version);
});


test("only the trusted host can announce the virtual AI roster entry", async () => {
  const fixture = createRoom();
  fixture.room.loaded = true;
  const deniedMessages = [];
  const peerMessages = [];
  const memberSocket = { send(payload) { deniedMessages.push(JSON.parse(payload)); } };
  const hostSocket = { send() {} };
  const peerSocket = { send(payload) { peerMessages.push(JSON.parse(payload)); } };
  const member = { id: "member-user", isHost: false };
  const host = { id: "host-user", isHost: true };
  const peer = { id: "peer-user", isHost: false };
  fixture.room.sockets.set(memberSocket, member);
  fixture.room.sockets.set(hostSocket, host);
  fixture.room.sockets.set(peerSocket, peer);

  const event = {
    type: "message",
    requestId: "ai-presence-1",
    messageType: "kuro-ai-opponent-added",
    data: { userId: KURO_AI_PLAYER_ID, displayName: "KURO AI" },
  };
  await fixture.room.onMessage(memberSocket, member, JSON.stringify(event));
  assert.equal(deniedMessages.at(-1).type, "error");
  assert.equal(deniedMessages.at(-1).error, "host_required");
  assert.equal(peerMessages.length, 0);

  await fixture.room.onMessage(hostSocket, host, JSON.stringify(event));
  assert.equal(peerMessages.at(-1).type, "message");
  assert.equal(peerMessages.at(-1).message.type, "kuro-ai-opponent-added");
  assert.equal(peerMessages.at(-1).message.data.userId, KURO_AI_PLAYER_ID);
});


const FPS_GAME_ID = "804a2b62-28e5-4e4a-a60e-f6c0386e819b";

async function createFpsMatch() {
  const fixture = createRoom();
  fixture.room.loaded = true;
  fixture.room.gameId = FPS_GAME_ID;
  const hostMessages = [];
  const guestMessages = [];
  const hostSocket = { send(payload) { hostMessages.push(JSON.parse(payload)); } };
  const guestSocket = { send(payload) { guestMessages.push(JSON.parse(payload)); } };
  const host = { id: "fps-host", name: "Host", isHost: true, gameId: FPS_GAME_ID, roomId: "test-room" };
  const guest = { id: "fps-guest", name: "Guest", isHost: false, gameId: FPS_GAME_ID, roomId: "test-room" };
  fixture.room.sockets.set(hostSocket, host);
  fixture.room.sockets.set(guestSocket, guest);
  fixture.room.data.state = {
    phase: "lobby",
    players: [
      { id: host.id, name: host.name },
      { id: guest.id, name: guest.name },
    ],
  };
  fixture.room.data.updatedAt = null;
  await fixture.room.onMessage(hostSocket, host, JSON.stringify({
    type: "host-state-update",
    requestId: "fps-start",
    expectedUpdatedAt: null,
    state: {
      phase: "playing",
      matchId: "fps-match-001",
      startedAt: Date.now(),
      rules: { mode: "frag", limit: 5 },
      players: [
        { id: host.id, name: host.name },
        { id: guest.id, name: guest.name },
      ],
    },
  }));
  for (const [socket, player, x, z, yaw] of [[hostSocket, host, -42, -42, Math.PI], [guestSocket, guest, -42, -32, 0]]) {
    await fixture.room.onMessage(socket, player, JSON.stringify({
      type: "message",
      messageType: "fps-state",
      data: { x, y: 0, z, yaw, pitch: 0 },
    }));
  }
  return { ...fixture, host, guest, hostSocket, guestSocket, hostMessages, guestMessages };
}

test("Block FPS initializes a normalized server-owned match and broadcasts the start snapshot", async () => {
  const fixture = await createFpsMatch();
  assert.equal(fixture.room.data.state.phase, "playing");
  assert.deepEqual(fixture.room.data.state.rules, { mode: "frag", limit: 5 });
  assert.equal(fixture.room.data.fpsGame.matchId, "fps-match-001");
  assert.equal(fixture.room.data.fpsGame.players[fixture.host.id].hp, 100);
  assert.equal(fixture.room.data.fpsGame.players[fixture.guest.id].hp, 100);
  assert.deepEqual(fixture.room.data.state.players.map(row => row.id), [fixture.host.id, fixture.guest.id]);
  assert.deepEqual(fixture.room.data.state.fpsStats.map(row => [row.id, row.k, row.d]), [
    [fixture.host.id, 0, 0],
    [fixture.guest.id, 0, 0],
  ]);
  assert.ok(fixture.guestMessages.some(item =>
    item.type === "state" && item.state?.phase === "playing" &&
    item.state?.matchId === "fps-match-001" && item.from === fixture.host.id
  ), "the guest must receive the authoritative start snapshot");
});

test("Block FPS refuses starts without two connected members or with a forged roster", async () => {
  const fixture = createRoom();
  fixture.room.loaded = true;
  fixture.room.gameId = FPS_GAME_ID;
  const messages = [];
  const hostSocket = { send(payload) { messages.push(JSON.parse(payload)); } };
  const host = { id: "fps-host-only", name: "Host", isHost: true, gameId: FPS_GAME_ID, roomId: "test-room" };
  fixture.room.sockets.set(hostSocket, host);
  fixture.room.data.state = { phase: "lobby", players: [{ id: host.id, name: host.name }] };
  fixture.room.data.updatedAt = null;

  await fixture.room.onMessage(hostSocket, host, JSON.stringify({
    type: "host-state-update",
    requestId: "fps-start-underpopulated",
    expectedUpdatedAt: null,
    state: {
      phase: "playing",
      matchId: "fps-forged-start",
      rules: { mode: "free", limit: 0 },
      players: [
        { id: host.id, name: host.name },
        { id: "not-connected-player", name: "Fake Player" },
      ],
    },
  }));

  const result = messages.find(item => item.type === "state-result")?.result;
  assert.equal(result.invalid, true);
  assert.equal(result.error, "fps_start_requires_two_connected_players");
  assert.equal(fixture.room.data.state.phase, "lobby");
  assert.equal(fixture.room.data.fpsGame, null);
});

test("Block FPS cannot replace an active match with a second start request", async () => {
  const fixture = await createFpsMatch();
  const currentMatchId = fixture.room.data.fpsGame.matchId;
  await fixture.room.onMessage(fixture.hostSocket, fixture.host, JSON.stringify({
    type: "host-state-update",
    requestId: "fps-duplicate-start",
    expectedUpdatedAt: fixture.room.data.updatedAt,
    state: {
      phase: "playing",
      matchId: "fps-match-duplicate",
      rules: { mode: "free", limit: 0 },
      players: [
        { id: fixture.host.id, name: fixture.host.name },
        { id: fixture.guest.id, name: fixture.guest.name },
      ],
    },
  }));
  const result = fixture.hostMessages.filter(item => item.type === "state-result").at(-1)?.result;
  assert.equal(result.forbidden, true);
  assert.equal(fixture.room.data.fpsGame.matchId, currentMatchId);
  assert.equal(fixture.room.data.state.phase, "playing");
});

test("Block FPS SDK and client bridge server start broadcasts and reconnect snapshots", () => {
  const sdkSource = fs.readFileSync(new URL("../game-studio/kurog-online.js", import.meta.url), "utf8");
  const gameSource = fs.readFileSync(new URL(
    "../game-source/published/fps-v23--804a2b62-28e5-4e4a-a60e-f6c0386e819b/shared.js",
    import.meta.url
  ), "utf8");
  assert.match(sdkSource, /else if \(message\.type === "state"\)[\s\S]*?type: "room-state-updated"/);
  assert.match(gameSource, /if \(message\.type === 'room-state-updated'\)[\s\S]*?netStart\(nextState\)/);
  assert.match(gameSource, /if \(connection\.getDurableState\)[\s\S]*?snapshot\.state\.phase === 'playing'[\s\S]*?netStart\(snapshot\.state\)/);
});

test("Block FPS server collision map mirrors the fixed spawn-yard barrier", () => {
  const solids = buildFpsMapSolids();
  assert.ok(solids.length > 200, "the full deterministic map collision set should be generated");
  assert.ok(solids.some(box =>
    Math.abs(box.minx + 1.5) < 1e-9 &&
    Math.abs(box.maxx - 1.5) < 1e-9 &&
    Math.abs(box.minz + 6.4) < 1e-9 &&
    Math.abs(box.maxz + 5.6) < 1e-9 &&
    box.miny === 0 && box.maxy === 1
  ), "the client-visible spawn barrier must also exist in the server collision map");
});

test("Block FPS rejects a player hit when a fixed map barrier blocks the ray", async () => {
  const fixture = await createFpsMatch();
  const now = Date.now();
  Object.assign(fixture.room.data.fpsGame.players[fixture.host.id], {
    x: 0, y: 0, z: 0, yaw: 0, pitch: 0, stateAt: now,
  });
  Object.assign(fixture.room.data.fpsGame.players[fixture.guest.id], {
    x: 0, y: 0, z: -10, yaw: 0, pitch: 0, stateAt: now,
  });
  await fixture.room.onMessage(fixture.hostSocket, fixture.host, JSON.stringify({
    type: "message",
    messageType: "fps-hit",
    data: {
      targetId: fixture.guest.id, weapon: 0, shotId: "fps-map-wall",
      origin: [0, 0.9, 0], rays: [[0, 0, -1]],
    },
  }));
  assert.equal(fixture.room.data.fpsGame.players[fixture.guest.id].hp, 100);
  assert.ok(fixture.hostMessages.some(item =>
    item.type === "error" && item.error === "fps_hit_blocked_by_map"
  ));
});

test("Block FPS applies bounded damage and records death on the server", async () => {
  const fixture = await createFpsMatch();
  await fixture.room.onMessage(fixture.hostSocket, fixture.host, JSON.stringify({
    type: "message",
    messageType: "fps-hit",
    data: { targetId: fixture.guest.id, damage: 102, weapon: 0, shotId: "fps-valid-shot-1", origin: [-42, 1.7, -42], rays: [[0, 0, 1]] },
  }));

  const attacker = fixture.room.data.fpsGame.players[fixture.host.id];
  const victim = fixture.room.data.fpsGame.players[fixture.guest.id];
  assert.equal(attacker.kills, 1);
  assert.equal(victim.deaths, 1);
  assert.equal(victim.hp, 0);
  assert.equal(victim.awaitingRespawn, true);
  assert.deepEqual(fixture.room.data.state.fpsStats.map(row => [row.k, row.d]), [[1, 0], [0, 1]]);
  assert.ok(fixture.guestMessages.some(item =>
    item.type === "message" && item.message?.type === "fps-died" &&
    item.message.data.killerId === fixture.host.id
  ));
  assert.ok(fixture.hostMessages.some(item =>
    item.type === "message" && item.message?.type === "fps-scoreboard"
  ));

  await fixture.room.onMessage(fixture.guestSocket, fixture.guest, JSON.stringify({
    type: "message",
    messageType: "fps-respawn",
    data: {},
  }));
  assert.equal(victim.awaitingRespawn, false);
  assert.equal(victim.hp, 100);
});

test("Block FPS ignores forged client damage and rejects forged death events", async () => {
  const fixture = await createFpsMatch();
  await fixture.room.onMessage(fixture.hostSocket, fixture.host, JSON.stringify({
    type: "message",
    messageType: "fps-hit",
    data: { targetId: fixture.guest.id, damage: 10000, weapon: 0, shotId: "fps-invalid-shot", origin: [-42, 1.2, -42], rays: [[0, 0, 1]] },
  }));
  assert.equal(fixture.room.data.fpsGame.players[fixture.guest.id].hp, 66,
    "server-computed body damage must ignore the forged 10,000 client value");
  assert.equal(fixture.room.data.fpsGame.players[fixture.host.id].kills, 0);
  assert.ok(!fixture.hostMessages.some(item => item.type === "error" && item.error === "fps_invalid_hit"));

  await fixture.room.onMessage(fixture.guestSocket, fixture.guest, JSON.stringify({
    type: "message",
    messageType: "fps-died",
    data: { killerId: fixture.guest.id },
  }));
  assert.equal(fixture.room.data.fpsGame.players[fixture.guest.id].deaths, 0);
  assert.ok(fixture.guestMessages.some(item => item.type === "error" && item.error === "fps_death_is_server_managed"));
});

test("Block FPS rejects impossible movement and weapon fire rates", async () => {
  const fixture = await createFpsMatch();
  await fixture.room.onMessage(fixture.hostSocket, fixture.host, JSON.stringify({
    type: "message",
    messageType: "fps-state",
    data: { x: 45, y: 0, z: 0, yaw: 0, pitch: 0 },
  }));
  assert.equal(fixture.room.data.fpsGame.players[fixture.host.id].x, -42);
  assert.ok(fixture.hostMessages.some(item => item.type === "error" && item.error === "fps_movement_rejected"));

  await fixture.room.onMessage(fixture.hostSocket, fixture.host, JSON.stringify({
    type: "message",
    messageType: "fps-hit",
    data: { targetId: fixture.guest.id, damage: 34, weapon: 0, shotId: "fps-shot-a", origin: [-42, 1.2, -42], rays: [[0, 0, 1]] },
  }));
  await fixture.room.onMessage(fixture.hostSocket, fixture.host, JSON.stringify({
    type: "message",
    messageType: "fps-hit",
    data: { targetId: fixture.guest.id, damage: 34, weapon: 0, shotId: "fps-shot-b", origin: [-42, 1.2, -42], rays: [[0, 0, 1]] },
  }));
  assert.equal(fixture.room.data.fpsGame.players[fixture.guest.id].hp, 66);
  assert.ok(fixture.hostMessages.some(item => item.type === "error" && item.error === "fps_fire_rate_rejected"));
});

test("Block FPS rejects hits without independently checkable ray data", async () => {
  const fixture = await createFpsMatch();
  await fixture.room.onMessage(fixture.hostSocket, fixture.host, JSON.stringify({
    type: "message",
    messageType: "fps-hit",
    data: { targetId: fixture.guest.id, weapon: 0, shotId: "fps-missing-ray" },
  }));
  assert.equal(fixture.room.data.fpsGame.players[fixture.guest.id].hp, 100);
  assert.ok(fixture.hostMessages.some(item => item.type === "error" && item.error === "fps_invalid_hit"));
});

test("Block FPS refuses a ray that intersects a nearer player instead of its claimed target", async () => {
  const fixture = await createFpsMatch();
  fixture.room.data.fpsGame.players["fps-blocker"] = {
    hp: 100, kills: 0, deaths: 0, x: -42, y: 0, z: -37,
    yaw: 0, pitch: 0, stateAt: Date.now(), awaitingRespawn: false,
  };
  await fixture.room.onMessage(fixture.hostSocket, fixture.host, JSON.stringify({
    type: "message",
    messageType: "fps-hit",
    data: { targetId: fixture.guest.id, damage: 34, weapon: 0, shotId: "fps-behind-player",
      origin: [-42, 1.2, -42], rays: [[0, 0, 1]] },
  }));
  assert.equal(fixture.room.data.fpsGame.players[fixture.guest.id].hp, 100);
  assert.ok(fixture.hostMessages.some(item => item.type === "error" && item.error === "fps_hit_occluded_by_player"));
});

test("Block FPS room messages are disabled for other games", async () => {
  const fixture = createRoom();
  fixture.room.loaded = true;
  fixture.room.gameId = "00000000-0000-4000-8000-000000000001";
  const sent = [];
  const socket = { send(payload) { sent.push(JSON.parse(payload)); } };
  const player = { id: "other-game-player", isHost: true };
  fixture.room.sockets.set(socket, player);
  fixture.room.data.state = { phase: "playing", matchId: "not-fps" };
  fixture.room.data.fpsGame = null;

  await fixture.room.onMessage(socket, player, JSON.stringify({
    type: "message",
    messageType: "fps-state",
    data: { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 },
  }));
  assert.equal(fixture.room.data.fpsGame, null);
  assert.ok(sent.some(item => item.type === "error" && item.error === "fps_game_not_enabled"));
});


test("Block FPS refuses hits outside the player's current aim direction", async () => {
  const fixture = await createFpsMatch();
  await fixture.room.onMessage(fixture.hostSocket, fixture.host, JSON.stringify({
    type: "message",
    messageType: "fps-state",
    data: { x: -42, y: 0, z: -42, yaw: 0, pitch: 0 },
  }));
  await fixture.room.onMessage(fixture.hostSocket, fixture.host, JSON.stringify({
    type: "message",
    messageType: "fps-hit",
    data: { targetId: fixture.guest.id, damage: 34, weapon: 0, shotId: "fps-wrong-direction", origin: [-42, 1.2, -42], rays: [[0, 0, 1]] },
  }));
  assert.equal(fixture.room.data.fpsGame.players[fixture.guest.id].hp, 100);
  assert.ok(fixture.hostMessages.some(item => item.type === "error" && item.error === "fps_hit_outside_aim_cone"));
});

test("Block FPS match can only finish when the server verifies its condition", async () => {
  const fixture = await createFpsMatch();
  await fixture.room.onMessage(fixture.hostSocket, fixture.host, JSON.stringify({
    type: "message", messageType: "fps-finish", data: { reason: "frag" },
  }));
  assert.equal(fixture.room.data.state.phase, "playing");
  assert.ok(fixture.hostMessages.some(item => item.type === "error" && item.error === "fps_frag_limit_not_reached"));

  fixture.room.data.fpsGame.players[fixture.host.id].kills = 5;
  await fixture.room.onMessage(fixture.hostSocket, fixture.host, JSON.stringify({
    type: "message", messageType: "fps-finish", data: { reason: "frag" },
  }));
  assert.equal(fixture.room.data.state.phase, "finished");
  assert.equal(fixture.room.data.state.winnerId, fixture.host.id);
  assert.ok(fixture.guestMessages.some(item => item.type === "state" && item.state?.phase === "finished"));
});

test("Block FPS non-host members cannot finish a match", async () => {
  const fixture = await createFpsMatch();
  fixture.room.data.fpsGame.players[fixture.host.id].kills = 5;
  await fixture.room.onMessage(fixture.guestSocket, fixture.guest, JSON.stringify({
    type: "message", messageType: "fps-finish", data: { reason: "frag" },
  }));
  assert.equal(fixture.room.data.state.phase, "playing");
  assert.ok(fixture.guestMessages.some(item => item.type === "error" && item.error === "fps_host_required"));
});
