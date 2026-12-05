const ALERT_THRESHOLDS = [80, 90, 95];
const STORAGE_PREFIX = "msc-quota-alerts-v1:";
const memoryStore = new Map<string, string>();

// 权益快照里和额度告警相关的字段：服务端字段全部可选，缺了就当免费/未计量处理。
export interface QuotaEntitlement {
  planKey?: string | null;
  quotaLimit?: number | null;
  quotaUsed?: number | null;
  remaining?: number | null;
  periodStartedAt?: string | null;
  periodEndsAt?: string | null;
  accessMode?: string | null;
  pendingAdvance?: boolean | null;
}

export interface QuotaAlert {
  periodKey: string;
  threshold: number;
  percent: number;
  remaining: number | null;
  quotaLimit: number | null;
}

function safeStorage(storage: Storage | null = globalThis.localStorage): Storage | null {
  return storage && typeof storage.getItem === "function" && typeof storage.setItem === "function"
    ? storage
    : null;
}

function storageKey(userId: string, entitlement: QuotaEntitlement): string {
  const periodKey = entitlement?.periodStartedAt || entitlement?.periodEndsAt
    ? `${entitlement.periodStartedAt || "unknown"}:${entitlement.periodEndsAt || "unknown"}`
    : `${entitlement?.planKey || "free"}:lifetime`;
  return `${STORAGE_PREFIX}${encodeURIComponent(String(userId))}:${encodeURIComponent(periodKey)}`;
}

export function quotaAlertPeriodKey(userId: string, entitlement: QuotaEntitlement): string {
  if (!userId || !entitlement) return "";
  return storageKey(userId, entitlement);
}

function readThresholds(key: string, storage: Storage | null): number[] {
  const raw = storage ? storage.getItem(key) : memoryStore.get(key);
  if (!raw) return [];
  try {
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    return ALERT_THRESHOLDS.filter((threshold) => parsed?.thresholds?.includes(threshold));
  } catch {
    return [];
  }
}

function writeThresholds(key: string, thresholds: number[], storage: Storage | null): void {
  const value = JSON.stringify({ version: 1, thresholds, updatedAt: new Date().toISOString() });
  if (storage) {
    try {
      storage.setItem(key, value);
      return;
    } catch {
      // 无痕模式或存储空间不足时退回当前页面生命周期内的内存记录。
    }
  }
  memoryStore.set(key, value);
}

export function quotaUsagePercent(entitlement: QuotaEntitlement = {}): number | null {
  const limit = Number(entitlement.quotaLimit);
  const used = Number(entitlement.quotaUsed);
  if (!Number.isFinite(limit) || limit <= 0 || !Number.isFinite(used)) return null;
  return Math.max(0, Math.min(100, (used / limit) * 100));
}

export function evaluateQuotaAlert(
  userId: string,
  entitlement: QuotaEntitlement,
  storage: Storage | null = safeStorage(),
): QuotaAlert | null {
  if (!userId || !entitlement || entitlement.accessMode === "local_unlimited" || entitlement.pendingAdvance) {
    return null;
  }

  const percent = quotaUsagePercent(entitlement);
  if (percent === null) return null;

  const key = storageKey(userId, entitlement);
  const shown = readThresholds(key, storage);
  const due = ALERT_THRESHOLDS.filter((threshold) => percent >= threshold && !shown.includes(threshold));
  if (due.length === 0) return null;

  // 一次请求可能从 79% 直接跳到 96%，只给最高节点一条横幅，并把已跨过的节点
  // 一起记为已处理，避免用户在下一次操作中连续收到三条相同性质的打扰。
  const highestReached = Math.max(...due);
  const nextShown = ALERT_THRESHOLDS.filter((threshold) => percent >= threshold || shown.includes(threshold));
  writeThresholds(key, nextShown, storage);

  return {
    periodKey: key,
    threshold: highestReached,
    percent,
    remaining: entitlement.remaining ?? null,
    quotaLimit: entitlement.quotaLimit ?? null,
  };
}
