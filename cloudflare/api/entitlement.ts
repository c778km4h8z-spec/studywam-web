import {
  allowedModelsForPlan,
  featuresForPlan,
  maxImagesPerTurnForPlan,
  modelUsageForRow,
  normalizeModelKey,
  type BillingRow,
  type ModelKey,
} from "../../shared/billing.ts";
import {
  evaluateEffectiveAccess,
  resolveEffectiveEntitlement,
  type PendingAdvanceOrderLike,
} from "../../shared/effectiveEntitlement.ts";
import {
  PRODUCT_MODES,
  type ProductMode,
} from "../../shared/productMode.ts";

import { usageServerCopy } from "../../shared/copy/serverUsage.ts";
export interface EntitlementResultOptions {
  modelKey?: unknown;
  now?: Date;
  pendingOrder?: PendingAdvanceOrderLike | null;
  pendingPlanKey?: string | null;
  includePendingAdvance?: boolean;
  productMode?: ProductMode;
}

export function entitlementResult(
  row: BillingRow = {},
  {
    modelKey = "default",
    now = new Date(),
    pendingOrder = null,
    pendingPlanKey = null,
    includePendingAdvance = false,
    productMode = PRODUCT_MODES.subscriptions,
  }: EntitlementResultOptions = {},
): Record<string, unknown> {
  // `pendingPlanKey` remains a compatibility input for old pure-helper
  // callers. Runtime authorization passes the actual, expiry-bound order.
  const resolved = resolveEffectiveEntitlement(
    row,
    pendingOrder || (pendingPlanKey
      ? {
          status: "pending_review",
          payment_kind: "new",
          advance_tier: "new",
          plan_key: pendingPlanKey,
          expires_at: new Date(now.getTime() + 1).toISOString(),
        }
      : null),
    { now },
  );
  const selectedModel = normalizeModelKey(modelKey);
  const evaluated = evaluateEffectiveAccess(resolved, selectedModel);
  // A consume RPC may explicitly deny a model. Keep that database decision
  // while deriving the reason and all other fields from the same resolver.
  const modelAllowed = typeof row.model_allowed === "boolean"
    ? row.model_allowed
    : evaluated.modelAllowed;
  const storedReason = typeof row.reason === "string" ? row.reason : "";
  const reason = !modelAllowed
    ? "model_locked"
    : storedReason || (evaluated.quotaAvailable ? null : "quota_exhausted");

  const result: Record<string, unknown> = {
    ok: reason === null,
    ...("max_gift_queue_ends_at" in row ? { maxGiftQueueEndsAt: row.max_gift_queue_ends_at || null } : {}),
    ...("max_gift_ends_at" in row ? { maxGiftEndsAt: row.max_gift_ends_at || null } : {}),
    accessMode: resolved.effectivePlanKey === "lifetime"
      ? "lifetime"
      : resolved.effectivePlanKey === "free"
        ? "free"
        : "subscription",
    unlocked: resolved.effectivePlanKey === "lifetime",
    basePlanKey: resolved.basePlanKey,
    currentPlanKey: resolved.currentPlanKey,
    storedPlanKey: resolved.storedPlanKey,
    effectivePlanKey: resolved.effectivePlanKey,
    pendingAdvanceApplied: resolved.pendingAdvanceApplied,
    planKey: resolved.effectivePlanKey,
    planLabel: resolved.planLabel,
    quotaLimit: resolved.quotaLimit,
    quotaUsed: resolved.quotaUsed,
    remaining: resolved.remaining,
    topupBalance: resolved.topupBalance,
    topupGranted: resolved.topupGranted,
    remainingPercent: resolved.remainingPercent,
    topupRemainingPercent: resolved.topupRemainingPercent,
    usageState: "settled",
    quota: resolved.quota,
    quotaSource: resolved.quotaSource,
    quotaBasis: resolved.quotaBasis,
    // 保留旧字段，方便迁移期间的旧版前端继续显示基本状态。
    limit: resolved.quotaLimit,
    usedCount: resolved.quotaUsed,
    allowedModels: resolved.allowedModels,
    selectableModels: resolved.selectableModels,
    modelAvailability: resolved.modelAvailability,
    features: resolved.features,
    canUploadImages: resolved.canUploadImages,
    maxImagesPerTurn: resolved.maxImagesPerTurn,
    canStoreWrongBookImages: resolved.canStoreWrongBookImages,
    modelUsage: modelUsageForRow(row),
    periodStartedAt: resolved.periodStartedAt,
    periodEndsAt: resolved.periodEndsAt,
    modelKey: selectedModel,
    modelAllowed,
    quotaAvailable: evaluated.quotaAvailable,
    reason,
    productMode,
  };
  if (includePendingAdvance) result.pendingAdvance = resolved.pendingAdvance;
  return result;
}

export function allFreeEntitlementResult(
  modelKey: unknown = "default",
): Record<string, unknown> {
  const resolved = resolveEffectiveEntitlement({ plan_key: "max" });
  const selectedModel = normalizeModelKey(modelKey);
  const modelAllowed = resolved.allowedModels.includes(selectedModel);
  return {
    ok: modelAllowed,
    accessMode: "site_free",
    unlocked: false,
    basePlanKey: "max",
    currentPlanKey: "max",
    storedPlanKey: "max",
    effectivePlanKey: "max",
    pendingAdvanceApplied: false,
    planKey: "max",
    planLabel: usageServerCopy.allFree,
    quotaLimit: null,
    quotaUsed: 0,
    remaining: null,
    topupBalance: 0,
    topupGranted: 0,
    remainingPercent: null,
    topupRemainingPercent: null,
    usageState: "settled",
    quota: { ...resolved.quota, limit: null, remaining: null, remainingPercent: null },
    quotaSource: "usage_entitlements",
    quotaBasis: "catalog_plan_limit",
    limit: null,
    usedCount: 0,
    allowedModels: resolved.allowedModels,
    selectableModels: resolved.selectableModels,
    modelAvailability: resolved.modelAvailability,
    features: featuresForPlan("max"),
    canUploadImages: true,
    maxImagesPerTurn: maxImagesPerTurnForPlan("max"),
    canStoreWrongBookImages: true,
    modelUsage: {},
    periodStartedAt: null,
    periodEndsAt: null,
    pendingAdvance: null,
    modelKey: selectedModel,
    modelAllowed,
    quotaAvailable: true,
    reason: modelAllowed ? null : "model_locked",
    productMode: PRODUCT_MODES.allFree,
  };
}

export function localUnlimitedEntitlementResult(
  modelKey: unknown = "default",
): Record<string, unknown> {
  const resolved = resolveEffectiveEntitlement({ plan_key: "max" });
  const selectedModel = normalizeModelKey(modelKey);
  return {
    ok: true,
    accessMode: "local_unlimited",
    unlocked: true,
    basePlanKey: "max",
    currentPlanKey: "max",
    storedPlanKey: "max",
    effectivePlanKey: "max",
    pendingAdvanceApplied: false,
    planKey: "max",
    planLabel: usageServerCopy.localDev,
    quotaLimit: null,
    quotaUsed: 0,
    remaining: null,
    topupBalance: 0,
    topupGranted: 0,
    remainingPercent: null,
    topupRemainingPercent: null,
    usageState: "settled",
    quota: { ...resolved.quota, limit: null, remaining: null },
    quotaSource: "usage_entitlements",
    quotaBasis: "stored_quota_limit",
    limit: null,
    usedCount: 0,
    allowedModels: allowedModelsForPlan("max"),
    selectableModels: allowedModelsForPlan("max"),
    modelAvailability: resolved.modelAvailability,
    features: featuresForPlan("max"),
    canUploadImages: true,
    maxImagesPerTurn: maxImagesPerTurnForPlan("max"),
    canStoreWrongBookImages: true,
    modelUsage: {},
    periodStartedAt: null,
    periodEndsAt: null,
    pendingAdvance: null,
    modelKey: selectedModel,
    modelAllowed: true,
    quotaAvailable: true,
    reason: null,
    productMode: PRODUCT_MODES.subscriptions,
  };
}
