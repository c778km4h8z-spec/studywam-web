import test from "node:test";
import assert from "node:assert/strict";
import { planForKey, SUBSCRIPTION_PERIOD_DAYS } from "../shared/billing.ts";
import {
  isMaxGiftEligible, maxGiftPhase, prepareMaxGiftClaim, resumePausedSubscription, scheduleAfterMaxGift,
  type MaxGiftClaim, type MonthlySubscriptionSnapshot,
} from "../shared/maxGift.ts";

const eligible = { hasActivePaidSubscription: false, freeQuotaLimit: 20, netConsumedFreeCredits: 20 };
const day = 86_400_000;
const now = new Date("2026-09-27T03:45:12.123Z");
const at = (days: number) => new Date(now.getTime() + days * day).toISOString();
const paid: MonthlySubscriptionSnapshot = {
  planKey: "pro", periodStartedAt: at(-20), periodEndsAt: at(10),
  quotaLimit: 400, quotaUsed: 123, usedCount: 27, modelUsage: { default: 123 },
  subscriptionOrderId: "original-order",
};
function claim(subscription: MonthlySubscriptionSnapshot | null = null): MaxGiftClaim {
  const result = prepareMaxGiftClaim({
    userId: "owner", now, existingClaim: null, permanentAccess: false, eligibility: eligible, subscription,
  });
  assert.equal(result.status, "created");
  assert.ok(result.claim);
  return result.claim;
}

test("new and existing free accounts receive the normal full Max month", () => {
  const gift = claim();
  assert.equal(gift.quotaLimit, planForKey("max").quotaLimit);
  assert.equal(gift.planKey, "max");
  assert.equal(gift.claimedAt, now.toISOString());
  assert.equal(gift.endsAt, at(SUBSCRIPTION_PERIOD_DAYS));
  assert.equal(gift.paused, null);
  assert.deepEqual(scheduleAfterMaxGift(gift, []), []);
});

test("Plus, Pro and Max retain exact remaining time and consumption independently", () => {
  for (const planKey of ["plus", "pro", "max"] as const) {
    const subscription = { ...paid, planKey, quotaLimit: planForKey(planKey).quotaLimit! };
    const gift = claim(subscription);
    assert.equal(gift.quotaLimit, 3000);
    assert.equal(gift.paused?.remainingMilliseconds, 10 * day);
    assert.deepEqual(gift.paused?.subscription, subscription);
    const [resumed] = scheduleAfterMaxGift(gift, []);
    assert.deepEqual(resumed.subscription, {
      ...subscription, periodStartedAt: at(30), periodEndsAt: at(40),
    });
    assert.equal(resumed.subscription.quotaLimit - resumed.subscription.quotaUsed,
      subscription.quotaLimit - 123);
  }
});

test("paid expiry at or before claim creates no stale paused entitlement", () => {
  for (const days of [0, -1]) {
    assert.equal(claim({ ...paid, periodEndsAt: at(days) }).paused, null);
  }
});

test("claim replay never renews the gift, even long after it expires", () => {
  const existing = claim(paid);
  const replay = prepareMaxGiftClaim({
    userId: "owner", now: new Date(at(100)), existingClaim: existing,
    permanentAccess: false, eligibility: eligible, subscription: null,
  });
  assert.equal(replay.status, "already_claimed");
  assert.deepEqual(replay.claim, existing);
});

test("permanent access is never downgraded or marked as having claimed", () => {
  assert.deepEqual(prepareMaxGiftClaim({
    userId: "owner", now, existingClaim: null, permanentAccess: true, eligibility: eligible, subscription: null,
  }), { status: "permanent_access", claim: null });
});

test("gift phase uses exact boundaries and does not depend on a later login", () => {
  const gift = claim(paid);
  assert.equal(maxGiftPhase(gift, new Date(now.getTime() - 1)), "not_started");
  assert.equal(maxGiftPhase(gift, now), "active");
  assert.equal(maxGiftPhase(gift, new Date(Date.parse(gift.endsAt) - 1)), "active");
  assert.equal(maxGiftPhase(gift, new Date(gift.endsAt)), "ended");
  assert.equal(maxGiftPhase(gift, new Date(at(80))), "ended");
  assert.equal(scheduleAfterMaxGift(gift, [
    { orderId: "next", planKey: "max", quotaLimit: 3000 },
  ])[1].subscription.periodEndsAt, at(70));
});

test("purchases follow frozen Pro and each retain a full independent month", () => {
  const schedule = scheduleAfterMaxGift(claim(paid), [
    { orderId: "max-order", planKey: "max", quotaLimit: 3000 },
    { orderId: "renew-order", planKey: "max", quotaLimit: 3000 },
  ]);
  assert.deepEqual(schedule.map(({ source, subscription: s }) => [
    source, s.planKey, s.periodStartedAt, s.periodEndsAt, s.quotaLimit, s.quotaUsed,
  ]), [
    ["paused", "pro", at(30), at(40), 400, 123],
    ["purchase", "max", at(40), at(70), 3000, 0],
    ["purchase", "max", at(70), at(100), 3000, 0],
  ]);
});

test("free accounts start purchased plans immediately after the gift", () => {
  const [first] = scheduleAfterMaxGift(claim(), [
    { orderId: "first-order", planKey: "plus", quotaLimit: 200 },
  ]);
  assert.equal(first.subscription.periodStartedAt, at(30));
  assert.equal(first.subscription.periodEndsAt, at(60));
  assert.equal(first.subscription.subscriptionOrderId, "first-order");
});

test("duplicate purchase IDs cannot silently grant two paid terms", () => {
  const purchase = { orderId: "one", planKey: "max" as const, quotaLimit: 3000 };
  assert.throws(() => scheduleAfterMaxGift(claim(), [purchase, purchase]),
    /invalid_gift_purchase_order/);
  assert.throws(() => scheduleAfterMaxGift(claim(paid), [
    { ...purchase, orderId: paid.subscriptionOrderId! },
  ]), /invalid_gift_purchase_order/);
});

test("snapshots and projected schedules do not mutate their source balances", () => {
  const original = structuredClone(paid);
  const gift = claim(original);
  original.modelUsage.default = 999;
  assert.equal(gift.paused?.subscription.modelUsage.default, 123);
  const [resumed] = scheduleAfterMaxGift(gift, []);
  resumed.subscription.modelUsage.default = 999;
  assert.equal(gift.paused?.subscription.modelUsage.default, 123);
  assert.equal(gift.paused?.subscription.periodEndsAt, at(10));
});

test("partial days and exhausted quotas survive pausing without rounding or reset", () => {
  const gift = claim({ ...paid, periodEndsAt: at(0.125), quotaUsed: 401 });
  assert.equal(gift.paused?.remainingMilliseconds, 3 * 60 * 60 * 1000);
  const [resumed] = scheduleAfterMaxGift(gift, []);
  assert.equal(resumed.subscription.periodEndsAt, at(30.125));
  assert.equal(resumed.subscription.quotaUsed, 401);
});

test("invalid identity, time and counters fail instead of fabricating entitlement", () => {
  const input = { userId: "owner", now, existingClaim: null, permanentAccess: false, eligibility: eligible, subscription: paid };
  assert.throws(() => prepareMaxGiftClaim({ ...input, userId: " " }), /gift_user_required/);
  assert.throws(() => prepareMaxGiftClaim({ ...input, userId: "other", existingClaim: claim() }), /gift_account_mismatch/);
  assert.throws(() => prepareMaxGiftClaim({ ...input, now: new Date(NaN) }), /invalid_gift_timestamp/);
  assert.throws(() => claim({ ...paid, periodStartedAt: at(1) }), /invalid_gift_subscription_period/);
  for (const quotaUsed of [-1, NaN, Infinity, 0.5]) {
    assert.throws(() => claim({ ...paid, quotaUsed }), /invalid_gift_counter/);
  }
  assert.throws(() => resumePausedSubscription({ subscription: paid, remainingMilliseconds: 0 }, at(30)), /empty_paused_subscription/);
});

test("month-end and leap-year claims always use the existing 30-day definition", () => {
  for (const date of ["2026-01-31T00:00:00Z", "2028-02-29T00:00:00Z"]) {
    const result = prepareMaxGiftClaim({
      userId: "owner", now: new Date(date), existingClaim: null,
      permanentAccess: false, eligibility: eligible, subscription: null,
    });
    assert.ok(result.claim);
    assert.equal(Date.parse(result.claim.endsAt) - Date.parse(date), 30 * day);
  }
});


test("usage eligibility is mandatory and rejection does not consume the claim", () => {
  const input = {
    userId: "owner", now, existingClaim: null, permanentAccess: false,
    subscription: null, eligibility: { ...eligible, netConsumedFreeCredits: 19 },
  };
  assert.deepEqual(prepareMaxGiftClaim(input), { status: "not_eligible", claim: null });
  assert.equal(prepareMaxGiftClaim({ ...input, eligibility: eligible }).status, "created");
  const existing = claim();
  assert.equal(prepareMaxGiftClaim({ ...input, existingClaim: existing }).status, "already_claimed");
});


test("free users exhaust their actual free quota while paid subscribers qualify directly", () => {
  assert.equal(isMaxGiftEligible({ ...eligible, netConsumedFreeCredits: 19 }), false);
  assert.equal(isMaxGiftEligible(eligible), true);
  assert.equal(isMaxGiftEligible({ ...eligible, hasActivePaidSubscription: true, netConsumedFreeCredits: 0 }), true);
  assert.equal(prepareMaxGiftClaim({
    userId: "paid-owner", now, existingClaim: null, permanentAccess: false,
    eligibility: { ...eligible, hasActivePaidSubscription: true, netConsumedFreeCredits: 0 },
    subscription: paid,
  }).status, "created");
  assert.equal(isMaxGiftEligible({ ...eligible, freeQuotaLimit: 30 }), false);
  assert.throws(() => isMaxGiftEligible({ ...eligible, freeQuotaLimit: 0 }), /invalid_free_gift_threshold/);
  assert.throws(() => isMaxGiftEligible({ ...eligible, netConsumedFreeCredits: -1 }), /invalid_gift_counter/);
});
