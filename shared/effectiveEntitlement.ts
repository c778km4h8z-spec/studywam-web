import {
  allowedModelsForPlan,
  effectivePlanKey,
  effectivePlanKeyAt,
  featuresForPlan,
  MODEL_KEYS,
  maxImagesPerTurnForPlan,
  planForKey,
  quotaLimitForPlan,
  quotaUsedForRow,
  topupBalanceForRow,
  topupGrantedForRow,
  type BillingRow,
  type FeatureKey,
  type ModelKey,
  type PlanFeatures,
  type PlanKey,
} from "./billing.ts";
import { displayedTopupPercentage, remainingPercentage } from "./usagePercentage.ts";

/** The small subset of payment_orders that can affect effective access. */
export type PendingAdvanceOrderLike = {
  order_id?: unknown;
  orderId?: unknown;
  status?: unknown;
  plan_key?: unknown;
  planKey?: unknown;
  payment_kind?: unknown;
  paymentKind?: unknown;
  advance_tier?: unknown;
  advanceTier?: unknown;
  expires_at?: unknown;
  expiresAt?: unknown;
};

export type EffectiveAccessReason = "model_locked" | "quota_exhausted" | null;

export interface EffectiveModelAvailability {
  allowed: boolean;
  quotaAvailable: boolean;
  selectable: boolean;
  reason: EffectiveAccessReason;
}

export interface EffectiveQuota {
  /** The authoritative values remain in usage_entitlements. */
  source: "usage_entitlements";
  basis: "stored_quota_limit" | "catalog_plan_limit";
  limit: number | null;
  used: number;
  remaining: number | null;
  topupBalance: number;
  topupGranted: number;
  remainingPercent: number | null;
  topupRemainingPercent: number | null;
}

export interface EffectivePendingAdvance {
  applied: true;
  orderId: string | null;
  tier: "new";
  planKey: PlanKey;
  planLabel: string;
  fullPlanAccess: true;
  allowedModels: ModelKey[];
  quotaLimit: number | null;
  quotaUsed: number;
  remaining: number | null;
}

export interface EffectiveEntitlement {
  /** The stored plan after applying expiry, before any pending overlay. */
  basePlanKey: PlanKey;
  /** Alias that makes the stored/current distinction explicit to callers. */
  currentPlanKey: PlanKey;
  /** The raw stored plan, useful for distinguishing an expired paid account. */
  storedPlanKey: PlanKey;
  /** The only plan that feature/model checks should use. */
  effectivePlanKey: PlanKey;
  /** Backwards-compatible alias used by the existing UI/API payloads. */
  planKey: PlanKey;
  planLabel: string;
  pendingAdvanceApplied: boolean;
  pendingAdvance: EffectivePendingAdvance | null;
  legacyAdvanceModelAccess: boolean;
  features: PlanFeatures;
  allowedModels: ModelKey[];
  selectableModels: ModelKey[];
  modelAvailability: Record<ModelKey, EffectiveModelAvailability>;
  quota: EffectiveQuota;
  quotaSource: EffectiveQuota["source"];
  quotaBasis: EffectiveQuota["basis"];
  quotaLimit: number | null;
  quotaUsed: number;
  remaining: number | null;
  topupBalance: number;
  topupGranted: number;
  remainingPercent: number | null;
  topupRemainingPercent: number | null;
  canUploadImages: boolean;
  maxImagesPerTurn: number;
  /** Pro/Max/lifetime only; separate from text cloud backup. */
  canStoreWrongBookImages: boolean;
  periodExpired: boolean;
  periodStartedAt: string | null;
  periodEndsAt: string | null;
}

function orderValue(order: PendingAdvanceOrderLike | null | undefined, snake: string, camel: string) {
  return order?.[snake as keyof PendingAdvanceOrderLike]
    ?? order?.[camel as keyof PendingAdvanceOrderLike];
}

/**
 * Return the target plan only for a genuine first-subscription advance order.
 * Status and expiry are both mandatory: the database maintenance job may lag,
 * so a stale pending_review row must stop authorizing immediately.
 */
export function pendingAdvancePlanKey(
  order: PendingAdvanceOrderLike | null | undefined,
  { now = new Date() }: { now?: Date } = {},
): PlanKey | null {
  if (!pendingAdvanceIsActive(order, { now })) return null;
  if (
    orderValue(order, "payment_kind", "paymentKind") !== "new"
    || orderValue(order, "advance_tier", "advanceTier") !== "new"
  ) return null;
  const planKey = String(orderValue(order, "plan_key", "planKey") || "").trim().toLowerCase();
  return ["plus", "pro", "max"].includes(planKey) ? planKey as PlanKey : null;
}

/**
 * A pending advance is a time-bounded authorization, not merely an order
 * status. Requiring a parseable future expiry makes every caller fail closed
 * while the maintenance job catches up with the stored order state.
 */
export function pendingAdvanceIsActive(
  order: PendingAdvanceOrderLike | null | undefined,
  { now = new Date() }: { now?: Date } = {},
): boolean {
  if (!order || order.status !== "pending_review") return false;
  if (!orderValue(order, "advance_tier", "advanceTier")) return false;
  const expiresAt = new Date(String(orderValue(order, "expires_at", "expiresAt") || ""));
  return !Number.isNaN(expiresAt.getTime()) && expiresAt.getTime() > now.getTime();
}

function buildModelAvailability(
  allowedModels: readonly ModelKey[],
  quota: EffectiveQuota,
): Record<ModelKey, EffectiveModelAvailability> {
  const allowed = new Set(allowedModels);
  const result = Object.fromEntries(
    MODEL_KEYS.map((key) => {
      const quotaAvailable =
        quota.limit === null
        || (quota.remaining !== null && quota.remaining >= 1)
        || quota.topupBalance >= 1;
      const modelAllowed = allowed.has(key);
      return [key, {
        allowed: modelAllowed,
        quotaAvailable,
        selectable: modelAllowed && quotaAvailable,
        reason: !modelAllowed ? "model_locked" : quotaAvailable ? null : "quota_exhausted",
      } satisfies EffectiveModelAvailability];
    }),
  );
  return result as Record<ModelKey, EffectiveModelAvailability>;
}

/**
 * Resolve the account's effective entitlement without mutating anything.
 *
 * `basePlanKey`/`storedPlanKey` describe the database entitlement. Only a
 * valid first-subscription pending order may overlay a free base plan. The
 * quota always comes from the stored entitlement row; the pending plan changes
 * feature/model access, never the credits, weights, or price catalog.
 */
export function resolveEffectiveEntitlement(
  row: BillingRow = {},
  pendingOrder: PendingAdvanceOrderLike | null = null,
  { now = new Date() }: { now?: Date } = {},
): EffectiveEntitlement {
  const storedPlanKey = effectivePlanKey(row);
  const periodExpired = effectivePlanKeyAt(row, now) === "free" && storedPlanKey !== "free";
  const basePlanKey = effectivePlanKeyAt(row, now);
  const advancePlanKey = pendingAdvancePlanKey(pendingOrder, { now });
  const pendingAdvanceApplied = basePlanKey === "free" && advancePlanKey !== null;
  const resolvedPlanKey = pendingAdvanceApplied ? advancePlanKey : basePlanKey;
  const plan = planForKey(resolvedPlanKey);

  // An expired paid row must not make the old paid quota_limit look active.
  // A valid pending advance is different: its temporary quota_limit is the
  // real stored allowance for this window and must be retained.
  const quotaRow = periodExpired && !pendingAdvanceApplied ? {} : row;
  const quotaLimit = quotaLimitForPlan(resolvedPlanKey, quotaRow);
  const quotaUsed = periodExpired && !pendingAdvanceApplied ? 0 : quotaUsedForRow(row);
  const topupBalance = topupBalanceForRow(row);
  const topupGranted = topupGrantedForRow(row);
  const remaining = quotaLimit === null ? null : Math.max(0, quotaLimit - quotaUsed);
  const remainingPercent = remainingPercentage(remaining, quotaLimit);
  const topupRemainingPercent = displayedTopupPercentage(topupBalance, topupGranted, remaining);
  const storedQuotaValue = Number(quotaRow.quota_limit ?? quotaRow.free_limit);
  const hasStoredQuota = Number.isSafeInteger(storedQuotaValue) && storedQuotaValue >= 0;
  const quotaBasis = hasStoredQuota && resolvedPlanKey !== "lifetime"
    ? "stored_quota_limit"
    : "catalog_plan_limit";
  const quota: EffectiveQuota = {
    source: "usage_entitlements",
    basis: quotaBasis,
    limit: quotaLimit,
    used: quotaUsed,
    remaining,
    topupBalance,
    topupGranted,
    remainingPercent,
    topupRemainingPercent,
  };

  // v2 returning orders can leave this compatibility flag behind. It grants
  // model access only; it must not unlock the free plan's study features.
  const legacyAdvanceModelAccess =
    !pendingAdvanceApplied
    && basePlanKey === "free"
    && row.advance_model_access === true
    && pendingAdvanceIsActive(pendingOrder, { now });
  const allowedModels = allowedModelsForPlan(resolvedPlanKey);
  const modelAvailability = buildModelAvailability(allowedModels, quota);
  const selectableModels = MODEL_KEYS.filter((key) => modelAvailability[key].selectable);
  const pendingAdvance = pendingAdvanceApplied
    ? {
        applied: true as const,
        orderId: String(orderValue(pendingOrder, "order_id", "orderId") || "") || null,
        tier: "new" as const,
        planKey: resolvedPlanKey,
        planLabel: plan.label,
        fullPlanAccess: true as const,
        allowedModels: [...allowedModels],
        quotaLimit,
        quotaUsed,
        remaining,
      }
    : null;

  return {
    basePlanKey,
    currentPlanKey: basePlanKey,
    storedPlanKey,
    effectivePlanKey: resolvedPlanKey,
    planKey: resolvedPlanKey,
    planLabel: plan.label,
    pendingAdvanceApplied,
    pendingAdvance,
    legacyAdvanceModelAccess,
    features: featuresForPlan(resolvedPlanKey),
    allowedModels,
    selectableModels,
    modelAvailability,
    quota,
    quotaSource: quota.source,
    quotaBasis: quota.basis,
    quotaLimit,
    quotaUsed,
    remaining,
    topupBalance,
    topupGranted,
    remainingPercent,
    topupRemainingPercent,
    canUploadImages: Boolean(plan.canUploadImages),
    maxImagesPerTurn: maxImagesPerTurnForPlan(resolvedPlanKey),
    canStoreWrongBookImages: Boolean(plan.wrongBookImageCloud),
    periodExpired,
    periodStartedAt: String(row.period_started_at || "") || null,
    periodEndsAt: String(row.period_ends_at || "") || null,
  };
}

export function evaluateEffectiveAccess(
  entitlement: EffectiveEntitlement,
  modelKey: unknown = "default",
): {
  modelKey: ModelKey;
  modelAllowed: boolean;
  quotaAvailable: boolean;
  selectable: boolean;
  reason: EffectiveAccessReason;
} {
  const key = String(modelKey || "default").trim().toLowerCase() as ModelKey;
  const selectedModel = MODEL_KEYS.includes(key) ? key : "default";
  const availability = entitlement.modelAvailability[selectedModel];
  return {
    modelKey: selectedModel,
    modelAllowed: availability.allowed,
    quotaAvailable: availability.quotaAvailable,
    selectable: availability.selectable,
    reason: availability.reason,
  };
}

/** Match the atomic consume RPC's all-or-one quota behavior. */
export function quotaAllowsWeight(
  entitlement: EffectiveEntitlement,
  weight: number,
): boolean {
  const normalizedWeight = Number.isSafeInteger(weight) && weight > 0 ? weight : 1;
  return entitlement.quota.limit === null
    || (entitlement.quota.remaining !== null && entitlement.quota.remaining >= normalizedWeight)
    || entitlement.quota.topupBalance >= normalizedWeight;
}

export function featureEnabled(
  entitlement: EffectiveEntitlement,
  feature: FeatureKey,
): boolean {
  return entitlement.features[feature] === true;
}
