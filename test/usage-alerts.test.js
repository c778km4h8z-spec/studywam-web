import test from "node:test";
import assert from "node:assert/strict";
import { evaluateQuotaAlert } from "../src/usageAlerts.ts";

class MemoryStorage {
  constructor() {
    this.values = new Map();
  }

  getItem(key) {
    return this.values.get(key) || null;
  }

  setItem(key, value) {
    this.values.set(key, String(value));
  }
}

function entitlement(quotaUsed, periodStartedAt = "2026-09-01T12:00:00.000Z") {
  return {
    planKey: "plus",
    quotaLimit: 100,
    quotaUsed,
    remaining: Math.max(0, 100 - quotaUsed),
    periodStartedAt,
    periodEndsAt: "2026-10-01T12:00:00.000Z",
  };
}

test("80%、90%、95% 节点每个周期各提醒一次，并按新周期重置", () => {
  const storage = new MemoryStorage();

  assert.equal(evaluateQuotaAlert("user-1", entitlement(79), storage), null);
  assert.equal(evaluateQuotaAlert("user-1", entitlement(80), storage).threshold, 80);
  assert.equal(evaluateQuotaAlert("user-1", entitlement(85), storage), null);
  assert.equal(evaluateQuotaAlert("user-1", entitlement(90), storage).threshold, 90);
  assert.equal(evaluateQuotaAlert("user-1", entitlement(95), storage).threshold, 95);
  assert.equal(evaluateQuotaAlert("user-1", entitlement(99), storage), null);

  const nextPeriod = entitlement(80, "2026-10-01T12:00:00.000Z");
  nextPeriod.periodEndsAt = "2026-10-31T12:00:00.000Z";
  assert.equal(evaluateQuotaAlert("user-1", nextPeriod, storage).threshold, 80);
});

test("预支期间不触发普通额度提醒", () => {
  const storage = new MemoryStorage();
  assert.equal(
    evaluateQuotaAlert("user-1", { ...entitlement(95), pendingAdvance: { remaining: 1 } }, storage),
    null
  );
});
