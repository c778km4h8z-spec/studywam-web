// 账号权益接口是所有额度与模型权限的服务器边界。
// 前端可以据此显示状态，但不能绕过这里直接调用模型。
import {
  allowedModelsForPlan,
  featuresForPlan,
  modelUsageForRow,
  maxImagesPerTurnForPlan,
  normalizeModelKey,
} from "../../shared/billing.ts";
import {
  evaluateEffectiveAccess,
  resolveEffectiveEntitlement,
} from "../../shared/effectiveEntitlement.ts";
import {
  PRODUCT_MODES,
  isAllFreeProductMode,
} from "../../shared/productMode.ts";
import {
  hasPendingAdvanceOrder,
} from "./_lib/advance-orders.js";
import { loadEffectiveEntitlement } from "./_lib/effective-entitlement.ts";
import {
  getSupabaseAdminClient,
  requireAuthenticatedUser,
} from "./_lib/supabase.js";
import { readProductMode } from "./_lib/product-mode.ts";
import { localUnlimitedModeEnabled } from "../../shared/runtimeFlags.ts";

import { usageServerCopy } from "../../shared/copy/serverUsage.ts";
const UNLIMITED_MODE = localUnlimitedModeEnabled(process.env);

function logTiming(stage, durationMs) {
  console.log(`[check-usage][timing] ${stage} ${Math.max(0, Math.round(durationMs))}ms`);
}

function json(statusCode, data) {
  return {
    statusCode,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
    body: JSON.stringify(data),
  };
}

export function entitlementResult(
  row = {},
  {
    modelKey = "default",
    now = new Date(),
    pendingOrder = null,
    pendingPlanKey = null,
    includePendingAdvance = false,
    productMode = PRODUCT_MODES.subscriptions,
  } = {}
) {
  // `pendingPlanKey` is retained only for old pure-helper callers. Runtime
  // authorization passes the actual order, including its mandatory expiry.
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
  const reason = !modelAllowed
    ? "model_locked"
    : row.reason || (evaluated.quotaAvailable ? null : "quota_exhausted");

  const result = {
    ok: reason === null,
    accessMode: resolved.effectivePlanKey === "lifetime" ? "lifetime" : resolved.effectivePlanKey === "free" ? "free" : "subscription",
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
    // 保留旧字段，方便旧版前端在迁移期间继续显示基本状态。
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

export function allFreeEntitlementResult(modelKey = "default") {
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

function localUnlimitedResult(modelKey = "default") {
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

function requestModel(body) {
  const requested = String(body?.modelKey || "default").trim().toLowerCase();
  if (requested !== "default") {
    const error = new Error(usageServerCopy.unsupportedAiType);
    error.statusCode = 400;
    error.reason = "invalid_model_key";
    throw error;
  }
  return "default";
}

// 额度耗尽有两种完全不同的情况，前端的拦截横幅要据此说不同的话：
//   普通耗尽 -> "本周期额度已用完，可以升级方案"
//   预支耗尽 -> "预支额度已用完，订单核对中"（用户已经付过钱了，再让他升级
//              就是二次收费，而且会让他以为付的钱被吞了）
// 查预支订单失败不应该让整个权益查询挂掉，退回原来的 reason 即可。
async function withAdvanceAwareReason(client, userId, result, pendingOrder) {
  if (result.reason !== "quota_exhausted") return result;
  try {
    // peek 已经由 loadEffectiveEntitlement 完成过一次查询；传入 null 也表示
    // 查询完成且没有订单，不能再发起一次同样的 payment_orders 请求。
    const hasPending = pendingOrder !== undefined
      ? Boolean(pendingOrder)
      : await hasPendingAdvanceOrder(client, userId);
    if (hasPending) {
      return { ...result, reason: "advance_pending_exhausted" };
    }
  } catch (error) {
    console.error("[check-usage] advance order lookup failed", error);
  }
  return result;
}

export function createUsageHandler({
  getClient = getSupabaseAdminClient,
  requireUser = requireAuthenticatedUser,
  unlimitedMode = UNLIMITED_MODE,
  getProductMode = readProductMode,
} = {}) {
  return async (event) => {
    if (event.httpMethod !== "POST") return json(405, { error: "Method not allowed" });

    const totalStartedAt = Date.now();
    try {
      const client = getClient();
      const authStartedAt = Date.now();
      let authTimingLogged = false;
      const onTiming = (stage, durationMs) => {
        if (stage === "auth/user") authTimingLogged = true;
        logTiming(stage, durationMs);
      };
      let user;
      try {
        user = await requireUser(event, client, { onTiming });
      } finally {
        // Test/custom adapters may not accept the timing callback. Keep the
        // production log complete without exposing anything from the user.
        if (!authTimingLogged) logTiming("auth/user", Date.now() - authStartedAt);
      }
      const body = JSON.parse(event.body || "{}");
      const { peek } = body;
      const selectedModel = requestModel(body);

      if (unlimitedMode) return json(200, localUnlimitedResult(selectedModel));

      const productStartedAt = Date.now();
      let productMode;
      try {
        productMode = await getProductMode(client);
      } finally {
        logTiming("product mode", Date.now() - productStartedAt);
      }
      if (isAllFreeProductMode(productMode)) {
        return json(200, allFreeEntitlementResult(selectedModel));
      }

      if (peek) {
        // The shared loader is the one server-side source for both the
        // entitlement row and the pending first-payment order.
        const loaded = await loadEffectiveEntitlement(client, user.id, {
          now: new Date(),
          onTiming,
        });
        if (!loaded.row) throw new Error(usageServerCopy.noEntitlement);
        return json(
          200,
          await withAdvanceAwareReason(
            client,
            user.id,
            entitlementResult(loaded.row, {
              modelKey: selectedModel,
              pendingOrder: loaded.pendingOrder,
              includePendingAdvance: true,
              productMode,
            }),
            loaded.pendingOrder
          )
        );
      }

      const { data, error } = await client.rpc("consume_subscription_usage", {
        target_user_id: user.id,
        requested_model: selectedModel,
        usage_weight: 1,
      });
      if (error) throw error;
      const row = Array.isArray(data) ? data[0] : data;
      if (!row) throw new Error(usageServerCopy.usageNoResult);
      return json(
        200,
        await withAdvanceAwareReason(
          client,
          user.id,
          entitlementResult(row, { modelKey: selectedModel, productMode })
        )
      );
    } catch (error) {
      if (!error.statusCode) console.error("[check-usage]", error);
      const missingFunction = /consume_subscription_usage|consume_account_usage|plan_key|quota_limit|topup_balance|model_usage|schema cache/i.test(
        error.message || ""
      );
      return json(error.statusCode || 500, {
        error: missingFunction
          ? usageServerCopy.quotaMigrationPending
          : error.statusCode
            ? error.message
            : usageServerCopy.usageRefresh,
        reason: missingFunction ? "database_migration_required" : error.reason || "internal_error",
      });
    } finally {
      logTiming("total", Date.now() - totalStartedAt);
    }
  };
}

export const handler = createUsageHandler();
