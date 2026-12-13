import test from "node:test";
import assert from "node:assert/strict";
import { buildKuroGameActivitySummary, handleKuroD1GameActivity } from "../kuro-game-activity-d1.js";

const GAME_A = "11111111-1111-4111-8111-111111111111";
const GAME_B = "22222222-2222-4222-8222-222222222222";
const UNPUBLISHED_GAME = "33333333-3333-4333-8333-333333333333";
function tokenFor(userId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa") {
  const encode = value => btoa(JSON.stringify(value)).replace(/=/g, "").replace(/\\+/g, "-").replace(/\\//g, "_");
  return encode({ alg: "HS256", typ: "JWT" }) + "." + encode({ sub: userId, session_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", iat: Math.floor(Date.now() / 1000) }) + ".test-signature";
}

test("game activity summary deduplicates users across tabs and queue sources", () => {
  const result = buildKuroGameActivitySummary(
    [
      { id: GAME_A, title: "Game A", category: "action", icon: "🎮" },
      { id: GAME_B, title: "Game B", category: "puzzle", icon: "" }
    ],
    [
      { game_id: GAME_A, user_id: "user-1", guest_id: null, status: "playing", opponent_type: "bot" },
      { game_id: GAME_A, user_id: "user-1", guest_id: null, status: "playing", opponent_type: "human" },
      { game_id: GAME_A, user_id: "user-2", guest_id: null, status: "waiting", opponent_type: "human" },
      { game_id: GAME_A, user_id: null, guest_id: "guest-1", status: "playing", opponent_type: "bot" },
      { game_id: GAME_A, user_id: null, guest_id: "guest-2", status: "playing", opponent_type: "solo" },
      { game_id: UNPUBLISHED_GAME, user_id: "hidden-user", guest_id: null, status: "playing", opponent_type: "bot" }
    ],
    [
      { game_id: GAME_A, user_id: "user-2", status: "waiting" },
      { game_id: GAME_A, user_id: "user-3", status: "waiting" }
    ],
    [
      { game_id: GAME_A, user_id: "user-1", status: "waiting" },
      { game_id: GAME_B, user_id: "user-4", status: "waiting" }
    ],
    "2026-11-29T06:00:00.000Z"
  );

  assert.equal(result.generatedAt, "2026-11-29T06:00:00.000Z");
  assert.deepEqual(result.totals, {
    humanPlayers: 6,
    playing: 3,
    waiting: 3,
    botMatches: 2
  });
  assert.equal(result.games.length, 2);
  assert.deepEqual(result.games[0], {
    id: GAME_A,
    title: "Game A",
    category: "action",
    icon: "🎮",
    humanPlayers: 5,
    playing: 3,
    waiting: 2,
    botMatches: 2
  });
  assert.deepEqual(result.games[1], {
    id: GAME_B,
    title: "Game B",
    category: "puzzle",
    icon: "",
    humanPlayers: 1,
    playing: 0,
    waiting: 1,
    botMatches: 0
  });
});

test("waiting queue does not double-count a user already playing the same game", () => {
  const result = buildKuroGameActivitySummary(
    [{ id: GAME_A, title: "Game A", category: "action" }],
    [{ game_id: GAME_A, user_id: "user-1", status: "playing", opponent_type: "human" }],
    [{ game_id: GAME_A, user_id: "user-1", status: "waiting" }],
    [{ game_id: GAME_A, user_id: "user-1", status: "waiting" }]
  );

  assert.deepEqual(result.totals, {
    humanPlayers: 1,
    playing: 1,
    waiting: 0,
    botMatches: 0
  });
  assert.equal(result.games[0].humanPlayers, 1);
});

test("unpublished games and malformed identities are not exposed in totals", () => {
  const result = buildKuroGameActivitySummary(
    [{ id: GAME_A, title: "Game A", category: "action" }],
    [
      { game_id: GAME_A, user_id: null, guest_id: null, status: "playing", opponent_type: "bot" },
      { game_id: UNPUBLISHED_GAME, user_id: "user-2", guest_id: null, status: "playing", opponent_type: "bot" }
    ],
    [{ game_id: UNPUBLISHED_GAME, user_id: "user-3", status: "waiting" }],
    []
  );

  assert.deepEqual(result.totals, {
    humanPlayers: 0,
    playing: 0,
    waiting: 0,
    botMatches: 0
  });
  assert.equal(result.games[0].humanPlayers, 0);
});


function fakeDb({ first, all, run } = {}) {
  const statement = (sql, values) => ({
    first: async () => first ? first(sql, values) : null,
    all: async () => ({ results: all ? await all(sql, values) : [] }),
    run: async () => run ? run(sql, values) : ({ meta: { changes: 1 } })
  });
  return {
    prepare(sql) {
      return {
        ...statement(sql, []),
        bind(...values) {
          return statement(sql, values);
        }
      };
    }
  };
}

test("heartbeat verifies the account, checks suspension, and writes only the verified user", async () => {
  const originalFetch = globalThis.fetch;
  const USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const writes = [];
  const activityWrites = [];
  const requests = [];
  globalThis.fetch = async (url, options = {}) => {
    requests.push(String(url));
    if (String(url).endsWith("/auth/v1/user")) {
      return new Response(JSON.stringify({ id: USER_ID, is_anonymous: false }), { status: 200 });
    }
    if (String(url).includes("/rest/v1/account_suspensions?")) {
      return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
    }
    throw new Error("Unexpected fetch target");
  };

  try {
    const response = await handleKuroD1GameActivity(new Request("https://kurolab.cc.cd/api/kuro-d1/game-activity", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + tokenFor(USER_ID) },
      body: JSON.stringify({
        action: "heartbeat",
        gameId: GAME_A,
        clientSessionId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        userId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        status: "waiting",
        opponentType: "bot"
      })
    }), {
      KURO_ADMIN_DB: fakeDb({
        first: async () => null,
        run: async (sql, values) => { activityWrites.push({ sql, values }); return { meta: { changes: 1 } }; }
      }),
      KURO_GAME_DATA_DB: fakeDb({ first: async () => ({ id: GAME_A }) }),
      KURO_GAME_ONLINE_DB: fakeDb({
        run: async (sql, values) => { writes.push({ sql, values }); return { meta: { changes: 1 } }; }
      })
    });
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.equal(data.ok, true);
    assert.equal(data.source, "cloudflare-d1");
    assert.equal(writes.length, 1);
    assert.match(writes[0].sql, /INSERT INTO game_activity_presence/);
    assert.equal(writes[0].values[0], "user:" + USER_ID + ":" + GAME_A);
    assert.equal(writes[0].values[1], GAME_A);
    assert.equal(writes[0].values[2], USER_ID);
    assert.equal(writes[0].values[3], null);
    assert.equal(writes[0].values[4], "waiting");
    assert.equal(writes[0].values[5], "bot");
    assert.ok(requests.some(url => url.endsWith("/auth/v1/user")));
    assert.equal(activityWrites.length, 1);
    assert.match(activityWrites[0].sql, /INSERT INTO user_last_activity/);
    assert.equal(activityWrites[0].values[0], USER_ID);
    assert.equal(activityWrites[0].values[2], "games");
    assert.equal(activityWrites[0].values[3], "games");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("guest heartbeat stores the browser session ID and never invents a user ID", async () => {
  const originalFetch = globalThis.fetch;
  const writes = [];
  globalThis.fetch = async () => { throw new Error("Guest heartbeat must not call Auth"); };
  try {
    const response = await handleKuroD1GameActivity(new Request("https://kurolab.cc.cd/api/kuro-d1/game-activity", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "heartbeat",
        gameId: GAME_A,
        clientSessionId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        status: "playing",
        opponentType: "solo"
      })
    }), {
      KURO_GAME_DATA_DB: fakeDb({ first: async () => ({ id: GAME_A }) }),
      KURO_GAME_ONLINE_DB: fakeDb({
        run: async (sql, values) => { writes.push(values); return { meta: { changes: 1 } }; }
      })
    });
    assert.equal(response.status, 200);
    assert.equal(writes.length, 1);
    assert.equal(writes[0][0], "guest:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb:" + GAME_A);
    assert.equal(writes[0][2], null);
    assert.equal(writes[0][3], "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("active suspension blocks authenticated heartbeat before a presence write", async () => {
  const originalFetch = globalThis.fetch;
  let presenceWrites = 0;
  globalThis.fetch = async url => {
    if (String(url).endsWith("/auth/v1/user")) {
      return new Response(JSON.stringify({ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", is_anonymous: false }), { status: 200 });
    }
    if (String(url).includes("/rest/v1/account_suspensions?")) {
      return new Response(JSON.stringify([{ id: "suspended", ends_at: "2026-12-14T00:00:00.000Z" }]), { status: 200 });
    }
    throw new Error("Suspended heartbeat must stop before account activity tracking");
  };
  try {
    const response = await handleKuroD1GameActivity(new Request("https://kurolab.cc.cd/api/kuro-d1/game-activity", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + tokenFor(USER_ID) },
      body: JSON.stringify({ action: "heartbeat", gameId: GAME_A, clientSessionId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" })
    }), {
      KURO_ADMIN_DB: fakeDb({ first: async () => ({ id: "suspension-1" }) }),
      KURO_GAME_DATA_DB: fakeDb({ first: async () => ({ id: GAME_A }) }),
      KURO_GAME_ONLINE_DB: fakeDb({ run: async () => { presenceWrites++; } })
    });
    assert.equal(response.status, 403);
    assert.equal(presenceWrites, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("summary reads D1 games and queues and expires stale presence first", async () => {
  const statements = [];
  const response = await handleKuroD1GameActivity(new Request("https://kurolab.cc.cd/api/kuro-d1/game-activity", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "summary" })
  }), {
    KURO_GAME_DATA_DB: fakeDb({
      all: async sql => sql.includes("game_studio_games")
        ? [{ id: GAME_A, title: "Game A", category: "action", icon: "🎮" }]
        : []
    }),
    KURO_GAME_ONLINE_DB: fakeDb({
      run: async (sql, values) => { statements.push({ sql, values }); return { meta: { changes: 0 } }; },
      all: async sql => {
        if (sql.includes("FROM game_activity_presence")) {
          return [{ game_id: GAME_A, user_id: "user-1", guest_id: null, status: "playing", opponent_type: "bot" }];
        }
        if (sql.includes("FROM game_online_matchmaking")) return [];
        if (sql.includes("FROM kuro_d1_matchmaking_queue")) {
          return [{ game_id: GAME_A, user_id: "user-2", status: "waiting" }];
        }
        return [];
      }
    })
  });
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(statements.length, 1);
  assert.match(statements[0].sql, /DELETE FROM game_activity_presence/);
  assert.equal(data.games[0].humanPlayers, 2);
  assert.equal(data.games[0].playing, 1);
  assert.equal(data.games[0].waiting, 1);
  assert.equal(data.games[0].icon, "🎮");
  assert.deepEqual(data.totals, { humanPlayers: 2, playing: 1, waiting: 1, botMatches: 1 });
});
