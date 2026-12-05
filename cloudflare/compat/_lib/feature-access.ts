import type { SupabaseClient } from "@supabase/supabase-js";
import {
  featureForStudyMode,
  type FeatureKey,
  type PlanKey,
} from "../../../shared/billing.ts";
import {
  isAllFreeProductMode,
  PRODUCT_MODES,
  type ProductMode,
} from "../../../shared/productMode.ts";
import {
  loadEffectiveEntitlement,
  type LoadedEffectiveEntitlement,
} from "./effective-entitlement.ts";

import { usageServerCopy } from "../../../shared/copy/serverUsage.ts";
export type FeatureAccessClient = Pick<SupabaseClient, "from">;

export class FeatureAccessError extends Error {
  statusCode: number;
  reason: string;
  feature: FeatureKey | null;

  constructor(
    statusCode: number,
    message: string,
    reason: string,
    feature: FeatureKey | null = null,
  ) {
    super(message);
    this.statusCode = statusCode;
    this.reason = reason;
    this.feature = feature;
  }
}

type FeatureAccessOptions = {
  productMode?: ProductMode;
  now?: Date;
};

export type FeatureAccessResult = {
  feature: FeatureKey | null;
  planKey: PlanKey | null;
  basePlanKey: PlanKey | null;
  effectivePlanKey: PlanKey | null;
  pendingAdvanceApplied: boolean;
  entitlement: LoadedEffectiveEntitlement | null;
};

export async function assertStudyModeFeature(
  client: FeatureAccessClient,
  userId: string,
  mode: unknown,
  {
    productMode = PRODUCT_MODES.subscriptions,
    now = new Date(),
  }: FeatureAccessOptions = {},
): Promise<FeatureAccessResult> {
  const feature = featureForStudyMode(mode);
  if (!feature) {
    return {
      feature: null,
      planKey: null,
      basePlanKey: null,
      effectivePlanKey: null,
      pendingAdvanceApplied: false,
      entitlement: null,
    };
  }

  // all_free 是管理员打开的产品模式，不是把用户的 stored plan 改成免费。
  // 它沿用现有的全功能内测语义，因此不读取或修改用户权益行。
  if (isAllFreeProductMode(productMode)) {
    return {
      feature,
      planKey: "max",
      basePlanKey: "max",
      effectivePlanKey: "max",
      pendingAdvanceApplied: false,
      entitlement: null,
    };
  }

  let resolved: LoadedEffectiveEntitlement;
  try {
    resolved = await loadEffectiveEntitlement(client, userId, { now });
  } catch (error) {
    console.error("[feature-access] entitlement lookup failed", {
      errorName: error instanceof Error ? error.name : "Error",
    });
    throw featureAccessUnavailableError(feature);
  }

  if (!resolved.row) {
    throw featureAccessUnavailableError(feature);
  }

  if (!resolved.features[feature]) {
    throw featureLockedError(feature);
  }

  return {
    feature,
    planKey: resolved.effectivePlanKey,
    basePlanKey: resolved.basePlanKey,
    effectivePlanKey: resolved.effectivePlanKey,
    pendingAdvanceApplied: resolved.pendingAdvanceApplied,
    entitlement: resolved,
  };
}

export function featureAccessUnavailableError(feature: FeatureKey | null): FeatureAccessError {
  return new FeatureAccessError(503, usageServerCopy.entitlementUnknown, "feature_access_unavailable", feature);
}

export function featureLockedError(feature: FeatureKey | null): FeatureAccessError {
  return new FeatureAccessError(403, usageServerCopy.featureNotInPlan, "feature_locked", feature);
}
