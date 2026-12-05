import type { ReviewControllerSnapshot } from "./reviewController.ts";
import { reviewItemKey, type ReviewItemView } from "./reviewQueue.ts";

/** Reconcile the saved cursor with authoritative scores, never replay a saved grade. */
export function restoreReviewQueue(value: unknown, available: readonly ReviewItemView[]): ReviewControllerSnapshot | null {
  if (!value || typeof value !== "object") return null;
  const saved = value as ReviewControllerSnapshot;
  if (!Array.isArray(saved.queue) || !Array.isArray(saved.scoredKeys) || !["active", "paused", "complete"].includes(saved.phase)
    || !Number.isSafeInteger(saved.currentIndex) || saved.currentIndex < 0 || saved.currentIndex > saved.queue.length
    || !Number.isSafeInteger(saved.completedCount) || saved.completedCount < 0
    || !Number.isSafeInteger(saved.skippedCount) || saved.skippedCount < 0
    || saved.completedCount + saved.skippedCount > saved.currentIndex
    || !saved.queue.every(item => item && ["wrong", "card"].includes(item.kind) && typeof item.id === "string" && item.id)) return null;
  const keys = saved.queue.map(reviewItemKey);
  if (new Set(keys).size !== keys.length) return null;
  if (saved.phase === "complete") return { ...saved, queue: saved.queue.slice(), currentItem: saved.queue[saved.currentIndex] || null, pendingKey: null, error: "" };
  const byKey = new Map(available.map(item => [reviewItemKey(item), item]));
  const past = saved.queue.slice(0, saved.currentIndex);
  const scored = new Set(Array.isArray(saved.scoredKeys) ? saved.scoredKeys.filter(key => typeof key === "string" && keys.includes(key)) : []);
  let completedCount = saved.completedCount;
  const pending: ReviewItemView[] = [];
  for (const original of saved.queue.slice(saved.currentIndex)) {
    const current = byKey.get(reviewItemKey(original));
    if (!current) continue;
    if (typeof original.reviewCount === "number" && typeof current.reviewCount === "number" && current.reviewCount > original.reviewCount) {
      completedCount++; scored.add(reviewItemKey(current)); past.push(current);
    } else if (current.status === "active") pending.push(current);
  }
  const queue = [...past, ...pending];
  const currentIndex = past.length;
  return { phase: !pending.length ? "complete" : "paused", queue, currentIndex,
    currentItem: pending[0] || null, completedCount, skippedCount: saved.skippedCount,
    scoredKeys: [...scored], pendingKey: null, error: "" };
}
