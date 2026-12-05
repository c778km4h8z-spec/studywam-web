export const HELP_ONBOARDING_VERSION = 1;

export type HelpOnboardingStatus = "completed" | "skipped";
export type HelpOnboardingStorageIssue = "unavailable" | "corrupt";
export type HelpOnboardingStorage = Pick<Storage, "getItem" | "setItem">;

export function helpOnboardingStorageKey(userId: string | null | undefined): string | null {
  const account = userId?.trim();
  return account ? accountStorageKey(account, `help-onboarding-v${HELP_ONBOARDING_VERSION}`) : null;
}

function browserStorage(): HelpOnboardingStorage | null {
  return typeof window === "undefined" ? null : window.localStorage;
}

/** Read only the versioned guide preference; learning records are never touched. */
export function readHelpOnboardingStatus(
  userId: string | null | undefined,
  storage?: HelpOnboardingStorage | null,
): { status: HelpOnboardingStatus | null; issue: HelpOnboardingStorageIssue | null } {
  const key = helpOnboardingStorageKey(userId);
  if (!key) return { status: null, issue: null };
  try {
    const source = storage === undefined ? browserStorage() : storage;
    if (!source) return { status: null, issue: "unavailable" };
    const raw = source.getItem(key);
    if (raw === null) return { status: null, issue: null };
    let value: unknown;
    try { value = JSON.parse(raw); } catch { return { status: null, issue: "corrupt" }; }
    if (!value || typeof value !== "object" || Array.isArray(value)) return { status: null, issue: "corrupt" };
    const record = value as Record<string, unknown>;
    if (record.version !== HELP_ONBOARDING_VERSION || (record.status !== "completed" && record.status !== "skipped")) {
      return { status: null, issue: "corrupt" };
    }
    return { status: record.status, issue: null };
  } catch {
    return { status: null, issue: "unavailable" };
  }
}

/** Empty identities never share a preference or write a signed-out key. */
export function rememberHelpOnboardingStatus(
  userId: string | null | undefined,
  status: HelpOnboardingStatus,
  storage?: HelpOnboardingStorage | null,
): { saved: boolean; issue: HelpOnboardingStorageIssue | null } {
  const key = helpOnboardingStorageKey(userId);
  if (!key) return { saved: false, issue: null };
  try {
    const source = storage === undefined ? browserStorage() : storage;
    if (!source) return { saved: false, issue: "unavailable" };
    source.setItem(key, JSON.stringify({ version: HELP_ONBOARDING_VERSION, status }));
    return { saved: true, issue: null };
  } catch {
    return { saved: false, issue: "unavailable" };
  }
}
import { accountStorageKey } from "../account/localAccountStorage.ts";
