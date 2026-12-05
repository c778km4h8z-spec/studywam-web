export type UsagePercentage = number | null;

/** Percentage remaining, derived only from authoritative settled balances. */
export function remainingPercentage(remaining: unknown, limit: unknown): UsagePercentage {
  if (limit === null) return null;
  const normalizedLimit = Number(limit);
  const normalizedRemaining = Number(remaining);
  if (!Number.isFinite(normalizedLimit) || normalizedLimit <= 0) return 0;
  if (!Number.isFinite(normalizedRemaining) || normalizedRemaining <= 0) return 0;
  return Math.min(100, Math.max(0, normalizedRemaining / normalizedLimit * 100));
}

export function topupRemainingPercentage(balance: unknown, granted: unknown): UsagePercentage {
  const normalizedBalance = Number(balance);
  const normalizedGranted = Number(granted);
  // No purchased top-up pack means there is no extra-usage pool to display.
  // Returning 100 here makes a subscription with no top-up look as if it had
  // a full extra balance.
  if (!Number.isFinite(normalizedGranted) || normalizedGranted <= 0) return null;
  if (!Number.isFinite(normalizedBalance) || normalizedBalance <= 0) return 0;
  return Math.min(100, Math.max(0, normalizedBalance / normalizedGranted * 100));
}

/** The top-up bar shown next to the 30-day balance. While the 30-day balance lasts the pack is untouched, so it reads
 * full; once the pack itself is spent it reads empty, whatever the 30-day balance (audit C2, 2026-10-17). */
export function displayedTopupPercentage(balance: unknown, granted: unknown, cycleRemaining: number | null): UsagePercentage {
  const percent = topupRemainingPercentage(balance, granted);
  if (percent === null || percent === 0) return percent;
  return cycleRemaining !== null && cycleRemaining > 0 ? 100 : percent;
}

/** `unlimitedLabel`：不限量时显示的文字，由调用方按界面语言传入。 */
export function formatRemainingPercentage(value: UsagePercentage, unlimitedLabel: string): string {
  if (value === null) return unlimitedLabel;
  if (value <= 0) return "0%";
  if (value < 1) return "<1%";
  return `${Math.min(100, Math.round(value))}%`;
}
