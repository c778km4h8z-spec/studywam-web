import type { PlanKey } from "./billing.ts";

export const WRONG_BOOK_CLOUD_ENTRY_LIMIT: Readonly<Record<PlanKey, number | null>> = Object.freeze({
  free: 0,
  plus: 0,
  pro: 300,
  max: 1000,
  lifetime: null,
});

// Hidden safety ceilings. Images are compressed before upload, but the server still accepts
// up to 900 KiB each and an entry may have several images. These caps bound abnormal growth.
export const WRONG_BOOK_CLOUD_BYTE_LIMIT: Readonly<Record<PlanKey, number | null>> = Object.freeze({
  free: 0,
  plus: 0,
  pro: 384 * 1024 * 1024,
  max: 1024 * 1024 * 1024,
  lifetime: null,
});

export function wrongBookImageLimitsForPlan(planKey: PlanKey) {
  return {
    entryLimit: WRONG_BOOK_CLOUD_ENTRY_LIMIT[planKey],
    byteLimit: WRONG_BOOK_CLOUD_BYTE_LIMIT[planKey],
  };
}
