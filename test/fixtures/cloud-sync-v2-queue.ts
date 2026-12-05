/**
 * Frozen read/write contract from main 816533e cloudStudySync.ts. This fixture
 * exercises a cached client's actual accepted versions and unknown-field
 * spread, rather than using the new reader to assert its own compatibility.
 */
type Storage = { getItem(key: string): string | null; setItem(key: string, value: string): void };
const validTimestamp = (value: unknown) => typeof value === "string" && value.trim() && Number.isFinite(Date.parse(value)) ? value : null;
const isPlainObject = (value: any) => value && typeof value === "object" && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const queueKey = (userId: string) => `studywam-cloud-sync-queue-v1:${encodeURIComponent(userId)}`;
const emptyQueue = () => ({ version: 2, items: [] as any[], acknowledged: {}, notebookAcknowledged: {}, lastPullAt: null, lastSyncAt: null, lastError: null });
export function readV2Queue(storage: Storage, userId: string): Record<string, any> {
  try {
    const raw = storage.getItem(queueKey(userId));
    if (!raw) return emptyQueue();
    const parsed: Record<string, any> = JSON.parse(raw);
    if (![1, 2].includes(Number(parsed?.version)) || !Array.isArray(parsed.items)) return emptyQueue();
    const acknowledged = parsed.acknowledged && typeof parsed.acknowledged === "object"
      ? Object.fromEntries(Object.entries(parsed.acknowledged).filter(([key, stamp]) => typeof key === "string" && validTimestamp(stamp))) : {};
    return { ...emptyQueue(), ...parsed, version: 2, items: parsed.items.filter((item: any) => item?.key), acknowledged,
      notebookAcknowledged: isPlainObject(parsed.notebookAcknowledged)
        ? Object.fromEntries(Object.entries(parsed.notebookAcknowledged).filter(([, value]) => typeof value === "string")) : {} };
  } catch { return emptyQueue(); }
}
export function writeV2Queue(storage: Storage, userId: string, queue: Record<string, any>) {
  storage.setItem(queueKey(userId), JSON.stringify(queue));
}
