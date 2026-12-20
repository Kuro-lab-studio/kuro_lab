import test from "node:test";
import assert from "node:assert/strict";
import { createKuro500Response } from "../http-error-page.js";

test("500 document requests show the shared HTTP Cat error page", async () => {
  const request = new Request("https://kurolab.cc.cd/market/", {
    headers: { Accept: "text/html,application/xhtml+xml" }
  });
  const response = createKuro500Response(request);
  const body = await response.text();

  assert.equal(response.status, 500);
  assert.match(response.headers.get("content-type") || "", /^text\/html/i);
  assert.equal(response.headers.get("cache-control"), "no-store, no-cache, must-revalidate, max-age=0");
  assert.equal(response.headers.get("x-kuro-error-code"), "500");
  assert.match(body, /https:\/\/http\.cat\/500/);
  assert.match(body, /サーバー内部でエラーが発生しました/);
  assert.match(body, /もう一度読み込む/);
});

test("API requests keep a JSON error response even if HTML is accepted", async () => {
  const request = new Request("https://kurolab.cc.cd/api/kuro-market/state", {
    headers: { Accept: "text/html,application/json" }
  });
  const response = createKuro500Response(request);
  const body = await response.json();

  assert.equal(response.status, 500);
  assert.match(response.headers.get("content-type") || "", /^application\/json/i);
  assert.equal(body.ok, false);
  assert.equal(body.error, "internal_server_error");
  assert.equal(body.status, 500);
});

test("HEAD document requests return headers without a response body", async () => {
  const request = new Request("https://kurolab.cc.cd/", {
    method: "HEAD",
    headers: { Accept: "text/html" }
  });
  const response = createKuro500Response(request);

  assert.equal(response.status, 500);
  assert.match(response.headers.get("content-type") || "", /^text\/html/i);
  assert.equal(await response.text(), "");
});
