import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("KUROADMIN alias hostname is allowed by Turnstile origin and hostname validation", async () => {
  const worker = await readFile(new URL("../worker.js", import.meta.url), "utf8");
  assert.match(
    worker,
    /const allowedOrigins=new Set\(\["https:\/\/kurolab\.cc\.cd","https:\/\/www\.kurolab\.cc\.cd","https:\/\/admin\.kurolab\.cc\.cd"\]\);/
  );
  assert.match(
    worker,
    /const expectedHostnames=new Set\(\["kurolab\.cc\.cd","www\.kurolab\.cc\.cd","admin\.kurolab\.cc\.cd"\]\);/
  );
});

test("KUROADMIN hostname root redirects to the operations console", async () => {
  const worker = await readFile(new URL("../worker.js", import.meta.url), "utf8");
  assert.match(
    worker,
    /url\.hostname === "admin\.kurolab\.cc\.cd" &&\s*\(url\.pathname === "\/" \|\| url\.pathname === "\/index\.html"\)/
  );
  assert.match(worker, /"Location": "\/admin\/\?product=ops"/);
});
