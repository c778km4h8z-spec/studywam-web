import test from "node:test";
import assert from "node:assert/strict";
import {
  evaluateEffectiveAccess,
  featureEnabled,
  quotaAllowsWeight,
  resolveEffectiveEntitlement,
} from "../shared/effectiveEntitlement.ts";

const NOW = new Date("2026-09-10T00:00:00.000Z");

function entitlement(planKey = "free", overrides = {}) {
  return {
    plan_key: planKey,
    unlocked: false,
    quota_limit: planKey === "free" ? 20 : undefined,
    quota_used: 0,
    topup_balance: 0,
    period_ends_at: planKey === "free" ? null : "2026-10-10T00:00:00.000Z",
    ...overrides,
  };
}

function pending(planKey, overrides = {}) {
  return {
    order_id: `order-${planKey}`,
    status: "pending_review",
    payment_kind: "new",
    advance_tier: "new",
    plan_key: planKey,
    expires_at: "2026-09-11T00:00:00.000Z",
    ...overrides,
  };
}

test("普通 Free 开放核心 AI 做题与找错，feature access 与 quota access 分开", () => {
  const result = resolveEffectiveEntitlement(entitlement("free", { quota_used: 19 }), null, { now: NOW });

  assert.equal(result.basePlanKey, "free");
  assert.equal(result.effectivePlanKey, "free");
  assert.equal(result.pendingAdvanceApplied, false);
  assert.equal(featureEnabled(result, "solve"), true);
  assert.equal(featureEnabled(result, "batchCheck"), true);
  assert.equal(featureEnabled(result, "wrongBook"), false);
  assert.equal(featureEnabled(result, "explain"), false);
  assert.equal(result.modelAvailability.default.selectable, true);
  assert.deepEqual(Object.keys(result.modelAvailability), ["default"]);
  assert.equal(result.remaining, 1);
  assert.equal(result.quotaBasis, "stored_quota_limit");
  assert.equal(quotaAllowsWeight(result, 1), true);
  assert.equal(quotaAllowsWeight(result, 2), false);
});

test("正式 Plus/Pro/Max/永久权益使用正式套餐权限", () => {
  const plus = resolveEffectiveEntitlement(entitlement("plus"), null, { now: NOW });
  const pro = resolveEffectiveEntitlement(entitlement("pro"), null, { now: NOW });
  const max = resolveEffectiveEntitlement(entitlement("max"), null, { now: NOW });
  const lifetime = resolveEffectiveEntitlement(entitlement("max", { unlocked: true }), null, { now: NOW });

  assert.deepEqual(plus.allowedModels, ["default"]);
  assert.equal(plus.features.cloudBackup, true);
  assert.equal(plus.canStoreWrongBookImages, false);
  assert.deepEqual(Object.keys(pro.modelAvailability), ["default"]);
  assert.equal(pro.canStoreWrongBookImages, true);
  assert.deepEqual(max.selectableModels, ["default"]);
  assert.equal(max.canStoreWrongBookImages, true);
  assert.equal(lifetime.effectivePlanKey, "lifetime");
  assert.equal(lifetime.quota.limit, null);
  assert.deepEqual(lifetime.selectableModels, ["default"]);
  assert.equal(lifetime.canStoreWrongBookImages, true);
});

test("pending Plus/Pro/Max 只把目标套餐作为 effective entitlement，额度仍读真实行", () => {
  const plus = resolveEffectiveEntitlement(
    entitlement("free", { quota_limit: 13, quota_used: 2 }),
    pending("plus"),
    { now: NOW },
  );
  const pro = resolveEffectiveEntitlement(
    entitlement("free", { quota_limit: 13, quota_used: 2 }),
    pending("pro"),
    { now: NOW },
  );
  const max = resolveEffectiveEntitlement(
    entitlement("free", { quota_limit: 13, quota_used: 2 }),
    pending("max"),
    { now: NOW },
  );

  assert.equal(plus.effectivePlanKey, "plus");
  assert.equal(plus.features.flashcards, true);
  assert.equal(plus.quotaLimit, 13);
  assert.equal(plus.quotaBasis, "stored_quota_limit");
  assert.equal(plus.remaining, 11);
  assert.deepEqual(Object.keys(pro.modelAvailability), ["default"]);
  assert.deepEqual(Object.keys(max.modelAvailability), ["default"]);
  assert.equal(evaluateEffectiveAccess(max, "fable").modelKey, "default");
  assert.equal(max.canStoreWrongBookImages, true);
});

test("pending Max 也不能重新开放旧模型选择入口", () => {
  const withoutTopup = resolveEffectiveEntitlement(
    entitlement("free", { quota_limit: 13, quota_used: 0 }),
    pending("max"),
    { now: NOW },
  );
  const withTopup = resolveEffectiveEntitlement(
    entitlement("free", { quota_limit: 13, quota_used: 0, topup_balance: 20 }),
    pending("max"),
    { now: NOW },
  );

  assert.equal(withoutTopup.quotaLimit, 13);
  assert.deepEqual(Object.keys(withoutTopup.modelAvailability), ["default"]);
  assert.equal(withoutTopup.topupBalance, 0);
  assert.deepEqual(Object.keys(withTopup.modelAvailability), ["default"]);
  assert.equal(evaluateEffectiveAccess(withTopup, "fable").modelKey, "default");
});

test("审核完成、reject、cancel 都不会残留 pending 临时权限", () => {
  const activated = resolveEffectiveEntitlement(
    entitlement("pro", { quota_limit: 300 }),
    pending("max"),
    { now: NOW },
  );
  const rejected = resolveEffectiveEntitlement(
    entitlement("free", { quota_limit: 20 }),
    pending("pro", { status: "rejected" }),
    { now: NOW },
  );
  const cancelled = resolveEffectiveEntitlement(
    entitlement("free", { quota_limit: 20 }),
    null,
    { now: NOW },
  );

  assert.equal(activated.basePlanKey, "pro");
  assert.equal(activated.effectivePlanKey, "pro");
  assert.equal(activated.pendingAdvanceApplied, false);
  assert.deepEqual(Object.keys(activated.modelAvailability), ["default"]);
  assert.equal(rejected.effectivePlanKey, "free");
  assert.equal(rejected.features.flashcards, false);
  assert.equal(cancelled.effectivePlanKey, "free");
  assert.equal(cancelled.canStoreWrongBookImages, false);
});

test("过期正式套餐回到 Free，不能被旧的 paid row 继续当作有效权益", () => {
  const result = resolveEffectiveEntitlement(
    entitlement("pro", {
      quota_limit: 300,
      quota_used: 299,
      period_ends_at: "2026-09-09T23:59:59.000Z",
    }),
    null,
    { now: NOW },
  );

  assert.equal(result.basePlanKey, "free");
  assert.equal(result.effectivePlanKey, "free");
  assert.equal(result.periodExpired, true);
  assert.equal(result.quotaLimit, 20);
  assert.equal(result.quotaUsed, 0);
  assert.equal(result.features.explain, false);
});

test("过期或缺少 expiry 的 pending_review 不能继续覆盖套餐和临时模型权限", () => {
  const row = entitlement("free", {
    quota_limit: 13,
    quota_used: 1,
    advance_model_access: true,
  });
  const expired = resolveEffectiveEntitlement(
    row,
    pending("max", { expires_at: "2026-09-09T23:59:59.000Z" }),
    { now: NOW },
  );
  const missingExpiry = resolveEffectiveEntitlement(
    row,
    pending("max", { expires_at: undefined }),
    { now: NOW },
  );

  for (const result of [expired, missingExpiry]) {
    assert.equal(result.effectivePlanKey, "free");
    assert.equal(result.pendingAdvanceApplied, false);
    assert.equal(result.legacyAdvanceModelAccess, false);
    assert.equal(result.features.explain, false);
    assert.deepEqual(Object.keys(result.modelAvailability), ["default"]);
  }
});
