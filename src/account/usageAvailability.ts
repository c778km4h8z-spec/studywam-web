import { PRODUCT_MODES } from "../../shared/productMode.ts";

export interface UsageAvailabilityInput {
  accessMode?: unknown;
  productMode?: unknown;
  usageState?: unknown;
  quotaLimit?: unknown;
  remaining?: unknown;
  topupBalance?: unknown;
  pendingAdvance?: unknown;
  pendingAdvanceApplied?: unknown;
  quotaAvailable?: boolean;
  ok?: boolean;
  reason?: unknown;
  [key: string]: unknown;
}

/** Reconcile a settled usage response whose `ok` may still reflect reservation time. */
export function normalizeUsageAvailability<T extends UsageAvailabilityInput>(
  value: T,
  knownBalances: { remaining?: boolean; topupBalance?: boolean } = {},
): T & {
  quotaAvailable: boolean;
  ok: boolean;
  reason?: unknown;
} {
  const bypassQuota = value.productMode === PRODUCT_MODES.allFree
    || value.accessMode === "local_unlimited";
  const settledExhaustion = !bypassQuota
    && value.usageState !== "reserved"
    && value.quotaLimit != null
    && (knownBalances.remaining ?? value.remaining != null)
    && (knownBalances.topupBalance ?? value.topupBalance != null)
    && Number(value.remaining) === 0
    && Number(value.topupBalance ?? 0) === 0;

  if (settledExhaustion) {
    const pendingAdvance = Boolean(value.pendingAdvance) || value.pendingAdvanceApplied === true;
    return {
      ...value,
      quotaAvailable: false,
      ok: false,
      reason: value.reason || (pendingAdvance ? "advance_pending_exhausted" : "quota_exhausted"),
    };
  }

  // Keep explicit denials and their reason codes. `quotaAvailable` describes quota,
  // while `ok` can also be false for other access reasons such as a locked model.
  return {
    ...value,
    quotaAvailable: value.quotaAvailable !== false,
    ok: value.ok !== false,
  };
}
