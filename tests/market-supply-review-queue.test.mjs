import assert from "node:assert/strict";
import { test } from "node:test";
import {
  parseModelObject,
  normalizeProductAiDecision
} from "../market-supply-review-queue.js";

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


test("telecom AI cost estimates are constrained to the sector-specific marginal-cost range", () => {
  const input = {
    model: "subscription",
    segment: "communication",
    price: 900,
    unlimitedRequested: false,
    costProfile: {
      model: "subscription",
      segment: "communication",
      minUnitCost: 55.8,
      targetUnitCost: 111.6,
      maxUnitCost: 223.2
    }
  };
  const decision = normalizeProductAiDecision({
    unitCost: 780,
    quality: 4,
    costConfidence: 92,
    metricsReason: "通信サービスの原価を評価しました。"
  }, input);
  assert.equal(decision.unitCost, 223.2);
  assert.deepEqual(decision.costRange, { min: 55.8, target: 111.6, max: 223.2 });
  assert.equal(decision.costConfidence, 92);
  assert.match(decision.metricsReason, /業種別の変動原価レンジ/);
});

test("AI cost estimates below the profile are lifted to its lower bound", () => {
  const decision = normalizeProductAiDecision({
    unitCost: 0,
    quality: 3,
    metricsReason: "サービスの原価を評価しました。"
  }, {
    model: "subscription",
    segment: "communication",
    price: 900,
    costProfile: { minUnitCost: 55.8, targetUnitCost: 111.6, maxUnitCost: 223.2 }
  });
  assert.equal(decision.unitCost, 55.8);
});
