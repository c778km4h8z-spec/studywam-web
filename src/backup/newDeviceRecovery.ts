export type NewDeviceLocalCounts = {
  entries?: unknown;
  flashcards?: unknown;
  history?: unknown;
};

/**
 * 新设备提示只面向**没有云同步**的账号（免费方案）。
 *
 * 套餐与云端的关系（2026-09-16 起）：
 *   - 免费：学习记录只在本机，换设备只能靠旧设备导出的备份文件 → 需要这条提示；
 *   - Plus：完整对话文字 + 错题本/卡片/卡点自动上云，图片不上云；
 *   - Pro / Max：文字与图片都上云；
 *   - 付费到期：云端只读恢复仍会运行。
 * 后三类换设备后记录会自己回来，再弹"去导入备份"就是误导，所以不提示。
 *
 * 免费账号没有云端数量可比，判断只用两个本机/账号层面的信号：
 *   1. 这台设备上该账号一条记录都没有；
 *   2. 账号不是刚注册的（注册超过 NEW_ACCOUNT_GRACE_MS）——刚注册的账号
 *      本来就是空的，不应该被提醒"去找旧设备"。
 * 这两条只构成"可能在新设备上"的猜测，不是事实；提示文案必须如实表达。
 */
export type NewDeviceRecoveryInput = {
  localReady: boolean;
  historyReady: boolean;
  /** 套餐信息已经读到；读到之前不判断，避免付费账号闪一下提示。 */
  accountReady: boolean;
  /** 账号在当前套餐下有云同步（含只读恢复）。 */
  cloudSync: boolean;
  /** Supabase user.created_at；缺失时按"无法确认是老账号"处理。 */
  accountCreatedAt?: unknown;
  now?: number;
  localCounts?: NewDeviceLocalCounts | null;
  seen: boolean;
};

export type NewDeviceRecoveryDecision = {
  show: boolean;
  state: "not-ready" | "dismissed" | "no-signal" | "possible-new-device";
  localTotal: number;
  reason: "not-ready" | "cloud-sync" | "already-seen" | "local-has-data" | "new-account" | "empty-device";
};

export const NEW_ACCOUNT_GRACE_MS = 24 * 60 * 60 * 1000;

function safeCount(value: unknown): number {
  const count = Number(value);
  return Number.isFinite(count) && count >= 0 ? Math.floor(count) : 0;
}

export function localStudyCountTotal(counts: NewDeviceLocalCounts | null | undefined): number {
  return safeCount(counts?.entries) + safeCount(counts?.flashcards) + safeCount(counts?.history);
}

function accountAgeMs(createdAt: unknown, now: number): number | null {
  if (typeof createdAt !== "string" || !createdAt.trim()) return null;
  const time = Date.parse(createdAt);
  if (!Number.isFinite(time)) return null;
  return now - time;
}

export function evaluateNewDeviceRecovery(input: NewDeviceRecoveryInput): NewDeviceRecoveryDecision {
  const localTotal = localStudyCountTotal(input.localCounts);
  const base = { localTotal };

  if (!input.localReady || !input.historyReady || !input.accountReady) {
    return { ...base, show: false, state: "not-ready", reason: "not-ready" };
  }
  if (input.cloudSync) {
    return { ...base, show: false, state: "no-signal", reason: "cloud-sync" };
  }
  if (input.seen) {
    return { ...base, show: false, state: "dismissed", reason: "already-seen" };
  }
  if (localTotal > 0) {
    return { ...base, show: false, state: "no-signal", reason: "local-has-data" };
  }
  const age = accountAgeMs(input.accountCreatedAt, input.now ?? Date.now());
  if (age === null || age < NEW_ACCOUNT_GRACE_MS) {
    return { ...base, show: false, state: "no-signal", reason: "new-account" };
  }
  return { ...base, show: true, state: "possible-new-device", reason: "empty-device" };
}

export const NEW_DEVICE_IMPORT_SEEN_KEY_PREFIX = "studywam-new-device-import-seen:";
export const NEW_DEVICE_IMPORT_STATE_KEY_PREFIX = "studywam-new-device-import-state:";

export function newDeviceImportSeenKey(userId: unknown): string {
  return `${NEW_DEVICE_IMPORT_SEEN_KEY_PREFIX}${encodeURIComponent(String(userId || "").trim())}`;
}

export function newDeviceImportStateKey(userId: unknown): string {
  return `${NEW_DEVICE_IMPORT_STATE_KEY_PREFIX}${encodeURIComponent(String(userId || "").trim())}`;
}

type StorageLike = Pick<Storage, "getItem" | "setItem">;
export type NewDeviceImportState = "dismissed" | "started" | "imported";

function browserStorage(): StorageLike | null {
  try {
    if (typeof globalThis === "undefined" || !("localStorage" in globalThis)) return null;
    return globalThis.localStorage;
  } catch {
    return null;
  }
}

export function readNewDeviceImportSeen(userId: unknown, storage: StorageLike | null = browserStorage()): boolean {
  const value = String(userId || "").trim();
  if (!value || !storage) return false;
  try {
    const state = readNewDeviceImportState(value, storage);
    if (state) return state === "dismissed" || state === "imported";
    return storage.getItem(newDeviceImportSeenKey(value)) === "1";
  } catch {
    return false;
  }
}

export function readNewDeviceImportState(
  userId: unknown,
  storage: StorageLike | null = browserStorage(),
): NewDeviceImportState | null {
  const value = String(userId || "").trim();
  if (!value || !storage) return null;
  try {
    const state = storage.getItem(newDeviceImportStateKey(value));
    return state === "dismissed" || state === "started" || state === "imported"
      ? state
      : null;
  } catch {
    return null;
  }
}

function writeNewDeviceImportState(
  userId: unknown,
  state: NewDeviceImportState,
  storage: StorageLike | null = browserStorage(),
): void {
  const value = String(userId || "").trim();
  if (!value || !storage) return;
  try {
    const existing = readNewDeviceImportState(value, storage);
    if (existing === "imported" && state !== "imported") return;
    if (existing === "dismissed" && state === "started") return;
    storage.setItem(newDeviceImportStateKey(value), state);
    // Keep the original one-bit marker readable for profiles written before W13.
    // A started import is retryable after reload, so it must not become the old
    // one-time "seen" marker.
    if (state === "dismissed" || state === "imported") {
      storage.setItem(newDeviceImportSeenKey(value), "1");
    }
  } catch {
    // A storage failure hides this one prompt for the current React lifetime;
    // it must never block backup or account access.
  }
}

export function markNewDeviceImportDismissed(userId: unknown, storage: StorageLike | null = browserStorage()): void {
  writeNewDeviceImportState(userId, "dismissed", storage);
}

export function markNewDeviceImportStarted(userId: unknown, storage: StorageLike | null = browserStorage()): void {
  writeNewDeviceImportState(userId, "started", storage);
}

export function markNewDeviceImportImported(userId: unknown, storage: StorageLike | null = browserStorage()): void {
  writeNewDeviceImportState(userId, "imported", storage);
}

/** Backward-compatible alias for the original one-time marker. */
export function markNewDeviceImportSeen(userId: unknown, storage: StorageLike | null = browserStorage()): void {
  markNewDeviceImportDismissed(userId, storage);
}
