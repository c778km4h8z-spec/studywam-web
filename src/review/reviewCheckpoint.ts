import type { ReviewControllerSnapshot } from "./reviewController.ts";
import type { SolveReviewDraft, ExplainReviewDraft } from "./reviewDrafts.ts";

export type ReviewCheckpoint = {
  version: 1; ownerId: string; updatedAt: string;
  queue: ReviewControllerSnapshot;
  solve?: SolveReviewDraft;
  explain?: ExplainReviewDraft;
  explainLink?: { ownerId: string; key: string; attemptId: string; sourceKey: string };
};
const DB_NAME = "studywam-review-local-v1";
const STORE = "checkpoints";
const writes = new Map<string, Promise<unknown>>();
const generations = new Map<string, number>();

async function database(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") throw new Error("review_storage_unavailable");
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: "ownerId" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("review_storage_blocked"));
  });
}
async function transact(ownerId: string, value?: ReviewCheckpoint | null): Promise<ReviewCheckpoint | null> {
  if (!ownerId.trim()) throw new Error("review_owner_required");
  const db = await database();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, value === undefined ? "readonly" : "readwrite");
      const store = tx.objectStore(STORE);
      const request = value === undefined ? store.get(ownerId) : value === null ? store.delete(ownerId) : store.put(value);
      tx.oncomplete = () => {
        const result = request.result as ReviewCheckpoint | undefined;
        resolve(value === undefined && result?.version === 1 && result.ownerId === ownerId ? result : null);
      };
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error("review_storage_aborted"));
    });
  } finally { db.close(); }
}
export const readReviewCheckpoint = (ownerId: string) => transact(ownerId);
export const reviewCheckpointGeneration = (ownerId: string) => generations.get(ownerId) || 0;
export function writeReviewCheckpoint(value: ReviewCheckpoint, generation = reviewCheckpointGeneration(value.ownerId)): Promise<unknown> {
  const ownerId = value.ownerId;
  const next = (writes.get(ownerId) || Promise.resolve()).catch(() => {}).then(() => {
    if ((generations.get(ownerId) || 0) !== generation) return;
    return transact(ownerId, value);
  });
  writes.set(ownerId, next);
  return next;
}
export function clearReviewCheckpoint(ownerId: string): Promise<unknown> {
  if (typeof indexedDB === "undefined") return Promise.resolve();
  generations.set(ownerId, (generations.get(ownerId) || 0) + 1);
  const next = (writes.get(ownerId) || Promise.resolve()).catch(() => {}).then(() => transact(ownerId, null));
  writes.set(ownerId, next);
  return next;
}
