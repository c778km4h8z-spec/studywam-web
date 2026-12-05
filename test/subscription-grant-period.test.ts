import test from "node:test";
import assert from "node:assert/strict";
import { grantedSubscriptionPeriod } from "../shared/billing.ts";

test("新订阅：30 天从开通时间起算，审核等待不算", () => {
  assert.deepEqual(grantedSubscriptionPeriod({
    paymentKind: "new", activatedAt: "2026-09-03T12:00:00.000Z", orderCreatedAt: "2026-08-31T23:30:00.000Z", currentPeriodActive: false,
  }), { startedAt: "2026-09-03T12:00:00.000Z", endsAt: "2026-10-03T12:00:00.000Z" });
});

test("升级：下单时剩下的天数从开通起算，等待审核的天数补回", () => {
  assert.deepEqual(grantedSubscriptionPeriod({
    paymentKind: "upgrade", activatedAt: "2026-09-12T00:00:00.000Z", orderCreatedAt: "2026-09-10T00:00:00.000Z",
    currentPeriodActive: true, currentPeriodStartedAt: "2026-09-01T00:00:00.000Z", currentPeriodEndsAt: "2026-10-01T00:00:00.000Z",
  }), { startedAt: "2026-09-01T00:00:00.000Z", endsAt: "2026-10-03T00:00:00.000Z" });
});

test("升级：原套餐在审核前到期，仍给足下单时剩下的天数", () => {
  assert.deepEqual(grantedSubscriptionPeriod({
    paymentKind: "upgrade", activatedAt: "2026-10-03T00:00:00.000Z", orderCreatedAt: "2026-09-29T00:00:00.000Z",
    currentPeriodActive: false, currentPeriodStartedAt: "2026-09-01T00:00:00.000Z", currentPeriodEndsAt: "2026-10-01T00:00:00.000Z",
  }), { startedAt: "2026-10-03T00:00:00.000Z", endsAt: "2026-10-05T00:00:00.000Z" });
});

test("新订单遇到仍在周期内的套餐：周期保持不变", () => {
  assert.deepEqual(grantedSubscriptionPeriod({
    paymentKind: "new", activatedAt: "2026-09-12T00:00:00.000Z", orderCreatedAt: "2026-09-10T00:00:00.000Z",
    currentPeriodActive: true, currentPeriodStartedAt: "2026-09-01T00:00:00.000Z", currentPeriodEndsAt: "2026-10-01T00:00:00.000Z",
  }), { startedAt: "2026-09-01T00:00:00.000Z", endsAt: "2026-10-01T00:00:00.000Z" });
});
