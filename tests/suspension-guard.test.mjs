import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../suspension-guard.js", import.meta.url), "utf8");
const USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ISSUER = "https://cprvpphlfpmiegjiutjn.supabase.co/auth/v1";

function jwt({ sub = USER_ID, iss = ISSUER, exp }) {
  const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  return encode({ alg: "none" }) + "." + encode({ sub, iss, exp }) + ".signature";
}

function storedSession(accessToken) {
  return JSON.stringify({
    access_token: accessToken,
    user: { id: USER_ID, is_anonymous: false }
  });
}

async function runGuard(storageEntries, pathname = "/kurosns/") {
  const requests = [];
  const storageEvents = [];
  let intervalDelay = 0;
  const windowEvents = {};
  const documentEvents = {};
  const localStorage = {
    getItem(key) {
      return Object.prototype.hasOwnProperty.call(storageEntries, key) ? storageEntries[key] : null;
    }
  };
  const context = {
    location: { pathname, replace() {} },
    localStorage,
    document: {
      documentElement: { style: {} },
      visibilityState: "visible",
      addEventListener(name, callback) { documentEvents[name] = callback; }
    },
    window: {
      setTimeout() { return 1; },
      clearTimeout() {},
      setInterval(_callback, delay) { intervalDelay = delay; return 2; },
      addEventListener(name, callback) { windowEvents[name] = callback; }
    },
    fetch: async (url, options) => {
      requests.push({ url, options });
      return { ok: true, status: 200, json: async () => ({ suspended: false }) };
    },
    AbortController,
    atob,
    Date,
    console
  };
  vm.runInNewContext(source, context, { filename: "suspension-guard.js" });
  await new Promise(resolve => setImmediate(resolve));
  return { requests, windowEvents, documentEvents, storageEvents, intervalDelay };
}

test("suspension guard ignores expired tokens instead of sending a guaranteed 401", async () => {
  const expired = jwt({ exp: Math.floor(Date.now() / 1000) - 30 });
  const { requests } = await runGuard({
    "sb-cprvpphlfpmiegjiutjn-auth-token": storedSession(expired)
  });
  assert.equal(requests.length, 0);
});

test("suspension guard ignores tokens issued by another Supabase project", async () => {
  const token = jwt({
    iss: "https://other-project.supabase.co/auth/v1",
    exp: Math.floor(Date.now() / 1000) + 3600
  });
  const { requests } = await runGuard({
    "sb-cprvpphlfpmiegjiutjn-auth-token": storedSession(token)
  });
  assert.equal(requests.length, 0);
});

test("suspension guard uses the valid session stored by the same-origin SNS proxy", async () => {
  const token = jwt({ exp: Math.floor(Date.now() / 1000) + 3600 });
  const { requests } = await runGuard({
    "sb-kurolab-auth-token": storedSession(token)
  });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "/api/kurogame-admin/admin-activity");
  assert.equal(requests[0].options.headers.Authorization, "Bearer " + token);
});

test("SNS pages prefer the session key used by the SNS proxy", async () => {
  const snsToken = jwt({ exp: Math.floor(Date.now() / 1000) + 1800 });
  const legacyToken = jwt({ exp: Math.floor(Date.now() / 1000) + 7200 });
  const { requests } = await runGuard({
    "sb-cprvpphlfpmiegjiutjn-auth-token": storedSession(legacyToken),
    "sb-kurolab-auth-token": storedSession(snsToken)
  });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].options.headers.Authorization, "Bearer " + snsToken);
});

test("non-SNS pages prefer the canonical project session key", async () => {
  const legacyToken = jwt({ exp: Math.floor(Date.now() / 1000) + 1800 });
  const snsToken = jwt({ exp: Math.floor(Date.now() / 1000) + 7200 });
  const { requests } = await runGuard({
    "sb-cprvpphlfpmiegjiutjn-auth-token": storedSession(legacyToken),
    "sb-kurolab-auth-token": storedSession(snsToken)
  }, "/games/");
  assert.equal(requests.length, 1);
  assert.equal(requests[0].options.headers.Authorization, "Bearer " + legacyToken);
});

test("suspension guard checks at a reduced one-minute interval", async () => {
  const token = jwt({ exp: Math.floor(Date.now() / 1000) + 3600 });
  const { intervalDelay } = await runGuard({
    "sb-kurolab-auth-token": storedSession(token)
  });
  assert.equal(intervalDelay, 60000);
});
