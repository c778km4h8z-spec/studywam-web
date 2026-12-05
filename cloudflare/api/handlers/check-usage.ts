import type { SupabaseClient, User } from "@supabase/supabase-js";
import { loadEffectiveEntitlement } from "../../../cloudflare/compat/_lib/effective-entitlement.ts";
import { hasPendingAdvanceOrder } from "../../../cloudflare/compat/_lib/advance-orders.js";
import { pendingAdvanceIsActive, type PendingAdvanceOrderLike } from "../../../shared/effectiveEntitlement.ts";
import { webSearchEnabled, localUnlimitedModeEnabled, notebookStudyEnabled } from "../../../shared/runtimeFlags.ts";
import { loadNotebookStudyAccess } from "../notebookStudy/settings.ts";
import {
  PRODUCT_MODE_SETTING_KEY,
  isAllFreeProductMode,
  productModeFromSetting,
  type ProductMode,
} from "../../../shared/productMode.ts";
import {
  allFreeEntitlementResult,
  entitlementResult,
  localUnlimitedEntitlementResult,
} from "../entitlement.ts";
import {
  CloudflareApiError,
  createWorkerSupabaseClient,
  requireVerifiedUser,
} from "../supabase.ts";
import {
  jsonResponse,
  methodNotAllowed,
} from "../responses.ts";
import type { CloudflareEnv } from "../types.ts";

import { usageServerCopy } from "../../../shared/copy/serverUsage.ts";
import { SMALL_REQUEST_MAX_BYTES, readBoundedRequestBody, RequestBodyTooLargeError, requestBodyTooLargeResponse } from "../requestBody.ts";
type JsonObject = Record<string, unknown>;

type DbError = {
  message?: unknown;
  name?: unknown;
  code?: unknown;
  status?: unknown;
};

type DbResult<T> = {
  data: T;
  error: DbError | null;
};

export interface CheckUsageHandlerOptions {
  getClient?: (env: CloudflareEnv) => SupabaseClient;
  requireUser?: (
    request: Request,
    client: SupabaseClient,
  ) => Promise<User>;
  now?: () => Date;
}

function featureResponse(body: unknown, status: number): Response {
  return jsonResponse(body, status, {
    "Content-Type": "application/json; charset=utf-8",
  });
}

function errorField(error: unknown, name: string): unknown {
  if (!error || typeof error !== "object") return undefined;
  return (error as Record<string, unknown>)[name];
}

/** Only the error class name is logged; messages may contain account data. */
function enrichmentErrorName(error: unknown): string {
  const name = errorField(error, "name");
  return typeof name === "string" && name ? name : "unknown";
}

async function parseBody(request: Request): Promise<JsonObject> {
  const raw = await readBoundedRequestBody(request, SMALL_REQUEST_MAX_BYTES);
  // The legacy endpoint has a deliberately tiny body contract. Keep its
  // JSON.parse behavior (including the generic 500 for malformed JSON) while
  // avoiding any request-body read in the router itself.
  const parsed = JSON.parse(raw || "{}") as JsonObject;
  return parsed;
}

function requestedModel(body: JsonObject): "default" {
  const requested = String(body.modelKey || "default").trim().toLowerCase();
  if (requested !== "default") {
    throw new CloudflareApiError(
      400,
      usageServerCopy.unsupportedAiType,
      "invalid_model_key",
    );
  }
  return "default";
}

async function readProductMode(client: SupabaseClient): Promise<ProductMode> {
  const result = await client
    .from("app_settings")
    .select("setting_value")
    .eq("setting_key", PRODUCT_MODE_SETTING_KEY)
    .maybeSingle() as DbResult<{ setting_value?: unknown } | null>;
  if (result.error) throw result.error;
  return productModeFromSetting(result.data?.setting_value);
}

async function withAdvanceAwareReason(
  client: SupabaseClient,
  userId: string,
  result: Record<string, unknown>,
  pendingOrder: PendingAdvanceOrderLike | null | undefined,
  now: Date,
): Promise<Record<string, unknown>> {
  if (result.reason !== "quota_exhausted") return result;

  try {
    // `loadEffectiveEntitlement` has already completed this read for peek. The
    // fallback preserves the old helper's behavior for custom adapters.
    const hasPending = pendingOrder !== undefined
      ? pendingAdvanceIsActive(pendingOrder, { now })
      : await hasPendingAdvanceOrder(client, userId);
    if (hasPending) return { ...result, reason: "advance_pending_exhausted" };
  } catch {
    console.error(JSON.stringify({
      route: "check-usage",
      error: "pending_advance_lookup_failed",
    }));
  }
  return result;
}

/** Site-free and local-unlimited usage do not grant Max-only notebook access. */
async function withNotebookStudyAccess(
  client: SupabaseClient,
  userId: string,
  env: CloudflareEnv,
  result: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (!notebookStudyEnabled(env)) return result;
  const access = await loadNotebookStudyAccess(client, userId);
  const features = result.features && typeof result.features === "object" && !Array.isArray(result.features)
    ? result.features : {};
  return { ...result,
    features: { ...features, notebookStudy: access.writable },
    notebookStudyAccess: { enabled: true, writable: access.writable },
  };
}

function safeErrorResponse(error: unknown): Response {
  const statusCode = ["statusCode", "status"]
    .map((name) => Number(errorField(error, name)))
    .find((value) => Number.isInteger(value) && value >= 400 && value <= 599) || 0;
  const message = String(errorField(error, "message") || "");
  const reason = String(errorField(error, "reason") || "");
  const missingFunction = /consume_subscription_usage|consume_account_usage|plan_key|quota_limit|topup_balance|model_usage|schema cache/i.test(message);

  if (!statusCode) {
    console.error(JSON.stringify({
      route: "check-usage",
      error: "internal_error",
    }));
  }

  return featureResponse(
    {
      error: missingFunction
        ? usageServerCopy.quotaMigrationPending
        : statusCode
          ? message
          : usageServerCopy.usageRefresh,
      reason: missingFunction ? "database_migration_required" : reason || "internal_error",
    },
    statusCode || 500,
  );
}

export function createCheckUsageHandler(
  options: CheckUsageHandlerOptions = {},
): (request: Request, env: CloudflareEnv) => Promise<Response> {
  const getClient = options.getClient || createWorkerSupabaseClient;
  const requireUser = options.requireUser || requireVerifiedUser;
  const now = options.now || (() => new Date());

  return async (request, env) => {
    if (request.method !== "POST") return methodNotAllowed(["POST"]);

    const successResponse = (body: Record<string, unknown>, status: number) => featureResponse({
      ...body,
      ...(webSearchEnabled(env) && (body.unlocked === true || ["plus", "pro", "max"].includes(String(body.planKey)))
        ? { webSearchEnabled: true } : {}),
    }, status);
    try {
      const client = getClient(env);
      const user = await requireUser(request, client, env);
      const body = await parseBody(request);

      const selectedModel = requestedModel(body);
      if (localUnlimitedModeEnabled({
        UNLIMITED_MODE: env.UNLIMITED_MODE,
        CONTEXT: env.CONTEXT,
      })) {
        return successResponse(await withNotebookStudyAccess(client, user.id, env, localUnlimitedEntitlementResult(selectedModel)), 200);
      }

      const productMode = await readProductMode(client);
      if (isAllFreeProductMode(productMode)) {
        return successResponse(await withNotebookStudyAccess(client, user.id, env, allFreeEntitlementResult(selectedModel)), 200);
      }

      const currentTime = now();
      if (body.peek === true) {
        const loaded = await loadEffectiveEntitlement(client, user.id, {
          now: currentTime,
        });
        if (!loaded.row) throw new Error(usageServerCopy.noEntitlement);

        const result = entitlementResult(loaded.row, {
          modelKey: selectedModel,
          pendingOrder: loaded.pendingOrder,
          includePendingAdvance: true,
          productMode,
          now: currentTime,
        });
        return successResponse(
          await withNotebookStudyAccess(client, user.id, env, await withAdvanceAwareReason(client, user.id, result, loaded.pendingOrder, currentTime)),
          200,
        );
      }

      const consumed = await client.rpc("consume_subscription_usage", {
        target_user_id: user.id,
        requested_model: selectedModel,
        usage_weight: 1,
      }) as DbResult<Record<string, unknown> | Record<string, unknown>[] | null>;
      if (consumed.error) throw consumed.error;
      const row = Array.isArray(consumed.data) ? consumed.data[0] : consumed.data;
      if (!row) throw new Error(usageServerCopy.usageNoResult);
      // The deduction already happened. Enrichment failures must not turn into
      // a 5xx, because a client retry would deduct a second time.
      const baseResult = entitlementResult(row, {
        modelKey: selectedModel,
        productMode,
        now: currentTime,
      });
      try {
        return successResponse(
          await withNotebookStudyAccess(client, user.id, env, await withAdvanceAwareReason(
            client,
            user.id,
            baseResult,
            undefined,
            currentTime,
          )),
          200,
        );
      } catch (enrichmentError) {
        console.warn("check_usage_enrichment_failed", { errorName: enrichmentErrorName(enrichmentError) });
        return successResponse(baseResult, 200);
      }
    } catch (error) {
      if (error instanceof RequestBodyTooLargeError) return requestBodyTooLargeResponse(request);
      return safeErrorResponse(error);
    }
  };
}

export const handleCheckUsageRequest = createCheckUsageHandler();
