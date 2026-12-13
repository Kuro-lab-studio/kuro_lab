import test from "node:test";
import assert from "node:assert/strict";
import {
  defaultKuroAiSettings,
  normalizeKuroAiSettings,
  getKuroAiGameSettings,
  readKuroAiRuntimeSettings,
} from "../kuro-ai/runtime-config.mjs";

const UNON = "faa155cb-2143-4361-9a96-dc759d334e46";
const SEVENS = "4ccccb72-d5db-4098-a7d4-1c28a0755e7b";

test("KURO AI defaults are derived from the existing master environment gate", () => {
  assert.equal(defaultKuroAiSettings(true).enabled, true);
  assert.equal(defaultKuroAiSettings(false).enabled, false);
  assert.equal(defaultKuroAiSettings(true).testReleaseEnabled, false);
  assert.equal(defaultKuroAiSettings(true).labAutoRunEnabled, false);
  assert.equal(defaultKuroAiSettings(true).games.length, 3);
  assert.equal(defaultKuroAiSettings(true).games.find(item => item.gameId === SEVENS).maxAiPerRoom, 4);
  assert.equal(defaultKuroAiSettings(true).games.find(item => item.gameId === "2eb37847-1b7e-43e4-ad98-901d5b830ac4").maxAiPerRoom, 4);
});

test("settings normalization clamps capacity and only accepts supported game IDs and difficulties", () => {
  const settings = normalizeKuroAiSettings({
    enabled: true,
    testReleaseEnabled: true,
    labAutoRunEnabled: true,
    maxConcurrentRooms: 900,
    games: [
      { gameId: UNON, enabled: false, difficulty: "expert", maxConcurrentRooms: 0, maxAiPerRoom: 99 },
      { gameId: "attacker-game", enabled: true, difficulty: "expert", maxConcurrentRooms: 200 },
    ],
  }, defaultKuroAiSettings(false));
  assert.equal(settings.maxConcurrentRooms, 500);
  assert.equal(settings.testReleaseEnabled, true);
  assert.equal(settings.labAutoRunEnabled, true);
  const unon = settings.games.find(item => item.gameId === UNON);
  assert.equal(unon.enabled, false);
  assert.equal(unon.difficulty, "expert");
  assert.equal(unon.maxConcurrentRooms, 15);
  assert.equal(unon.maxAiPerRoom, 1);
  const zero = normalizeKuroAiSettings({ games: [{ gameId: SEVENS, maxAiPerRoom: 0 }] });
  assert.equal(zero.games.find(item => item.gameId === SEVENS).maxAiPerRoom, 0);
  const daifugo = settings.games.find(item => item.gameId === "2eb37847-1b7e-43e4-ad98-901d5b830ac4");
  assert.equal(daifugo.maxAiPerRoom, 4);
  const limited = normalizeKuroAiSettings({
    games: [{ gameId: "2eb37847-1b7e-43e4-ad98-901d5b830ac4", maxAiPerRoom: 99 }]
  });
  assert.equal(limited.games.find(item => item.gameId === "2eb37847-1b7e-43e4-ad98-901d5b830ac4").maxAiPerRoom, 4);
  assert.equal(settings.games.some(item => item.gameId === "attacker-game"), false);
});

test("global and per-game switches both gate new AI joins", () => {
  const off = normalizeKuroAiSettings({
    enabled: false,
    games: [{ gameId: UNON, enabled: true, difficulty: "hard" }],
  }, defaultKuroAiSettings(true));
  assert.equal(getKuroAiGameSettings(off, UNON).enabled, false);
  const gameOff = normalizeKuroAiSettings({
    enabled: true,
    games: [{ gameId: SEVENS, enabled: false, difficulty: "expert" }],
  }, defaultKuroAiSettings(true));
  assert.equal(getKuroAiGameSettings(gameOff, SEVENS).enabled, false);
  assert.equal(getKuroAiGameSettings(gameOff, SEVENS).difficulty, "expert");
});

test("runtime config reads a saved shared D1 setting and falls back to the deployed master gate before first save", async () => {
  const saved = normalizeKuroAiSettings({
    enabled: false,
    maxConcurrentRooms: 7,
    games: [{ gameId: UNON, enabled: true, difficulty: "hard", maxConcurrentRooms: 2 }],
  }, defaultKuroAiSettings(true));
  const database = { prepare: () => ({ first: async () => ({ settings_json: JSON.stringify(saved) }) }) };
  const loaded = await readKuroAiRuntimeSettings(database, { KURO_AI_ENABLED: "true" });
  assert.equal(loaded.enabled, false);
  assert.equal(loaded.maxConcurrentRooms, 7);
  assert.equal(getKuroAiGameSettings(loaded, UNON).difficulty, "hard");
  assert.equal(loaded.testReleaseEnabled, false);
  const legacy = await readKuroAiRuntimeSettings({
    prepare: () => ({ first: async () => ({ settings_json: JSON.stringify({ enabled: true }) }) })
  }, { KURO_AI_ENABLED: "true" });
  assert.equal(legacy.testReleaseEnabled, false);
  assert.equal(legacy.labAutoRunEnabled, false);
  const empty = await readKuroAiRuntimeSettings({ prepare: () => ({ first: async () => null }) }, { KURO_AI_ENABLED: "true" });
  assert.equal(empty.enabled, false);
  assert.equal(empty.emergencyStop, false);
  assert.equal(getKuroAiGameSettings(empty, UNON).enabled, false);
});
