import assert from "node:assert/strict";
import { test } from "node:test";
import { parseModelObject } from "../market-supply-review-queue.js";

const expected = {
  unitCost: 1200,
  quality: 4,
  metricsReason: "高品質のクラウドサービス",
  supplyDecision: "not_requested",
  supplyConfidence: 80,
  supplyReason: "需要が高い"
};

test("accepts Workers AI JSON mode object responses", () => {
  assert.deepEqual(parseModelObject({ response: expected }), expected);
});

test("accepts Workers AI chat completion content strings", () => {
  assert.deepEqual(
    parseModelObject({ choices: [{ message: { content: JSON.stringify(expected) } }] }),
    expected
  );
});

test("accepts JSON embedded in a text response", () => {
  assert.deepEqual(parseModelObject("判定結果: " + JSON.stringify(expected)), expected);
});

test("rejects responses without a JSON object", () => {
  assert.throws(() => parseModelObject({ response: "判定結果がありません" }), /JSONがありません/);
});
