import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const adminPage = await readFile(new URL("../admin/index.html", import.meta.url), "utf8");
const adminHub = await readFile(new URL("../admin-center/index.html", import.meta.url), "utf8");

test("KUROADMIN opens the shared operations console by default", () => {
  assert.match(
    adminPage,
    /const requestedProduct=new URLSearchParams\(window\.location\.search\)\.get\("product"\);\s*let activeProduct=\["lab","sns","ops"\]\.includes\(requestedProduct\)\?requestedProduct:"ops";/
  );
});

test("KUROADMIN keeps the selected management area in the URL", () => {
  assert.match(adminPage, /productUrl\.searchParams\.set\("product",activeProduct\)/);
  assert.match(adminPage, /window\.history\.replaceState\(null,"",productUrl\.pathname\+productUrl\.search\+productUrl\.hash\)/);
});

test("Admin Center exposes distinct operations, SNS, and Lab entry points", () => {
  assert.match(adminHub, /href="\/admin\/\?product=ops"/);
  assert.match(adminHub, /href="\/admin\/\?product=sns"/);
  assert.match(adminHub, /href="\/admin\/\?product=lab"/);
});

test("KUROADMIN keeps the server-side administrator access gates", () => {
  assert.match(adminPage, /KuroSecurityGate\.verify\(db,"admin"\)/);
  assert.match(adminPage, /\/api\/kurogame-admin\/admin-check/);
});
