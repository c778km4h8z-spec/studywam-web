import test from "node:test";
import assert from "node:assert/strict";
import {
  MODEL_CATALOG,
  PLAN_CATALOG,
  addSubscriptionPeriod,
  modelAllowedForPlan,
  maxImagesPerTurnForPlan,
  DEFAULT_FREE_QUOTA,
  FREE_SLIDING_WINDOW_HOURS,
  SUBSCRIPTION_PERIOD_DAYS,
  upgradeAmountCents,
} from "../shared/billing.ts";

test("四档套餐的额度、统一 AI 入口和图片权限符合产品规则", () => {
  assert.equal(PLAN_CATALOG.free.quotaLimit, 20);
  assert.equal(PLAN_CATALOG.plus.quotaLimit, 200);
  assert.equal(PLAN_CATALOG.pro.quotaLimit, 400);
  assert.equal(PLAN_CATALOG.max.quotaLimit, 3000);
  assert.equal(DEFAULT_FREE_QUOTA, 20);
  assert.equal(FREE_SLIDING_WINDOW_HOURS, 5);
  assert.deepEqual(PLAN_CATALOG.free.allowedModels, ["default"]);
  assert.deepEqual(PLAN_CATALOG.pro.allowedModels, ["default"]);
  assert.deepEqual(PLAN_CATALOG.max.allowedModels, ["default"]);
  for (const plan of Object.values(PLAN_CATALOG)) {
    assert.equal(plan.features.batchCheck, true, `${plan.key} 应开放核心 AI 找错`);
  }
  assert.equal(PLAN_CATALOG.free.canUploadImages, true);
  assert.equal(PLAN_CATALOG.free.wrongBookImageCloud, false);
  assert.equal(PLAN_CATALOG.free.cloudBackup, true, "Text cloud sync is free (2026-10-17)");
  assert.equal(PLAN_CATALOG.free.wrongBookImageCloud, false, "Free pictures stay on the device");
  assert.equal(maxImagesPerTurnForPlan("free"), 3);
  assert.equal(maxImagesPerTurnForPlan("plus"), 4);
  assert.equal(PLAN_CATALOG.plus.canUploadImages, true);
  assert.equal(PLAN_CATALOG.plus.wrongBookImageCloud, false);
  assert.equal(PLAN_CATALOG.plus.cloudBackup, true);
  assert.equal(PLAN_CATALOG.pro.wrongBookImageCloud, true);
  assert.equal(PLAN_CATALOG.max.wrongBookImageCloud, true);
  assert.equal(PLAN_CATALOG.pro.cloudBackup, true);
  assert.equal(PLAN_CATALOG.max.cloudBackup, true);
  assert.equal(PLAN_CATALOG.lifetime.wrongBookImageCloud, true);
  assert.equal(PLAN_CATALOG.lifetime.cloudBackup, true);
  assert.equal(modelAllowedForPlan("pro", "default"), true);
  assert.equal(modelAllowedForPlan("max", "default"), true);
  assert.equal(PLAN_CATALOG.plus.features.aiCardGeneration, false);
  assert.equal(PLAN_CATALOG.pro.features.aiCardGeneration, true);
  assert.equal(PLAN_CATALOG.pro.features.weakKnowledgeAnalysis, false);
  assert.equal(PLAN_CATALOG.max.features.weakKnowledgeAnalysis, true);
});

test("Free 的核心 AI 找错与长期权益保持清晰边界", () => {
  const free = PLAN_CATALOG.free;
  assert.equal(free.features.batchCheck, true);
  assert.equal(free.features.wrongBook, false);
  assert.equal(free.features.flashcards, false);
  assert.equal(free.features.explain, false);
  assert.equal(free.features.cloudBackup, true);
  assert.equal(free.features.weakKnowledgeAnalysis, false);
  assert.equal(free.features.longTermReport, false);
  assert.equal(free.features.batchWrongBookAnalysis, false);
  assert.equal(free.features.reviewPlanGeneration, false);
  assert.equal(free.wrongBookImageCloud, false);
});

test("活跃模型目录只保留统一 AI 入口，不再包含旧模型倍率", () => {
  assert.deepEqual(Object.keys(MODEL_CATALOG), ["default"]);
  assert.equal(upgradeAmountCents("plus", "pro"), 1000);
  assert.equal(upgradeAmountCents("plus", "max"), 4000);
  assert.equal(upgradeAmountCents("pro", "max"), 3000);
  assert.equal(MODEL_CATALOG.default.label, "统一 AI");
  for (const plan of Object.values(PLAN_CATALOG)) {
    assert.deepEqual(plan.allowedModels, ["default"]);
  }
});

test("订阅周期使用固定 30×24 小时，不受自然月长度影响", () => {
  const startedAt = new Date("2026-08-31T23:30:00.000Z");
  assert.equal(SUBSCRIPTION_PERIOD_DAYS, 30);
  assert.equal(addSubscriptionPeriod(startedAt).toISOString(), "2026-09-30T23:30:00.000Z");
});

test("套餐 / 加油包 / 模型查表只认自己的键，原型上的名字不能通过", async () => {
  const { normalizePlanKey, normalizeTopupKey, normalizeModelKey, planForKey, topupForKey } = await import("../shared/billing.ts");
  const { maxInsightCost } = await import("../shared/maxLearningInsights.ts");
  for (const key of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
    assert.equal(normalizePlanKey(key), "free");
    assert.equal(planForKey(key).key, "free");
    assert.equal(normalizeTopupKey(key), null);
    assert.equal(topupForKey(key), null);
    assert.equal(normalizeModelKey(key), "default");
    assert.equal(maxInsightCost(key), 0);
  }
});
