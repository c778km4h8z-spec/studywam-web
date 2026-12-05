/**
 * 活动学习时长的无框架核心。
 *
 * 这里故意把两种时钟分开：
 *   - `now` 用单调时钟（通常是 performance.now），只负责累计经过的时间；
 *   - `leaseNow` 用墙钟，只负责判断两个标签页谁拥有这条会话的计时权。
 *
 * 同一账号、同一做题会话同时只能有一个标签页累计。拿不到可靠的 storage
 * 时宁可不计，也不把两个标签页的墙钟差加在一起冒充学习时长。
 */

export type DurationStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export type ActiveStudyDurationOptions = {
  ownerId: string;
  sessionId: string;
  tabId: string;
  storage?: DurationStorage | null;
  now?: () => number;
  leaseNow?: () => number;
  leaseMs?: number;
  initialDurationMs?: unknown;
  onChange?: (durationMs: number) => void;
};

type LeaseRecord = {
  tabId: string;
  expiresAt: number;
};

const DEFAULT_LEASE_MS = 30_000;

export function normalizeActiveDuration(value: unknown): number | null {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number) || number <= 0) return null;
  const normalized = Math.floor(number);
  return normalized > 0 ? normalized : null;
}

export function activeDurationStorage(): DurationStorage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    // Private browsing / disabled storage: conservative no-count fallback.
    return null;
  }
}

export function createDurationTabId(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
  } catch {}
  return `tab-${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`;
}

function leaseKey(ownerId: string, sessionId: string): string {
  return `studywam-active-duration-lease-v1:${encodeURIComponent(ownerId)}:${encodeURIComponent(sessionId)}`;
}

function readLease(storage: DurationStorage | null, key: string): LeaseRecord | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const value = JSON.parse(raw);
    if (
      !value
      || typeof value.tabId !== "string"
      || !Number.isFinite(value.expiresAt)
    ) return null;
    return { tabId: value.tabId, expiresAt: value.expiresAt };
  } catch {
    return null;
  }
}

export function createActiveStudyDuration(options: ActiveStudyDurationOptions) {
  const ownerId = String(options.ownerId || "");
  const sessionId = String(options.sessionId || "");
  const tabId = String(options.tabId || "");
  const storage = options.storage === undefined ? activeDurationStorage() : options.storage;
  const now = options.now || (() => performance.now());
  const leaseNow = options.leaseNow || (() => Date.now());
  const leaseMs = Math.max(5_000, Number(options.leaseMs) || DEFAULT_LEASE_MS);
  const key = leaseKey(ownerId, sessionId);
  let durationMs = normalizeActiveDuration(options.initialDurationMs) || 0;
  let running = false;
  let lastNow: number | null = null;
  let leaseHeld = false;

  const notify = () => options.onChange?.(durationMs);

  const ownsUsableLease = (at: number): boolean => {
    const lease = readLease(storage, key);
    return Boolean(lease && lease.tabId === tabId && lease.expiresAt > at);
  };

  const writeLeaseAndVerify = (expiresAt: number): boolean => {
    if (!storage || !ownerId || !sessionId || !tabId) return false;
    try {
      storage.setItem(key, JSON.stringify({ tabId, expiresAt } satisfies LeaseRecord));
      const stored = readLease(storage, key);
      return Boolean(stored && stored.tabId === tabId && stored.expiresAt === expiresAt);
    } catch {
      return false;
    }
  };

  const releaseLease = () => {
    if (!storage || !leaseHeld) return;
    try {
      const lease = readLease(storage, key);
      if (lease?.tabId === tabId) storage.removeItem(key);
    } catch {}
    leaseHeld = false;
  };

  const stopWithoutCountingUncertainTime = () => {
    running = false;
    lastNow = null;
    releaseLease();
  };

  const renewLease = (): boolean => {
    const currentLeaseNow = leaseNow();
    if (!ownsUsableLease(currentLeaseNow)) {
      stopWithoutCountingUncertainTime();
      return false;
    }
    const expiresAt = currentLeaseNow + leaseMs;
    if (!writeLeaseAndVerify(expiresAt)) {
      stopWithoutCountingUncertainTime();
      return false;
    }
    leaseHeld = true;
    return true;
  };

  const claimLease = (): boolean => {
    if (!storage || !ownerId || !sessionId || !tabId) return false;
    const currentLeaseNow = leaseNow();
    const existing = readLease(storage, key);
    if (existing && existing.expiresAt > currentLeaseNow && existing.tabId !== tabId) {
      return false;
    }
    return writeLeaseAndVerify(currentLeaseNow + leaseMs);
  };

  const tick = (): number => {
    if (!running) return durationMs;
    // Verify ownership before adding elapsed time. If another tab won the race,
    // the interval since the previous tick is deliberately discarded.
    if (!renewLease()) return durationMs;
    const currentNow = now();
    if (lastNow !== null && currentNow > lastNow) {
      durationMs += currentNow - lastNow;
      notify();
      lastNow = currentNow;
    } else if (lastNow === null) {
      lastNow = currentNow;
    }
    return durationMs;
  };

  const pause = (): number => {
    if (!running) return durationMs;
    tick();
    running = false;
    lastNow = null;
    releaseLease();
    return durationMs;
  };

  return {
    resume(): boolean {
      if (running) return true;
      if (!claimLease()) return false;
      running = true;
      lastNow = now();
      return true;
    },
    tick,
    pause,
    close: pause,
    /** 由 storage 事件调用；丢失所有权时不结算不确定的尾段。 */
    notifyExternalLeaseChange(): number {
      if (running && !ownsUsableLease(leaseNow())) stopWithoutCountingUncertainTime();
      return durationMs;
    },
    getDuration(): number {
      return durationMs;
    },
    isRunning(): boolean {
      return running;
    },
    hasLease(): boolean {
      return leaseHeld && ownsUsableLease(leaseNow());
    },
  };
}
