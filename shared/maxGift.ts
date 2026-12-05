import { addSubscriptionPeriod, planForKey } from "./billing.ts";

export type MonthlyPlanKey = "plus" | "pro" | "max";

/** A validated, authoritative snapshot; never accept this from a browser. */
export interface MonthlySubscriptionSnapshot {
  planKey: MonthlyPlanKey;
  periodStartedAt: string;
  periodEndsAt: string;
  quotaLimit: number;
  quotaUsed: number;
  usedCount: number;
  modelUsage: Record<string, number>;
  subscriptionOrderId: string | null;
}

export interface PausedSubscription {
  remainingMilliseconds: number;
  subscription: MonthlySubscriptionSnapshot;
}

/** Top-ups are account balances, deliberately excluded from cycle snapshots. */
export interface MaxGiftClaim {
  userId: string;
  claimedAt: string;
  endsAt: string;
  planKey: "max";
  quotaLimit: number;
  paused: PausedSubscription | null;
}

export type MaxGiftDecision =
  | { status: "created"; claim: MaxGiftClaim }
  | { status: "already_claimed"; claim: MaxGiftClaim }
  | { status: "not_eligible"; claim: null }
  | { status: "permanent_access"; claim: null };

export interface MaxGiftEligibilityEvidence {
  /** Server-verified paid entitlement, not a temporary advance or gift. */
  hasActivePaidSubscription: boolean;
  freeQuotaLimit: number;
  /** Current free cycle's actual consumption, excluding released/refunded usage. */
  netConsumedFreeCredits: number;
}

function timestamp(value: string | Date): number {
  const result = new Date(value).getTime();
  if (!Number.isFinite(result)) throw new Error("invalid_gift_timestamp");
  return result;
}

function counter(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("invalid_gift_counter");
  return value;
}

export function isMaxGiftEligible(evidence: MaxGiftEligibilityEvidence): boolean {
  if (evidence.hasActivePaidSubscription === true) return true;
  const limit = counter(evidence.freeQuotaLimit);
  const consumed = counter(evidence.netConsumedFreeCredits);
  if (limit === 0) throw new Error("invalid_free_gift_threshold");
  return consumed >= limit;
}

function pauseSubscription(
  subscription: MonthlySubscriptionSnapshot | null,
  now: number,
): PausedSubscription | null {
  if (!subscription) return null;
  if (!["plus", "pro", "max"].includes(subscription.planKey)) {
    throw new Error("invalid_gift_subscription");
  }
  const start = timestamp(subscription.periodStartedAt);
  const end = timestamp(subscription.periodEndsAt);
  if (end <= start || start > now) throw new Error("invalid_gift_subscription_period");
  if (end <= now) return null;
  counter(subscription.quotaLimit);
  // An overdrawn cycle stays overdrawn when resumed; never erase consumption.
  counter(subscription.quotaUsed);
  counter(subscription.usedCount);
  for (const value of Object.values(subscription.modelUsage)) counter(value);
  return {
    remainingMilliseconds: end - now,
    subscription: structuredClone(subscription),
  };
}

/**
 * Pure policy only. A future claim RPC must lock the account, read its existing
 * claim, and persist this result atomically. This function is not authorization
 * or concurrency control, and does not reserve, refund, or consume any credits.
 */
export function prepareMaxGiftClaim({
  userId,
  now,
  existingClaim,
  permanentAccess,
  eligibility,
  subscription,
}: {
  userId: string;
  now: Date;
  existingClaim: MaxGiftClaim | null;
  permanentAccess: boolean;
  /** Never accept this evidence from the client. */
  eligibility: MaxGiftEligibilityEvidence;
  subscription: MonthlySubscriptionSnapshot | null;
}): MaxGiftDecision {
  if (!userId.trim()) throw new Error("gift_user_required");
  const nowMs = timestamp(now);
  if (existingClaim) {
    if (existingClaim.userId !== userId) throw new Error("gift_account_mismatch");
    return { status: "already_claimed", claim: structuredClone(existingClaim) };
  }
  // Never replace permanent access with a finite month or consume its claim.
  if (permanentAccess) return { status: "permanent_access", claim: null };
  if (!isMaxGiftEligible(eligibility)) return { status: "not_eligible", claim: null };
  const quotaLimit = planForKey("max").quotaLimit;
  if (quotaLimit === null) throw new Error("invalid_max_gift_catalog");
  return {
    status: "created",
    claim: {
      userId,
      claimedAt: new Date(nowMs).toISOString(),
      endsAt: addSubscriptionPeriod(now).toISOString(),
      planKey: "max",
      quotaLimit: counter(quotaLimit),
      paused: pauseSubscription(subscription, nowMs),
    },
  };
}

export function maxGiftPhase(claim: MaxGiftClaim, now: Date): "not_started" | "active" | "ended" {
  const nowMs = timestamp(now);
  const start = timestamp(claim.claimedAt);
  const end = timestamp(claim.endsAt);
  if (end <= start) throw new Error("invalid_gift_period");
  return nowMs < start ? "not_started" : nowMs < end ? "active" : "ended";
}

/**
 * Place frozen paid time after an explicitly chosen queue boundary. Callers
 * must pass the gift end, never the next login time. The complete queue is
 * assembled by scheduleAfterMaxGift.
 */
export function resumePausedSubscription(
  paused: PausedSubscription,
  resumesAt: string,
): MonthlySubscriptionSnapshot {
  const start = timestamp(resumesAt);
  const remaining = counter(paused.remainingMilliseconds);
  if (remaining === 0) throw new Error("empty_paused_subscription");
  return {
    ...structuredClone(paused.subscription),
    periodStartedAt: new Date(start).toISOString(),
    periodEndsAt: new Date(start + remaining).toISOString(),
  };
}

export interface GiftPeriodPurchase {
  orderId: string;
  planKey: MonthlyPlanKey;
  /** Persist the purchased allowance so later catalog edits cannot change it. */
  quotaLimit: number;
}

export interface ScheduledPaidSubscription {
  source: "paused" | "purchase";
  subscription: MonthlySubscriptionSnapshot;
}

/** Purchases must arrive in server-assigned fulfillment order, not client order. */
export function scheduleAfterMaxGift(
  claim: MaxGiftClaim,
  purchases: readonly GiftPeriodPurchase[],
): ScheduledPaidSubscription[] {
  maxGiftPhase(claim, new Date(claim.claimedAt));
  let startsAt = new Date(timestamp(claim.endsAt)).toISOString();
  const result: ScheduledPaidSubscription[] = [];
  if (claim.paused) {
    const subscription = resumePausedSubscription(claim.paused, startsAt);
    result.push({ source: "paused", subscription });
    startsAt = subscription.periodEndsAt;
  }
  const originalOrder = claim.paused?.subscription.subscriptionOrderId;
  const seen = new Set<string>(originalOrder ? [originalOrder] : []);
  for (const purchase of purchases) {
    if (!purchase.orderId.trim() || seen.has(purchase.orderId)) {
      throw new Error("invalid_gift_purchase_order");
    }
    seen.add(purchase.orderId);
    if (!["plus", "pro", "max"].includes(purchase.planKey)) {
      throw new Error("invalid_gift_subscription");
    }
    const subscription: MonthlySubscriptionSnapshot = {
      planKey: purchase.planKey,
      periodStartedAt: startsAt,
      periodEndsAt: addSubscriptionPeriod(startsAt).toISOString(),
      quotaLimit: counter(purchase.quotaLimit),
      quotaUsed: 0,
      usedCount: 0,
      modelUsage: {},
      subscriptionOrderId: purchase.orderId,
    };
    result.push({ source: "purchase", subscription });
    startsAt = subscription.periodEndsAt;
  }
  return result;
}


/** During an existing gift queue, purchases add full terms instead of replacing a plan. */
export function maxGiftPurchasesQueued(giftEndsAt: unknown, queueEndsAt: unknown, now = new Date()): boolean {
  const end = typeof queueEndsAt === "string" ? queueEndsAt : giftEndsAt;
  return typeof end === "string" && Date.parse(end) > now.getTime();
}
