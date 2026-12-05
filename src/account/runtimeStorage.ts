import { MODEL_KEYS } from "../../shared/billing.ts";
import { normalizeProductMode } from "../../shared/productMode.ts";
import {
  ACCOUNT_LOCAL_STORAGE_KEYS,
  readAccountStorageValue,
  removeAccountStorageValue,
  writeAccountStorageValue,
} from "./localAccountStorage.ts";

// These values are account-runtime caches only. They never authorize a server
// request; the server remains the source of truth for entitlement and usage.
const ENTITLEMENT_CACHE_PREFIX = "msc-entitlement-v1:";
const CLOUD_BACKUP_STATUS_CACHE_PREFIX = "msc-cloud-backup-status-v1:";
const CLOUD_BACKUP_PREFERENCE_PREFIX = "msc-cloud-backup-preference-v1:";

export const DRAFT_KEYS = Object.freeze({
  problemText: ACCOUNT_LOCAL_STORAGE_KEYS.problemDraft,
  chatInput: ACCOUNT_LOCAL_STORAGE_KEYS.chatDraft,
});

function entitlementCacheKey(userId: unknown) {
  return `${ENTITLEMENT_CACHE_PREFIX}${encodeURIComponent(String(userId || ""))}`;
}

function cloudBackupStatusCacheKey(userId: unknown) {
  return `${CLOUD_BACKUP_STATUS_CACHE_PREFIX}${encodeURIComponent(String(userId || ""))}`;
}

function cloudBackupPreferenceKey(userId: unknown) {
  return `${CLOUD_BACKUP_PREFERENCE_PREFIX}${encodeURIComponent(String(userId || ""))}`;
}

function isModelKey(value: unknown): value is (typeof MODEL_KEYS)[number] {
  return MODEL_KEYS.includes(value as (typeof MODEL_KEYS)[number]);
}

export function entitlementForCache(entitlement: any) {
  if (!entitlement || typeof entitlement !== "object" || !entitlement.planKey) return null;
  const effectivePlanKey = entitlement.effectivePlanKey || entitlement.planKey;
  const topupBalance = entitlement.topupBalance ?? 0;
  const topupGranted = entitlement.topupGranted ?? 0;
  const hasTopup = Number(topupGranted) > 0 || Number(topupBalance) > 0;
  const basePlanKey = entitlement.basePlanKey || (entitlement.pendingAdvance ? "free" : effectivePlanKey);
  const allowedModels = Array.isArray(entitlement.allowedModels)
    ? entitlement.allowedModels.filter(isModelKey)
    : [];
  const selectableModels = Array.isArray(entitlement.selectableModels)
    ? entitlement.selectableModels.filter(isModelKey)
    : allowedModels;
  const modelAvailability = entitlement.modelAvailability && typeof entitlement.modelAvailability === "object"
    ? Object.fromEntries(MODEL_KEYS.map((key) => {
        const value = entitlement.modelAvailability[key] || {};
        return [key, {
          allowed: value.allowed === true || (value.allowed === undefined && allowedModels.includes(key)),
          quotaAvailable: value.quotaAvailable !== false,
          selectable: value.selectable === true || (value.selectable === undefined && allowedModels.includes(key)),
          reason: value.reason || null,
        }];
      }))
    : null;
  return {
    ok: Boolean(entitlement.ok),
    accessMode: entitlement.accessMode,
    ...(typeof entitlement.maxGiftQueueEndsAt === "string" ? { maxGiftQueueEndsAt: entitlement.maxGiftQueueEndsAt } : {}),
    ...(typeof entitlement.maxGiftEndsAt === "string" ? { maxGiftEndsAt: entitlement.maxGiftEndsAt } : {}),
    unlocked: Boolean(entitlement.unlocked),
    basePlanKey,
    currentPlanKey: entitlement.currentPlanKey || basePlanKey,
    storedPlanKey: entitlement.storedPlanKey || basePlanKey,
    effectivePlanKey,
    pendingAdvanceApplied: entitlement.pendingAdvanceApplied === true || Boolean(entitlement.pendingAdvance),
    planKey: effectivePlanKey,
    planLabel: entitlement.planLabel,
    quotaLimit: entitlement.quotaLimit ?? null,
    quotaUsed: entitlement.quotaUsed ?? 0,
    remaining: entitlement.remaining ?? null,
    topupBalance,
    topupGranted,
    remainingPercent: entitlement.remainingPercent ?? null,
    // Do not preserve the old synthetic 100% value for accounts that never
    // purchased a top-up pack.
    topupRemainingPercent: hasTopup ? entitlement.topupRemainingPercent ?? null : null,
    usageState: entitlement.usageState || null,
    allowedModels,
    selectableModels,
    modelAvailability,
    features: entitlement.features && typeof entitlement.features === "object"
      ? Object.fromEntries(Object.entries(entitlement.features).map(([key, value]) => [key, value === true]))
      : {},
    canUploadImages: Boolean(entitlement.canUploadImages),
    maxImagesPerTurn: entitlement.maxImagesPerTurn ?? null,
    canStoreWrongBookImages: Boolean(entitlement.canStoreWrongBookImages),
    quota: entitlement.quota && typeof entitlement.quota === "object" ? entitlement.quota : null,
    quotaSource: entitlement.quotaSource || null,
    quotaBasis: entitlement.quotaBasis || null,
    quotaAvailable: entitlement.quotaAvailable !== false,
    modelUsage: entitlement.modelUsage && typeof entitlement.modelUsage === "object"
      ? entitlement.modelUsage
      : {},
    periodStartedAt: entitlement.periodStartedAt || null,
    periodEndsAt: entitlement.periodEndsAt || null,
    pendingAdvance: entitlement.pendingAdvance && typeof entitlement.pendingAdvance === "object"
      ? {
          applied: entitlement.pendingAdvance.applied !== false,
          planKey: entitlement.pendingAdvance.planKey || null,
          planLabel: entitlement.pendingAdvance.planLabel || "",
          tier: entitlement.pendingAdvance.tier || "new",
          fullPlanAccess: entitlement.pendingAdvance.fullPlanAccess !== false,
          allowedModels: Array.isArray(entitlement.pendingAdvance.allowedModels)
            ? entitlement.pendingAdvance.allowedModels.filter(isModelKey)
            : [],
          quotaLimit: entitlement.pendingAdvance.quotaLimit ?? null,
          quotaUsed: entitlement.pendingAdvance.quotaUsed ?? 0,
          remaining: entitlement.pendingAdvance.remaining ?? null,
        }
      : null,
    modelKey: entitlement.modelKey || "default",
    modelAllowed: entitlement.modelAllowed !== false,
    reason: entitlement.reason || null,
    limit: entitlement.limit ?? entitlement.quotaLimit ?? null,
    usedCount: entitlement.usedCount ?? entitlement.quotaUsed ?? 0,
    productMode: normalizeProductMode(entitlement.productMode),
  };
}

export function readEntitlementCache(userId: unknown) {
  if (!userId) return null;
  try {
    const raw = localStorage.getItem(entitlementCacheKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed?.version === 1 ? entitlementForCache(parsed.entitlement) : null;
  } catch {
    return null;
  }
}

export function writeEntitlementCache(userId: unknown, entitlement: any) {
  const safeEntitlement = entitlementForCache(entitlement);
  if (!userId || !safeEntitlement) return;
  try {
    localStorage.setItem(
      entitlementCacheKey(userId),
      JSON.stringify({ version: 1, savedAt: new Date().toISOString(), entitlement: safeEntitlement }),
    );
  } catch {
    // A full/private localStorage must not block the server-backed entitlement flow.
  }
}

function safeCloudCount(value: unknown) {
  const count = Number(value);
  return Number.isFinite(count) && count >= 0 ? Math.floor(count) : 0;
}

export function normalizeCloudBackupStatus(status: any, { everAvailable = false } = {}) {
  const counts = {
    notebook: safeCloudCount(status?.counts?.notebook),
    mistake: safeCloudCount(status?.counts?.mistake),
    flashcard: safeCloudCount(status?.counts?.flashcard),
    history: safeCloudCount(status?.counts?.history),
  };
  return {
    counts,
    total: safeCloudCount(status?.total ?? counts.notebook + counts.mistake + counts.flashcard + counts.history),
    lastSyncAt: typeof status?.lastSyncAt === "string" ? status.lastSyncAt : null,
    planKey: typeof status?.planKey === "string" ? status.planKey : null,
    planLabel: typeof status?.planLabel === "string" ? status.planLabel : "",
    everAvailable: status?.everAvailable === true || everAvailable,
  };
}

export function readCloudBackupStatusCache(userId: unknown) {
  if (!userId) return null;
  try {
    const raw = localStorage.getItem(cloudBackupStatusCacheKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed?.version !== 1 || !parsed.status || typeof parsed.status !== "object") return null;
    return normalizeCloudBackupStatus(parsed.status, {
      everAvailable: parsed.status.everAvailable === true,
    });
  } catch {
    return null;
  }
}

export function writeCloudBackupStatusCache(userId: unknown, status: any) {
  if (!userId || !status) return;
  try {
    localStorage.setItem(
      cloudBackupStatusCacheKey(userId),
      JSON.stringify({
        version: 1,
        savedAt: new Date().toISOString(),
        status: normalizeCloudBackupStatus(status, { everAvailable: true }),
      }),
    );
  } catch {
    // Status is only a display cache; a write failure must not affect sync.
  }
}

export function removeCloudBackupStatusCache(userId: unknown) {
  if (!userId) return;
  try {
    localStorage.removeItem(cloudBackupStatusCacheKey(userId));
  } catch {
    // Best-effort cache cleanup.
  }
}

const failedBackupPreferences = new Map<string, boolean>();
const backupPreferenceListeners = new Map<string, Set<(enabled: boolean) => void>>();

/** Observe the same account preference the backup controller uses, including changes in another tab. */
export function subscribeCloudBackupPreference(userId: string, listener: (enabled: boolean) => void): () => void {
  const listeners = backupPreferenceListeners.get(userId) || new Set();
  listeners.add(listener);
  backupPreferenceListeners.set(userId, listeners);
  const changed = (event: StorageEvent) => {
    if (event.key !== null && event.key !== cloudBackupPreferenceKey(userId)) return;
    failedBackupPreferences.delete(userId);
    listener(readCloudBackupPreference(userId));
  };
  if (typeof window !== "undefined") window.addEventListener("storage", changed);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) backupPreferenceListeners.delete(userId);
    if (typeof window !== "undefined") window.removeEventListener("storage", changed);
  };
}

export function readCloudBackupPreference(userId: unknown) {
  if (!userId) return true;
  const pending = failedBackupPreferences.get(String(userId));
  if (pending !== undefined) return pending;
  try {
    return localStorage.getItem(cloudBackupPreferenceKey(userId)) !== "false";
  } catch {
    return true;
  }
}

export function writeCloudBackupPreference(userId: unknown, enabled: boolean) {
  if (!userId) return;
  try {
    localStorage.setItem(cloudBackupPreferenceKey(userId), enabled ? "true" : "false");
    failedBackupPreferences.delete(String(userId));
  } catch {
    // The current session still follows the toggle if persistence is unavailable.
    failedBackupPreferences.set(String(userId), enabled);
  }
  backupPreferenceListeners.get(String(userId))?.forEach(listener => listener(enabled));
}

export function readDraft(userId: unknown, key: string) {
  try {
    return userId ? readAccountStorageValue(userId, key) || "" : "";
  } catch {
    return "";
  }
}

export function writeDraft(userId: unknown, key: string, value: string) {
  if (!userId) return;
  try {
    if (value) writeAccountStorageValue(userId, key, value);
    else removeAccountStorageValue(userId, key);
  } catch {
    // Draft persistence is best effort and never blocks the editor.
  }
}
