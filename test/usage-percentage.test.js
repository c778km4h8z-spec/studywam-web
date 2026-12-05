import test from "node:test";
import assert from "node:assert/strict";
import {
  formatRemainingPercentage,
  remainingPercentage,
  topupRemainingPercentage,
} from "../shared/usagePercentage.ts";
import { resolveEffectiveEntitlement } from "../shared/effectiveEntitlement.ts";
import { maxInsightEstimatedPercent } from "../shared/maxLearningInsights.ts";
import { PLAN_CATALOG } from "../shared/billing.ts";

test("百分比封顶、低于 1%、归零和不限语义稳定", () => {
  assert.equal(remainingPercentage(250, 200), 100);
  assert.equal(formatRemainingPercentage(remainingPercentage(1, 1000)), "<1%");
  assert.equal(formatRemainingPercentage(remainingPercentage(0, 1000)), "0%");
  assert.equal(formatRemainingPercentage(remainingPercentage(null, null), "不限"), "不限");
  assert.equal(topupRemainingPercentage(70, 50), 100);
  assert.equal(topupRemainingPercentage(0, 0), null);
});

test("Max 洞察预估百分比使用 catalog 中的额度基线", () => {
  assert.equal(maxInsightEstimatedPercent("weak_knowledge"), 4 / PLAN_CATALOG.max.quotaLimit * 100);
});

test("周期额度未归零时额外用量保持 100%，归零后独立下降", () => {
  const active = resolveEffectiveEntitlement({
    plan_key: "max", quota_limit: 3000, quota_used: 510,
    topup_balance: 60, topup_granted: 100,
    period_ends_at: "2099-01-01T00:00:00.000Z",
  });
  assert.equal(active.remainingPercent, 83);
  assert.equal(active.topupRemainingPercent, 100);

  const topup = resolveEffectiveEntitlement({
    plan_key: "max", quota_limit: 3000, quota_used: 3000,
    topup_balance: 60, topup_granted: 100,
    period_ends_at: "2099-01-01T00:00:00.000Z",
  });
  assert.equal(topup.remainingPercent, 0);
  assert.equal(topup.topupRemainingPercent, 60);

  const withoutTopup = resolveEffectiveEntitlement({
    plan_key: "max", quota_limit: 3000, quota_used: 510,
    topup_balance: 0, topup_granted: 0,
    period_ends_at: "2099-01-01T00:00:00.000Z",
  });
  assert.equal(withoutTopup.topupRemainingPercent, null);
});
