import type { SupabaseClient } from "@supabase/supabase-js";
import {
  resolveEffectiveEntitlement,
  type EffectiveEntitlement,
  type PendingAdvanceOrderLike,
} from "../../../shared/effectiveEntitlement.ts";
import { getPendingAdvanceOrder } from "./advance-orders.js";

import { usageServerCopy } from "../../../shared/copy/serverUsage.ts";
/**
 * Keep this projection in one place so every server feature resolves the same
 * stored entitlement and the same pending first-payment order.
 */
export const EFFECTIVE_ENTITLEMENT_COLUMNS =
  "unlocked,plan_key,quota_limit,free_limit,quota_used,used_count,topup_balance,topup_granted,model_usage,period_started_at,period_ends_at,advance_granted_at,advance_model_access,max_gift_ends_at,max_gift_queue_ends_at,max_gift_period_id";

export const EFFECTIVE_ENTITLEMENT_TIMEOUT_MS = 10_000;

type TimingCallback = (stage: string, durationMs: number) => void;

function entitlementTimeoutError(timeoutMs: number) {
  const error = new Error(usageServerCopy.entitlementTimeout) as Error & {
    reason?: string;
    statusCode?: number;
    timeoutMs?: number;
  };
  error.name = "TimeoutError";
  error.reason = "auth_service_unavailable";
  error.statusCode = 503;
  error.timeoutMs = timeoutMs;
  return error;
}

function timedStage<T>(
  value: PromiseLike<T> | T,
  stage: string,
  onTiming?: TimingCallback,
) {
  const startedAt = Date.now();
  let reported = false;
  const report = () => {
    if (reported) return;
    reported = true;
    onTiming?.(stage, Date.now() - startedAt);
  };
  const promise = Promise.resolve(value).then(
    (result) => {
      report();
      return result;
    },
    (error) => {
      report();
      throw error;
    },
  );
  return { promise, report };
}

export type EffectiveEntitlementClient = Pick<SupabaseClient, "from"> & Partial<Pick<SupabaseClient, "rpc">>;

export type LoadedEffectiveEntitlement = EffectiveEntitlement & {
  row: Record<string, unknown> | null;
  pendingOrder: PendingAdvanceOrderLike | null;
};

export async function loadEffectiveEntitlement(
  client: EffectiveEntitlementClient,
  userId: string,
  {
    now = new Date(),
    timeoutMs = EFFECTIVE_ENTITLEMENT_TIMEOUT_MS,
    onTiming,
  }: {
    now?: Date;
    timeoutMs?: number;
    onTiming?: TimingCallback;
  } = {},
): Promise<LoadedEffectiveEntitlement> {
  const controller = new AbortController();
  const signal = controller.signal;
  const entitlementQuery = client
    .from("usage_entitlements")
    .select(EFFECTIVE_ENTITLEMENT_COLUMNS)
    .eq("user_id", userId);
  const entitlementRequest = typeof (entitlementQuery as any)?.abortSignal === "function"
    ? (entitlementQuery as any).abortSignal(signal)
    : entitlementQuery;
  const entitlementStage = timedStage(
    Promise.resolve().then(() => (entitlementRequest as any).maybeSingle()).then(async (response) => {
      if (response.error) return response;
      const row = response.data;
      const expired = row?.period_ends_at && Date.parse(row.period_ends_at) <= now.getTime();
      const giftExpired = row?.max_gift_period_id
        && !(Date.parse(row.period_ends_at) > now.getTime());
      const needsProjection = !row || giftExpired || (!row.unlocked && (
        row.plan_key === "free" || expired
      ));
      if (!needsProjection) return response;
      if (!client.rpc) {
        if (giftExpired) throw new Error("gift_projection_unavailable");
        return response;
      }
      const projected = await client.rpc("max_gift_project_entitlement", { p_user: userId }).abortSignal(signal);
      const projectedRow = Array.isArray(projected.data) ? projected.data[0] : projected.data;
      if (!projected.error && !projectedRow && row) throw new Error("entitlement_projection_unavailable");
      return { data: projectedRow, error: projected.error };
    }),
    "usage entitlement",
    onTiming,
  );
  const pendingStage = timedStage(
    getPendingAdvanceOrder(client, userId, { signal }),
    "pending advance order",
    onTiming,
  );
  const timeout = Math.max(0, timeoutMs);
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeoutError = entitlementTimeoutError(timeout);
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => reject(timeoutError), timeout);
  });

  try {
    const [entitlementResponse, pendingOrder] = await Promise.race([
      Promise.all([entitlementStage.promise, pendingStage.promise]),
      timeoutPromise,
    ]);

    if (entitlementResponse.error) throw entitlementResponse.error;
    const row = (entitlementResponse.data || null) as Record<string, unknown> | null;
    return {
      ...resolveEffectiveEntitlement(row || {}, pendingOrder, { now }),
      row,
      pendingOrder,
    };
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
    controller.abort();
    entitlementStage.report();
    pendingStage.report();
  }
}
