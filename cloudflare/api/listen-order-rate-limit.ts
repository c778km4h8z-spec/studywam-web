const WINDOW_MS = 10 * 60 * 1000;
const MAX_BUCKETS = 10_000;
const userBuckets = new Map<string, number[]>();
const ipBuckets = new Map<string, number[]>();

function prune(buckets: Map<string, number[]>, now: number): void {
  for (const [key, times] of buckets) {
    const recent = times.filter((time) => time > now - WINDOW_MS);
    if (recent.length) buckets.set(key, recent);
    else buckets.delete(key);
  }
}

/** In-isolate guard. Capacity exhaustion fails closed; active buckets are never evicted. */
export function admitListenOrder(userId: string, ip: string | null, now = Date.now()): "ok" | "limit" | "unavailable" {
  prune(userBuckets, now);
  prune(ipBuckets, now);
  const ipKey = ip?.trim() || "unknown";
  const userTimes = userBuckets.get(userId) ?? [];
  const ipTimes = ipBuckets.get(ipKey) ?? [];
  if (userTimes.length >= 8 || ipTimes.length >= 20) return "limit";
  if ((!userBuckets.has(userId) && userBuckets.size >= MAX_BUCKETS) ||
      (!ipBuckets.has(ipKey) && ipBuckets.size >= MAX_BUCKETS)) return "unavailable";
  userBuckets.set(userId, [...userTimes, now]);
  ipBuckets.set(ipKey, [...ipTimes, now]);
  return "ok";
}
